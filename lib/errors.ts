/**
 * Application error types.
 *
 * Typed errors let callers branch on failure kind without string-matching
 * messages, and let the API layer map a failure to the right HTTP status in one
 * place.
 *
 * OfficePilot extends the base set with errors for every business state a
 * customer can land in. That is deliberate: the two most common non-success
 * outcomes in this product are "signed in but has not bought" and "bought but
 * out of balance this month", and they need completely different screens. One
 * is a checkout button, the other is a top-up offer with a reset date. Neither
 * is a permissions problem, and collapsing both into a generic 403 shows a
 * paying customer an access-denied wall at the exact moment they were willing
 * to spend more money.
 *
 * Every business error carries what the UI needs to offer the right recovery
 * action, so no screen ever has to parse a message string to decide what to do.
 */

/** Base class so `instanceof AppError` catches everything we throw on purpose. */
export class AppError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly statusCode: number = 500,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = new.target.name;
    Error.captureStackTrace?.(this, new.target);
  }
}

// ---------------------------------------------------------------------------
// Generic
// ---------------------------------------------------------------------------

export class ConfigurationError extends AppError {
  constructor(message: string) {
    super(message, "CONFIGURATION_ERROR", 500);
  }
}

export class NotImplementedError extends AppError {
  constructor(feature: string, plannedPhase?: string) {
    super(
      `${feature} is not implemented yet${plannedPhase ? ` (planned for ${plannedPhase})` : ""}.`,
      "NOT_IMPLEMENTED",
      501,
    );
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "Authentication required") {
    super(message, "UNAUTHORIZED", 401);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "You do not have access to this resource") {
    super(message, "FORBIDDEN", 403);
  }
}

export class NotFoundError extends AppError {
  constructor(resource: string) {
    super(`${resource} not found`, "NOT_FOUND", 404);
  }
}

export class ValidationError extends AppError {
  constructor(
    message: string,
    readonly details?: unknown,
  ) {
    super(message, "VALIDATION_ERROR", 400);
  }
}

/** A third-party call failed. Carries the provider for logging and routing. */
export class ExternalServiceError extends AppError {
  constructor(
    readonly provider: string,
    message: string,
    options?: { cause?: unknown; statusCode?: number },
  ) {
    super(`[${provider}] ${message}`, "EXTERNAL_SERVICE_ERROR", options?.statusCode ?? 502, {
      cause: options?.cause,
    });
  }
}

// ---------------------------------------------------------------------------
// Entitlement and billing
// ---------------------------------------------------------------------------

/**
 * Signed in, nothing bought, and no trial left. The UI shows checkout.
 *
 * Note this is 402, not 403. The customer is not forbidden from anything —
 * they simply have not paid yet, and the correct response is an offer.
 */
export class PaymentRequiredError extends AppError {
  constructor(
    readonly reason: "no_entitlement" | "trial_expired" | "revoked",
    message = "A licence is required to generate documents.",
  ) {
    super(message, "PAYMENT_REQUIRED", 402);
  }
}

/**
 * Bought, but out of budget for this period.
 *
 * Carries `resetAt` so the UI can say something true and specific instead of
 * something generic. "You're out until the 14th" plus a top-up link is a sale;
 * "access denied" is a refund request.
 */
export class QuotaExceededError extends AppError {
  constructor(
    readonly resetAt: Date,
    readonly remainingMicros: number,
    readonly isTrial: boolean,
    message = "You have used this period's document allowance.",
  ) {
    super(message, "QUOTA_EXCEEDED", 429);
  }
}

/** Too many generations in flight for this workspace right now. */
export class ConcurrencyLimitError extends AppError {
  constructor(
    readonly limit: number,
    message = "Another document is already being generated. Wait for it to finish.",
  ) {
    super(message, "CONCURRENCY_LIMIT", 429);
  }
}

/**
 * The global daily spend ceiling was hit.
 *
 * Per-account ceilings bound what one customer costs; they do nothing about
 * aggregate spend across every account at once. A bug in context assembly or a
 * prompt injection is a five-figure bill without this. Deliberately distinct
 * from QuotaExceededError: the customer did nothing wrong and must not be told
 * they are out of allowance.
 */
export class GlobalSpendLimitError extends AppError {
  constructor(message = "Generation is temporarily paused. Please try again shortly.") {
    super(message, "GLOBAL_SPEND_LIMIT", 503);
  }
}

// ---------------------------------------------------------------------------
// Licence ownership and recovery
// ---------------------------------------------------------------------------

/** The licence must be moved to this account before it can be used. */
export class LicenseTransferRequiredError extends AppError {
  constructor(
    readonly purchaseEmail: string,
    message = "This licence is registered to a different account.",
  ) {
    super(message, "LICENSE_TRANSFER_REQUIRED", 409);
  }
}

/**
 * Transfer refused because the order is still inside its refund window.
 *
 * Without this, a buyer can sell the licence, transfer it, then refund the
 * original charge. Revocation lands on the innocent transferee's workspace and
 * the chargeback lands on us.
 */
