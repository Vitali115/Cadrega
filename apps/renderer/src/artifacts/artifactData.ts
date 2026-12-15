import { useEffect, useState } from "react";
import { Cell, type Client } from "@cadrega/client";
import type {
  CanvasArtifactDetail,
  CanvasArtifactSummary,
  CanvasBoard,
  CanvasPreviewState,
  Conversation,
  Push,
  SpazioPageSummary,
  WidgetEntry,
} from "@cadrega/contracts";
import { artifactReferenceKey, widgetKey, type ArtifactReference } from "@cadrega/contracts";
import { intlLocale, t, tPlural } from "../i18n";
import { useCell, useCellSelector } from "../ui";
import { spazioStore } from "../spazio/store";
import type { GalleryItem } from "../gallery/types";

/**
 * What the Artefatti view reads from the core (Artefatti v3): the canvases (`canvas.list`, kept
 * current by `canvas` pushes), the Spazio pages (the Spazio store's own list, kept current by its
 * `spazio` pushes), and the widgets (widgets/widgetData.ts, a page at a time, as the Widget panel).
 * A canvas's cover shows the board previews already on disk; the ones missing are asked of
 * `canvas.previews` when its tile first mounts (the grid mounts the rows in view), at most two
 * canvases at a time, each once, and drawn as they come back or as their `preview` push lands.
 */

// ————— The items —————

export type ArtifactKind = "canvas" | "page" | "widget";
interface Base extends GalleryItem {
  /** Newest first by this: a canvas's or a page's last change, a widget's showing, a pin's time. */
  at: number;
  /** Pinned: before the others, and under «Solo fissati». */
  pinned: boolean;
}
type MediaReference = Extract<ArtifactReference, { kind: "media" }>;
export type ArtifactItem =
  | (Base & { kind: "canvas"; canvas: CanvasArtifactSummary })
  | (Base & { kind: "page"; page: SpazioPageSummary })
  /** `fromPin`: drawn from its pinned reference alone (its chat's pages not read). */
  | (Base & { kind: "widget"; entry: WidgetEntry; fromPin?: true })
  /** Only pinned media are artifacts of the view: drawn from their reference. */
  | (Base & { kind: "media"; media: MediaReference });

/**
 * A canvas's card and a page's sheet: their proportions in a fitted cell, and (the detail never
 * draws an item larger than its own size) a page's readable column when it is opened.
 */
export const CANVAS_CARD = { width: 1200, height: 900 };
export const PAGE_SHEET = { width: 760, height: 1013 };

export function canvasItem(canvas: CanvasArtifactSummary): ArtifactItem {
  return { kind: "canvas", id: `canvas:${canvas.id}`, title: canvas.title || t("artifacts.untitled.canvas"), ...CANVAS_CARD, createdAt: canvas.updatedAt, at: canvas.updatedAt, pinned: canvas.pinned, canvas };
}
export function pageItem(page: SpazioPageSummary): ArtifactItem {
  return { kind: "page", id: `page:${page.id}`, title: page.title || t("artifacts.untitled.page"), ...PAGE_SHEET, createdAt: page.updatedAt, at: page.updatedAt, pinned: page.pinned === true, page };
}
export function widgetArtifactItem(entry: WidgetEntry, height?: number, pin?: { pinnedAt: number; fromPin?: boolean }): ArtifactItem {
  const h = entry.visual.height ?? height;
  const at = entry.createdAt ?? pin?.pinnedAt ?? 0;
  return {
    kind: "widget",
    id: `widget:${widgetKey(entry)}`,
    title: entry.visual.title || t("artifacts.kind.widget"),
    width: entry.visual.width,
    ...(h ? { height: h } : {}),
    ...(entry.createdAt !== undefined ? { createdAt: entry.createdAt } : pin ? { createdAt: pin.pinnedAt } : {}),
    at,
    pinned: !!pin,
    entry,
    ...(pin?.fromPin ? { fromPin: true as const } : {}),
  };
}
export function mediaArtifactItem(media: MediaReference, pinnedAt: number): ArtifactItem {
  return { kind: "media", id: `media:${media.id}`, title: media.name || t("artifacts.kind.media"), createdAt: pinnedAt, at: pinnedAt, pinned: true, media };
}

