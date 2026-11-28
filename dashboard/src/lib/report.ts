import type { CoderulerReport } from "./types";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(field: string, requirement: string): never {
  throw new Error(`${field} ${requirement}.`);
}

function validateReport(value: unknown): asserts value is CoderulerReport {
  if (!isObject(value)) invalid("Report", "must be an object containing a rules array");
  if (!Array.isArray(value.rules)) invalid("rules", "must be an array");

  const names = new Set<string>();
  const rules: unknown[] = value.rules;
  for (let ruleIndex = 0; ruleIndex < rules.length; ruleIndex += 1) {
    const rule = rules[ruleIndex];
    const field = `rules[${ruleIndex}]`;
    if (!isObject(rule)) invalid(field, "must be an object");
    if (typeof rule.name !== "string" || rule.name.trim().length === 0) {
      invalid(`${field}.name`, "must be a nonempty string");
    }
    if (names.has(rule.name)) invalid(`${field}.name`, "must be unique within the report");
    names.add(rule.name);
    if (typeof rule.enabled !== "boolean") invalid(`${field}.enabled`, "must be a boolean");
    if (typeof rule.skipped !== "boolean") invalid(`${field}.skipped`, "must be a boolean");
    if (!Array.isArray(rule.tags) || !rule.tags.every((tag) => typeof tag === "string")) {
      invalid(`${field}.tags`, "must be an array of strings");
    }
    if (!Array.isArray(rule.verifications)) invalid(`${field}.verifications`, "must be an array");

    const verifications: unknown[] = rule.verifications;
    for (let index = 0; index < verifications.length; index += 1) {
      const verification = verifications[index];
      const verificationField = `${field}.verifications[${index}]`;
      if (!isObject(verification)) invalid(verificationField, "must be an object");
      if (typeof verification.durationMs !== "number"
        || !Number.isFinite(verification.durationMs) || verification.durationMs < 0) {
        invalid(`${verificationField}.durationMs`, "must be a finite nonnegative number");
      }
      if (typeof verification.costUsd !== "number"
        || !Number.isFinite(verification.costUsd) || verification.costUsd < 0) {
        invalid(`${verificationField}.costUsd`, "must be a finite nonnegative number");
      }
      if (verification.status !== "pass" && verification.status !== "violation") {
        invalid(`${verificationField}.status`, 'must be "pass" or "violation"');
      }
    }
  }
}

export function parseReport(text: string): CoderulerReport {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Could not parse JSON.";
    throw new Error(`Invalid JSON: ${reason}`);
  }
  validateReport(value);
  return value;
}
