import { z } from "zod";
import type { VisualRef } from "./visual";

/**
 * The Widget panel (docs/visivi.md, «Il pannello Widget»): every visual block any chat
 * showed, the person's chats, the started ones and the Bots', newest first. Read from the
 * journal, where each lives as its item's `visual` reference: no second store.
 */

/** One widget as the gallery shows it: the page, the message that showed it, its chat. */
export interface WidgetEntry {
  /** The item (a show_widget or canvas_show activity) that showed it: its identity in the app. */
  itemId: string;
  conversationId: string;
  /** The turn it was shown in: where the native timeline reads the chat from to reach it. */
  runId?: string;
  /** Its place in the journal, the cursor of the next page. */
  seq: number;
  /** When it was shown. */
  createdAt?: number;
  /** The page: a widget alone (show_widget) or a board of the chat's canvas (canvas_show). */
  visual: VisualRef;
  chat: {
    title: string;
    provider: string;
    /** The project's folder; none for a chat without a project. */
    cwd?: string;
    /** A Bot's chat. */
    bot?: boolean;
    /** A chat an agent started (Orchestra). */
    started?: boolean;
    /** In the sidebar's archive. */
    archived?: boolean;
  };
}

export interface WidgetPage {
  widgets: WidgetEntry[];
  /** The cursor of the next page; absent at the oldest. */
  next?: string;
}

/** A still made on first view, for a widget shown where nothing could take one. */
export interface WidgetStill {
  height?: number;
  posters: VisualRef["posters"];
}

const SHA256 = /^[a-f0-9]{64}$/;

export const widgetCommands = [
  /**
   * The widgets of every chat, newest first, a page at a time: `before` is the last page's
   * `next`. A search keeps those whose title or chat's title has every word; `conversationId`
   * and `cwd` keep one chat's, or one project's. Deleted Bots' widgets never come.
   */
  z.object({
    method: z.literal("widgets.list"),
    before: z.string().max(200).optional(),
    limit: z.number().int().min(1).max(200).default(60),
    search: z.string().max(200).optional(),
    conversationId: z.string().max(64).optional(),
    cwd: z.string().max(4096).optional(),
  }),
  /**
   * A widget's stills at the width it was laid out at, made now where the desktop's
   * previewer runs and kept with the others (the widgets' posters, or the board's canvas);
   * the ones there are, else none.
   */
  z.object({
    method: z.literal("widgets.still"),
    sha256: z.string().regex(SHA256),
    width: z.number().int().min(1).max(4096),
    artifactId: z.string().uuid().optional(),
    board: z.string().min(1).max(200).optional(),
  }),
] as const;

/** A widget's identity in the app: the item that showed it, in its chat. */
export const widgetKey = (w: Pick<WidgetEntry, "conversationId" | "itemId">) => `${w.conversationId}:${w.itemId}`;

type Placed = Pick<WidgetEntry, "conversationId" | "seq" | "createdAt">;
/**
 * The list's order, the core's and the renderer's alike: newest first by when it was shown
 * (else its place in the journal), then by chat, then by its place in the chat's journal. It is
 * total, so widgets shown at the same moment (imported chats share times) have one place each,
 * and a cursor skips none of them. Negative when `a` comes first.
 */
export function compareWidgets(a: Placed, b: Placed) {
  const time = (b.createdAt ?? b.seq) - (a.createdAt ?? a.seq);
  if (time) return time;
  if (a.conversationId !== b.conversationId) return a.conversationId < b.conversationId ? 1 : -1;
  return b.seq - a.seq;
}
/** The cursor of the page after a widget: `<time>/<chat>/<seq>`. */
export const widgetCursor = (w: Placed) => `${w.createdAt ?? w.seq}/${w.conversationId}/${w.seq}`;
/** The place a cursor names, to compare widgets with (compareWidgets). */
export function cursorPlace(cursor: string): Placed | undefined {
  const [time, conversationId, seq] = cursor.split("/");
  const t = Number(time),
    s = Number(seq);
  return Number.isFinite(t) && Number.isFinite(s) && conversationId ? { createdAt: t, conversationId, seq: s } : undefined;
}
