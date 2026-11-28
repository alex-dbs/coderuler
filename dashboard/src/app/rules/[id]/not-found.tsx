import Link from "next/link";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { ImportReport } from "@/components/dashboard/import-report";
import styles from "@/components/dashboard/dashboard-state.module.css";

export default function RuleNotFound() {
  return (
    <div className={styles.page}>
      <header className={styles.header}><h1 className={styles.title}>Rule not found</h1><ImportReport /></header>
      <section className={styles.region} aria-labelledby="missing-rule-title">
        <h2 id="missing-rule-title" className={styles.sectionTitle}>Rule details</h2>
        <EmptyState
          title="This rule is unavailable"
          description="The rule does not exist or has no imported reports in the selected repository. Return to Rules to choose another rule or scope."
          action={<Link className={styles.returnLink} href="/rules">Return to rules</Link>}
        />
      </section>
    </div>
  );
}
