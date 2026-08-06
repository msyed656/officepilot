import JSZip from "jszip";

import { NotFoundError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import type { ProfileInput } from "@/services/workspace";

/**
 * Workspace export.
 *
 * Three separate promises are kept by this one function:
 *
 *   - The terms of service commit to a full data export.
 *   - EU and UK customers have a legal right to portability, and roughly a
 *     third of buyers are expected to be in that bracket.
 *   - After a refund the workspace stays readable for 30 days precisely so the
 *     customer can take their work before it is deleted.
 *
 * So export MUST work on a read-only workspace. Refusing there would break the
 * one promise that makes a refund feel fair rather than punitive.
 *
 * Markdown rather than a proprietary format: it opens anywhere, it is what the
 * documents are stored as, and a portability right satisfied with a format
 * nobody can read is not satisfied.
 */

/** Filename-safe, collision-resistant, still readable. */
function safeFilename(title: string, id: string): string {
  const base =
    title
      .normalize("NFKD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-")
      .slice(0, 60)
      .toLowerCase() || "untitled";
  // Two documents can share a title, so the id suffix keeps them distinct.
  return `${base}-${id.slice(-6)}.md`;
}

function profileMarkdown(ws: {
  name: string;
  whatWeDo: string | null;
  positioning: string | null;
  toneNotes: string | null;
  services: unknown;
  boilerplate: unknown;
}): string {
  const services = Array.isArray(ws.services)
    ? (ws.services as ProfileInput["services"])
    : [];
  const boilerplate = (ws.boilerplate ?? {}) as Partial<ProfileInput["boilerplate"]>;

  const lines = [
    `# ${ws.name}`,
    "",
    "## What we do",
    ws.whatWeDo || "_Not set_",
    "",
    "## Positioning",
    ws.positioning || "_Not set_",
    "",
    "## How we write",
    ws.toneNotes || "_Not set_",
    "",
    "## Services",
  ];

  if (services.length === 0) {
    lines.push("_None_");
  } else {
    for (const s of services) {
      const rate = s.rateCents ? `${(s.rateCents / 100).toFixed(2)} per ${s.unit}` : "Rate not set";
      lines.push(`- **${s.name}** — ${s.description || "No description"} (${rate})`);
    }
  }

  lines.push(
    "",
    "## Standard terms",
    `- **Payment:** ${boilerplate.paymentTerms || "Not set"}`,
    `- **Scope changes:** ${boilerplate.scopeChanges || "Not set"}`,
    `- **Cancellation:** ${boilerplate.cancellation || "Not set"}`,
    "",
  );

  return lines.join("\n");
}

export interface ExportResult {
  filename: string;
  bytes: Uint8Array;
  documentCount: number;
}

/**
 * Build the export archive.
 *
 * Ownership is filtered in the same query that fetches the workspace rather
 * than checked afterwards — fetch-then-verify leaks existence through timing
 * and error shape, and this endpoint returns every document a customer owns.
 *
 * Soft-deleted documents are INCLUDED, under `deleted/`. They are still inside
 * the retention window and still the customer's; an export that silently omits
 * them is not a full export.
 */
export async function buildWorkspaceExport(input: {
  userId: string;
  workspaceId?: string;
}): Promise<ExportResult> {
  const workspace = await prisma.workspace.findFirst({
    where: {
      ownerId: input.userId,
      ...(input.workspaceId ? { id: input.workspaceId } : {}),
      status: { not: "ARCHIVED" },
    },
    include: {
      documents: {
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          title: true,
          type: true,
          status: true,
          content: true,
          previousContent: true,
          deletedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      },
      entitlement: {
        select: { kind: true, status: true, redeemedAt: true, periodEnd: true },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  if (!workspace) throw new NotFoundError("Workspace");

  const zip = new JSZip();

  zip.file("README.md", [
    `# ${workspace.name} — OfficePilot export`,
    "",
    `Exported ${new Date().toISOString()}`,
    "",
    "- `business-profile.md` and `business-profile.json` — the profile your",
    "  documents were generated from.",
    "- `documents/` — every document, as Markdown.",
    "- `deleted/` — documents you deleted that are still inside the restore",
    "  window. Included because they are still yours.",
    "",
    "Markdown opens in any editor. Nothing here needs OfficePilot to read.",
    "",
  ].join("\n"));

  zip.file("business-profile.md", profileMarkdown(workspace));
  zip.file(
    "business-profile.json",
    JSON.stringify(
      {
        name: workspace.name,
        whatWeDo: workspace.whatWeDo,
        positioning: workspace.positioning,
        toneNotes: workspace.toneNotes,
        services: workspace.services,
        boilerplate: workspace.boilerplate,
        createdAt: workspace.createdAt,
      },
      null,
      2,
    ),
  );

  const docs = zip.folder("documents");
  const deleted = zip.folder("deleted");

  for (const doc of workspace.documents) {
    const header = [
      `# ${doc.title}`,
      "",
      `- Type: ${doc.type}`,
      `- Status: ${doc.status}`,
      `- Created: ${doc.createdAt.toISOString()}`,
      `- Updated: ${doc.updatedAt.toISOString()}`,
      doc.deletedAt ? `- Deleted: ${doc.deletedAt.toISOString()}` : null,
      "",
      "---",
      "",
    ]
      .filter((l) => l !== null)
      .join("\n");

    let body = header + doc.content;

    // The overwritten version is included when it exists. Regenerate-clobbered-
    // my-edits is the most common data-loss event in this product class, and an
    // export is exactly where someone goes looking for the older draft.
    if (doc.previousContent) {
      body += [
        "",
        "",
        "---",
        "",
        "## Previous version",
        "",
        doc.previousContent,
        "",
      ].join("\n");
    }

    const name = safeFilename(doc.title, doc.id);
    (doc.deletedAt ? deleted : docs)?.file(name, body);
  }

  const bytes = await zip.generateAsync({
    type: "uint8array",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });

  logger.info(
    { workspaceId: workspace.id, documentCount: workspace.documents.length, bytes: bytes.length },
    "Workspace export built",
  );

  const stamp = new Date().toISOString().slice(0, 10);
  const slug =
    workspace.name
      .normalize("NFKD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-")
      .slice(0, 40)
      .toLowerCase() || "workspace";

  return {
    filename: `officepilot-${slug}-${stamp}.zip`,
    bytes,
    documentCount: workspace.documents.length,
  };
}

/** Exported for tests. */
export const _internal = { safeFilename, profileMarkdown };
