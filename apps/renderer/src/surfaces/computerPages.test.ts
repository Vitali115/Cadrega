import { beforeEach, describe, expect, it, vi } from "vitest";
import { certifiedStyle, styleSheet } from "@cadrega/contracts";

/**
 * The pages of a chat of another Computer other than Media (contract T1), drawn with their real
 * decisions, the hooks run by hand: a tab is one of the registry's kinds or nothing; the Subagenti
 * page follows its chat for its lanes only and opens no workspace of that Computer; the
 * Riepilogo's popover is for the chat its query names, reads no layout of that Computer, and names
 * the opening it reports for.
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
  useContext: () => null,
}));
const page = vi.hoisted(() => ({
  inWindow: true,
  context: { visible: true, theme: "dark" } as Record<string, unknown>,
  clients: 0,
  followed: [] as string[],
  watched: [] as string[],
  scoped: [] as string[],
  surface: null as null | { surface: string; conversation?: string },
  looks: [] as unknown[],
  sheets: [] as string[],
}));
vi.mock("../ui", () => ({
  useCell: (cell: { get(): unknown }) => cell.get(),
  // One chat of the client's list, as ui.tsx's own (P3-C), read at each draw like `useCell` here.
  useConversation: (source: { conversations: { get(): { id: string }[] } }, id?: string | null) =>
    id ? source.conversations.get().find((c) => c.id === id) : undefined,
  Icon: () => null,
}));
vi.mock("../inWindow", () => ({ inOtherWindow: () => page.inWindow, otherComputer: () => "Studio" }));
vi.mock("../workspaceState", () => ({ workspaceStore: () => { throw new Error("a page of another Computer opens no workspace of that Computer"); }, NEW_CHAT: "new", isNewTab: () => false }));
vi.mock("./hooks", async () => {
  const { Cell } = await import("@cadrega/client");
  return {
    useSurfaceClient: () => {
      page.clients++;
      return {
        conversations: new Cell([{ id: "m1", title: "Madre" }]),
        error: new Cell(null),
        followLanes: async (id: string) => void page.followed.push(id),
        transport: { watch: async (id: string) => void page.watched.push(id) },
      };
    },
    useSurfaceContext: () => page.context,
    // The look of that Computer is never read: theme, style and zoom stay this Mac's.
    useSurfaceLook: () => {
      throw new Error("no look read from that Computer");
    },
    useShellShortcuts: () => {},
    useOccludedReport: () => {},
    useScrollerReport: () => {},
    useFollowedChat: () => {},
    scopeWorkspace: async (_client: unknown, owner: string) => void page.scoped.push(owner),
    selectChat: () => {},
  };
});
vi.mock("./bridge", () => ({ get SURFACE() { return page.surface; }, shell: { request: async () => {} } }));
vi.mock("../AgentsView", () => ({ ComputerAgentsView: function ComputerAgentsView() { return null; } }));
// bot-remoto: the Bot's panel and chat pages of another Computer, other kinds than this test's.
vi.mock("../bots/BotPanel", () => ({ BotPanelBody: function BotPanelBody() { return null; } }));
vi.mock("./BotSurface", () => ({ useBotPanelState: () => () => {} }));
vi.mock("./BotChatPage", () => ({ ComputerBotChatSurface: function ComputerBotChatSurface() { return null; } }));
vi.mock("../ActivityPanel", () => ({ ActivityCard: function ActivityCard() { return null; } }));
vi.mock("../media/MediaTab", () => ({ ComputerMediaGrid: function ComputerMediaGrid() { return null; } }));
vi.mock("../media/computerMediaSource", () => ({ computerMediaSource: () => { throw new Error("no Media client here"); } }));
// The window's look through its one authority (appearance.ts `applyWindowLook`), as the look it applies.
vi.mock("../appearance", () => ({ DEFAULT_APPEARANCE: { theme: "dark" }, windowAppearance: (theme?: string, appearance?: object | null) => ({ ...appearance, theme: theme === "light" || theme === "dark" ? theme : "dark" }), applyWindowLook: (theme?: string, appearance?: object | null) => void page.looks.push({ theme: theme === "light" || theme === "dark" ? theme : "dark", ...(appearance ? { appearance } : {}) }) }));
// This window's style, put as a sheet (styles/store.ts `putStyleSheet`), never through a store; the visual palette needs no page here.
vi.mock("../styles/store", () => ({ putStyleSheet: (css: string) => void page.sheets.push(css), styleStore: () => { throw new Error("no style store on that Computer's page"); } }));
vi.mock("../visual/visualGate", () => ({ visualGate: { setTheme() {} } }));
vi.mock("../Tooltip", () => ({ TooltipLayer: () => null }));
vi.mock("../WorkspacePanel", () => ({ TabBody: function TabBody() { return null; } }));
vi.mock("../code/CodePoolProvider", () => ({ CodePoolProvider: function CodePoolProvider({ children }: { children: unknown }) { return children; } }));
vi.mock("../code/fileSession", () => ({ flushFileSessions: async () => {} }));
vi.mock("./viewerInOverlay", () => ({ useViewerInOverlay: () => { throw new Error("never this window's overlay"); } }));
vi.mock("../widgets/overlay", () => ({ useWidgetViewerInOverlay: () => { throw new Error("never this window's overlay"); } }));

const { TabSurface } = await import("./TabSurface");
const { ActivitySurface, activityRequest } = await import("./ActivitySurface");
const { panelSaid } = await import("../remoteWindow");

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
  effect(f: () => void | (() => void), d?: unknown[]) {
    const i = this.n++;
    const old = this.slots[i];
    if (!old || !d || !old.d || old.d.length !== d.length || old.d.some((v: unknown, k: number) => !Object.is(v, d[k])))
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
type El = { type?: unknown; props?: Record<string, any> };
function all(tree: unknown, check: (n: El) => boolean, out: El[] = []): El[] {
  if (!tree || typeof tree !== "object") return out;
  if (Array.isArray(tree)) {
    for (const child of tree) all(child, check, out);
    return out;
  }
  const node = tree as El;
  if (check(node)) out.push(node);
  all(node.props?.children, check, out);
  return out;
}
const named = (name: string) => (n: El) => typeof n.type === "function" && (n.type as { name?: string }).name === name;
const classed = (name: string) => (n: El) => typeof n.props?.className === "string" && n.props.className.split(" ").includes(name);
const kids = (node: El): El[] => [node.props?.children].flat(Infinity).filter((c) => !!c && typeof c === "object");

/** TabSurface → the kind's dispatch → the kind's page, drawn with its hooks (a page with none drawn as it is). */
function tab(view: string, chat = "m1") {
  const hooks = new Hooks();
  const draw = () => {
    const entry = TabSurface({ tabId: view, conversationId: chat }) as { type: (p: unknown) => unknown; props: unknown };
    const kind = entry.type(entry.props) as { type: unknown; props: unknown };
    return typeof kind.type === "function" ? hooks.render(() => (kind.type as (p: unknown) => unknown)(kind.props)) : kind;
  };
  return { draw };
}

