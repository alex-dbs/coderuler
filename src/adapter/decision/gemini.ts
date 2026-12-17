import type { Decisions, GoogleGenAI, GoogleGenAIOptions } from '@google/genai';

import type {
  DecisionBackend,
  DecisionObserver,
  DecisionOutcome,
  DecisionRequest,
} from '../../app/ports.js';
import { isRecord } from '../../app/validate.js';

export interface GeminiEndpoint {
  readonly vertexai: boolean;
  readonly apiVersion: string;
  readonly baseUrl?: string;
  readonly project?: string;
  readonly location?: string;
}

export interface GeminiOptions extends GeminiEndpoint {
  readonly model: string;
  readonly apiKey?: string;
  readonly googleAuthOptions?: GoogleGenAIOptions['googleAuthOptions'];
}

const QUESTION_NAME = 'follows_instructions';
const TIMEOUT_MS = 30_000;
const REDACTED = '[REDACTED]';
const URL_LABEL = 'Decision base URL (GEMINI_BASE_URL)';

type GeminiDecisionResponse = Decisions.CreateDecisionResponse & {
  readonly sdkHttpResponse?: { readonly responseInternal?: { readonly status: number } };
};

function validatedUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`${URL_LABEL} is not an absolute URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${URL_LABEL} must use http or https`);
  }
  if (rawUrl.includes('?') || rawUrl.includes('#')) {
    throw new Error(`${URL_LABEL} must not carry a query or a fragment`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error(`${URL_LABEL} must not embed credentials`);
  }
  return url;
}

function baseUrlOf(baseUrl: string): string {
  validatedUrl(baseUrl);
  return baseUrl;
}

function decodedSegment(segment: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    throw new Error(`${URL_LABEL} contains an invalid Vertex AI project or location`);
  }
  if (decoded.trim() === '') {
    throw new Error(`${URL_LABEL} must include a non-blank Vertex AI project and location`);
  }
  return decoded;
}

export function parseGeminiEndpoint(
  rawUrl?: string,
  envProject?: string,
  envLocation?: string,
): GeminiEndpoint {
  if (rawUrl === undefined) {
    if (envProject !== undefined) {
      return {
        vertexai: true,
        apiVersion: 'v1beta1',
        project: envProject,
        location: envLocation ?? 'global',
      };
    }
    if (envLocation !== undefined) {
      throw new Error('GOOGLE_CLOUD_LOCATION requires GOOGLE_CLOUD_PROJECT');
    }
    return {
      vertexai: false,
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiVersion: 'v1beta',
    };
  }

  const url = validatedUrl(rawUrl);
  const pathname = url.pathname.replace(/\/+$/, '');
  const vertexMatch = /^(\/.*)?\/(v[0-9]+(?:(?:alpha|beta)[0-9]*)?)\/projects\/([^/]+)\/locations\/([^/]+)$/.exec(pathname);
  if (vertexMatch !== null) {
    if (vertexMatch[1] !== undefined && vertexMatch[1] !== '') {
      throw new Error(`${URL_LABEL} must not include a path prefix before the Vertex AI API version`);
    }
    const project = decodedSegment(vertexMatch[3]!);
    const location = decodedSegment(vertexMatch[4]!);
    if (envProject !== undefined && envProject !== project) {
      throw new Error(`GOOGLE_CLOUD_PROJECT ('${envProject}') conflicts with GEMINI_BASE_URL project ('${project}')`);
    }
    if (envLocation !== undefined && envLocation !== location) {
      throw new Error(`GOOGLE_CLOUD_LOCATION ('${envLocation}') conflicts with GEMINI_BASE_URL location ('${location}')`);
    }
    return { vertexai: true, baseUrl: url.origin, apiVersion: vertexMatch[2]!, project, location };
  }

  const versionMatch = /^(.*)\/(v[0-9]+(?:(?:alpha|beta)[0-9]*)?)$/.exec(pathname);
  const prefix = versionMatch === null ? pathname : versionMatch[1] ?? '';
  const apiVersion = versionMatch?.[2] ?? (envProject === undefined ? 'v1beta' : 'v1beta1');
  if (envProject !== undefined) {
    if (prefix !== '') {
      throw new Error(`${URL_LABEL} must not include a path prefix when GOOGLE_CLOUD_PROJECT is set`);
    }
    return {
      vertexai: true,
      baseUrl: url.origin,
      apiVersion,
      project: envProject,
      location: envLocation ?? 'global',
    };
  }
  if (envLocation !== undefined) {
    throw new Error('GOOGLE_CLOUD_LOCATION requires GOOGLE_CLOUD_PROJECT');
  }
  return { vertexai: false, baseUrl: `${url.origin}${prefix}`, apiVersion };
}

