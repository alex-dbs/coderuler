"use client";

import Link from "next/link";
import { useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Badge } from "@/components/arc/badge/badge";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Pagination } from "@/components/arc/pagination/pagination";
import { SortableDataTable, type DataColumn } from "@/components/arc/sortable-data-table/sortable-data-table";
import type { RuleReportSummary } from "@/lib/types";
import { formatCost, formatCount, formatDuration, formatImportDate } from "./format";
import styles from "./record-tables.module.css";

type HistoryRow = RuleReportSummary & Record<string, unknown>;

const columns: DataColumn<HistoryRow>[] = [
  { key: "repositoryName", label: "Repository", sortable: false, width: "24%", render: (_, report) => <Link className={styles.recordLink} href={`/rules?repositoryId=${report.repositoryId}`}>{report.repositoryName}</Link> },
  { key: "importedAt", label: "Imported", sortable: false, render: (_, report) => <time dateTime={report.importedAt}>{formatImportDate(report.importedAt)}</time> },
  { key: "enabled", label: "Report state", sortable: false, render: (_, report) => <span className={styles.reportState}><Badge tone="neutral">{report.enabled ? "Enabled" : "Disabled"}</Badge><Badge tone="neutral">{report.skipped ? "Skipped" : "Not skipped"}</Badge></span> },
  { key: "checks", label: "Checks", numeric: true, sortable: false, render: (_, report) => formatCount(report.checks) },
  { key: "violations", label: "Violations", numeric: true, sortable: false, render: (_, report) => formatCount(report.violations) },
  { key: "totalCostUsd", label: "Estimated cost", numeric: true, sortable: false, render: (_, report) => formatCost(report.totalCostUsd) },
  { key: "avgMs", label: "Average time", numeric: true, sortable: false, render: (_, report) => formatDuration(report.avgMs) },
  { key: "p99Ms", label: "P99 time", numeric: true, sortable: false, render: (_, report) => formatDuration(report.p99Ms) },
];

export function RuleHistory({ reports, page, pageCount, reportCount }: { reports: RuleReportSummary[]; page: number; pageCount: number; reportCount: number }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();

  function changePage(next: number) {
    if (pending || next === page) return;
    const params = new URLSearchParams(searchParams.toString());
    params.set("page", String(next));
    startTransition(() => router.push(`${pathname}?${params.toString()}`, { scroll: false }));
  }

  const start = (page - 1) * 25;
  return (
    <section className={styles.region} aria-labelledby="import-history-title" aria-busy={pending}>
      <h2 id="import-history-title" className={styles.heading}>Import history</h2>
      <p className={styles.resultCount} role="status" aria-atomic="true">
        {pending ? "Loading import history." : reports.length ? `Showing ${formatCount(start + 1)} to ${formatCount(start + reports.length)} of ${formatCount(reportCount)} reports` : "0 reports"}
      </p>
      {reports.length ? (
        <div className={styles.tableScroll}>
          <SortableDataTable rows={reports as HistoryRow[]} columns={columns} rowKey="id" caption="Rule import history, most recent import first" />
        </div>
      ) : <EmptyState title="No imports in this scope" description="Choose another repository scope to see this rule's imported reports." />}
      {pageCount > 1 && <Pagination page={page} pageCount={pageCount} onPageChange={changePage} label="Import history pages" />}
    </section>
  );
}
