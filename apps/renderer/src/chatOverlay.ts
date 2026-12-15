/**
 * The chat over a native page. A page opened in the browser is a native view: it
 * paints above everything this document draws, so the floating chat cannot be one
 * of its elements there. The desktop app stacks a second, transparent view of this
 * same app over the page, and that view draws nothing but the chat.
 */
import type { FloatingGeometry, Room } from "./floatingGeometry";
export interface ChatContext {
  conversationId: string;
  directory: string;
  projects: string[];
  /** Where the chat rests and how large it is, as saved by the main window. */
  geometry: FloatingGeometry;
  /** What "Cambia chat" lists. */
  chats: { id: string; title: string }[];
}
type Rect = { x: number; y: number; width: number; height: number };
export interface ChatPlacement {
  /** Null while the chat has no place: no page tab in front, or a menu over it. */
  slot: {
    /** The tool under the strip, where the chat floats. */
    room: Rect;
    /** The whole panel, strip included: the room the chat's menus may take. */
    panel: Rect;
  } | null;
  context: ChatContext;
}
/** What the other view is told: the context, and the room it floats in. */
export type ChatOverlayContext = ChatContext & {
  visible: boolean;
  room: Room;
  windowHeight: number;
};
export type ChatOverlayEvent =
  | { type: "created"; id: string }
  | { type: "directory"; cwd: string }
  | { type: "newProject" }
  | { type: "shortcut"; key: "n" | "b" | "k" | "i" | "a" }
  | { type: "geometry"; geometry: FloatingGeometry }
  | { type: "selectChat"; id: string }
  | { type: "sideChat" }
  | { type: "view"; action: "full" | "left" | "right" };
/** The chat as drawn: the view follows its bottom-right corner. */
export interface ChatOverlaySize {
  anchor: FloatingGeometry["anchor"];
  width: number;
  shown: number;
  height: number;
  dx: number;
  dy: number;
  expanded: boolean;
}
export interface ChatOverlayBridge {
  place(value: ChatPlacement): Promise<void>;
  ready(): Promise<void>;
  size(value: ChatOverlaySize): Promise<void>;
  emit(event: ChatOverlayEvent): Promise<void>;
  draft(value: { key: string; draft?: unknown }): Promise<void>;
  on(channel: "context", listener: (value: unknown) => void): () => void;
  on(channel: "event", listener: (value: unknown) => void): () => void;
  on(channel: "draft", listener: (value: unknown) => void): () => void;
  on(channel: "height", listener: (value: unknown) => void): () => void;
}
/** Read before the client starts: it takes the token and tidies the address. */
export const IS_CHAT_OVERLAY =
  new URLSearchParams(location.search).get("overlay") === "chat";

/** Anything of the app's own that a native view would paint over. */
export const domOccluded = () =>
  !!document.querySelector(
    '[role="dialog"], [role="menu"], [role="listbox"], dialog[open], [data-occludes]',
  );

/**
 * The chat is a small view at the bottom of the panel: a menu at the top of the
 * panel takes the page away, not the chat. It goes only for something modal, which
 * dims the whole window, or for a layer that reaches the place where it stands.
 */
export function chatOccluded(region: DOMRect) {
  for (const layer of document.querySelectorAll(
    '[role="dialog"], [role="menu"], [role="listbox"], dialog[open]',
  )) {
    if (layer.matches('dialog[open], [aria-modal="true"]')) return true;
    const r = layer.getBoundingClientRect();
    if (
      r.width > 0 &&
      r.height > 0 &&
      r.left < region.right &&
      r.right > region.left &&
      r.top < region.bottom &&
      r.bottom > region.top
    )
      return true;
  }
  return false;
}

/** True while the workspace panel is sliding open, shut or to full width, or the
 * window's frame is moving the Bots or the sidebar (chromeMotion.ts). A native
 * view cannot follow that frame by frame without tearing: it waits for the end. */
/** The native page in front going behind its still now (BrowserView.tsx), for what needs
 *  the picture of it: resolves once it is in its place. Null with no page in front. */
export const pageCover: { now: (() => Promise<void>) | null } = { now: null };
export const panelMoving = (panel: Element | null | undefined) =>
  !!panel &&
  (panel.parentElement?.hasAttribute("data-moving") ||
    panel.parentElement?.hasAttribute("data-moveset") ||
    !!panel.closest("#shell.switching") ||
    panel
      .getAnimations()
      .some(
        (animation) =>
          animation instanceof CSSTransition &&
          animation.transitionProperty === "flex-basis" &&
          animation.playState === "running",
      ));

/** Runs `update` once a frame at most, whenever the page's layout may have moved. */
export function trackLayout(
  elements: (Element | null | undefined)[],
  update: () => void,
) {
  let frame = 0;
  const schedule = () => {
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
  };
  const resize = new ResizeObserver(schedule);
  for (const element of elements) if (element) resize.observe(element);
  const mutation = new MutationObserver(schedule);
  mutation.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "open", "hidden", "style", "data-moving", "data-moveset"],
  });
  window.addEventListener("resize", schedule);
  window.addEventListener("scroll", schedule, true);
  // The end of a transition changes no size: it is the last frame that did.
  document.addEventListener("transitionend", schedule, true);
  document.addEventListener("transitioncancel", schedule, true);
  schedule();
  const stop = () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    mutation.disconnect();
    window.removeEventListener("resize", schedule);
    window.removeEventListener("scroll", schedule, true);
    document.removeEventListener("transitionend", schedule, true);
    document.removeEventListener("transitioncancel", schedule, true);
  };
  return Object.assign(stop, { schedule });
}
