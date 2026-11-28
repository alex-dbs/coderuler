import { getDatabase } from "@/lib/database";
import { listRules } from "@/lib/queries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request): Response {
  const value = new URL(request.url).searchParams.get("repositoryId");
  const repositoryId = value === null ? undefined : Number(value);
  if (repositoryId !== undefined && (!Number.isSafeInteger(repositoryId) || repositoryId <= 0)) {
    return Response.json({ error: "repositoryId must be a positive safe integer." }, { status: 400 });
  }

  try {
    return Response.json({ rules: listRules(getDatabase(), repositoryId) });
  } catch (error) {
    console.error("Could not load dashboard data.", error);
    return Response.json({ error: "Could not load dashboard data." }, { status: 500 });
  }
}
