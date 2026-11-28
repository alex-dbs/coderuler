"use client";

import { DataLoadError } from "@/components/dashboard/data-load-error";

export default function RulesError({ reset }: { reset: () => void }) {
  return <DataLoadError title="Rules" reset={reset} />;
}
