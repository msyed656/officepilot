import { auth } from "@/lib/auth";
import { toClientError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { buildWorkspaceExport } from "@/services/export";

/**
 * Download everything in this workspace as a zip.
 *
 * Deliberately works on a read-only workspace. After a refund the customer has
 * 30 days to take their work before it is deleted, and refusing the export
 * there would break the promise that makes a refund feel fair.
 *
 * Node runtime: zip generation and Prisma both need it.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const session = await auth();
  if (!session?.user?.id) {
    return new Response("Unauthorized", { status: 401 });
  }

  try {
    const result = await buildWorkspaceExport({ userId: session.user.id });

    return new Response(result.bytes as BodyInit, {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${result.filename}"`,
        "content-length": String(result.bytes.length),
        // An export is a point-in-time snapshot of personal data. Caching it
        // anywhere between here and the browser would be wrong.
        "cache-control": "no-store, private",
      },
    });
  } catch (err) {
    logger.error(
      { err: err instanceof Error ? err.message : String(err), userId: session.user.id },
      "Export failed",
    );
    const { status, body } = toClientError(err);
    return Response.json(body, { status });
  }
}
