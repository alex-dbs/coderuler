import { AnimatedCounter } from "@/components/arc/animated-counter/animated-counter";
import { Sparkline } from "@/components/arc/sparkline/sparkline";
import { formatCost } from "./format";
import styles from "./cost-card.module.css";

export interface CostCardProps {
  label: string;
  value: number | null;
  trend?: number[];
  maxDecimals?: number;
}

export function CostCard({ label, value, trend, maxDecimals = 6 }: CostCardProps) {
  const decimals = value === null ? 0 : Math.min(formatCost(value).split(".")[1]?.length ?? 0, maxDecimals);
  const hasTrend = trend !== undefined && trend.length > 1;

  return (
    <article className={styles.card} data-trend={hasTrend || undefined}>
      <h3 className={styles.label}>{label}</h3>
      <div className={styles.amount}>
        {value === null ? (
          <p className={styles.unavailable}>Not available</p>
        ) : (
          <AnimatedCounter value={value} prefix="$" decimals={decimals} animateOnView={false} />
        )}
      </div>
      {hasTrend && (
        <span className={styles.trend} aria-hidden="true">
          <Sparkline
            label={label}
            data={trend}
            width={320}
            height={64}
            caption={false}
            interactive={false}
          />
        </span>
      )}
    </article>
  );
}
