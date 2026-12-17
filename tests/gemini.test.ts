import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import type { DecisionExchange, DecisionObserver, DecisionRequest } from '../dist/index.js';
import { GeminiAdapter, parseGeminiEndpoint } from '../dist/adapter/decision/gemini.js';
import { JevAdapter } from '../dist/adapter/decision/jev.js';
import { createDecisionResolver } from '../dist/infra/settings.js';
import { startDecisionFixture, type DecisionFixture } from './support.ts';

function clearGoogleGenAiAndProxyVariables(): () => void {
  const saved = new Map<string, string | undefined>();
  for (const name of Object.keys(process.env)) {
    if (!/^GOOGLE_GENAI_/i.test(name) && !/proxy/i.test(name)) continue;
    saved.set(name, process.env[name]);
    delete process.env[name];
  }
  return () => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

const restoreGoogleGenAiAndProxyVariables = clearGoogleGenAiAndProxyVariables();

after(() => {
  restoreGoogleGenAiAndProxyVariables();
});

const API_KEY = 'gemini-fixture-key';
const MODEL = 'gemini-decision-2';
const RULE = 'Only accept changes that preserve the public API.';
const QUESTION = 'Is the rule respected?';
const REQUEST: DecisionRequest = {
  state: { filepath: 'src/api.ts', scope: { id: '0:', source: 'export function api(): void {}' } },
  instructions: { rule: RULE, question: QUESTION },
};

function record(value: unknown, label: string): Record<string, unknown> {
  assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value), `${label} must be an object`);
  return value as Record<string, unknown>;
}

function only<T>(items: readonly T[]): T {
  assert.equal(items.length, 1, `expected exactly one item, saw ${items.length}`);
  return items[0]!;
}

function decision(
  noul = 0.9,
  options: { readonly model?: unknown; readonly usage?: unknown; readonly includeUsage?: boolean } = {},
): Record<string, unknown> {
  return {
    ...(options.model === undefined ? {} : { model: options.model }),
    answers: { follows_instructions: { type: 'noul', noul, confidence: 0.9 } },
    ...(options.includeUsage === true ? { usage: options.usage } : {}),
  };
}

function reply(body: unknown, status = 200) {
  return { status, body: JSON.stringify(body) };
}

function adapterFor(fixture: DecisionFixture, apiKey = API_KEY): GeminiAdapter {
  return new GeminiAdapter({
    model: MODEL,
    vertexai: false,
    apiVersion: 'v1beta',
    baseUrl: fixture.baseUrl,
    apiKey,
  });
}

function geminiEnv(
  fixture: DecisionFixture,
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    CR_BACKEND: 'gemini',
    GEMINI_API_KEY: API_KEY,
    GEMINI_BASE_URL: fixture.baseUrl,
    ...overrides,
  };
}

function exchangesOf(): { readonly exchanges: DecisionExchange[]; readonly observer: DecisionObserver } {
  const exchanges: DecisionExchange[] = [];
  return { exchanges, observer: (exchange: DecisionExchange) => exchanges.push(exchange) };
}

