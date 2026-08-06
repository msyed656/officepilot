import Link from "next/link";
import { redirect } from "next/navigation";

import { UpgradeButton } from "@/components/upgrade-button";
import { auth } from "@/lib/auth";
import { getWorkspaceForUser, profileCompleteness, type ProfileInput } from "@/services/workspace";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Documents — OfficePilot",
};

/**
 * The document library.
 *
 * Currently the empty state only. The list, the editor, and generation itself
 * land once the O3 quality gate passes — building the generation UI before
 * knowing whether grounded output beats a free chatbot would be building on an
 * untested assumption.
 */
export default async function DocumentsPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/sign-in");

  const workspace = await getWorkspaceForUser(session.user.id);
  if (!workspace) redirect("/onboarding");

  const ent = workspace.entitlement;
  const completeness = profileCompleteness({
    name: workspace.name,
    whatWeDo: workspace.whatWeDo ?? "",
    positioning: workspace.positioning ?? "",
    toneNotes: workspace.toneNotes ?? "",
    services: Array.isArray(workspace.services)
      ? (workspace.services as ProfileInput["services"])
      : [],
    boilerplate: (workspace.boilerplate ?? {
      paymentTerms: "",
      scopeChanges: "",
      cancellation: "",
    }) as ProfileInput["boilerplate"],
  });

  const remainingMicros = ent
    ? Math.max(0, ent.periodBudgetMicros + ent.topUpBudgetMicros - ent.periodCostMicros)
    : 0;
  // ~17,000 micros per document. Shown as documents because that is the unit a
  // customer thinks in; metered as cost because that is the unit that binds.
  const remainingDocs = Math.floor(remainingMicros / 17_000);

  return (
    <main className="mx-auto max-w-3xl px-6 py-16">
      <div className="flex items-baseline justify-between">
        <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 dark:text-neutral-100">
          {workspace.name}
        </h1>
        <Link
          href="/settings"
          className="text-sm text-neutral-600 underline-offset-4 hover:underline dark:text-neutral-400"
        >
          Business profile
        </Link>
      </div>

      {/* Limits are stated plainly and before they bite. A disclosed limit is a
          plan feature; a limit discovered at the moment it stops you is a
          refund request. */}
      {ent ? (
        <p className="mt-4 text-sm text-neutral-600 dark:text-neutral-400">
          {ent.status === "TRIALING" ? (
            <>
              Trial: <strong>{remainingDocs} documents</strong> left
              {ent.trialEndsAt
                ? `, until ${ent.trialEndsAt.toLocaleDateString()}`
                : null}
              .
            </>
          ) : ent.status === "ACTIVE" ? (
            <>
              <strong>{remainingDocs} documents</strong> left this month. Resets{" "}
              {ent.periodEnd.toLocaleDateString()}.
            </>
          ) : (
            <>Your licence is no longer active.</>
          )}
        </p>
      ) : null}

      {/* Shown while trialling, not only once the trial has run out. Someone
          deciding whether this is worth $50 should be able to act on that the
          moment they decide, not the moment we stop them. */}
      {ent && ent.status !== "ACTIVE" ? (
        <div className="mt-8">
          <UpgradeButton
            context={
              ent.status === "TRIALING"
                ? remainingDocs === 0
                  ? "quota"
                  : "trial"
                : "expired"
            }
          />
        </div>
      ) : null}

      {completeness < 70 ? (
        <div className="mt-8 rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
          <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
            Your profile is {completeness}% complete
          </p>
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            Documents get noticeably better once OfficePilot knows your rates and
            how you write.
          </p>
          <Link
            href="/settings"
            className="mt-3 inline-block text-sm font-medium text-neutral-900 underline underline-offset-4 dark:text-neutral-100"
          >
            Finish your profile
          </Link>
        </div>
      ) : null}

      <div className="mt-10 rounded-xl border border-dashed border-neutral-300 px-6 py-16 text-center dark:border-neutral-700">
        <p className="text-neutral-900 dark:text-neutral-100">No documents yet</p>
        <p className="mx-auto mt-2 max-w-sm text-sm text-neutral-500 dark:text-neutral-400">
          Document generation arrives once the quality gate passes. Your profile
          is saved and your trial has started.
        </p>
      </div>
    </main>
  );
}