beforeEach(() => {
  page.inWindow = true;
  page.context = { visible: true, theme: "dark" };
  page.clients = 0;
  page.followed.length = 0;
  page.watched.length = 0;
  page.scoped.length = 0;
  page.surface = null;
  page.looks.length = 0;
  page.sheets.length = 0;
  panelSaid.set(null);
});

describe("a tab of a chat of another Computer, by its kind", () => {
  it("Media and the Subagenti are pages; any other kind draws nothing of a chat and makes no client", () => {
    const entry = TabSurface({ tabId: "agents", conversationId: "m1" }) as { type: (p: unknown) => { type: { name: string } }; props: unknown };
    expect(entry.type(entry.props).type.name).toBe("ComputerAgentsSurface");
    const media = TabSurface({ tabId: "media", conversationId: "m1" }) as { type: (p: unknown) => { type: { name: string } }; props: unknown };
    expect(media.type(media.props).type.name).toBe("ComputerMediaSurface");
    for (const kind of ["browser", "chat/c1", "0b7c6a4e-1d2f-4a3b-9c8d-7e6f5a4b3c2d", "review"]) {
      const tree = tab(kind).draw();
      expect(all(tree, (n) => n.props?.["data-remote-kind-refused"] !== undefined), kind).toHaveLength(1);
      expect(all(tree, named("ComputerAgentsView")), kind).toEqual([]);
    }
    expect(page.clients).toBe(0);
  });
});

