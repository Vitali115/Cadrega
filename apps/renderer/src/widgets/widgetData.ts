import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Cell, type Client } from "@cadrega/client";
import { compareWidgets, type Conversation, type WidgetEntry, type WidgetPage, type WidgetStill } from "@cadrega/contracts";
import { sameSet, useCell, useCellSelector } from "../ui";
import type { WidgetListQuery } from "./openWidget";

/**
 * What the Widget panel and its viewer read from the core: the widgets of every chat, newest
 * first, a page at a time (`widgets.list`), the key that reads their pages and stills, and a
 * still made on first view for a widget shown where nothing could take one (`widgets.still`).
 */

export const PAGE = 60;

/** The key that reads canvas sources and stills, shared by grid, detail and viewer. */
const keys = new WeakMap<Client, Cell<string | null>>();
export function useAssetKey(client: Client) {
  let cell = keys.get(client);
  if (!cell) {
    const created = new Cell<string | null>(null);
    keys.set(client, (cell = created));
    void client
      .request<{ key: string | null }>({ method: "canvas.access" })
      .then(({ key }) => created.set(key))
      .catch(() => keys.delete(client));
  }
  return useCell(cell);
}

/** A still's address: a widget's from the widgets' posters, a board's from its canvas. */
export function stillURL(client: Client, key: string | null, entry: Pick<WidgetEntry, "visual">, file: string | undefined) {
  if (!file || !key) return undefined;
  const v = entry.visual;
  return v.kind === "board" && v.artifactId ? client.transport.canvasPosterURL?.(v.artifactId, file, key, v.board) : client.transport.widgetURL?.(`posters/${file}`, key, v.sha256);
}

/** The query as the core takes it: empty parts left out. */
export function listQuery(query: WidgetListQuery, before?: string, limit = PAGE) {
  return {
    method: "widgets.list" as const,
    limit,
    ...(before !== undefined ? { before } : {}),
    ...(query.search?.trim() ? { search: query.search.trim() } : {}),
    ...(query.conversationId ? { conversationId: query.conversationId } : {}),
    ...(query.cwd !== undefined ? { cwd: query.cwd } : {}),
  };
}
export const queryKey = (q: WidgetListQuery) => JSON.stringify([q.search?.trim() ?? "", q.conversationId ?? "", q.cwd ?? null]);

/**
 * Pages joined in the core's own order (compareWidgets), never by time alone: a widget already
 * there is not shown twice. A first page read again (`fresh`) is what the core says up to its
 * last widget; of what was held only the widgets after that one stay (the pages read further
 * on), tied times included. A page further on goes after what is held.
 */
export function joinPages(held: WidgetEntry[], page: WidgetEntry[], fresh: boolean) {
  const seen = new Set(page.map((w) => `${w.conversationId}:${w.itemId}`));
  const rest = held.filter((w) => !seen.has(`${w.conversationId}:${w.itemId}`));
  const last = page.at(-1);
  if (!fresh) return [...rest, ...page].sort(compareWidgets);
  return [...page, ...(last ? rest.filter((w) => compareWidgets(last, w) < 0) : rest)];
}

/** The clients whose list of chats has been read: an empty list then means the core says there
 * are none, not «not read yet». */
const listed = new WeakSet<Client>();
/** Whether the client's list of chats is read (its bootstrap came, or it held a chat once). */
export function chatsListed(client: Client, conversations: Conversation[]) {
  return listedNow(client, conversations.length > 0);
}
function listedNow(client: Client, any: boolean) {
  if (any || (client as { bootstrap?: Cell<unknown> }).bootstrap?.get()) listed.add(client);
  return listed.has(client);
}

/** Whose widgets may show: a chat still there, not a Bot in the Cestino. The list not read yet:
 * any (the core's answer decides then); read and empty: none. */
export function allowedChats(conversations: Conversation[], read = conversations.length > 0) {
  return allowedIn(liveChats(conversations), read);
}
const liveChats = (conversations: readonly Conversation[]): ReadonlySet<string> =>
  new Set(conversations.filter((c) => !c.botDeletedAt).map((c) => c.id));
const allowedIn = (live: ReadonlySet<string>, read: boolean) =>
  read ? (w: Pick<WidgetEntry, "conversationId">) => live.has(w.conversationId) : () => true;
const anyChat = (conversations: readonly Conversation[]) => conversations.length > 0;
const NO_BOOTSTRAP = new Cell<unknown>(null);
const booted = (bootstrap: unknown) => !!bootstrap;
/**
 * `allowedChats` for the client's list, as a hook: the same predicate while no chat comes, goes or
 * is sent to the Cestino, so a page that filters with it draws nothing for a chat at work.
 */
export function useAllowedChats(client: Client) {
  const live = useCellSelector(client.conversations, liveChats, sameSet);
  const any = useCellSelector(client.conversations, anyChat);
  // The bootstrap read too (rarely moves): an empty list read says none, not «not read yet».
  const boot = useCellSelector((client as { bootstrap?: Cell<unknown> }).bootstrap ?? NO_BOOTSTRAP, booted);
  const read = listedNow(client, any || boot);
  return useMemo(() => allowedIn(live, read), [live, read]);
}

/**
 * The list a page at a time: the first page for this query, more as the grid nears its end,
 * and the first page read again when `fresh` moves (a chat changed), the older ones kept.
 */
