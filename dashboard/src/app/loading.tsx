import { Skeleton } from "@/components/arc/skeleton/skeleton";
import { ImportReport } from "@/components/dashboard/import-report";
import styles from "./page.module.css";

export default function OverviewLoading() {
  return (
    <div className={styles.page} aria-busy="true">
      <header className={styles.header}>
        <h1 className={styles.title}>Overview</h1>
        <ImportReport />
      </header>
      <section className={styles.countRegion} aria-labelledby="loading-counts-title">
        <h2 id="loading-counts-title" className={styles.sectionTitle}>All-history totals</h2>
        <div className={styles.counts}>
          {Array.from({ length: 5 }, (_, index) => <Skeleton key={index} label="Loading overview count" lines={3} className={styles.loadingMetric!} />)}
        </div>
      </section>
      <div className={styles.loadingTables} aria-label="Loading overview tables">
        {["Rules", "Repositories"].map((title) => (
          <section className={styles.tableLoading} key={title} aria-labelledby={`loading-${title.toLowerCase()}-title`}>
            <h2 id={`loading-${title.toLowerCase()}-title`} className={styles.sectionTitle}>{title}</h2>
            <Skeleton label={`Loading ${title.toLowerCase()} filters`} lines={2} />
            <div className={styles.tableRows}>
              {Array.from({ length: 5 }, (_, index) => <Skeleton key={index} label={`Loading ${title.toLowerCase()} row`} lines={1} className={styles.tableRow!} />)}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
