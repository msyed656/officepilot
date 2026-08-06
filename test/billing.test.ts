import { describe, expect, it } from "vitest";

import { isHandled, normalizeEmail } from "@/services/billing/stripe";

/**
 * Billing logic that is verifiable without a database.
 *
 * The transactional behaviour — grant, revoke, idempotency, rollback — needs
 * live Postgres and is covered in the integration suite. What is testable here
 * is the event routing and the email normalisation, and both have already been
 * the source of real bugs in products like this.
 */

describe("event routing", () => {
  it("does NOT act on checkout.session.completed", () => {
    // The bug this prevents: that event fires for async payment methods with
    // payment_status 'unpaid'. Granting on it hands the product away free to
    // anyone who starts a bank-debit checkout and never funds it. The money
    // arrives later, or never, and the licence is already issued.
    expect(isHandled("checkout.session.completed")).toBe(false);
  });

  it("acts on payment_intent.succeeded", () => {
    // Money has actually moved. This is the only safe moment to grant.
    expect(isHandled("payment_intent.succeeded")).toBe(true);
  });

  it("acts on refunds and disputes", () => {
    expect(isHandled("charge.refunded")).toBe(true);
    expect(isHandled("charge.dispute.created")).toBe(true);
  });

  it("ignores unrelated events rather than throwing", () => {
    // Stripe sends far more than we subscribe to. An unrecognised type must be
    // acknowledged, not error — a 5xx would make Stripe retry something we will
    // never act on.
    for (const t of [
      "customer.created",
      "invoice.paid",
      "payment_intent.created",
      "charge.succeeded",
      "payout.paid",
    ]) {
      expect(isHandled(t)).toBe(false);
    }
  });
});

describe("normalizeEmail", () => {
  it("lowercases and trims", () => {
    expect(normalizeEmail("  Sarah@Example.COM ")).toBe("sarah@example.com");
  });

  it("strips plus-tags, which people use constantly at checkout", () => {
    expect(normalizeEmail("sarah+officepilot@example.com")).toBe("sarah@example.com");
  });

  it("ignores dots only for Gmail, where they are genuinely insignificant", () => {
    expect(normalizeEmail("sarah.jones@gmail.com")).toBe("sarahjones@gmail.com");
    expect(normalizeEmail("sarah.jones@googlemail.com")).toBe("sarahjones@googlemail.com");

    // On other providers a dot IS significant. Stripping it everywhere would
    // merge two different people's licences.
    expect(normalizeEmail("sarah.jones@acme.com")).toBe("sarah.jones@acme.com");
  });

  it("is idempotent, so normalising twice cannot drift", () => {
    const once = normalizeEmail("Sarah.Jones+tag@Gmail.com");
    expect(normalizeEmail(once)).toBe(once);
  });

  it("matches the address someone pays with against the one they sign in with", () => {
    // The whole reason this function exists. Buyers routinely pay with a
    // personal address and sign in with a work one, or vice versa, and the
    // variants below are all one human.
    const variants = [
      "Sarah.Jones@gmail.com",
      "sarahjones@gmail.com",
      "sarah.jones+stripe@gmail.com",
      "  SARAHJONES@GMAIL.COM  ",
    ];
    const normalised = new Set(variants.map(normalizeEmail));
    expect(normalised.size).toBe(1);
  });

  it("does not crash on malformed input", () => {
    expect(normalizeEmail("not-an-email")).toBe("not-an-email");
    expect(normalizeEmail("")).toBe("");
  });
});
