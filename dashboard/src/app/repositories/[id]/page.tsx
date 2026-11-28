import Link from "next/link";
import { notFound } from "next/navigation";
import { Alert } from "@/components/arc/alert/alert";
import { MetricCard } from "@/components/arc/metric-card/metric-card";
import { CostCard } from "@/components/dashboard/cost-card";
import { CheckHeatmap } from "@/components/dashboard/check-heatmap";
import { ImportReport } from "@/components/dashboard/import-report";
import { RulesTable } from "@/components/dashboard/overview-tables";
import { getDatabase } from "@/lib/database";
import { listDailyChecks, listEvaluationHistory, listRepositories, listRules } from "@/lib/queries";
import { positiveInteger } from "../../rules/route-params";
import styles from "./page.module.css";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RepositoryPageProps {
  params: Promise<{ id: string }>;
}

export default async function RepositoryPage({ params }: RepositoryPageProps) {
  const { id: rawId } = await params;
  const id = positiveInteger(rawId);
  if (id === null) notFound();

  const db = getDatabase();
  const repositories = listRepositories(db);
  const repository = repositories.find((item) => item.id === id);
  if (!repository) notFound();

  const rules = listRules(db, id);
  const history = listEvaluationHistory(db, undefined, id);
  const checkTrend = history.map((point) => point.checks);
  const violationTrend = history.map((point) => point.violations);
  const costTrend = history.map((point) => point.costUsd);
  const dailyChecks = listDailyChecks(db, undefined, id);

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.introduction}>
          <h1 className={styles.title}>{repository.name}</h1>
          <p className={styles.description}>All totals include every report imported for this repository.</p>
          <Link className={styles.returnLink} href="/repositories">Back to repositories</Link>
        </div>
        <ImportReport initialRepository={repository.name} />
      </header>

      <section className={styles.metrics} aria-label="Repository totals">
        <MetricCard label="Rules" value={repository.ruleCount} />
        <MetricCard label="Checks" value={repository.checks} trend={checkTrend} />
        <MetricCard label="Violations" value={repository.violations} trend={violationTrend} />
        <CostCard label="Estimated cost" value={repository.totalCostUsd} trend={costTrend} />
      </section>

      {repository.checks === 0 && (
        <Alert tone="info" title="No checks recorded">
          This repository has no check samples, so timing data is not available.
        </Alert>
      )}

      <section className={styles.region} aria-labelledby="checks-heatmap-title">
        <h2 id="checks-heatmap-title" className={styles.sectionTitle}>Checks per day</h2>
        <CheckHeatmap days={dailyChecks} scope={repository.name} />
      </section>

      <RulesTable rules={rules} repositories={repositories} repositoryId={id} showScope={false} showRepositoryCount={false} />
    </div>
  );
}
