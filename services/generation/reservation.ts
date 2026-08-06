import type { Prisma, PrismaClient } from "@prisma/client";

import { serverEnv } from "@/lib/env";
import {
  ConcurrencyLimitError,
  GlobalSpendLimitError,
  PaymentRequiredError,
  QuotaExceededError,
  WorkspaceArchivedError,
  WorkspaceReadOnlyError,
} from "@/lib/errors";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

/**
 * Reservation: how the cost ceiling is actually enforced.
 *
 * The problem this solves. Token counts only exist AFTER a generation finishes,
 * so the obvious order — check the balance, generate, record the cost — leaves a
 * window several requests can pass through having paid for none of it. And on
 * serverless every request may land on a different instance, so an in-memory
 * concurrency counter is invisible to whichever instance is handling the other
 * tab. Both controls end up advisory rather than enforced.
 *
 * So: reserve first, settle after.
 *
 *   acquire ─▶ [reclaim expired] ─▶ [check status] ─▶ [check global budget]
 *                                          │
 *                                          ▼
 *                          [check concurrency] ─▶ [check budget] ─▶ INSERT
 *                                          │
 *                                       reject ─▶ typed error, no provider call
 *
 *   settle  ─▶ write UsageEvent (real tokens) ─▶ add actual to period totals
 *                                             ─▶ delete reservation
 *
 * Expiry is lazy, evaluated on acquire, because a crashed instance must not lock
 * a paying customer out until some nightly job notices. A scheduled sweep would
 * mean up to a day of lockout after two crashes on a 2-concurrency limit.
 *
 * Serializable isolation is what makes the read-then-insert atomic. Two
 * concurrent acquires cannot both observe headroom only one of them can have.
 */

/** Result of a successful acquire. Hold this until the generation settles. */
export interface Reservation {
  id: string;
  workspaceId: string;
  estimateMicros: number;
  expiresAt: Date;
}

export interface SettleInput {
  reservationId: string;
  workspaceId: string;
  documentId?: string;
  model: string;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  costMicros: number;
  meteredAs:
    | "DOCUMENT_GENERATION"
    | "SECTION_REWRITE"
    | "TONE_EXTRACTION"
    | "UNMETERED_RETRY";
}

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * Anthropic pricing, dollars per million tokens.
 *
 * Kept next to the code that uses it so a price change is one edit. Cache reads
 * bill at 10% of base input; a cache WRITE bills at 125%, which is why caching
 * only pays for back-to-back generations and is a net loss for a customer who
 * writes one document and leaves.
 */
const PRICE_PER_MTOK: Record<string, { input: number; output: number }> = {
  "claude-haiku-4-5": { input: 1, output: 5 },
  "claude-sonnet-5": { input: 3, output: 15 },
};

/** Micros (millionths of a dollar) from real token counts. */
export function costMicrosFor(
  model: string,
  tokens: { inputTokens: number; cachedTokens?: number; outputTokens: number },
): number {
  const price = PRICE_PER_MTOK[model];
  if (!price) {
    // Unknown model: charge the highest known rate rather than zero. A pricing
    // gap must never read as free.
    logger.warn({ model }, "No price entry for model; charging highest known rate");
  }
  const rate = price ?? { input: 3, output: 15 };

  const cached = tokens.cachedTokens ?? 0;
  const billableInput = Math.max(0, tokens.inputTokens - cached);

  const dollars =
    (billableInput / 1e6) * rate.input +
    (cached / 1e6) * rate.input * 0.1 +
    (tokens.outputTokens / 1e6) * rate.output;

  return Math.ceil(dollars * 1e6);
}

/**
 * Upper-bound cost of a call, for the reservation.
 *
 * Sized from the model that will ACTUALLY be called, at max_tokens. Reserving an
 * expected value, or a cheap-model estimate for an expensive call, under-reserves
 * and makes the ceiling advisory again.
 */
export function estimateMicrosFor(
  model: string,
  promptTokens: number,
  maxOutputTokens: number,
): number {
  return costMicrosFor(model, {
    inputTokens: promptTokens,
    cachedTokens: 0,
    outputTokens: maxOutputTokens,
  });
}

