"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { AppError, UnauthorizedError, ValidationError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import {
  createWorkspaceWithTrial,
  getWorkspaceForUser,
  parseProfile,
} from "@/services/workspace";

/**
 * Server actions for the business profile.
 *
 * Both actions re-validate everything. A server action is a public HTTP
 * endpoint wearing a function's clothes — anything the client sent can be
 * forged, including fields the form never rendered.
 */

export interface ActionState {
  ok: boolean;
  message?: string;
  fieldErrors?: Record<string, string[]>;
}

/** Rebuild the profile object from FormData, including the dynamic services list. */
function profileFromFormData(formData: FormData) {
  const rawServices = formData.get("services");
  let services: unknown = [];
  if (typeof rawServices === "string" && rawServices.trim()) {
    try {
      services = JSON.parse(rawServices);
    } catch {
      throw new ValidationError("The services list could not be read. Please try again.");
    }
  }

  return {
    name: formData.get("name") ?? "",
    whatWeDo: formData.get("whatWeDo") ?? "",
    positioning: formData.get("positioning") ?? "",
    toneNotes: formData.get("toneNotes") ?? "",
    services,
    boilerplate: {
      paymentTerms: formData.get("paymentTerms") ?? "",
      scopeChanges: formData.get("scopeChanges") ?? "",
      cancellation: formData.get("cancellation") ?? "",
    },
  };
}

function toActionState(err: unknown): ActionState {
  if (err instanceof ValidationError) {
    const details = err.details as { fieldErrors?: Record<string, string[]> } | undefined;
    return { ok: false, message: err.message, fieldErrors: details?.fieldErrors };
  }
  if (err instanceof AppError) {
    return { ok: false, message: err.message };
  }
  logger.error(
    { err: err instanceof Error ? err.message : String(err) },
    "Unexpected error in workspace action",
  );
  return { ok: false, message: "Something went wrong. Please try again." };
}

/**
 * Create the workspace and start the 7-day trial.
 *
 * Redirects on success, so it never returns in the happy path. Next implements
 * redirect() by throwing, which is why it sits outside the try block — catching
 * it would turn a successful redirect into an error message.
 */
export async function createWorkspaceAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  let created = false;

  try {
    const session = await auth();
    if (!session?.user?.id) throw new UnauthorizedError();

    const profile = parseProfile(profileFromFormData(formData));

    // Attribution, captured at signup because hosted checkout redirects
    // routinely drop client state later. Null is the organic case.
    const refCodeRaw = formData.get("refCode");
    const refCode =
      typeof refCodeRaw === "string" && refCodeRaw.trim() ? refCodeRaw.trim().slice(0, 64) : null;

    await createWorkspaceWithTrial({ userId: session.user.id, profile, refCode });
    created = true;
  } catch (err) {
    return toActionState(err);
  }

  if (created) {
    revalidatePath("/", "layout");
    redirect("/documents");
  }

  return { ok: true };
}

/** Update the profile in place. Stays on the page so the user sees it saved. */
export async function updateProfileAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    const session = await auth();
    if (!session?.user?.id) throw new UnauthorizedError();

    const workspace = await getWorkspaceForUser(session.user.id);
    if (!workspace) throw new ValidationError("No workspace found.");

    const profile = parseProfile(profileFromFormData(formData));

    const { updateProfile } = await import("@/services/workspace");
    await updateProfile({
      userId: session.user.id,
      workspaceId: workspace.id,
      profile,
    });

    revalidatePath("/settings");
    return { ok: true, message: "Saved." };
  } catch (err) {
    return toActionState(err);
  }
}
