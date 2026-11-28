import Link from "next/link";
import { Alert } from "@/components/arc/alert/alert";
import { MetricCard } from "@/components/arc/metric-card/metric-card";
import { ImportReport } from "@/components/dashboard/import-report";
import { RulesTable } from "@/components/dashboard/overview-tables";
import { getDatabase } from "@/lib/database";
import { listEvaluationHistory, listRepositories, listRules } from "@/lib/queries";
import { positiveInteger } from "./route-params";
import styles from "./page.module.css";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function RulesPage({ searchParams }: { searchParams: Promise<{ repositoryId?: string | string[] }> }) {
  const { repositoryId: rawRepositoryId } = await searchParams;
  const repositoryId = rawRepositoryId === undefined ? undefined : positiveInteger(rawRepositoryId);
  const db = getDatabase();
  const repositories = listRepositories(db);
  const selected = repositories.find((repository) => repository.id === repositoryId);

  if (repositoryId === null || (repositoryId !== undefined && !selected)) {
    return (
      <div className={styles.page}>
        <header className={styles.header}><h1 className={styles.title}>Rules</h1><ImportReport /></header>
        <section className={styles.issue} aria-labelledby="repository-scope-title">
          <h2 id="repository-scope-title" className={styles.sectionTitle}>Repository scope</h2>
          <Alert tone="danger" title={repositoryId === null ? "Invalid repository filter" : "Repository not found"}>Choose an imported repository from the Rules overview.</Alert>
          <Link className={styles.returnLink} href="/rules">View all rules</Link>
        </section>
      </div>
    );
  }

  const rules = listRules(db, repositoryId);
  const history = listEvaluationHistory(db, undefined, repositoryId);
  const checks = rules.reduce((sum, rule) => sum + rule.checks, 0);
  const violations = rules.reduce((sum, rule) => sum + rule.violations, 0);
  const checkTrend = history.map((point) => point.checks);
  const violationTrend = history.map((point) => point.violations);

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1 className={styles.title}>Rules</h1>
        <ImportReport initialRepository={selected?.name} />
      </header>
      <section className={styles.metrics} aria-label="Counts in repository scope">
        <MetricCard label="Rules" value={rules.length} />
        <MetricCard label="Repositories" value={selected ? 1 : repositories.length} />
        <MetricCard label="Checks" value={checks} trend={checkTrend} />
        <MetricCard label="Violations" value={violations} trend={violationTrend} />
      </section>
      <RulesTable rules={rules} repositories={repositories} repositoryId={repositoryId} />
    </div>
  );
}
