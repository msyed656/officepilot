import { RecoverForm } from "@/components/recover-form";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Recover your workspace — OfficePilot",
};

/**
 * Public by design. This page exists precisely for people who cannot sign in,
 * so putting it behind sign-in would defeat it.
 */
export default function RecoverPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-16">
      <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 dark:text-neutral-100">
        Recover your workspace
      </h1>
      <p className="mt-3 text-neutral-600 dark:text-neutral-400">
        Lost access to the Google account you signed up with? Enter the email
        address you bought with and we will send a link to move your licence and
        documents to a new account.
      </p>

      <div className="mt-8">
        <RecoverForm />
      </div>

      <p className="mt-8 text-sm text-neutral-500 dark:text-neutral-400">
        Licences cannot be moved during the 30-day refund window. If you bought
        recently, wait until the window closes or contact support.
      </p>
    </main>
  );
}
