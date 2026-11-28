"use client";

import { useRef, useState, type SubmitEvent } from "react";
import { useRouter } from "next/navigation";
import { CircleHelp } from "lucide-react";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { FileDropzone } from "@/components/arc/file-dropzone/file-dropzone";
import { Input } from "@/components/arc/input/input";
import { Tooltip } from "@/components/arc/tooltip/tooltip";
import type { ImportResult } from "@/lib/types";
import { MAX_REPORT_BYTES } from "@/lib/upload";
import styles from "./import-report.module.css";

type ImportStatus = "idle" | "pending" | "imported" | "duplicate";

export function ImportReport({ initialRepository }: { initialRepository?: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [repository, setRepository] = useState(initialRepository ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState<ImportStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const pending = status === "pending";
  const complete = status === "imported" || status === "duplicate";
  const tooLarge = file !== null && file.size > MAX_REPORT_BYTES;
  const label = pending ? "Importing report" : status === "imported" ? "Report imported" : status === "duplicate" ? "Already imported" : "Import report";

  function updateRepository(value: string) {
    if (inFlight.current) return;
    setRepository(value);
    setStatus("idle");
    setError(null);
  }

  function changeOpen(next: boolean) {
    setOpen(next);
    if (next && initialRepository && !inFlight.current) {
      setRepository(initialRepository);
      setStatus("idle");
      setError(null);
    }
  }

  function updateFiles(files: File[]) {
    if (inFlight.current) return;
    setFile(files[0] ?? null);
    setStatus("idle");
    setError(null);
  }

  async function importReport(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || complete || !repository.trim() || !file || tooLarge) return;
    inFlight.current = true;
    setStatus("pending");
    setError(null);
    const form = new FormData();
    form.set("repository", repository);
    form.set("report", file);

    try {
      const response = await fetch("/api/reports", { method: "POST", body: form });
      const result: ImportResult | { error: string } = await response.json();
      if (!response.ok || "error" in result) {
        throw new Error("error" in result ? result.error : "Could not import the report. Try again.");
      }
      setStatus(result.duplicate ? "duplicate" : "imported");
      router.refresh();
    } catch (reason) {
      setStatus("idle");
      setError(reason instanceof TypeError ? "The upload connection failed. Check your connection and try again." : reason instanceof Error ? reason.message : "Could not import the report. Try again.");
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="primary">Import report</Button>
      </DialogTrigger>
      <DialogContent
        title="Import report"
        aria-describedby={undefined}
        headerExtra={
          <Tooltip content="Choose a file produced by coderuler check --report. Any filename is accepted.">
            <button className={styles.helpButton} type="button" aria-label="Report file information">
              <CircleHelp size={18} aria-hidden="true" />
            </button>
          </Tooltip>
        }
      >
        <form onSubmit={importReport} className={styles.form} aria-busy={pending}>
          <fieldset className={styles.fields} disabled={pending}>
            <Input
              label="Repository name *"
              name="repository"
              value={repository}
              onChange={(event) => updateRepository(event.target.value)}
              required
              autoComplete="off"
              autoFocus
              className={styles.input}
            />
            <div className={styles.fileField}>
              <FileDropzone
                label="Report file"
                description="Choose one CodeRuler report or drop it here"
                note="Required. One file, 25 MiB or smaller. Any filename is accepted."
                multiple={false}
                maxFiles={1}
                maxSize={MAX_REPORT_BYTES}
                onFilesChange={updateFiles}
                defaultItems={file ? [{ id: "selected-report", name: file.name, size: file.size, file }] : []}
              />
              {tooLarge && <Alert tone="danger" title="Report file is too large">Choose a file that is 25 MiB or smaller.</Alert>}
            </div>
          </fieldset>
          {error && <Alert tone="danger" title="Could not import the report">{error} Correct the report or retry with the same fields.</Alert>}
          {complete && (
            <Alert tone="success" title={label}>
              {status === "duplicate" ? `This file was already imported for ${repository.trim()}. No checks were added.` : `The report is stored for ${repository.trim()}. Its checks are included in dashboard totals.`}
            </Alert>
          )}
          <div className={styles.actions}>
            <Button
              variant="primary"
              type="submit"
              loading={pending}
              disabled={!repository.trim() || !file || tooLarge || complete}
            >
              {label}
            </Button>
          </div>
          <span role="status" className={styles.srOnly}>{pending ? "Importing report. Please wait." : ""}</span>
        </form>
      </DialogContent>
    </Dialog>
  );
}
