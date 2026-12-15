import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import type { ArtifactReference, CanvasArtifactSummary, ChatMedia, SpazioPageSummary, WidgetEntry } from "@cadrega/contracts";
import type { GalleryProps } from "../gallery/types";

/**
 * Artefatti v3, round two: pins for every kind against the core's `artifacts.pins` / `artifacts.pin`
 * and its push; ONE list of actions per kind for the right-click menu, the capsule and «⋯» (the
 * Artefatti view, the album, the Media and Widget tabs); the artifacts attached to a message drawn
 * as tiles with the shape of the thing; their thumbs asked in view, a few at a time.
 */
vi.hoisted(() => {
  const map = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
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
const media = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock("../media/chatMedia", async (importOriginal) => ({ ...(await importOriginal<typeof import("../media/chatMedia")>()), useChatMedia: () => media.list }));
vi.mock("../widgets/widgetData", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../widgets/widgetData")>()),
  useAssetKey: () => "key",
  useWidgetFreshness: () => "",
  useWidgetPages: () => ({ entries: widgets.list, loading: false, done: true, next: undefined, more: () => {} }),
}));
const widgets = vi.hoisted(() => ({ list: [] as unknown[] }));

const { ArtifactPins, artifactPins, pinnable } = await import("../artifacts/pins");
const { canvasActions, pageActions, widgetItemActions, mediaItemActions, boardActions, entryOfReference, widgetHtmlURL } = await import("../artifacts/artifactActions");
const { actionRows } = await import("../gallery/types");
const { MediaTab, mediaReference } = await import("../media/MediaTab");
const { WidgetsTab, widgetReference } = await import("../widgets/WidgetsTab");
const { ArtifactTile, tileAspect, TILE_ASPECT_MAX } = await import("../ArtifactTile");
const { ArtifactThumbs, artifactThumbs, thumbSrc, THUMB_CONCURRENCY, THUMB_RETRY_MS, THUMB_RETRIES } = await import("../artifacts/thumbs");

const CANVAS = "4f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f";
const sha = (n: number) => n.toString(16).padStart(64, "0");
const widgetRef: ArtifactReference = { kind: "widget", conversationId: "chat-1", itemId: "i1", title: "Vendite", sha256: sha(1), visualKind: "widget", width: 720 };
const mediaRef: ArtifactReference = { kind: "media", id: "0b9c4a3e-5d6f-4a1b-8c2d-3e4f5a6b7c8d", name: "screen.png", conversationId: "chat-1", mimeType: "image/png" };
const canvasRef: ArtifactReference = { kind: "canvas", id: CANVAS, title: "Onboarding", pages: 2, boards: 9 };
const boardRef: ArtifactReference = { ...canvasRef, pageId: "p1", boardId: "b1", boardTitle: "Login" };
const pageRef: ArtifactReference = { kind: "page", id: "pg_1", title: "Piano" };

