import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import type { CanvasArtifactDetail, CanvasArtifactSummary, Conversation, SpazioPageSummary, WidgetEntry } from "@cadrega/contracts";
import type { CxItem } from "../CxMenu";
import { WorkspaceStore } from "../workspaceState";
import { fakeCore } from "../../../../packages/client/src/testing/core";
import type { GalleryProps } from "../gallery/types";

/**
 * Artefatti v3: what the Artefatti view gives the gallery (the gallery itself is tested on its
 * own): its items newest first, «Tutti» without the board widgets unless asked, the filter's
 * Solo fissati and scopes, the tiles (a canvas's deck, a page's HTML sheet, a widget's still), the
 * references each tile drags out, and a canvas opening as its album in the same gallery.
 */

const memory = vi.hoisted(() => {
  const map = new Map<string, string>();
  const store = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k), clear: () => map.clear() };
  (globalThis as { localStorage?: unknown }).localStorage = store;
  return store;
});
vi.mock("../visual/VisualBlock", () => ({ VisualBlock: () => null }));
vi.mock("../orchestraChats", () => ({ ChatMark: () => null }));
const given = vi.hoisted(() => ({ props: [] as GalleryProps<never>[] }));
vi.mock("../gallery/Gallery", () => ({
  Gallery: (props: GalleryProps<never>) => {
    given.props.push(props);
    return null;
  },
}));
const opened = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("../artifacts/openArtifact", () => ({ openArtifact: (...args: unknown[]) => void opened.calls.push(args) }));
const widgetsNow = vi.hoisted(() => ({ entries: [] as WidgetEntry[], done: true }));
vi.mock("../widgets/widgetData", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../widgets/widgetData")>()),
  useAssetKey: () => "key",
  useWidgetFreshness: () => "",
  useWidgetPages: () => ({ entries: widgetsNow.entries, loading: false, done: widgetsNow.done, next: undefined, more: () => {} }),
}));
const album = vi.hoisted(() => ({ detail: null as unknown }));
const live = vi.hoisted(() => ({ opened: [] as unknown[] }));
vi.mock("../widgets/openWidget", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../widgets/openWidget")>()),
  openWidget: (request: unknown) => void live.opened.push(request),
}));
vi.mock("../artifacts/artifactData", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../artifacts/artifactData")>()),
  useCanvasDetail: () => album.detail,
}));

const { ArtifactsView, openCollection, MediaPinThumb, isVideoMedia, canvasReference, pageReference, artifactCaption } = await import("../artifacts/ArtifactsView");
const { artifactItems, itemProjects, itemProviders, chatLookup, NONE, albumBoards, canvasItem, pageItem, widgetArtifactItem, canvasList, warmPreviews, ALL_ARTIFACTS } = await import("../artifacts/artifactData");
const { artifactPins } = await import("../artifacts/pins");
const { spazioStore } = await import("../spazio/store");
const { widgetReference } = await import("../widgets/WidgetsTab");

const CANVAS = "4f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f";
const OTHER = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const sha = (n: number) => n.toString(16).padStart(64, "0");
const canvasSummary = (over: Partial<CanvasArtifactSummary> = {}): CanvasArtifactSummary => ({
  id: CANVAS,
  title: "Onboarding",
  pages: 2,
  boards: 9,
  notes: 3,
  pinned: false,
  origin: "agent",
  createdAt: Date.UTC(2026, 11, 1),
  updatedAt: Date.UTC(2026, 11, 8, 10),
  revision: 4,
  project: "/Users/me/app",
  conversationId: "chat-1",
  cover: [
    { id: "b1", page: "p1", title: "Login", w: 390, h: 844, preview: "b1.r4.jpg" },
    { id: "b2", page: "p1", title: "Home", w: 390, h: 844 },
    { id: "b3", page: "p2", title: "Settings", w: 1280, h: 800, preview: "b3.r2.jpg" },
  ],
  ...over,
});
const pageSummary = (over: Partial<SpazioPageSummary> = {}): SpazioPageSummary => ({
  id: "pg_1",
  title: "Piano di lancio",
  createdAt: Date.UTC(2026, 11, 1),
  updatedAt: Date.UTC(2026, 11, 8, 12),
  updatedBy: { kind: "user" },
  revision: 2,
  blocks: 14,
  color: "green",
  project: "/Users/me/site",
  tags: ["lancio"],
  preview: [
    { type: "h1", text: "Obiettivi" },
    { type: "text", text: "Tre cose per dicembre." },
    { type: "bullet", text: "Landing" },
    { type: "numbered", text: "Prezzi" },
    { type: "todo", text: "Video", checked: true },
  ],
  ...over,
});
const entry = (n: number, over: Partial<WidgetEntry> = {}): WidgetEntry => ({
  itemId: `i${n}`,
  conversationId: "chat-1",
  seq: n,
  createdAt: Date.UTC(2026, 11, 8, 9, n),
  visual: { kind: "widget", sha256: sha(n), width: 720, height: 480, posters: { dark: `${sha(n).slice(0, 20)}.dark.jpg` }, title: `Widget ${n}` },
  chat: { title: "Vendite", provider: "claude", cwd: "/Users/me/app" },
  ...over,
});
const boardWidget = entry(7, { visual: { kind: "board", sha256: sha(7), width: 390, height: 844, posters: {}, title: "Login", artifactId: CANVAS, board: "b1" } });

