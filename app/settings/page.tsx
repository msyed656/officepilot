import { redirect } from "next/navigation";

import { updateProfileAction } from "@/app/actions/workspace";
import { ProfileForm } from "@/components/profile-form";
import { auth } from "@/lib/auth";
import {
  getWorkspaceForUser,
  profileCompleteness,
  type ProfileInput,
} from "@/services/workspace";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Business profile — OfficePilot",
};

/** Prisma returns Json columns as unknown; narrow them back to the profile shape. */
function toProfileInput(ws: {
  name: string;
  whatWeDo: string | null;
  positioning: string | null;
  toneNotes: string | null;
  services: unknown;
  boilerplate: unknown;
}): ProfileInput {
  const boilerplate = (ws.boilerplate ?? {}) as Partial<ProfileInput["boilerplate"]>;
  return {
    name: ws.name,
    whatWeDo: ws.whatWeDo ?? "",
    positioning: ws.positioning ?? "",
    toneNotes: ws.toneNotes ?? "",
    services: Array.isArray(ws.services) ? (ws.services as ProfileInput["services"]) : [],
    boilerplate: {
      paymentTerms: boilerplate.paymentTerms ?? "",
      scopeChanges: boilerplate.scopeChanges ?? "",
      cancellation: boilerplate.cancellation ?? "",
    },
  };
}

export default async function SettingsPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/sign-in");

  const workspace = await getWorkspaceForUser(session.user.id);
  if (!workspace) redirect("/onboarding");

  const profile = toProfileInput(workspace);
  const completeness = profileCompleteness(profile);
  const readOnly = workspace.status !== "ACTIVE";

  return (
    <main className="mx-auto max-w-2xl px-6 py-16">
      <header className="mb-10">
        <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 dark:text-neutral-100">
          Business profile
        </h1>
        <p className="mt-3 text-neutral-600 dark:text-neutral-400">
          Everything OfficePilot writes is grounded in this. The more it knows,
          the less you edit.
        </p>

        {/* Framed as what the user gets, not as a form-completion chore. */}
        <div className="mt-6">
          <div className="flex items-baseline justify-between text-sm">
            <span className="text-neutral-700 dark:text-neutral-300">
              Profile strength
            </span>
            <span className="tabular-nums text-neutral-500 dark:text-neutral-400">
              {completeness}%
            </span>
          </div>
          <div
            className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800"
            role="progressbar"
            aria-valuenow={completeness}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Profile strength"
          >
            <div
              className="h-full rounded-full bg-neutral-900 transition-all dark:bg-neutral-100"
              style={{ width: `${completeness}%` }}
            />
          </div>
          {completeness < 70 ? (
            <p className="mt-2 text-sm text-neutral-500 dark:text-neutral-400">
              Adding your rates and a note on how you write makes the biggest
              difference to output quality.
            </p>
          ) : null}
        </div>
      </header>

      {readOnly ? (
        <div className="mb-8 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          This workspace is read-only. You can still view and export your
          documents, but the profile cannot be edited.
        </div>
      ) : (
        <ProfileForm
          action={updateProfileAction}
          initial={profile}
          submitLabel="Save changes"
        />
      )}
    </main>
  );
}
