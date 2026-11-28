"use client";

import { useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { ruleRangeOptions, type RuleRange } from "@/lib/ranges";

export function RuleRangeControl({ value }: { value: RuleRange }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();

  function change(next: string) {
    if (pending || next === value) return;
    const params = new URLSearchParams(searchParams.toString());
    params.set("range", next);
    startTransition(() => router.push(`${pathname}?${params.toString()}`, { scroll: false }));
  }

  return (
    <div aria-busy={pending}>
      <SegmentedControl label="Timeframe" options={ruleRangeOptions} value={value} onValueChange={change} />
    </div>
  );
}
