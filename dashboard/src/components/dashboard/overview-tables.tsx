"use client";

import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Button } from "@/components/arc/button/button";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Pagination } from "@/components/arc/pagination/pagination";
import { SearchField } from "@/components/arc/search-field/search-field";
import { SortableDataTable, type DataColumn, type SortState } from "@/components/arc/sortable-data-table/sortable-data-table";
import type { RepositoryOverview, RuleOverview } from "@/lib/types";
import { formatCost, formatCount, formatDuration, formatImportDate } from "./format";
import { RepositoryScope } from "./repository-scope";
import styles from "./record-tables.module.css";

const PAGE_SIZE = 25;
const names = new Intl.Collator("en-US", { numeric: true, sensitivity: "base" });
const RULE_SORT: SortState = { key: "avgMs", direction: "desc" };
const REPOSITORY_SORT: SortState = { key: "name", direction: "asc" };

type NamedRecord = { id: number; name: string };

interface OverviewTableProps<T extends NamedRecord> {
  rows: T[];
  columns: DataColumn<T>[];
  defaultSort: SortState;
  heading: string;
  noun: string;
  searchLabel: string;
  searchPlaceholder: string;
  matches: (row: T, query: string) => boolean;
  scopeKey?: string;
  scope?: ReactNode;
  clearScope?: (() => void) | undefined;
  emptyTitle: string;
  emptyDescription: string;
}

function compareRows<T extends NamedRecord>(left: T, right: T, sort: SortState): number {
  const a = left[sort.key as keyof T];
  const b = right[sort.key as keyof T];
  if (a == null || b == null) {
    if (a != null) return -1;
    if (b != null) return 1;
  } else {
    const comparison = typeof a === "number" && typeof b === "number" ? a - b : names.compare(String(a), String(b));
    if (comparison !== 0) return sort.direction === "asc" ? comparison : -comparison;
  }
  return names.compare(left.name, right.name) || (left.name < right.name ? -1 : left.name > right.name ? 1 : left.id - right.id);
}

function OverviewTable<T extends NamedRecord>({ rows, columns, defaultSort, heading, noun, searchLabel, searchPlaceholder, matches, scopeKey = "all", scope, clearScope, emptyTitle, emptyDescription }: OverviewTableProps<T>) {
  const [state, setState] = useState({ query: "", sort: defaultSort, page: 1, scopeKey });
  if (state.scopeKey !== scopeKey) setState({ ...state, scopeKey, page: 1 });
  const ordered = useMemo(() => {
    const query = state.query.trim().toLocaleLowerCase("en-US");
    return rows.filter((row) => matches(row, query)).sort((a, b) => compareRows(a, b, state.sort));
  }, [rows, state.query, state.sort, matches]);
  const pageCount = Math.max(1, Math.ceil(ordered.length / PAGE_SIZE));
  const page = state.scopeKey === scopeKey ? Math.min(state.page, pageCount) : 1;
  const start = (page - 1) * PAGE_SIZE;
  const visible = ordered.slice(start, start + PAGE_SIZE);
  const filtered = state.query.trim() !== "";
  const hasFilters = filtered || scopeKey !== "all";

  function clearFilters() {
    setState((current) => ({ ...current, query: "", page: 1 }));
    clearScope?.();
  }

  return (
    <section className={styles.region} aria-label={heading}>
      <h2 className={styles.heading}>{heading}</h2>
      <div className={scope ? styles.filters : styles.searchOnly}>
        <SearchField
          label={searchLabel}
          hideLabel
          placeholder={searchPlaceholder}
          value={state.query}
          onValueChange={(query) => setState((current) => ({ ...current, query, page: 1 }))}
          className={styles.searchInput}
        />
        {scope}
      </div>
      <p className={styles.resultCount} role="status" aria-atomic="true">
        {ordered.length === 0 ? `0 ${noun}` : `Showing ${formatCount(start + 1)} to ${formatCount(start + visible.length)} of ${formatCount(ordered.length)} ${noun}`}
      </p>
      <div className={styles.tableScroll} hidden={ordered.length === 0}>
        <SortableDataTable<T & Record<string, unknown>>
          rows={visible as (T & Record<string, unknown>)[]}
          columns={columns}
          rowKey="id"
          caption={heading}
          defaultSort={defaultSort}
          onSortChange={(sort) => setState((current) => ({ ...current, sort, page: 1 }))}
        />
      </div>
      {ordered.length === 0 && (
        <EmptyState
          title={filtered ? "No matching records" : emptyTitle}
          description={filtered ? "Try a different search or clear the filters." : emptyDescription}
          action={hasFilters ? <Button variant="secondary" type="button" onClick={clearFilters}>Clear filters</Button> : undefined}
        />
      )}
      {pageCount > 1 && <Pagination page={page} pageCount={pageCount} onPageChange={(next) => setState((current) => ({ ...current, page: next }))} label={`${heading} pages`} />}
    </section>
  );
}

