import { beforeEach, describe, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import { certifiedStyle, styleSheet, type SurfaceContext } from "@cadrega/contracts";

/**
 * Delivery 4 surface wiring tests for `TabSurface` (`tab="bot"` -> `ComputerBotSurface`) and
 * `BotCreateSurface`: verifies `useWindowLook` (this window's theme/style, never the remote
 * Computer's), `useArming`, `surface.sight` rest policy, and shell request routing.
 */
const state = vi.hoisted(() => ({
  inWindow: true,
  otherName: "Mac mini",
  context: { visible: true, theme: "dark" } as SurfaceContext,
  looks: [] as Array<{ theme: string | undefined; style: unknown }>,
  armed: [] as boolean[],
  requests: [] as unknown[],
  refreshes: 0,
  conversations: null as unknown as Cell<any[]>,
  bootstrap: null as unknown as Cell<any>,
  connected: null as unknown as Cell<boolean>,
}));

vi.mock("../inWindow", () => ({
  inOtherWindow: () => state.inWindow,
  otherComputer: () => state.otherName,
}));
vi.mock("./bridge", () => ({
  shell: {
    request: (req: unknown) => {
      state.requests.push(req);
      return Promise.resolve({});
    },
  },
  surfaceContext: { get: () => state.context },
}));
vi.mock("./arming", () => ({
  useArming: (visible: boolean) => void state.armed.push(visible),
  armAnchor: (id: string) => ({ "data-arm": id }),
  armControl: { "data-arm-control": "" },
  armingGate: () => null,
  onArmRefused: () => () => {},
}));
vi.mock("./windowLook", () => ({
  useWindowLook: (theme?: string, style?: unknown) => void state.looks.push({ theme, style }),
}));
vi.mock("./computerPage", () => ({
  RemoteTabPage: ({ children }: { children?: unknown }) => children,
  useFollowedLanes: () => {},
  useWindowLook: (theme?: string, style?: unknown) => void state.looks.push({ theme, style }),
}));
vi.mock("./hooks", () => ({
  scopeWorkspace: () => Promise.resolve(),
  selectChat: () => {},
  useFollowedChat: () => {},
  useHomeReport: () => {},
  useOccludedReport: () => {},
  useScrollerReport: () => {},
  useShellShortcuts: () => {},
  useSurfaceContext: () => state.context,
  useSurfaceLook: () => {},
  useSurfaceClient: () => ({
    conversations: state.conversations,
    bootstrap: state.bootstrap,
    connected: state.connected,
    refresh: () => {
      state.refreshes++;
      return Promise.resolve();
    },
  }),
}));
// bot-remoto (rule 2): the paired panel is BotPanelBody's (its paired mode carries delivery 4's editor).
vi.mock("../bots/BotPanel", () => ({
  BotPanelBody: (props: unknown) => ({ type: "BotPanelBodyMock", props }),
  OPEN_KEY: "cadrega.botPanel.open",
  WIDTH_KEY: "cadrega.botPanel.width",
  savedWidth: () => 360,
  closesOnEscape: (e: KeyboardEvent) => e.key === "Escape",
}));
vi.mock("./BotChatPage", () => ({ ComputerBotChatSurface: () => null }));
vi.mock("../bots/CreateBotDialog", () => ({
  CreateBotDialog: (props: unknown) => ({ type: "CreateBotDialogMock", props }),
}));
vi.mock("../bots/CharacterPicker", () => ({ RingFilters: () => null }));
vi.mock("../Tooltip", () => ({ TooltipLayer: () => null }));
vi.mock("./BrowserViewer", () => ({ COMPUTER_BROWSER_VIEW: "browser", ComputerBrowserSurface: () => null }));
vi.mock("../WorkspacePanel", () => ({ TabBody: () => null }));
vi.mock("../code/CodePoolProvider", () => ({ CodePoolProvider: ({ children }: { children?: unknown }) => children }));
vi.mock("../media/MediaTab", () => ({ ComputerMediaGrid: () => null }));
vi.mock("../AgentsView", () => ({ ComputerAgentsView: () => null }));
vi.mock("./viewerInOverlay", () => ({ useViewerInOverlay: () => {} }));
vi.mock("../widgets/overlay", () => ({ useWidgetViewerInOverlay: () => {} }));

const runtime = vi.hoisted(() => ({ current: null as Hooks | null }));
vi.mock("react", async (original) => {
  const real = await original<typeof import("react")>();
  return {
    ...real,
    useMemo: (get: () => unknown) => get(),
    useState: (v: unknown) => runtime.current!.state(v),
    useRef: (v: unknown) => runtime.current!.ref(v),
    useEffect: (f: () => void | (() => void), d?: unknown[]) => runtime.current!.effect(f, d),
    useSyncExternalStore: (_sub: unknown, get: () => unknown) => get(),
  };
});

import { TabSurface } from "./TabSurface";
import { BotCreateSurface } from "./BotCreateSurface";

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
function findAll(tree: unknown, pred: (n: El) => boolean, out: El[] = []): El[] {
  if (!tree || typeof tree !== "object") return out;
  if (Array.isArray(tree)) {
    for (const c of tree) findAll(c, pred, out);
    return out;
  }
  const n = tree as El;
  if (pred(n)) out.push(n);
  findAll(n.props?.children, pred, out);
  return out;
}

beforeEach(() => {
  state.inWindow = true;
  state.otherName = "Mac mini";
  state.context = { visible: true, theme: "dark" };
  state.looks.length = 0;
  state.armed.length = 0;
  state.requests.length = 0;
  state.refreshes = 0;
  state.conversations = new Cell<any[]>([
    {
      id: "bot-mini-1",
      cwd: "/Users/mini/Bots/ada",
      title: "Ada",
      provider: "claude",
      model: "claude-opus-4-6",
      state: "idle",
      runId: null,
      updatedAt: 1,
      botRevision: 2,
      bot: { name: "Ada", label: "", description: "", shape: "hex", color: "blue", photo: "", display: "messages" },
    },
  ]);
  state.bootstrap = new Cell<any>({ version: 1 });
  state.connected = new Cell<boolean>(true);
  vi.stubGlobal("document", { body: { classList: { add() {} } } });
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) });
  vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} });
});

