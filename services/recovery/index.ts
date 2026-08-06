import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { clientEnv, serverEnv } from "@/lib/env";
import {
  InvalidTransferTokenError,
  NotFoundError,
  TransferBlockedError,
} from "@/lib/errors";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { normalizeEmail } from "@/services/billing/stripe";
import { getNotificationService, transferLinkEmail } from "@/services/notifications";

/**
 * Licence recovery and transfer.
 *
 * A lifetime licence outlives the Google account it was bought with. Someone
 * buys through a client's Workspace account, the engagement ends, and their
 * permanent access is stranded. A subscription self-heals because they just
 * resubscribe; a one-time purchase does not, and a lockout on something sold as
 * "lifetime" reads as theft.
 *
 * Three things here are security-critical:
 *
 * 1. THE TOKEN IS CONSUMED BY POST, NEVER BY GET.
 *    Outlook Safe Links and Proofpoint issue a GET on every URL in inbound
 *    mail. A single-use token consumed on GET is burned by the scanner before
 *    the human ever clicks, and the target market is exactly the Microsoft 365
 *    population where that fires.
 *
 * 2. CONSUMPTION IS A CONDITIONAL UPDATE, NOT READ-THEN-WRITE.
 *    Two concurrent confirmations must not both succeed.
 *
 * 3. TRANSFER IS BLOCKED DURING THE REFUND WINDOW.
 *    Otherwise a buyer sells the licence, transfers it, then refunds the
 *    original charge. Revocation lands on the innocent transferee's workspace
 *    and the chargeback lands on us.
 *
 * Only the hash of the token is stored. The plaintext exists in the email and
 * nowhere else, so a database leak does not hand over transferable licences.
 */

const TOKEN_TTL_MINUTES = 15;

/** Requests allowed per licence per hour, to stop the endpoint being a mail cannon. */
const MAX_REQUESTS_PER_WINDOW = 3;
const RATE_WINDOW_MINUTES = 60;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** URL-safe, 256 bits. Long enough that guessing is not a threat model. */
function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Constant-time comparison of two hex digests.
 *
 * The lookup is by hash so timing leaks little, but comparing secrets with ===
 * in an auth path is a habit worth not having.
 */
function hashesEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "hex");
  const bufB = Buffer.from(b, "hex");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Start a transfer: email a signed link to the address that bought the licence.
 *
 * ALWAYS resolves the same way regardless of whether the email matched. An
 * endpoint that says "no licence found" is an oracle for which addresses own
 * OfficePilot licences.
 */
export async function requestTransfer(rawEmail: string): Promise<void> {
  const email = normalizeEmail(rawEmail);
  const now = new Date();

  const entitlement = await prisma.entitlement.findFirst({
    where: { purchaseEmail: email, status: { in: ["ACTIVE", "REVOKED"] } },
    include: { workspace: { include: { orders: { orderBy: { purchasedAt: "desc" }, take: 1 } } } },
  });

  if (!entitlement) {
    logger.info({ email }, "Transfer requested for an unknown purchase email");
    return; // Silent. See above.
  }

  const windowStart = new Date(now.getTime() - RATE_WINDOW_MINUTES * 60 * 1000);
  const recent = await prisma.transferToken.count({
    where: { workspaceId: entitlement.workspaceId, createdAt: { gte: windowStart } },
  });

  if (recent >= MAX_REQUESTS_PER_WINDOW) {
    logger.warn(
      { workspaceId: entitlement.workspaceId, recent },
      "Transfer request rate limit hit",
    );
    return; // Also silent, for the same reason.
  }

  const token = generateToken();
  const expiresAt = new Date(now.getTime() + TOKEN_TTL_MINUTES * 60 * 1000);

  await prisma.transferToken.create({
    data: {
      tokenHash: hashToken(token),
      workspaceId: entitlement.workspaceId,
      purchaseEmail: email,
      expiresAt,
    },
  });

  await getNotificationService().send(
    transferLinkEmail({
      to: email,
      token,
      appUrl: clientEnv.NEXT_PUBLIC_APP_URL,
      expiresInMinutes: TOKEN_TTL_MINUTES,
    }),
  );

  logger.info(
    { workspaceId: entitlement.workspaceId, expiresAt },
    "Transfer link issued",
  );
}

export interface TransferPreview {
  workspaceName: string;
  documentCount: number;
  purchaseEmail: string;
}

/**
 * Look at a token without consuming it. Safe for GET.
 *
 * This is what the emailed link opens. A link scanner hitting it changes
 * nothing, which is the entire point.
 */
