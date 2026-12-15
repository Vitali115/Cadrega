/**
 * An artifact dragged out of a page (Artefatti v3, the renderer's artifactDrag.ts): one JSON
 * reference under `application/x-cadrega-artifact`. The helper carries it into the shell's
 * native drag whatever Chromium made of it, and the copy in hand is smaller than the card it
 * was taken from, as the page's own ghost is.
 */
import type { DragData } from "../../packages/contracts/src/shell";

/** The type the reference travels under (contracts `ARTIFACT_DRAG_MIME`). */
export const ARTIFACT_DRAG_TYPE = "application/x-cadrega-artifact";
/** The longest reference carried: a reference is a few ids and a title, never content. */
export const ARTIFACT_DRAG_MAX = 16_384;

/** The picture in hand: at most this share of the card, its longest side at most this, never below the floor (artifactDrag.ts). */
export const DRAG_GHOST_SCALE = 0.68;
export const DRAG_GHOST_MAX = 136;
export const DRAG_GHOST_MIN = 72;

/** The reference a page wrote in its `dragstart`, when it is one the helper carries. */
export function artifactPayload(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= ARTIFACT_DRAG_MAX ? value : undefined;
}

/**
 * The drag with its artifact among its items, the one the page's own document wrote in this
 * drag's dragstart (`captured`, read by the helper's page script) and no other. Chromium may keep
 * a page's own types in `chromium/x-web-custom-data` rather than as an item of their own, where
 * the shell's drop targets do not read them; and an item of the type Chromium does carry may be
 * a frame's inside the page (an agent's widget, a board), or a site's: it is replaced by the
 * captured one, or dropped when nothing was captured.
 */
export function withArtifact(data: DragData, captured: string | undefined): DragData {
  const payload = artifactPayload(captured);
  const items = data.items.filter((item) => item.mimeType !== ARTIFACT_DRAG_TYPE);
  if (!payload) return items.length === data.items.length ? data : { ...data, items };
  return { ...data, items: [...items, { mimeType: ARTIFACT_DRAG_TYPE, data: payload }] };
}

/** Whether a drag carries an artifact. */
export const carriesArtifact = (data: DragData) => data.items.some((item) => item.mimeType === ARTIFACT_DRAG_TYPE);

/** The share of its size the copy in hand takes for a card `w` × `h`: smaller, never tiny, never enlarged. */
export function ghostScale(w: number, h: number) {
  const longest = Math.max(1, w, h);
  let scale = Math.min(DRAG_GHOST_SCALE, DRAG_GHOST_MAX / longest);
  if (longest * scale < DRAG_GHOST_MIN) scale = Math.min(1, DRAG_GHOST_MIN / longest);
  return scale;
}

/** The picture's place once shrunk: centred on the pointer `at`, as the page's ghost is held. */
export function shrunkRect(rect: [number, number, number, number], at: [number, number]): [number, number, number, number] {
  const scale = ghostScale(rect[2], rect[3]);
  const w = rect[2] * scale,
    h = rect[3] * scale;
  return [at[0] - w / 2, at[1] - h / 2, w, h];
}
