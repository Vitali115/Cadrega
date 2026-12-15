import { compareWidgets, cursorPlace, widgetCursor, type Conversation, type VisualRef, type WidgetEntry, type WidgetPage } from "@cadrega/contracts";
import type { AsyncPersistence } from "../../persistence/src/client";

/**
 * The Widget panel's list (docs/visivi.md, «Il pannello Widget»): every page any chat
 * showed, newest first, a page at a time. The journal holds each as its item's `visual`
 * reference; nothing else keeps them. A chat's own pages are read through its own index
 * and kept here until the chat changes (its last save), so a panel opened again reads only
 * the chats that moved. Chats are read newest first and the reading stops as soon as no
 * chat left can hold a page newer than the last one of the page asked: a page shown in a
 * chat is never newer than the chat's last save, except in a chat whose turn runs now,
 * which is read every time.
 */

type Row = { conversationId: string; itemId: string; runId?: string; seq: number; createdAt?: number; visual: VisualRef };
/** What orders the list: when it was shown, else its place in the journal. */
const keyOf = (row: Row) => row.createdAt ?? row.seq;
/** The order is total (the time, then the chat, then its place in the chat's journal), so a
 * page's last widget is a cursor that skips nothing: imported chats share times. */
const newestFirst = compareWidgets;
/** Whether a row comes after the cursor in the list's order (a cursor that names nothing: all). */
function after(row: Row, cursor: string | undefined) {
  const place = cursor ? cursorPlace(cursor) : undefined;
  return !place || compareWidgets(place, row) < 0;
}
/** Chats read in one request to the journal's worker: short, so other reads do not wait. */
const BATCH = 24;

export interface WidgetQuery {
  /** The last page's `next`. */
  before?: string;
  limit: number;
  search?: string;
  conversationId?: string;
  cwd?: string;
}
export interface WidgetChats {
  conversations: Iterable<Conversation>;
  /** In the sidebar's archive: listed, and said. */
  archived: ReadonlySet<string>;
  /** Chats whose turn runs now: what they show is newer than their last save. */
  running: ReadonlySet<string>;
}

/** Lower case, accents gone: «Città» finds «citta». */
const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();

export class WidgetIndex {
  private chats = new Map<string, { at: number; rows: Row[] }>();
  /** Reads of the journal so far: what the tests count. */
  reads = 0;
  constructor(private readonly storage: Partial<Pick<AsyncPersistence, "visuals" | "conversationTimes">>) {}

  async list(query: WidgetQuery, chats: WidgetChats): Promise<WidgetPage> {
    if (!this.storage.visuals || !this.storage.conversationTimes) return { widgets: [] };
    const times = await this.storage.conversationTimes();
    const words = fold(query.search ?? "")
      .split(/\s+/)
      .filter(Boolean);
    const byId = new Map<string, Conversation>();
    for (const c of chats.conversations) byId.set(c.id, c);
    // A deleted Bot's pages are in the Cestino with it; one chat, or one project's.
    const bound = (c: Conversation) => (chats.running.has(c.id) ? Number.MAX_SAFE_INTEGER : (times[c.id] ?? 0));
    const candidates = [...byId.values()]
      .filter((c) => !c.botDeletedAt)
      .filter((c) => !query.conversationId || c.id === query.conversationId)
      .filter((c) => query.cwd === undefined || (!c.projectless && !c.bot && c.cwd === query.cwd))
      .sort((a, b) => bound(b) - bound(a));
    const matches = (row: Row, chat: Conversation) =>
      !words.length || words.every((w) => fold(`${row.visual.title ?? ""} ${chat.title}`).includes(w));
    const found: Row[] = [];
    let at = 0;
    while (at < candidates.length) {
      const batch = candidates.slice(at, at + BATCH);
      at += batch.length;
      const stale = batch.filter((c) => chats.running.has(c.id) || this.chats.get(c.id)?.at !== (times[c.id] ?? 0));
      if (stale.length) {
        this.reads++;
        const rows = await this.storage.visuals(stale.map((c) => c.id));
        const grouped = new Map<string, Row[]>(stale.map((c) => [c.id, []]));
        for (const row of rows) grouped.get(row.conversationId)?.push(row);
        for (const [id, list] of grouped) this.chats.set(id, { at: times[id] ?? 0, rows: list });
      }
      for (const chat of batch)
        for (const row of this.chats.get(chat.id)?.rows ?? []) if (after(row, query.before) && matches(row, chat)) found.push(row);
      // Enough for the page, and no chat left can hold one that goes before its last: stop
      // (one shown at the same time as the last could, in a chat not read yet).
      if (found.length >= query.limit) {
        found.sort(newestFirst);
        const last = keyOf(found[query.limit - 1]!);
        const next = at < candidates.length ? bound(candidates[at]!) : -1;
        if (last > next) break;
      }
    }
    found.sort(newestFirst);
    const page = found.slice(0, query.limit);
    const more = found.length > query.limit || at < candidates.length;
    return {
      widgets: page.map((row) => entry(row, byId.get(row.conversationId)!, chats.archived)),
      ...(more && page.length === query.limit ? { next: widgetCursor(page.at(-1)!) } : {}),
    };
  }
}

function entry(row: Row, chat: Conversation, archived: ReadonlySet<string>): WidgetEntry {
  return {
    itemId: row.itemId,
    conversationId: row.conversationId,
    ...(row.runId ? { runId: row.runId } : {}),
    seq: row.seq,
    ...(row.createdAt !== undefined ? { createdAt: row.createdAt } : {}),
    visual: row.visual,
    chat: {
      title: chat.title,
      provider: chat.provider,
      ...(!chat.projectless && !chat.bot ? { cwd: chat.cwd } : {}),
      ...(chat.bot ? { bot: true } : {}),
      ...(chat.orchestra ? { started: true } : {}),
      ...(archived.has(chat.id) ? { archived: true } : {}),
    },
  };
}
