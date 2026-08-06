"use client";

import { useActionState } from "react";

import { startCheckoutAction, type CheckoutState } from "@/app/actions/checkout";

/**
 * Upgrade to the $50 lifetime licence.
 *
 * The price, the one-time nature, and the guarantee are all stated on the
 * button itself. A limit or a term someone discovers after paying is a dispute;
 * one they read before paying is a plan feature.
 */
export function UpgradeButton({ context }: { context: "trial" | "expired" | "quota" }) {
  const [state, action, pending] = useActionState<CheckoutState, FormData>(
    startCheckoutAction,
    { ok: false },
  );

  const heading =
    context === "expired"
      ? "Your trial has ended"
      : context === "quota"
        ? "You've used this period's allowance"
        : "Keep OfficePilot forever";

  const body =
    context === "expired"
      ? "Your documents and profile are exactly as you left them. Unlock generating new ones."
      : context === "quota"
        ? "Your allowance resets automatically. Upgrading also raises it."
        : "One payment, no subscription, and your documents stay yours.";

  return (
    <div className="rounded-xl border border-neutral-900 p-6 dark:border-neutral-100">
      <p className="font-medium text-neutral-900 dark:text-neutral-100">{heading}</p>
      <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">{body}</p>

      <form action={action} className="mt-4">
        <button
          type="submit"
          disabled={pending}
          className="rounded-lg bg-neutral-900 px-5 py-2.5 text-sm font-medium text-white transition hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-300"
        >
          {pending ? "Opening checkout…" : "Get lifetime access — $50"}
        </button>
      </form>

      {state.message && !state.ok ? (
        <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">
          {state.message}
        </p>
      ) : null}

      <p className="mt-3 text-xs text-neutral-500 dark:text-neutral-400">
        One-time payment. 30-day money-back guarantee. Includes about 44
        documents a month, which resets monthly.
      </p>
    </div>
  );
}
