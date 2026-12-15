import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { certifiedStyle, styleSheet } from "@cadrega/contracts";

/**
 * The page of the Media view of another Computer's chat (TabSurface.tsx `ComputerMediaSurface`,
 * docs/media-studio.md), drawn with its real decisions: the hooks run by hand (as the widget tests
 * do), the surface's bridges and the Media body replaced by marks.
 */
const runtime = vi.hoisted(() => ({ current: null as null | Hooks }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  useMemo: (get: () => unknown) => get(),
  useState: (v: unknown) => runtime.current!.state(v),
  useRef: (v: unknown) => runtime.current!.ref(v),
  useEffect: (f: () => void | (() => void), d?: unknown[]) => runtime.current!.effect(f, d),
  useLayoutEffect: (f: () => void | (() => void), d?: unknown[]) => runtime.current!.effect(f, d),
}));
const surface = vi.hoisted(() => ({ inWindow: true, context: { visible: true, theme: "dark" } as { visible?: boolean; theme?: string; style?: unknown } }));
const made = vi.hoisted(() => ({ sources: [] as Array<{ chat: string; reads: number; disposed: boolean; view: any }> }));
vi.mock("../ui", () => ({ useCell: (cell: { get(): unknown }) => cell.get(), Icon: () => null }));
vi.mock("../inWindow", () => ({ inOtherWindow: () => surface.inWindow, otherComputer: () => "Studio" }));
vi.mock("../workspaceState", () => ({ workspaceStore: () => { throw new Error("the Media view reads no workspace"); }, NEW_CHAT: "new", isNewTab: () => false }));
vi.mock("./hooks", () => ({
  useSurfaceClient: () => { throw new Error("no general client on the Media view's page"); },
  useSurfaceContext: () => surface.context,
  useSurfaceLook: () => { throw new Error("no appearance read from that Computer"); },
  useShellShortcuts: () => {},
  useOccludedReport: () => {},
  useScrollerReport: () => {},
  useFollowedChat: () => {},
  scopeWorkspace: async () => {},
  selectChat: () => {},
}));
const look = vi.hoisted(() => ({ applied: [] as unknown[], sheets: [] as string[] }));
// The window's look through its one authority (appearance.ts `applyWindowLook`), as the look it applies.
vi.mock("../appearance", () => ({ DEFAULT_APPEARANCE: { theme: "dark" }, windowAppearance: (theme?: string, appearance?: object | null) => ({ ...appearance, theme: theme === "light" || theme === "dark" ? theme : "dark" }), applyWindowLook: (theme?: string, appearance?: object | null) => look.applied.push({ theme: theme === "light" || theme === "dark" ? theme : "dark", ...(appearance ? { appearance } : {}) }) }));
// This window's style, put as a sheet (styles/store.ts `putStyleSheet`), never through a store; the visual palette needs no page here.
vi.mock("../styles/store", () => ({ putStyleSheet: (css: string) => void look.sheets.push(css), styleStore: () => { throw new Error("no style store on that Computer's page"); } }));
vi.mock("../visual/visualGate", () => ({ visualGate: { setTheme() {} } }));
vi.mock("../media/computerMediaSource", async () => {
  const { Cell } = await import("@cadrega/client");
  return {
    computerMediaSource: (chat: string) => {
      const source = {
        chat,
        reads: 0,
        disposed: false,
        view: new Cell({ state: "online", list: null }),
        read() {
          source.reads++;
        },
        source: () => undefined,
        loaded() {},
        dispose() {
          source.disposed = true;
        },
      };
      made.sources.push(source);
      return source;
    },
  };
});
vi.mock("../media/MediaTab", () => ({ ComputerMediaGrid: function ComputerMediaGrid() { return null; } }));
// The enlarged image is no part of this page (its first form is the grid).
vi.mock("../media/ImageViewer", () => ({ ImageViewerLayer: function ImageViewerLayer() { throw new Error("no enlarged image on the Media view's page"); } }));
vi.mock("../Tooltip", () => ({ TooltipLayer: () => null }));
vi.mock("../WorkspacePanel", () => ({ TabBody: function TabBody() { return null; } }));
vi.mock("../AgentsView", () => ({ ComputerAgentsView: function ComputerAgentsView() { return null; } }));
// bot-remoto: the Bot's panel and chat pages of another Computer, other kinds than this test's.
vi.mock("../bots/BotPanel", () => ({ BotPanelBody: function BotPanelBody() { return null; } }));
vi.mock("./BotSurface", () => ({ useBotPanelState: () => () => {} }));
vi.mock("./BotChatPage", () => ({ ComputerBotChatSurface: function ComputerBotChatSurface() { return null; } }));
vi.mock("../code/CodePoolProvider", () => ({ CodePoolProvider: function CodePoolProvider() { return null; } }));
vi.mock("../code/fileSession", () => ({ flushFileSessions: async () => {} }));
vi.mock("./viewerInOverlay", () => ({ useViewerInOverlay: () => { throw new Error("never the overlay"); } }));
vi.mock("../widgets/overlay", () => ({ useWidgetViewerInOverlay: () => {} }));

