"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { ImportReport } from "./import-report";
import styles from "./dashboard-state.module.css";

export function DataLoadError({ title, reset }: { title: string; reset: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function retry() {
    startTransition(() => {
      router.refresh();
      reset();
    });
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}><h1 className={styles.title}>{title}</h1><ImportReport /></header>
      <section className={styles.region} aria-labelledby="data-error-title" aria-busy={pending}>
        <h2 id="data-error-title" className={styles.sectionTitle}>Dashboard data</h2>
        <Alert tone="danger" title="Could not load dashboard data">Try loading this page again. Imported reports have not been changed.</Alert>
        <div><Button variant="secondary" type="button" loading={pending} onClick={retry}>Retry</Button></div>
      </section>
    </div>
  );
}
