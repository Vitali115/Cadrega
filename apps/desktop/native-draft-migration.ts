import type { WebContents } from "electron";
import { z } from "zod";
import {
  attachmentSchema,
  selectionSchema,
} from "../../packages/contracts/src/index";
import { chatReferenceSchema } from "../../packages/contracts/src/chat-references";
import { artifactReferenceSchema, dedupeArtifactReferences, type ArtifactReference } from "../../packages/contracts/src/artifact-references";

/** A string with each half of a surrogate pair that lost its other as U+FFFD (a title cut in an emoji). */
const wellFormed = (s: string) => s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");

/**
 * Artefatti v3: a web draft's artifacts as the native composer reads them (core-client
 * `artifacts_of`): each that reads, once by its key, at most twelve; one that does not read costs
 * only itself, never the list. Their words well-formed: a half emoji would make the native side
 * refuse the whole draft. None when none.
 */
export function keptArtifacts(raw: unknown): ArtifactReference[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const read = raw.flatMap((entry) => {
    const parsed = artifactReferenceSchema.safeParse(entry);
    if (!parsed.success) return [];
    const mended = Object.fromEntries(Object.entries(parsed.data).map(([key, value]) => [key, typeof value === "string" ? wellFormed(value) : value]));
    return [mended as ArtifactReference];
  });
  const kept = dedupeArtifactReferences(read);
  return kept.length ? kept : undefined;
}

// Renderer surfaces scope local drafts to one core session (surfaces/memory.ts).
// Only inspect that key on a Cadrega page already serving the same origin.
export function legacyDraftReader(
  token: string,
  origin: string,
  page: () => WebContents | undefined,
) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < token.length; i++)
    hash = Math.imul(hash ^ token.charCodeAt(i), 0x01000193);
  const prefix = "cadrega.surface.draft:" + (hash >>> 0).toString(36) + ":";
  return async (key: string) => {
    const contents = page();
    if (!contents || !/^[A-Za-z0-9_-]{1,64}$/.test(key)) return;
    const slot = JSON.stringify(prefix + key);
    const evaluate = (expression: string) =>
      contents.executeJavaScriptInIsolatedWorld(999, [
        {
          code:
            "location.origin === " +
            JSON.stringify(origin) +
            " ? (" +
            expression +
            ") : null",
        },
      ]);
    const raw: unknown = await evaluate("localStorage.getItem(" + slot + ")");
    if (typeof raw !== "string" || Buffer.byteLength(raw) > 256 * 1024) return;
    const parsed = z
      .object({
        text: z.string().max(100_000),
        files: z.array(attachmentSchema).max(100),
        chats: z.array(chatReferenceSchema).max(8).optional(),
        // Artefatti v3: the web composer's artifacts come along, each that reads (`keptArtifacts`).
        artifacts: z.unknown().optional().transform(keptArtifacts),
        selection: selectionSchema,
      })
      .safeParse(JSON.parse(raw));
    if (!parsed.success) return;
    return {
      draft: parsed.data,
      consumed: () =>
        evaluate(
          "localStorage.getItem(" +
            slot +
            ") === " +
            JSON.stringify(raw) +
            " && localStorage.removeItem(" +
            slot +
            ")",
        ),
    };
  };
}
