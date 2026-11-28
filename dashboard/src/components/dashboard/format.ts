const counts = new Intl.NumberFormat("en-US");
const milliseconds = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 0,
  maximumFractionDigits: 6,
});
const importDates = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

export function formatCount(value: number): string {
  return counts.format(value);
}

export function formatDuration(value: number | null): string {
  return value === null ? "Not available" : `${milliseconds.format(value)} ms`;
}

export function formatCost(value: number): string {
  return dollars.format(value);
}

export function formatImportDate(value: string): string {
  return `${importDates.format(new Date(value))} UTC`;
}
