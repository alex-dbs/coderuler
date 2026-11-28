import { ImportReport } from "@/components/dashboard/import-report";
import { RepositoriesTable } from "@/components/dashboard/overview-tables";
import { getDatabase } from "@/lib/database";
import { listRepositories } from "@/lib/queries";
import styles from "./page.module.css";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default function RepositoriesPage() {
  const repositories = listRepositories(getDatabase());

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.introduction}>
          <h1 className={styles.title}>Repositories</h1>
          <p className={styles.description}>Totals include every imported report, not just the latest.</p>
        </div>
        <ImportReport />
      </header>
      <RepositoriesTable repositories={repositories} />
    </div>
  );
}