/** Spend across all accounts today. The per-account ceiling says nothing about this. */
async function globalSpendTodayMicros(db: Db): Promise<number> {
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);

  const agg = await db.usageEvent.aggregate({
    _sum: { costMicros: true },
    where: { createdAt: { gte: startOfDay } },
  });

  return agg._sum.costMicros ?? 0;
}

/**
 * Reserve budget and a concurrency slot, or throw.
 *
 * Throws before any provider call is made, so a rejected request costs nothing.
 */
export async function acquireSlot(
  workspaceId: string,
  estimateMicros: number,
  db: PrismaClient = prisma,
): Promise<Reservation> {
  const env = serverEnv();
  const now = new Date();

  // Global circuit breaker, checked outside the transaction. Per-account
  // ceilings bound one customer; nothing else bounds all of them at once, and a
  // bug in context assembly is a five-figure bill. Approximate is fine here — it
  // only has to stop a runaway, not bill anyone.
  const globalSpend = await globalSpendTodayMicros(db);
  if (globalSpend + estimateMicros > env.AI_GLOBAL_DAILY_BUDGET_MICROS) {
    logger.error(
      { globalSpend, budget: env.AI_GLOBAL_DAILY_BUDGET_MICROS, workspaceId },
      "Global daily AI spend ceiling reached — generation paused",
    );
    throw new GlobalSpendLimitError();
  }

  return db.$transaction(
    async (tx) => {
      // Lazy expiry. Reclaim this workspace's abandoned reservations before
      // counting, so a crashed instance does not hold a slot until a cron runs.
      const reclaimed = await tx.reservation.deleteMany({
        where: { workspaceId, expiresAt: { lt: now } },
      });
      if (reclaimed.count > 0) {
        logger.warn(
          { workspaceId, count: reclaimed.count },
          "Reclaimed expired reservations — an earlier generation did not settle",
        );
      }

      const workspace = await tx.workspace.findUnique({
        where: { id: workspaceId },
        include: { entitlement: true },
      });

      if (!workspace) throw new PaymentRequiredError("no_entitlement");

      if (workspace.status === "ARCHIVED") throw new WorkspaceArchivedError();
      if (workspace.status === "READ_ONLY" || workspace.status === "PENDING_DELETE") {
        // Refunded. Reading and exporting still work; generating does not.
        throw new WorkspaceReadOnlyError(workspace.readOnlyUntil ?? now);
      }

      const ent = workspace.entitlement;
      if (!ent) throw new PaymentRequiredError("no_entitlement");
      if (ent.status === "REVOKED") throw new PaymentRequiredError("revoked");
      if (ent.status === "EXPIRED") throw new PaymentRequiredError("trial_expired");

      // A trial expires on days OR allowance, whichever comes first. This is the
      // days half; the allowance half falls out of the budget check below.
      if (ent.status === "TRIALING" && ent.trialEndsAt && ent.trialEndsAt <= now) {
        await tx.entitlement.update({
          where: { id: ent.id },
          data: { status: "EXPIRED" },
        });
        throw new PaymentRequiredError("trial_expired");
      }

      // Lazy period reset, same reasoning as lazy expiry: no scheduled job to
      // fail silently. Top-up budget and lifetime total deliberately survive.
      let periodCostMicros = ent.periodCostMicros;
      let periodEnd = ent.periodEnd;
      if (now >= ent.periodEnd) {
        const nextEnd = new Date(now);
        nextEnd.setUTCMonth(nextEnd.getUTCMonth() + 1);
        await tx.entitlement.update({
          where: { id: ent.id },
          data: {
            periodStart: now,
            periodEnd: nextEnd,
            periodCostMicros: 0,
            periodDocsGenerated: 0,
          },
        });
        periodCostMicros = 0;
        periodEnd = nextEnd;
      }

      // Concurrency, counted in the database because application memory is
      // per-instance on serverless and therefore enforces nothing.
      const active = await tx.reservation.findMany({
        where: { workspaceId, expiresAt: { gte: now } },
        select: { estimateMicros: true },
      });

      if (active.length >= env.GENERATION_CONCURRENCY_LIMIT) {
        throw new ConcurrencyLimitError(env.GENERATION_CONCURRENCY_LIMIT);
      }

      // Committed spend plus everything currently in flight. Counting in-flight
      // reservations is the whole point: without it, concurrent requests each see
      // headroom that only one of them can actually have.
      const reservedMicros = active.reduce((sum, r) => sum + r.estimateMicros, 0);
      const available =
        ent.periodBudgetMicros + ent.topUpBudgetMicros - periodCostMicros - reservedMicros;

      if (estimateMicros > available) {
        throw new QuotaExceededError(
          periodEnd,
          Math.max(0, available),
          ent.status === "TRIALING",
        );
      }

      const expiresAt = new Date(now.getTime() + env.RESERVATION_TTL_SECONDS * 1000);
      return tx.reservation.create({
        data: { workspaceId, estimateMicros, expiresAt },
        select: { id: true, workspaceId: true, estimateMicros: true, expiresAt: true },
      });
    },
    { isolationLevel: "Serializable" },
  );
}

