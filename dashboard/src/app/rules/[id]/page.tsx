import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Alert } from "@/components/arc/alert/alert";
import { AnimatedCounter } from "@/components/arc/animated-counter/animated-counter";
import { Badge } from "@/components/arc/badge/badge";
import { Gauge } from "@/components/arc/gauge/gauge";
import { MetricCard } from "@/components/arc/metric-card/metric-card";
import { CostCard } from "@/components/dashboard/cost-card";
import { CheckHeatmap } from "@/components/dashboard/check-heatmap";
import { formatCount, formatDuration } from "@/components/dashboard/format";
import { RepositoryScope } from "@/components/dashboard/repository-scope";
import { RuleHistory } from "@/components/dashboard/rule-history";
import { RuleRangeControl } from "@/components/dashboard/rule-range";
import { getDatabase } from "@/lib/database";
import { getRule, getRuleOutcome, listDailyChecks, listEvaluationHistory, listRepositories } from "@/lib/queries";
import { parseRuleRange, rangeSince } from "@/lib/ranges";
import { positiveInteger } from "../route-params";
import styles from "./page.module.css";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RulePageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ repositoryId?: string | string[]; page?: string | string[]; range?: string | string[] }>;
}

export default async function RulePage({ params, searchParams }: RulePageProps) {
  const [{ id: rawId }, query] = await Promise.all([params, searchParams]);
  const id = positiveInteger(rawId);
  if (id === null) notFound();
  const repositoryId = query.repositoryId === undefined ? undefined : positiveInteger(query.repositoryId);
  const page = query.page === undefined ? 1 : positiveInteger(query.page);
  const range = parseRuleRange(query.range);

  if (repositoryId === null || page === null) {
    return (
      <div className={styles.page}>
        <header className={styles.header}><h1 className={styles.title}>Rule details</h1></header>
        <section className={styles.region} aria-labelledby="rule-filter-title">
          <h2 id="rule-filter-title" className={styles.sectionTitle}>Rule filters</h2>
          <Alert tone="danger" title="Invalid rule filters">Repository and page values must be positive integers. Clear the filters to continue.</Alert>
          <Link className={styles.returnLink} href={`/rules/${id}`}>Clear filters</Link>
        </section>
      </div>
    );
  }

  const db = getDatabase();
  const details = getRule(db, id, repositoryId, page);
  if (!details) notFound();
  if (details.page !== page) {
    const canonical = new URLSearchParams();
    if (repositoryId !== undefined) canonical.set("repositoryId", String(repositoryId));
    if (range !== "all") canonical.set("range", range);
    canonical.set("page", String(details.page));
    redirect(`/rules/${id}?${canonical.toString()}`);
  }

  const repositories = listRepositories(db);
  const evaluationHistory = listEvaluationHistory(db, id, repositoryId);
  const { rule } = details;
  const violationTrend = evaluationHistory.map((point) => point.violations);
  const costTrend = evaluationHistory.map((point) => point.costUsd);
  const costPerCheckTrend = evaluationHistory
    .filter((point) => point.checks > 0)
    .map((point) => point.costUsd / point.checks);
  const dailyChecks = listDailyChecks(db, id, repositoryId);
  const outcome = getRuleOutcome(db, id, repositoryId, rangeSince(range));
  const passed = outcome.checks - outcome.violations;
  const passRate = outcome.checks === 0 ? null : passed / outcome.checks * 100;
  const timings = [["Minimum", rule.minMs], ["Average", rule.avgMs], ["P90", rule.p90Ms], ["P99", rule.p99Ms]] as const;
  const returnHref = `/rules${repositoryId === undefined ? "" : `?repositoryId=${repositoryId}`}`;

  return (
    <div className={styles.page}>
      <div className={styles.layout}>
        <header className={styles.header}>
          <div className={styles.identity}>
            <h1 className={styles.title}>{rule.name}</h1>
            <Link className={styles.returnLink} href={returnHref}>Return to rules</Link>
          </div>
        </header>
        <div className={styles.content}>
          <div className={styles.scopeAndTags}>
            <RepositoryScope repositories={repositories} repositoryId={repositoryId} />
            <section className={styles.tagRegion} aria-labelledby="rule-tags-title">
              <h2 id="rule-tags-title" className={styles.tagTitle}>Tags in scope</h2>
              {rule.tags.length ? <ul className={styles.tags}>{rule.tags.map((tag) => <li key={tag}><Badge tone="neutral"><span className={styles.tagText}>{tag}</span></Badge></li>)}</ul> : <p className={styles.description}>No tags in this scope.</p>}
            </section>
          </div>
          <section className={styles.metrics} aria-label="Rule metrics">
            <MetricCard label="Violations" value={rule.violations} trend={violationTrend} />
            <CostCard label="Total estimated cost" value={rule.totalCostUsd} trend={costTrend} />
            <CostCard
              label="Average estimated cost per check"
              value={rule.checks === 0 ? null : rule.totalCostUsd / rule.checks}
              trend={costPerCheckTrend}
              maxDecimals={4}
            />
          </section>
        </div>
        <aside className={styles.aside}>
          <div className={styles.passRateCard}>
            <RuleRangeControl value={range} />
            {passRate === null ? (
              <Alert tone="info" title="No checks in this timeframe">Choose a longer timeframe or import a report.</Alert>
            ) : (
              <Gauge
                label="Pass rate"
                value={passRate}
                detail={`${formatCount(passed)} of ${formatCount(outcome.checks)} checks passed`}
                thresholds={[
                  { from: 0, tone: "danger", label: "Failing" },
                  { from: 50, tone: "warning", label: "Mixed" },
                  { from: 90, tone: "success", label: "Passing" },
                ]}
              />
            )}
          </div>
        </aside>
      </div>
      <section className={styles.region} aria-labelledby="checks-heatmap-title">
        <h2 id="checks-heatmap-title" className={styles.sectionTitle}>Checks per day</h2>
        <CheckHeatmap days={dailyChecks} scope={rule.name} />
      </section>
      <section className={styles.region} aria-labelledby="per-check-title">
        <div className={styles.regionHeader}>
          <h2 id="per-check-title" className={styles.sectionTitle}>Per-check duration</h2>
        </div>
        {rule.checks === 0 && <Alert tone="info" title="Timing values are not available">No checks were recorded for this rule in the selected scope. Disabled and skipped rules remain in import history.</Alert>}
        <div className={styles.timings}>
          {timings.map(([label, value]) => <div key={label} className={styles.timingValue}>
            {value === null ? <><span className={styles.timingLabel}>{label}</span><span className={styles.unavailable}>Not available</span></> : <AnimatedCounter label={label} value={value} decimals={3} suffix=" ms" animateOnView={false} locale="en-US" />}
          </div>)}
        </div>
        <dl className={styles.metadata}>
          <div><dt>Maximum</dt><dd>{formatDuration(rule.maxMs)}</dd></div>
          <div><dt>Reports in scope</dt><dd>{formatCount(rule.reportCount)}</dd></div>
        </dl>
      </section>
      <RuleHistory reports={details.reports} page={details.page} pageCount={details.pageCount} reportCount={rule.reportCount} />
    </div>
  );
}
