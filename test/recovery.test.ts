import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { _internal } from "@/services/recovery";
import {
  licenseKeyEmail,
  quotaWarningEmail,
  transferLinkEmail,
} from "@/services/notifications";

const { hashToken, generateToken, TOKEN_TTL_MINUTES, MAX_REQUESTS_PER_WINDOW } = _internal;

/**
 * Licence recovery.
 *
 * A lifetime licence outlives the Google account it was bought with, so this
 * flow is the difference between a stranded customer and a recovered one. It is
 * also a licence-theft vector if built carelessly, which is what most of these
 * assertions are about.
 */

describe("transfer tokens", () => {
  it("generates URL-safe tokens with no padding to mangle in an email", () => {
    for (let i = 0; i < 50; i++) {
      const t = generateToken();
      expect(t).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(t).not.toContain("=");
    }
  });

  it("generates tokens long enough that guessing is not a threat model", () => {
    // 32 random bytes, base64url encoded.
    expect(generateToken().length).toBeGreaterThanOrEqual(42);
  });

  it("never repeats", () => {
    const seen = new Set(Array.from({ length: 500 }, () => generateToken()));
    expect(seen.size).toBe(500);
  });

  it("stores only the hash, so a database leak does not hand over licences", () => {
    const token = generateToken();
    const stored = hashToken(token);

    expect(stored).not.toBe(token);
    expect(stored).toHaveLength(64); // sha256 hex
    expect(stored).toBe(createHash("sha256").update(token).digest("hex"));
  });

  it("hashes deterministically, so lookup by hash works", () => {
    const token = generateToken();
    expect(hashToken(token)).toBe(hashToken(token));
  });

  it("gives different tokens different hashes", () => {
    expect(hashToken(generateToken())).not.toBe(hashToken(generateToken()));
  });

  it("expires fast enough to limit an intercepted email", () => {
    // Long enough for a human to read an email and click; short enough that a
    // link sitting in a compromised mailbox is not a standing key to the
    // account.
    expect(TOKEN_TTL_MINUTES).toBeLessThanOrEqual(30);
    expect(TOKEN_TTL_MINUTES).toBeGreaterThanOrEqual(5);
  });

  it("rate-limits requests so the endpoint is not a mail cannon", () => {
    expect(MAX_REQUESTS_PER_WINDOW).toBeLessThanOrEqual(5);
    expect(MAX_REQUESTS_PER_WINDOW).toBeGreaterThanOrEqual(1);
  });
});

describe("transfer email", () => {
  const email = transferLinkEmail({
    to: "sarah@example.com",
    token: "TOKEN123",
    appUrl: "https://officepilot.app",
    expiresInMinutes: 15,
  });

  it("points at the confirmation page, not at a consuming endpoint", () => {
    // The link is a GET that previews and consumes nothing. Outlook Safe Links
    // and Proofpoint open every URL in an inbound message, so a token spent on
    // GET is burned by a scanner before the human reads the email.
    expect(email.text).toContain("/recover/confirm?token=TOKEN123");
  });

  it("tells the recipient a button press is required", () => {
    // Sets the expectation that opening the link is safe and insufficient,
    // which is exactly the property that defeats link scanners.
    expect(email.text.toLowerCase()).toContain("confirm");
    expect(email.text.toLowerCase()).toContain("nothing changes unless");
  });

  it("states the expiry and single use", () => {
    expect(email.text).toContain("15 minutes");
    expect(email.text.toLowerCase()).toContain("once");
  });

  it("tells someone who did not request it that they can ignore it", () => {
    expect(email.text.toLowerCase()).toContain("ignore this email");
  });
});

describe("licence key email", () => {
  const email = licenseKeyEmail({
    to: "sarah@example.com",
    licenseKey: "OP-ABCDE-FGHJK-MNPQR",
    appUrl: "https://officepilot.app",
  });

  it("includes the key", () => {
    expect(email.text).toContain("OP-ABCDE-FGHJK-MNPQR");
  });

  it("explains why the email is worth keeping", () => {
    // This email IS the recovery mechanism. A customer who deletes it has a
    // much worse day later.
    expect(email.text.toLowerCase()).toContain("keep this email");
  });

  it("states the refund window, since it is a promise we made", () => {
    expect(email.text).toContain("30 days");
  });
});

describe("quota warning email", () => {
  const email = quotaWarningEmail({
    to: "sarah@example.com",
    percentUsed: 90,
    resetAt: new Date("2026-09-01T00:00:00Z"),
    appUrl: "https://officepilot.app",
  });

  it("reassures that existing documents are unaffected", () => {
    // Hitting a limit on a product sold as "lifetime" is exactly the moment
    // someone fears they have lost access to their work.
    expect(email.text.toLowerCase()).toContain("stay available");
  });

  it("states when the allowance resets", () => {
    expect(email.text).toContain("2026");
  });
});
