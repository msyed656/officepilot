import Stripe from "stripe";

import { serverEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { handleStripeEvent } from "@/services/billing/stripe";

/**
 * Stripe webhook endpoint.
 *
 * This route is EXCLUDED from the middleware matcher. Stripe POSTs with a
 * signature header and no session cookie; if edge auth sees it, it issues a
 * redirect, Stripe reads a 3xx as a failed delivery, retries a few times, and
 * gives up. Nothing errors on our side — the card is charged and the licence is
 * never granted. See the comment in middleware.ts before changing either file.
 *
 * Node runtime, not edge: signature verification needs node:crypto, and the
 * handler loads Prisma.
 */
export const runtime = "nodejs";

/**
 * Force dynamic. A cached webhook response would acknowledge deliveries that
 * were never processed.
 */
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const env = serverEnv();

  const signature = req.headers.get("stripe-signature");
  if (!signature) {
    logger.warn({}, "Stripe webhook with no signature header");
    return new Response("Missing signature", { status: 401 });
  }

  /**
   * RAW body. `req.json()` would parse and re-serialise, and the bytes Stripe
   * signed are not the bytes JSON.stringify produces — key order and whitespace
   * both differ. Verification then fails for every legitimate event, and the
   * tempting "fix" is to disable it on the one route that grants licences.
   */
  const rawBody = await req.text();

  const stripe = new Stripe(env.STRIPE_SECRET_KEY);

  let event: Stripe.Event;
  try {
    // Enforces Stripe's 5-minute timestamp tolerance as well as the HMAC, so a
    // captured request cannot be replayed indefinitely.
    event = stripe.webhooks.constructEvent(
      rawBody,
      signature,
      env.STRIPE_WEBHOOK_SECRET,
    );
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : String(err) },
      "Stripe signature verification failed",
    );
    // 401 with no side effects. Never leak why.
    return new Response("Invalid signature", { status: 401 });
  }

  try {
    const result = await handleStripeEvent(event);

    logger.info(
      { eventId: event.id, type: event.type, result: result.status },
      "Stripe webhook handled",
    );

    // 200 for processed, duplicate, ignored, and unmatched alike. Each of those
    // is final: retrying will not change the outcome, and a non-2xx would make
    // Stripe hammer the endpoint over something already resolved.
    return Response.json({ received: true, status: result.status });
  } catch (err) {
    // The handler rolled back. Return 5xx so Stripe retries with backoff, and
    // because the idempotency marker rolled back too, that retry is a genuine
    // second attempt rather than a no-op that silently drops the purchase.
    logger.error(
      {
        err: err instanceof Error ? err.message : String(err),
        eventId: event.id,
        type: event.type,
      },
      "Stripe webhook handler failed — returning 500 so Stripe retries",
    );
    return new Response("Handler error", { status: 500 });
  }
}

/**
 * Stripe only ever POSTs here. A GET is a scanner, a link preview, or someone
 * pasting the URL into a browser.
 */
export async function GET(): Promise<Response> {
  return new Response("Method not allowed", { status: 405 });
}