/** Whose artifacts are shown: every chat's, or this chat's (the panel's). */
export type ArtifactScope = { conversationId?: string; cwd?: string; label: string };
export const ALL_ARTIFACTS: ArtifactScope = {
  get label() {
    return t("artifacts.data.allChats");
  },
};
export const isAllScope = (scope: ArtifactScope) => !scope.conversationId && scope.cwd === undefined;
export const validScope = (v: unknown): v is ArtifactScope =>
  !!v &&
  typeof v === "object" &&
  typeof (v as ArtifactScope).label === "string" &&
  ["conversationId", "cwd"].every((k) => (v as Record<string, unknown>)[k] === undefined || typeof (v as Record<string, unknown>)[k] === "string");

/** «Senza progetto» in the Progetto filter, «Senza chat» in the Environment one (never a path, never a provider). */
export const NONE = ":none";

export interface ArtifactFilter {
  segment: "all" | ArtifactKind;
  search: string;
  scope: ArtifactScope;
  pinnedOnly: boolean;
  /** In «Tutti», the widgets that are boards of a canvas (canvas_show): hidden by default, the canvas shows them. */
  boardsInAll: boolean;
  /** A project's folder, NONE for what has none; null: every project. */
  project?: string | null;
  /** A provider (the chat's environment), NONE for what no chat made; null: all. */
  provider?: string | null;
}

/** What the view knows of a chat, from the client's list: its provider and its project. */
export interface ChatFacts {
  provider?: string;
  /** The project's folder; none for a chat without one (Recents, a Bot). */
  cwd?: string;
}
export type ChatLookup = (conversationId: string | undefined) => ChatFacts | undefined;
export function chatLookup(conversations: readonly Conversation[]): ChatLookup {
  const byId = new Map(conversations.map((c) => [c.id, { provider: c.provider, ...(!c.projectless && !c.bot && c.cwd ? { cwd: c.cwd } : {}) }]));
  return (id) => (id ? byId.get(id) : undefined);
}

/** An item's project (its folder), or undefined. */
export function projectOf(item: ArtifactItem, chat: ChatLookup) {
  switch (item.kind) {
    case "canvas":
      return item.canvas.project;
    case "page":
      return item.page.project;
    case "widget":
      return item.entry.chat.cwd ?? (item.fromPin ? chat(item.entry.conversationId)?.cwd : undefined);
    case "media":
      return chat(item.media.conversationId)?.cwd;
  }
}
/** An item's environment: the provider of the chat it comes from, or undefined (made by hand, or a chat not known). */
export function providerOf(item: ArtifactItem, chat: ChatLookup) {
  switch (item.kind) {
    case "canvas":
      return chat(item.canvas.conversationId)?.provider;
    case "page":
      return chat(item.page.conversationId)?.provider;
    case "widget":
      return item.entry.chat.provider || chat(item.entry.conversationId)?.provider;
    case "media":
      return chat(item.media.conversationId)?.provider;
  }
}

const words = (text: string) => text.toLocaleLowerCase(intlLocale());
/** Whether an item's own words hold the search: a canvas's title, origin and stats; a page's title, preview and tags; a pinned one's title. Widgets read are searched by the core. */
export function matchesSearch(item: ArtifactItem, search: string) {
  const q = words(search.trim());
  if (!q) return true;
  if (item.kind === "canvas") {
    const c = item.canvas;
    return words([c.title, c.origin, tPlural("artifacts.unit.pagesShort", c.pages), tPlural("artifacts.unit.boardsShort", c.boards), c.project ?? ""].join(" ")).includes(q);
  }
  if (item.kind === "page") {
    const p = item.page;
    return words([p.title, ...(p.tags ?? []), ...p.preview.map((b) => b.text)].join(" ")).includes(q);
  }
  if (item.kind === "media" || item.fromPin) return words(item.title).includes(q);
  return true;
}
function inScope(item: ArtifactItem, scope: ArtifactScope) {
  if (isAllScope(scope)) return true;
  const chat = item.kind === "canvas" ? item.canvas.conversationId : item.kind === "page" ? item.page.conversationId : item.kind === "widget" ? item.entry.conversationId : item.media.conversationId;
  // Widgets read come from the core already scoped (widgetQuery).
  if (item.kind === "widget" && !item.fromPin) return true;
  if (scope.conversationId) return chat === scope.conversationId;
  return item.kind === "canvas" ? item.canvas.project === scope.cwd : item.kind === "page" ? item.page.project === scope.cwd : true;
}
const matches = (value: string | undefined, wanted: string | null | undefined) => wanted === null || wanted === undefined || (wanted === NONE ? !value : value === wanted);

