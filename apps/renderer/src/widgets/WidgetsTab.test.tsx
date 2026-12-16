import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import type { Conversation, WidgetEntry } from "@cadrega/contracts";
import type { GalleryProps } from "../gallery/types";

// The live block is the visual block's own, which needs a window: here a figure that says which
// page it would load and whether it came first (`front`).
vi.mock("../visual/VisualBlock", () => ({
  VisualBlock: ({ visual, front }: { visual: { sha256: string }; front?: boolean }) => <figure className="visual-block" data-live-page={visual.sha256} data-front={front || undefined} />,
}));
// The provider's mark touches the page on import.
vi.mock("../orchestraChats", () => ({ ChatMark: ({ provider }: { provider?: string }) => <i className={`mark ${provider}`} /> }));
// What the actions reach.
const reached = vi.hoisted(() => ({ goToMessage: vi.fn(), openInCanvas: vi.fn(async () => true) }));
vi.mock("./locate", () => ({ blockOf: (e: { itemId: string }) => `block:${e.itemId}`, goToMessage: reached.goToMessage, holdChatRevealer: () => () => {} }));
vi.mock("./widgetActions", () => ({ openInCanvas: reached.openInCanvas }));
// The gallery itself is tested on its own: here, what the tab gives it.
const given = vi.hoisted(() => ({ props: null as GalleryProps<never> | null }));
vi.mock("../gallery/Gallery", () => ({
  Gallery: (props: GalleryProps<never>) => {
    given.props = props;
    return <div className="gl-root" />;
  },
}));

const { WidgetsTab, WidgetDetail, widgetItems, widgetQuery, widgetActions, widgetInfo, widgetCaption, scopeMenu, widgetProjects, detailHasPlace } = await import("./WidgetsTab");
const { listQuery } = await import("./widgetData");
const { widgetViewer } = await import("./openWidget");

const sha = (n: number) => n.toString(16).padStart(64, "0");
const entry = (n: number, extra: Partial<WidgetEntry> = {}): WidgetEntry => ({
  itemId: `i${n}`,
  conversationId: "chat",
  seq: n,
  createdAt: Date.UTC(2026, 10, 19, 10, n),
  visual: { kind: "widget", sha256: sha(n), width: 720, height: 480, posters: { dark: `${sha(n).slice(0, 20)}.720x480.dark.jpg`, light: `${sha(n).slice(0, 20)}.720x480.light.jpg` }, title: `Widget ${n}` },
  chat: { title: "Vendite", provider: "claude", cwd: "/p" },
  ...extra,
});
const fakeClient = (conversations: Partial<Conversation>[] = []) =>
  ({
    request: vi.fn().mockResolvedValue({ key: "k", widgets: [] }),
    error: new Cell(""),
    conversations: new Cell(conversations),
    // The pins' store follows the core's pushes (Artefatti v3, artifacts/pins.ts).
    pushes: new Set(),
    transport: { widgetURL: (path: string, key: string) => `/widgets/${path}?key=${key}`, canvasPosterURL: (id: string, file: string, key: string) => `/canvas/${id}/posters/${file}?key=${key}` },
  }) as never;
/** The asset key comes from the core once per client: asked, then read. */
async function withKey<T>(client: T) {
  renderToStaticMarkup(<WidgetDetail client={client as never} entry={entry(1)} settled={false} live reload={0} onLive={() => {}} />);
  await new Promise((r) => setTimeout(r, 0));
  return client;
}
const memory = () => {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
};

beforeEach(() => {
  given.props = null;
  reached.goToMessage.mockClear();
  reached.openInCanvas.mockClear();
});

