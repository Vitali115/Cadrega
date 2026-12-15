import type { DragEvent } from "react";
import { ARTIFACT_DRAG_MIME, artifactReferenceSchema, type ArtifactReference } from "@cadrega/contracts";
import { servesOtherComputer } from "./inWindow";
import { wellFormedReference } from "./artifactReferences";

/**
 * An artifact dragged from the Artefatti gallery, the Media or Widget gallery, or a canvas's album
 * (Artefatti v3): dropped on a composer of a chat of this Mac, it is attached to the message as a
 * pointer (never its bytes nor its HTML); dropped on another Computer's composer, it is refused in
 * the chat drag's words. Carries one JSON `ArtifactReference` (artifact-references.ts) under its
 * own type, and nothing under `text/plain`: a drop on a text field writes no JSON.
 */
export const ARTIFACT_DRAG_TYPE = ARTIFACT_DRAG_MIME;
export { ARTIFACT_DRAG_MIME };

/** The picture in hand: its longest side, at most this many px and at most this share of the card. */
export const DRAG_GHOST_MAX = 136;
export const DRAG_GHOST_SCALE = 0.68;
export const DRAG_GHOST_MIN = 72;

/**
 * The reference as it travels: what its schema keeps, nothing more, every string well formed and its
 * words cut to size on a character's boundary (artifactReferences.ts `wellFormedReference`). Null
 * when it is not one.
 */
export function artifactPayload(ref: ArtifactReference): ArtifactReference | null {
  const parsed = artifactReferenceSchema.safeParse(wellFormedReference(ref));
  return parsed.success ? parsed.data : null;
}

/**
 * Starts the drag of an artifact from `onDragStart`, synchronously (a drag's data is written only
 * there). `sourceEl`: the card under the pointer, which travels as a smaller copy of itself
 * («si riduce un minimo quando ce l'abbiamo in mano») rather than the browser's whole-element ghost.
 */
/**
 * Whether this page may drag artifacts out, or attach them: not a page or an «Apri» window serving
 * another Computer. A reference names no Computer (artifact-references.ts): from there it would name
 * that Computer's artifact on this Mac's chats; and that Computer's core refuses artifacts sent from
 * this Mac's windows (actor "remote", engine.ts).
 */
export const artifactsHere = () => !servesOtherComputer();

export function startArtifactDrag(event: DragEvent<HTMLElement>, ref: ArtifactReference, sourceEl?: HTMLElement | null) {
  // A reference names no Computer: from a page or an «Apri» window serving another Computer it would
  // name that Computer's artifact on this Mac's chats, where it names nothing.
  if (!artifactsHere()) return false;
  const payload = artifactPayload(ref);
  if (!payload) return false;
  event.dataTransfer.setData(ARTIFACT_DRAG_TYPE, JSON.stringify(payload));
  event.dataTransfer.effectAllowed = "copy";
  if (sourceEl) shrunkDragImage(event.dataTransfer, sourceEl);
  return true;
}

/** The size the copy in hand takes for a card of this size: smaller, never tiny, never huge. */
export function ghostScale(width: number, height: number) {
  const longest = Math.max(1, width, height);
  let scale = Math.min(DRAG_GHOST_SCALE, DRAG_GHOST_MAX / longest);
  // A small card is not shrunk below the floor (unless it is smaller than the floor itself).
  if (longest * scale < DRAG_GHOST_MIN) scale = Math.min(1, DRAG_GHOST_MIN / longest);
  return scale;
}

/**
 * The card's copy, scaled, rounded and lifted, placed out of sight for the browser to take its
 * picture; gone on the next frame. Skipped where there is no `setDragImage` (tests, old engines):
 * the browser's own ghost then.
 */
export function shrunkDragImage(data: DataTransfer, sourceEl: HTMLElement) {
  if (typeof data.setDragImage !== "function" || typeof document === "undefined" || !document.body) return null;
  const rect = sourceEl.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const scale = ghostScale(rect.width, rect.height);
  const w = Math.max(1, Math.round(rect.width * scale)),
    h = Math.max(1, Math.round(rect.height * scale));
  const ghost = document.createElement("div");
  ghost.className = "artifact-drag-ghost";
  ghost.setAttribute("aria-hidden", "true");
  ghost.style.cssText = [
    "position:fixed",
    "top:-10000px",
    "left:-10000px",
    `width:${w}px`,
    `height:${h}px`,
    "overflow:hidden",
    "border-radius:10px",
    "box-shadow:0 0 0 1px rgb(127 127 127 / 0.28), 0 10px 24px rgb(0 0 0 / 0.28)",
    "background:var(--tool-surface, #1c1c1c)",
    "pointer-events:none",
    "z-index:2147483647",
  ].join(";");
  const copy = sourceEl.cloneNode(true) as HTMLElement;
  copy.removeAttribute("id");
  copy.style.cssText += `;position:absolute;left:0;top:0;width:${rect.width}px;height:${rect.height}px;transform:scale(${scale});transform-origin:0 0;margin:0`;
  ghost.append(copy);
  document.body.append(ghost);
  data.setDragImage(ghost, w / 2, h / 2);
  const remove = () => ghost.remove();
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(remove);
  else setTimeout(remove, 0);
  return ghost;
}

