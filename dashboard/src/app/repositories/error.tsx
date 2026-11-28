"use client";

import { DataLoadError } from "@/components/dashboard/data-load-error";

export default function RepositoriesError({ reset }: { reset: () => void }) {
  return <DataLoadError title="Repositories" reset={reset} />;
}
