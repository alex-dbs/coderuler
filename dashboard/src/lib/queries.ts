import type { DatabaseSync } from "node:sqlite";
import type {
  CoderulerReport,
  DailyChecks,
  EvaluationPoint,
  ImportResult,
  RepositoryOverview,
  RuleDetails,
  RuleOutcome,
  RuleOverview,
  RuleReportSummary,
} from "./types";

const REPORTS_PER_PAGE = 25;

const METRIC_COLUMNS = `
  COALESCE(m.checks, 0) AS checks,
  COALESCE(m.violations, 0) AS violations,
  m.minMs, m.avgMs, m.maxMs, m.p90Ms, m.p99Ms,
  COALESCE(m.totalMs, 0) AS totalMs,
  COALESCE(m.totalCostUsd, 0) AS totalCostUsd
`;

// Each caller supplies only a group ID and raw samples, before any metadata joins.
function metricsCte(samplesSql: string): string {
  return `
    ranked_samples AS (
      SELECT group_id, duration_ms, cost_usd, status,
        ROW_NUMBER() OVER (PARTITION BY group_id ORDER BY duration_ms) AS sample_rank,
        COUNT(*) OVER (PARTITION BY group_id) AS sample_count
      FROM (${samplesSql}) AS samples
    ),
    metrics AS (
      SELECT group_id,
        COUNT(*) AS checks,
        SUM(CASE WHEN status = 'violation' THEN 1 ELSE 0 END) AS violations,
        MIN(duration_ms) AS minMs,
        AVG(duration_ms) AS avgMs,
        MAX(duration_ms) AS maxMs,
        MAX(CASE WHEN sample_rank = (9 * sample_count + 9) / 10 THEN duration_ms END) AS p90Ms,
        MAX(CASE WHEN sample_rank = (99 * sample_count + 99) / 100 THEN duration_ms END) AS p99Ms,
        SUM(duration_ms) AS totalMs,
        SUM(cost_usd) AS totalCostUsd
      FROM ranked_samples
      GROUP BY group_id
    )
  `;
}