const nextFrame = (fn: () => void) => {
  if (typeof requestAnimationFrame !== "function") {
    const timer = setTimeout(fn, 16);
    return () => clearTimeout(timer);
  }
  const id = requestAnimationFrame(fn);
  return () => cancelAnimationFrame(id);
};
const DRAG_ENDS = ["dragend", "drop"] as const;
const POINTER_BACK = ["pointerdown", "pointermove", "mousemove"] as const;

/**
 * Calls `onEnd` once when the drag under way is over, even when its source is gone meanwhile (a
 * tile scrolled out of the rows the grid mounts, a list read again: no `dragend` reaches a node that
 * left the page): the drag's end or a drop in this page, else the first pointer move or press after
 * it, which a page gets none of while a drag is on. The pointer is watched from the next frame: the
 * press that began the drag is not its end. Returns the watch's stop.
 */
export function untilDragEnds(target: Pick<EventTarget, "addEventListener" | "removeEventListener">, onEnd: () => void, later: (fn: () => void) => () => void = nextFrame) {
  let over = false,
    armed = false;
  const end = () => {
    if (over) return;
    stop();
    onEnd();
  };
  function stop() {
    over = true;
    cancel();
    for (const type of DRAG_ENDS) target.removeEventListener(type, end, true);
    if (armed) for (const type of POINTER_BACK) target.removeEventListener(type, end, true);
  }
  for (const type of DRAG_ENDS) target.addEventListener(type, end, true);
  const cancel = later(() => {
    if (over) return;
    armed = true;
    for (const type of POINTER_BACK) target.addEventListener(type, end, true);
  });
  return stop;
}

export const isArtifactDrag = (data: Pick<DataTransfer, "types">) => Array.from(data.types ?? []).includes(ARTIFACT_DRAG_TYPE);

/** The reference a drop carries, when it carries a valid one. */
export function draggedArtifact(data: Pick<DataTransfer, "getData">): ArtifactReference | null {
  const raw = data.getData(ARTIFACT_DRAG_TYPE);
  if (!raw) return null;
  try {
    // What another page wrote is made well formed too (a lone surrogate there would reach the shell),
    // and a widget's width cut to what the core takes, before it is judged: a page of an older build
    // may have written a wider one.
    const json: unknown = JSON.parse(raw);
    const parsed = artifactReferenceSchema.safeParse(json && typeof json === "object" && !Array.isArray(json) ? wellFormedReference(json as ArtifactReference) : json);
    return parsed.success ? wellFormedReference(parsed.data) : null;
  } catch {
    return null;
  }
}

/**
 * «Allega alla chat» from a gallery's menu, in the same page as a composer: the request goes to
 * the composer of `conversationId` (or to whichever composer is the page's own when none is named),
 * which attaches it as a drop would. Returns whether a composer took it.
 */
const ATTACH_EVENT = "cadrega:attach-artifact";
interface AttachDetail {
  ref: ArtifactReference;
  conversationId?: string;
  taken: boolean;
}
export function requestAttachArtifact(ref: ArtifactReference, conversationId?: string): boolean {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return false;
  const payload = artifactPayload(ref);
  if (!payload) return false;
  const detail: AttachDetail = { ref: payload, ...(conversationId ? { conversationId } : {}), taken: false };
  window.dispatchEvent(new CustomEvent<AttachDetail>(ATTACH_EVENT, { detail }));
  return detail.taken;
}
/** A composer listening for «Allega alla chat»: `accepts` says whether a request is its own; `take` attaches. */
export function onAttachArtifactRequest(accepts: (conversationId: string | undefined) => boolean, take: (ref: ArtifactReference) => void) {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return () => {};
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<AttachDetail>).detail;
    if (!detail || detail.taken || !accepts(detail.conversationId)) return;
    detail.taken = true;
    take(detail.ref);
  };
  window.addEventListener(ATTACH_EVENT, listener);
  return () => window.removeEventListener(ATTACH_EVENT, listener);
}
