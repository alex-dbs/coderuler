"use client";

import { useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Combobox } from "@/components/arc/combobox/combobox";
import type { RepositoryOverview } from "@/lib/types";
import styles from "./record-tables.module.css";

interface RepositoryScopeProps {
  repositories: Pick<RepositoryOverview, "id" | "name">[];
  repositoryId?: number | undefined;
}

export function RepositoryScope({ repositories, repositoryId }: RepositoryScopeProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();
  const selected = repositories.find((repository) => repository.id === repositoryId);

  function changeRepository(value: string) {
    const params = new URLSearchParams(searchParams.toString());
    if (!value || value === "all") params.delete("repositoryId");
    else params.set("repositoryId", value);
    params.delete("page");
    const query = params.toString();
    startTransition(() => router.push(`${pathname}${query ? `?${query}` : ""}`));
  }

  return (
    <div className={styles.scope} aria-busy={pending}>
      <Combobox
        label="Repository"
        hideLabel
        value={repositoryId === undefined ? "all" : String(repositoryId)}
        options={[{ value: "all", label: "All repositories" }, ...repositories.map((repository) => ({ value: String(repository.id), label: repository.name }))]}
        onValueChange={changeRepository}
        disabled={repositories.length === 0 || pending}
        emptyMessage="No matching repositories"
        className={styles.scopeControl!}
      />
      {selected && <p className={styles.scopeName}>Scope: {selected.name}</p>}
      <span role="status" className={styles.srOnly}>{pending ? "Loading repository scope." : ""}</span>
    </div>
  );
}