export function ingestReport(
  db: DatabaseSync,
  repository: string,
  report: CoderulerReport,
  sha256: string,
): ImportResult {
  const repositoryName = repository.trim();
  if (repositoryName.length === 0) throw new Error("Repository name must not be empty.");

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("INSERT INTO repositories (name) VALUES (?) ON CONFLICT (name) DO NOTHING")
      .run(repositoryName);
    const repositoryRow = db.prepare("SELECT id FROM repositories WHERE name = ?")
      .get(repositoryName) as { id: number };
    const repositoryId = repositoryRow.id;
    const existing = db.prepare("SELECT id FROM reports WHERE repository_id = ? AND sha256 = ?")
      .get(repositoryId, sha256) as { id: number } | undefined;
    if (existing) {
      db.exec("COMMIT");
      return { reportId: existing.id, repositoryId, duplicate: true };
    }

    const inserted = db.prepare(`
      INSERT INTO reports (repository_id, sha256, imported_at) VALUES (?, ?, ?)
    `).run(repositoryId, sha256, new Date().toISOString());
    const reportId = Number(inserted.lastInsertRowid);
    const insertRule = db.prepare("INSERT INTO rules (name) VALUES (?) ON CONFLICT (name) DO NOTHING");
    const findRule = db.prepare("SELECT id FROM rules WHERE name = ?");
    const insertReportRule = db.prepare(`
      INSERT INTO report_rules (report_id, rule_id, enabled, skipped, tags_json)
      VALUES (?, ?, ?, ?, ?)
    `);
    const insertVerification = db.prepare(`
      INSERT INTO verifications (report_rule_id, ordinal, duration_ms, cost_usd, status)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const rule of report.rules) {
      insertRule.run(rule.name);
      const ruleRow = findRule.get(rule.name) as { id: number };
      const reportRuleId = Number(insertReportRule.run(
        reportId, ruleRow.id, Number(rule.enabled), Number(rule.skipped), JSON.stringify(rule.tags),
      ).lastInsertRowid);
      for (let ordinal = 0; ordinal < rule.verifications.length; ordinal += 1) {
        const verification = rule.verifications[ordinal]!;
        insertVerification.run(
          reportRuleId, ordinal, verification.durationMs, verification.costUsd, verification.status,
        );
      }
    }
    db.exec("COMMIT");
    return { reportId, repositoryId, duplicate: false };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

type RuleRow = Omit<RuleOverview, "tags"> & { tagsJson: string };

function selectRules(db: DatabaseSync, repositoryId: number | null, ruleId: number | null): RuleOverview[] {
  const rows = db.prepare(`
    WITH selected_report_rules AS (
      SELECT rr.rule_id, rr.report_id, rr.id, rr.tags_json, r.repository_id
      FROM report_rules rr
      JOIN reports r ON r.id = rr.report_id
      WHERE (? IS NULL OR r.repository_id = ?)
        AND (? IS NULL OR rr.rule_id = ?)
    ),
    rule_metadata AS (
      SELECT rule_id, COUNT(DISTINCT repository_id) AS repositoryCount,
        COUNT(DISTINCT report_id) AS reportCount
      FROM selected_report_rules
      GROUP BY rule_id
    ),
    tag_sets AS (
      SELECT rule_id, json_group_array(tag) AS tags_json
      FROM (
        SELECT DISTINCT rr.rule_id, tag.value AS tag
        FROM selected_report_rules rr
        CROSS JOIN json_each(rr.tags_json) tag
        ORDER BY rr.rule_id, tag.value
      )
      GROUP BY rule_id
    ),
    ${metricsCte(`
      SELECT rr.rule_id AS group_id, v.duration_ms, v.cost_usd, v.status
      FROM selected_report_rules rr
      JOIN verifications v ON v.report_rule_id = rr.id
    `)}
    SELECT rule.id, rule.name, metadata.repositoryCount, metadata.reportCount,
      COALESCE(tags.tags_json, '[]') AS tagsJson, ${METRIC_COLUMNS}
    FROM rule_metadata metadata
    JOIN rules rule ON rule.id = metadata.rule_id
    LEFT JOIN tag_sets tags ON tags.rule_id = rule.id
    LEFT JOIN metrics m ON m.group_id = rule.id
    ORDER BY rule.name, rule.id
  `).all(repositoryId, repositoryId, ruleId, ruleId) as unknown as RuleRow[];
  return rows.map(({ tagsJson, ...row }) => ({ ...row, tags: JSON.parse(tagsJson) as string[] }));
}

export function listRules(db: DatabaseSync, repositoryId?: number): RuleOverview[] {
  return selectRules(db, repositoryId ?? null, null);
}

export function listRepositories(db: DatabaseSync): RepositoryOverview[] {
  const rows = db.prepare(`
    WITH repository_metadata AS (
      SELECT r.repository_id, COUNT(DISTINCT r.id) AS reportCount,
        COUNT(DISTINCT rr.rule_id) AS ruleCount, MAX(r.imported_at) AS lastImportedAt
      FROM reports r
      LEFT JOIN report_rules rr ON rr.report_id = r.id
      GROUP BY r.repository_id
    ),
    ${metricsCte(`
      SELECT r.repository_id AS group_id, v.duration_ms, v.cost_usd, v.status
      FROM reports r
      JOIN report_rules rr ON rr.report_id = r.id
      JOIN verifications v ON v.report_rule_id = rr.id
    `)}
    SELECT repository.id, repository.name, metadata.ruleCount, metadata.reportCount,
      metadata.lastImportedAt, ${METRIC_COLUMNS}
    FROM repository_metadata metadata
    JOIN repositories repository ON repository.id = metadata.repository_id
    LEFT JOIN metrics m ON m.group_id = repository.id
    ORDER BY repository.name, repository.id
  `).all() as unknown as RepositoryOverview[];
  // SQLite rows have null prototypes, but client components require plain objects.
  return rows.map((row) => ({ ...row }));
}

type RuleReportRow = Omit<RuleReportSummary, "enabled" | "skipped" | "tags"> & {
  enabled: number;
  skipped: number;
  tagsJson: string;
};

export function getRule(
  db: DatabaseSync,
  ruleId: number,
  repositoryId?: number,
  page = 1,
): RuleDetails | null {
  const rule = selectRules(db, repositoryId ?? null, ruleId)[0];
  if (!rule) return null;
  const pageCount = Math.max(1, Math.ceil(rule.reportCount / REPORTS_PER_PAGE));
  const requestedPage = Number.isSafeInteger(page) && page > 0 ? page : 1;
  const effectivePage = Math.min(requestedPage, pageCount);
  const rows = db.prepare(`
    WITH selected_reports AS (
      SELECT rr.id AS report_rule_id, r.id, r.repository_id AS repositoryId,
        repository.name AS repositoryName, r.imported_at AS importedAt,
        rr.enabled, rr.skipped, rr.tags_json
      FROM report_rules rr
      JOIN reports r ON r.id = rr.report_id
      JOIN repositories repository ON repository.id = r.repository_id
      WHERE rr.rule_id = ? AND (? IS NULL OR r.repository_id = ?)
      ORDER BY r.imported_at DESC, r.id DESC
      LIMIT ? OFFSET ?
    ),
    ${metricsCte(`
      SELECT selected.report_rule_id AS group_id, v.duration_ms, v.cost_usd, v.status
      FROM selected_reports selected
      JOIN verifications v ON v.report_rule_id = selected.report_rule_id
    `)}
    SELECT selected.id, selected.repositoryId, selected.repositoryName, selected.importedAt,
      selected.enabled, selected.skipped, selected.tags_json AS tagsJson, ${METRIC_COLUMNS}
    FROM selected_reports selected
    LEFT JOIN metrics m ON m.group_id = selected.report_rule_id
    ORDER BY selected.importedAt DESC, selected.id DESC
  `).all(
    ruleId, repositoryId ?? null, repositoryId ?? null,
    REPORTS_PER_PAGE, (effectivePage - 1) * REPORTS_PER_PAGE,
  ) as unknown as RuleReportRow[];
  const reports = rows.map(({ tagsJson, enabled, skipped, ...row }) => ({
    ...row,
    enabled: enabled === 1,
    skipped: skipped === 1,
    tags: JSON.parse(tagsJson) as string[],
  }));
  return { rule, reports, page: effectivePage, pageCount };
}
export function listEvaluationHistory(
  db: DatabaseSync,
  ruleId?: number,
  repositoryId?: number,
): EvaluationPoint[] {
  const rows = db.prepare(`
    WITH selected_reports AS (
      SELECT report.id, report.imported_at AS importedAt
      FROM reports report
      WHERE (? IS NULL OR report.repository_id = ?)
        AND (? IS NULL OR EXISTS (
          SELECT 1
          FROM report_rules matching
          WHERE matching.report_id = report.id
            AND matching.rule_id = ?
        ))
      ORDER BY report.imported_at DESC, report.id DESC
      LIMIT 30
    )
    SELECT selected.id, selected.importedAt,
      COUNT(verification.report_rule_id) AS checks,
      COUNT(CASE WHEN verification.status = 'violation' THEN 1 END) AS violations,
      COALESCE(SUM(verification.cost_usd), 0) AS costUsd
    FROM selected_reports selected
    LEFT JOIN report_rules report_rule
      ON report_rule.report_id = selected.id
      AND (? IS NULL OR report_rule.rule_id = ?)
    LEFT JOIN verifications verification
      ON verification.report_rule_id = report_rule.id
    GROUP BY selected.id, selected.importedAt
    ORDER BY selected.importedAt ASC, selected.id ASC
  `).all(
    repositoryId ?? null, repositoryId ?? null,
    ruleId ?? null, ruleId ?? null,
    ruleId ?? null, ruleId ?? null,
  ) as unknown as EvaluationPoint[];
  return rows.map(({ id, importedAt, checks, violations, costUsd }) => ({ id, importedAt, checks, violations, costUsd }));
}

export function listDailyChecks(
  db: DatabaseSync,
  ruleId?: number,
  repositoryId?: number,
): DailyChecks[] {
  const rows = db.prepare(`
    SELECT substr(report.imported_at, 1, 10) AS date,
      COUNT(verification.report_rule_id) AS count
    FROM reports report
    JOIN report_rules report_rule
      ON report_rule.report_id = report.id
      AND (? IS NULL OR report_rule.rule_id = ?)
    JOIN verifications verification ON verification.report_rule_id = report_rule.id
    WHERE (? IS NULL OR report.repository_id = ?)
    GROUP BY date
    ORDER BY date ASC
  `).all(
    ruleId ?? null, ruleId ?? null,
    repositoryId ?? null, repositoryId ?? null,
  ) as unknown as DailyChecks[];
  return rows.map(({ date, count }) => ({ date, count }));
}

export function getRuleOutcome(
  db: DatabaseSync,
  ruleId: number,
  repositoryId?: number,
  since?: string,
): RuleOutcome {
  const row = db.prepare(`
    SELECT COUNT(verification.report_rule_id) AS checks,
      COUNT(CASE WHEN verification.status = 'violation' THEN 1 END) AS violations
    FROM report_rules report_rule
    JOIN reports report ON report.id = report_rule.report_id
    JOIN verifications verification ON verification.report_rule_id = report_rule.id
    WHERE report_rule.rule_id = ?
      AND (? IS NULL OR report.repository_id = ?)
      AND (? IS NULL OR report.imported_at >= ?)
  `).get(
    ruleId,
    repositoryId ?? null, repositoryId ?? null,
    since ?? null, since ?? null,
  ) as { checks: number; violations: number } | undefined;
  return { checks: row?.checks ?? 0, violations: row?.violations ?? 0 };
}
