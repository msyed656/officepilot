import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * The middleware matcher, verified as behaviour rather than trusted by eye.
 *
 * This exists because of a failure mode with no symptoms. Stripe POSTs to
 * /api/webhooks/stripe with a signature header and no session cookie. If that
 * path sits inside the matcher, edge auth sees an unauthenticated request and
 * issues a redirect. Stripe reads the 3xx as a failed delivery, retries a few
 * times, and gives up.
 *
 * Nothing throws. Nothing is logged. The customer's card is charged and their
 * licence is never granted, and the first anyone hears about it is a support
 * email or a chargeback.
 *
 * The matcher is read from the source rather than imported, because importing
 * middleware.ts evaluates NextAuth at module scope and drags the whole auth
 * stack into a test that only cares about a regex.
 */

function extractMatcher(): string {
  const source = readFileSync(join(process.cwd(), "middleware.ts"), "utf8");

  // The matcher is the single quoted string starting with "/((?!"
  const match = source.match(/"(\/\(\(\?![^"]*)"/);
  if (!match) {
    throw new Error(
      "Could not find the matcher pattern in middleware.ts. If the shape changed, update this test — do not delete it.",
    );
  }

  // The source is TypeScript, so backslashes are escaped for the string
  // literal. Unescape them to get the pattern the runtime actually compiles.
  return match[1].replace(/\\\\/g, "\\");
}

const matcher = extractMatcher();
const rx = new RegExp(`^${matcher}$`);

/** True when middleware runs for this path, i.e. the path is behind edge auth. */
function isGuarded(path: string): boolean {
  return rx.test(path);
}

describe("middleware matcher", () => {
  it("BYPASSES the Stripe webhook — the whole reason this test exists", () => {
    expect(isGuarded("/api/webhooks/stripe")).toBe(false);
  });

  it("bypasses any webhook path, not just the Stripe one", () => {
    expect(isGuarded("/api/webhooks/attribution")).toBe(false);
    expect(isGuarded("/api/webhooks/anything/nested")).toBe(false);
  });

  it("bypasses cron, which authenticates with a shared secret not a session", () => {
    expect(isGuarded("/api/cron/daily")).toBe(false);
  });

  it("bypasses Auth.js's own endpoints", () => {
    // Auth.js must not sit behind the session check it exists to establish.
    expect(isGuarded("/api/auth/signin")).toBe(false);
    expect(isGuarded("/api/auth/callback/google")).toBe(false);
  });

  it("bypasses build output and static assets", () => {
    expect(isGuarded("/_next/static/chunk.js")).toBe(false);
    expect(isGuarded("/_next/image")).toBe(false);
    expect(isGuarded("/favicon.ico")).toBe(false);
    expect(isGuarded("/logo.png")).toBe(false);
  });

  it("STILL GUARDS application pages", () => {
    // The exclusions must not be so broad that they let real pages through.
    // A matcher that bypasses everything passes every test above and protects
    // nothing.
    expect(isGuarded("/documents")).toBe(true);
    expect(isGuarded("/documents/abc123")).toBe(true);
    expect(isGuarded("/account/billing")).toBe(true);
    expect(isGuarded("/onboarding")).toBe(true);
  });

  it("still guards non-excluded API routes", () => {
    // Generation is a paid action and must require a session.
    expect(isGuarded("/api/generate")).toBe(true);
    expect(isGuarded("/api/documents")).toBe(true);
  });

  it("guards public marketing pages, which PUBLIC_ROUTES then allows through", () => {
    // Two different layers. The matcher decides whether middleware RUNS; the
    // authorized() callback decides whether the request is ALLOWED. Public
    // pages are matched and then permitted, which is what lets a signed-in user
    // be redirected off /sign-in.
    expect(isGuarded("/sign-in")).toBe(true);
    expect(isGuarded("/pricing")).toBe(true);
    expect(isGuarded("/recover")).toBe(true);
  });
});
