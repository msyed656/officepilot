import NextAuth from "next-auth";

import { authConfig } from "@/lib/auth.config";

/**
 * Edge middleware for route protection.
 *
 * Imports lib/auth.config.ts, never lib/auth.ts. The full config pulls in the
 * Prisma adapter, which cannot load in the Edge runtime — importing it here
 * fails the build, which is the point.
 */
export default NextAuth(authConfig).auth;

/**
 * ⚠️ THE WEBHOOK EXCLUSION BELOW IS LOAD-BEARING. DO NOT "TIDY" IT.
 *
 * Stripe POSTs to /api/webhooks/stripe with a signature header and no session
 * cookie, because Stripe is not a signed-in user. If that path is inside this
 * matcher, edge auth sees an unauthenticated request and issues a redirect.
 * Stripe receives a 3xx, treats the delivery as failed, retries a few times,
 * and eventually gives up.
 *
 * Nothing errors on our side. No exception is logged. The customer's card is
 * charged and their licence is never granted, and the first you hear of it is
 * a support email or a chargeback.
 *
 * The webhook route does its own verification — raw-body HMAC signature check
 * plus a ProcessedWebhook idempotency row inside the same transaction as the
 * grant. It does not need and must not have session auth in front of it.
 *
 * /api/cron/* is excluded for the same reason: it authenticates with a shared
 * secret header, not a session.
 */
export const config = {
  matcher: [
    /*
     * Match everything EXCEPT:
     *   api/webhooks/*  — signature-authenticated, must never be redirected
     *   api/cron/*      — shared-secret authenticated
     *   api/auth/*      — Auth.js's own endpoints
     *   _next/static    — build output
     *   _next/image     — image optimiser
     *   favicon.ico, and anything with a file extension (public assets)
     */
    "/((?!api/webhooks|api/cron|api/auth|_next/static|_next/image|favicon.ico|.*\\..*).*)",
  ],
};
