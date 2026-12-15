import type { PipCard, PipCursorEvent, PipRect } from "./deck";
export type { PipCard, PipCursorEvent, PipRect } from "./deck";
/** The chat in front of the app's window, its area in the deck window's points. */
export interface PipContext {
  conversationId: string;
  area: PipRect | null;
  /** What floats over the chat (the activity panel), in the same points. */
  obstacles: PipRect[];
  presented: boolean;
  /** The page the panel shows, when `presented`: only its card leaves the deck. */
  presentedPage?: string | null;
  /** The chats started under it at any depth: the deck shows their pages too, labelled. */
  chats?: PipChat[];
}
/** A chat started under the one in front (packages/contracts shell.ts `pipChatSchema`). */
export interface PipChat {
  id: string;
  title: string;
  provider: string;
  depth: number;
}
export type PipDock = "app" | "pill";
/** What the desktop gives the deck's windows and the app's window (apps/desktop/pip.ts). */
export interface PipBridge {
  context(value: PipContext): Promise<void>;
  ready(): Promise<{ cards: PipCard[]; context: PipContext; dock: PipDock; size: number; cursors?: PipCursorEvent[] } | null>;
  interactive(on: boolean): Promise<void>;
  visible(on: boolean): Promise<void>;
  /** `place`: the chat in front, for a page a chat started under it drives: it opens there. */
  open(value: { tabId: string; conversationId: string; place?: string }): Promise<void>;
  /** What the deck shows now: its pictures are paid for by that (apps/desktop/pip-budget.ts). */
  showing(value: { front: string | null; ids: string[] }): Promise<void>;
  /**
   * Where the deck lives. Back to "app" from the pill with `show`, the chat whose page leads the
   * pill's deck: the app comes in front, over that chat unless the chat in front has some of
   * the pages (apps/desktop/pip-home.ts).
   */
  dock(where: PipDock, show?: string): Promise<void>;
  size(value: number): Promise<void>;
  /** × on a card of the person's own page: it leaves the picture-in-picture (absent from older helpers). */
  unpin?(tabId: string): Promise<void>;
  /** «Video in PiP» on a card: the page's video floats in Chromium's own window. */
  video?(tabId: string): Promise<void>;
  /**
   * `window`: `{ aside }`, the deck's window stepped aside while the app's window moves (pip.ts);
   * `cursor`: the agent's pointer on a page (`PipCursorEvent`), drawn on its card.
   */
  on(channel: "card" | "drop" | "context" | "dock" | "size" | "open" | "window" | "cursor" | "language", listener: (value: unknown) => void): () => void;
}
export const pipBridge = () => window.cadregaDesktop?.pip;
/** Read before the client starts: it takes the token and tidies the address. */
export const IS_PIP = new URLSearchParams(location.search).get("overlay") === "pip";