/**
 * Settle a reservation: record what was actually spent and release the slot.
 *
 * MUST run on every path — success, provider failure, and client disconnect. A
 * missing UsageEvent is a silent revenue leak that cannot be reconstructed,
 * because the token counts are gone the moment the request ends.
 *
 * On Vercel a `finally` block does NOT run when the client disconnects; the
 * function is torn down. Callers must invoke this inside `after()` wired to
 * `ReadableStream.cancel`, or interrupted generations lose both the draft and the
 * cost record — and interrupted generations are systematically the expensive ones.
 *
 * Never throws. A settle failure must not turn a delivered document into a
 * user-visible error, but it must be loud in the logs with the token counts
 * attached so the cost is at least reconstructable by hand.
 */
export async function settle(
  input: SettleInput,
  db: PrismaClient = prisma,
): Promise<void> {
  const charged = input.meteredAs !== "UNMETERED_RETRY";

  try {
    await db.$transaction(async (tx) => {
      await tx.usageEvent.create({
        data: {
          workspaceId: input.workspaceId,
          documentId: input.documentId ?? null,
          vendor: "anthropic",
          model: input.model,
          inputTokens: input.inputTokens,
          cachedTokens: input.cachedTokens,
          outputTokens: input.outputTokens,
          costMicros: input.costMicros,
          meteredAs: input.meteredAs,
        },
      });

      // A provider 5xx still burns input tokens, so it is recorded above and
      // counts toward the GLOBAL budget — but it is not charged to the customer,
      // who did nothing wrong.
      if (charged) {
        await tx.entitlement.update({
          where: { workspaceId: input.workspaceId },
          data: {
            periodCostMicros: { increment: input.costMicros },
            lifetimeCostMicros: { increment: input.costMicros },
            ...(input.meteredAs === "DOCUMENT_GENERATION"
              ? { periodDocsGenerated: { increment: 1 } }
              : {}),
          },
        });
      }

      await tx.reservation.deleteMany({ where: { id: input.reservationId } });
    });
  } catch (err) {
    // Loud, with everything needed to rebuild the row by hand.
    logger.error(
      {
        err: err instanceof Error ? err.message : String(err),
        workspaceId: input.workspaceId,
        reservationId: input.reservationId,
        model: input.model,
        inputTokens: input.inputTokens,
        cachedTokens: input.cachedTokens,
        outputTokens: input.outputTokens,
        costMicros: input.costMicros,
        meteredAs: input.meteredAs,
      },
      "SETTLE FAILED — usage not recorded. Cost is unrecoverable from the database; rebuild from this log line.",
    );

    // Best effort: release the slot even if accounting failed, so a bookkeeping
    // problem does not also lock the customer out of the product they paid for.
    try {
      await db.reservation.deleteMany({ where: { id: input.reservationId } });
    } catch {
      // Nothing further to do. Lazy expiry will reclaim it.
    }
  }
}
