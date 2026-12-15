import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import { surfaceOverlaySchema, type WidgetEntry } from "@cadrega/contracts";

// The live block is the visual block's own, which needs a window; here it is a figure that
// says which page it would load, which is what the rule is about.
vi.mock("../visual/VisualBlock", () => ({
  VisualBlock: ({ visual }: { visual: { sha256: string } }) => <figure className="visual-block" data-live-page={visual.sha256} />,
}));
// The provider's mark touches the page on import.
vi.mock("../orchestraChats", () => ({ ChatMark: ({ provider }: { provider?: string }) => <i className={`mark ${provider}`} /> }));

const { WidgetViewer, viewerWindow } = await import("./WidgetViewer");
const { joinPages, listQuery, queryKey } = await import("./widgetData");
const { holdVisualViewer, isAsked, openWidget, viewVisual, widgetViewer } = await import("./openWidget");
const { openVisual } = await import("../visual/viewer");
const { validLocate } = await import("./locate");

const sha = (n: number) => n.toString(16).padStart(64, "0");
const entry = (n: number, extra: Partial<WidgetEntry> = {}): WidgetEntry => ({
  itemId: `i${n}`,
  conversationId: "chat",
  seq: n,
  createdAt: 1_000 + n,
  visual: { kind: "widget", sha256: sha(n), width: 916, height: 400, posters: { dark: `${sha(n).slice(0, 20)}.916x400.dark.jpg`, light: `${sha(n).slice(0, 20)}.916x400.light.jpg` }, title: `Widget ${n}` },
  chat: { title: "Vendite", provider: "claude", cwd: "/p" },
  ...extra,
});
const client = () =>
  ({
    request: vi.fn().mockResolvedValue({ key: "k", widgets: [] }),
    error: new Cell(""),
    conversations: new Cell([]),
    transport: { widgetURL: (path: string, key: string) => `/widgets/${path}?key=${key}`, canvasPosterURL: (id: string, file: string, key: string) => `/canvas/${id}/posters/${file}?key=${key}` },
  }) as never;

describe("the viewer: one widget live at a time", () => {
  it("mounts only the widget in front as a live page; the others are stills in the strip", () => {
    const entries = [entry(3), entry(2), entry(1)];
    const html = renderToStaticMarkup(<WidgetViewer client={client()} request={{ conversationId: "chat", itemId: "i2", entries }} onOpenChat={() => {}} onClose={() => {}} />);
    expect(html.match(/class="visual-block"/g)).toHaveLength(1);
    expect(html).toContain(`data-live-page="${sha(2)}"`);
    expect(html).not.toContain(`data-live-page="${sha(3)}"`);
    // Three in the strip, the one in front marked; stills only (no frame, no page).
    expect(html.match(/class="wv-thumb"/g)).toHaveLength(3);
    expect(html.match(/aria-current="true"/g)).toHaveLength(1);
    expect(html).not.toContain("<iframe");
    // What it is and where it came from, and its actions.
    expect(html).toContain("Widget 2");
    expect(html).toContain("Vendite");
    expect(html).toContain("2 di 3");
    expect(html).toContain("Vai alla chat");
    expect(html).toContain("Apri nel canvas");
    expect(html).toContain('aria-label="Ricarica"');
  });

  it("in the shell waits for its place among the eight: the still, no live page, until the shell gives it", () => {
    const entries = [entry(3), entry(2), entry(1)];
    const waiting = renderToStaticMarkup(<WidgetViewer client={client()} request={{ conversationId: "chat", itemId: "i2", entries }} live={false} onOpenChat={() => {}} onClose={() => {}} />);
    expect(waiting).not.toContain("data-live-page");
    expect(waiting).toContain("data-waiting-place");
    const placed = renderToStaticMarkup(<WidgetViewer client={client()} request={{ conversationId: "chat", itemId: "i2", entries }} live onOpenChat={() => {}} onClose={() => {}} />);
    expect(placed.match(/data-live-page=/g)).toHaveLength(1);
    expect(placed).not.toContain("data-waiting-place");
  });

  it("keeps a few stills either side in the strip, never more", () => {
    expect(viewerWindow(3, 1)).toEqual([0, 1, 2]);
    expect(viewerWindow(100, 50)).toEqual(Array.from({ length: 13 }, (_, i) => 44 + i));
    expect(viewerWindow(100, 0)).toEqual(Array.from({ length: 13 }, (_, i) => i));
    expect(viewerWindow(100, 99)).toEqual(Array.from({ length: 13 }, (_, i) => 87 + i));
    expect(viewerWindow(0, 0)).toEqual([]);
  });

  it("opens by the widget's identity, its chat's widgets when no list is given", () => {
    openWidget({ conversationId: "chat", itemId: "i7" });
    expect(widgetViewer.get()).toEqual({ conversationId: "chat", itemId: "i7", list: { conversationId: "chat" } });
    openWidget({ conversationId: "chat", itemId: "i7", list: { search: "vendite" } });
    expect(widgetViewer.get()?.list).toEqual({ search: "vendite" });
    widgetViewer.set(null);
  });

  it("is a layer the native shell's overlay can be asked for, by item or by page", () => {
    const layer = surfaceOverlaySchema.parse({ kind: "widget", args: { conversationId: "chat", itemId: "i7", list: { cwd: "/p" }, owner: "front" } });
    expect(layer).toEqual({ kind: "widget", args: { conversationId: "chat", itemId: "i7", list: { cwd: "/p" }, owner: "front" } });
    const byPage = surfaceOverlaySchema.parse({ kind: "widget", args: { conversationId: "chat", visual: entry(7).visual } });
    expect(byPage).toEqual({ kind: "widget", args: { conversationId: "chat", visual: entry(7).visual } });
  });
});