export interface ArtifactSources {
  canvases: readonly CanvasArtifactSummary[];
  pages: readonly SpazioPageSummary[];
  widgets: readonly WidgetEntry[];
  heights?: ReadonlyMap<string, number>;
  widgetsDone: boolean;
  /** The pinned widgets and media (artifacts.pins). */
  pins?: readonly { ref: ArtifactReference; pinnedAt: number }[];
  /** The chats the page knows: an item's provider and project. */
  chat?: ChatLookup;
}

/**
 * The grid's list: the segment's kinds, the pinned first, then newest first, filtered. In «Tutti» a
 * widget that is a board of a canvas is left out unless asked for (pinned, it stays), and while the
 * widgets still come a page at a time (`widgetsDone` false) nothing older than the last widget read
 * is shown but what is pinned: it would be passed by the widgets that come next. A pinned widget or
 * media is drawn from its reference when its chat's pages are not read.
 */
export function artifactItems(sources: ArtifactSources, filter: ArtifactFilter): ArtifactItem[] {
  const { segment } = filter;
  const chat = sources.chat ?? (() => undefined);
  const pins = new Map((sources.pins ?? []).map((p) => [artifactReferenceKey(p.ref), p]));
  const items: ArtifactItem[] = [];
  if (segment === "all" || segment === "canvas") for (const c of sources.canvases) items.push(canvasItem(c));
  if (segment === "all" || segment === "page") for (const p of sources.pages) if (!p.trashedAt) items.push(pageItem(p));
  if (segment === "all" || segment === "widget") {
    const read = new Set<string>();
    for (const w of sources.widgets) {
      const key = artifactReferenceKey({ kind: "widget", conversationId: w.conversationId, itemId: w.itemId, title: "", sha256: w.visual.sha256 });
      read.add(key);
      const pin = pins.get(key);
      if (!pin && filter.pinnedOnly) continue;
      if (!pin && segment === "all" && !filter.boardsInAll && w.visual.kind === "board") continue;
      items.push(widgetArtifactItem(w, sources.heights?.get(widgetKey(w)), pin ? { pinnedAt: pin.pinnedAt } : undefined));
    }
    for (const [key, pin] of pins)
      if (pin.ref.kind === "widget" && !read.has(key)) items.push(widgetArtifactItem(entryOfReference(pin.ref), undefined, { pinnedAt: pin.pinnedAt, fromPin: true }));
  }
  if (segment === "all") for (const pin of pins.values()) if (pin.ref.kind === "media") items.push(mediaArtifactItem(pin.ref, pin.pinnedAt));
  const shown = items.filter((item) => {
    if (filter.pinnedOnly && !item.pinned) return false;
    return inScope(item, filter.scope) && matches(projectOf(item, chat), filter.project) && matches(providerOf(item, chat), filter.provider) && matchesSearch(item, filter.search);
  });
  shown.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at);
  if (segment === "all" && !filter.pinnedOnly && !sources.widgetsDone && sources.widgets.length) {
    const oldest = Math.min(...sources.widgets.map((w) => w.createdAt ?? Number.POSITIVE_INFINITY));
    if (Number.isFinite(oldest)) return shown.filter((item) => item.pinned || item.kind === "widget" || item.at >= oldest);
  }
  return shown;
}

/** A widget's entry from its reference alone (a pinned widget whose chat's pages are not read). */
export function entryOfReference(ref: Extract<ArtifactReference, { kind: "widget" }>): WidgetEntry {
  return {
    itemId: ref.itemId,
    conversationId: ref.conversationId,
    ...(ref.runId ? { runId: ref.runId } : {}),
    seq: 0,
    visual: { kind: ref.visualKind ?? "widget", sha256: ref.sha256, width: ref.width ?? 720, posters: {}, title: ref.title, ...(ref.artifactId ? { artifactId: ref.artifactId } : {}), ...(ref.board ? { board: ref.board } : {}) },
    chat: { title: "", provider: "" },
  };
}

/** The projects that have artifacts (their basename shown, the folder in the tooltip), by name. */
export function itemProjects(items: readonly ArtifactItem[], chat: ChatLookup) {
  const seen = new Map<string, string>();
  let none = false;
  for (const item of items) {
    const cwd = projectOf(item, chat);
    if (!cwd) none = true;
    else if (!seen.has(cwd)) seen.set(cwd, cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd);
  }
  return { projects: [...seen].sort((a, b) => a[1].localeCompare(b[1], intlLocale())), none };
}
/** The environments (providers) the artifacts come from. */
export function itemProviders(items: readonly ArtifactItem[], chat: ChatLookup) {
  const seen = new Set<string>();
  let none = false;
  for (const item of items) {
    const provider = providerOf(item, chat);
    if (!provider) none = true;
    else seen.add(provider);
  }
  return { providers: [...seen].sort(), none };
}

