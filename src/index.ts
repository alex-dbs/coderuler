export { Rule, isDiffMode, isInDiff } from './app/rule.js';
export { test } from './app/rule-tests.js';
export type { RuleTestCase } from './app/rule-tests.js';
export type {
  AiExamples,
  AiOptions,
  AiUsage,
  Awaitable,
  CheckContext,
  CheckResult,
  DocumentSymbol,
  Evaluator,
  Grouping,
  GroupSubject,
  Hover,
  JsonValue,
  LineRange,
  Location,
  LspCall,
  LspCallOptions,
  LspOptions,
  LspReferenceOptions,
  LspTarget,
  LspTools,
  PredicateResult,
  ProjectContext,
  RuleSettings,
  ScopeMatch,
  ScopeSelector,
  ScopeSubject,
  Selection,
  SelectionContext,
  SourceFile,
  Subject,
  SymbolInformation,
  TokenPricing,
  TokenUsage,
  ViolationLocation,
  WorkspaceSymbol,
} from './app/rule.js';
export type {
  EvaluationResult,
  SuppressionConfig,
  SuppressionEntry,
  SuppressedLocation,
} from './app/suppressions.js';

export { ai, pass, regex, violation } from './app/evaluators.js';
export type { RegexOptions } from './app/evaluators.js';

export type {
  CsvOptions,
  DiffChanges,
  CsvRow,
  DecisionBackend,
  DecisionExchange,
  DecisionInstructions,
  DecisionObserver,
  DecisionOutcome,
  DecisionRequest,
  DecisionRuntime,
  LoadedRule,
  LspBackend,
  LspBackendFactory,
  Project,
  RuleEvaluation,
  RuleLoader,
  RuleReport,
  RuleSelection,
  RunContext,
  RunEvent,
} from './app/ports.js';

import { astGrep, parseAst } from './adapter/scope/astgrep.js';
import { csv } from './adapter/scope/csv.js';
import { file } from './adapter/scope/file.js';
import { json } from './adapter/scope/json.js';
import { protobuf } from './adapter/scope/protobuf.js';
import { yaml } from './adapter/scope/yaml.js';

export { createAstGrepLanguageRegistrations } from './adapter/scope/astgrep-languages.js';
export { parseAst };
export type { AstGrepScopeOptions } from './adapter/scope/astgrep.js';
export type { Edit, NapiConfig, Pos, Range, SgNode, SgRoot } from '@ast-grep/napi';

export const scopes = { file, json, yaml, csv, astGrep, protobuf };
