export interface CoderulerVerification {
  durationMs: number;
  costUsd: number;
  status: "pass" | "violation";
}

export interface CoderulerRule {
  name: string;
  enabled: boolean;
  skipped: boolean;
  tags: string[];
  verifications: CoderulerVerification[];
}

export interface CoderulerReport {
  rules: CoderulerRule[];
}

export interface ImportResult {
  reportId: number;
  repositoryId: number;
  duplicate: boolean;
}

export interface Metrics {
  checks: number;
  violations: number;
  minMs: number | null;
  avgMs: number | null;
  maxMs: number | null;
  p90Ms: number | null;
  p99Ms: number | null;
  totalMs: number;
  totalCostUsd: number;
}

export interface EvaluationPoint {
  id: number;
  importedAt: string;
  checks: number;
  violations: number;
  costUsd: number;
}

export interface DailyChecks {
  date: string;
  count: number;
}

export interface RuleOutcome {
  checks: number;
  violations: number;
}

export interface RuleOverview extends Metrics {
  id: number;
  name: string;
  tags: string[];
  repositoryCount: number;
  reportCount: number;
}

export interface RepositoryOverview extends Metrics {
  id: number;
  name: string;
  ruleCount: number;
  reportCount: number;
  lastImportedAt: string;
}

export interface RuleReportSummary extends Metrics {
  id: number;
  repositoryId: number;
  repositoryName: string;
  importedAt: string;
  enabled: boolean;
  skipped: boolean;
  tags: string[];
}

export interface RuleDetails {
  rule: RuleOverview;
  reports: RuleReportSummary[];
  page: number;
  pageCount: number;
}
