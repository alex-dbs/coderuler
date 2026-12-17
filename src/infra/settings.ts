import { GeminiAdapter, parseGeminiEndpoint } from '../adapter/decision/gemini.js';
import { JevAdapter } from '../adapter/decision/jev.js';
import { OpenAIAdapter } from '../adapter/decision/openai.js';
import type { DecisionRuntime } from '../app/ports.js';
import type { RuleSettings, TokenPricing } from '../app/rule.js';

const DEFAULT_BACKEND = 'jev';
const DEFAULT_MODEL = 'jev-latest';
const DEFAULT_BASE_URL = 'https://api.typesafe.ai';
const OPENAI_DEFAULT_MODEL = 'gpt-6-luna';
const OPENAI_DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const GEMINI_DEFAULT_MODEL = 'gemini-decision-2';
const DEFAULT_THRESHOLD = 0.4;
const DEFAULT_INPUT_COST_PER_MILLION = 0.042;
const OPENAI_DEFAULT_INPUT_COST_PER_MILLION = 0.10;
const GEMINI_DEFAULT_INPUT_COST_PER_MILLION = 0.10;
const DEFAULT_OUTPUT_COST_PER_MILLION = 0;
const THRESHOLD_MESSAGE = 'must be a number between 0 and 1';
const DECIMAL = /^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$/;

type Env = Readonly<Record<string, string | undefined>>;
type Backend = NonNullable<RuleSettings['backend']>;

function validateThreshold(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(`${label} ${THRESHOLD_MESSAGE}, got ${String(value)}`);
  }
  return value;
}

function parseThreshold(value: string, label: string): number {
  const trimmed = value.trim();
  if (!DECIMAL.test(trimmed)) throw new RangeError(`${label} ${THRESHOLD_MESSAGE}, got ${JSON.stringify(value)}`);
  return validateThreshold(Number(trimmed), label);
}

function validatePrice(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a finite nonnegative number, got ${String(value)}`);
  }
  return value;
}

function price(
  override: number | undefined,
  ruleValue: number | undefined,
  env: Env,
  name: string,
  fallback: number,
): number {
  if (override !== undefined) return override;
  if (ruleValue !== undefined) return ruleValue;
  const raw = setting(env, name);
  if (raw === undefined) return fallback;
  if (!DECIMAL.test(raw)) throw new RangeError(`${name} must be a finite nonnegative decimal number`);
  return validatePrice(Number(raw), name);
}

function setting(env: Env, name: string): string | undefined {
  const value = env[name];
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed === '') throw new Error(`${name} is set but empty`);
  return trimmed;
}

function parseBackend(value: string): Backend {
  if (value === 'jev' || value === 'openai' || value === 'gemini') return value;
  throw new Error(`Unknown decision backend '${value}'; supported backends: jev, openai, gemini`);
}

function defaultInputCost(backend: Backend): number {
  switch (backend) {
    case 'gemini':
      return GEMINI_DEFAULT_INPUT_COST_PER_MILLION;
    case 'openai':
      return OPENAI_DEFAULT_INPUT_COST_PER_MILLION;
    case 'jev':
      return DEFAULT_INPUT_COST_PER_MILLION;
  }
}

export function createDecisionResolver(
  env: Env,
  thresholdOverride?: number,
  pricingOverrides?: Partial<TokenPricing>,
): (settings: RuleSettings) => DecisionRuntime {
  const flagThreshold = thresholdOverride === undefined ? undefined : validateThreshold(thresholdOverride, '--threshold');
  const inputOverride = pricingOverrides?.inputCostPerMillion;
  const outputOverride = pricingOverrides?.outputCostPerMillion;
  if (inputOverride !== undefined) validatePrice(inputOverride, '--input-cost-per-million');
  if (outputOverride !== undefined) validatePrice(outputOverride, '--output-cost-per-million');

  return settings => {
    const backend = parseBackend(settings.backend ?? setting(env, 'CR_BACKEND') ?? DEFAULT_BACKEND);
    let threshold: number;
    if (flagThreshold !== undefined) {
      threshold = flagThreshold;
    } else if (settings.threshold !== undefined) {
      threshold = validateThreshold(settings.threshold, 'rule.settings.threshold');
    } else {
      const raw = setting(env, 'CR_THRESHOLD');
      threshold = raw === undefined ? DEFAULT_THRESHOLD : parseThreshold(raw, 'CR_THRESHOLD');
    }

    if (settings.inputCostPerMillion !== undefined) {
      validatePrice(settings.inputCostPerMillion, 'rule.settings.inputCostPerMillion');
    }
    if (settings.outputCostPerMillion !== undefined) {
      validatePrice(settings.outputCostPerMillion, 'rule.settings.outputCostPerMillion');
    }
    const pricing: TokenPricing = {
      inputCostPerMillion: price(
        inputOverride, settings.inputCostPerMillion, env, 'CR_INPUT_COST_PER_MILLION',
        defaultInputCost(backend),
      ),
      outputCostPerMillion: price(
        outputOverride, settings.outputCostPerMillion, env, 'CR_OUTPUT_COST_PER_MILLION', DEFAULT_OUTPUT_COST_PER_MILLION,
      ),
    };

    if (backend === 'gemini') {
      const model = settings.model ?? setting(env, 'GEMINI_DEFAULT_MODEL') ?? GEMINI_DEFAULT_MODEL;
      const endpoint = parseGeminiEndpoint(
        setting(env, 'GEMINI_BASE_URL'),
        setting(env, 'GOOGLE_CLOUD_PROJECT'),
        setting(env, 'GOOGLE_CLOUD_LOCATION'),
      );
      const apiKey = endpoint.vertexai
        ? undefined
        : setting(env, 'GEMINI_API_KEY') ?? setting(env, 'GOOGLE_API_KEY');
      if (!endpoint.vertexai && apiKey === undefined) {
        throw new Error('No decision API key: set GEMINI_API_KEY');
      }
      return {
        backend: new GeminiAdapter({
          model,
          ...endpoint,
          ...(apiKey === undefined ? {} : { apiKey }),
        }),
        threshold,
        pricing,
      };
    }

    const isOpenAI = backend === 'openai';
    const model = settings.model ??
      setting(env, isOpenAI ? 'OPENAI_DEFAULT_MODEL' : 'TYPESAFE_DEFAULT_MODEL') ??
      (isOpenAI ? OPENAI_DEFAULT_MODEL : DEFAULT_MODEL);
    const baseUrl = setting(env, isOpenAI ? 'OPENAI_BASE_URL' : 'TYPESAFE_BASE_URL') ??
      (isOpenAI ? OPENAI_DEFAULT_BASE_URL : DEFAULT_BASE_URL);
    const apiKeyName = isOpenAI ? 'OPENAI_API_KEY' : 'TYPESAFE_API_KEY';
    const apiKey = setting(env, apiKeyName);
    if (apiKey === undefined) throw new Error(`No decision API key: set ${apiKeyName}`);

    if (isOpenAI) {
      return { backend: new OpenAIAdapter({ model, baseUrl, apiKey }), threshold, pricing };
    }
    return { backend: new JevAdapter({ model, baseUrl, apiKey }), threshold, pricing };
  };
}
