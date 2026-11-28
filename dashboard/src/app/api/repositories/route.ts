import { getDatabase } from "@/lib/database";
import { listRepositories } from "@/lib/queries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(): Response {
  try {
    return Response.json({ repositories: listRepositories(getDatabase()) });
  } catch (error) {
    console.error("Could not load dashboard data.", error);
    return Response.json({ error: "Could not load dashboard data." }, { status: 500 });
  }
}
