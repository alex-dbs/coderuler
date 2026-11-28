import { ActivityHeatmap } from "@/components/arc/activity-heatmap/activity-heatmap";
import { checkHeatmapDays } from "@/lib/heatmap";
import type { DailyChecks } from "@/lib/types";
import styles from "./check-heatmap.module.css";

export function CheckHeatmap({ days, scope }: { days: DailyChecks[]; scope?: string }) {
  return (
    <div className={styles.card}>
      <ActivityHeatmap
        days={checkHeatmapDays(days)}
        label={scope ? `Checks per day for ${scope}` : "Checks per day"}
        period="the last 12 months"
        unit={{ one: "check", other: "checks" }}
        weekStartsOn={1}
        locale="en-US"
      />
    </div>
  );
}
