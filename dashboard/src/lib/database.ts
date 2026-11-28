import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openDatabase(path: string): DatabaseSync {
  if (path.length === 0) throw new Error("Database path must not be empty.");
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;

      CREATE TABLE IF NOT EXISTS repositories (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE
      );
      CREATE TABLE IF NOT EXISTS reports (
        id INTEGER PRIMARY KEY,
        repository_id INTEGER NOT NULL REFERENCES repositories(id),
        sha256 TEXT NOT NULL,
        imported_at TEXT NOT NULL,
        UNIQUE (repository_id, sha256)
      );
      CREATE TABLE IF NOT EXISTS rules (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE
      );
      CREATE TABLE IF NOT EXISTS report_rules (
        id INTEGER PRIMARY KEY,
        report_id INTEGER NOT NULL REFERENCES reports(id),
        rule_id INTEGER NOT NULL REFERENCES rules(id),
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        skipped INTEGER NOT NULL CHECK (skipped IN (0, 1)),
        tags_json TEXT NOT NULL,
        UNIQUE (report_id, rule_id)
      );
      CREATE TABLE IF NOT EXISTS verifications (
        report_rule_id INTEGER NOT NULL REFERENCES report_rules(id),
        ordinal INTEGER NOT NULL,
        duration_ms REAL NOT NULL,
        cost_usd REAL NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pass', 'violation')),
        PRIMARY KEY (report_rule_id, ordinal)
      );
      CREATE INDEX IF NOT EXISTS report_rules_rule_report
        ON report_rules(rule_id, report_id);
      CREATE INDEX IF NOT EXISTS verifications_rule_duration
        ON verifications(report_rule_id, duration_ms);
    `);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

let database: DatabaseSync | undefined;

export function getDatabase(): DatabaseSync {
  database ??= openDatabase(process.env.DATABASE_PATH ?? "data/dashboard.sqlite");
  return database;
}
