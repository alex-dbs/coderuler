"use client";

import { DataLoadError } from "@/components/dashboard/data-load-error";

export default function OverviewError({ reset }: { reset: () => void }) {
  return <DataLoadError title="Overview" reset={reset} />;
}