/** A core that answers what is asked and keeps the commands it got; `push` sends a push. */
function fakeCore(answer: (command: Record<string, unknown>) => unknown = () => ({})) {
  const pushes = new Set<(push: unknown) => void>();
  const sent: Record<string, unknown>[] = [];
  const client = {
    request: vi.fn(async (command: Record<string, unknown>) => {
      sent.push(command);
      const out = answer(command);
      if (out instanceof Error) throw out;
      return out;
    }),
    error: new Cell<string | null>(null),
    conversations: new Cell([]),
    pushes,
    transport: {
      attachmentURL: (id: string) => `/attachments/${id}?token=t`,
      // The core's export roads (packages/client: canvasExportURL, pageExportURL).
      canvasExportURL: (id: string) => `/canvas/${id}/export.zip?token=t`,
      pageExportURL: (id: string) => `/spazio/${id}/export.md?token=t`,
      canvasPreviewURL: (id: string, file: string, key: string, board?: string) => `/canvas/${id}/previews/${file}?key=${key}${board ? `&board=${board}` : ""}`,
      canvasPosterURL: (id: string, file: string, key: string) => `/canvas/${id}/posters/${file}?key=${key}`,
      widgetURL: (path: string, key: string) => `/widgets/${path}?key=${key}`,
    },
  };
  return { client: client as never, sent, error: client.error, push: (p: unknown) => pushes.forEach((l) => l(p)) };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  given.props = [];
  media.list = [];
  widgets.list = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("pins, against the core's artifacts.pins and its push", () => {
  it("reads the pinned widgets and media, and follows the push", async () => {
    const core = fakeCore((c) => (c.method === "artifacts.pins" ? { pins: [{ ref: widgetRef, pinnedAt: 5 }, { ref: canvasRef, pinnedAt: 6 }, { ref: { kind: "nope" }, pinnedAt: 7 }] } : {}));
    const pins = new ArtifactPins(core.client);
    expect(pins.pins.get()).toBeNull();
    await pins.load();
    // Canvases and pages keep their own `pinned`: only widgets and media are pins by reference.
    expect(pins.pins.get()).toEqual([{ ref: widgetRef, pinnedAt: 5 }]);
    core.push({ type: "artifacts", kind: "pins", pins: [{ ref: mediaRef, pinnedAt: 9 }] });
    expect(pins.pins.get()).toEqual([{ ref: mediaRef, pinnedAt: 9 }]);
    expect([...pins.keys()]).toEqual([`media:${mediaRef.id}`]);
  });
  it("pins and unpins every kind with ONE command; a widget or a media shows at once", async () => {
    const core = fakeCore((c) => (c.method === "artifacts.pin" ? { pinned: c.pinned } : { pins: [] }));
    const pins = new ArtifactPins(core.client);
    await pins.load();
    for (const ref of [canvasRef, pageRef, widgetRef, mediaRef]) {
      const done = pins.pin(ref, true);
      if (ref.kind === "widget" || ref.kind === "media") expect(pins.keys().has(ref.kind === "widget" ? `widget:chat-1:i1` : `media:${ref.id}`)).toBe(true);
      expect(await done).toBe(true);
    }
    expect(core.sent.filter((c) => c.method === "artifacts.pin")).toEqual([
      { method: "artifacts.pin", ref: canvasRef, pinned: true },
      { method: "artifacts.pin", ref: pageRef, pinned: true },
      { method: "artifacts.pin", ref: widgetRef, pinned: true },
      { method: "artifacts.pin", ref: mediaRef, pinned: true },
    ]);
    // A canvas or a page is shown pinned by its own list, read again on the core's push.
    expect(pins.pins.get()!.map((p) => p.ref.kind)).toEqual(["media", "widget"]);
    await pins.pin(widgetRef, false);
    expect(pins.pins.get()!.map((p) => p.ref.kind)).toEqual(["media"]);
  });
  it("refused: taken back, and the core's own words said as they are", async () => {
    const core = fakeCore((c) => (c.method === "artifacts.pin" ? new Error("Questo widget non esiste più.") : { pins: [] }));
    const pins = new ArtifactPins(core.client);
    await pins.load();
    expect(await pins.pin(widgetRef, true)).toBe(false);
    expect(pins.pins.get()).toEqual([]);
    expect(core.error.get()).toBe("Questo widget non esiste più.");
  });
  it("a refusal takes back only its own pin, on what the list is now (a push meanwhile stays)", async () => {
    let refuse!: (e: Error) => void;
    const core = fakeCore((c) => (c.method === "artifacts.pins" ? { pins: [] } : {}));
    (core.client as unknown as { request: unknown }).request = vi.fn((c: Record<string, unknown>) =>
      c.method === "artifacts.pin" ? new Promise((_, reject) => (refuse = reject)) : Promise.resolve({ pins: [] }),
    );
    const pins = new ArtifactPins(core.client);
    await pins.load();
    const done = pins.pin(widgetRef, true);
    expect(pins.keys().has("widget:chat-1:i1")).toBe(true);
    // Another window pins a media meanwhile: the push carries both.
    core.push({ type: "artifacts", kind: "pins", pins: [{ ref: widgetRef, pinnedAt: 3 }, { ref: mediaRef, pinnedAt: 2 }] });
    refuse(new Error("Questo widget non esiste più."));
    await done;
    expect(pins.pins.get()).toEqual([{ ref: mediaRef, pinnedAt: 2 }]);
  });
  it("an unpin refused puts the pin back where it was; nothing read yet is never left on loading", async () => {
    const core = fakeCore((c) => (c.method === "artifacts.pin" ? new Error("no") : { pins: [{ ref: mediaRef, pinnedAt: 9 }, { ref: widgetRef, pinnedAt: 5 }] }));
    const pins = new ArtifactPins(core.client);
    await pins.load();
    await pins.pin(mediaRef, false);
    expect(pins.pins.get()!.map((p) => p.pinnedAt)).toEqual([9, 5]);
    const fresh = new ArtifactPins(fakeCore(() => new Error("no")).client);
    await fresh.pin(widgetRef, true);
    expect(fresh.pins.get()).toEqual([]);
  });
  it("a read never overwrites a newer push, and a reset during a read reads again", async () => {
    const answers: ((v: unknown) => void)[] = [];
    const core = fakeCore();
    (core.client as unknown as { request: unknown }).request = vi.fn(() => new Promise((r) => answers.push(r)));
    const pins = new ArtifactPins(core.client);
    const first = pins.load();
    core.push({ type: "artifacts", kind: "pins", pins: [{ ref: mediaRef, pinnedAt: 7 }] });
    core.push({ type: "reset" });
    answers[0]!({ pins: [] });
    await first;
    // The older answer was not taken; the reset's read was made after it.
    expect(pins.pins.get()).toEqual([{ ref: mediaRef, pinnedAt: 7 }]);
    expect(answers).toHaveLength(2);
    answers[1]!({ pins: [{ ref: widgetRef, pinnedAt: 8 }] });
    await flush();
    expect(pins.pins.get()).toEqual([{ ref: widgetRef, pinnedAt: 8 }]);
  });
  it("never past the core's MAX_ARTIFACT_PINS at once on screen", async () => {
    const { MAX_ARTIFACT_PINS } = await import("@cadrega/contracts");
    const many = Array.from({ length: MAX_ARTIFACT_PINS }, (_, i) => ({ ref: { kind: "media", id: `m${i}`, name: `m${i}.png` }, pinnedAt: i }));
    const core = fakeCore((c) => (c.method === "artifacts.pins" ? { pins: many } : new Error("Troppi fissati.")));
    const pins = new ArtifactPins(core.client);
    await pins.load();
    await pins.pin(widgetRef, true);
    expect(pins.pins.get()).toHaveLength(MAX_ARTIFACT_PINS);
    expect(pins.keys().has("widget:chat-1:i1")).toBe(false);
  });
  it("never a board alone, nor from a page or window serving another Computer", async () => {
    expect(pinnable(boardRef)).toBe(false);
    expect(pinnable(canvasRef)).toBe(true);
    const core = fakeCore(() => ({ pins: [] }));
    const pins = new ArtifactPins(core.client);
    expect(await pins.pin(boardRef, true)).toBe(false);
    vi.stubGlobal("window", { cadregaDesktop: { computer: "Mac mini" } });
    expect(await pins.pin(widgetRef, true)).toBe(false);
    expect(core.sent.some((c) => c.method === "artifacts.pin")).toBe(false);
  });
  it("a core without pins yet: nothing pinned, no error", async () => {
    const core = fakeCore(() => new Error("unknown method"));
    const pins = new ArtifactPins(core.client);
    await pins.load();
    expect(pins.pins.get()).toEqual([]);
    expect(core.error.get()).toBeNull();
  });
});

const canvas = { id: CANVAS, title: "Onboarding", pages: 2, boards: 9, notes: 0, pinned: false, origin: "agent", createdAt: 1, updatedAt: 2, revision: 1, conversationId: "chat-1", cover: [] } as CanvasArtifactSummary;
const page = { id: "pg_1", title: "Piano", createdAt: 1, updatedAt: 2, updatedBy: { kind: "user" }, revision: 1, blocks: 3, preview: [], conversationId: "chat-1" } as SpazioPageSummary;
const shape = (actions: { label: string; group?: string; primary?: boolean }[]) => actions.map((a) => `${a.group}:${a.label}${a.primary ? "*" : ""}`);

describe("ONE list of actions per kind", () => {
  const ctx = (core: ReturnType<typeof fakeCore>, over = {}) => ({ client: core.client, onOpenChat: vi.fn(), onAttach: vi.fn(), pins: artifactPins(core.client), pinned: false, onExplore: vi.fn(), ask: vi.fn(), assetKey: "key", ...over });
  it("a canvas: open, explore, pin, attach, its chat, duplicate, zip, delete", () => {
    const core = fakeCore();
    expect(shape(canvasActions(canvas, canvasRef, ctx(core)))).toEqual([
      "open:Apri nel canvas*",
      "open:Esplora",
      "keep:Fissa",
      "chat:Allega alla chat",
      "chat:Vai alla chat*",
      "file:Duplica",
      "file:Esporta zip",
      "danger:Elimina",
    ]);
    expect(shape(canvasActions(canvas, canvasRef, ctx(core, { pinned: true, onAttach: undefined, ask: undefined })))).toEqual([
      "open:Apri nel canvas*",
      "open:Esplora",
      "keep:Togli dai fissati",
      "chat:Vai alla chat*",
      "file:Duplica",
      "file:Esporta zip",
    ]);
  });
  it("a canvas's «Elimina» asks first, with the canvas app's words, and deletes only once confirmed; «Duplica» is the core's", async () => {
    const core = fakeCore();
    const c = ctx(core);
    const list = canvasActions(canvas, canvasRef, c);
    list.find((a) => a.id === "delete")!.onSelect();
    expect(core.sent.some((s) => s.method === "canvas.delete")).toBe(false);
    const asked = c.ask.mock.calls[0]![0];
    expect(asked).toMatchObject({ title: "Elimina artefatto", body: "Eliminare “Onboarding” con le sue pagine e sorgenti? Gli altri artefatti non verranno modificati.", action: "Elimina" });
    await asked.onConfirm();
    expect(core.sent.at(-1)).toEqual({ method: "canvas.delete", id: CANVAS });
    list.find((a) => a.id === "duplicate")!.onSelect();
    expect(core.sent.at(-1)).toEqual({ method: "canvas.duplicate", id: CANVAS });
  });
  it("a page: open, pin, attach, its chat, Markdown, Spazio's «Elimina» to the Cestino", () => {
    const core = fakeCore();
    expect(shape(pageActions(page, pageRef, ctx(core)))).toEqual(["open:Apri pagina*", "keep:Fissa", "chat:Allega alla chat", "chat:Vai alla chat*", "file:Scarica in formato Markdown", "danger:Elimina"]);
    pageActions(page, pageRef, ctx(core)).find((a) => a.id === "trash")!.onSelect();
    expect(core.sent.at(-1)).toEqual({ method: "spazio.trash", id: "pg_1" });
  });
  it("a widget: what the Widget panel offered, pin, attach, its HTML", () => {
    const core = fakeCore();
    const entry = entryOfReference(widgetRef as Extract<ArtifactReference, { kind: "widget" }>);
    expect(shape(widgetItemActions(entry, widgetRef, ctx(core)))).toEqual(["open:Apri nel canvas*", "keep:Fissa", "chat:Vai alla chat*", "chat:Allega alla chat", "file:Scarica HTML"]);
  });
  it("a widget known only by its pin: «Apri nel canvas» and «Vai alla chat» work from its reference", async () => {
    const core = fakeCore((c) => (c.method === "visual.toCanvas" ? { artifactId: CANVAS, board: "b9" } : {}));
    const entry = entryOfReference(widgetRef as Extract<ArtifactReference, { kind: "widget" }>);
    widgetItemActions(entry, widgetRef, ctx(core)).find((a) => a.id === "canvas")!.onSelect();
    await flush();
    // The widget's page put on its chat's canvas by its hash, as the Widget panel does.
    expect(core.sent.find((c) => c.method === "visual.toCanvas")).toEqual({ method: "visual.toCanvas", conversationId: "chat-1", sha256: sha(1), title: "Vendite" });
  });
  it("a media: pin, attach, its chat, Scarica (the Media tab's road)", () => {
    const core = fakeCore();
    expect(shape(mediaItemActions({ id: mediaRef.id, name: "screen.png", conversationId: "chat-1" }, mediaRef, ctx(core)))).toEqual(["keep:Fissa", "chat:Allega alla chat", "file:Scarica*", "file:Copia percorso", "go:Vai alla chat*"]);
  });
  it("a board in the album: open on its page, attach the board, its picture when it has one; no pin", () => {
    const core = fakeCore();
    expect(shape(boardActions({ canvasId: CANVAS, pageId: "p1", ref: boardRef, title: "Login", previewSrc: "/canvas/x/previews/b1.png?key=k" }, ctx(core)))).toEqual([
      "open:Apri nel canvas*",
      "chat:Allega tavola alla chat",
      "file:Scarica immagine",
    ]);
    expect(shape(boardActions({ canvasId: CANVAS, pageId: "p1", ref: boardRef, title: "Login" }, ctx(core)))).toEqual(["open:Apri nel canvas*", "chat:Allega tavola alla chat"]);
  });
  it("from a window serving another Computer: no pin, no attach, no duplicate, no zip, no delete", () => {
    vi.stubGlobal("window", { cadregaDesktop: { computer: "Mac mini" } });
    const core = fakeCore();
    expect(shape(canvasActions(canvas, canvasRef, ctx(core)))).toEqual(["open:Apri nel canvas*", "open:Esplora", "chat:Vai alla chat*"]);
  });
  it("in a menu, a hairline where the group changes", () => {
    const core = fakeCore();
    const rows = actionRows(canvasActions(canvas, canvasRef, ctx(core)));
    expect(rows.map((r) => ("label" in r ? r.label : "—"))).toEqual(["Apri nel canvas", "Esplora", "—", "Fissa", "—", "Allega alla chat", "Vai alla chat", "—", "Duplica", "Esporta zip", "—", "Elimina"]);
  });
});

describe("the files: the core's own roads, saved as Media's «Scarica» saves", () => {
  /** A page's links, clicked: what they point at and the name they save under. */
  const links = () => {
    const clicked: { href: string; download: string }[] = [];
    vi.stubGlobal("document", { createElement: () => ({ href: "", download: "", click() { clicked.push({ href: this.href, download: this.download }); } }) });
    return clicked;
  };
  const ctx = (core: ReturnType<typeof fakeCore>) => ({ client: core.client, onOpenChat: vi.fn(), pins: artifactPins(core.client), pinned: false, ask: vi.fn(), assetKey: "key" });
  it("a canvas's zip, a page's Markdown, a widget's HTML (no bridge), a board's preview", async () => {
    const clicked = links();
    // The core says yes to both exports: each asked, let go at its headers, then saved.
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => (asked.push(url), expect(init.signal).toBeDefined(), new Response("PK", { status: 200 }))));
    const core = fakeCore();
    canvasActions(canvas, canvasRef, ctx(core)).find((a) => a.id === "zip")!.onSelect();
    await flush();
    pageActions(page, pageRef, ctx(core)).find((a) => a.id === "markdown")!.onSelect();
    await flush();
    expect(asked).toEqual([`/canvas/${CANVAS}/export.zip?token=t`, "/spazio/pg_1/export.md?token=t"]);
    const entry = entryOfReference(widgetRef as Extract<ArtifactReference, { kind: "widget" }>);
    widgetItemActions(entry, widgetRef, ctx(core)).find((a) => a.id === "html")!.onSelect();
    boardActions({ canvasId: CANVAS, pageId: "p1", ref: boardRef, title: "Login", previewSrc: `/canvas/${CANVAS}/previews/b1.r2.png?key=key` }, ctx(core)).find((a) => a.id === "image")!.onSelect();
    expect(clicked).toEqual([
      { href: `/canvas/${CANVAS}/export.zip?token=t`, download: "Onboarding.zip" },
      { href: "/spazio/pg_1/export.md?token=t", download: "Piano.md" },
      { href: `/widgets/${sha(1)}.html?key=key`, download: "Vendite.html" },
      { href: `/canvas/${CANVAS}/previews/b1.r2.png?key=key`, download: "Login.png" },
    ]);
    // The widget's page read alone: no sha256 bridge argument to the transport.
    const widgetURL = vi.fn(() => "/w");
    widgetHtmlURL({ transport: { widgetURL } } as never, entry.visual, "key");
    expect(widgetURL).toHaveBeenCalledWith(`${sha(1)}.html`, "key");
  });
  it("downloads a canvas_show widget from its pinned board revision, never from /widgets", () => {
    const clicked = links();
    const core = fakeCore();
    const ref = { ...widgetRef, visualKind: "board", artifactId: CANVAS, board: "report.dc.html" } as const;
    const entry = entryOfReference(ref);
    const href = `/canvas/${CANVAS}/assets/report.dc.html?key=key&hash=${sha(1)}`;
    const canvasAssetURL = vi.fn(() => href);
    const widgetURL = vi.fn();
    const client = { transport: { canvasAssetURL, widgetURL } } as never;
    widgetItemActions(entry, ref, { ...ctx(core), client }).find((a) => a.id === "html")!.onSelect();
    expect(canvasAssetURL).toHaveBeenCalledWith(CANVAS, ref.board, "key", { hash: sha(1) });
    expect(clicked).toEqual([{ href, download: "Vendite.html" }]);
    expect(widgetHtmlURL(client, entry.visual, null)).toBeUndefined();
    expect(widgetHtmlURL(client, { ...entry.visual, board: undefined }, "key")).toBeUndefined();
    expect(widgetHtmlURL(core.client, entry.visual, "key")).toBeUndefined();
    expect(canvasAssetURL).toHaveBeenCalledTimes(1);
    expect(widgetURL).not.toHaveBeenCalled();
  });
  it("a canvas too big to export: the core's own words, and no broken download", async () => {
    const clicked = links();
    const words = "Il canvas supera i 512 MB che un'esportazione tiene.";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: words }), { status: 413, headers: { "Content-Type": "application/json" } })));
    const core = fakeCore();
    canvasActions(canvas, canvasRef, ctx(core)).find((a) => a.id === "zip")!.onSelect();
    await flush();
    await flush();
    expect(clicked).toEqual([]);
    expect(core.error.get()).toBe(words);
    // A core that does not answer: said so, nothing saved.
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    canvasActions(canvas, canvasRef, ctx(core)).find((a) => a.id === "zip")!.onSelect();
    await flush();
    await flush();
    expect(clicked).toEqual([]);
    expect(core.error.get()).toBe("L'esportazione non è riuscita: il core non risponde.");
  });
  it("from a window serving another Computer neither export is offered (the core refuses them there)", () => {
    vi.stubGlobal("window", { cadregaDesktop: { computer: "Mac mini" } });
    const core = fakeCore();
    expect(canvasActions(canvas, canvasRef, ctx(core)).map((a) => a.id)).not.toContain("zip");
    expect(pageActions(page, pageRef, ctx(core)).map((a) => a.id)).not.toContain("markdown");
  });
});