import { TabSurface } from "./TabSurface";

class Hooks {
  slots: any[] = [];
  n = 0;
  pending: (() => void)[] = [];
  state(v: unknown) {
    const i = this.n++;
    if (!(i in this.slots)) this.slots[i] = typeof v === "function" ? (v as () => unknown)() : v;
    return [this.slots[i], (x: unknown) => (this.slots[i] = typeof x === "function" ? (x as (p: unknown) => unknown)(this.slots[i]) : x)];
  }
  ref(v: unknown) {
    return this.state({ current: v })[0];
  }
  same(a?: unknown[], b?: unknown[]) {
    return !!a && !!b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  }
  effect(f: () => void | (() => void), d?: unknown[]) {
    const i = this.n++;
    const old = this.slots[i];
    if (!old || !this.same(old.d, d))
      this.pending.push(() => {
        old?.off?.();
        this.slots[i] = { d, off: f() };
      });
  }
  render<T>(draw: () => T): T {
    this.n = 0;
    runtime.current = this;
    const out = draw();
    for (const task of this.pending.splice(0)) task();
    return out;
  }
}
type Node = { type?: unknown; props?: Record<string, unknown> & { children?: unknown } };
function find(tree: unknown, check: (node: Node) => boolean): Node | undefined {
  if (!tree || typeof tree !== "object") return undefined;
  if (Array.isArray(tree)) {
    for (const child of tree) {
      const found = find(child, check);
      if (found) return found;
    }
    return undefined;
  }
  const node = tree as Node;
  return check(node) ? node : find(node.props?.children, check);
}
const named = (name: string) => (node: Node) => typeof node.type === "function" && (node.type as { name?: string }).name === name;
const body = (tree: unknown) => find(tree, named("ComputerMediaGrid"));
const detail = (tree: unknown) => find(tree, named("ImageViewerLayer"));
const text = (tree: unknown) => JSON.stringify(tree, (_k, v) => (typeof v === "function" ? undefined : v));
const marked = (tree: unknown, name: string) => find(tree, (node) => !!node.props && name in node.props && node.props[name] !== undefined);

/** A page of that Computer's Media view, as the shell opened it: its query's view and chat. */
function page(view = "media", chat = "c1") {
  const hooks = new Hooks();
  let props = { tabId: view, conversationId: chat };
  const draw = () => {
    // TabSurface → the kind's dispatch (no hooks of its own) → the kind's page, drawn with its hooks.
    const entry = TabSurface(props) as { type: (p: unknown) => unknown; props: unknown };
    const page = entry.type(entry.props) as { type: unknown; props: unknown };
    return typeof page.type === "function" ? hooks.render(() => (page.type as (p: unknown) => unknown)(page.props)) : page;
  };
  return { draw, source: () => made.sources.at(-1)!, reopen: (next: { tabId: string; conversationId: string }) => (props = next) };
}

beforeEach(() => {
  surface.inWindow = true;
  surface.context = { visible: true, theme: "dark" };
  made.sources.length = 0;
  look.applied.length = 0;
  look.sheets.length = 0;
});