describe("the timeline's «Apri»: the page, not its item", () => {
  const board = (n: number, artifactId: string, id: string): WidgetEntry => ({ ...entry(n), visual: { ...entry(n).visual, kind: "board", artifactId, board: id } });

  it("finds the page among the list: a widget by its sha256 in its chat, a canvas page by its board", () => {
    const asked = { conversationId: "chat", visual: entry(2).visual };
    expect(isAsked(entry(2), asked)).toBe(true);
    expect(isAsked(entry(3), asked)).toBe(false);
    // The same page shown in another chat is that chat's.
    expect(isAsked({ ...entry(2), conversationId: "other" }, asked)).toBe(false);
    // With no chat known, wherever it was shown.
    expect(isAsked({ ...entry(2), conversationId: "other" }, { conversationId: "", visual: entry(2).visual })).toBe(true);
    const a = "9f0c2a3e-1111-4222-8333-444455556666";
    expect(isAsked(board(4, a, "b1"), { conversationId: "chat", visual: board(9, a, "b1").visual })).toBe(true);
    expect(isAsked(board(4, a, "b2"), { conversationId: "chat", visual: board(9, a, "b1").visual })).toBe(false);
    // By item, when the opener has it.
    expect(isAsked(entry(2), { conversationId: "chat", itemId: "i2" })).toBe(true);
    expect(isAsked(entry(2), { conversationId: "chat", itemId: "i3", visual: entry(2).visual })).toBe(false);
  });

  it("takes widgets and canvas pages, and leaves an app's page or an empty one to the canvas", () => {
    expect(viewVisual({ conversationId: "chat", visual: entry(5).visual })).toBe(true);
    expect(widgetViewer.get()).toEqual({ conversationId: "chat", visual: entry(5).visual, list: { conversationId: "chat" } });
    widgetViewer.set(null);
    expect(viewVisual({ visual: { ...entry(5).visual, kind: "app" } })).toBe(false);
    expect(viewVisual({ visual: { ...entry(5).visual, empty: true } })).toBe(false);
    expect(widgetViewer.get()).toBeNull();
    // No chat known: every chat's widgets.
    viewVisual({ visual: entry(5).visual });
    expect(widgetViewer.get()?.list).toEqual({});
    widgetViewer.set(null);
  });

  it("is the timeline's viewer while a page that shows it is mounted, and only then", () => {
    const g = globalThis as { window?: unknown };
    const had = g.window;
    g.window = { dispatchEvent: () => true };
    try {
      expect(openVisual({ conversationId: "chat", visual: entry(6).visual })).toBe(false);
      const first = holdVisualViewer();
      const second = holdVisualViewer();
      expect(openVisual({ conversationId: "chat", visual: entry(6).visual })).toBe(true);
      expect(widgetViewer.get()?.visual?.sha256).toBe(sha(6));
      first();
      expect(openVisual({ conversationId: "chat", visual: entry(6).visual })).toBe(true);
      second();
      expect(openVisual({ conversationId: "chat", visual: entry(6).visual })).toBe(false);
    } finally {
      g.window = had;
      widgetViewer.set(null);
    }
  });

  it("shows the page at once, live, before the list is read", () => {
    const html = renderToStaticMarkup(<WidgetViewer client={client()} request={{ conversationId: "chat", visual: entry(8).visual }} onOpenChat={() => {}} onClose={() => {}} />);
    expect(html.match(/class="visual-block"/g)).toHaveLength(1);
    expect(html).toContain(`data-live-page="${sha(8)}"`);
    expect(html).toContain("Widget 8");
    expect(html).toContain("Vai alla chat");
    // No chat known: nowhere to go.
    const alone = renderToStaticMarkup(<WidgetViewer client={client()} request={{ conversationId: "", visual: entry(8).visual }} onOpenChat={() => {}} onClose={() => {}} />);
    expect(alone).not.toContain("Vai alla chat");
  });
});

