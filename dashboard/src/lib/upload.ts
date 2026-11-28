export const MAX_REPORT_BYTES = 25 * 1024 * 1024;
export const MAX_REQUEST_BYTES = 26 * 1024 * 1024;

export async function readReportForm(request: Request): Promise<FormData | Response> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data(?:\s*;|$)/i.test(contentType)) {
    return Response.json({
      error: "Use multipart/form-data with repository and report fields.",
    }, { status: 415 });
  }

  if (Number(request.headers.get("content-length")) > MAX_REQUEST_BYTES) {
    void request.body?.cancel().catch((error: unknown) => {
      console.error("Could not cancel oversized report upload.", error);
    });
    return Response.json({ error: "Report uploads must be 26 MiB or smaller." }, { status: 413 });
  }

  let receivedBytes = 0;
  let exceededLimit = false;
  try {
    const limitedStream = request.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        receivedBytes += chunk.byteLength;
        if (receivedBytes > MAX_REQUEST_BYTES) {
          exceededLimit = true;
          controller.error(new Error("Report upload request exceeded the byte limit."));
          return;
        }
        controller.enqueue(chunk);
      },
    }));
    return await new Response(limitedStream, {
      headers: { "content-type": contentType },
    }).formData();
  } catch {
    return Response.json({
      error: exceededLimit
        ? "Report uploads must be 26 MiB or smaller."
        : "Invalid multipart form data.",
    }, { status: exceededLimit ? 413 : 400 });
  }
}
