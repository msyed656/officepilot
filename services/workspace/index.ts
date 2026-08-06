import { z } from "zod";

import { serverEnv } from "@/lib/env";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

/**
 * Workspace creation and the business profile.
 *
 * The profile is not settings. It IS the product: every generation is grounded
 * in it, and it is the only reason OfficePilot beats a free chatbot that writes
 * perfectly good prose. A thin profile produces generic output, so the form
 * that fills this in is the most important screen in the application.
 */

/** One service the business sells. Rates are cents, for the same reason costs are micros. */
export const serviceSchema = z.object({
  name: z.string().trim().min(1, "Give the service a name").max(120),
  description: z.string().trim().max(600).default(""),
  rateCents: z.coerce
    .number()
    .int("Use whole cents")
    .min(0)
    .max(100_000_000)
    .default(0),
  unit: z.string().trim().max(40).default("project"),
});

export const boilerplateSchema = z.object({
  paymentTerms: z.string().trim().max(2_000).default(""),
  scopeChanges: z.string().trim().max(2_000).default(""),
  cancellation: z.string().trim().max(2_000).default(""),
});

/**
 * Length caps exist for cost, not tidiness. The profile is sent on every
 * generation, so an unbounded field is an unbounded input-token bill and a
 * reservation estimate that no longer reflects reality.
 */
export const profileSchema = z.object({
  name: z.string().trim().min(1, "Your business needs a name").max(120),
  whatWeDo: z.string().trim().max(2_000).default(""),
  positioning: z.string().trim().max(2_000).default(""),
  toneNotes: z.string().trim().max(2_000).default(""),
  services: z.array(serviceSchema).max(20, "20 services is plenty").default([]),
  boilerplate: boilerplateSchema.default({
    paymentTerms: "",
    scopeChanges: "",
    cancellation: "",
  }),
});

export type ProfileInput = z.infer<typeof profileSchema>;

/**
 * Rough token cost of the profile, used to size reservations honestly.
 *
 * ~4 characters per token is close enough for a budget estimate and needs no
 * tokeniser dependency. It errs high, which is the safe direction: a
 * reservation that under-estimates lets spend drift past the ceiling.
 */
export function estimateProfileTokens(profile: ProfileInput): number {
  const text = [
    profile.name,
    profile.whatWeDo,
    profile.positioning,
    profile.toneNotes,
    profile.boilerplate.paymentTerms,
    profile.boilerplate.scopeChanges,
    profile.boilerplate.cancellation,
    ...profile.services.map(
      (s) => `${s.name} ${s.description} ${s.rateCents} ${s.unit}`,
    ),
  ].join(" ");

  return Math.ceil(text.length / 4);
}

/**
 * How complete the profile is, 0-100.
 *
 * Shown to the user because the honest framing is "the more this knows, the
 * better your documents", not "please fill in our form". Weighted by what
 * actually changes output: services and rates matter far more to a proposal
 * than a positioning paragraph does.
 */
export function profileCompleteness(profile: ProfileInput): number {
  let score = 0;
  if (profile.name.trim()) score += 10;
  if (profile.whatWeDo.trim().length > 40) score += 20;
  if (profile.services.length > 0) score += 25;
  if (profile.services.some((s) => s.rateCents > 0)) score += 15;
  if (profile.toneNotes.trim().length > 20) score += 15;
  if (profile.positioning.trim().length > 40) score += 10;
  if (profile.boilerplate.paymentTerms.trim()) score += 5;
  return Math.min(100, score);
}

/** The workspace a user owns, with its entitlement. Null when they have none yet. */
export async function getWorkspaceForUser(userId: string) {
  return prisma.workspace.findFirst({
    where: { ownerId: userId, status: { not: "ARCHIVED" } },
    include: { entitlement: true },
    orderBy: { createdAt: "asc" },
  });
}

/**
 * Create a workspace and start the trial, atomically.
 *
 * The trial is the same entitlement machinery as a paid licence in a different
 * state, not a parallel system. A separate trial framework would mean two
 * places to get metering wrong, and metering is the thing keeping a $50
 * one-time price solvent.
 *
 * Budget is denominated in micros rather than a document count because model
 * routing varies cost roughly threefold — a document cap does not bound spend.
 * ~85,000 micros is about five documents on the cheap model.
 */
export async function createWorkspaceWithTrial(input: {
  userId: string;
  profile: ProfileInput;
  refCode?: string | null;
}) {
  const env = serverEnv();
  const now = new Date();

  const existing = await getWorkspaceForUser(input.userId);
  if (existing) return existing;

  const trialEndsAt = new Date(now.getTime() + env.TRIAL_DAYS * 24 * 60 * 60 * 1000);

  // The trial's period must not end before the trial does, or a lazy period
  // reset would silently hand out a second allowance mid-trial.
  const periodEnd = new Date(trialEndsAt.getTime() + 24 * 60 * 60 * 1000);

  const workspace = await prisma.$transaction(async (tx) => {
    const ws = await tx.workspace.create({
      data: {
        ownerId: input.userId,
        name: input.profile.name,
        status: "ACTIVE",
        whatWeDo: input.profile.whatWeDo,
        positioning: input.profile.positioning,
        toneNotes: input.profile.toneNotes,
        services: input.profile.services,
        boilerplate: input.profile.boilerplate,
        refCode: input.refCode ?? null,
        refCodeCapturedAt: input.refCode ? now : null,
      },
    });

    await tx.entitlement.create({
      data: {
        workspaceId: ws.id,
        kind: "TRIAL",
        status: "TRIALING",
        trialEndsAt,
        periodStart: now,
        periodEnd,
        periodBudgetMicros: env.TRIAL_BUDGET_MICROS,
      },
    });

    return ws;
  });

  logger.info(
    { workspaceId: workspace.id, userId: input.userId, trialEndsAt },
    "Workspace created, trial started",
  );

  return getWorkspaceForUser(input.userId);
}

/**
 * Update the business profile.
 *
 * Refuses on a read-only workspace. A refunded customer can read and export,
 * but editing the grounding context of a product they no longer own is not a
 * thing that should quietly succeed.
 *
 * Editing invalidates the cached tone profile: it was derived from the old
 * profile and would otherwise keep steering generations after the business
 * changed. It is deliberately NOT recomputed here — that costs money and this
 * is a form submission, not a generation.
 */
export async function updateProfile(input: {
  userId: string;
  workspaceId: string;
  profile: ProfileInput;
}) {
  // Ownership is filtered in the same query that fetches the row, never checked
  // afterwards. Fetch-then-verify leaks existence through timing and error shape.
  const workspace = await prisma.workspace.findFirst({
    where: { id: input.workspaceId, ownerId: input.userId },
    select: { id: true, status: true },
  });

  if (!workspace) throw new NotFoundError("Workspace");

  if (workspace.status !== "ACTIVE") {
    throw new ValidationError(
      "This workspace is read-only and cannot be edited.",
    );
  }

  return prisma.workspace.update({
    where: { id: workspace.id },
    data: {
      name: input.profile.name,
      whatWeDo: input.profile.whatWeDo,
      positioning: input.profile.positioning,
      toneNotes: input.profile.toneNotes,
      services: input.profile.services,
      boilerplate: input.profile.boilerplate,
      toneProfile: null,
      toneProfileAt: null,
    },
  });
}

/** Parse untrusted form input into a validated profile. */
export function parseProfile(raw: unknown): ProfileInput {
  const result = profileSchema.safeParse(raw);
  if (!result.success) {
    throw new ValidationError("Some fields need attention.", result.error.flatten());
  }
  return result.data;
}