test('posts a Gemini Decisions request and normalizes its noul answer and usage', async () => {
  const fixture = await startDecisionFixture();
  fixture.answer = () => reply(decision(0.9, {
    model: MODEL,
    includeUsage: true,
    usage: { total_input_tokens: 23, total_output_tokens: 0 },
  }));
  try {
    const { exchanges, observer } = exchangesOf();
    const outcome = await adapterFor(fixture).decide(REQUEST, observer);

    assert.deepEqual(outcome, {
      probability: 0.9,
      model: MODEL,
      usage: { inputTokens: 23, outputTokens: 0 },
    });
    assert.deepEqual(exchanges.map(exchange => exchange.type), ['request', 'response']);
    const requestEvent = exchanges[0];
    assert.ok(requestEvent?.type === 'request');
    const observedRequest = record(JSON.parse(requestEvent.body), 'observed request');
    assert.equal(observedRequest.model, MODEL);
    assert.equal(observedRequest.input, JSON.stringify(REQUEST.state));
    const observedQuestions = record(observedRequest.questions, 'observed questions');
    const observedQuestion = record(observedQuestions.follows_instructions, 'observed question');
    assert.equal(observedQuestion.type, 'noul');
    assert.ok((observedQuestion.instructions as string).includes(`Rule:\n${RULE}`));
    assert.ok((observedQuestion.instructions as string).includes(QUESTION));

    const responseEvent = exchanges[1];
    assert.ok(responseEvent?.type === 'response');
    assert.equal(responseEvent.status, 200);
    const observedResponse = record(JSON.parse(responseEvent.body), 'observed response');
    assert.deepEqual(observedResponse.usage, { total_input_tokens: 23, total_output_tokens: 0 });
    assert.ok(!('sdkHttpResponse' in observedResponse));

    const sent = only(fixture.requests);
    assert.equal(sent.method, 'POST');
    assert.equal(sent.path, '/v1beta/decisions');
    assert.equal(sent.headers['x-goog-api-key'], API_KEY);
    assert.equal(sent.authorization, undefined);
    const body = record(sent.body, 'request body');
    assert.equal(body.model, MODEL);
    assert.equal(body.input, JSON.stringify(REQUEST.state));
    const questions = record(body.questions, 'request questions');
    const question = record(questions.follows_instructions, 'request question');
    assert.equal(question.type, 'noul');
    assert.ok((question.instructions as string).includes(`Rule:\n${RULE}`));
    assert.ok((question.instructions as string).includes(QUESTION));
  } finally {
    await fixture.close();
  }
});

test('formats optional example sections and preserves their polarity', async () => {
  const fixture = await startDecisionFixture();
  fixture.answer = () => reply(decision());
  try {
    const request: DecisionRequest = {
      state: REQUEST.state,
      instructions: {
        rule: 'Every exported handler must return a promise.',
        question: QUESTION,
        examples: {
          good: ['export async function save(): Promise<void> {}'],
          bad: ['export function save(): void {}'],
        },
      },
    };
    await adapterFor(fixture).decide(request);
    const body = record(only(fixture.requests).body, 'request body');
    const questions = record(body.questions, 'request questions');
    const question = record(questions.follows_instructions, 'request question');
    const instructions = question.instructions as string;
    assert.ok(instructions.includes(`Rule:\n${request.instructions.rule}`));
    assert.ok(instructions.includes('Good examples (the rule is respected):'));
    assert.ok(instructions.includes(JSON.stringify(request.instructions.examples?.good)));
    assert.ok(instructions.includes('Bad examples (the rule is not respected):'));
    assert.ok(instructions.includes(JSON.stringify(request.instructions.examples?.bad)));
    assert.ok(instructions.includes(QUESTION));
  } finally {
    await fixture.close();
  }
});

test('accepts noul probabilities from zero through one and uses returned model when available', async () => {
  const fixture = await startDecisionFixture();
  try {
    for (const probability of [0, 0.004, 0.997, 1]) {
      fixture.answer = () => reply(decision(probability, { model: 'returned-model' }));
      assert.deepEqual(await adapterFor(fixture).decide(REQUEST), { probability, model: 'returned-model' });
    }
    fixture.answer = () => reply(decision(0.7));
    assert.deepEqual(await adapterFor(fixture).decide(REQUEST), { probability: 0.7, model: MODEL });
  } finally {
    await fixture.close();
  }
});

test('rejects absent, malformed, wrong-type, and out-of-range answers', async () => {
  const fixture = await startDecisionFixture();
  const adapter = adapterFor(fixture);
  try {
    const cases: readonly { readonly body: unknown; readonly message: RegExp }[] = [
      { body: {}, message: /answers/i },
      { body: { answers: {} }, message: /follows_instructions.*answer/i },
      { body: { answers: { follows_instructions: { type: 'score', noul: 0.9 } } }, message: /not a noul answer/i },
      { body: { answers: { follows_instructions: { type: 'noul', noul: -0.01 } } }, message: /probability/i },
      { body: { answers: { follows_instructions: { type: 'noul', noul: 1.01 } } }, message: /probability/i },
      { body: { answers: { follows_instructions: { type: 'noul', noul: '0.9' } } }, message: /probability/i },
    ];
    for (const { body, message } of cases) {
      fixture.answer = () => reply(body);
      await assert.rejects(() => adapter.decide(REQUEST), message);
    }
  } finally {
    await fixture.close();
  }
});

