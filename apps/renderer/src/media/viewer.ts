import { flushSync } from "react-dom";
import { Cell } from "@cadrega/client";
import type { Attachment, ChatMedia } from "@cadrega/contracts";

/** An image the viewer can show: a chat's media, or a draft's attachment. */
export type ViewerImage = Attachment & {
  width?: number;
  height?: number;
  /** Who brought it: the bar's title says «Allegato dell'utente» or its name. */
  origin?: "user" | "agent";
  media?: ChatMedia;
};
export interface ViewerRequest {
  /** The chat the images belong to; none for a draft. */
  conversationId?: string;
  images: ViewerImage[];
  index: number;
  /** The thumbnail it grows from and shrinks back to. */
  from?: HTMLElement | null;
}
/** The open viewer, one for the whole window (ImageViewer.tsx). */
export const viewer = new Cell<ViewerRequest | null>(null);

const transitions = () =>
  typeof document.startViewTransition === "function" &&
  !matchMedia("(prefers-reduced-motion: reduce)").matches;
/** The thumbnail of an image still on screen (`data-media-id` on its img). */
export function thumbnailOf(id: string, preferred?: HTMLElement | null) {
  const visible = (el: Element | null | undefined): el is HTMLElement => {
    if (!(el instanceof HTMLElement) || !el.isConnected || el.closest(".iv"))
      return false;
    const r = el.getBoundingClientRect();
    return (
      r.width > 0 &&
      r.height > 0 &&
      r.bottom > 0 &&
      r.top < innerHeight &&
      r.right > 0 &&
      r.left < innerWidth
    );
  };
  if (visible(preferred)) return preferred;
  return (
    [
      ...document.querySelectorAll(`img[data-media-id="${CSS.escape(id)}"]`),
    ].find(visible) ?? null
  );
}

/**
 * Opens the viewer as Codex does, with a View Transition: the thumbnail and
 * the big image share a name, so its box morphs from one to the other while
 * the rest crossfades (image-viewer.css). Without a thumbnail in view, a
 * loaded one, or with reduced motion, it simply appears.
 */
export function openImage(request: ViewerRequest) {
  const image = request.images[request.index];
  const thumb = image && thumbnailOf(image.id, request.from);
  if (
    !thumb ||
    !transitions() ||
    (thumb instanceof HTMLImageElement && !thumb.complete)
  ) {
    viewer.set(request);
    return;
  }
  const root = document.documentElement;
  thumb.style.viewTransitionName = "iv-image";
  root.classList.add("iv-opening");
  const transition = document.startViewTransition(async () => {
    thumb.style.viewTransitionName = "";
    flushSync(() => viewer.set(request));
    await document
      .querySelector<HTMLImageElement>(".iv-image")
      ?.decode()
      .catch(() => {});
  });
  void transition.finished.finally(() => root.classList.remove("iv-opening"));
}
/** Closes it into the thumbnail of the image in front, or at once when none is in view. */
export function closeImage(
  current: ViewerImage | undefined,
  from?: HTMLElement | null,
) {
  const thumb = current && thumbnailOf(current.id, from);
  if (!thumb || !transitions()) {
    viewer.set(null);
    return;
  }
  const root = document.documentElement;
  root.classList.add("iv-closing");
  const radius = getComputedStyle(thumb).borderRadius;
  root.style.setProperty(
    "--iv-thumb-radius",
    radius && radius !== "0px"
      ? radius
      : getComputedStyle(thumb.parentElement ?? thumb).borderRadius || "8px",
  );
  const transition = document.startViewTransition(() => {
    flushSync(() => viewer.set(null));
    thumb.style.viewTransitionName = "iv-image";
  });
  void transition.finished.finally(() => {
    thumb.style.viewTransitionName = "";
    root.classList.remove("iv-closing");
  });
}
