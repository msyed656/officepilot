import { describe, expect, it } from "vitest";

import { _internal } from "@/services/export";

const { safeFilename, profileMarkdown } = _internal;

/**
 * Export.
 *
 * This one function keeps three separate promises: the terms of service commit
 * to a full export, EU and UK customers have a portability right, and after a
 * refund the read-only grace period exists precisely so someone can take their
 * work before it is deleted.
 */

describe("safeFilename", () => {
  it("turns a normal title into a readable filename", () => {
    expect(safeFilename("Proposal for Harborview Logistics", "clx123456789")).toBe(
      "proposal-for-harborview-logistics-456789.md",
    );
  });

  it("strips characters that would break a filesystem or a zip entry", () => {
    const name = safeFilename('Q3 "Review" / Notes: <draft>', "clxabcdef123");
    expect(name).not.toMatch(/["/<>:*?\\|]/);
    expect(name.endsWith(".md")).toBe(true);
  });

  it("keeps documents with identical titles distinct", () => {
    // Two proposals for the same client is completely normal, and an export
    // that silently overwrites one of them is data loss at the worst moment.
    const a = safeFilename("Proposal", "clxaaaaaa111111");
    const b = safeFilename("Proposal", "clxbbbbbb222222");
    expect(a).not.toBe(b);
  });

  it("falls back to a name when the title has nothing usable in it", () => {
    expect(safeFilename("???", "clx000000abcdef")).toBe("untitled-abcdef.md");
    expect(safeFilename("", "clx000000abcdef")).toBe("untitled-abcdef.md");
  });

  it("bounds the length, since long titles break some filesystems", () => {
    const name = safeFilename("x".repeat(500), "clx123456789abc");
    expect(name.length).toBeLessThan(80);
  });

  it("handles unicode without producing an unreadable name", () => {
    const name = safeFilename("Propuesta para Señor Muñoz", "clx123456789abc");
    expect(name).toMatch(/^[a-z0-9-]+\.md$/);
    expect(name).toContain("propuesta");
  });
});

describe("profileMarkdown", () => {
  const workspace = {
    name: "Northwind Advisory",
    whatWeDo: "We fix operational bottlenecks for small logistics companies.",
    positioning: "We do the work ourselves rather than handing over a deck.",
    toneNotes: "Direct and unfussy. We never use the word synergy.",
    services: [
      {
        name: "Fractional Ops Lead",
        description: "Two days a week embedded with the team.",
        rateCents: 450_000,
        unit: "month",
      },
    ],
    boilerplate: {
      paymentTerms: "50% on signature, 50% on delivery.",
      scopeChanges: "Quoted separately.",
      cancellation: "30 days notice.",
    },
  };

  it("includes every part of the profile the documents were generated from", () => {
    const md = profileMarkdown(workspace);
    expect(md).toContain("Northwind Advisory");
    expect(md).toContain("operational bottlenecks");
    expect(md).toContain("never use the word synergy");
    expect(md).toContain("Fractional Ops Lead");
    expect(md).toContain("50% on signature");
  });

  it("formats rates as currency rather than raw cents", () => {
    // The export is for a human. 450000 is not a price anyone recognises.
    const md = profileMarkdown(workspace);
    expect(md).toContain("4500.00 per month");
    expect(md).not.toContain("450000");
  });

  it("renders an empty profile without crashing or lying", () => {
    const md = profileMarkdown({
      name: "Untitled",
      whatWeDo: null,
      positioning: null,
      toneNotes: null,
      services: [],
      boilerplate: {},
    });
    expect(md).toContain("Untitled");
    expect(md).toContain("_Not set_");
    expect(md).toContain("_None_");
  });

  it("survives a malformed services column", () => {
    // Json columns come back as unknown, and a bad write elsewhere must not make
    // export — the thing standing between a customer and their data — throw.
    const md = profileMarkdown({
      ...workspace,
      services: "not an array" as unknown,
    });
    expect(md).toContain("Northwind Advisory");
    expect(md).toContain("_None_");
  });

  it("handles a service with no rate set", () => {
    const md = profileMarkdown({
      ...workspace,
      services: [{ name: "Discovery Call", description: "", rateCents: 0, unit: "call" }],
    });
    expect(md).toContain("Rate not set");
  });
});