describe("the Media and Widget tabs: pinned, and the same lists", () => {
  it("the Media tab marks a pinned picture and offers pin and attach in its list", async () => {
    const core = fakeCore((c) => (c.method === "artifacts.pins" ? { pins: [{ ref: mediaRef, pinnedAt: 1 }] } : {}));
    await artifactPins(core.client).load();
    media.list = [{ id: mediaRef.id, name: "screen.png", size: 10, type: "image/png", origin: "user", action: "attached", itemId: "it", runId: "r" } satisfies ChatMedia];
    renderToStaticMarkup(createElement(MediaTab, { client: core.client, conversationId: "chat-1" }));
    const props = given.props.at(-1)! as unknown as GalleryProps<ChatMedia & { title: string }>;
    const item = props.items![0]!;
    expect(props.pinned!(item)).toBe(true);
    expect(mediaReference(item, "chat-1")).toEqual(mediaRef);
    expect(shape(props.actions!(item))).toEqual(["keep:Togli dai fissati", "chat:Allega alla chat", "file:Scarica*", "file:Copia percorso", "go:Mostra nella chat*"]);
  });
  it("the Widget tab marks a pinned widget and offers pin, attach and its HTML", async () => {
    const core = fakeCore((c) => (c.method === "artifacts.pins" ? { pins: [] } : {}));
    await artifactPins(core.client).load();
    const entry: WidgetEntry = { itemId: "i1", conversationId: "chat-1", seq: 1, createdAt: 1, visual: { kind: "widget", sha256: sha(1), width: 720, height: 480, posters: {}, title: "Vendite" }, chat: { title: "Chat", provider: "claude" } };
    widgets.list = [entry];
    renderToStaticMarkup(createElement(WidgetsTab, { client: core.client, owner: "chat-1", onOpenChat: () => {} }));
    const props = given.props.at(-1)! as unknown as GalleryProps<{ id: string; title: string; entry: WidgetEntry }>;
    const item = props.items![0]!;
    expect(props.pinned!(item)).toBe(false);
    expect(widgetReference(entry)).toMatchObject({ kind: "widget", itemId: "i1" });
    expect(shape(props.actions!(item))).toEqual(["open:Apri nel canvas*", "keep:Fissa", "chat:Vai alla chat*", "chat:Allega alla chat", "file:Scarica HTML"]);
  });
});