/**
 * The widgets' next page, asked on until one shows something. The grid asks for more only when what
 * it shows grew since its last ask (GalleryGrid `askedAt`): in «Tutti» a page of the canvases' board
 * widgets alone (hidden there) shows nothing new, and the grid would never ask again, «Carico altri
 * artefatti…» for good and everything older hidden by the paging rule (`artifactItems`). So the view
 * keeps the ask open itself: after the grid's ask, each page that came and showed nothing new asks
 * the next one, until one shows something (the grid goes on from there) or none is left.
 */
export class PagingUntilShown {
  private asked: { entries: number; shown: number } | null = null;
  /** The grid asked for more: what was there when it did. */
  ask(entries: number, shown: number) {
    this.asked = { entries, shown };
  }
  /** What the view holds now; true when the next page must be asked (and the ask stays open). */
  seen(now: { entries: number; shown: number; done: boolean }) {
    const asked = this.asked;
    if (!asked) return false;
    if (now.done) return void (this.asked = null), false;
    // The page asked for has not come yet.
    if (now.entries === asked.entries) return false;
    // It showed something: the grid asks on as it scrolls.
    if (now.shown > asked.shown) return void (this.asked = null), false;
    this.asked = { entries: now.entries, shown: now.shown };
    return true;
  }
  get waiting() {
    return this.asked !== null;
  }
}

/** The segments' counts: what each kind holds under the filter, search and scope. */
export function artifactCounts(sources: Parameters<typeof artifactItems>[0], filter: Omit<ArtifactFilter, "segment">) {
  const n = (segment: ArtifactFilter["segment"]) => artifactItems({ ...sources, widgetsDone: true }, { ...filter, segment }).length;
  return { all: n("all"), canvas: n("canvas"), page: n("page"), widget: n("widget") };
}

// ————— The canvases —————

/**
 * The canvases' list for one client: read once asked, read again (a moment after a burst) when a
 * canvas is made, changed or deleted, and patched in place when one of its boards' previews is made.
 */
export class CanvasList {
  readonly list = new Cell<CanvasArtifactSummary[] | null>(null);
  /** Previews made after the list was read: canvas → board → file. */
  readonly made = new Cell<ReadonlyMap<string, ReadonlyMap<string, string>>>(new Map());
  private timer?: ReturnType<typeof setTimeout>;
  private loading = false;
  private again = false;
  constructor(private client: Client) {
    client.pushes.add((push: Push) => {
      if (push.type === "reset") return void this.load();
      if (push.type !== "canvas") return;
      if (push.kind === "preview") return this.preview(push.artifactId, push.board, push.file);
      if (push.kind === "open") return;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.load(), 150);
    });
  }
  async load() {
    if (this.loading) {
      this.again = true;
      return;
    }
    this.loading = true;
    try {
      const list = await this.client.request<CanvasArtifactSummary[]>({ method: "canvas.list" });
      if (Array.isArray(list)) this.list.set(list);
    } catch (error) {
      if (this.list.get() === null) this.list.set([]);
      this.client.error.set(String(error));
    } finally {
      this.loading = false;
      if (this.again) {
        this.again = false;
        void this.load();
      }
    }
  }
  /** A board's preview, made: its file for that canvas's cover and album. */
  preview(canvas: string, board: string, file: string) {
    const all = this.made.get();
    if (all.get(canvas)?.get(board) === file) return;
    const next = new Map(all);
    next.set(canvas, new Map(all.get(canvas) ?? []).set(board, file));
    this.made.set(next);
  }
}
const lists = new WeakMap<Client, CanvasList>();
export function canvasList(client: Client) {
  let store = lists.get(client);
  if (!store) lists.set(client, (store = new CanvasList(client)));
  return store;
}
export function useCanvases(client: Client) {
  const store = canvasList(client);
  useEffect(() => void store.load(), [store]);
  return useCell(store.list);
}
export function useMadePreviews(client: Client, id: string) {
  return useCellSelector(canvasList(client).made, (all) => all.get(id));
}

/** The Spazio pages (not in the Cestino), read once asked; the store keeps them current. */
export function useSpazioPages(client: Client) {
  const store = spazioStore(client);
  const [read, setRead] = useState(false);
  useEffect(() => {
    let live = true;
    void store.loadPages().finally(() => live && setRead(true));
    return () => {
      live = false;
    };
  }, [store]);
  const pages = useCell(store.pages);
  return read || pages.length ? pages : null;
}