export class TransferBlockedError extends AppError {
  constructor(
    readonly refundableUntil: Date,
    message = "Licences cannot be transferred during the refund window.",
  ) {
    super(message, "TRANSFER_BLOCKED", 409);
  }
}

/** The transfer link is expired, already used, or does not match. */
export class InvalidTransferTokenError extends AppError {
  constructor(
    readonly reason: "expired" | "already_used" | "not_found",
    message = "This recovery link is no longer valid. Request a new one.",
  ) {
    super(message, "INVALID_TRANSFER_TOKEN", 410);
  }
}

// ---------------------------------------------------------------------------
// Workspace and document lifecycle
// ---------------------------------------------------------------------------

/**
 * Read-only post-refund grace period. Reading and exporting still work.
 *
 * Carries `readOnlyUntil` so the UI can state the deletion date plainly rather
 * than leaving someone to discover it.
 */
export class WorkspaceReadOnlyError extends AppError {
  constructor(
    readonly readOnlyUntil: Date,
    message = "This workspace is read-only. You can still view and export your documents.",
  ) {
    super(message, "WORKSPACE_READ_ONLY", 423);
  }
}

/** Ownership moved elsewhere via licence transfer. */
export class WorkspaceArchivedError extends AppError {
  constructor(message = "This workspace has been transferred to another account.") {
    super(message, "WORKSPACE_ARCHIVED", 410);
  }
}

/** Soft-deleted but still inside the retention window, so restorable. */
export class DocumentRecoveryRequiredError extends AppError {
  constructor(
    readonly documentId: string,
    readonly purgeAfter: Date,
    message = "This document was deleted but can still be restored.",
  ) {
    super(message, "DOCUMENT_RECOVERY_REQUIRED", 410);
  }
}

// ---------------------------------------------------------------------------
// Generation
// ---------------------------------------------------------------------------

/**
 * The model provider is unavailable after retries.
 *
 * Distinct from GenerationAbortedError: nothing was produced, so there is no
 * partial to offer back and the right action is to retry later.
 */
export class AIProviderUnavailableError extends AppError {
  constructor(
    readonly attempts: number,
    options?: { cause?: unknown },
  ) {
    super(
      "The document service is temporarily unavailable. Your allowance was not used.",
      "AI_PROVIDER_UNAVAILABLE",
      503,
      { cause: options?.cause },
    );
  }
}

/**
 * Generation stopped after output had already started.
 *
 * The partial is saved as a draft rather than discarded. The customer watched
 * that text appear; throwing it away is worse than handing it back with a
 * retry. `documentId` points at the saved partial.
 */
export class GenerationAbortedError extends AppError {
  constructor(
    readonly documentId: string,
    readonly reason: "client_disconnect" | "provider_error" | "timeout",
    message = "Generation was interrupted. Your partial document was saved.",
  ) {
    super(message, "GENERATION_ABORTED", 499);
  }
}

/** Export could not be produced. */
export class ExportUnavailableError extends AppError {
  constructor(
    readonly reason: "no_documents" | "render_failed",
    message = "Your export could not be produced. Please try again.",
  ) {
    super(message, "EXPORT_UNAVAILABLE", 503);
  }
}

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

/**
 * Signature verification failed on an inbound webhook.
 *
 * Always 401 with no side effects. This guards the path that grants licences,
 * which makes it the highest-value forgery target in the application.
 */
export class WebhookSignatureError extends AppError {
  constructor(
    readonly source: string,
    message = "Invalid webhook signature.",
  ) {
    super(message, "WEBHOOK_SIGNATURE_INVALID", 401);
  }
}

/**
 * Maps any error to a safe client-facing shape.
 *
 * Anything that is not an AppError is unexpected, so its message never reaches
 * the client — unhandled errors leak stack traces, query fragments, and
 * occasionally credentials.
 */
export function toClientError(err: unknown): {
  status: number;
  body: { code: string; message: string; [k: string]: unknown };
} {
  if (err instanceof QuotaExceededError) {
    return {
      status: err.statusCode,
      body: {
        code: err.code,
        message: err.message,
        resetAt: err.resetAt.toISOString(),
        remainingMicros: err.remainingMicros,
        isTrial: err.isTrial,
      },
    };
  }
  if (err instanceof PaymentRequiredError) {
    return { status: err.statusCode, body: { code: err.code, message: err.message, reason: err.reason } };
  }
  if (err instanceof WorkspaceReadOnlyError) {
    return {
      status: err.statusCode,
      body: { code: err.code, message: err.message, readOnlyUntil: err.readOnlyUntil.toISOString() },
    };
  }
  if (err instanceof GenerationAbortedError) {
    return {
      status: err.statusCode,
      body: { code: err.code, message: err.message, documentId: err.documentId, reason: err.reason },
    };
  }
  if (err instanceof AppError) {
    return { status: err.statusCode, body: { code: err.code, message: err.message } };
  }
  return {
    status: 500,
    body: { code: "INTERNAL_ERROR", message: "Something went wrong." },
  };
}
