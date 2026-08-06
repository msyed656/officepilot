import { randomBytes } from "node:crypto";

import type Stripe from "stripe";

import { serverEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

/**
 * Stripe webhook handling.
 *
 * This is the highest-value target in the application: it is the code path that
 * grants licences. Four things here are load-bearing and each one, done wrong,
 * fails silently rather than loudly.
 *
 * 1. GRANT ON payment_intent.succeeded, NOT checkout.session.completed.
 *    The session event fires for async payment methods with
 *    payment_status: 'unpaid'. Granting there hands the product away free to
 *    anyone who starts a bank-debit checkout and never funds it.
 *
 * 2. IDEMPOTENCY LIVES INSIDE THE GRANT TRANSACTION.
 *    Insert-then-grant loses a purchase permanently if the process dies between
 *    the two: the replay sees the marker, skips, and the customer is charged
 *    with nothing to show for it. Their only recourse is a chargeback.
 *
 * 3. THE ORDER IS KEYED ON THE PAYMENT INTENT, NOT THE EVENT.
 *    A refund is a different event. The handler has to find the original order.
 *
 * 4. REFUND IS ATOMIC ACROSS THREE TABLES.
 *    Order, Entitlement, and Workspace move together or not at all. A refunded
 *    order attached to an active entitlement is a customer who got their money
 *    back and kept generating on our bill, with nothing in the logs to say so.
 *
 * Signature verification and raw-body handling live in the route, not here.
 */

/** Events this handler acts on. Everything else is acknowledged and ignored. */
const HANDLED = new Set([
  "payment_intent.succeeded",
  "charge.refunded",
  "charge.dispute.created",
]);

export function isHandled(eventType: string): boolean {
  return HANDLED.has(eventType);
}

/**
 * Human-transcribable licence key: OP-XXXX-XXXX-XXXX.
 *
 * Crockford-style alphabet with I, L, O, and U removed, so a key read off a
 * screen or a phone call does not turn into a support ticket. 15 random
 * characters from a 32-symbol alphabet is 75 bits, which is not guessable.
 */
function generateLicenseKey(): string {
  const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const bytes = randomBytes(15);
  let out = "";
  for (let i = 0; i < 15; i++) {
    if (i > 0 && i % 5 === 0) out += "-";
    out += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return `OP-${out}`;
}

/**
 * Normalised email, shared by both sides of any email comparison.
 *
 * Without one agreed function, the same human address hashes and compares
 * differently depending on which code path formatted it.
 */
export function normalizeEmail(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  const [local, domain] = trimmed.split("@");
  if (!domain) return trimmed;
  const withoutTag = local.split("+")[0];
  const canonicalLocal =
    domain === "gmail.com" || domain === "googlemail.com"
      ? withoutTag.replace(/\./g, "")
      : withoutTag;
  return `${canonicalLocal}@${domain}`;
}

export interface HandleResult {
  status: "processed" | "duplicate" | "ignored" | "unmatched";
  detail?: string;
}

/**
 * Process one verified Stripe event.
 *
 * The caller has already verified the signature. This function owns idempotency
 * and all database effects.
 */
export async function handleStripeEvent(event: Stripe.Event): Promise<HandleResult> {
  if (!isHandled(event.type)) {
    return { status: "ignored", detail: event.type };
  }

  switch (event.type) {
    case "payment_intent.succeeded":
      return grantLicense(event);
    case "charge.refunded":
      return revokeLicense(event, "REFUNDED");
    case "charge.dispute.created":
      return revokeLicense(event, "CHARGED_BACK");
    default:
      return { status: "ignored", detail: event.type };
  }
}

/**
 * Grant a lifetime licence.
 *
 * Everything below happens in ONE transaction: the idempotency marker, the
 * order, and the entitlement upgrade. Partial application here is a customer
 * charged without a product.
 */
async function grantLicense(event: Stripe.Event): Promise<HandleResult> {
  const env = serverEnv();
  const intent = event.data.object as Stripe.PaymentIntent;

  const workspaceId = intent.metadata?.workspaceId;
  const purchaseEmailRaw =
    intent.metadata?.purchaseEmail ?? intent.receipt_email ?? undefined;

  // Checkout is only ever started from inside the app by a signed-in user, so
  // metadata should always carry the workspace. If it does not, something
  // created a payment outside the expected flow — acknowledge it so Stripe
  // stops retrying, and shout, because money changed hands with no product
  // attached and it needs a human.
  if (!workspaceId) {
    logger.error(
      { eventId: event.id, paymentIntent: intent.id, amount: intent.amount },
      "PAID EVENT WITH NO workspaceId IN METADATA — payment received, no licence granted. Manual intervention required.",
    );
    return { status: "unmatched", detail: "missing workspaceId metadata" };
  }

  const now = new Date();
  const refundableUntil = new Date(
    now.getTime() + env.REFUND_WINDOW_DAYS * 24 * 60 * 60 * 1000,
  );
  const periodEnd = new Date(now);
  periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 1);

  const licenseKey = generateLicenseKey();
  const purchaseEmail = purchaseEmailRaw ? normalizeEmail(purchaseEmailRaw) : null;

  try {
    const result = await prisma.$transaction(async (tx) => {
      // Idempotency INSIDE the transaction. If anything below fails, this marker
      // rolls back with it and Stripe's retry gets a real second attempt.
      const already = await tx.processedWebhook.findUnique({
        where: { source_eventId: { source: "stripe", eventId: event.id } },
      });
      if (already) return { status: "duplicate" as const };

      await tx.processedWebhook.create({
        data: { source: "stripe", eventId: event.id },
      });

      await tx.order.create({
        data: {
          workspaceId,
          providerPaymentId: intent.id,
          status: "PAID",
          amountCents: intent.amount,
          // Stripe gives lowercase; ISO 4217 is uppercase. Without this, revenue
          // across currencies cannot be aggregated and every report quietly
          // assumes USD.
          currency: intent.currency.toUpperCase(),
          purchasedAt: now,
          refundableUntil,
        },
      });

      // Trial becomes paid. The same entitlement row, moved states — a separate
      // paid row would mean two places to get metering wrong. periodCostMicros
      // is deliberately NOT reset: whatever the trial consumed this period is
      // already spent, and zeroing it would hand out a free extra allowance.
      await tx.entitlement.update({
        where: { workspaceId },
        data: {
          kind: "LIFETIME",
          status: "ACTIVE",
          licenseKey,
          purchaseEmail,
          redeemedAt: now,
          trialEndsAt: null,
          periodBudgetMicros: env.LIFETIME_PERIOD_BUDGET_MICROS,
          periodEnd,
        },
      });

      await tx.workspace.update({
        where: { id: workspaceId },
        data: { status: "ACTIVE", readOnlyUntil: null, deleteAfter: null },
      });

      return { status: "processed" as const };
    });

    if (result.status === "duplicate") {
      logger.info({ eventId: event.id }, "Duplicate Stripe event ignored");
      return { status: "duplicate" };
    }

    logger.info(
      { eventId: event.id, workspaceId, paymentIntent: intent.id, amount: intent.amount },
      "Licence granted",
    );
    return { status: "processed" };
  } catch (err) {
    // Rethrow so the route returns 5xx and Stripe retries. The transaction has
    // rolled back, marker included, so the retry is a genuine second attempt
    // rather than a no-op.
    logger.error(
      {
        err: err instanceof Error ? err.message : String(err),
        eventId: event.id,
        workspaceId,
        paymentIntent: intent.id,
      },
      "GRANT FAILED — rolled back. Stripe will retry.",
    );
    throw err;
  }
}

/**
 * Revoke on refund or chargeback.
 *
 * Order, Entitlement, and Workspace move together. The workspace becomes
 * read-only rather than inaccessible: the customer got their money back, and
 * taking their documents at the same moment is how a refund becomes a public
 * complaint.
 */
async function revokeLicense(
  event: Stripe.Event,
  reason: "REFUNDED" | "CHARGED_BACK",
): Promise<HandleResult> {
  const env = serverEnv();
  const charge = event.data.object as Stripe.Charge | Stripe.Dispute;

  const paymentIntentId =
    typeof charge.payment_intent === "string"
      ? charge.payment_intent
      : (charge.payment_intent?.id ?? null);

  if (!paymentIntentId) {
    logger.error(
      { eventId: event.id, type: event.type },
      "Refund/dispute event with no payment_intent — cannot locate the order.",
    );
    return { status: "unmatched", detail: "no payment_intent" };
  }

  const now = new Date();
  const readOnlyUntil = new Date(
    now.getTime() + env.READ_ONLY_GRACE_DAYS * 24 * 60 * 60 * 1000,
  );

  try {
    const result = await prisma.$transaction(async (tx) => {
      const already = await tx.processedWebhook.findUnique({
        where: { source_eventId: { source: "stripe", eventId: event.id } },
      });
      if (already) return { status: "duplicate" as const };

      const order = await tx.order.findUnique({
        where: { providerPaymentId: paymentIntentId },
      });

      if (!order) {
        // Acknowledge rather than retry forever: a refund for a payment we never
        // recorded will not start existing on the fourth attempt.
        logger.error(
          { eventId: event.id, paymentIntentId },
          "Refund for an unknown order — no matching purchase recorded.",
        );
        return { status: "unmatched" as const, detail: "order not found" };
      }

      await tx.processedWebhook.create({
        data: { source: "stripe", eventId: event.id },
      });

      await tx.order.update({
        where: { id: order.id },
        data: { status: reason, refundedAt: now },
      });

      await tx.entitlement.update({
        where: { workspaceId: order.workspaceId },
        data: {
          status: "REVOKED",
          revokedReason: reason,
          revokedAt: now,
        },
      });

      // Readable and exportable, generation off. deleteAfter is the same instant
      // the grace period ends, so the retention sweep has an explicit boundary
      // rather than recomputing policy at deletion time.
      await tx.workspace.update({
        where: { id: order.workspaceId },
        data: {
          status: "READ_ONLY",
          readOnlyUntil,
          deleteAfter: readOnlyUntil,
        },
      });

      return { status: "processed" as const, workspaceId: order.workspaceId };
    });

    if (result.status === "duplicate") {
      logger.info({ eventId: event.id }, "Duplicate Stripe event ignored");
      return { status: "duplicate" };
    }
    if (result.status === "unmatched") {
      return { status: "unmatched", detail: result.detail };
    }

    logger.info(
      { eventId: event.id, workspaceId: result.workspaceId, reason, readOnlyUntil },
      "Licence revoked; workspace read-only until the grace period ends",
    );
    return { status: "processed" };
  } catch (err) {
    logger.error(
      {
        err: err instanceof Error ? err.message : String(err),
        eventId: event.id,
        paymentIntentId,
        reason,
      },
      "REVOKE FAILED — rolled back. Stripe will retry.",
    );
    throw err;
  }
}
