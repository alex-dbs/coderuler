const DAY = 86_400_000;

export type RuleRange = "1d" | "7d" | "30d" | "90d" | "all";

const spans: Record<RuleRange, number | null> = { "1d": 1, "7d": 7, "30d": 30, "90d": 90, all: null };

export const ruleRangeOptions = [
  { value: "1d", label: "1d" },
  { value: "7d", label: "7d" },
  { value: "30d", label: "30d" },
  { value: "90d", label: "90d" },
  { value: "all", label: "All" },
];

export function parseRuleRange(value: string | string[] | undefined): RuleRange {
  const candidate = Array.isArray(value) ? value[0] : value;
  return candidate !== undefined && candidate in spans ? candidate as RuleRange : "all";
}

export function rangeSince(range: RuleRange, now = Date.now()): string | undefined {
  const days = spans[range];
  return days === null ? undefined : new Date(now - days * DAY).toISOString();
}
