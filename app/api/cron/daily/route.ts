import { timingSafeEqual } from "node:crypto";

import { serverEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

/**
 * Daily maintenance.
 *
 * Excluded from the middleware matcher because it authenticates with a shared
 * secret header, not a session. See middleware.ts.
 *
 * Four jobs, each of which turns a promise we made into something that actually
 * happens:
 *
 *   1. Expire trials whose 7 days elapsed without converting.
 *   2. Permanently delete workspaces whose post-refund grace period ended.
 *   3. Purge soft-deleted documents past their retention window.
 *   4. Reclaim orphaned reservations across all workspaces.
 *
 * Job 4 is a safety net, not the mechanism. Reservation expiry is evaluated
 * lazily on acquire so a crashed instance cannot lock a customer out until this
 * runs — but a workspace nobody touches again would otherwise keep its orphan
 * rows forever.
 *
 * Every job is independent and failure-isolated. One throwing must not stop the
 * other three, because "deletion stopped happening" is a promise broken quietly.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function authorized(req: Request, secret: string): boolean {
  const header = req.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

interface JobResult {
  name: string;
  ok: boolean;
  affected: number;
  error?: string;
}

async function run(name: string, fn: () => Promise<number>): Promise<JobResult> {
  try {
    const affected = await fn();
    return { name, ok: true, affected };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    logger.error({ job: name, error }, "Maintenance job failed");
    return { name, ok: false, affected: 0, error };
  }
}

/**
 * Vercel Cron invokes scheduled routes with GET and sends
 * `Authorization: Bearer $CRON_SECRET` when that variable is set on the
 * project. POST is accepted too so the job can be triggered by hand without
 * pretending to be the scheduler.
 *
 * There is deliberately no unauthenticated variant. This route deletes customer
 * data; an open endpoint that does that is not worth the convenience of a
 * liveness probe.
 */
async function runMaintenance(req: Request): Promise<Response> {
  const env = serverEnv();

  // Without a configured secret this route would be an unauthenticated
  // data-deletion endpoint. Refuse to run rather than run unprotected.
  if (!env.CRON_SECRET) {
    logger.error({}, "CRON_SECRET is not set — maintenance route disabled");
    return new Response("Not configured", { status: 503 });
  }

  if (!authorized(req, env.CRON_SECRET)) {
    return new Response("Unauthorized", { status: 401 });
  }

  const now = new Date();

  const results: JobResult[] = [];

  // 1. Trials that ran out of days. The allowance half is enforced at
  //    generation time by the budget check, which is the only place that can
  //    know about it.
  results.push(
    await run("expire_trials", async () => {
      const r = await prisma.entitlement.updateMany({
        where: { status: "TRIALING", trialEndsAt: { lte: now } },
        data: { status: "EXPIRED" },
      });
      return r.count;
    }),
  );

  // 2. Refunded workspaces whose grace period ended. The customer had 30 days
  //    of read-only access to export; this is where we honour the other half of
  //    that promise and actually delete.
  results.push(
    await run("purge_refunded_workspaces", async () => {
      const due = await prisma.workspace.findMany({
        where: {
          status: { in: ["READ_ONLY", "PENDING_DELETE"] },
          deleteAfter: { lte: now },
        },
        select: { id: true },
        take: 100,
      });

      for (const ws of due) {
        // Cascades handle documents, usage events, reservations, and tokens.
        await prisma.workspace.delete({ where: { id: ws.id } });
        logger.info({ workspaceId: ws.id }, "Workspace permanently deleted after grace period");
      }
      return due.length;
    }),
  );

  // 3. Soft-deleted documents past retention. Restorable until now, gone after.
  results.push(
    await run("purge_documents", async () => {
      const r = await prisma.document.deleteMany({
        where: { deletedAt: { not: null }, purgeAfter: { lte: now } },
      });
      return r.count;
    }),
  );

  // 4. Orphaned reservations, for workspaces that never came back.
  results.push(
    await run("reclaim_reservations", async () => {
      const r = await prisma.reservation.deleteMany({
        where: { expiresAt: { lt: now } },
      });
      return r.count;
    }),
  );

  // 5. Archived workspaces from completed transfers, past retention.
  results.push(
    await run("purge_archived_workspaces", async () => {
      const due = await prisma.workspace.findMany({
        where: { status: "ARCHIVED", deleteAfter: { lte: now } },
        select: { id: true },
        take: 100,
      });
      for (const ws of due) {
        await prisma.workspace.delete({ where: { id: ws.id } });
      }
      return due.length;
    }),
  );

  const failed = results.filter((r) => !r.ok);

  logger.info(
    { results, failedCount: failed.length },
    "Daily maintenance complete",
  );

  // 200 even with partial failure: the successful jobs did run, and a scheduler
  // retry would redo them. The failures are in the body and in the logs.
  return Response.json({
    ranAt: now.toISOString(),
    results,
    ok: failed.length === 0,
  });
}

export const GET = runMaintenance;
export const POST = runMaintenance;
