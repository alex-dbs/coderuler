import { getDatabase } from "@/lib/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(): Response {
  try {
    getDatabase().prepare("SELECT 1 FROM repositories LIMIT 1").get();
    return Response.json({ status: "ok" });
  } catch (error) {
    console.error("Dashboard health check failed.", error);
    return Response.json({ error: "Could not load dashboard data." }, { status: 503 });
  }
}