describe("the Subagenti tab of a chat of another Computer", () => {
  it("takes this window's look, never that Computer's", () => {
    page.context = { visible: true, theme: "light", style: certifiedStyle("fume") };
    tab("agents").draw();
    expect(page.looks).toEqual([{ theme: "light" }]);
    // This window's style (Fumé), as the shell says it; none said: Flat, no sheet.
    expect(page.sheets).toEqual([styleSheet(certifiedStyle("fume")!)]);
  });

  it("paints with this window's palette as the shell says it (Settings › Appearance), never that Computer's", () => {
    const appearance = { themes: { dark: { preset: "custom", accent: "#339cff", surface: "#0d0d0d", ink: "#dedede", contrast: 50 } }, font: "inter" as const };
    page.context = { visible: true, theme: "dark", style: certifiedStyle("fume"), appearance };
    tab("agents").draw();
    expect(page.looks).toEqual([{ theme: "dark", appearance }]);
  });

  it("follows its chat for its lanes only, and opens no workspace of that Computer", () => {
    const tree = tab("agents").draw();
    expect(page.followed).toEqual(["m1"]);
    const body = all(tree, classed("tool-tab-body"))[0]!;
    expect(body.props!["data-agents-chat"]).toBe("m1");
    expect(all(body, named("ComputerAgentsView"))).toHaveLength(1);
  });

  it("parked, it follows none; shown again, its chat again", () => {
    const t = tab("agents");
    t.draw();
    page.context = { visible: false, theme: "dark" };
    t.draw();
    expect(page.watched).toEqual([""]);
    page.context = { visible: true, theme: "dark" };
    t.draw();
    expect(page.followed).toEqual(["m1", "m1"]);
  });

  it("a chat that is no id of that Computer: no body, nothing followed", () => {
    const tree = tab("agents", "m/1").draw();
    expect(all(tree, named("ComputerAgentsView"))).toEqual([]);
    expect(page.followed).toEqual([]);
  });

  it("a gesture it did not send is said in its own room, above the body, which nothing covers", () => {
    panelSaid.set("Il pannello è cambiato mentre lo premevi: riprova.");
    const tree = tab("agents").draw();
    const panel = all(tree, classed("tools-body"))[0]!;
    // .tools-body > RemoteTabPage (the page's column) > [the words, the body].
    const column = kids(panel)[0]!;
    expect((column.type as { name?: string }).name).toBe("RemoteTabPage");
    const words = (column.type as (p: unknown) => El)(column.props);
    expect(kids(words).map((n) => n.props?.className)).toEqual(["tool-view-empty remote-tab-said", "tool-tab-body"]);
  });
});

describe("the Riepilogo's popover of a chat of another Computer", () => {
  // The popover's page marks its body and listens for Escape: a document of nothing.
  vi.stubGlobal("document", { body: { classList: { add() {} } }, addEventListener() {}, removeEventListener() {} });
  const popover = () => {
    const page = new Hooks(),
      card = new Hooks();
    return () => {
      const entry = ActivitySurface() as { type: (p: unknown) => unknown; props: unknown };
      const body = page.render(() => entry.type(entry.props)) as { type: (p: unknown) => unknown; props: unknown };
      return card.render(() => body.type(body.props));
    };
  };

  it("draws the card for the chat its query names, while the shell's summary says that chat; reads no layout there", () => {
    page.surface = { surface: "activity", conversation: "m1" };
    page.context = { visible: true, theme: "dark", style: certifiedStyle("fume"), summary: { conversation: "m1", opened: 4, margin: 8 } };
    const tree = popover()();
    expect(all(tree, named("ActivityCard"))).toHaveLength(1);
    expect(page.looks).toEqual([{ theme: "dark" }]);
    // The card's ground and rim are this window's style's (activity-panel.css `--act-bg-base`).
    expect(page.sheets).toEqual([styleSheet(certifiedStyle("fume")!)]);
    expect(page.sheets[0]).toContain("--act-bg-base");
    expect(page.scoped).toEqual([]);
    expect(page.followed).toEqual(["m1"]);
  });

  it("another chat in the shell's summary, or none: nothing drawn", () => {
    page.surface = { surface: "activity", conversation: "m1" };
    page.context = { visible: true, theme: "dark", summary: { conversation: "m2", opened: 4, margin: 8 } };
    expect(all(popover()(), named("ActivityCard"))).toEqual([]);
    page.context = { visible: true, theme: "dark", summary: null };
    expect(all(popover()(), named("ActivityCard"))).toEqual([]);
    expect(page.scoped).toEqual([]);
  });

  it("names the opening its height or its closing is for, this Mac's page as another Computer's", () => {
    const summary = { conversation: "m1", opened: 4, margin: 8 };
    expect(activityRequest(120, summary)).toEqual({ action: "activity", height: 120, opened: 4 });
    expect(activityRequest(null, summary)).toEqual({ action: "activity", height: null, opened: 4 });
    // Nothing told: nothing to name (the shell refuses it).
    expect(activityRequest(120, null)).toEqual({ action: "activity", height: 120 });
  });
});
