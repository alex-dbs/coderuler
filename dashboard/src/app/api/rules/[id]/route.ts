import { getDatabase } from "@/lib/database";
import { getRule } from "@/lib/queries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;
  const ruleId = Number(id);
  if (!Number.isSafeInteger(ruleId) || ruleId <= 0) {
    return Response.json({ error: "Rule ID must be a positive safe integer." }, { status: 400 });
  }

  const searchParams = new URL(request.url).searchParams;
  const repositoryValue = searchParams.get("repositoryId");
  const repositoryId = repositoryValue === null ? undefined : Number(repositoryValue);
  if (repositoryId !== undefined && (!Number.isSafeInteger(repositoryId) || repositoryId <= 0)) {
    return Response.json({ error: "repositoryId must be a positive safe integer." }, { status: 400 });
  }
  const pageValue = searchParams.get("page");
  const page = pageValue === null ? 1 : Number(pageValue);
  if (!Number.isSafeInteger(page) || page <= 0) {
    return Response.json({ error: "page must be a positive safe integer." }, { status: 400 });
  }

  try {
    const details = getRule(getDatabase(), ruleId, repositoryId, page);
    if (details === null) {
      return Response.json({ error: "Rule not found." }, { status: 404 });
    }
    return Response.json(details);
  } catch (error) {
    console.error("Could not load dashboard data.", error);
    return Response.json({ error: "Could not load dashboard data." }, { status: 500 });
  }
}