describe("TabSurface routes remote tab kind 'bot' to ComputerBotSurface", () => {
  it("applies this window's look (theme + style), arms controls, and refreshes on return from rest", () => {
    const fume = certifiedStyle("fume");
    expect(styleSheet(fume!)).toContain("--");
    state.context = { visible: true, sight: "shown", theme: "light", style: fume };
    const hooks = new Hooks();
    const draw = () => {
      const entry = TabSurface({ tabId: "bot", conversationId: "bot-mini-1" }) as { type: (p: unknown) => any; props: unknown };
      const kind = entry.type(entry.props);
      expect(kind.type.name).toBe("ComputerBotSurface");
      return hooks.render(() => kind.type(kind.props));
    };

    const tree1 = draw();
    expect(state.looks).toEqual([{ theme: "light", style: fume }]);
    expect(state.armed).toEqual([true]);
    const panels = findAll(tree1, (n) => (n.type as { name?: string })?.name === "BotPanelBody");
    expect(panels).toHaveLength(1);
    expect(state.refreshes).toBe(0);
    // ONE open state for every Bot panel of the window: what the page found, said once as BotSurface says it,
    // and Chiudi asks the shell to close (bot.panel), with the width it knows.
    expect(state.requests).toEqual([{ action: "bot.panel", open: false, width: 360, saved: true }]);
    expect(panels[0]!.props!.shown).toBe(true);
    panels[0]!.props!.onClose();
    expect(state.requests.at(-1)).toEqual({ action: "bot.panel", open: false, width: 360, saved: false });
    state.requests.length = 0;

    // Rest -> shown again triggers a single refresh so latest botRevision is read.
    state.context = { visible: false, sight: "away", theme: "light", style: fume };
    draw();
    expect(state.armed.at(-1)).toBe(false);
    expect(state.refreshes).toBe(0);

    state.context = { visible: true, sight: "shown", theme: "light", style: fume };
    draw();
    expect(state.armed.at(-1)).toBe(true);
    expect(state.refreshes).toBe(1);
  });
});

describe("BotCreateSurface routes shell context and requests for a paired Computer visit", () => {
  it("applies windowLook + arming, passes botHomes.on & draft, and sends bot.home.select / bot.home.close / bot.created", () => {
    const PIN_MINI = "M".repeat(43);
    const UUID = "11111111-2222-4333-8444-555555555555";
    const fume = certifiedStyle("fume");
    state.context = {
      visible: true,
      theme: "dark",
      style: fume,
      botHomes: {
        visit: 4,
        on: PIN_MINI,
        choices: [
          { computer: null, name: "Questo Mac", available: true },
          { computer: PIN_MINI, name: "Mac mini", available: true },
        ],
        draft: { name: "Ricerca", description: "Note", shape: "star", color: "cyan" },
      },
    };
    const hooks = new Hooks();
    const tree = hooks.render(() => BotCreateSurface({ visit: 4 }));
    expect(state.looks).toEqual([{ theme: "dark", style: fume }]);
    expect(state.armed).toEqual([true]);

    const dialogs = findAll(tree, (n) => (n.type as { name?: string })?.name === "CreateBotDialog");
    expect(dialogs).toHaveLength(1);
    const props = dialogs[0]!.props!;
    expect(props.remote).toBe(true);
    expect(props.currentHome).toBe(PIN_MINI);
    expect(props.computerName).toBe("Mac mini");
    expect(props.botHomes.draft).toEqual({ name: "Ricerca", description: "Note", shape: "star", color: "cyan" });

    // Verify shell request wiring (never conversation.select).
    props.onSelectHome(null, { name: "Ricerca", shape: "star", color: "cyan" });
    props.onCreatedVisit({ visit: 4, createId: UUID, chatId: "bot-mini-9" });
    props.onClose();
    expect(state.requests).toEqual([
      { action: "bot.home.select", visit: 4, computer: null, draft: { name: "Ricerca", shape: "star", color: "cyan" } },
      { action: "bot.created", visit: 4, createId: UUID, chatId: "bot-mini-9" },
      { action: "bot.home.close", visit: 4 },
    ]);
  });
});
