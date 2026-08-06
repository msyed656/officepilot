import { redirect } from "next/navigation";

import { createWorkspaceAction } from "@/app/actions/workspace";
import { ProfileForm } from "@/components/profile-form";
import { auth } from "@/lib/auth";
import { serverEnv } from "@/lib/env";
import { getWorkspaceForUser } from "@/services/workspace";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Set up your business — OfficePilot",
};

/**
 * First run. Creating the workspace also starts the trial, in one transaction.
 *
 * The page asks for the profile before granting access to anything else,
 * deliberately. A generation against an empty profile produces exactly what a
 * free chatbot produces, and a customer whose first document is generic has
 * already decided the product is not worth $50.
 */
export default async function OnboardingPage({
  searchParams,
}: {
  searchParams: Promise<{ ref?: string }>;
}) {
  const session = await auth();
  if (!session?.user?.id) redirect("/sign-in");

  // Already onboarded. Nothing here is idempotent-hostile, but there is no
  // reason to show the setup form twice.
  const existing = await getWorkspaceForUser(session.user.id);
  if (existing) redirect("/documents");

  const { ref } = await searchParams;
  const env = serverEnv();

  const trialDocs = Math.floor(env.TRIAL_BUDGET_MICROS / 17_000);

  return (
    <main className="mx-auto max-w-2xl px-6 py-16">
      <header className="mb-10">
        <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 dark:text-neutral-100">
          Tell OfficePilot about your business
        </h1>
        <p className="mt-3 text-neutral-600 dark:text-neutral-400">
          This is what makes your documents yours. OfficePilot writes using your
          services, your rates, your terms and your voice, so you stop
          re-explaining your business every time you need a proposal.
        </p>
        <p className="mt-4 rounded-lg bg-neutral-100 px-4 py-3 text-sm text-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">
          Your free trial covers about {trialDocs} documents over {env.TRIAL_DAYS}{" "}
          days. No card needed.
        </p>
      </header>

      <ProfileForm
        action={createWorkspaceAction}
        submitLabel="Start my trial"
        refCode={ref ?? null}
      />
    </main>
  );
}
