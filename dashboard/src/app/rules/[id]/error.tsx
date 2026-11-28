"use client";

import { DataLoadError } from "@/components/dashboard/data-load-error";

export default function RuleError({ reset }: { reset: () => void }) {
  return <DataLoadError title="Rule details" reset={reset} />;
}