function redactionNeedles(apiKey: string | undefined): readonly string[] {
  if (apiKey === undefined || apiKey === '') return [];
  const escaped = JSON.stringify(apiKey).slice(1, -1);
  return escaped === apiKey ? [apiKey] : [escaped, apiKey];
}

function redact(text: string, needles: readonly string[]): string {
  let redacted = text;
  for (const needle of needles) redacted = redacted.replaceAll(needle, REDACTED);
  return redacted;
}

function formattedInstructions(request: DecisionRequest): string {
  const { rule, question, examples } = request.instructions;
  const sections = [`Rule:\n${rule}`];
  if (examples?.good !== undefined && examples.good.length > 0) {
    sections.push(`Good examples (the rule is respected):\n${JSON.stringify(examples.good)}`);
  }
  if (examples?.bad !== undefined && examples.bad.length > 0) {
    sections.push(`Bad examples (the rule is not respected):\n${JSON.stringify(examples.bad)}`);
  }
  sections.push(question);
  return sections.join('\n\n');
}

function readDecision(data: unknown, fallbackModel: string): DecisionOutcome {
  if (!isRecord(data)) throw new Error('Decision response is not a JSON object');
  const model = typeof data.model === 'string' && data.model.trim() !== '' ? data.model : fallbackModel;
  if (!isRecord(data.answers)) throw new Error('Decision response carries no answers');
  const answer = data.answers[QUESTION_NAME];
  if (!isRecord(answer)) {
    throw new Error(`Decision response carries no '${QUESTION_NAME}' answer`);
  }
  if (answer.type !== 'noul') {
    throw new Error(`Decision response '${QUESTION_NAME}' answer is not a noul answer`);
  }
  const probability = answer.noul;
  if (typeof probability !== 'number' || !Number.isFinite(probability) || probability < 0 || probability > 1) {
    throw new Error(`Decision response '${QUESTION_NAME}' answer is not a probability between 0 and 1`);
  }
  const rawUsage = data.usage;
  if (rawUsage === undefined) return { probability, model };
  if (!isRecord(rawUsage)) throw new Error('Decision response usage must be an object');
  const inputTokens = rawUsage.total_input_tokens;
  const outputTokens = rawUsage.total_output_tokens ?? 0;
  if (
    typeof inputTokens !== 'number' || !Number.isSafeInteger(inputTokens) || inputTokens < 0 ||
    typeof outputTokens !== 'number' || !Number.isSafeInteger(outputTokens) || outputTokens < 0
  ) {
    throw new Error('Decision response usage must carry nonnegative safe integer total_input_tokens and total_output_tokens');
  }
  return { probability, model, usage: { inputTokens, outputTokens } };
}

export class GeminiAdapter implements DecisionBackend {
  #client: GoogleGenAI | undefined;
  readonly #apiKey: string | undefined;
  readonly #apiVersion: string;
  readonly #baseUrl: string | undefined;
  readonly #googleAuthOptions: GoogleGenAIOptions['googleAuthOptions'];
  readonly #location: string | undefined;
  readonly #model: string;
  readonly #needles: readonly string[];
  readonly #project: string | undefined;
  readonly #vertexai: boolean;

