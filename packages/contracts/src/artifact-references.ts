import { z } from "zod";

/**
 * Artefatti v3: AN ARTIFACT ATTACHED TO A MESSAGE AS A POINTER (as chat-references.ts does for a
 * chat). A Spazio page, a canvas (whole, or one of its boards), a widget a chat showed, or a media
 * file a chat already keeps: the message carries what names it and a title to draw its chip, never
 * its contents. The core adds a line per reference below the person's words in what the provider
 * reads (engine.ts `attachedArtifactsNote`): the tool or the path that reads it on demand. The
 * stored message keeps the references as sent, beside its words, for the transcript to draw.
 *
 * It stays the same object from the draft's attachment to the sent message, through the queue, an
 * edit and a restore. Duplicates and the limit compare `artifactReferenceKey`, never the title.
 * Attached only on a composer of a chat of THIS Computer: the door (helper-table.ts) and the core
 * (actor "remote") refuse a command with `artifacts` from a page of another Computer.
 */

/** The most artifacts one message attaches. */
export const MAX_ARTIFACT_ATTACHMENTS = 12;
/** The drag payload's type (a JSON `ArtifactReference`) from the gallery, a tab or a chip. */
export const ARTIFACT_DRAG_MIME = "application/x-cadrega-artifact";

const TITLE = 500;
/** A Spazio page's id (spazio.ts). */
const PAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SHA256 = /^[a-f0-9]{64}$/;
/** The widest still `widgets.still` makes (widgets.ts): a widget reference is never wider. */
export const WIDGET_STILL_MAX_WIDTH = 4096;
/* Plain objects, not strict: a field a newer window adds is dropped here rather than refusing the
 * whole message (or the whole stash) on an older core. */

export const pageArtifactReferenceSchema = z.object({
  kind: z.literal("page"),
  id: z.string().max(64).regex(PAGE_ID),
  title: z.string().max(TITLE),
  /** The project it belongs to, by folder. */
  project: z.string().max(4096).optional(),
  /** The colour name that tones its card. */
  color: z.string().max(40).optional(),
});
export const canvasArtifactReferenceSchema = z.object({
  kind: z.literal("canvas"),
  id: z.string().uuid(),
  title: z.string().max(TITLE),
  pages: z.number().int().nonnegative().optional(),
  boards: z.number().int().nonnegative().optional(),
  /** One board of it: its page and its id; none is the whole canvas. */
  pageId: z.string().max(120).optional(),
  boardId: z.string().max(120).optional(),
  boardTitle: z.string().max(TITLE).optional(),
});
export const widgetArtifactReferenceSchema = z.object({
  kind: z.literal("widget"),
  /** The chat that showed it, and the item it was shown with. */
  conversationId: z.string().max(128),
  itemId: z.string().max(128),
  title: z.string().max(TITLE),
  /** Its page's sha256: the file the core keeps it in (widgets/<sha256>.html). */
  sha256: z.string().regex(SHA256),
  /** A page shown with show_widget, or a board of a canvas shown with canvas_show. */
  visualKind: z.enum(["widget", "board"]).optional(),
  artifactId: z.string().uuid().optional(),
  board: z.string().max(120).optional(),
  runId: z.string().max(128).optional(),
  /** The width it was shown at; at most what a still is made at (`widgets.still`: 1..4096). */
  width: z.number().finite().positive().max(WIDGET_STILL_MAX_WIDTH).optional(),
});
export const mediaArtifactReferenceSchema = z.object({
  kind: z.literal("media"),
  /** The attachment's id in the core's attachment store: never a copy of its bytes. */
  id: z.string().min(1).max(128),
  name: z.string().max(TITLE),
  conversationId: z.string().max(128).optional(),
  mimeType: z.string().max(200).optional(),
});
export const artifactReferenceSchema = z.discriminatedUnion("kind", [
  pageArtifactReferenceSchema,
  canvasArtifactReferenceSchema,
  widgetArtifactReferenceSchema,
  mediaArtifactReferenceSchema,
]);
export type ArtifactReference = z.infer<typeof artifactReferenceSchema>;
/** A reference as a command, a queued message and a sent message carry it: the same shape. */
export type AttachedArtifact = ArtifactReference;
export const attachedArtifactsSchema = z.array(artifactReferenceSchema).max(MAX_ARTIFACT_ATTACHMENTS);

/** A reference's identity, as duplicates, removal and a replay of a queued message compare it. */
export function artifactReferenceKey(ref: ArtifactReference): string {
  switch (ref.kind) {
    case "page":
      return `page:${ref.id}`;
    case "canvas":
      return ref.boardId ? `canvas:${ref.id}:${ref.pageId ?? ""}:${ref.boardId}` : `canvas:${ref.id}`;
    case "widget":
      return `widget:${ref.conversationId}:${ref.itemId}`;
    case "media":
      return `media:${ref.id}`;
  }
}

/** Two references are one artifact when their keys are. */
export function sameArtifactReference(a: ArtifactReference, b: ArtifactReference): boolean {
  return artifactReferenceKey(a) === artifactReferenceKey(b);
}

/** Each artifact once, in order, at most `MAX_ARTIFACT_ATTACHMENTS`. */
export function dedupeArtifactReferences<T extends ArtifactReference>(refs: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const ref of refs) {
    const key = artifactReferenceKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
    if (out.length >= MAX_ARTIFACT_ATTACHMENTS) break;
  }
  return out;
}

/**
 * Artefatti v3, second round: A PICTURE FOR A REFERENCE (`artifacts.thumb`). What draws a chip with
 * «more or less the shape» of the thing, before any picture exists: its natural size, and a picture
 * only when a file of it exists now, on a road the core already serves.
 */
export interface ArtifactThumbPicture {
  w: number;
  h: number;
  /** The picture as a page of the app fetches it: relative, without key or token (the caller adds its own, as for any board or attachment). */
  url?: string;
  /** The same file as an absolute local path, for the native shell, which draws images from files. */
  path?: string;
}
export interface ArtifactThumb extends ArtifactThumbPicture {
  kind: ArtifactReference["kind"];
  /** No picture yet, and one has been asked for (a board's preview, a widget's still): ask again on the push it brings (canvas `kind: "preview"`) or after a moment. */
  pending?: true;
  /** A whole canvas: up to `ARTIFACT_THUMB_STACK` of its cover boards, for a small deck. */
  stack?: ArtifactThumbPicture[];
  /** A media that is an image the UI can show (png, jpeg, gif, webp): only then does it have a picture. A video or another file has none, and is no image. */
  image?: true;
}
/** The most boards a whole canvas's thumb stacks. */
export const ARTIFACT_THUMB_STACK = 3;
/** A page has no picture: the UI draws a sheet of this shape. */
export const PAGE_THUMB_SIZE = { w: 760, h: 1013 } as const;
