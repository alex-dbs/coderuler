import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { openDatabase } from "../src/lib/database";
import { getRule, getRuleOutcome, ingestReport, listDailyChecks, listEvaluationHistory, listRepositories, listRules } from "../src/lib/queries";
import { parseReport } from "../src/lib/report";
import type { CoderulerReport, EvaluationPoint, Metrics } from "../src/lib/types";
import { MAX_REQUEST_BYTES, readReportForm } from "../src/lib/upload";

const alphaText = readFileSync(new URL("./fixtures/report-alpha.json", import.meta.url), "utf8");
const emptyMetrics: Metrics = {
  checks: 0,
  violations: 0,
  minMs: null,
  avgMs: null,
  maxMs: null,
  p90Ms: null,
  p99Ms: null,
  totalMs: 0,
  totalCostUsd: 0,
};

function databasePath(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "coderuler-dashboard-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, "nested", "dashboard.sqlite");
}

function database(t: TestContext): DatabaseSync {
  const directory = mkdtempSync(join(tmpdir(), "coderuler-dashboard-"));
  const db = openDatabase(join(directory, "nested", "dashboard.sqlite"));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return db;
}

function importText(db: DatabaseSync, repository: string, text: string) {
  const report = parseReport(text);
  const sha256 = createHash("sha256").update(text, "utf8").digest("hex");
  return ingestReport(db, repository, report, sha256);
}

function singleCheck(durationMs: number, tags = ["history"]): CoderulerReport {
  return {
    rules: [{
      name: "a-marker",
      enabled: true,
      skipped: false,
      tags,
      verifications: [{ durationMs, costUsd: 0, status: "pass" }],
    }],
  };
}

function metrics(value: Metrics): Metrics {
  const { checks, violations, minMs, avgMs, maxMs, p90Ms, p99Ms, totalMs, totalCostUsd } = value;
  return { checks, violations, minMs, avgMs, maxMs, p90Ms, p99Ms, totalMs, totalCostUsd };
}

