import { z } from "zod";

/**
 * Centralised, validated environment configuration.
 *
 * Everything that reads process.env imports from here instead. One place to see
 * what the app needs, a readable failure on boot rather than a mystery
 * `undefined` deep inside a request, and no chance of a server secret being
 * inlined into a client bundle.
 *
 * Server-only values live in `serverSchema`. Anything the browser needs must be
 * prefixed NEXT_PUBLIC_ and declared in `clientSchema`.
 */

const nodeEnv = z.enum(["development", "test", "production"]);

const serverSchema = z.object({
  NODE_ENV: nodeEnv.default("development"),

  // ---- Database -----------------------------------------------------------
  DATABASE_URL: z.string().url(),

  // ---- Auth ---------------------------------------------------------------
  // Generate with: npx auth secret
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters"),
  AUTH_URL: z.string().url().optional(),

  // Google is the only provider at launch, so these are required rather than
  // optional. There is no credentials fallback: if Google is misconfigured,
  // nobody can sign in, and failing on boot is far better than discovering it
  // when a customer cannot log in.
  AUTH_GOOGLE_ID: z.string().min(1),
  AUTH_GOOGLE_SECRET: z.string().min(1),

  // ---- AI provider --------------------------------------------------------
  ANTHROPIC_API_KEY: z.string().min(1),

  /**
   * Global daily spend ceiling, in micros (millionths of a dollar).
   *
   * Per-account ceilings bound what any one customer can cost. They say nothing
   * about aggregate spend across every account at once, and a bug in context
   * assembly is a five-figure bill without this. Default is $50/day.
   *
   * Set a hard spend limit on the Anthropic key itself as well. This is the
   * application-level guard; that is the one that holds if this code is wrong.
   */
  AI_GLOBAL_DAILY_BUDGET_MICROS: z.coerce
    .number()
    .int()
    .positive()
    .default(50_000_000),

  /** Concurrent generations per workspace. Enforced in the database, not memory. */
  GENERATION_CONCURRENCY_LIMIT: z.coerce.number().int().positive().default(2),

  /**
   * How long a reservation is held before it can be reclaimed.
   *
   * A crashed instance leaves its reservation behind. Expiry is evaluated
   * lazily when the next generation tries to acquire a slot, so a crash cannot
   * lock a paying customer out until some nightly job notices.
   */
  RESERVATION_TTL_SECONDS: z.coerce.number().int().positive().default(300),

  // ---- Billing ------------------------------------------------------------
  // Stripe Managed Payments acts as merchant of record: it remits VAT in 100+
  // countries and absorbs dispute liability as the legal seller. Confirm it is
  // actually enabled on the account — availability is still gated by region and
  // business type. Without MoR, EU/UK VAT is owed from the first sale with no
  // threshold and the unit economics change.
  STRIPE_SECRET_KEY: z.string().min(1),
  STRIPE_WEBHOOK_SECRET: z.string().min(1),
  STRIPE_PRICE_ID_LIFETIME: z.string().min(1),

  // ---- Product policy -----------------------------------------------------
  /** Trial length in days. */
  TRIAL_DAYS: z.coerce.number().int().positive().default(7),
  /** Trial budget in micros. ~5 documents at ~17,000 micros each. */
  TRIAL_BUDGET_MICROS: z.coerce.number().int().positive().default(85_000),
  /** Paid monthly budget in micros. $0.75. */
  LIFETIME_PERIOD_BUDGET_MICROS: z.coerce
    .number()
    .int()
    .positive()
    .default(750_000),
  /** Money-back guarantee window. Also blocks licence transfer while open. */
  REFUND_WINDOW_DAYS: z.coerce.number().int().positive().default(30),
  /** Read-only grace after refund, for export before deletion. */
  READ_ONLY_GRACE_DAYS: z.coerce.number().int().positive().default(30),
  /** How long a soft-deleted document stays restorable. */
  DOCUMENT_RETENTION_DAYS: z.coerce.number().int().positive().default(30),

  // ---- Attribution --------------------------------------------------------
  // One-way signed feed to LeadPilot. Optional: OfficePilot must work perfectly
  // with no LeadPilot in existence, and it does not exist yet.
  ATTRIBUTION_WEBHOOK_URL: z.string().url().optional(),
  ATTRIBUTION_SIGNING_KEY: z.string().optional(),
  ATTRIBUTION_KEY_ID: z.string().optional(),

  // ---- Storage ------------------------------------------------------------
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),

  // ---- Transactional email ------------------------------------------------
  // Licence keys, receipts, recovery links, quota warnings. Separate from
  // anything LeadPilot does; these are transactional and go to customers who
  // asked for them.
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().email().optional(),

  // ---- Ops ----------------------------------------------------------------
  /** Shared secret for the daily maintenance route. Without it the route is open. */
  CRON_SECRET: z.string().min(16).optional(),
  SENTRY_DSN: z.string().optional(),
});

const clientSchema = z.object({
  NEXT_PUBLIC_APP_URL: z.string().url().default("http://localhost:3000"),
});

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("\n");
}

/**
 * Next.js inlines `process.env.NEXT_PUBLIC_*` at build time, so client values
 * must be referenced explicitly rather than spread from `process.env`.
 */
const clientResult = clientSchema.safeParse({
  NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
});

if (!clientResult.success) {
  throw new Error(
    `Invalid public environment variables:\n${formatIssues(clientResult.error)}`,
  );
}

export const clientEnv = clientResult.data;

/**
 * Server env is parsed lazily. Importing this module from a client component,
 * directly or transitively, would otherwise throw during the client build,
 * where server variables legitimately do not exist.
 */
let cachedServerEnv: z.infer<typeof serverSchema> | null = null;

export function serverEnv(): z.infer<typeof serverSchema> {
  if (typeof window !== "undefined") {
    throw new Error(
      "serverEnv() was called in the browser. Server environment variables are not available client-side — use clientEnv instead.",
    );
  }

  if (cachedServerEnv) return cachedServerEnv;

  const parsed = serverSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(
      `Invalid server environment variables:\n${formatIssues(parsed.error)}\n\n` +
        "Copy .env.example to .env and fill in the missing values.",
    );
  }

  cachedServerEnv = parsed.data;
  return cachedServerEnv;
}

export type ServerEnv = z.infer<typeof serverSchema>;
export type ClientEnv = z.infer<typeof clientSchema>;
