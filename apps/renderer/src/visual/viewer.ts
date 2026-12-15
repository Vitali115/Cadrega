import type { VisualRef } from "@cadrega/contracts";

/**
 * «Apri» on a page an agent showed: the page large and alone. The Widget panel's viewer (another
 * chat builds it, in apps/renderer/src/widgets/) takes it by `setVisualViewer`; until one is set,
 * the block opens the page in the chat's canvas, as «Apri nel canvas» did. Every «Apri» is also
 * a window event, `cadrega:visual-open`, with the same detail, for whoever listens instead.
 */
export interface VisualOpen {
  /** The chat that showed it. */
  conversationId?: string;
  /** The page as the timeline has it: its sha256 (a widget) or its board (a canvas page), its
   * size, title and stills. */
  visual: VisualRef;
}
export type VisualViewer = (open: VisualOpen) => boolean | void;

let viewer: VisualViewer | undefined;

/** The viewer «Apri» goes to; one returning false (or none) leaves it to the canvas. */
export function setVisualViewer(next: VisualViewer | undefined) {
  viewer = next;
}

/** Opens a page in the viewer; false when no viewer took it (the caller opens the canvas). */
export function openVisual(open: VisualOpen): boolean {
  window.dispatchEvent(new CustomEvent<VisualOpen>("cadrega:visual-open", { detail: open }));
  return viewer?.(open) === true;
}