describe("the panel's pages", () => {
  it("asks the core for the query and the next page, empty parts left out", () => {
    expect(listQuery({})).toEqual({ method: "widgets.list", limit: 60 });
    expect(listQuery({ search: "  vendite ", cwd: "/p" }, "1234/chat/7", 30)).toEqual({ method: "widgets.list", limit: 30, before: "1234/chat/7", search: "vendite", cwd: "/p" });
    expect(queryKey({ search: " a " })).toBe(queryKey({ search: "a" }));
  });

  it("joins pages without a widget twice: a first page read again keeps the older ones, newest first", () => {
    const held = [entry(5), entry(4), entry(3), entry(2), entry(1)];
    // Two new ones came: the first page read again holds them and the next three.
    const again = [entry(7), entry(6), entry(5), entry(4), entry(3)];
    expect(joinPages(held, again, true).map((e) => e.itemId)).toEqual(["i7", "i6", "i5", "i4", "i3", "i2", "i1"]);
    // A further page goes after.
    expect(joinPages([entry(5), entry(4)], [entry(4), entry(3)], false).map((e) => e.itemId)).toEqual(["i5", "i4", "i3"]);
  });
});

describe("«Vai alla chat»'s mailbox", () => {
  it("takes a request only as it must be: its chat and item, a time between now and 15 s ago", () => {
    const now = 1_000_000;
    expect(validLocate({ conversationId: "c", itemId: "i", at: now - 1_000 }, now)).toEqual({ conversationId: "c", itemId: "i", at: now - 1_000 });
    expect(validLocate({ conversationId: "c", itemId: "i", block: "abc", at: now }, now)).toEqual({ conversationId: "c", itemId: "i", block: "abc", at: now });
    for (const bad of [
      null,
      "text",
      { conversationId: "c", itemId: "i" },
      { conversationId: "c", itemId: "i", at: "now" },
      { conversationId: "c", itemId: "i", at: Number.NaN },
      { conversationId: "c", itemId: "i", at: now + 1 },
      { conversationId: "c", itemId: "i", at: now - 15_001 },
      { conversationId: "", itemId: "i", at: now },
      { conversationId: "c", itemId: 7, at: now },
      { conversationId: "c", itemId: "i", block: "", at: now },
    ])
      expect(validLocate(bad, now)).toBeNull();
  });
});