test('omits absent usage and rejects malformed usage and response envelopes', async () => {
  const fixture = await startDecisionFixture();
  const adapter = adapterFor(fixture);
  try {
    fixture.answer = () => reply(decision());
    assert.deepEqual(await adapter.decide(REQUEST), { probability: 0.9, model: MODEL });

    const malformedUsage = [
      null,
      {},
      { total_input_tokens: -1, total_output_tokens: 0 },
      { total_input_tokens: 1.5, total_output_tokens: 0 },
      { total_input_tokens: 1, total_output_tokens: -1 },
      { total_input_tokens: 1, total_output_tokens: Number.MAX_SAFE_INTEGER + 1 },
      { total_input_tokens: Number.MAX_SAFE_INTEGER + 1, total_output_tokens: 0 },
      { total_input_tokens: 1, total_output_tokens: '0' },
      { total_input_tokens: '23', total_output_tokens: 0 },
    ];
    for (const usage of malformedUsage) {
      fixture.answer = () => reply(decision(0.9, { includeUsage: true, usage }));
      await assert.rejects(() => adapter.decide(REQUEST), /usage/i);
    }

    fixture.answer = () => reply([]);
    await assert.rejects(() => adapter.decide(REQUEST), /response/i);
    fixture.answer = () => reply({ answers: [] });
    await assert.rejects(() => adapter.decide(REQUEST), /answers/i);
  } finally {
    await fixture.close();
  }
});
test('defaults omitted output usage and blank response models', async () => {
  const fixture = await startDecisionFixture();
  fixture.answer = () => reply(decision(0.7, {
    model: '   ',
    includeUsage: true,
    usage: { total_input_tokens: 4 },
  }));
  try {
    assert.deepEqual(await adapterFor(fixture).decide(REQUEST), {
      probability: 0.7,
      model: MODEL,
      usage: { inputTokens: 4, outputTokens: 0 },
    });
  } finally {
    await fixture.close();
  }
});

test('observes non-object successful responses before rejecting them', async () => {
  const fixture = await startDecisionFixture();
  try {
    for (const body of [null, []]) {
      fixture.answer = () => reply(body);
      const { exchanges, observer } = exchangesOf();
      await assert.rejects(
        () => adapterFor(fixture).decide(REQUEST, observer),
        { message: 'Decision response is not a JSON object' },
      );
      assert.deepEqual(exchanges.map(exchange => exchange.type), ['request', 'response']);
      const responseEvent = exchanges[1];
      assert.ok(responseEvent?.type === 'response');
      assert.equal(responseEvent.status, 200);
      assert.equal(responseEvent.body, JSON.stringify(body));
    }
  } finally {
    await fixture.close();
  }
});


