import { redirect } from "next/navigation";

import { auth, signIn } from "@/lib/auth";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Sign in — OfficePilot",
};

/**
 * Google is the only sign-in method.
 *
 * That keeps bcrypt, a reset flow, and a verification email off the path to
 * launch. The tradeoff it creates is real though: a lifetime licence outlives
 * the Google account it was bought with, which is what /recover exists for.
 */
export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ ref?: string; callbackUrl?: string }>;
}) {
  const session = await auth();
  if (session?.user?.id) redirect("/documents");

  const { ref, callbackUrl } = await searchParams;

  // Carry the attribution code through sign-in so it survives to onboarding,
  // where it is written to the workspace. Losing it here would mean every
  // referred signup looked organic.
  const destination = callbackUrl ?? (ref ? `/onboarding?ref=${encodeURIComponent(ref)}` : "/onboarding");

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-16">
      <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 dark:text-neutral-100">
        Sign in to OfficePilot
      </h1>
      <p className="mt-3 text-neutral-600 dark:text-neutral-400">
        Proposals, SOPs and client emails that already know your business.
      </p>

      <form
        className="mt-8"
        action={async () => {
          "use server";
          await signIn("google", { redirectTo: destination });
        }}
      >
        <button
          type="submit"
          className="flex w-full items-center justify-center gap-3 rounded-lg border border-neutral-300 bg-white px-5 py-3 text-sm font-medium text-neutral-900 transition hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5">
            <path
              fill="#4285F4"
              d="M23.06 12.25c0-.85-.08-1.67-.22-2.45H12v4.63h6.2a5.3 5.3 0 0 1-2.3 3.48v2.89h3.72c2.18-2 3.44-4.96 3.44-8.55Z"
            />
            <path
              fill="#34A853"
              d="M12 24c3.1 0 5.7-1.03 7.6-2.79l-3.72-2.89c-1.03.69-2.35 1.1-3.88 1.1-2.98 0-5.5-2.01-6.4-4.72H1.75v2.98A11.5 11.5 0 0 0 12 24Z"
            />
            <path
              fill="#FBBC05"
              d="M5.6 14.7a6.9 6.9 0 0 1 0-4.4V7.32H1.75a11.5 11.5 0 0 0 0 10.36L5.6 14.7Z"
            />
            <path
              fill="#EA4335"
              d="M12 4.75c1.68 0 3.19.58 4.38 1.72l3.28-3.28C17.7 1.19 15.1 0 12 0 7.48 0 3.57 2.6 1.75 6.32L5.6 9.3C6.5 6.59 9.02 4.75 12 4.75Z"
            />
          </svg>
          Continue with Google
        </button>
      </form>

      <p className="mt-6 text-sm text-neutral-500 dark:text-neutral-400">
        No card required. Your trial starts once you set up your business
        profile.
      </p>
    </main>
  );
}