describe("the page of another Computer's Media view", () => {
  it("is chosen for another Computer's page in this window, never this Mac's tab body", () => {
    const theirs = TabSurface({ tabId: "media", conversationId: "c1" }) as { type: (p: unknown) => { type: { name: string } }; props: unknown };
    expect(theirs.type(theirs.props).type.name).toBe("ComputerMediaSurface");
    surface.inWindow = false;
    const ours = TabSurface({ tabId: "media", conversationId: "c1" }) as { type: { name: string } };
    expect(ours.type.name).not.toBe("ComputerMediaSurface");
  });

  it("has one client of its own, for the chat its query names, which reads once on screen; the look is the window's theme", () => {
    const p = page();
    const tree = p.draw();
    expect(made.sources.map((s) => s.chat)).toEqual(["c1"]);
    expect(p.source().reads).toBe(1);
    expect(body(tree)?.props).toMatchObject({ source: p.source() });
    expect(detail(tree)).toBeUndefined();
    expect(find(tree, named("TabBody"))).toBeUndefined();
    expect(look.applied).toEqual([{ theme: "dark" }]);
    // No style said (a shell older than the word, or none in use): Flat, no sheet.
    expect(look.sheets).toEqual([""]);
    p.draw();
    expect(p.source().reads).toBe(1);
  });

  it("takes this window's style as the shell says it (Fumé), never that Computer's", () => {
    surface.context = { visible: true, theme: "light", style: certifiedStyle("fume") };
    page().draw();
    expect(look.applied).toEqual([{ theme: "light" }]);
    expect(look.sheets).toEqual([styleSheet(certifiedStyle("fume")!)]);
  });

  it("no client, no read, no body for another view, or a chat that is no id of that Computer", () => {
    for (const [view, chat] of [
      ["0b7c6a4e-1d2f-4a3b-9c8d-7e6f5a4b3c2d", "c1"],
      ["media", "c/1"],
      ["media", ""],
      ["media", "c".repeat(129)],
    ]) {
      const tree = page(view, chat).draw();
      expect(body(tree), `${view} ${chat}`).toBeUndefined();
      expect(detail(tree)).toBeUndefined();
    }
    expect(made.sources).toEqual([]);
  });

  it("the chat it was opened for no longer the one its query names: the body unmounts; no client for the other", () => {
    const p = page("media", "c1");
    expect(body(p.draw())).toBeDefined();
    p.reopen({ tabId: "media", conversationId: "c2" });
    const tree = p.draw();
    expect(body(tree)).toBeUndefined();
    expect(made.sources.map((s) => s.chat)).toEqual(["c1"]);
  });

  it("reads when it comes on screen: opened parked, none until shown; shown again, once more; «Riprova», once more", () => {
    surface.context = { visible: false, theme: "dark" };
    const p = page();
    p.draw();
    expect(p.source().reads).toBe(0);
    surface.context = { visible: true, theme: "dark" };
    p.draw();
    expect(p.source().reads).toBe(1);
    surface.context = { visible: false, theme: "dark" };
    p.draw();
    surface.context = { visible: true, theme: "dark" };
    p.draw();
    expect(p.source().reads).toBe(2);
    p.source().view.set({ state: "offline", list: [] });
    const retry = find(p.draw(), (n) => typeof n.props?.className === "string" && n.props.className.includes("media-retry"));
    (retry!.props!.onClick as () => void)();
    expect(p.source().reads).toBe(3);
  });

  it("not answered: the body stays, the page says so, with «Riprova»", () => {
    const p = page();
    p.draw();
    p.source().view.set({ state: "offline", list: [] });
    const offline = p.draw();
    expect(body(offline)).toBeDefined();
    expect(text(offline)).toContain("Studio non è raggiungibile ora: restano le immagini già caricate.");
    expect(text(offline)).toContain("Riprova");
    expect(marked(offline, "data-media-offline")?.props?.role).toBe("status");
    p.source().view.set({ state: "online", list: [] });
    const back = p.draw();
    expect(text(back)).not.toContain("non è raggiungibile");
  });

  it("a read refused otherwise: the body stays, the page says the read failed, with «Riprova»", () => {
    const p = page();
    p.draw();
    p.source().view.set({ state: "failed", list: [] });
    const failed = p.draw();
    expect(body(failed)).toBeDefined();
    expect(text(failed)).toContain("Questa lettura non è riuscita su Studio: restano le immagini già caricate.");
    expect(text(failed)).not.toContain("non c'è più");
    expect(marked(failed, "data-media-failed")?.props?.role).toBe("status");
    expect(marked(failed, "data-media-gone")).toBeUndefined();
  });

  it("no such chat (the chat retired there): the page says so, its images go", () => {
    const p = page();
    p.draw();
    p.source().view.set({ state: "gone", list: null });
    const gone = p.draw();
    expect(text(gone)).toContain("Questa chat non c'è più su Studio.");
    expect(marked(gone, "data-media-gone")?.props?.role).toBe("status");
    expect(body(gone)).toBeUndefined();
  });

  it("marks for the window scenes' look (check.p4-media): the body's chat, the offline line", () => {
    const p = page("media", "c1");
    const online = p.draw();
    expect(marked(online, "data-media-chat")?.props?.["data-media-chat"]).toBe("c1");
    expect(find(marked(online, "data-media-chat")?.props?.children, named("ComputerMediaGrid"))).toBeDefined();
    expect(marked(online, "data-media-offline")).toBeUndefined();
    p.source().view.set({ state: "offline", list: [] });
    expect(marked(p.draw(), "data-media-offline")?.props?.role).toBe("status");
    p.reopen({ tabId: "media", conversationId: "c2" });
    expect(marked(p.draw(), "data-media-chat")).toBeUndefined();
  });
});

