import { describe, expect, it } from "vitest";

import { costMicrosFor, estimateMicrosFor } from "@/services/generation/reservation";

/**
 * Cost arithmetic — the numbers the entire business model rests on.
 *
 * $50 one-time revenue against a serving cost that accrues for years. The only
 * thing holding those apart is metering that is correct to the unit, so these
 * assertions are load-bearing rather than decorative.
 *
 * The bug this file exists to prevent: an earlier design stored cost in CENTS.
 * A cheap-model document costs about 1.4 cents, which as an integer rounds to 1
 * — a ~29% undercount that lets a customer exceed the ceiling by ~40% while the
 * ledger insists everything is fine.
 */

// A representative grounded document: ~4k input (3k of it the cached business
// profile) and ~2.5k output.
const DOC = { inputTokens: 4_000, cachedTokens: 3_000, outputTokens: 2_500 };

describe("costMicrosFor", () => {
  it("prices a Haiku document inside the range the pricing model assumes", () => {
    const micros = costMicrosFor("claude-haiku-4-5", DOC);

    // $1/Mtok in, $5/Mtok out.
    //   billable input 1,000 → $0.001
    //   cached 3,000 at 10%  → $0.0003
    //   output 2,500         → $0.0125
    //                        = $0.0138 → 13,800 micros
    expect(micros).toBe(13_800);

    // The design assumes $0.014-$0.017 per document. If this drifts outside that
    // band, the $0.75/month ceiling buys a different number of documents and the
    // trial allowance and unit economics both need revisiting.
    expect(micros).toBeGreaterThanOrEqual(13_000);
    expect(micros).toBeLessThanOrEqual(17_000);
  });

  it("prices a Sonnet document about 3x higher, which is why routing matters", () => {
    const haiku = costMicrosFor("claude-haiku-4-5", DOC);
    const sonnet = costMicrosFor("claude-sonnet-5", DOC);

    expect(sonnet).toBe(41_400);
    expect(sonnet / haiku).toBeGreaterThan(2.9);

    // Because one model costs ~3x the other, a DOCUMENT COUNT cannot bound
    // spend. This ratio is the reason the ceiling is denominated in cost.
  });

  it("cannot be represented in whole cents — the reason metering is in micros", () => {
    const micros = costMicrosFor("claude-haiku-4-5", DOC);
    const asCents = micros / 10_000;

    expect(asCents).toBeLessThan(2);
    expect(Math.trunc(asCents)).toBe(1);

    // Truncating to 1 cent undercounts by more than 25%. Fifty documents against
    // a 75-cent ceiling would accumulate ~50 cents of recorded spend, so the
    // customer gets ~70 documents from a 50-document budget.
    const undercountRatio = (asCents - Math.trunc(asCents)) / asCents;
    expect(undercountRatio).toBeGreaterThan(0.25);
  });

  it("bills cached input at 10% of the base rate", () => {
    const allCached = costMicrosFor("claude-haiku-4-5", {
      inputTokens: 4_000,
      cachedTokens: 4_000,
      outputTokens: 0,
    });
    const noneCached = costMicrosFor("claude-haiku-4-5", {
      inputTokens: 4_000,
      cachedTokens: 0,
      outputTokens: 0,
    });

    expect(noneCached).toBe(4_000); // 4k tokens at $1/Mtok = $0.004
    expect(allCached).toBe(400); // same tokens at 10%
  });

  it("charges the highest known rate for an unknown model rather than zero", () => {
    const unknown = costMicrosFor("some-future-model", DOC);
    const sonnet = costMicrosFor("claude-sonnet-5", DOC);

    expect(unknown).toBe(sonnet);
    expect(unknown).toBeGreaterThan(0);

    // A missing price entry must never read as free. Silent zero-cost generation
    // is the exact failure the whole metering design exists to prevent.
  });

  it("never rounds a real generation down to zero", () => {
    const tiny = costMicrosFor("claude-haiku-4-5", {
      inputTokens: 10,
      cachedTokens: 0,
      outputTokens: 1,
    });

    expect(tiny).toBeGreaterThan(0);
  });

  it("treats a cancelled stream as the tokens actually consumed, not zero", () => {
    const cancelled = costMicrosFor("claude-haiku-4-5", {
      inputTokens: 4_000,
      cachedTokens: 3_000,
      outputTokens: 300, // user closed the tab partway through
    });

    expect(cancelled).toBeGreaterThan(0);
    expect(cancelled).toBeLessThan(costMicrosFor("claude-haiku-4-5", DOC));
  });

  it("handles cachedTokens exceeding inputTokens without going negative", () => {
    const weird = costMicrosFor("claude-haiku-4-5", {
      inputTokens: 1_000,
      cachedTokens: 5_000,
      outputTokens: 100,
    });

    expect(weird).toBeGreaterThan(0);
  });
});

describe("estimateMicrosFor", () => {
  it("reserves the worst case, not the expected case", () => {
    const estimate = estimateMicrosFor("claude-haiku-4-5", 4_000, 3_000);
    const actual = costMicrosFor("claude-haiku-4-5", DOC);

    expect(estimate).toBeGreaterThan(actual);

    // Reserving an expected value would let a run of longer-than-average
    // documents drift past the ceiling before anything noticed.
  });

  it("sizes from the model that will actually run", () => {
    const haiku = estimateMicrosFor("claude-haiku-4-5", 4_000, 3_000);
    const sonnet = estimateMicrosFor("claude-sonnet-5", 4_000, 3_000);

    expect(sonnet).toBeGreaterThan(haiku * 2.5);

    // Reserving a Haiku estimate for a Sonnet call under-reserves ~3x and makes
    // the ceiling advisory again.
  });

  it("assumes no cache hit, because a cold prefix is the common case", () => {
    // Prompt caching has a 5-minute TTL. A consultant who writes one document
    // and leaves never reads the cache, and a cache WRITE bills at 125% of base.
    // The reservation must not assume a discount that usually does not arrive.
    const estimate = estimateMicrosFor("claude-haiku-4-5", 4_000, 2_500);
    const withCacheAssumption = costMicrosFor("claude-haiku-4-5", {
      inputTokens: 4_000,
      cachedTokens: 3_000,
      outputTokens: 2_500,
    });

    expect(estimate).toBeGreaterThan(withCacheAssumption);
  });
});

describe("trial and period budgets", () => {
  const TRIAL_BUDGET = 85_000; // 5 documents
  const MONTHLY_BUDGET = 750_000; // $0.75

  it("gives the trial roughly the 5 documents the policy promises", () => {
    const perDoc = costMicrosFor("claude-haiku-4-5", DOC);
    const docs = Math.floor(TRIAL_BUDGET / perDoc);

    expect(docs).toBeGreaterThanOrEqual(5);
    expect(docs).toBeLessThanOrEqual(7);
  });

  it("gives a paid month enough documents to be worth $50", () => {
    const perDoc = costMicrosFor("claude-haiku-4-5", DOC);
    const docs = Math.floor(MONTHLY_BUDGET / perDoc);

    expect(docs).toBeGreaterThanOrEqual(40);
  });

  it("keeps three-year serving cost under the price paid", () => {
    // The heavy-user worst case: ceiling consumed every month for the full
    // lifetime commitment. If this exceeds $50 the pricing inverts.
    const threeYearMicros = MONTHLY_BUDGET * 36;
    const threeYearDollars = threeYearMicros / 1e6;

    expect(threeYearDollars).toBe(27);
    expect(threeYearDollars).toBeLessThan(50);
  });
});
