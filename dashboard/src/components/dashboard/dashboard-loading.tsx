import { Skeleton } from "@/components/arc/skeleton/skeleton";
import { ImportReport } from "./import-report";
import styles from "./dashboard-state.module.css";

export function DashboardLoading({ title, kind }: { title: string; kind: "rules" | "repositories" | "detail" }) {
  const metricCount = kind === "rules" ? 4 : kind === "detail" ? 2 : 0;
  return (
    <div className={styles.page} aria-busy="true">
      <header className={styles.header}><h1 className={styles.title}>{title}</h1><ImportReport /></header>
      {metricCount > 0 && <section className={styles.metrics} aria-label="Loading check counts">
        {Array.from({ length: metricCount }, (_, index) => <Skeleton key={index} label="Loading count" lines={3} className={styles.metricSkeleton!} />)}
      </section>}
      {kind === "detail" && <section className={styles.region} aria-labelledby="loading-timing-title">
        <h2 id="loading-timing-title" className={styles.sectionTitle}>Per-check duration</h2>
        <div className={styles.timings}>{Array.from({ length: 4 }, (_, index) => <Skeleton key={index} label="Loading timing" lines={2} className={styles.timingSkeleton!} />)}</div>
      </section>}
      <section className={styles.region} aria-labelledby="loading-records-title">
        <h2 id="loading-records-title" className={styles.sectionTitle}>{kind === "detail" ? "Import history" : kind === "rules" ? "Rules in scope" : "Repository records"}</h2>
        {kind !== "detail" && <Skeleton label="Loading filters" lines={2} className={styles.filterSkeleton!} />}
        <div className={styles.tableSkeleton}>{Array.from({ length: 5 }, (_, index) => <Skeleton key={index} label="Loading record" lines={1} />)}</div>
      </section>
    </div>
  );
}