test('redacts literal and JSON-escaped API keys from observed requests, responses, and HTTP errors', async () => {
  const key = 'loop"back\\key';
  const escapedKey = JSON.stringify(key).slice(1, -1);
  const fixture = await startDecisionFixture();
  try {
    fixture.answer = () => reply(decision(0.8, { model: `response-${key}` }));
    const { exchanges, observer } = exchangesOf();
    const request: DecisionRequest = {
      state: { literal: key, scope: { source: `token = ${key}` } },
      instructions: {
        rule: `Do not expose ${key}.`,
        question: QUESTION,
        examples: { good: [key], bad: [`rejected ${key}`] },
      },
    };
    await adapterFor(fixture, key).decide(request, observer);

    const requestEvent = exchanges.find(exchange => exchange.type === 'request');
    assert.ok(requestEvent?.type === 'request');
    const observed = record(JSON.parse(requestEvent.body), 'observed request');
    assert.equal(observed.input, JSON.stringify({ literal: '[REDACTED]', scope: { source: 'token = [REDACTED]' } }));
    const questions = record(observed.questions, 'observed questions');
    const question = record(questions.follows_instructions, 'observed question');
    assert.ok((question.instructions as string).includes('[REDACTED]'));
    assert.ok(!(question.instructions as string).includes(key));
    assert.ok(!(question.instructions as string).includes(escapedKey));
    const responseEvent = exchanges.find(exchange => exchange.type === 'response');
    assert.ok(responseEvent?.type === 'response');
    assert.ok(responseEvent.body.includes('[REDACTED]'));
    assert.ok(!responseEvent.body.includes(key));
    assert.ok(!responseEvent.body.includes(escapedKey));
    assert.ok(!JSON.stringify(exchanges).includes(key));
    assert.ok(!JSON.stringify(exchanges).includes(escapedKey));

    fixture.answer = () => reply({ error: { message: `private detail for ${key}` } }, 503);
    const errorEvents = exchangesOf();
    await assert.rejects(
      () => adapterFor(fixture, key).decide(REQUEST, errorEvents.observer),
      error => {
        assert.ok(error instanceof Error);
        assert.equal(error.message, 'Decision request failed with HTTP 503');
        assert.ok(!error.message.includes(key));
        assert.ok(!error.message.includes('private detail'));
        return true;
      },
    );
    const errorResponse = errorEvents.exchanges.find(exchange => exchange.type === 'response');
    assert.ok(errorResponse?.type === 'response');
    assert.equal(errorResponse.status, 503);
    assert.ok(errorResponse.body.includes('[REDACTED]'));
    assert.ok(!errorResponse.body.includes(key));
    assert.ok(!errorResponse.body.includes(escapedKey));
  } finally {
    await fixture.close();
  }
});

test('normalizes HTTP client errors and redacts their response body', async () => {
  const fixture = await startDecisionFixture();
  fixture.answer = () => reply({ error: { message: `private detail for ${API_KEY}` } }, 401);
  try {
    const { exchanges, observer } = exchangesOf();
    await assert.rejects(
      () => adapterFor(fixture).decide(REQUEST, observer),
      { message: 'Decision request failed with HTTP 401' },
    );
    assert.deepEqual(exchanges.map(exchange => exchange.type), ['request', 'response']);
    const responseEvent = exchanges[1];
    assert.ok(responseEvent?.type === 'response');
    assert.equal(responseEvent.status, 401);
    assert.ok(responseEvent.body.includes('[REDACTED]'));
    assert.ok(!responseEvent.body.includes(API_KEY));
  } finally {
    await fixture.close();
  }
});

test('normalizes connection failures without emitting a response event', { timeout: 5_000 }, async () => {
  const fixture = await startDecisionFixture();
  let closed = false;
  try {
    await fixture.close();
    closed = true;
    const { exchanges, observer } = exchangesOf();
    await assert.rejects(
      () => adapterFor(fixture).decide(REQUEST, observer),
      { message: 'Decision request failed: network error' },
    );
    assert.deepEqual(exchanges.map(exchange => exchange.type), ['request']);
  } finally {
    if (!closed) await fixture.close();
  }
});
test('preserves Vertex AI credential-loading errors instead of normalizing them as network failures', async () => {
  const fixture = await startDecisionFixture();
  try {
    const adapter = new GeminiAdapter({
      model: MODEL,
      vertexai: true,
      apiVersion: 'v1beta1',
      baseUrl: fixture.baseUrl,
      project: 'demo-proj',
      location: 'eu',
      googleAuthOptions: {
        authClient: {
          async getRequestHeaders() {
            const error = new Error('Could not load the default credentials');
            error.name = 'UnexpectedClientError';
            throw error;
          },
        },
      } as never,
    });
    await assert.rejects(() => adapter.decide(REQUEST), error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Could not load the default credentials/);
      assert.doesNotMatch(error.message, /network error/);
      return true;
    });
    assert.equal(fixture.requests.length, 0);
  } finally {
    await fixture.close();
  }
});