describe("the items the tab gives the gallery", () => {
  it("one per widget, newest first as the core gives them, by chat and item, at the page's size", () => {
    const items = widgetItems([entry(3), entry(2, { conversationId: "other" }), entry(1, { visual: { ...entry(1).visual, title: undefined } })]);
    expect(items.map((i) => i.id)).toEqual(["chat:i3", "other:i2", "chat:i1"]);
    expect(items.map((i) => i.title)).toEqual(["Widget 3", "Widget 2", "Widget"]);
    expect(items[0]).toMatchObject({ width: 720, height: 480, createdAt: entry(3).createdAt });
  });
  it("a page with no height takes its still's, once a still made on first view says it; none until then", () => {
    const tall = entry(4, { visual: { ...entry(4).visual, height: undefined } });
    expect(widgetItems([tall])[0]).not.toHaveProperty("height");
    expect(widgetItems([tall], new Map([["chat:i4", 1300]]))[0]).toMatchObject({ width: 720, height: 1300 });
  });
});

describe("the search and the scope", () => {
  it("reach the core's query: the search once typed, a chat or a project", () => {
    expect(widgetQuery("", { label: "Tutte le chat" })).toEqual({});
    expect(widgetQuery("  ", { label: "Tutte le chat" })).toEqual({});
    expect(listQuery(widgetQuery(" vendite ", { conversationId: "c1", label: "Questa chat" }))).toEqual({ method: "widgets.list", limit: 60, search: "vendite", conversationId: "c1" });
    expect(listQuery(widgetQuery("", { cwd: "/w/app", label: "app" }))).toEqual({ method: "widgets.list", limit: 60, cwd: "/w/app" });
  });
  it("the filter's menu: every chat, this chat when the tab is a chat's, then the projects; the one in force checked", () => {
    const set = vi.fn();
    const projects = widgetProjects([
      { id: "a", cwd: "/w/zeta" },
      { id: "b", cwd: "/w/alfa" },
      { id: "c", cwd: "/w/alfa" },
      { id: "d", cwd: "/w/bot", bot: true },
      { id: "e", cwd: "/w/none", projectless: true },
    ] as Conversation[]);
    expect(projects).toEqual([
      ["/w/alfa", "alfa"],
      ["/w/zeta", "zeta"],
    ]);
    const menu = scopeMenu({ cwd: "/w/zeta", label: "zeta" }, set, "a", projects);
    expect(menu.map((m) => ("label" in m ? m.label : m.kind))).toEqual(["Tutte le chat", "Questa chat", "separator", "Progetti", "alfa", "zeta"]);
    expect(menu.filter((m) => "checked" in m && m.checked).map((m) => ("label" in m ? m.label : ""))).toEqual(["zeta"]);
    (menu[1] as { onSelect: () => void }).onSelect();
    expect(set).toHaveBeenLastCalledWith({ conversationId: "a", label: "Questa chat" });
    (menu[0] as { onSelect: () => void }).onSelect();
    expect(set).toHaveBeenLastCalledWith({ label: "Tutte le chat" });
    // A tab that is no chat's: no «Questa chat».
    expect(scopeMenu({ label: "Tutte le chat" }, set, undefined, []).map((m) => ("label" in m ? m.label : m.kind))).toEqual(["Tutte le chat"]);
  });
  it("the tab gives the gallery the search as typed and kept, and the filter marked while it narrows", () => {
    const store = memory();
    vi.stubGlobal("localStorage", store);
    try {
      store.setItem("cadrega.view.widgets:t1", JSON.stringify({ typed: "grafico", scope: { conversationId: "a", label: "Questa chat" } }));
      renderToStaticMarkup(<WidgetsTab client={fakeClient([{ id: "a", cwd: "/w/app", title: "A" }])} owner="a" onOpenChat={() => {}} viewKey="t1" live />);
      const props = given.props!;
      expect(props.label).toBe("Widget");
      expect(props.title).toBe("Widget");
      expect(props.keep).toBe("widgets:t1");
      expect(props.search).toMatchObject({ value: "grafico", placeholder: "Cerca per titolo o chat" });
      expect(props.filter?.active).toBe(true);
      expect(props.filter?.items.filter((m) => "checked" in m && m.checked).map((m) => ("label" in m ? m.label : ""))).toEqual(["Questa chat"]);
      expect(props.narrowed).toBe(true);
      expect(props.segments).toBeUndefined();
      // Nothing read yet: no items (no flash of «nothing here»), paging in place of the count.
      expect(props.items).toBeNull();
      expect(props.paging).toMatchObject({ done: false, loading: "Carico altri widget…" });
      expect(props.count?.(1)).toBe("1 widget");
      expect(props.count?.(16)).toBe("16 widget");
      expect(props.empty).toMatchObject({
        icon: "codexWidget",
        title: "Ancora nessun widget",
        filtered: "Nessun widget qui",
        text: "Qui trovi i widget delle tue chat, dei Bot e di Orchestra.",
      });
      expect(props.detail?.zoom).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("keeps «.wg-view» as the tab's outer element, the gallery in a box inside it", () => {
    const html = renderToStaticMarkup(<WidgetsTab client={fakeClient()} onOpenChat={() => {}} live />);
    expect(html).toBe('<div class="wg-view"><div class="wg-gallery"><div class="gl-root"></div></div></div>');
    expect(given.props?.filter?.active).toBe(false);
    expect(given.props?.narrowed).toBe(false);
  });
});

describe("the actions", () => {
  it("«Vai alla chat» and «Apri nel canvas», both in the capsule, each reaching its own", () => {
    const client = fakeClient();
    const open = vi.fn();
    const e = entry(5, { runId: "r1" });
    const actions = widgetActions(e, { client, owner: "front", onOpenChat: open });
    expect(actions.map((a) => [a.label, a.icon, a.primary])).toEqual([
      ["Vai alla chat", "chatBubble", true],
      ["Apri nel canvas", "codexWriting", true],
    ]);
    actions[0]!.onSelect();
    expect(reached.goToMessage).toHaveBeenCalledWith("chat", "i5", open, "block:i5", "r1");
    actions[1]!.onSelect();
    expect(reached.openInCanvas).toHaveBeenCalledWith(client, e, "front");
    // A page with no chat known has no chat to go to.
    expect(widgetActions(entry(6, { conversationId: "" }), { client, onOpenChat: open })[0]!.disabled).toBe(true);
  });
  it("in the detail, «Ricarica» where the page is live, «Apri dal vivo» where it has no place", () => {
    renderToStaticMarkup(<WidgetsTab client={fakeClient()} owner="front" onOpenChat={() => {}} live />);
    const item = widgetItems([entry(2)])[0]!;
    expect(given.props!.detail!.actions!(item as never).map((a) => [a.label, a.icon, a.primary])).toEqual([["Ricarica", "refresh", true]]);
    renderToStaticMarkup(<WidgetsTab client={fakeClient()} owner="front" onOpenChat={() => {}} live={false} />);
    const [live] = given.props!.detail!.actions!(item as never);
    expect([live!.label, live!.icon]).toEqual(["Apri dal vivo", "expand"]);
    live!.onSelect();
    expect(widgetViewer.get()).toMatchObject({ conversationId: "chat", itemId: "i2", list: {}, owner: "front" });
    widgetViewer.set(null);
  });
});

describe("the info", () => {
  it("of a widget: its title, «Widget», its chat, its size and where it comes from", () => {
    const info = widgetInfo(widgetItems([entry(7, { chat: { title: "Vendite", provider: "codex", bot: true, archived: true } })])[0]!);
    expect(info).toMatchObject({ name: "Widget 7", kind: "Widget", when: entry(7).createdAt, facts: ["720 × 480"] });
    expect(info.rows).toEqual([
      { label: "Chat", value: "Vendite" },
      { label: "Fornitore", value: "Codex" },
      { label: "Etichette", value: "Bot · Archiviata" },
    ]);
    expect(renderToStaticMarkup(<>{info.detail}</>)).toContain("Vendite");
  });
  it("of a canvas page with no height known: «Pagina del canvas», its width alone, no tags", () => {
    const board = entry(8, { visual: { ...entry(8).visual, kind: "board", artifactId: "a1", board: "b1", height: undefined } });
    const info = widgetInfo(widgetItems([board])[0]!);
    expect(info).toMatchObject({ kind: "Pagina del canvas", facts: ["720 px"] });
    expect(info.rows?.map((r) => r.label)).toEqual(["Chat", "Fornitore"]);
  });
  it("captions: the title, then the chat with its tags and the time", () => {
    const lines = widgetCaption(widgetItems([entry(9, { chat: { title: "Ricerca", provider: "claude", started: true } })])[0]!);
    expect(lines.primary).toBe("Widget 9");
    const html = renderToStaticMarkup(<>{lines.secondary}</>);
    expect(html).toContain("Ricerca");
    expect(html).toContain(">Avviata<");
    expect(html).toContain('class="wg-cap-time"');
  });
});

describe("the detail", () => {
  it("while it flies, the still alone; landed, the live page, first of the gate's", async () => {
    const client = await withKey(fakeClient());
    const flying = renderToStaticMarkup(<WidgetDetail client={client} entry={entry(3)} settled={false} live reload={0} onLive={() => {}} />);
    expect(flying).not.toContain("data-live-page");
    expect(flying).toContain(`/widgets/posters/${sha(3).slice(0, 20)}.720x480.dark.jpg?key=k`);
    const landed = renderToStaticMarkup(<WidgetDetail client={client} entry={entry(3)} settled live reload={0} onLive={() => {}} />);
    expect(landed.match(/data-live-page=/g)).toHaveLength(1);
    expect(landed).toContain(`data-live-page="${sha(3)}" data-front="true"`);
    expect(landed).toContain('class="wg-detail"');
  });
  it("with no place for a live page: the still and «Apri dal vivo», which opens the viewer", async () => {
    const client = await withKey(fakeClient());
    const html = renderToStaticMarkup(<WidgetDetail client={client} entry={entry(3)} settled live={false} reload={0} onLive={() => {}} />);
    expect(html).not.toContain("data-live-page");
    expect(html).toContain("data-waiting-place");
    expect(html).toContain("Apri dal vivo");
    expect(html).toContain(".720x480.dark.jpg");
  });
  it("the gallery's detail renders the same: one live page for the item open", async () => {
    const client = await withKey(fakeClient());
    renderToStaticMarkup(<WidgetsTab client={client} onOpenChat={() => {}} live />);
    const item = widgetItems([entry(4)])[0]!;
    const html = renderToStaticMarkup(<>{given.props!.detail!.render(item as never, { settled: true })}</>);
    expect(html.match(/data-live-page=/g)).toHaveLength(1);
    const still = renderToStaticMarkup(<>{given.props!.detail!.render(item as never, { settled: false })}</>);
    expect(still).not.toContain("data-live-page");
  });
  it("a native detail waits for its own grant and falls back when fullscreen takes it or its tab parks", async () => {
    const { surfaceContext } = await import("../surfaces/context");
    const client = await withKey(fakeClient());
    vi.stubGlobal("window", { cadregaDesktop: { shell: { query: "surface=tab&tab=t1" } } });
    try {
      const render = () => renderToStaticMarkup(<WidgetDetail client={client} entry={entry(3)} settled reload={0} onLive={() => {}} />);
      expect(render()).toContain(".720x480.dark.jpg");
      surfaceContext.set({ viewer: { id: "viewer#4", layer: 0 } });
      expect(render()).toContain("data-live-page");
      surfaceContext.set({ viewer: { id: "viewer#4", layer: 0 }, visible: false });
      expect(render()).not.toContain("data-live-page");
      surfaceContext.set({ viewer: { id: "viewer#5", layer: 1 } });
      expect(render()).not.toContain("data-live-page");
      surfaceContext.set({ viewer: null });
      expect(render()).not.toContain("data-live-page");
    } finally {
      surfaceContext.set({});
      vi.unstubAllGlobals();
    }
  });
  it("a web page has its own place, a native detail needs to borrow one", () => {
    expect(detailHasPlace()).toBe(true);
    vi.stubGlobal("window", { cadregaDesktop: { shell: { query: "surface=tab&tab=t1" } } });
    try {
      expect(detailHasPlace()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
    vi.stubGlobal("window", { cadregaDesktop: { shell: { query: null } } });
    try {
      expect(detailHasPlace()).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