export function useWidgetPages(client: Client, query: WidgetListQuery, fresh: string, enabled = true) {
  const key = queryKey(query);
  const [state, setState] = useState<{ key: string; entries: WidgetEntry[]; next?: string; done: boolean; loading: boolean }>({ key, entries: [], done: false, loading: true });
  const allowed = useAllowedChats(client);
  const asking = useRef(false);
  // One generation for the first page read again and the pages after it: a refresh (a new
  // query, `fresh`, `enabled`) makes every answer asked before it old, a next page included.
  const generation = useRef(0);
  // A new query starts again from its first page.
  useEffect(() => {
    if (!enabled) return;
    const at = ++generation.current;
    let live = true;
    setState((s) => (s.key === key ? { ...s, loading: true } : { key, entries: [], done: false, loading: true }));
    void client
      .request<WidgetPage>(listQuery(query))
      .then((page) => {
        if (!live || generation.current !== at) return;
        setState((s) => {
          // The whole list in one page: it is what the core says, an empty one empty.
          if (s.key !== key || page.next === undefined) return { key, entries: page.widgets, ...(page.next !== undefined ? { next: page.next } : {}), done: page.next === undefined, loading: false };
          // The first page again: what was read further on stays, after it, with its cursor.
          const entries = joinPages(s.entries, page.widgets, true);
          const further = entries.length > page.widgets.length;
          const next = further ? s.next : page.next;
          return { key, entries, ...(next !== undefined ? { next } : {}), done: further ? s.done : false, loading: false };
        });
      })
      .catch((error) => {
        if (!live) return;
        setState((s) => ({ ...s, loading: false }));
        client.error.set(String(error));
      });
    return () => {
      live = false;
    };
    // `query` is in `key`.
  }, [client, key, fresh, enabled]);
  const more = useCallback(() => {
    if (asking.current || state.done || state.next === undefined || state.key !== key) return;
    asking.current = true;
    const at = generation.current;
    void client
      .request<WidgetPage>(listQuery(query, state.next))
      .then((page) => {
        // Asked before a refresh: the list it would add to is not this one any more.
        if (generation.current !== at) return;
        setState((s) => {
          const { next: _old, ...rest } = s;
          return { ...rest, entries: joinPages(s.entries, page.widgets, false), ...(page.next !== undefined ? { next: page.next } : {}), done: page.next === undefined };
        });
      })
      .catch((error) => client.error.set(String(error)))
      .finally(() => (asking.current = false));
  }, [client, key, state.done, state.next, state.key]);
  // A chat deleted, a Bot sent to the Cestino: its widgets go at once, before the core is asked again.
  const entries = state.key === key ? state.entries.filter(allowed) : [];
  return { entries, loading: state.loading || state.key !== key, done: state.done, next: state.key === key ? state.next : undefined, more };
}

/** Something under the panel changed: a chat saved, one at work, renamed, deleted or sent to
 * the Cestino. Read again then, never on a clock. */
export function useWidgetFreshness(client: Client) {
  // The key alone, a string: the panel draws again when it moves, not at every change of a chat.
  const latest = useCellSelector(client.conversations, freshnessKey);
  const [fresh, setFresh] = useState("");
  useEffect(() => {
    // A burst of saves (a run's last events) asks once.
    const timer = setTimeout(() => setFresh(latest), 600);
    return () => clearTimeout(timer);
  }, [latest]);
  return fresh;
}

const freshnessKey = (conversations: readonly Conversation[]) =>
  conversations.length ? conversations.map((c) => `${c.id}:${c.turnEndedAt ?? 0}:${c.runId ?? ""}:${c.botDeletedAt ?? 0}:${c.title}`).join("|") : "";

/**
 * Stills made on first view, one at a time, for the widgets shown where nothing took them:
 * each asked once per client and session, by its page and width.
 */
const stills = new WeakMap<Client, Map<string, Promise<WidgetStill>>>();
let queue: Promise<unknown> = Promise.resolve();
function stillKey(v: WidgetEntry["visual"]) {
  return `${v.sha256}:${v.width}:${v.artifactId ?? ""}:${v.board ?? ""}`;
}
export function stillOf(client: Client, entry: Pick<WidgetEntry, "visual">): Promise<WidgetStill> {
  let made = stills.get(client);
  if (!made) stills.set(client, (made = new Map()));
  const v = entry.visual;
  const id = stillKey(v);
  let promise = made.get(id);
  if (!promise) {
    promise = queue.catch(() => {}).then(() =>
      client.request<WidgetStill>({
        method: "widgets.still",
        sha256: v.sha256,
        width: v.width,
        ...(v.kind === "board" && v.artifactId && v.board ? { artifactId: v.artifactId, board: v.board } : {}),
      }),
    );
    queue = promise;
    made.set(id, promise);
    void promise.catch(() => made!.delete(id));
  }
  return promise;
}

/** A card's stills: its own, or the ones made on first view once it is in sight. */
export function useStills(client: Client, entry: Pick<WidgetEntry, "visual">, inSight: boolean) {
  const own = entry.visual.posters;
  const has = !!(own.dark || own.light);
  const [made, setMade] = useState<WidgetStill | null>(null);
  useEffect(() => {
    if (has) return;
    // A live page can reuse a still the grid has already asked for. Never
    // start a second, hidden renderer to photograph the page it is opening.
    const pending = stills.get(client)?.get(stillKey(entry.visual));
    if (!pending && !inSight) return;
    let live = true;
    const show = (still: Promise<WidgetStill>) => void still.then((value) => live && setMade(value)).catch(() => {});
    // Scroll and opening flights can mount a tile only for an instant.
    const timer = pending ? show(pending) : setTimeout(() => show(stillOf(client, entry)), 150);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [client, has, inSight, entry.visual.sha256, entry.visual.width, entry.visual.artifactId, entry.visual.board]);
  return { posters: has ? own : (made?.posters ?? {}), height: entry.visual.height ?? made?.height, asked: has || made !== null };
}
