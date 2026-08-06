"use server";

import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { consumeTransfer, requestTransfer } from "@/services/recovery";

export interface RecoveryState {
  ok: boolean;
  message?: string;
}

/**
 * Request a recovery link.
 *
 * Always reports the same thing whether or not the address owns a licence. An
 * endpoint that distinguishes them is an oracle for which email addresses have
 * bought OfficePilot.
 */
export async function requestTransferAction(
  _prev: RecoveryState,
  formData: FormData,
): Promise<RecoveryState> {
  const email = formData.get("email");

  if (typeof email !== "string" || !email.includes("@") || email.length > 320) {
    return { ok: false, message: "Enter the email address you bought with." };
  }

  try {
    await requestTransfer(email);
  } catch (err) {
    // Even a genuine failure reports success, for the same reason. It is logged
    // loudly so a broken recovery path is visible to us rather than to nobody.
    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      "requestTransfer threw",
    );
  }

  return {
    ok: true,
    message:
      "If that address bought an OfficePilot licence, a recovery link is on its way. It expires in 15 minutes.",
  };
}

/**
 * Consume the token and move the licence.
 *
 * Reached only by POST from the confirmation page. The emailed link is a GET
 * that previews and consumes nothing, because corporate mail scanners open every
 * URL in an inbound message and would otherwise burn the token before the human
 * reads the email.
 */
export async function confirmTransferAction(
  _prev: RecoveryState,
  formData: FormData,
): Promise<RecoveryState> {
  const token = formData.get("token");
  if (typeof token !== "string" || !token) {
    return { ok: false, message: "This recovery link is missing its token." };
  }

  let destination: string | null = null;

  try {
    const session = await auth();

    // Signing in first is what proves the destination account is real and
    // controlled by whoever is confirming. Coming back here afterwards keeps
    // the token usable across that round trip.
    if (!session?.user?.id) {
      redirect(`/sign-in?callbackUrl=${encodeURIComponent(`/recover/confirm?token=${token}`)}`);
    }

    const result = await consumeTransfer({ token, newUserId: session.user.id });
    destination = result.workspaceId;
  } catch (err) {
    if (err instanceof AppError) {
      return { ok: false, message: err.message };
    }
    // redirect() works by throwing; let it through untouched.
    if (err && typeof err === "object" && "digest" in err) throw err;

    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      "confirmTransfer threw",
    );
    return { ok: false, message: "Something went wrong. Request a new link and try again." };
  }

  if (destination) redirect("/documents");
  return { ok: true };
}