test('parses Gemini and Vertex endpoints and rejects invalid endpoint configurations', () => {
  assert.throws(
    () => parseGeminiEndpoint('https://proxy.example', undefined, 'eu'),
    { message: 'GOOGLE_CLOUD_LOCATION requires GOOGLE_CLOUD_PROJECT' },
  );
  assert.throws(
    () => parseGeminiEndpoint('https://proxy.example/custom', 'demo-proj'),
    /GEMINI_BASE_URL.*path prefix/,
  );
  assert.throws(
    () => parseGeminiEndpoint('https://proxy.example/custom/v1beta1', 'demo-proj'),
    /GEMINI_BASE_URL.*path prefix/,
  );
  assert.deepEqual(parseGeminiEndpoint(undefined, 'demo-proj'), {
    vertexai: true,
    apiVersion: 'v1beta1',
    project: 'demo-proj',
    location: 'global',
  });

  assert.deepEqual(parseGeminiEndpoint('https://generativelanguage.googleapis.com/v1beta/'), {
    vertexai: false,
    baseUrl: 'https://generativelanguage.googleapis.com',
    apiVersion: 'v1beta',
  });

  assert.deepEqual(parseGeminiEndpoint('https://proxy.example/v1beta1/projects/my%2Dproj/locations/e%2Du'), {
    vertexai: true,
    baseUrl: 'https://proxy.example',
    apiVersion: 'v1beta1',
    project: 'my-proj',
    location: 'e-u',
  });
  for (const url of [
    'https://proxy.example/v1beta1/projects/%/locations/eu',
    'https://proxy.example/v1beta1/projects/demo-proj/locations/%',
    'https://proxy.example/v1beta1/projects/%20/locations/eu',
    'https://proxy.example/v1beta1/projects/demo-proj/locations/%20',
  ]) {
    assert.throws(() => parseGeminiEndpoint(url), /GEMINI_BASE_URL/);
  }

  assert.deepEqual(parseGeminiEndpoint(), {
    vertexai: false,
    baseUrl: 'https://generativelanguage.googleapis.com',
    apiVersion: 'v1beta',
  });
  assert.deepEqual(parseGeminiEndpoint(undefined, 'my-proj', 'eu'), {
    vertexai: true,
    apiVersion: 'v1beta1',
    project: 'my-proj',
    location: 'eu',
  });
  assert.throws(() => parseGeminiEndpoint(undefined, undefined, 'eu'), /GOOGLE_CLOUD_LOCATION requires GOOGLE_CLOUD_PROJECT/);

  assert.deepEqual(parseGeminiEndpoint('https://generativelanguage.googleapis.com/v1beta'), {
    vertexai: false,
    baseUrl: 'https://generativelanguage.googleapis.com',
    apiVersion: 'v1beta',
  });
  assert.deepEqual(parseGeminiEndpoint('https://proxy.example/custom/v2'), {
    vertexai: false,
    baseUrl: 'https://proxy.example/custom',
    apiVersion: 'v2',
  });
  assert.deepEqual(parseGeminiEndpoint('https://proxy.example/v1beta1/projects/my-proj/locations/eu'), {
    vertexai: true,
    baseUrl: 'https://proxy.example',
    apiVersion: 'v1beta1',
    project: 'my-proj',
    location: 'eu',
  });
  assert.throws(
    () => parseGeminiEndpoint('https://proxy.example/v1beta1/projects/other-proj/locations/eu', 'my-proj', 'eu'),
    /GOOGLE_CLOUD_PROJECT.*conflicts/,
  );
  assert.throws(
    () => parseGeminiEndpoint('https://proxy.example/v1beta1/projects/my-proj/locations/us', 'my-proj', 'eu'),
    /GOOGLE_CLOUD_LOCATION.*conflicts/,
  );

  const invalid = [
    'not-a-url',
    'ftp://proxy.example/v1beta',
    'https://proxy.example/v1beta?query',
    'https://proxy.example/v1beta#fragment',
    'https://user:pass@proxy.example/v1beta',
    'https://proxy.example/prefix/v1beta1/projects/my-proj/locations/eu',
  ];
  for (const baseUrl of invalid) {
    assert.throws(
      () => parseGeminiEndpoint(baseUrl),
      error => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /GEMINI_BASE_URL/);
        return true;
      },
    );
  }
});
test('rejects blank credentials and project details in the adapter constructor', () => {
  const vertexOptions = {
    model: MODEL,
    vertexai: true,
    apiVersion: 'v1beta1',
    project: 'demo-proj',
    location: 'eu',
  } as const;
  assert.throws(
    () => new GeminiAdapter({ ...vertexOptions, project: ' ' }),
    { message: 'Vertex AI requires a non-blank project' },
  );
  assert.throws(
    () => new GeminiAdapter({ ...vertexOptions, location: ' ' }),
    { message: 'Vertex AI requires a non-blank location' },
  );
  assert.throws(
    () => new GeminiAdapter({ model: MODEL, vertexai: false, apiVersion: 'v1beta', apiKey: ' ' }),
    { message: 'Gemini API requires a non-blank API key' },
  );
});


