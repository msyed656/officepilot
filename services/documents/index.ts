import { serverEnv } from "@/lib/env";
import {
  DocumentRecoveryRequiredError,
  NotFoundError,
  WorkspaceReadOnlyError,
} from "@/lib/errors";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

/**
 * Document lifecycle: soft delete, restore, and safe overwrite.
 *
 * Nothing here deletes anything immediately. A customer who deletes the wrong
 * proposal at 6pm on a Friday should be able to get it back, and a product sold
 * on the promise that businesses can trust it with important work has to behave
 * that way by construction rather than by luck.
 *
 * Ownership is always filtered in the same query that fetches the row. Fetching
 * by id and checking the owner afterwards leaks existence through timing and
 * error shape.
 */

/** Fetch a document the user actually owns, or throw. */
async function ownedDocument(userId: string, documentId: string) {
  const doc = await prisma.document.findFirst({
    where: { id: documentId, workspace: { ownerId: userId } },
    include: { workspace: { select: { id: true, status: true, readOnlyUntil: true } } },
  });
  if (!doc) throw new NotFoundError("Document");
  return doc;
}

/** Writes are refused on a read-only workspace; reads and exports are not. */
function assertWritable(workspace: {
  status: string;
  readOnlyUntil: Date | null;
}): void {
  if (workspace.status === "ACTIVE") return;
  throw new WorkspaceReadOnlyError(workspace.readOnlyUntil ?? new Date());
}

/**
 * Overwrite a document's content, keeping the previous version.
 *
 * Regenerate-silently-overwrote-my-edits is the most common data-loss event in
 * this product class. Full version history was deferred; one column closes the
 * acute case, and it is written on every overwrite rather than only on
 * regeneration — a customer does not care which code path lost their work.
 */
export async function saveContent(input: {
  userId: string;
  documentId: string;
  content: string;
  title?: string;
}) {
  const doc = await ownedDocument(input.userId, input.documentId);
  assertWritable(doc.workspace);

  // Do not shift an unchanged body into previousContent — that would quietly
  // discard a genuinely older version behind an identical one.
  const contentChanged = doc.content !== input.content;

  return prisma.document.update({
    where: { id: doc.id },
    data: {
      content: input.content,
      ...(input.title ? { title: input.title } : {}),
      ...(contentChanged
        ? { previousContent: doc.content, previousSavedAt: new Date() }
        : {}),
      // A hand-edited document is no longer a partial generation.
      isPartial: false,
    },
  });
}

/** Restore the version replaced by the last save. */
export async function restorePreviousVersion(input: {
  userId: string;
  documentId: string;
}) {
  const doc = await ownedDocument(input.userId, input.documentId);
  assertWritable(doc.workspace);

  if (!doc.previousContent) {
    throw new NotFoundError("Previous version");
  }

  // Swap rather than discard, so restoring is itself undoable. Someone who
  // restores by mistake should not be worse off than before they tried.
  return prisma.document.update({
    where: { id: doc.id },
    data: {
      content: doc.previousContent,
      previousContent: doc.content,
      previousSavedAt: new Date(),
    },
  });
}

/**
 * Soft delete. Restorable until the retention window closes.
 *
 * purgeAfter is stamped now rather than computed at deletion time, so the
 * customer's window is fixed by the policy that was in force when they deleted
 * it and cannot be silently shortened later.
 */
export async function softDelete(input: { userId: string; documentId: string }) {
  const env = serverEnv();
  const doc = await ownedDocument(input.userId, input.documentId);
  assertWritable(doc.workspace);

  if (doc.deletedAt) return doc; // Already deleted; deleting twice is not an error.

  const now = new Date();
  const purgeAfter = new Date(
    now.getTime() + env.DOCUMENT_RETENTION_DAYS * 24 * 60 * 60 * 1000,
  );

  const updated = await prisma.document.update({
    where: { id: doc.id },
    data: { deletedAt: now, purgeAfter },
  });

  logger.info(
    { documentId: doc.id, purgeAfter },
    "Document soft-deleted; restorable until purgeAfter",
  );

  return updated;
}

/** Restore a soft-deleted document, if the window has not closed. */
export async function restoreDocument(input: { userId: string; documentId: string }) {
  const doc = await ownedDocument(input.userId, input.documentId);
  assertWritable(doc.workspace);

  if (!doc.deletedAt) return doc; // Not deleted; nothing to do.

  if (doc.purgeAfter && doc.purgeAfter <= new Date()) {
    // Past the window. The row may still exist until the sweep runs, but
    // resurrecting it would contradict the retention promise made to the user.
    throw new DocumentRecoveryRequiredError(doc.id, doc.purgeAfter);
  }

  return prisma.document.update({
    where: { id: doc.id },
    data: { deletedAt: null, purgeAfter: null },
  });
}

/** Documents in the library. Excludes deleted unless asked. */
export async function listDocuments(input: {
  userId: string;
  includeDeleted?: boolean;
}) {
  return prisma.document.findMany({
    where: {
      workspace: { ownerId: input.userId, status: { not: "ARCHIVED" } },
      ...(input.includeDeleted ? {} : { deletedAt: null }),
    },
    orderBy: { updatedAt: "desc" },
    select: {
      id: true,
      title: true,
      type: true,
      status: true,
      isPartial: true,
      deletedAt: true,
      purgeAfter: true,
      updatedAt: true,
    },
    take: 200,
  });
}
