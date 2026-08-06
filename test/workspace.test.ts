import { describe, expect, it } from "vitest";

import {
  estimateProfileTokens,
  parseProfile,
  profileCompleteness,
  profileSchema,
  type ProfileInput,
} from "@/services/workspace";

/**
 * Business profile validation and scoring.
 *
 * The profile is the product's only differentiator, and it is also untrusted
 * input that gets sent to a paid API on every generation. Both of those make
 * this worth testing properly.
 */

const full: ProfileInput = {
  name: "Northwind Advisory",
  whatWeDo:
    "We help small logistics companies fix the operational bottlenecks that show up as missed deliveries and hours lost to manual data entry.",
  positioning:
    "Clients pick us because we do the work ourselves rather than handing them a deck and an invoice, and because we quote fixed fees.",
  toneNotes:
    "Direct and unfussy. Short paragraphs. We state the price early. We never use the word synergy.",
  services: [
    {
      name: "Fractional Ops Lead",
      description: "Two days a week embedded with the operations team.",
      rateCents: 450_000,
      unit: "month",
    },
  ],
  boilerplate: {
    paymentTerms: "50% on signature, 50% on delivery. Net 14.",
    scopeChanges: "Anything outside the agreed scope is quoted separately.",
    cancellation: "30 days written notice.",
  },
};

describe("profileSchema", () => {
  it("requires a business name", () => {
    const result = profileSchema.safeParse({ ...full, name: "   " });
    expect(result.success).toBe(false);
  });

  it("trims whitespace so a name of spaces cannot slip through", () => {
    const parsed = profileSchema.parse({ ...full, name: "  Acme  " });
    expect(parsed.name).toBe("Acme");
  });

  it("applies defaults so a minimal submission still produces a valid profile", () => {
    const parsed = profileSchema.parse({ name: "Solo Consultant" });
    expect(parsed.services).toEqual([]);
    expect(parsed.whatWeDo).toBe("");
    expect(parsed.boilerplate.paymentTerms).toBe("");
  });

  it("caps the services list", () => {
    const many = Array.from({ length: 21 }, (_, i) => ({
      name: `Service ${i}`,
      description: "",
      rateCents: 0,
      unit: "project",
    }));
    const result = profileSchema.safeParse({ ...full, services: many });
    expect(result.success).toBe(false);
  });

  it("bounds every long field, because the profile is billed on every generation", () => {
    // An unbounded field is an unbounded input-token cost AND a reservation
    // estimate that no longer reflects what will actually be sent.
    const result = profileSchema.safeParse({
      ...full,
      whatWeDo: "x".repeat(2_001),
    });
    expect(result.success).toBe(false);
  });

  it("rejects a negative rate", () => {
    const result = profileSchema.safeParse({
      ...full,
      services: [{ name: "Thing", description: "", rateCents: -1, unit: "project" }],
    });
    expect(result.success).toBe(false);
  });

  it("coerces a numeric string rate, since form data arrives as strings", () => {
    const parsed = profileSchema.parse({
      ...full,
      services: [{ name: "Thing", description: "", rateCents: "450000", unit: "project" }],
    });
    expect(parsed.services[0].rateCents).toBe(450_000);
  });
});

describe("parseProfile", () => {
  it("throws a ValidationError carrying field errors the form can render", () => {
    try {
      parseProfile({ name: "" });
      throw new Error("should have thrown");
    } catch (err) {
      const e = err as { code?: string; details?: { fieldErrors?: Record<string, string[]> } };
      expect(e.code).toBe("VALIDATION_ERROR");
      expect(e.details?.fieldErrors?.name?.length).toBeGreaterThan(0);
    }
  });

  it("ignores fields the schema does not declare", () => {
    // A server action is a public endpoint wearing a function's clothes.
    // Anything the client sends can be forged, including fields the form never
    // rendered.
    const parsed = parseProfile({ ...full, status: "ACTIVE", ownerId: "someone-else" });
    expect(parsed).not.toHaveProperty("status");
    expect(parsed).not.toHaveProperty("ownerId");
  });
});

describe("profileCompleteness", () => {
  it("scores a fully filled profile at 100", () => {
    expect(profileCompleteness(full)).toBe(100);
  });

  it("scores a bare name low", () => {
    const bare = profileSchema.parse({ name: "Acme" });
    expect(profileCompleteness(bare)).toBeLessThan(20);
  });

  it("weights services and rates above prose", () => {
    // Rates and services change what a proposal actually says. A positioning
    // paragraph mostly changes adjectives.
    const withServices = profileCompleteness({
      ...profileSchema.parse({ name: "Acme" }),
      services: full.services,
    });
    const withPositioning = profileCompleteness({
      ...profileSchema.parse({ name: "Acme" }),
      positioning: full.positioning,
    });
    expect(withServices).toBeGreaterThan(withPositioning);
  });

  it("never exceeds 100", () => {
    const stuffed: ProfileInput = {
      ...full,
      services: Array.from({ length: 20 }, () => full.services[0]),
    };
    expect(profileCompleteness(stuffed)).toBe(100);
  });
});

describe("estimateProfileTokens", () => {
  it("grows with the profile, since the profile is sent on every generation", () => {
    const small = estimateProfileTokens(profileSchema.parse({ name: "Acme" }));
    const large = estimateProfileTokens(full);
    expect(large).toBeGreaterThan(small);
  });

  it("keeps a maximal profile within a sane prompt budget", () => {
    // Worst case: every field at its cap and 20 services. If this were
    // unbounded, a single customer could make every one of their generations
    // cost several times the estimate the reservation was sized from.
    const maximal: ProfileInput = {
      name: "x".repeat(120),
      whatWeDo: "x".repeat(2_000),
      positioning: "x".repeat(2_000),
      toneNotes: "x".repeat(2_000),
      services: Array.from({ length: 20 }, () => ({
        name: "x".repeat(120),
        description: "x".repeat(600),
        rateCents: 100_000_000,
        unit: "x".repeat(40),
      })),
      boilerplate: {
        paymentTerms: "x".repeat(2_000),
        scopeChanges: "x".repeat(2_000),
        cancellation: "x".repeat(2_000),
      },
    };

    const tokens = estimateProfileTokens(maximal);
    expect(tokens).toBeLessThan(10_000);
  });

  it("never returns zero for a profile with content", () => {
    expect(estimateProfileTokens(full)).toBeGreaterThan(0);
  });
});