// ————— Previews asked for —————

/** At most this many canvases' previews asked at once. */
export const PREVIEW_CONCURRENCY = 2;
const asked = new WeakMap<Client, Set<string>>();
let running = 0;
const waiting: (() => void)[] = [];
const next = () => {
  while (running < PREVIEW_CONCURRENCY && waiting.length) waiting.shift()!();
};

/**
 * Asks the core for a canvas's boards' previews it does not have yet, once per board and
 * revision. Adjacent viewports often overlap as the grid scrolls. What exists comes back at once (a
 * file not current included), what is made later comes as a `preview` push; both are folded into
 * `canvasList(client).made`. Never urgent: a gallery is not the canvas in front.
 */
export function warmPreviews(client: Client, canvas: string, boards: readonly string[], revision = 0) {
  if (!boards.length) return Promise.resolve();
  let seen = asked.get(client);
  if (!seen) asked.set(client, (seen = new Set()));
  const key = (board: string) => JSON.stringify([canvas, revision, board]);
  const missing = [...new Set(boards)].filter((board) => !seen.has(key(board)));
  if (!missing.length) return Promise.resolve();
  for (const board of missing) seen.add(key(board));
  const store = canvasList(client);
  return new Promise<void>((resolve) => {
    waiting.push(() => {
      running++;
      void client
        .request<Record<string, CanvasPreviewState | null>>({ method: "canvas.previews", id: canvas, boards: missing, urgent: false })
        .then((states) => {
          for (const [board, state] of Object.entries(states ?? {})) if (state?.file) store.preview(canvas, board, state.file);
        })
        .catch(() => {
          for (const board of missing) seen.delete(key(board));
        })
        .finally(() => {
          running--;
          resolve();
          next();
        });
    });
    next();
  });
}

/** A preview's address, read with the canvas key (useAssetKey), or none. */
export function previewURL(client: Client, key: string | null, canvas: string, file: string | undefined, board?: string) {
  if (!file || !key) return undefined;
  return client.transport.canvasPreviewURL?.(canvas, file, key, board);
}

// ————— A canvas's album —————

/** A board of the album: what the gallery holds of it. */
export interface BoardItem extends GalleryItem {
  canvas: string;
  board: string;
  page: string;
  pageName: string;
  /** Its place among the canvas's boards (page order, then the canvas's own order). */
  order: number;
  data: CanvasBoard;
}

/** Every board of a canvas, by page order then the canvas's own order, at its own size. */
export function albumBoards(detail: Pick<CanvasArtifactDetail, "id" | "config">): BoardItem[] {
  const { pages, boards, order } = detail.config;
  const rank = new Map(order.map((id, i) => [id, i]));
  const pageRank = new Map(pages.map((p, i) => [p.id, i]));
  const names = new Map(pages.map((p, i) => [p.id, p.name || t("artifacts.album.pageFallback", { number: i + 1 })]));
  return Object.entries(boards)
    .filter(([, b]) => pageRank.has(b.page))
    .sort(([a, x], [b, y]) => pageRank.get(x.page)! - pageRank.get(y.page)! || (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity) || a.localeCompare(b))
    .map(([id, b], i) => ({
      id: `${detail.id}:${id}`,
      title: b.title || t("artifacts.untitled.board"),
      width: b.w,
      height: b.h,
      canvas: detail.id,
      board: id,
      page: b.page,
      pageName: names.get(b.page) ?? "",
      order: i,
      data: b,
    }));
}

/** A canvas opened as an album: read once, again when it changes. Null while read; undefined once gone. */
export function useCanvasDetail(client: Client, id: string | null) {
  const [state, setState] = useState<{ id: string | null; detail: CanvasArtifactDetail | null | undefined }>({ id, detail: null });
  const list = useCell(canvasList(client).list);
  const revision = id ? list?.find((c) => c.id === id)?.revision : undefined;
  useEffect(() => {
    if (!id) return;
    let live = true;
    setState((s) => (s.id === id ? s : { id, detail: null }));
    void client
      .request<CanvasArtifactDetail | null>({ method: "canvas.get", id })
      .then((detail) => live && setState({ id, detail: detail ?? undefined }))
      .catch((error) => {
        if (!live) return;
        setState({ id, detail: undefined });
        client.error.set(String(error));
      });
    return () => {
      live = false;
    };
  }, [client, id, revision]);
  return state.id === id ? state.detail : null;
}