function vertexAuthOptions() {
  return {
    authClient: {
      async getRequestHeaders() {
        return new Headers({ Authorization: 'Bearer vertex-test-token' });
      },
    } as never,
  };
}

test('sends Vertex AI requests through a full project endpoint and a project/location configuration', async () => {
  const fixture = await startDecisionFixture();
  fixture.answer = () => reply(decision(0.9, { model: MODEL }));
  try {
    const endpointCases = [
      parseGeminiEndpoint(`${fixture.baseUrl}/v1beta1/projects/demo-proj/locations/eu`),
      parseGeminiEndpoint(fixture.baseUrl, 'demo-proj', 'eu'),
    ];
    for (const endpoint of endpointCases) {
      const adapter = new GeminiAdapter({ model: MODEL, ...endpoint, googleAuthOptions: vertexAuthOptions() });
      assert.deepEqual(await adapter.decide(REQUEST), { probability: 0.9, model: MODEL });
      const sent = fixture.requests.at(-1)!;
      assert.equal(sent.method, 'POST');
      assert.equal(sent.path, '/v1beta1/projects/demo-proj/locations/eu/decisions');
      assert.equal(sent.authorization, 'Bearer vertex-test-token');
      assert.equal(sent.headers['x-goog-user-project'], 'demo-proj');
      assert.equal(sent.headers['x-goog-api-key'], undefined);
    }
  } finally {
    await fixture.close();
  }
});

test('keeps concurrent Gemini Decisions calls and observer exchanges local to each call', async () => {
  const fixture = await startDecisionFixture({ hold: true });
  fixture.answer = request => {
    const body = record(request.body, 'held request');
    const input = record(JSON.parse(body.input as string), 'request input');
    return reply(decision(input.id === 'first' ? 0.91 : 0.12, { model: `model-${input.id}` }));
  };
  try {
    const adapter = adapterFor(fixture);
    const first = exchangesOf();
    const second = exchangesOf();
    const firstRequest: DecisionRequest = { ...REQUEST, state: { id: 'first' } };
    const secondRequest: DecisionRequest = { ...REQUEST, state: { id: 'second' } };
    const pending = [
      adapter.decide(firstRequest, first.observer),
      adapter.decide(secondRequest, second.observer),
    ];
    await fixture.waitForRequests(2);
    assert.deepEqual(first.exchanges.map(exchange => exchange.type), ['request']);
    assert.deepEqual(second.exchanges.map(exchange => exchange.type), ['request']);
    fixture.releaseAll();
    const [firstOutcome, secondOutcome] = await Promise.all(pending);

    assert.deepEqual(firstOutcome, { probability: 0.91, model: 'model-first' });
    assert.deepEqual(secondOutcome, { probability: 0.12, model: 'model-second' });
    assert.deepEqual(first.exchanges.map(exchange => exchange.type), ['request', 'response']);
    assert.deepEqual(second.exchanges.map(exchange => exchange.type), ['request', 'response']);
    assert.ok(first.exchanges.every(exchange => !JSON.stringify(exchange).includes('second')));
    assert.ok(second.exchanges.every(exchange => !JSON.stringify(exchange).includes('first')));
  } finally {
    fixture.releaseAll();
    await fixture.close();
  }
});