function storedCounts(db: DatabaseSync) {
  return db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM repositories) AS repositories,
      (SELECT COUNT(*) FROM reports) AS reports,
      (SELECT COUNT(*) FROM rules) AS rules,
      (SELECT COUNT(*) FROM report_rules) AS reportRules,
      (SELECT COUNT(*) FROM verifications) AS verifications
  `).get();
}

test("aggregates exact raw-sample metrics, distinct counts, tags, and repository scopes", (t) => {
  const db = database(t);
  const alpha = importText(db, "team/alpha", alphaText);
  const betaReport: CoderulerReport = {
    rules: [{
      name: "a-marker",
      enabled: true,
      skipped: false,
      tags: ["shared", "performance", "performance"],
      verifications: Array.from({ length: 97 }, (_, index) => ({
        durationMs: index + 4,
        costUsd: 0,
        status: index === 0 ? "violation" : "pass",
      })),
    }],
  };
  const beta = importText(db, "team/beta", JSON.stringify(betaReport));
  const rules = listRules(db);
  assert.equal(rules.length, 2);
  const marker = rules.find((rule) => rule.name === "a-marker");
  assert.ok(marker);
  assert.deepEqual(metrics(marker), {
    checks: 100, violations: 2, minMs: 1, avgMs: 50.5, maxMs: 100,
    p90Ms: 90, p99Ms: 99, totalMs: 5050, totalCostUsd: 0.02,
  });
  assert.equal(marker.repositoryCount, 2);
  assert.equal(marker.reportCount, 2);
  assert.deepEqual(marker.tags, ["performance", "quality", "shared"]);

  const scoped = getRule(db, marker.id, alpha.repositoryId);
  assert.ok(scoped);
  assert.deepEqual(metrics(scoped.rule), {
    checks: 3, violations: 1, minMs: 1, avgMs: 2, maxMs: 3,
    p90Ms: 3, p99Ms: 3, totalMs: 6, totalCostUsd: 0.02,
  });
  assert.equal(scoped.rule.repositoryCount, 1);
  assert.equal(scoped.rule.reportCount, 1);
  assert.deepEqual(scoped.rule.tags, ["quality", "shared"]);
  assert.equal(scoped.reports.length, 1);
  assert.equal(scoped.reports[0]?.id, alpha.reportId);
  assert.equal(scoped.reports[0]?.repositoryName, "team/alpha");
  assert.equal(scoped.reports[0]?.enabled, true);
  assert.equal(scoped.reports[0]?.skipped, false);
  assert.deepEqual(scoped.reports[0]?.tags, ["quality", "shared", "quality"]);
  assert.deepEqual(metrics(scoped.reports[0]!), metrics(scoped.rule));
  assert.deepEqual(listRules(db, alpha.repositoryId).map((rule) => rule.name), ["a-marker", "b-disabled"]);
  const betaScoped = getRule(db, marker.id, beta.repositoryId);
  assert.ok(betaScoped);
  assert.equal(betaScoped.rule.checks, 97);
  assert.deepEqual(betaScoped.rule.tags, ["performance", "shared"]);

  const repositories = listRepositories(db);
  assert.deepEqual(repositories.map(({ name, ruleCount, reportCount, checks, violations }) => ({
    name, ruleCount, reportCount, checks, violations,
  })), [
    { name: "team/alpha", ruleCount: 2, reportCount: 1, checks: 3, violations: 1 },
    { name: "team/beta", ruleCount: 1, reportCount: 1, checks: 97, violations: 1 },
  ]);
  assert.deepEqual(metrics(repositories[0]!), metrics(scoped.rule));
  assert.deepEqual(metrics(repositories[1]!), {
    checks: 97, violations: 1, minMs: 4, avgMs: 52, maxMs: 100,
    p90Ms: 91, p99Ms: 100, totalMs: 5044, totalCostUsd: 0,
  });
  for (const repository of repositories) {
    assert.equal(Object.getPrototypeOf(repository), Object.prototype);
    assert.ok(Number.isFinite(Date.parse(repository.lastImportedAt)));
  }
  assert.equal(getRule(db, marker.id, 999_999), null);
  assert.deepEqual(listRules(db, 999_999), []);
  assert.equal(getRule(db, 999_999), null);
});

test("deduplicates original bytes only within one repository and preserves complete history", (t) => {
  const db = database(t);
  const first = importText(db, " team/alpha ", alphaText);
  assert.equal(first.duplicate, false);
  const markerId = listRules(db).find((rule) => rule.name === "a-marker")!.id;
  const before = getRule(db, markerId);
  const countsBefore = storedCounts(db);
  const duplicate = importText(db, "team/alpha", alphaText);
  assert.deepEqual(duplicate, { ...first, duplicate: true });
  assert.deepEqual(storedCounts(db), countsBefore);
  assert.deepEqual(getRule(db, markerId), before);

  const otherRepository = importText(db, "team/beta", alphaText);
  assert.equal(otherRepository.duplicate, false);
  assert.notEqual(otherRepository.reportId, first.reportId);
  assert.notEqual(otherRepository.repositoryId, first.repositoryId);
  assert.equal(getRule(db, markerId)?.rule.checks, 6);

  const next = importText(db, "team/alpha", JSON.stringify(singleCheck(9, ["later"])));
  assert.equal(next.duplicate, false);
  const scoped = getRule(db, markerId, first.repositoryId);
  assert.ok(scoped);
  assert.equal(scoped.rule.reportCount, 2);
  assert.equal(scoped.rule.checks, 4);
  assert.equal(scoped.rule.totalMs, 15);
  assert.equal(scoped.reports.length, 2);
  assert.deepEqual(scoped.rule.tags, ["later", "quality", "shared"]);
  assert.deepEqual(scoped.reports.find((report) => report.id === first.reportId), before?.reports[0]);

  const reformatted = importText(db, "team/alpha", JSON.stringify(JSON.parse(alphaText)));
  assert.equal(reformatted.duplicate, false);
  assert.notEqual(reformatted.reportId, first.reportId);
  assert.equal(getRule(db, markerId, first.repositoryId)?.rule.reportCount, 3);
  assert.equal(getRule(db, markerId, first.repositoryId)?.rule.checks, 7);
});

test("retains no-check rules, empty reports, zero-duration samples, and exact repository names", (t) => {
  const db = database(t);
  const alpha = importText(db, "team/alpha", alphaText);
  const disabled = listRules(db).find((rule) => rule.name === "b-disabled");
  assert.ok(disabled);
  assert.deepEqual(metrics(disabled), emptyMetrics);
  assert.equal(disabled.repositoryCount, 1);
  assert.equal(disabled.reportCount, 1);
  const details = getRule(db, disabled.id, alpha.repositoryId);
  assert.ok(details);
  assert.equal(details.page, 1);
  assert.equal(details.pageCount, 1);
  assert.equal(details.reports[0]?.enabled, false);
  assert.equal(details.reports[0]?.skipped, true);
  assert.deepEqual(metrics(details.reports[0]!), emptyMetrics);

  importText(db, "empty / repository: #1", '{"rules":[]}');
  const empty = listRepositories(db).find((repository) => repository.name === "empty / repository: #1");
  assert.ok(empty);
  assert.equal(empty.ruleCount, 0);
  assert.equal(empty.reportCount, 1);
  assert.deepEqual(metrics(empty), emptyMetrics);
  assert.deepEqual(listRules(db, empty.id), []);

  const zeroImport = importText(db, "Team/Alpha", JSON.stringify(singleCheck(0, ["zero", "zero"])));
  assert.notEqual(zeroImport.repositoryId, alpha.repositoryId);
  const zero = getRule(db, listRules(db, zeroImport.repositoryId)[0]!.id, zeroImport.repositoryId);
  assert.ok(zero);
  assert.deepEqual(metrics(zero.rule), {
    checks: 1, violations: 0, minMs: 0, avgMs: 0, maxMs: 0,
    p90Ms: 0, p99Ms: 0, totalMs: 0, totalCostUsd: 0,
  });
  assert.deepEqual(zero.rule.tags, ["zero"]);

  const changedState = importText(db, "team/alpha", JSON.stringify({
    rules: [{
      name: "b-disabled", enabled: true, skipped: false, tags: ["active"], verifications: [],
    }],
  }));
  const states = getRule(db, disabled.id, alpha.repositoryId);
  assert.ok(states);
  assert.deepEqual(states.rule.tags, ["active", "configuration"]);
  const originalState = states.reports.find((report) => report.id === alpha.reportId);
  const currentState = states.reports.find((report) => report.id === changedState.reportId);
  assert.equal(originalState?.enabled, false);
  assert.equal(originalState?.skipped, true);
  assert.deepEqual(originalState?.tags, ["configuration"]);
  assert.equal(currentState?.enabled, true);
  assert.equal(currentState?.skipped, false);
  assert.deepEqual(currentState?.tags, ["active"]);
  const before = storedCounts(db);
  assert.throws(() => importText(db, " \t\n ", alphaText), /repository/i);
  assert.deepEqual(storedCounts(db), before);
});

test("persists repositories, flags, report metadata, and raw-sample metrics across reopen", (t) => {
  const path = databasePath(t);
  let db = openDatabase(path);
  try {
    assert.equal(db.prepare("PRAGMA foreign_keys").get()?.foreign_keys, 1);
    assert.equal(db.prepare("PRAGMA journal_mode").get()?.journal_mode, "wal");
    assert.equal(db.prepare("PRAGMA busy_timeout").get()?.timeout, 5000);
    const imported = importText(db, "team/alpha", alphaText);
    const beforeRules = listRules(db);
    const beforeRepositories = listRepositories(db);
    const beforeDetails = beforeRules.map((rule) => getRule(db, rule.id));
    const beforeCounts = storedCounts(db);
    db.close();
    db = openDatabase(path);
    assert.deepEqual(listRules(db), beforeRules);
    assert.deepEqual(listRepositories(db), beforeRepositories);
    assert.deepEqual(listRules(db).map((rule) => getRule(db, rule.id)), beforeDetails);
    assert.deepEqual(storedCounts(db), beforeCounts);
    assert.deepEqual(importText(db, "team/alpha", alphaText), { ...imported, duplicate: true });
  } finally {
    db.close();
  }
});

test("validates the report boundary before writing and permits additive producer fields", (t) => {
  const db = database(t);
  importText(db, "team/alpha", alphaText);
  const baseline = storedCounts(db);
  const validRule = singleCheck(1).rules[0]!;
  const invalidRules = [
    { ...validRule, name: "" },
    { ...validRule, name: " \n " },
    { ...validRule, name: 1 },
    { ...validRule, enabled: "true" },
    { ...validRule, skipped: null },
    { ...validRule, tags: "quality" },
    { ...validRule, tags: ["quality", 1] },
    { ...validRule, verifications: null },
    { ...validRule, verifications: [null] },
    { ...validRule, verifications: [{ durationMs: 1, costUsd: 0, status: "suppressed" }] },
    ...[-1, null, "1"].map((durationMs) => ({
      ...validRule, verifications: [{ durationMs, costUsd: 0, status: "pass" }],
    })),
    ...[-0.01, null, "0"].map((costUsd) => ({
      ...validRule, verifications: [{ durationMs: 1, costUsd, status: "pass" }],
    })),
  ];
  const invalidTexts = [
    "{",
    "null",
    "[]",
    "{}",
    '{"rules":{}}',
    JSON.stringify([{ name: "a-marker", status: "pass", evaluations: [] }]),
    '{"rules":[null]}',
    JSON.stringify({ rules: [validRule, validRule] }),
    ...invalidRules.map((rule) => JSON.stringify({ rules: [rule] })),
    JSON.stringify(singleCheck(1)).replace('"durationMs":1', '"durationMs":1e309'),
    JSON.stringify(singleCheck(1)).replace('"costUsd":0', '"costUsd":1e309'),
  ];
  for (const text of invalidTexts) {
    assert.throws(() => importText(db, "must-not-be-created", text), Error, text);
    assert.deepEqual(storedCounts(db), baseline);
  }
  assert.throws(() => parseReport("{"), /JSON/i);
  assert.throws(() => parseReport(JSON.stringify({ rules: [validRule, validRule] })), /name|duplicate/i);
  assert.throws(() => parseReport(JSON.stringify({
    rules: [{ ...validRule, verifications: [{ durationMs: -1, costUsd: 0, status: "pass" }] }],
  })), /durationMs/);
  const extended = JSON.stringify({
    futureMetadata: { producer: "coderuler" },
    rules: [{
      ...validRule, name: " a-marker ", futureRuleField: true,
      verifications: [{ durationMs: 0.125, costUsd: 0.000001, status: "pass", futureField: 1 }],
    }, { ...validRule, name: "a-marker" }],
  });
  const parsed = parseReport(extended);
  assert.equal(parsed.rules[0]?.name, " a-marker ");
  assert.equal(parsed.rules[0]?.verifications[0]?.durationMs, 0.125);
  const added = importText(db, "extended", extended);
  assert.deepEqual(listRules(db, added.repositoryId).map((rule) => rule.name), [" a-marker ", "a-marker"]);
});

test("rolls back the entire immediate import transaction when a sample write fails", (t) => {
  const db = database(t);
  const before = storedCounts(db);
  db.exec(`
    CREATE TRIGGER reject_sample BEFORE INSERT ON verifications
    WHEN NEW.duration_ms = 7
    BEGIN SELECT RAISE(ABORT, 'sample rejected'); END;
  `);
  const report = singleCheck(7);
  assert.throws(() => importText(db, "rollback", JSON.stringify(report)), /sample rejected/);
  assert.deepEqual(storedCounts(db), before);
  assert.deepEqual(listRepositories(db), []);
  db.exec("DROP TRIGGER reject_sample");
  assert.equal(importText(db, "rollback", JSON.stringify(report)).duplicate, false);
  assert.equal(listRepositories(db)[0]?.checks, 1);
});

test("pages 27 report imports by timestamp and ID without changing all-history metrics", (t) => {
  const db = database(t);
  const imported: { id: number; importedAt: string; durationMs: number }[] = [];
  const setTimestamp = db.prepare("UPDATE reports SET imported_at = ? WHERE id = ?");
  for (let durationMs = 0; durationMs < 27; durationMs += 1) {
    const result = importText(db, "history", JSON.stringify(singleCheck(durationMs)));
    const importedAt = `2026-01-01T00:0${durationMs % 3}:00.000Z`;
    setTimestamp.run(importedAt, result.reportId);
    imported.push({ id: result.reportId, importedAt, durationMs });
  }
  imported.sort((left, right) => right.importedAt.localeCompare(left.importedAt) || right.id - left.id);
  const ruleId = listRules(db)[0]!.id;
  const first = getRule(db, ruleId);
  const second = getRule(db, ruleId, undefined, 2);
  assert.ok(first);
  assert.ok(second);
  assert.equal(first.page, 1);
  assert.equal(second.page, 2);
  assert.equal(first.pageCount, 2);
  assert.equal(second.pageCount, 2);
  assert.equal(first.reports.length, 25);
  assert.equal(second.reports.length, 2);
  assert.deepEqual(first.reports.map((report) => report.id), imported.slice(0, 25).map((report) => report.id));
  assert.deepEqual(second.reports.map((report) => report.id), imported.slice(25).map((report) => report.id));
  const expectedMetrics: Metrics = {
    checks: 27, violations: 0, minMs: 0, avgMs: 13, maxMs: 26,
    p90Ms: 24, p99Ms: 26, totalMs: 351, totalCostUsd: 0,
  };
  assert.deepEqual(metrics(first.rule), expectedMetrics);
  assert.deepEqual(metrics(second.rule), expectedMetrics);
  assert.equal(first.rule.reportCount, 27);
  assert.equal(second.rule.reportCount, 27);
  for (const report of [...first.reports, ...second.reports]) {
    const durationMs = imported.find((entry) => entry.id === report.id)!.durationMs;
    assert.deepEqual(metrics(report), {
      checks: 1, violations: 0, minMs: durationMs, avgMs: durationMs, maxMs: durationMs,
      p90Ms: durationMs, p99Ms: durationMs, totalMs: durationMs, totalCostUsd: 0,
    });
  }
  assert.deepEqual(getRule(db, ruleId, undefined, 999), second);
});

test("lists the latest 30 reports oldest-first with deterministic tie ordering", (t) => {
  const db = database(t);
  const imported: EvaluationPoint[] = [];
  const setTimestamp = db.prepare("UPDATE reports SET imported_at = ? WHERE id = ?");
  for (let durationMs = 0; durationMs < 35; durationMs += 1) {
    const result = importText(db, "history", JSON.stringify(singleCheck(durationMs)));
    const importedAt = `2026-01-01T00:${String(Math.floor(durationMs / 2)).padStart(2, "0")}:00.000Z`;
    setTimestamp.run(importedAt, result.reportId);
    imported.push({ id: result.reportId, importedAt, checks: 1, violations: 0, costUsd: 0 });
  }

  const expected = [...imported]
    .sort((left, right) => right.importedAt.localeCompare(left.importedAt) || right.id - left.id)
    .slice(0, 30)
    .sort((left, right) => left.importedAt.localeCompare(right.importedAt) || left.id - right.id);
  const actual = listEvaluationHistory(db);
  assert.equal(actual.length, 30);
  assert.deepEqual(actual, expected);
  assert.ok(actual.some((point) => point.id === imported[5]!.id));
  assert.ok(!actual.some((point) => point.id === imported[4]!.id));
  assert.ok(actual.every((point) => Object.getPrototypeOf(point) === Object.prototype));
  assert.deepEqual(listDailyChecks(db), [{ date: "2026-01-01", count: 35 }]);
});

test("scopes evaluation history and preserves zero-check reports", (t) => {
  const db = database(t);
  const bothRules: CoderulerReport = {
    rules: [
      {
        name: "a-marker", enabled: true, skipped: false, tags: [],
        verifications: [
          { durationMs: 1, costUsd: 1, status: "pass" },
          { durationMs: 2, costUsd: 2, status: "violation" },
        ],
      },
      {
        name: "b-marker", enabled: true, skipped: false, tags: [],
        verifications: [{ durationMs: 3, costUsd: 3, status: "pass" }],
      },
    ],
  };
  const alpha = importText(db, "alpha", JSON.stringify(bothRules));
  const empty = importText(db, "alpha", JSON.stringify({ rules: [] }));
  const beta = importText(db, "beta", JSON.stringify(singleCheck(10)));
  const otherRule = importText(db, "gamma", JSON.stringify({
    rules: [{
      name: "b-marker", enabled: true, skipped: false, tags: [],
      verifications: [{ durationMs: 20, costUsd: 0, status: "pass" }],
    }],
  }));
  const setTimestamp = db.prepare("UPDATE reports SET imported_at = ? WHERE id = ?");
  const timestamps: [number, string][] = [
    [alpha.reportId, "2026-01-01T00:00:00.000Z"],
    [empty.reportId, "2026-01-02T00:00:00.000Z"],
    [beta.reportId, "2026-01-03T00:00:00.000Z"],
    [otherRule.reportId, "2026-01-04T00:00:00.000Z"],
  ];
  timestamps.forEach(([id, importedAt]) => setTimestamp.run(importedAt, id));
  const alphaId = alpha.repositoryId;
  const ruleA = listRules(db).find((rule) => rule.name === "a-marker")!.id;
  const ruleB = listRules(db).find((rule) => rule.name === "b-marker")!.id;

  assert.deepEqual(
    listEvaluationHistory(db).map(({ id, checks, violations, costUsd }) => [id, checks, violations, costUsd]),
    [[alpha.reportId, 3, 1, 6], [empty.reportId, 0, 0, 0], [beta.reportId, 1, 0, 0], [otherRule.reportId, 1, 0, 0]],
  );
  assert.deepEqual(
    listEvaluationHistory(db, undefined, alphaId).map(({ id, checks }) => [id, checks]),
    [[alpha.reportId, 3], [empty.reportId, 0]],
  );
  assert.deepEqual(
    listEvaluationHistory(db, ruleA).map(({ id, checks, violations, costUsd }) => [id, checks, violations, costUsd]),
    [[alpha.reportId, 2, 1, 3], [beta.reportId, 1, 0, 0]],
  );
  assert.deepEqual(
    listEvaluationHistory(db, ruleB).map(({ id, checks }) => [id, checks]),
    [[alpha.reportId, 1], [otherRule.reportId, 1]],
  );
  assert.deepEqual(
    listEvaluationHistory(db, ruleA, alphaId).map(({ id, checks }) => [id, checks]),
    [[alpha.reportId, 2]],
  );
  assert.deepEqual(listEvaluationHistory(db, 999_999), []);
  assert.deepEqual(listEvaluationHistory(db, undefined, 999_999), []);
  assert.deepEqual(listDailyChecks(db), [
    { date: "2026-01-01", count: 3 },
    { date: "2026-01-03", count: 1 },
    { date: "2026-01-04", count: 1 },
  ]);
  assert.deepEqual(listDailyChecks(db, ruleA), [
    { date: "2026-01-01", count: 2 },
    { date: "2026-01-03", count: 1 },
  ]);
  assert.deepEqual(listDailyChecks(db, undefined, alphaId), [{ date: "2026-01-01", count: 3 }]);
  assert.deepEqual(listDailyChecks(db, undefined, 999_999), []);
  assert.deepEqual(getRuleOutcome(db, ruleA), { checks: 3, violations: 1 });
  assert.deepEqual(getRuleOutcome(db, ruleA, undefined, "2026-01-02T00:00:00.000Z"), { checks: 1, violations: 0 });
  assert.deepEqual(getRuleOutcome(db, ruleA, alphaId), { checks: 2, violations: 1 });
  assert.deepEqual(getRuleOutcome(db, 999_999), { checks: 0, violations: 0 });
});

test("parses native multipart fields and report files without filename restrictions", async () => {
  const form = new FormData();
  form.set("repository", " team/native ");
  form.set("report", new File(['{"rules":[]}'], "report-without-extension"));
  const result = await readReportForm(new Request("http://localhost/api/reports", {
    method: "POST",
    body: form,
  }));
  assert.ok(result instanceof FormData);
  assert.equal(result.get("repository"), " team/native ");
  const report = result.get("report");
  assert.ok(report instanceof File);
  assert.equal(report.name, "report-without-extension");
  assert.equal(await report.text(), '{"rules":[]}');
});

test("rejects non-multipart uploads with the specified content-type error", async () => {
  const result = await readReportForm(new Request("http://localhost/api/reports", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: '{"rules":[]}',
  }));
  assert.ok(result instanceof Response);
  assert.equal(result.status, 415);
  assert.deepEqual(await result.json(), {
    error: "Use multipart/form-data with repository and report fields.",
  });
});

test("rejects an announced oversized multipart request before reading its body", async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull() {
      assert.fail("An announced oversized request must not be read.");
    },
    cancel() {
      cancelled = true;
    },
  }, { highWaterMark: 0 });
  const request = new Request("http://localhost/api/reports", {
    method: "POST",
    headers: {
      "content-type": "multipart/form-data; boundary=size-test",
      "content-length": String(MAX_REQUEST_BYTES + 1),
    },
    body,
    duplex: "half",
  } as RequestInit & { duplex: "half" });
  const result = await readReportForm(request);
  assert.ok(result instanceof Response);
  assert.equal(result.status, 413);
  assert.deepEqual(await result.json(), {
    error: "Report uploads must be 26 MiB or smaller.",
  });
  assert.equal(cancelled, true);
});

for (const contentLength of [undefined, "1"]) {
  test(`bounds streamed uploads with ${contentLength === undefined ? "no" : "false"} Content-Length`,
    { timeout: 5_000 }, async () => {
      const header = new TextEncoder().encode(
        '--size-test\r\nContent-Disposition: form-data; name="report"; filename="report"\r\n\r\n',
      );
      const chunk = new Uint8Array(1024 * 1024);
      let sentHeader = false;
      let payloadChunks = 0;
      const { promise: stopped, resolve: stop } = Promise.withResolvers<void>();
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!sentHeader) {
            sentHeader = true;
            controller.enqueue(header);
            return;
          }
          payloadChunks += 1;
          controller.enqueue(chunk);
        },
        cancel() {
          stop();
        },
      }, { highWaterMark: 0 });
      const headers = new Headers({ "content-type": "multipart/form-data; boundary=size-test" });
      if (contentLength !== undefined) headers.set("content-length", contentLength);
      const request = new Request("http://localhost/api/reports", {
        method: "POST",
        headers,
        body,
        duplex: "half",
      } as RequestInit & { duplex: "half" });
      assert.equal(request.headers.get("content-length"), contentLength ?? null);
      const result = await readReportForm(request);
      assert.ok(result instanceof Response);
      assert.equal(result.status, 413);
      assert.deepEqual(await result.json(), {
        error: "Report uploads must be 26 MiB or smaller.",
      });
      await stopped;
      assert.ok(payloadChunks <= MAX_REQUEST_BYTES / chunk.byteLength + 1);
    });
}

test("distinguishes malformed multipart data from request-size failures", async () => {
  const result = await readReportForm(new Request("http://localhost/api/reports", {
    method: "POST",
    headers: { "content-type": "multipart/form-data; boundary=broken" },
    body: "--broken\r\nnot a multipart header",
  }));
  assert.ok(result instanceof Response);
  assert.equal(result.status, 400);
  assert.deepEqual(await result.json(), { error: "Invalid multipart form data." });
});