  constructor(options: GeminiOptions) {
    const { model, apiKey, apiVersion, baseUrl, googleAuthOptions, location, project, vertexai } = options;
    this.#model = model;
    this.#apiVersion = apiVersion;
    this.#baseUrl = baseUrl === undefined ? undefined : baseUrlOf(baseUrl);
    this.#vertexai = vertexai;
    this.#project = project;
    this.#location = location;
    this.#apiKey = apiKey;
    this.#googleAuthOptions = googleAuthOptions;
    this.#needles = redactionNeedles(apiKey);
    if (vertexai) {
      if (project === undefined || project.trim() === '') throw new Error('Vertex AI requires a non-blank project');
      if (location === undefined || location.trim() === '') throw new Error('Vertex AI requires a non-blank location');
    } else if (apiKey === undefined || apiKey.trim() === '') {
      throw new Error('Gemini API requires a non-blank API key');
    }
  }

  async decide(request: DecisionRequest, observer?: DecisionObserver): Promise<DecisionOutcome> {
    const payload = {
      model: this.#model,
      input: JSON.stringify(request.state)!,
      questions: {
        [QUESTION_NAME]: {
          type: 'noul' as const,
          instructions: formattedInstructions(request),
        },
      },
    };
    const observedPayload = {
      ...payload,
      input: redact(payload.input, this.#needles),
      questions: {
        [QUESTION_NAME]: {
          ...payload.questions[QUESTION_NAME],
          instructions: redact(payload.questions[QUESTION_NAME].instructions, this.#needles),
        },
      },
    };
    observer?.({
      type: 'request',
      body: redact(JSON.stringify(observedPayload), this.#needles),
    });

    let result: GeminiDecisionResponse;
    try {
      // Keep deterministic decision runs from loading the SDK.
      const sdk = await import('@google/genai');
      const httpOptions: GoogleGenAIOptions['httpOptions'] = {
        timeout: TIMEOUT_MS,
        ...(this.#baseUrl === undefined ? {} : { baseUrl: this.#baseUrl }),
        ...(this.#vertexai ? { headers: { 'X-Goog-User-Project': this.#project! } } : {}),
      };
      let clientOptions: GoogleGenAIOptions;
      if (this.#vertexai) {
        clientOptions = {
          vertexai: true,
          apiVersion: this.#apiVersion,
          project: this.#project!,
          location: this.#location!,
          ...(this.#googleAuthOptions === undefined
            ? {}
            : { googleAuthOptions: { ...this.#googleAuthOptions } }),
          httpOptions,
        };
      } else {
        clientOptions = {
          vertexai: false,
          apiVersion: this.#apiVersion,
          apiKey: this.#apiKey!,
          httpOptions,
        };
      }
      const client = this.#client ??= new sdk.GoogleGenAI(clientOptions);
      result = await client.decisions.create(payload, {
        timeout: TIMEOUT_MS,
        maxRetries: 2,
        fetchOptions: { redirect: 'manual' },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (isRecord(error) && typeof error.status === 'number') {
        let body = message;
        if (error.error !== undefined) {
          body = JSON.stringify(error.error) ?? message;
        } else if (typeof error.body === 'string' && error.body !== '') {
          body = error.body;
        }
        observer?.({ type: 'response', status: error.status, body: redact(body, this.#needles) });
        throw new Error(`Decision request failed with HTTP ${error.status}`);
      }
      if (error instanceof Error && error.name === 'APIConnectionTimeoutError') {
        throw new Error(`Decision request timed out after ${TIMEOUT_MS} ms`);
      }
      if (
        error instanceof Error &&
        error.name === 'APIConnectionError' &&
        error.cause instanceof Error &&
        error.cause.name === 'ConnectionError'
      ) {
        throw new Error('Decision request failed: network error');
      }
      throw new Error(`Decision request failed: ${redact(message, this.#needles)}`);
    }

    let status = 200;
    let responseBody: unknown = result;
    if (isRecord(result)) {
      status = result.sdkHttpResponse?.responseInternal?.status ?? 200;
      const { sdkHttpResponse: _http, ...rest } = result;
      responseBody = rest;
    }
    observer?.({
      type: 'response',
      status,
      body: redact(JSON.stringify(responseBody) ?? '', this.#needles),
    });
    return readDecision(responseBody, this.#model);
  }
}
