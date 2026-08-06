"use client";

import { useActionState } from "react";

import {
  confirmTransferAction,
  requestTransferAction,
  type RecoveryState,
} from "@/app/actions/recovery";

const inputClass =
  "mt-2 block w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-neutral-900 shadow-sm outline-none transition focus:border-neutral-900 focus:ring-2 focus:ring-neutral-900/10 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100";

const buttonClass =
  "w-full rounded-lg bg-neutral-900 px-5 py-2.5 text-sm font-medium text-white transition hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-300";

/** Request a recovery link. */
export function RecoverForm() {
  const [state, action, pending] = useActionState<RecoveryState, FormData>(
    requestTransferAction,
    { ok: false },
  );

  if (state.ok && state.message) {
    return (
      <p
        role="status"
        className="rounded-lg border border-neutral-200 px-4 py-3 text-sm text-neutral-700 dark:border-neutral-800 dark:text-neutral-300"
      >
        {state.message}
      </p>
    );
  }

  return (
    <form action={action} className="space-y-4">
      <div>
        <label
          htmlFor="email"
          className="block text-sm font-medium text-neutral-900 dark:text-neutral-100"
        >
          Purchase email
        </label>
        <input
          id="email"
          name="email"
          type="email"
          required
          maxLength={320}
          autoComplete="email"
          placeholder="you@example.com"
          className={inputClass}
        />
      </div>

      {state.message && !state.ok ? (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {state.message}
        </p>
      ) : null}

      <button type="submit" disabled={pending} className={buttonClass}>
        {pending ? "Sending…" : "Send recovery link"}
      </button>
    </form>
  );
}

/**
 * Confirm the transfer.
 *
 * A real button, submitting a POST. The emailed link is a GET that only
 * previews, because Outlook Safe Links and Proofpoint open every URL in an
 * inbound message — a token consumed on GET would be spent by a scanner before
 * the recipient saw the email.
 */
export function ConfirmTransferForm({
  token,
  workspaceName,
  documentCount,
}: {
  token: string;
  workspaceName: string;
  documentCount: number;
}) {
  const [state, action, pending] = useActionState<RecoveryState, FormData>(
    confirmTransferAction,
    { ok: false },
  );

  return (
    <form action={action} className="space-y-5">
      <input type="hidden" name="token" value={token} />

      <div className="rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
        <p className="font-medium text-neutral-900 dark:text-neutral-100">
          {workspaceName}
        </p>
        <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
          {documentCount} {documentCount === 1 ? "document" : "documents"} will
          move to the account you are signed in with.
        </p>
      </div>

      {state.message && !state.ok ? (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {state.message}
        </p>
      ) : null}

      <button type="submit" disabled={pending} className={buttonClass}>
        {pending ? "Moving…" : "Move my licence here"}
      </button>

      <p className="text-sm text-neutral-500 dark:text-neutral-400">
        The old workspace is archived. This link works once.
      </p>
    </form>
  );
}