describe("a widget's width, as the core takes it", () => {
  it("never wider than a still is made at: Widget panel, drag, «Allega», pin", async () => {
    const { WIDGET_STILL_MAX_WIDTH, artifactReferenceSchema } = await import("@cadrega/contracts");
    const { wellFormedReference, mergeDraftArtifacts } = await import("../artifactReferences");
    const { draggedArtifact, ARTIFACT_DRAG_TYPE } = await import("../artifactDrag");
    const entry: WidgetEntry = { itemId: "i9", conversationId: "chat-1", seq: 1, createdAt: 1, visual: { kind: "widget", sha256: sha(9), width: 6000, height: 400, posters: {}, title: "Largo" }, chat: { title: "Chat", provider: "claude" } };
    const built = widgetReference(entry);
    expect(built).toMatchObject({ width: WIDGET_STILL_MAX_WIDTH });
    expect(artifactReferenceSchema.safeParse(built).success).toBe(true);
    const wide = { ...widgetRef, width: 9000 } as ArtifactReference;
    expect(wellFormedReference(wide)).toMatchObject({ width: WIDGET_STILL_MAX_WIDTH });
    expect(mergeDraftArtifacts([], [wide])[0]).toMatchObject({ width: WIDGET_STILL_MAX_WIDTH });
    // Not a width at all: left out, never sent to be refused.
    expect(wellFormedReference({ ...widgetRef, width: Number.NaN } as ArtifactReference)).not.toHaveProperty("width");
    expect(wellFormedReference(widgetRef)).toMatchObject({ width: 720 });
    // A drag carries the same clamped reference.
    const data = new Map<string, string>([[ARTIFACT_DRAG_TYPE, JSON.stringify(wide)]]);
    expect(draggedArtifact({ getData: (t: string) => data.get(t) ?? "" })).toMatchObject({ width: WIDGET_STILL_MAX_WIDTH });
    // A pin sends it clamped.
    const core = fakeCore((c) => (c.method === "artifacts.pin" ? { pinned: true } : { pins: [] }));
    const pins = new ArtifactPins(core.client);
    await pins.load();
    await pins.pin(wide, true);
    expect(core.sent.find((c) => c.method === "artifacts.pin")).toMatchObject({ ref: { width: WIDGET_STILL_MAX_WIDTH } });
  });
});

