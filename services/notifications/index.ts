import { serverEnv } from "@/lib/env";
import { logger } from "@/lib/logger";

/**
 * Transactional email: licence keys, receipts, recovery links, quota warnings.
 *
 * Falls back to logging when RESEND_API_KEY is unset, so the whole application
 * runs end to end in development without an email account. The fallback logs the
 * full body deliberately — a recovery link that only exists in a provider
 * dashboard is untestable, and this is the mechanism that gets a locked-out
 * customer back in.
 *
 * Never throws. A failed receipt must not roll back a successful payment, and a
 * failed quota warning must not fail the generation that triggered it. Callers
 * get a boolean and decide.
 */

export interface Email {
  to: string;
  subject: string;
  text: string;
}

export interface NotificationService {
  send(email: Email): Promise<boolean>;
}

class ConsoleNotificationService implements NotificationService {
  async send(email: Email): Promise<boolean> {
    logger.info(
      { to: email.to, subject: email.subject },
      "EMAIL (console fallback — RESEND_API_KEY unset)",
    );
    // Body at debug so a recovery link is reachable in dev without a provider.
    logger.debug({ body: email.text }, "Email body");
    return true;
  }
}

class ResendNotificationService implements NotificationService {
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
  ) {}

  async send(email: Email): Promise<boolean> {
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          from: this.from,
          to: [email.to],
          subject: email.subject,
          text: email.text,
        }),
      });

      if (!res.ok) {
        logger.error(
          { status: res.status, to: email.to, subject: email.subject },
          "Email send failed",
        );
        return false;
      }
      return true;
    } catch (err) {
      logger.error(
        { err: err instanceof Error ? err.message : String(err), to: email.to },
        "Email send threw",
      );
      return false;
    }
  }
}

let instance: NotificationService | null = null;

export function getNotificationService(): NotificationService {
  if (instance) return instance;

  const env = serverEnv();
  instance =
    env.RESEND_API_KEY && env.EMAIL_FROM
      ? new ResendNotificationService(env.RESEND_API_KEY, env.EMAIL_FROM)
      : new ConsoleNotificationService();

  return instance;
}

/** Test seam. Pass null to restore the real service. */
export function setNotificationService(service: NotificationService | null): void {
  instance = service;
}

// ---------------------------------------------------------------------------
// Message bodies
// ---------------------------------------------------------------------------

export function licenseKeyEmail(input: {
  to: string;
  licenseKey: string;
  appUrl: string;
}): Email {
  return {
    to: input.to,
    subject: "Your OfficePilot licence",
    text: [
      "Thanks for buying OfficePilot.",
      "",
      `Your licence key: ${input.licenseKey}`,
      "",
      "Keep this email. If you ever lose access to the Google account you",
      "signed up with, this key plus this email address is how you get your",
      "workspace back.",
      "",
      `Your documents: ${input.appUrl}/documents`,
      "",
      "You have 30 days to request a full refund if it is not right for you.",
    ].join("\n"),
  };
}

export function transferLinkEmail(input: {
  to: string;
  token: string;
  appUrl: string;
  expiresInMinutes: number;
}): Email {
  return {
    to: input.to,
    subject: "Recover your OfficePilot workspace",
    text: [
      "Someone asked to move an OfficePilot licence to a new account.",
      "",
      "If that was you, open this link and confirm on the page that loads:",
      "",
      `${input.appUrl}/recover/confirm?token=${input.token}`,
      "",
      `The link expires in ${input.expiresInMinutes} minutes and works once.`,
      "",
      "If it was not you, ignore this email. Nothing changes unless the",
      "confirmation button on that page is pressed.",
    ].join("\n"),
  };
}

export function quotaWarningEmail(input: {
  to: string;
  percentUsed: number;
  resetAt: Date;
  appUrl: string;
}): Email {
  return {
    to: input.to,
    subject: "You're close to this month's OfficePilot allowance",
    text: [
      `You have used about ${input.percentUsed}% of this month's document allowance.`,
      "",
      `It resets on ${input.resetAt.toDateString()}.`,
      "",
      "Your documents stay available either way — this only affects generating",
      "new ones.",
      "",
      `${input.appUrl}/documents`,
    ].join("\n"),
  };
}
