"use server";

import { redirect } from "next/navigation";
import Stripe from "stripe";

import { auth } from "@/lib/auth";
import { clientEnv, serverEnv } from "@/lib/env";
import { AppError, UnauthorizedError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { getWorkspaceForUser } from "@/services/workspace";

export interface CheckoutState {
  ok: boolean;
  message?: string;
}

/**
 * Start checkout for the $50 lifetime licence.
 *
 * The workspace id travels in PaymentIntent metadata, and that is the ONLY way
 * the webhook knows who paid. The buyer's Stripe email routinely differs from
 * the Google account they signed in with, so matching on email would strand
 * licences; metadata is the reliable link and the licence key emailed
 * afterwards is the recovery path if the account itself is ever lost.
 *
 * Nothing is granted here. The webhook grants on payment_intent.succeeded,
 * because a completed checkout session is not the same as money arriving.
 */
export async function startCheckoutAction(
  _prev: CheckoutState,
  _formData: FormData,
): Promise<CheckoutState> {
  let url: string | null = null;

  try {
    const env = serverEnv();
    const session = await auth();
    if (!session?.user?.id) throw new UnauthorizedError();

    const workspace = await getWorkspaceForUser(session.user.id);
    if (!workspace) {
      return { ok: false, message: "Set up your business profile first." };
    }

    if (workspace.entitlement?.status === "ACTIVE") {
      return { ok: false, message: "You already have a lifetime licence." };
    }

    const stripe = new Stripe(env.STRIPE_SECRET_KEY);

    const checkout = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [{ price: env.STRIPE_PRICE_ID_LIFETIME, quantity: 1 }],
      success_url: `${clientEnv.NEXT_PUBLIC_APP_URL}/documents?purchased=1`,
      cancel_url: `${clientEnv.NEXT_PUBLIC_APP_URL}/documents`,
      customer_email: session.user.email ?? undefined,
      // Metadata on the session does NOT reach the PaymentIntent, and the
      // webhook reads the PaymentIntent. Setting it in both places is the
      // difference between a granted licence and a support ticket.
      metadata: { workspaceId: workspace.id },
      payment_intent_data: {
        metadata: {
          workspaceId: workspace.id,
          purchaseEmail: session.user.email ?? "",
        },
      },
      // The refund promise is on the pricing page; repeating it at the moment
      // of payment is where it actually reduces hesitation.
      custom_text: {
        submit: {
          message: "30-day money-back guarantee. Lifetime access, no subscription.",
        },
      },
    });

    url = checkout.url;

    if (!url) {
      logger.error({ workspaceId: workspace.id }, "Stripe returned a session with no URL");
      return { ok: false, message: "Could not start checkout. Please try again." };
    }

    logger.info(
      { workspaceId: workspace.id, sessionId: checkout.id },
      "Checkout session created",
    );
  } catch (err) {
    if (err instanceof AppError) return { ok: false, message: err.message };
    if (err && typeof err === "object" && "digest" in err) throw err;

    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      "Checkout failed",
    );
    return { ok: false, message: "Could not start checkout. Please try again." };
  }

  // Outside the try: redirect() signals by throwing, and catching it here would
  // turn a working checkout into an error message.
  redirect(url);
}