describe("an artifact attached to a message: a tile with the shape of the thing", () => {
  const tile = (core: ReturnType<typeof fakeCore>, artifact: ArtifactReference, over = {}) =>
    renderToStaticMarkup(createElement(ArtifactTile, { client: core.client, artifact, place: "composer", ...over }) as ReactElement);
  it("its own proportions and real picture, its kind's glyph in a corner; × in a draft", () => {
    const core = fakeCore();
    artifactThumbs(core.client).cell(boardRef).set({ kind: "canvas", w: 390, h: 844, url: `/canvas/${CANVAS}/previews/b1.r2.jpg` });
    const html = tile(core, boardRef, { onRemove: () => {} });
    expect(html).toContain(`aspect-ratio:${tileAspect(boardRef, { w: 390, h: 844 })}`);
    expect(html).toContain(`src="/canvas/${CANVAS}/previews/b1.r2.jpg?key=key&amp;board=b1"`);
    expect(html).toContain('class="artifact-tile-badge"');
    expect(html).toContain('data-artifact-kind="canvas"');
    expect(html).toContain('class="attachment-remove"');
    expect(html).toContain('title="Tavola: Login · Onboarding"');
  });
  it("a whole canvas is a small deck; a page a sheet with its title; a media its picture", () => {
    const core = fakeCore();
    artifactThumbs(core.client).cell(canvasRef).set({ kind: "canvas", w: 1200, h: 900, stack: [{ w: 1, h: 1, url: `/canvas/${CANVAS}/previews/a.jpg` }, { w: 1, h: 1, url: `/canvas/${CANVAS}/previews/b.jpg` }] });
    const deck = tile(core, canvasRef);
    expect(deck).toContain("artifact-tile-deck is-2");
    expect(deck.match(/artifact-tile-card is-/g)).toHaveLength(2);
    const sheet = tile(core, pageRef);
    expect(sheet).toContain("artifact-tile-sheet");
    expect(sheet).toContain("Piano");
    expect(sheet).toContain(`aspect-ratio:${760 / 1013}`);
    artifactThumbs(core.client).cell(mediaRef).set({ kind: "media", w: 512, h: 512, image: true, url: `/attachments/${mediaRef.id}` });
    expect(tile(core, mediaRef)).toContain(`src="/attachments/${mediaRef.id}?token=t"`);
  });
  it("a media is a picture, and opens the viewer, only when the core says it is an image", () => {
    const core = fakeCore();
    const video: ArtifactReference = { kind: "media", id: "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f", name: "clip.mp4", conversationId: "chat-1", mimeType: "video/mp4" };
    const open = { place: "message", onOpen: () => {} };
    // An image: its picture, and a click opens it.
    artifactThumbs(core.client).cell(mediaRef).set({ kind: "media", w: 512, h: 512, image: true, url: `/attachments/${mediaRef.id}` });
    expect(tile(core, mediaRef, open)).toMatch(/<button[^>]*aria-label="Apri media screen.png"[\s\S]*src="\/attachments\//);
    // A video (no `image`): its frame with its name, no picture asked of the attachment's road, not a button.
    artifactThumbs(core.client).cell(video).set({ kind: "media", w: 512, h: 512 });
    const clip = tile(core, video, open);
    expect(clip).not.toContain("<img");
    expect(clip).not.toContain("<button");
    expect(clip).toContain('<span class="artifact-tile-sketch-title">clip.mp4</span>');
    // While being asked: nothing drawn yet, nothing opens.
    const asking: ArtifactReference = { ...mediaRef, id: "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a" };
    expect(tile(core, asking, open)).not.toContain("<button");
    // Nothing could be asked (another Computer's page, or the asks over): its own type decides the picture, and it still does not open.
    artifactThumbs(core.client).cell(asking).set(null);
    expect(tile(core, asking, open)).toContain(`src="/attachments/${asking.id}?token=t"`);
    artifactThumbs(core.client).cell(video).set(null);
    expect(tile(core, video, open)).not.toContain("<img");
  });
  it("while its picture is being made, or with none, a quiet frame with its title", () => {
    const core = fakeCore();
    artifactThumbs(core.client).cell(widgetRef).set({ kind: "widget", w: 720, h: 480, pending: true });
    const pending = tile(core, widgetRef);
    expect(pending).toContain("data-pending");
    expect(pending).toContain('<span class="artifact-tile-sketch-title">Vendite</span>');
    expect(pending).toContain(`aspect-ratio:${720 / 480}`);
  });
  it("a sliver is never drawn: the proportions are clamped", () => {
    expect(tileAspect(widgetRef, { w: 5000, h: 100 })).toBe(TILE_ASPECT_MAX);
  });
  it("a media takes the loaded picture's own shape, not the core's 512×512 stand-in; the others the core's fallbacks", () => {
    expect(tileAspect(mediaRef, { w: 512, h: 512 })).toBe(1);
    expect(tileAspect(mediaRef, { w: 512, h: 512 }, { w: 1600, h: 1000 })).toBe(1.6);
    expect(tileAspect(widgetRef, undefined)).toBe(1.6);
    expect(tileAspect(canvasRef, undefined)).toBe(800 / 600);
    expect(tileAspect(pageRef, undefined)).toBeCloseTo(760 / 1013, 6);
  });
  it("on a sent message a click opens it; another Computer's queued row's stays read-only", () => {
    const core = fakeCore();
    expect(tile(core, pageRef, { place: "message", onOpen: () => {} })).toMatch(/<button type="button" class="artifact-tile is-page"[^>]*aria-label="Apri pagina Piano"/);
    const kept = tile(core, pageRef, { kept: true, onRemove: () => {} });
    expect(kept).not.toContain("<button");
    expect(kept).toContain("data-artifact-kept");
  });
  it("sits in the attachments' row beside the pictures, in the composer and on a sent message", async () => {
    const { readFileSync } = await import("node:fs");
    const composer = readFileSync(new URL("../Composer.tsx", import.meta.url), "utf8");
    const message = readFileSync(new URL("../UserMessage.tsx", import.meta.url), "utf8");
    expect(composer).toMatch(/<Attachments[\s\S]*?after=\{[\s\S]*?<ArtifactTile[\s\S]*?place="composer"[\s\S]*?\/>\s*\{!!draft\.chats\?\.length && \(/);
    expect(message).toMatch(/<Attachments[\s\S]*?after=\{item\.artifacts\?\.map\(\(artifact\) => \(\s*<ArtifactTile/);
  });
});

describe("thumbs: asked in view, a few at a time, again while pending", () => {
  it("never more than three at once, each reference once", async () => {
    const answers: ((v: unknown) => void)[] = [];
    const core = fakeCore();
    (core.client as unknown as { request: unknown }).request = vi.fn(() => new Promise((r) => answers.push(r)));
    const thumbs = new ArtifactThumbs(core.client);
    const refs = Array.from({ length: 5 }, (_, i): ArtifactReference => ({ kind: "page", id: `p${i}`, title: `P${i}` }));
    for (const ref of refs) thumbs.want(ref);
    thumbs.want(refs[0]!);
    expect(answers).toHaveLength(THUMB_CONCURRENCY);
    answers[0]!({ kind: "page", w: 760, h: 1013 });
    await flush();
    expect(answers).toHaveLength(4);
    expect(thumbs.cell(refs[0]!).get()).toEqual({ kind: "page", w: 760, h: 1013 });
  });
  it("a pending one is asked again after a pause, or at once on its canvas's preview push", async () => {
    vi.useFakeTimers();
    let n = 0;
    const core = fakeCore((c) => (c.method === "artifacts.thumb" ? (++n < 3 ? { kind: "canvas", w: 4, h: 3, pending: true } : { kind: "canvas", w: 4, h: 3, url: "/canvas/x/previews/a.jpg" }) : {}));
    const thumbs = new ArtifactThumbs(core.client);
    thumbs.want(canvasRef);
    await vi.advanceTimersByTimeAsync(0);
    expect(thumbs.cell(canvasRef).get()).toMatchObject({ pending: true });
    core.push({ type: "canvas", kind: "preview", artifactId: CANVAS, board: "b1", file: "a.jpg" });
    await vi.advanceTimersByTimeAsync(0);
    expect(n).toBe(2);
    await vi.advanceTimersByTimeAsync(THUMB_RETRY_MS);
    expect(n).toBe(3);
    expect(thumbs.cell(canvasRef).get()).toMatchObject({ url: "/canvas/x/previews/a.jpg" });
  });
  it("a page or a window serving another Computer asks nothing (its core refuses): the frame", async () => {
    vi.stubGlobal("window", { cadregaDesktop: { computer: "Mac mini" } });
    const core = fakeCore();
    const thumbs = new ArtifactThumbs(core.client);
    thumbs.want(pageRef);
    await flush();
    expect(core.sent).toEqual([]);
    expect(thumbs.cell(pageRef).get()).toBeNull();
  });
  it("a failed ask is not an answer: asked again after a pause, a few times, then the quiet frame", async () => {
    vi.useFakeTimers();
    const core = fakeCore(() => new Error("offline"));
    const thumbs = new ArtifactThumbs(core.client);
    thumbs.want(pageRef);
    await vi.advanceTimersByTimeAsync(0);
    // Failed once: still undefined (asked again soon), not a final «nothing».
    expect(thumbs.cell(pageRef).get()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(THUMB_RETRY_MS * (THUMB_RETRIES + 2));
    expect(core.sent.filter((c) => c.method === "artifacts.thumb")).toHaveLength(THUMB_RETRIES + 1);
    expect(thumbs.cell(pageRef).get()).toBeNull();
  });
  it("a pending one whose asks are over settles, not pending for ever; a reset asks again what failed or waited", async () => {
    vi.useFakeTimers();
    let answer: unknown = { kind: "widget", w: 720, h: 450, pending: true };
    const core = fakeCore((c) => (c.method === "artifacts.thumb" ? answer : {}));
    const thumbs = new ArtifactThumbs(core.client);
    thumbs.want(widgetRef);
    await vi.advanceTimersByTimeAsync(THUMB_RETRY_MS * (THUMB_RETRIES + 2));
    expect(thumbs.cell(widgetRef).get()).toEqual({ kind: "widget", w: 720, h: 450 });
    // Reconnected: forgotten, asked again when a tile in view wants it.
    answer = { kind: "widget", w: 720, h: 450, url: "/widgets/posters/abc.dark.jpg" };
    thumbs.cell(widgetRef).set({ kind: "widget", w: 720, h: 450, pending: true });
    core.push({ type: "reset" });
    expect(thumbs.cell(widgetRef).get()).toBeUndefined();
    thumbs.want(widgetRef);
    await vi.advanceTimersByTimeAsync(0);
    expect(thumbs.cell(widgetRef).get()).toMatchObject({ url: "/widgets/posters/abc.dark.jpg" });
  });
  it("a canvas that changes has its thumbs asked again: the canvas, its boards, the widgets that are boards of it; no other", async () => {
    const core = fakeCore((c) => (c.method === "artifacts.thumb" ? { kind: "canvas", w: 4, h: 3, url: "/canvas/x/previews/a.r1.jpg" } : {}));
    const thumbs = new ArtifactThumbs(core.client);
    const boardWidget: ArtifactReference = { ...(widgetRef as Extract<ArtifactReference, { kind: "widget" }>), itemId: "i2", visualKind: "board", artifactId: CANVAS, board: "b1" };
    for (const ref of [canvasRef, boardRef, boardWidget, widgetRef, pageRef]) thumbs.want(ref);
    await flush();
    core.push({ type: "canvas", kind: "updated", artifactId: CANVAS, revision: 2, origin: "agent" });
    expect([canvasRef, boardRef, boardWidget, widgetRef, pageRef].map((r) => thumbs.cell(r).get() === undefined)).toEqual([true, true, true, false, false]);
  });
  it("a pin announced at the same revision changes no picture: nothing asked again; the next revision is", async () => {
    const core = fakeCore((c) => (c.method === "artifacts.thumb" ? { kind: "canvas", w: 4, h: 3, url: "/canvas/x/previews/a.r1.jpg" } : {}));
    const thumbs = new ArtifactThumbs(core.client);
    thumbs.want(boardRef);
    await flush();
    core.push({ type: "canvas", kind: "updated", artifactId: CANVAS, revision: 5, origin: "agent" });
    thumbs.want(boardRef);
    await flush();
    const asked = () => core.sent.filter((c) => c.method === "artifacts.thumb").length;
    expect(asked()).toBe(2);
    // Pinned: the core's push at revision 5 again.
    core.push({ type: "canvas", kind: "updated", artifactId: CANVAS, revision: 5, origin: "ui" });
    expect(thumbs.cell(boardRef).get()).toMatchObject({ url: "/canvas/x/previews/a.r1.jpg" });
    core.push({ type: "canvas", kind: "updated", artifactId: CANVAS, revision: 6, origin: "ui" });
    expect(thumbs.cell(boardRef).get()).toBeUndefined();
  });
  it("the canvas lists read again on a pin's push, though its revision did not grow", async () => {
    vi.useFakeTimers();
    const { CanvasList } = await import("../artifacts/artifactData");
    let pinned = false;
    const core = fakeCore((c) => (c.method === "canvas.list" ? [{ id: CANVAS, title: "Onboarding", pinned, revision: 5, updatedAt: 1, createdAt: 1, pages: 1, boards: 1 }] : {}));
    const list = new CanvasList(core.client);
    await list.load();
    expect(list.list.get()![0]).toMatchObject({ pinned: false });
    pinned = true;
    core.push({ type: "canvas", kind: "updated", artifactId: CANVAS, revision: 5, origin: "ui" });
    await vi.advanceTimersByTimeAsync(200);
    expect(list.list.get()![0]).toMatchObject({ pinned: true });
  });
  it("asked in the page's appearance, kept apart for each", async () => {
    const core = fakeCore((c) => (c.method === "artifacts.thumb" ? { kind: "widget", w: 1, h: 1, url: `/widgets/posters/${c.appearance}.jpg` } : {}));
    const thumbs = new ArtifactThumbs(core.client);
    thumbs.want(widgetRef, "dark");
    thumbs.want(widgetRef, "light");
    await flush();
    expect(core.sent.filter((c) => c.method === "artifacts.thumb").map((c) => c.appearance)).toEqual(["dark", "light"]);
    expect(thumbs.cell(widgetRef, "light").get()).toMatchObject({ url: "/widgets/posters/light.jpg" });
    expect(thumbs.cell(widgetRef, "dark").get()).toMatchObject({ url: "/widgets/posters/dark.jpg" });
  });
  it("the core's path read with the page's key, by each road's own builder; nothing off the page's origin", () => {
    const core = fakeCore();
    expect(thumbSrc(core.client, "key", boardRef, `/canvas/${CANVAS}/previews/b1.png`)).toBe(`/canvas/${CANVAS}/previews/b1.png?key=key&board=b1`);
    expect(thumbSrc(core.client, "key", widgetRef, "/widgets/posters/abc.dark.jpg")).toBe("/widgets/posters/abc.dark.jpg?key=key");
    expect(thumbSrc(core.client, "key", mediaRef, `/attachments/${mediaRef.id}`)).toBe(`/attachments/${mediaRef.id}?token=t`);
    // There is no other road: any other path draws nothing.
    expect(thumbSrc(core.client, "key", pageRef, "/spazio/pg_1/shape.png")).toBeUndefined();
    expect(thumbSrc(core.client, "key", widgetRef, `/canvas/${CANVAS}/posters/still.dark.jpg`)).toBe(`/canvas/${CANVAS}/posters/still.dark.jpg?key=key`);
    expect(thumbSrc(core.client, "key", pageRef, "https://example.com/x.png")).toBeUndefined();
    expect(thumbSrc(core.client, "key", pageRef, "//example.com/x.png")).toBeUndefined();
    // What a browser reads as another host, or a road with more than its own parts: nothing.
    for (const hostile of ["/\\host/x", "/\t/host", "/attachments/\\host", `/canvas/${CANVAS}/previews/../../x.png`, `/canvas/${CANVAS}/previews/a.png?x=1`, "/attachments/a b", "/widgets/posters/../x", `/canvas/${CANVAS}/previews/a.png/x`, " /attachments/abc"])
      expect(thumbSrc(core.client, "key", mediaRef, hostile), hostile).toBeUndefined();
    expect(thumbSrc(core.client, null, boardRef, `/canvas/${CANVAS}/previews/b1.png`)).toBeUndefined();
  });
});