const conversations: Partial<Conversation>[] = [
  { id: "chat-1", title: "Vendite", cwd: "/Users/me/app", provider: "claude" },
  { id: "chat-2", title: "Prove", cwd: "/Users/me/chats/prove", provider: "codex", projectless: true },
];
/** The pins read (none): the view draws nothing until they are. */
const ready = <T,>(client: T) => (artifactPins(client as never).pins.set([]), client);
const fakeClient = () =>
  ready({
    request: vi.fn(async () => ({ key: "key" })),
    error: new Cell<string | null>(null),
    conversations: new Cell(conversations),
    pushes: new Set(),
    transport: {
      canvasExportURL: (id: string) => `/canvas/${id}/export.zip?token=t`,
      pageExportURL: (id: string) => `/spazio/${id}/export.md?token=t`,
      canvasPreviewURL: (id: string, file: string, key: string, board?: string) => `/canvas/${id}/previews/${file}?key=${key}&board=${board}`,
      widgetURL: (path: string, key: string) => `/widgets/${path}?key=${key}`,
      canvasPosterURL: (id: string, file: string, key: string) => `/canvas/${id}/posters/${file}?key=${key}`,
    },
  } as never);

const sources = (over: Partial<Parameters<typeof artifactItems>[0]> = {}) => ({
  canvases: [canvasSummary(), canvasSummary({ id: OTHER, title: "Vecchio", pinned: true, updatedAt: Date.UTC(2026, 10, 1), project: undefined, conversationId: undefined, cover: [], boards: 0, pages: 1 })],
  pages: [pageSummary(), pageSummary({ id: "pg_2", title: "Note", pinned: true, updatedAt: Date.UTC(2026, 11, 2), project: "/Users/me/app", color: undefined, tags: [], preview: [{ type: "text", text: "Appunti" }] })],
  widgets: [entry(1), boardWidget],
  widgetsDone: true,
  ...over,
});
const filter = (over = {}) => ({ segment: "all" as const, search: "", scope: ALL_ARTIFACTS, pinnedOnly: false, boardsInAll: false, ...over });

beforeEach(() => {
  given.props = [];
  opened.calls = [];
  memory.clear();
  widgetsNow.entries = [entry(1), boardWidget];
  widgetsNow.done = true;
  album.detail = null;
});

const choice = (items: CxItem[], key: string) => {
  const item = items.find((i) => i.key === key);
  if (!item || (item.kind && item.kind !== "item")) throw Error("Missing choice " + key);
  return item;
};

