import type {
  AiUsage,
  Awaitable,
  GroupSubject,
  JsonValue,
  LineRange,
  LspTools,
  Rule,
  RuleSettings,
  ScopeSubject,
  Subject,
  TokenPricing,
  TokenUsage,
} from './rule.js';
import type { EvaluationResult, SuppressionConfig } from './suppressions.js';

export interface DiffChanges {
  readonly changedFiles: ReadonlySet<string>;
  readonly changedLines: ReadonlyMap<string, readonly LineRange[]>;
}

export interface Project {
  readonly root: string;
  glob(patterns: string | readonly string[]): Promise<readonly string[]>;
  hasFiles(patterns: string | readonly string[]): Promise<boolean>;
  stat(path: string): Promise<{ readonly kind: 'file' | 'directory' } | undefined>;
  readText(path: string): Promise<string>;
  readJson(path: string): Promise<JsonValue>;
  readYaml(path: string): Promise<readonly JsonValue[]>;
  readCsv(path: string, options?: CsvOptions): Promise<readonly CsvRow[]>;
  readSuppressions(): Promise<SuppressionConfig>;
}
export interface LspBackend extends LspTools {
  close(): Promise<void>;
}

export type LspBackendFactory = (project: Project, signal: AbortSignal) => Awaitable<LspBackend>;

export interface CsvOptions {
  readonly headers?: boolean;
  readonly delimiter?: string;
  readonly key?: string;
}

export type CsvRow = Readonly<Record<string, string>> | readonly string[];

export interface RuleSelection {
  readonly root: string;
  readonly explicit?: string;
  readonly name?: string;
  readonly invocationCwd: string;
}

export interface LoadedRule {
  readonly name: string;
  readonly ruleFile: string;
  readonly rule: Rule<unknown>;
}

export interface RuleLoader {
  load(selection: RuleSelection): Promise<readonly LoadedRule[]>;
}

export interface DecisionInstructions {
  readonly rule: string;
  readonly question: string;
  readonly examples?: { readonly good: readonly string[]; readonly bad: readonly string[] };
}

export interface DecisionRequest {
  readonly state: JsonValue;
  readonly instructions: DecisionInstructions;
}

export interface DecisionOutcome {
  readonly probability: number;
  readonly model: string;
  readonly usage?: TokenUsage;
}

export type DecisionExchange =
  | { readonly type: 'request'; readonly body: string }
  | { readonly type: 'response'; readonly status: number; readonly body: string }
  | { readonly type: 'usage'; readonly usage: AiUsage };

export type DecisionObserver = (exchange: DecisionExchange) => void;

export interface DecisionBackend {
  decide(request: DecisionRequest, observer?: DecisionObserver): Promise<DecisionOutcome>;
}

export interface DecisionRuntime {
  readonly backend: DecisionBackend;
  readonly threshold: number;
  readonly pricing: TokenPricing;
}

export interface RunContext {
  readonly project: Project;
  readonly isTarget: (filepath: string) => boolean;
  readonly createLspBackend?: LspBackendFactory;
  readonly createRubyLspBackend?: LspBackendFactory;
  readonly createTypescriptLspBackend?: LspBackendFactory;
  readonly changedFiles?: ReadonlySet<string>;
  readonly changedLines?: ReadonlyMap<string, readonly LineRange[]>;
  readonly concurrency: number;
  readonly resolveDecision: (settings: RuleSettings) => DecisionRuntime;
  readonly emit?: (event: RunEvent) => void;
}

export interface RuleEvaluation {
  readonly subject: Subject;
  readonly result: EvaluationResult;
}

export interface VerificationMetrics {
  readonly durationMs: number;
  readonly costUsd: number;
}

export type VerificationObserver = (
  evaluation: RuleEvaluation,
  metrics: VerificationMetrics,
) => void;

export interface RuleReport {
  readonly name: string;
  readonly ruleFile: string;
  readonly status: 'pass' | 'violation' | 'skipped';
  readonly durationMs: number;
  readonly reason?: string;
  readonly evaluations: readonly RuleEvaluation[];
}

export type RunEvent =
  | {
      readonly type: 'progress';
      readonly phase: 'selection' | 'evaluation';
      readonly completed: number;
      readonly total: number;
    }
  | { readonly type: 'rule'; readonly name: string; readonly ruleFile: string }
  | {
      readonly type: 'gate';
      readonly name: string;
      readonly enabled: boolean;
      readonly applies: boolean;
      readonly reason?: string;
    }
  | {
      readonly type: 'file';
      readonly evaluationId?: number;
      readonly name: string;
      readonly filepath: string;
      readonly selected: boolean;
      readonly reason?: string;
    }
  | {
      readonly type: 'scope';
      readonly name: string;
      readonly subject: ScopeSubject;
      readonly accepted: boolean;
      readonly reason?: string;
    }
  | { readonly type: 'group'; readonly name: string; readonly subject: GroupSubject }
  | { readonly type: 'evaluation'; readonly evaluationId: number; readonly name: string; readonly subject: Subject }
  | {
      readonly type: 'request';
      readonly evaluationId: number;
      readonly name: string;
      readonly subject: Subject;
      readonly body: string;
    }
  | {
      readonly type: 'response';
      readonly evaluationId: number;
      readonly name: string;
      readonly subject: Subject;
      readonly status: number;
      readonly body: string;
    }
  | {
      readonly type: 'usage';
      readonly evaluationId: number;
      readonly name: string;
      readonly subject: Subject;
      readonly usage: AiUsage;
    }
  | {
      readonly type: 'result';
      readonly evaluationId: number;
      readonly name: string;
      readonly subject: Subject;
      readonly result: EvaluationResult;
    }
  | {
      readonly type: 'trace';
      readonly evaluationId?: number;
      readonly name: string;
      readonly message: string;
      readonly details?: JsonValue;
    }
  | {
      readonly type: 'error';
      readonly evaluationId?: number;
      readonly name?: string;
      readonly stage: string;
      readonly message: string;
    };