/**
 * Where the state line sits (docs/media-studio.md): in the page's own column, above the grid's
 * body, which has the room left below it, in flow. The first window run found the line under the
 * grid: the body, a direct child of .tools-body, was laid over the whole panel by the shared rule
 * (workspace-panel.css `.tools-body > .tool-tab-body`), and «Riprova» could not be pressed. Without
 * a layout, what is held here is the structure and the rules that make that covering impossible.
 */
describe("where the state line sits: nothing can lie over it", () => {
  type El = { type?: unknown; props?: Record<string, any> };
  const classed = (name: string) => (n: El) => typeof n.props?.className === "string" && n.props.className.split(" ").includes(name);
  const kids = (node: El): El[] => [node.props?.children].flat(Infinity).filter((c) => !!c && typeof c === "object");
  const all = (tree: unknown, check: (n: El) => boolean, out: El[] = []): El[] => {
    if (!tree || typeof tree !== "object") return out;
    if (Array.isArray(tree)) {
      for (const child of tree) all(child, check, out);
      return out;
    }
    const node = tree as El;
    if (check(node)) out.push(node);
    all(node.props?.children, check, out);
    return out;
  };

  it("the line and the grid's body are siblings in the page's own column, the line first; the body is no child of .tools-body", () => {
    const p = page();
    p.draw();
    for (const [state, list, column] of [
      ["offline", [], ["tool-view-empty media-view-state", "tool-tab-body"]],
      ["failed", [], ["tool-view-empty media-view-state", "tool-tab-body"]],
      ["online", [], ["tool-tab-body"]],
      ["gone", null, ["tool-view-empty media-view-state"]],
    ] as const) {
      p.source().view.set({ state, list: list as never });
      const tree = p.draw();
      const panel = all(tree, classed("tools-body"));
      expect(panel, state).toHaveLength(1);
      // .tools-body holds one thing: the page's column.
      expect(kids(panel[0]!).map((n) => n.props?.className), state).toEqual(["media-view-page"]);
      const inside = kids(kids(panel[0]!)[0]!);
      expect(inside.map((n) => n.props?.className), state).toEqual(column);
      const line = inside.find(classed("media-view-state"));
      if (line) expect(all(line, classed("media-retry")), state).toHaveLength(1);
      // The shared rule that lays a tab's body over the whole panel matches no element of this page.
      for (const body of all(tree, classed("tools-body"))) expect(kids(body).filter(classed("tool-tab-body")), state).toEqual([]);
    }
  });

  it("its rules give the line its own height and the body the room below it, in flow, containing the grid", () => {
    const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
    const media = strip(readFileSync(new URL("../media/media.css", import.meta.url), "utf8"));
    const rule = (css: string, selector: string) => {
      const out: Record<string, string> = {};
      for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g))
        if (selectors!.split(",").map((x) => x.trim()).includes(selector))
          for (const line of body!.split(";")) {
            const [name, ...value] = line.split(":");
            if (name?.trim() && value.length) out[name.trim()] = value.join(":").trim();
          }
      return out;
    };
    expect(rule(media, ".media-view-page")).toMatchObject({ flex: "1", "min-height": "0", display: "flex", "flex-direction": "column" });
    expect(rule(media, ".media-view-page > .media-view-state")).toMatchObject({ flex: "none" });
    expect(rule(media, ".media-view-page > .tool-tab-body")).toMatchObject({ position: "relative", flex: "1", "min-height": "0" });
    // The grid inside fills its body only: the body is its containing block.
    expect(rule(media, ".media-view")).toMatchObject({ position: "absolute", inset: "0" });
    // No rule of the renderer takes the column or the line out of flow.
    const root = new URL("../", import.meta.url);
    for (const file of readdirSync(root, { recursive: true }) as string[]) {
      if (!file.endsWith(".css")) continue;
      const css = strip(readFileSync(new URL(file, root), "utf8"));
      for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g))
        if (/media-view-page|media-view-state/.test(selectors!)) expect(body, `${file}: ${selectors!.trim()}`).not.toMatch(/position\s*:\s*(absolute|fixed)/);
    }
  });
});
