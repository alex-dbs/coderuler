import Link from "next/link";
import { Alert } from "@/components/arc/alert/alert";
import { MetricCard } from "@/components/arc/metric-card/metric-card";
import { CostCard } from "@/components/dashboard/cost-card";
import { ImportReport } from "@/components/dashboard/import-report";
import { CheckHeatmap } from "@/components/dashboard/check-heatmap";
import { RepositoriesTable, RulesTable } from "@/components/dashboard/overview-tables";
import { getDatabase } from "@/lib/database";
import { listDailyChecks, listEvaluationHistory, listRepositories, listRules } from "@/lib/queries";
import { positiveInteger } from "./rules/route-params";
import styles from "./page.module.css";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function HomePage({ searchParams }: { searchParams: Promise<{ repositoryId?: string | string[] }> }) {
  const { repositoryId: rawRepositoryId } = await searchParams;
  const requestedRepositoryId = rawRepositoryId === undefined ? undefined : positiveInteger(rawRepositoryId);
  const db = getDatabase();
  const repositories = listRepositories(db);
  const selectedRepository = requestedRepositoryId == null
    ? undefined
    : repositories.find((repository) => repository.id === requestedRepositoryId);
  const repositoryId = selectedRepository?.id;
  let scopeError: string | null = null;
  if (rawRepositoryId !== undefined) {
    if (requestedRepositoryId === null) {
      scopeError = "The repository filter is invalid.";
    } else if (selectedRepository === undefined) {
      scopeError = "The selected repository was not found.";
    }
  }
  const rules = listRules(db, repositoryId);
  let allChecks = 0;
  let allViolations = 0;
  let estimatedCost = 0;
  for (const repository of repositories) {
    allChecks += repository.checks;
    allViolations += repository.violations;
    estimatedCost += repository.totalCostUsd;
  }
  const checks = selectedRepository?.checks ?? allChecks;
  const violations = selectedRepository?.violations ?? allViolations;
  const history = listEvaluationHistory(db);
  const scopedHistory = repositoryId === undefined ? history : listEvaluationHistory(db, undefined, repositoryId);
  const checkTrend = scopedHistory.map((point) => point.checks);
  const violationTrend = scopedHistory.map((point) => point.violations);
  const costTrend = history.map((point) => point.costUsd);
  const dailyChecks = listDailyChecks(db, undefined, repositoryId);

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1 className={styles.title}>Overview</h1>
        <ImportReport initialRepository={selectedRepository?.name} />
      </header>

      {scopeError && (
        <section className={styles.scopeIssue} aria-labelledby="scope-error-title">
          <Alert tone="danger" title="Repository filter unavailable">
            {scopeError} Choose an imported repository or clear the filter.
          </Alert>
          <Link className={styles.returnLink} href="/">Clear repository filter</Link>
        </section>
      )}

      <section className={styles.countRegion} aria-labelledby="overview-counts-title">
        <h2 id="overview-counts-title" className={styles.sectionTitle}>All-history totals</h2>
        <div className={styles.counts}>
          <MetricCard label="Rules" value={rules.length} />
          <MetricCard label="Repositories" value={repositories.length} />
          <MetricCard label="Checks" value={checks} trend={checkTrend} />
          <MetricCard label="Violations" value={violations} trend={violationTrend} />
          <CostCard label="Estimated cost" value={estimatedCost} trend={costTrend} />
        </div>
      </section>

      <section className={styles.countRegion} aria-labelledby="checks-heatmap-title">
        <h2 id="checks-heatmap-title" className={styles.sectionTitle}>Checks per day</h2>
        <CheckHeatmap days={dailyChecks} scope={selectedRepository?.name} />
      </section>

      <RulesTable rules={rules} repositories={repositories} repositoryId={repositoryId} />
      <RepositoriesTable repositories={repositories} />
    </div>
  );
}
