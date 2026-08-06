import Link from "next/link";

import { ConfirmTransferForm } from "@/components/recover-form";
import { AppError } from "@/lib/errors";
import { previewTransfer } from "@/services/recovery";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Confirm transfer — OfficePilot",
  // Belt and braces against a link preview or crawler following the URL.
  robots: { index: false, follow: false },
};

/**
 * The page the emailed link opens.
 *
 * This is a GET and it CONSUMES NOTHING. Corporate mail security — Outlook Safe
 * Links, Proofpoint — issues a GET on every URL in an inbound message. If the
 * token were spent here, a scanner would burn it before the recipient read the
 * email, and the target market is exactly the Microsoft 365 population where
 * that happens.
 *
 * The transfer only happens when the button below is pressed, which is a POST.
 */
export default async function ConfirmTransferPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;

  if (!token) {
    return (
      <Shell title="This link is incomplete">
        <p>
          The recovery link is missing its token. Request a new one and open it
          directly from the email.
        </p>
        <RequestAgain />
      </Shell>
    );
  }

  try {
    const preview = await previewTransfer(token);

    return (
      <Shell title="Move your licence">
        <p>
          Confirm below and this workspace moves to whichever account you are
          signed in with. If you are not signed in yet, you will be asked to
          first.
        </p>
        <div className="mt-6">
          <ConfirmTransferForm
            token={token}
            workspaceName={preview.workspaceName}
            documentCount={preview.documentCount}
          />
        </div>
      </Shell>
    );
  } catch (err) {
    const message =
      err instanceof AppError
        ? err.message
        : "This recovery link is no longer valid.";

    return (
      <Shell title="This link no longer works">
        <p>{message}</p>
        <RequestAgain />
      </Shell>
    );
  }
}

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-16">
      <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 dark:text-neutral-100">
        {title}
      </h1>
      <div className="mt-3 space-y-4 text-neutral-600 dark:text-neutral-400">
        {children}
      </div>
    </main>
  );
}

function RequestAgain() {
  return (
    <Link
      href="/recover"
      className="inline-block text-sm font-medium text-neutral-900 underline underline-offset-4 dark:text-neutral-100"
    >
      Request a new link
    </Link>
  );
}
