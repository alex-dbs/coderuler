import type { DailyChecks } from "./types";

const DAY = 86_400_000;
const WINDOW = 365;

export function checkHeatmapDays(days: DailyChecks[], now = Date.now()): DailyChecks[] {
  const counts = new Map(days.map((day) => [day.date, day.count]));
  return Array.from({ length: WINDOW }, (_, index) => {
    const date = new Date(now - (WINDOW - 1 - index) * DAY).toISOString().slice(0, 10);
    return { date, count: counts.get(date) ?? 0 };
  });
}
