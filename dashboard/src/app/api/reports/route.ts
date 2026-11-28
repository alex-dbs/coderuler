import { createHash } from "node:crypto";
import { getDatabase } from "@/lib/database";
import { ingestReport } from "@/lib/queries";
import { parseReport } from "@/lib/report";
import type { CoderulerReport } from "@/lib/types";
import { MAX_REPORT_BYTES, readReportForm } from "@/lib/upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const form = await readReportForm(request);
  if (form instanceof Response) return form;

  const repositories = form.getAll("repository");
  const reports = form.getAll("report");
  const repository = repositories[0];
  const file = reports[0];
  if (repositories.length !== 1 || typeof repository !== "string" || repository.trim().length === 0
    || reports.length !== 1 || !(file instanceof File)) {
    return Response.json({ error: "Provide a repository name and one report file." }, { status: 400 });
  }
  if (file.size > MAX_REPORT_BYTES) {
    return Response.json({ error: "Report files must be 25 MiB or smaller." }, { status: 413 });
  }

  let text: string;
  let report: CoderulerReport;
  try {
    text = await file.text();
    report = parseReport(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Could not parse the report.";
    return Response.json({ error: `Invalid report: ${reason}` }, { status: 400 });
  }

  try {
    const sha256 = createHash("sha256").update(text, "utf8").digest("hex");
    const result = ingestReport(getDatabase(), repository.trim(), report, sha256);
    return Response.json(result, { status: result.duplicate ? 200 : 201 });
  } catch (error) {
    console.error("Could not store the report.", error);
    return Response.json({ error: "Could not store the report." }, { status: 500 });
  }
}