test('selects Gemini through CR_BACKEND and rule settings and rejects unknown backends', async () => {
  const fixture = await startDecisionFixture();
  fixture.answer = () => reply(decision());
  try {
    const selectedByEnvironment = createDecisionResolver(geminiEnv(fixture))({});
    assert.ok(selectedByEnvironment.backend instanceof GeminiAdapter);
    await selectedByEnvironment.backend.decide(REQUEST);
    assert.equal(fixture.requests.at(-1)?.path, '/v1beta/decisions');

    const selectedByRule = createDecisionResolver({
      GEMINI_API_KEY: API_KEY,
      GEMINI_BASE_URL: fixture.baseUrl,
      CR_BACKEND: 'jev',
    })({ backend: 'gemini' });
    assert.ok(selectedByRule.backend instanceof GeminiAdapter);
    await selectedByRule.backend.decide(REQUEST);
    assert.equal(fixture.requests.at(-1)?.path, '/v1beta/decisions');

    assert.throws(
      () => createDecisionResolver({ CR_BACKEND: 'other' })({}),
      { message: "Unknown decision backend 'other'; supported backends: jev, openai, gemini" },
    );
  } finally {
    await fixture.close();
  }
});
test('applies rule backend settings over CR_BACKEND', () => {
  const runtime = createDecisionResolver({
    CR_BACKEND: 'gemini',
    GEMINI_API_KEY: API_KEY,
    TYPESAFE_API_KEY: 'jev-fixture-key',
  })({ backend: 'jev' });
  assert.ok(runtime.backend instanceof JevAdapter);
});


test('uses Gemini model and pricing precedence and accepts GOOGLE_API_KEY fallback', async () => {
  const fixture = await startDecisionFixture();
  fixture.answer = () => reply(decision());
  try {
    const defaults = createDecisionResolver(geminiEnv(fixture))({});
    assert.ok(defaults.backend instanceof GeminiAdapter);
    assert.deepEqual(defaults.pricing, { inputCostPerMillion: 0.1, outputCostPerMillion: 0 });
    await defaults.backend.decide(REQUEST);
    assert.equal(record(fixture.requests.at(-1)!.body, 'default request').model, MODEL);
    assert.equal(fixture.requests.at(-1)?.headers['x-goog-api-key'], API_KEY);

    const env = geminiEnv(fixture, {
      GEMINI_API_KEY: undefined,
      GOOGLE_API_KEY: 'google-fallback-key',
      GEMINI_DEFAULT_MODEL: ' env-model ',
      CR_INPUT_COST_PER_MILLION: '1.5',
      CR_OUTPUT_COST_PER_MILLION: '2.5',
    });
    const fromEnvironment = createDecisionResolver(env)({});
    assert.deepEqual(fromEnvironment.pricing, { inputCostPerMillion: 1.5, outputCostPerMillion: 2.5 });
    await fromEnvironment.backend.decide(REQUEST);
    assert.equal(record(fixture.requests.at(-1)!.body, 'environment request').model, 'env-model');
    assert.equal(fixture.requests.at(-1)?.headers['x-goog-api-key'], 'google-fallback-key');
    const ruleModel = createDecisionResolver(env)({ model: 'rule-model' });
    await ruleModel.backend.decide(REQUEST);
    assert.equal(record(fixture.requests.at(-1)!.body, 'rule-model request').model, 'rule-model');

    const fromRule = createDecisionResolver(env)({
      model: 'rule-model',
      inputCostPerMillion: 3,
      outputCostPerMillion: 4,
    });
    assert.deepEqual(fromRule.pricing, { inputCostPerMillion: 3, outputCostPerMillion: 4 });
    await fromRule.backend.decide(REQUEST);
    assert.equal(record(fixture.requests.at(-1)!.body, 'rule request').model, 'rule-model');

    const fromResolverOverrides = createDecisionResolver(env, undefined, {
      inputCostPerMillion: 5,
      outputCostPerMillion: 6,
    })({ inputCostPerMillion: 7, outputCostPerMillion: 8 });
    assert.deepEqual(fromResolverOverrides.pricing, { inputCostPerMillion: 5, outputCostPerMillion: 6 });
  } finally {
    await fixture.close();
  }
});
test('prefers GEMINI_API_KEY when both Gemini and Google API keys are set', async () => {
  const fixture = await startDecisionFixture();
  fixture.answer = () => reply(decision());
  try {
    const runtime = createDecisionResolver(geminiEnv(fixture, {
      GEMINI_API_KEY: 'preferred-gemini-key',
      GOOGLE_API_KEY: 'fallback-google-key',
    }))({});
    await runtime.backend.decide(REQUEST);
    assert.equal(fixture.requests.at(-1)?.headers['x-goog-api-key'], 'preferred-gemini-key');
  } finally {
    await fixture.close();
  }
});