function matchesRule(rule: RuleOverview, query: string): boolean {
  return rule.name.toLocaleLowerCase("en-US").includes(query) || rule.tags.some((tag) => tag.toLocaleLowerCase("en-US").includes(query));
}

function matchesRepository(repository: RepositoryOverview, query: string): boolean {
  return repository.name.toLocaleLowerCase("en-US").includes(query);
}

export function RulesTable({ rules, repositories, repositoryId, showScope = true, showRepositoryCount = true }: {
  rules: RuleOverview[];
  repositories: RepositoryOverview[];
  repositoryId?: number | undefined;
  showScope?: boolean | undefined;
  showRepositoryCount?: boolean | undefined;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const columns = useMemo<DataColumn<RuleOverview>[]>(() => [
    { key: "name", label: "Rule", width: 220, render: (_, rule) => <Link className={styles.recordLink} href={`/rules/${rule.id}${repositoryId === undefined ? "" : `?repositoryId=${repositoryId}`}`}>{rule.name}</Link> },
    ...(showRepositoryCount ? [{ key: "repositoryCount", label: "Repositories", numeric: true, width: 128, render: (_: unknown, rule: RuleOverview) => formatCount(rule.repositoryCount) }] : []),
    { key: "reportCount", label: "Reports", numeric: true, width: 96, render: (_, rule) => formatCount(rule.reportCount) },
    { key: "checks", label: "Checks", numeric: true, width: 96, render: (_, rule) => formatCount(rule.checks) },
    { key: "violations", label: "Violations", numeric: true, width: 108, render: (_, rule) => formatCount(rule.violations) },
    { key: "totalCostUsd", label: "Estimated cost", numeric: true, width: 132, render: (_, rule) => formatCost(rule.totalCostUsd) },
    { key: "avgMs", label: "Average time", numeric: true, width: 132, render: (_, rule) => formatDuration(rule.avgMs) },
    { key: "p99Ms", label: "P99 time", numeric: true, width: 104, render: (_, rule) => formatDuration(rule.p99Ms) },
  ], [repositoryId, showRepositoryCount]);

  return <OverviewTable
    rows={rules}
    columns={columns}
    defaultSort={RULE_SORT}
    heading="Rules in scope"
    noun="rules"
    searchLabel="Search rules"
    searchPlaceholder="Rule name or tag"
    matches={matchesRule}
    scopeKey={showScope && repositoryId !== undefined ? String(repositoryId) : "all"}
    scope={showScope ? <RepositoryScope repositories={repositories} repositoryId={repositoryId} /> : undefined}
    clearScope={showScope && repositoryId !== undefined ? () => router.push(pathname) : undefined}
    emptyTitle={repositoryId === undefined ? "No rules yet" : "No rules in this repository"}
    emptyDescription="Use Import report to add a CodeRuler report. Reports with no rules do not add rule records."
  />;
}

const repositoryColumns: DataColumn<RepositoryOverview>[] = [
  { key: "name", label: "Repository", width: 240, render: (_, repository) => <Link className={styles.recordLink} href={`/repositories/${repository.id}`}>{repository.name}</Link> },
  { key: "reportCount", label: "Reports", numeric: true, width: 104, render: (_, repository) => formatCount(repository.reportCount) },
  { key: "ruleCount", label: "Rules", numeric: true, width: 92, render: (_, repository) => formatCount(repository.ruleCount) },
  { key: "checks", label: "Checks", numeric: true, width: 104, render: (_, repository) => formatCount(repository.checks) },
  { key: "violations", label: "Violations", numeric: true, width: 116, render: (_, repository) => formatCount(repository.violations) },
  { key: "totalCostUsd", label: "Estimated cost", numeric: true, width: 140, render: (_, repository) => formatCost(repository.totalCostUsd) },
  { key: "lastImportedAt", label: "Last import", width: 200, render: (_, repository) => <time dateTime={repository.lastImportedAt}>{formatImportDate(repository.lastImportedAt)}</time> },
];

export function RepositoriesTable({ repositories }: { repositories: RepositoryOverview[] }) {
  return <OverviewTable
    rows={repositories}
    columns={repositoryColumns}
    defaultSort={REPOSITORY_SORT}
    heading="Repository records"
    noun="repositories"
    searchLabel="Search repositories"
    searchPlaceholder="Repository name"
    matches={matchesRepository}
    emptyTitle="No repositories yet"
    emptyDescription="Use Import report to add a repository and its first CodeRuler report."
  />;
}