export async function previewTransfer(token: string): Promise<TransferPreview> {
  const record = await prisma.transferToken.findUnique({
    where: { tokenHash: hashToken(token) },
    include: {
      workspace: { select: { name: true, _count: { select: { documents: true } } } },
    },
  });

  if (!record) throw new InvalidTransferTokenError("not_found");
  if (record.usedAt) throw new InvalidTransferTokenError("already_used");
  if (record.expiresAt <= new Date()) throw new InvalidTransferTokenError("expired");

  return {
    workspaceName: record.workspace.name,
    documentCount: record.workspace._count.documents,
    purchaseEmail: record.purchaseEmail,
  };
}

/**
 * Consume the token and move the licence. POST only.
 *
 * Everything happens in one transaction: token consumption, entitlement move,
 * document move, and archiving the old workspace. A half-applied transfer is a
 * customer whose documents are in one place and whose licence is in another.
 */
export async function consumeTransfer(input: {
  token: string;
  newUserId: string;
}): Promise<{ workspaceId: string }> {
  const env = serverEnv();
  const now = new Date();
  const tokenHash = hashToken(input.token);

  return prisma.$transaction(
    async (tx) => {
      const record = await tx.transferToken.findUnique({
        where: { tokenHash },
        include: {
          workspace: {
            include: { orders: { orderBy: { purchasedAt: "desc" }, take: 1 } },
          },
        },
      });

      if (!record) throw new InvalidTransferTokenError("not_found");
      if (record.expiresAt <= now) throw new InvalidTransferTokenError("expired");
      if (!hashesEqual(record.tokenHash, tokenHash)) {
        throw new InvalidTransferTokenError("not_found");
      }

      // Conditional consume. Only matches while usedAt is still null, so two
      // concurrent confirmations cannot both proceed.
      const claimed = await tx.transferToken.updateMany({
        where: { tokenHash, usedAt: null },
        data: { usedAt: now },
      });
      if (claimed.count !== 1) throw new InvalidTransferTokenError("already_used");

      const order = record.workspace.orders[0];
      if (order && order.refundableUntil > now && order.status === "PAID") {
        // Blocking this is what stops the resale scam: sell the licence,
        // transfer it, then refund the original charge.
        throw new TransferBlockedError(order.refundableUntil);
      }

      const sourceWorkspaceId = record.workspaceId;

      // The destination is the new owner's workspace. They must have signed in
      // and been onboarded, which the route enforces before calling this.
      const destination = await tx.workspace.findFirst({
        where: { ownerId: input.newUserId, status: "ACTIVE" },
        orderBy: { createdAt: "asc" },
      });
      if (!destination) throw new NotFoundError("Destination workspace");

      if (destination.id === sourceWorkspaceId) {
        // Already the owner. Consuming the token was harmless; nothing to move.
        return { workspaceId: destination.id };
      }

      // Move the documents.
      await tx.document.updateMany({
        where: { workspaceId: sourceWorkspaceId },
        data: { workspaceId: destination.id },
      });

      // Move the licence. The destination's own trial entitlement is replaced,
      // so the new owner gets what was paid for rather than what they were
      // trialling.
      const sourceEnt = await tx.entitlement.findUnique({
        where: { workspaceId: sourceWorkspaceId },
      });
      if (!sourceEnt) throw new NotFoundError("Entitlement");

      await tx.entitlement.deleteMany({ where: { workspaceId: destination.id } });
      await tx.entitlement.update({
        where: { workspaceId: sourceWorkspaceId },
        data: { workspaceId: destination.id },
      });

      // Move the order too, so the refund window and purchase history follow the
      // licence rather than being stranded on a workspace nobody can reach.
      await tx.order.updateMany({
        where: { workspaceId: sourceWorkspaceId },
        data: { workspaceId: destination.id },
      });

      await tx.workspace.update({
        where: { id: sourceWorkspaceId },
        data: {
          status: "ARCHIVED",
          deleteAfter: new Date(
            now.getTime() + env.DOCUMENT_RETENTION_DAYS * 24 * 60 * 60 * 1000,
          ),
        },
      });

      // Any other outstanding tokens for the old workspace are now meaningless.
      await tx.transferToken.updateMany({
        where: { workspaceId: sourceWorkspaceId, usedAt: null },
        data: { usedAt: now },
      });

      logger.info(
        { from: sourceWorkspaceId, to: destination.id, newUserId: input.newUserId },
        "Licence transferred",
      );

      return { workspaceId: destination.id };
    },
    { isolationLevel: "Serializable" },
  );
}

/** Exported for tests. */
export const _internal = { hashToken, generateToken, TOKEN_TTL_MINUTES, MAX_REQUESTS_PER_WINDOW };