test('ignores blank defaults shadowed by rule settings and rejects selected blank Gemini settings', async () => {
  const fixture = await startDecisionFixture();
  fixture.answer = () => reply(decision());
  try {
    const shadowedModel = createDecisionResolver(geminiEnv(fixture, { GEMINI_DEFAULT_MODEL: ' ' }))({
      model: 'rule-model',
    });
    await shadowedModel.backend.decide(REQUEST);
    assert.equal(record(fixture.requests.at(-1)!.body, 'shadowed model request').model, 'rule-model');

    const blankConfigurations: readonly {
      readonly env: Record<string, string | undefined>;
      readonly variable: string;
    }[] = [
      { env: geminiEnv(fixture, { GEMINI_BASE_URL: ' ' }), variable: 'GEMINI_BASE_URL' },
      {
        env: geminiEnv(fixture, { GEMINI_API_KEY: undefined, GOOGLE_API_KEY: ' ' }),
        variable: 'GOOGLE_API_KEY',
      },
      {
        env: geminiEnv(fixture, { GOOGLE_CLOUD_PROJECT: ' ' }),
        variable: 'GOOGLE_CLOUD_PROJECT',
      },
      {
        env: geminiEnv(fixture, { GOOGLE_CLOUD_PROJECT: 'demo-proj', GOOGLE_CLOUD_LOCATION: ' ' }),
        variable: 'GOOGLE_CLOUD_LOCATION',
      },
    ];
    for (const { env, variable } of blankConfigurations) {
      assert.throws(() => createDecisionResolver(env)({}), new RegExp(`${variable} is set but empty`));
    }
  } finally {
    await fixture.close();
  }
});

test('ignores invalid credentials for unselected Jev and OpenAI backends', () => {
  const runtime = createDecisionResolver({
    CR_BACKEND: 'gemini',
    GEMINI_API_KEY: API_KEY,
    TYPESAFE_API_KEY: '',
    OPENAI_API_KEY: '',
  })({});
  assert.ok(runtime.backend instanceof GeminiAdapter);
});


test('resolves Gemini settings lazily and permits Vertex resolution without an API key', () => {
  const missingKey = createDecisionResolver({ CR_BACKEND: 'gemini' });
  assert.doesNotThrow(() => createDecisionResolver({ CR_BACKEND: 'gemini' }));
  assert.throws(() => missingKey({}), { message: 'No decision API key: set GEMINI_API_KEY' });
  assert.throws(
    () => createDecisionResolver({ CR_BACKEND: 'gemini', GEMINI_API_KEY: ' ' })({}),
    /GEMINI_API_KEY is set but empty/,
  );

  const fromCloudEnvironment = createDecisionResolver({
    CR_BACKEND: 'gemini',
    GOOGLE_CLOUD_PROJECT: 'demo-proj',
    GOOGLE_CLOUD_LOCATION: 'eu',
  })({});
  assert.ok(fromCloudEnvironment.backend instanceof GeminiAdapter);

  const fromVertexUrl = createDecisionResolver({
    CR_BACKEND: 'gemini',
    GEMINI_BASE_URL: 'https://aiplatform.eu.rep.googleapis.com/v1beta1/projects/demo-proj/locations/eu',
  })({});
  assert.ok(fromVertexUrl.backend instanceof GeminiAdapter);
});