it("from Canvas opens the right collection even over a parked album, retaining the editor and display preferences", () => {
  vi.stubGlobal("window", new EventTarget());
  try {
    const store = new WorkspaceStore(fakeCore({ workspace: null }).page());
    store.follow("chat-2");
    store.showTool("artifacts");
    const foreign = store.state.get().active!;
    store.setPinned(foreign, true);
    memory.setItem(`cadrega.view.artifacts:${foreign}`, '{"segment":"page"}');
    store.follow("chat-1");
    store.showCanvas(CANVAS, "p2");
    const editor = store.state.get().active!;
    openCollection(store, "widget");
    const id = store.state.get().active!;
    expect(id).not.toBe(foreign);
    const key = `cadrega.view.artifacts:${id}`;
    const kept = () => JSON.parse(memory.getItem(key)!);
    const first = kept().visit;
    expect(kept().segment).toBe("widget");
    expect(store.state.get().tabs.find((tab) => tab.id === editor)?.canvas).toEqual({ artifactId: CANVAS, page: "p2" });
    store.select(editor);
    memory.setItem(key, JSON.stringify({
      album: CANVAS, open: "page:p1", typed: "old", scope: { conversationId: "chat-1" }, project: "/other",
      provider: "codex", pinned: true, top: 940, cell: 174, proportions: "fit", captions: false,
    }));
    const notify = vi.fn();
    window.addEventListener(key, notify);
    openCollection(store, "widget");
    expect(store.state.get().active).toBe(id);
    expect(notify).toHaveBeenCalledOnce();
    expect(kept().visit).not.toBe(first);
    expect(kept()).toMatchObject({
      album: null, open: null, typed: "", scope: ALL_ARTIFACTS, project: null, provider: null,
      pinned: false, top: 0, cell: 174, proportions: "fit", captions: false, segment: "widget",
    });
    const client = fakeClient();
    canvasList(client).list.set([canvasSummary()]);
    spazioStore(client).pages.set([pageSummary()]);
    renderToStaticMarkup(createElement(ArtifactsView, { client, mode: "panel", conversationId: "chat-1", viewKey: id, onOpenChat: () => {} }));
    expect(given.props.at(-1)?.segments?.value).toBe("widget");
    expect((given.props.at(-1)?.items as readonly { id: string }[]).map((i) => i.id)).toEqual(["widget:chat-1:i7", "widget:chat-1:i1"]);
    store.select(editor);
    openCollection(store, "canvas");
    expect(kept().segment).toBe("canvas");
    expect(memory.getItem(`cadrega.view.artifacts:${foreign}`)).toBe('{"segment":"page"}');
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("the items", () => {
  it("are every kind, the pinned first, then newest; «Tutti» leaves the canvases' board widgets out until asked", () => {
    const all = artifactItems(sources(), filter());
    expect(all.map((i) => i.id)).toEqual(["page:pg_2", "canvas:" + OTHER, "page:pg_1", "canvas:" + CANVAS, "widget:chat-1:i1"]);
    expect(artifactItems(sources(), filter({ boardsInAll: true })).map((i) => i.id)).toContain("widget:chat-1:i7");
    // The Widget segment shows every widget, boards too.
    expect(artifactItems(sources(), filter({ segment: "widget" })).map((i) => i.id)).toEqual(["widget:chat-1:i7", "widget:chat-1:i1"]);
    expect(artifactItems(sources(), filter({ segment: "canvas" })).every((i) => i.kind === "canvas")).toBe(true);
  });
  it("Solo fissati keeps pinned canvases and pages; a project keeps its canvases, pages (and its widgets, asked of the core)", () => {
    expect(artifactItems(sources(), filter({ pinnedOnly: true })).map((i) => i.id)).toEqual(["page:pg_2", "canvas:" + OTHER]);
    expect(artifactItems(sources(), filter({ scope: { cwd: "/Users/me/app", label: "app" } })).map((i) => i.id)).toEqual(["page:pg_2", "canvas:" + CANVAS, "widget:chat-1:i1"]);
    expect(artifactItems(sources(), filter({ scope: { conversationId: "chat-1", label: "Questa chat" } })).map((i) => i.id)).toEqual(["canvas:" + CANVAS, "widget:chat-1:i1"]);
  });
  it("searches a canvas's and a page's own words", () => {
    expect(artifactItems(sources(), filter({ segment: "page", search: "landing" })).map((i) => i.id)).toEqual(["page:pg_1"]);
    expect(artifactItems(sources(), filter({ segment: "page", search: "lancio" })).map((i) => i.id)).toEqual(["page:pg_1"]);
    expect(artifactItems(sources(), filter({ segment: "canvas", search: "onboard" })).map((i) => i.id)).toEqual(["canvas:" + CANVAS]);
  });
  it("while widgets still come a page at a time, shows nothing older than the last widget read but what is pinned", () => {
    const paged = artifactItems(sources({ widgetsDone: false }), filter());
    expect(paged.map((i) => i.id)).toEqual(["page:pg_2", "canvas:" + OTHER, "page:pg_1", "canvas:" + CANVAS, "widget:chat-1:i1"]);
    const unpinned = artifactItems(sources({ widgetsDone: false, canvases: [canvasSummary(), canvasSummary({ id: OTHER, title: "Vecchio", updatedAt: Date.UTC(2026, 10, 1) })] }), filter({ segment: "canvas" }));
    expect(unpinned.map((i) => i.id)).toEqual(["canvas:" + CANVAS, "canvas:" + OTHER]);
  });
  it("offers the projects and the environments that have artifacts, with «Senza progetto» and «Senza chat»", () => {
    const chat = chatLookup(conversations as Conversation[]);
    const all = artifactItems({ ...sources(), chat }, filter());
    expect(itemProjects(all, chat)).toEqual({ projects: [["/Users/me/app", "app"], ["/Users/me/site", "site"]], none: true });
    // The canvas made in chat-1 is Claude's; the hand-made canvas and pages have no chat.
    expect(itemProviders(all, chat)).toEqual({ providers: ["claude"], none: true });
  });
});

describe("the two filters: Progetto and Provider", () => {
  const chat = chatLookup(conversations as Conversation[]);
  const all = (over = {}) => artifactItems({ ...sources(), chat }, filter(over)).map((i) => i.id);
  it("a project keeps what belongs to it; «Senza progetto» what belongs to none", () => {
    expect(all({ project: "/Users/me/app" })).toEqual(["page:pg_2", "canvas:" + CANVAS, "widget:chat-1:i1"]);
    expect(all({ project: "/Users/me/site" })).toEqual(["page:pg_1"]);
    expect(all({ project: NONE })).toEqual(["canvas:" + OTHER]);
  });
  it("an environment is the provider of the chat it comes from; «Senza chat» what no chat made", () => {
    expect(all({ provider: "claude" })).toEqual(["canvas:" + CANVAS, "widget:chat-1:i1"]);
    expect(all({ provider: NONE })).toEqual(["page:pg_2", "canvas:" + OTHER, "page:pg_1"]);
    expect(all({ provider: "codex" })).toEqual([]);
  });
  it("combine with each other, the segments, the search and «Solo fissati»", () => {
    expect(all({ project: "/Users/me/app", provider: "claude", segment: "canvas" })).toEqual(["canvas:" + CANVAS]);
    expect(all({ project: "/Users/me/app", pinnedOnly: true })).toEqual(["page:pg_2"]);
    expect(all({ provider: NONE, search: "vecchio" })).toEqual(["canvas:" + OTHER]);
  });
});

describe("pinned widgets and media in the view", () => {
  const chat = chatLookup(conversations as Conversation[]);
  const pinnedWidget = { kind: "widget" as const, conversationId: "chat-2", itemId: "old-9", title: "Vecchio grafico", sha256: sha(9), visualKind: "widget" as const, width: 640 };
  const pinnedMedia = { kind: "media" as const, id: "0b9c4a3e-5d6f-4a1b-8c2d-3e4f5a6b7c8d", name: "screen.png", conversationId: "chat-1", mimeType: "image/png" };
  const pins = [
    { ref: pinnedWidget, pinnedAt: Date.UTC(2026, 11, 5) },
    { ref: pinnedMedia, pinnedAt: Date.UTC(2026, 11, 6) },
    { ref: widgetReference(entry(1)), pinnedAt: Date.UTC(2026, 11, 7) },
  ];
  const items = (over = {}, more = {}) => artifactItems({ ...sources(), chat, pins, ...more }, filter(over));
  it("a pinned widget whose chat's pages are not read is drawn from its reference; a read one is marked pinned", () => {
    const list = items();
    const old = list.find((i) => i.id === "widget:chat-2:old-9")!;
    expect(old).toMatchObject({ kind: "widget", pinned: true, fromPin: true, title: "Vecchio grafico" });
    expect(list.find((i) => i.id === "widget:chat-1:i1")).toMatchObject({ pinned: true });
    expect(list.find((i) => i.id === "widget:chat-1:i1")).not.toHaveProperty("fromPin");
  });
  it("a pinned media shows in «Tutti» and under «Solo fissati», not in the other segments", () => {
    expect(items().map((i) => i.id)).toContain(`media:${pinnedMedia.id}`);
    expect(items({ pinnedOnly: true }).map((i) => i.id)).toEqual(["widget:chat-1:i1", `media:${pinnedMedia.id}`, "widget:chat-2:old-9", "page:pg_2", "canvas:" + OTHER]);
    expect(items({ segment: "canvas" }).some((i) => i.kind === "media")).toBe(false);
    expect(items({ segment: "widget" }).map((i) => i.id)).toEqual(["widget:chat-1:i1", "widget:chat-2:old-9", "widget:chat-1:i7"]);
  });
  it("«Solo fissati» counts every kind, the pinned first: widgets and media by their pin, canvases and pages by their own", () => {
    const list = items();
    expect(list.slice(0, 5).every((i) => i.pinned)).toBe(true);
    expect(list.slice(5).some((i) => i.pinned)).toBe(false);
  });
  it("the pinned stay while widgets still come a page at a time, and filter by their chat's project and provider", () => {
    expect(items({}, { widgetsDone: false }).map((i) => i.id)).toContain("widget:chat-2:old-9");
    expect(items({ provider: "codex" }).map((i) => i.id)).toEqual(["widget:chat-2:old-9"]);
    expect(items({ project: NONE, segment: "widget" }).map((i) => i.id)).toEqual(["widget:chat-2:old-9"]);
  });
  it("the view gives the gallery each tile's pin, and the filter menu shows and clears the active choices", async () => {
    const client = fakeClient();
    artifactPins(client).pins.set(pins);
    canvasList(client).list.set([canvasSummary()]);
    spazioStore(client).pages.set([pageSummary()]);
    memory.setItem("cadrega.view.artifacts:t8", JSON.stringify({ project: "/Users/me/app", provider: "claude" }));
    renderToStaticMarkup(createElement(ArtifactsView, { client, mode: "panel", conversationId: "chat-1", viewKey: "t8", onOpenChat: () => {} }));
    const props = given.props.at(-1)! as unknown as GalleryProps<ReturnType<typeof canvasItem>>;
    expect(props.items!.map((i) => [i.id, props.pinned!(i)])).toEqual([
      ["widget:chat-1:i1", true],
      [`media:${pinnedMedia.id}`, true],
      ["canvas:" + CANVAS, false],
    ]);
    const menu = props.filter!.items;
    const project = choice(menu, "project");
    expect(project.tip).toBe("/Users/me/app");
    expect(renderToStaticMarkup(project.trailing)).toContain("app");
    expect(renderToStaticMarkup(choice(menu, "provider").trailing)).toContain("Claude");
    expect(project.submenu!.map((i) => ("label" in i ? i.label : i.kind))).toEqual(["Tutti i progetti", "separator", "app", "site", "Senza progetto"]);
    choice(project.submenu!, "all").onSelect!();
    expect(JSON.parse(memory.getItem("cadrega.view.artifacts:t8")!)).toMatchObject({ project: null, provider: "claude" });
    choice(menu, "reset").onSelect!();
    expect(JSON.parse(memory.getItem("cadrega.view.artifacts:t8")!)).toMatchObject({ project: null, provider: null, pinned: false, scope: ALL_ARTIFACTS });
  });
});

describe("the tiles", () => {
  const client = fakeClient();
  const render = (node: unknown) => renderToStaticMarkup(node as ReactElement);
  it("a canvas is a deck: the front board straight, two behind, its preview where there is one, no count on it", () => {
    renderToStaticMarkup(createElement(ArtifactsView, { client, mode: "panel", conversationId: "chat-1", viewKey: "t1", onOpenChat: () => {} }));
    const props = given.props.at(-1)!;
    const html = render(props.thumb(canvasItem(canvasSummary()) as never, { size: 200 }));
    expect(html).toContain('class="ar-stack "');
    expect(html.match(/class="ar-card /g)).toHaveLength(3);
    expect(html).toContain("ar-card is-front");
    expect(html).toContain("ar-card is-back is-back-1");
    expect(html).toContain("ar-card is-back is-back-2");
    expect(html).toContain(`/canvas/${CANVAS}/previews/b1.r4.jpg?key=key&amp;board=b1`);
    // The board with no preview yet is a sketch at its proportions.
    expect(html).toContain("ar-sketch-frame");
    // Its size lives in the caption only («Mostra metadati»), never on the picture.
    expect(html).not.toContain("ar-count");
    expect(html).not.toContain("9 tav");
    const one = render(props.thumb(canvasItem(canvasSummary({ cover: [canvasSummary().cover[0]!], pages: 1, boards: 1 })) as never, { size: 200 }));
    expect(one).toContain("ar-card is-back is-edge");
    expect(one).not.toContain("tav");
    const empty = render(props.thumb(canvasItem(canvasSummary({ cover: [], boards: 0, pages: 1 })) as never, { size: 200 }));
    expect(empty).toContain("ar-stack is-empty");
  });
  it("a page is an HTML sheet: title, colour dot, its opening lines, and no canvas element", () => {
    renderToStaticMarkup(createElement(ArtifactsView, { client, mode: "panel", conversationId: "chat-1", viewKey: "t2", onOpenChat: () => {} }));
    const html = render(given.props.at(-1)!.thumb(pageItem(pageSummary()) as never, { size: 200 }));
    expect(html).toContain("ar-sheet-dot is-green");
    expect(html).toContain("Piano di lancio");
    expect(html).toContain('class="ar-line is-heading"');
    expect(html).toContain('<span class="ar-mark">•</span>');
    expect(html).toContain('<span class="ar-mark">1.</span>');
    expect(html).toContain("ar-tick is-checked");
    expect(html).not.toContain("<canvas");
  });
  it("a widget is its still", () => {
    renderToStaticMarkup(createElement(ArtifactsView, { client, mode: "panel", conversationId: "chat-1", viewKey: "t3", onOpenChat: () => {} }));
    const html = render(given.props.at(-1)!.thumb(widgetArtifactItem(entry(1)) as never, { size: 200 }));
    expect(html).toContain('class="wg-still"');
  });
  it("captions say the kind, its size and when", () => {
    expect(artifactCaption(canvasItem(canvasSummary())).secondary).toMatch(/^Canvas · 2 pag · 9 tav · /);
    expect(artifactCaption(pageItem(pageSummary())).secondary).toMatch(/^Pagina · 14 blocchi · /);
  });
});

describe("the gallery the view gives", () => {
  it("segments with their counts, the filter's sections, and every tile dragging out its reference", () => {
    const client = fakeClient();
    canvasList(client).list.set([canvasSummary()]);
    spazioStore(client).pages.set([pageSummary()]);
    renderToStaticMarkup(createElement(ArtifactsView, { client, mode: "panel", conversationId: "chat-1", viewKey: "t4", onOpenChat: () => {} }));
    const props = given.props.at(-1)! as unknown as GalleryProps<ReturnType<typeof canvasItem>>;
    expect(props.title).toBe("Artefatti");
    expect(props.empty).toMatchObject({
      icon: "artifacts",
      title: "Ancora nessun artefatto",
      filtered: "Nessun artefatto qui",
      text: expect.stringContaining("Orchestra e dei Bot"),
    });
    expect(props.segments!.options.map((o) => [o.label, o.count])).toEqual([
      ["Tutti", 3],
      ["Canvas", 1],
      ["Pagine", 1],
      ["Widget", 2],
    ]);
    expect(props.items!.map((i) => i.id)).toEqual(["page:pg_1", "canvas:" + CANVAS, "widget:chat-1:i1"]);
    const labels = props.filter!.items.map((i) => ("label" in i ? i.label : i.kind));
    expect(labels).toEqual(["Tutte le chat", "Questa chat", "separator", "Solo fissati", "Progetto", "Provider", "separator", "Mostra tavole widget in Tutti"]);
    expect(props.filter!.active).toBe(false);
    expect(choice(props.filter!.items, "pinned").checked).toBe(false);
    // Every tile drags its pointer: the canvas, the page, the widget, never their contents.
    const [pageTile, canvasTile, widgetTile] = props.items!;
    expect(props.drag!(canvasTile!)!.ref).toEqual({ kind: "canvas", id: CANVAS, title: "Onboarding", pages: 2, boards: 9 });
    expect(props.drag!(pageTile!)!.ref).toEqual({ kind: "page", id: "pg_1", title: "Piano di lancio", project: "/Users/me/site", color: "green" });
    expect(props.drag!(widgetTile!)!.ref).toEqual({ kind: "widget", conversationId: "chat-1", itemId: "i1", title: "Widget 1", sha256: sha(1), visualKind: "widget", width: 720 });
    expect(canvasReference(canvasSummary())).toEqual(props.drag!(canvasTile!)!.ref);
    expect(pageReference(pageSummary())).toEqual(props.drag!(pageTile!)!.ref);
    expect(widgetReference(entry(1))).toEqual(props.drag!(widgetTile!)!.ref);
    // Actions: ONE list per kind (artifactActions.ts), in groups.
    expect(props.actions!(canvasTile!).map((a) => [a.label, !!a.primary, a.group])).toEqual([
      ["Apri nel canvas", true, "open"],
      ["Esplora", false, "open"],
      ["Fissa", false, "keep"],
      ["Allega alla chat", false, "chat"],
      ["Vai alla chat", true, "chat"],
      ["Duplica", false, "file"],
      ["Esporta zip", false, "file"],
      ["Elimina", false, "danger"],
    ]);
    expect(props.actions!(pageTile!).map((a) => a.label)).toEqual(["Apri pagina", "Fissa", "Allega alla chat", "Scarica in formato Markdown", "Elimina"]);
    props.actions!(pageTile!)[0]!.onSelect();
    expect(opened.calls.at(-1)).toEqual([client, pageReference(pageSummary()), "chat-1"]);
  });
  it("in a window serving another Computer: no «Allega alla chat» (its core refuses artifacts from here)", () => {
    const client = fakeClient();
    canvasList(client).list.set([canvasSummary()]);
    spazioStore(client).pages.set([pageSummary()]);
    vi.stubGlobal("window", { cadregaDesktop: { computer: "Mac mini" } });
    try {
      renderToStaticMarkup(createElement(ArtifactsView, { client, mode: "panel", conversationId: "chat-1", viewKey: "t7", onOpenChat: () => {} }));
    } finally {
      vi.unstubAllGlobals();
    }
    const props = given.props.at(-1)! as unknown as GalleryProps<ReturnType<typeof canvasItem>>;
    for (const item of props.items!) expect(props.actions!(item).map((a) => a.label)).not.toContain("Allega alla chat");
  });
  it("a board widget comes back in «Tutti» with its toggle", () => {
    const client = fakeClient();
    canvasList(client).list.set([]);
    spazioStore(client).pages.set([pageSummary()]);
    memory.setItem("cadrega.view.artifacts:t5", JSON.stringify({ boards: true }));
    renderToStaticMarkup(createElement(ArtifactsView, { client, mode: "panel", conversationId: "chat-1", viewKey: "t5", onOpenChat: () => {} }));
    const props = given.props.at(-1)!;
    expect((props.items as unknown as { id: string }[]).map((i) => i.id)).toContain("widget:chat-1:i7");
    expect(props.filter!.active).toBe(true);
  });
});

describe("a canvas opened as its album, in the same gallery", () => {
  const detail = (): CanvasArtifactDetail =>
    ({
      id: CANVAS,
      config: {
        v: 3,
        title: "Onboarding",
        pages: [
          { id: "p1", name: "Mobile" },
          { id: "p2", name: "Desktop" },
        ],
        boards: {
          b3: { x: 0, y: 0, w: 1280, h: 800, page: "p2", title: "Settings" },
          b2: { x: 500, y: 0, w: 390, h: 844, page: "p1", title: "Home" },
          b1: { x: 0, y: 0, w: 390, h: 844, page: "p1", title: "Login" },
        },
        order: ["b1", "b2", "b3"],
        notes: {},
        shapes: {},
        attachments: {},
        designSystems: [],
      },
      ui: { views: {} },
      pinned: false,
      origin: "agent",
      createdAt: 1,
      updatedAt: 2,
      revision: 4,
      assets: {},
      path: "/tmp/x",
    }) as never;

  it("its boards in page order then the canvas's own, at their own sizes", () => {
    const boards = albumBoards(detail());
    expect(boards.map((b) => [b.board, b.page, b.width, b.height])).toEqual([
      ["b1", "p1", 390, 844],
      ["b2", "p1", 390, 844],
      ["b3", "p2", 1280, 800],
    ]);
  });
  it("clicking a canvas drills in; the album has back, «Apri nel canvas», a segment per page, boards dragging as board references; back returns", () => {
    const client = fakeClient();
    canvasList(client).list.set([canvasSummary()]);
    spazioStore(client).pages.set([pageSummary()]);
    const view = () => createElement(ArtifactsView, { client, mode: "panel", conversationId: "chat-1", viewKey: "t6", onOpenChat: () => {} });
    renderToStaticMarkup(view());
    const grid = given.props.at(-1)! as unknown as GalleryProps<ReturnType<typeof canvasItem>>;
    const tile = grid.items!.find((i) => i.kind === "canvas")!;
    // A canvas does not fly into a picture: it opens its album.
    expect(grid.onOpenItem!(tile)).toBe(true);
    expect(grid.onOpenItem!(grid.items!.find((i) => i.kind === "widget")!)).toBe(false);
    expect(JSON.parse(memory.getItem("cadrega.view.artifacts:t6")!).album).toBe(CANVAS);
    album.detail = detail();
    renderToStaticMarkup(view());
    const props = given.props.at(-1)! as unknown as GalleryProps<ReturnType<typeof albumBoards>[number]>;
    expect(props.title).toBe("Onboarding");
    expect(props.empty.icon).toBe("codexCanvas");
    expect(props.keep).toBe(`artifacts:t6:album:${CANVAS}`);
    expect(props.onBack?.label).toBe("Tutti gli artefatti");
    expect(props.primaryAction?.label).toBe("Apri nel canvas");
    expect(props.segments!.options.map((o) => [o.label, o.count])).toEqual([
      ["Tutte", 3],
      ["Mobile", 2],
      ["Desktop", 1],
    ]);
    expect(props.items!.map((b) => [b.title, b.width, b.height])).toEqual([
      ["Login", 390, 844],
      ["Home", 390, 844],
      ["Settings", 1280, 800],
    ]);
    expect(props.drag!(props.items![2]!)!.ref).toEqual({ kind: "canvas", id: CANVAS, title: "Onboarding", pages: 2, boards: 3, pageId: "p2", boardId: "b3", boardTitle: "Settings" });
    expect(props.detail?.zoom).toBe(true);
    props.primaryAction!.onSelect();
    expect(opened.calls.at(-1)).toEqual([client, { kind: "canvas", id: CANVAS, title: "Onboarding" }, "chat-1"]);
    props.actions!(props.items![2]!)[0]!.onSelect();
    expect(opened.calls.at(-1)).toEqual([client, { kind: "canvas", id: CANVAS, title: "Onboarding", pageId: "p2" }, "chat-1"]);
    expect(renderToStaticMarkup(props.thumb(props.items![1]!, { size: 200 }) as ReactElement)).toContain("ar-sketch-frame");
    props.onBack!.onSelect();
    expect(JSON.parse(memory.getItem("cadrega.view.artifacts:t6")!).album).toBeNull();
    given.props = [];
    renderToStaticMarkup(view());
    expect(given.props.at(-1)!.title).toBe("Artefatti");
  });
});

describe("the independent reading of round two (findings 3, 8, and a widget known only by its pin)", () => {
  it("«Senza progetto» follows the projects, «Senza chat» the chats: each its own", () => {
    const client = fakeClient();
    // Every canvas and page has a project; none was made in a chat.
    canvasList(client).list.set([canvasSummary({ conversationId: undefined })]);
    spazioStore(client).pages.set([pageSummary()]);
    widgetsNow.entries = [];
    renderToStaticMarkup(createElement(ArtifactsView, { client, mode: "panel", conversationId: "chat-1", viewKey: "t9", onOpenChat: () => {} }));
    const props = given.props.at(-1)!;
    const labels = (key: string) => choice(props.filter!.items, key).submenu!.map((i) => ("label" in i ? i.label : i.kind));
    expect(labels("project")).not.toContain("Senza progetto");
    expect(labels("provider")).toContain("Senza chat");
  });
  it("a project scope kept by an earlier build becomes the Progetto filter; a Progetto chosen wins; never both", () => {
    const client = fakeClient();
    canvasList(client).list.set([canvasSummary()]);
    spazioStore(client).pages.set([pageSummary()]);
    memory.setItem("cadrega.view.artifacts:t10", JSON.stringify({ scope: { cwd: "/Users/me/app", label: "app" } }));
    renderToStaticMarkup(createElement(ArtifactsView, { client, mode: "panel", conversationId: "chat-1", viewKey: "t10", onOpenChat: () => {} }));
    let props = given.props.at(-1)!;
    expect(choice(props.filter!.items, "project").tip).toBe("/Users/me/app");
    expect(props.filter!.active).toBe(true);
    expect(JSON.parse(memory.getItem("cadrega.view.artifacts:t10")!)).toMatchObject({ scope: ALL_ARTIFACTS, project: "/Users/me/app" });
    memory.setItem("cadrega.view.artifacts:t11", JSON.stringify({ scope: { cwd: "/Users/me/app", label: "app" }, project: "/Users/me/site" }));
    renderToStaticMarkup(createElement(ArtifactsView, { client, mode: "panel", conversationId: "chat-1", viewKey: "t11", onOpenChat: () => {} }));
    props = given.props.at(-1)!;
    expect(choice(props.filter!.items, "project").tip).toBe("/Users/me/site");
    expect((props.items as unknown as { id: string }[]).map((i) => i.id)).toEqual(["page:pg_1"]);
  });
  it("«Apri dal vivo» on a widget known only by its pin opens it by its page among its own chat's widgets", () => {
    const client = fakeClient();
    const pinned = { kind: "widget" as const, conversationId: "chat-2", itemId: "old-9", title: "Vecchio grafico", sha256: sha(9), visualKind: "widget" as const, width: 640 };
    artifactPins(client).pins.set([{ ref: pinned, pinnedAt: 5 }]);
    canvasList(client).list.set([]);
    spazioStore(client).pages.set([pageSummary()]);
    live.opened = [];
    renderToStaticMarkup(createElement(ArtifactsView, { client, mode: "panel", conversationId: "chat-1", viewKey: "t12", onOpenChat: () => {}, live: false }));
    const props = given.props.at(-1)! as unknown as GalleryProps<ReturnType<typeof widgetArtifactItem>>;
    const item = props.items!.find((i) => i.id === "widget:chat-2:old-9")!;
    const action = props.detail!.actions!(item).find((a) => a.id === "live")!;
    action.onSelect();
    expect(live.opened.at(-1)).toMatchObject({ conversationId: "chat-2", itemId: "old-9", list: { conversationId: "chat-2" }, visual: { kind: "widget", sha256: sha(9), width: 640 } });
    // One read from the grid's own pages goes on through what the grid holds.
    const read = props.items!.find((i) => i.id === "widget:chat-1:i1")!;
    props.detail!.actions!(read).find((a) => a.id === "live")!.onSelect();
    expect(live.opened.at(-1)).not.toHaveProperty("visual");
  });
});

describe("MediaPinThumb (pinned images and videos)", () => {
  it("recognizes videos by mimeType or video filename extension", () => {
    expect(isVideoMedia({ name: "clip.mp4", mimeType: "video/mp4" })).toBe(true);
    expect(isVideoMedia({ name: "clip.webm", mimeType: "video/webm" })).toBe(true);
    expect(isVideoMedia({ name: "clip.mp4" })).toBe(true);
    expect(isVideoMedia({ name: "clip.mov" })).toBe(true);
    expect(isVideoMedia({ name: "foto.png", mimeType: "image/png" })).toBe(false);
    expect(isVideoMedia({ name: "foto.png" })).toBe(false);
  });

  it("renders a <video> player (not <img> or Non disponibile) for pinned videos in grid and detail", () => {
    const baseClient = fakeClient();
    const client = { transport: { attachmentURL: (id: string) => `/attachments/${id}?token=t` } } as never;
    const video = { kind: "media" as const, id: "0b9c4a3e-5d6f-4a1b-8c2d-3e4f5a6b7c8d", name: "demo.mp4", mimeType: "video/mp4" };
    const tileHtml = renderToStaticMarkup(createElement(MediaPinThumb, { client, media: video }));
    expect(tileHtml).toContain("<video");
    expect(tileHtml).toContain('class="ar-video-tile"');
    expect(tileHtml).toContain("ar-video-play");
    expect(tileHtml).not.toContain("<img");
    expect(tileHtml).not.toContain("Non disponibile");

    const detailHtml = renderToStaticMarkup(createElement(MediaPinThumb, { client, media: video, large: true }));
    expect(detailHtml).toContain("<video");
    expect(detailHtml).toContain("controls");
    expect(detailHtml).toContain('class="ar-media-large ar-media-video"');
    expect(detailHtml).not.toContain("<img");
    expect(detailHtml).not.toContain("Non disponibile");

    const image = { kind: "media" as const, id: "1b9c4a3e-5d6f-4a1b-8c2d-3e4f5a6b7c8d", name: "shot.png", mimeType: "image/png" };
    const imageHtml = renderToStaticMarkup(createElement(MediaPinThumb, { client, media: image }));
    expect(imageHtml).toContain("<img");
    expect(imageHtml).not.toContain("<video");

    const unavailableHtml = renderToStaticMarkup(createElement(MediaPinThumb, { client: baseClient, media: video }));
    expect(unavailableHtml).toContain("Non disponibile");
  });
});


it("scrolling an album asks only for new boards and a revision refreshes them", async () => {
  const client = fakeClient();
  const request = vi.fn(async () => ({}));
  Object.assign(client, { request });
  await Promise.all([
    warmPreviews(client, CANVAS, ["a", "b"], 1),
    warmPreviews(client, CANVAS, ["b", "c"], 1),
  ]);
  await warmPreviews(client, CANVAS, ["a", "c"], 1);
  await warmPreviews(client, CANVAS, ["b"], 2);
  expect(request.mock.calls).toEqual([["a", "b"], ["c"], ["b"]].map((boards) => [
    { method: "canvas.previews", id: CANVAS, boards, urgent: false },
  ]));
});
