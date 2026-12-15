import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Fragment } from "react";

/**
 * A whole session of the Media view of another Computer's chat (docs/media-studio.md), as its page
 * runs: the real page (TabSurface.tsx `ComputerMediaSurface`), its real one client
 * (media/computerMediaSource.ts) on the page's own `fetch`, and the real grid, drawn by a small
 * hand-run React. Open, filter, a tile clicked, the link down, back, the chat retired. Every
 * request it makes, every image source it binds and every socket it opens are recorded, and
 * anything but that chat's `media.list` and the thumbnails of the images it listed fails the test
 * (the verifier's MV-A1, MV-A2, MV-A3). The enlarged image is no part of this page.
 */
const runtime = vi.hoisted(() => ({ current: null as null | { state(v: unknown): unknown; ref(v: unknown): unknown; effect(f: () => unknown, d?: unknown[]): void } }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  useState: (v: unknown) => runtime.current!.state(v),
  useRef: (v: unknown) => runtime.current!.ref(v),
  useEffect: (f: () => void | (() => void), d?: unknown[]) => runtime.current!.effect(f, d),
  useLayoutEffect: (f: () => void | (() => void), d?: unknown[]) => runtime.current!.effect(f, d),
  useCallback: (f: unknown) => f,
  useMemo: (f: () => unknown) => f(),
}));
vi.mock("react-dom", async (original) => ({ ...(await original<typeof import("react-dom")>()), createPortal: (node: unknown) => node }));
// A cell the page draws from tells it when to draw again (React's useCell subscribes): counted here.
const redraws = vi.hoisted(() => ({ asked: 0, cells: new WeakSet<object>() }));
vi.mock("../ui", () => ({
  useCell: (cell: { get(): unknown; subscribe(listener: () => void): unknown }) => {
    if (!redraws.cells.has(cell)) {
      redraws.cells.add(cell);
      cell.subscribe(() => redraws.asked++);
    }
    return cell.get();
  },
  Icon: function Icon() { return null; },
}));
const context = vi.hoisted(() => ({ visible: true, theme: "dark" as const }));
const general = vi.hoisted(() => ({ asked: [] as string[] }));
vi.mock("./hooks", () => ({
  useSurfaceContext: () => context,
  useShellShortcuts: () => {},
  useOccludedReport: () => {},
  useScrollerReport: () => {},
  // The general client and the look it reads from the core: never on this page.
  useSurfaceClient: () => { general.asked.push("useSurfaceClient"); throw new Error("no general client on the Media view's page"); },
  useSurfaceLook: () => { general.asked.push("useSurfaceLook"); throw new Error("no appearance read from that Computer"); },
  useFollowedChat: () => { throw new Error("no chat followed"); },
  scopeWorkspace: async () => { throw new Error("no workspace"); },
  selectChat: () => { throw new Error("no chat selected"); },
}));
vi.mock("../inWindow", () => ({ inOtherWindow: () => true, otherComputer: () => "Studio" }));
const look = vi.hoisted(() => ({ applied: [] as unknown[], sheets: [] as string[] }));
// The window's look through its one authority (appearance.ts `applyWindowLook`), as the look it applies.
vi.mock("../appearance", () => ({ DEFAULT_APPEARANCE: { theme: "dark" }, windowAppearance: (theme?: string, appearance?: object | null) => ({ ...appearance, theme: theme === "light" || theme === "dark" ? theme : "dark" }), applyWindowLook: (theme?: string, appearance?: object | null) => look.applied.push({ theme: theme === "light" || theme === "dark" ? theme : "dark", ...(appearance ? { appearance } : {}) }) }));
// This window's style, put as a sheet (styles/store.ts `putStyleSheet`), never through a store; the visual palette needs no page here.
vi.mock("../styles/store", () => ({ putStyleSheet: (css: string) => void look.sheets.push(css), styleStore: () => { throw new Error("no style store on that Computer's page"); } }));
vi.mock("../visual/visualGate", () => ({ visualGate: { setTheme() {} } }));
vi.mock("../workspaceState", () => ({ workspaceStore: () => { throw new Error("the Media view reads no workspace"); }, NEW_CHAT: "new", isNewTab: () => false }));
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
vi.mock("../CxMenu", () => ({ CxMenu: function CxMenu() { throw new Error("no menu on another Computer's Media"); } }));
vi.mock("../media/mediaActions", () => ({
  mediaActions: new Proxy({}, { get: (_t, name) => () => { throw new Error(`no ${String(name)} of this Mac's for another Computer's image`); } }),
}));
vi.mock("../media/ImageViewer", () => ({ ImageViewerLayer: () => { throw new Error("no enlarged image on the Media view's page"); } }));
vi.mock("../media/viewer", () => ({
  viewer: { get: () => null, set: () => { throw new Error("nothing enlarged"); } },
  openImage: () => { throw new Error("nothing enlarged"); },
}));

import { TabSurface } from "./TabSurface";

/** One component's hooks. */
class Instance {
  slots: any[] = [];
  n = 0;
  constructor(private mini: Mini) {}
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
    if (old && d && old.d && old.d.length === d.length && old.d.every((v: unknown, k: number) => Object.is(v, d[k]))) return;
    this.mini.pending.push(() => {
      old?.off?.();
      this.slots[i] = { d, off: f() };
    });
  }
  unmount() {
    for (const slot of this.slots) slot?.off?.();
  }
}
/** A small React: function components called with their own hooks, host elements kept, effects after the draw. */
class Mini {
  instances = new Map<string, Instance>();
  pending: (() => void)[] = [];
  private seen = new Set<string>();
  render(root: () => unknown) {
    this.seen.clear();
    const out = this.resolve(root(), "r");
    for (const [path, instance] of this.instances)
      if (!this.seen.has(path)) {
        instance.unmount();
        this.instances.delete(path);
      }
    for (const task of this.pending.splice(0)) task();
    return out;
  }
  private resolve(node: any, path: string): any {
    if (node === null || node === undefined || typeof node === "boolean") return null;
    if (typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map((child, i) => this.resolve(child, `${path}.${child?.key ?? i}`));
    const { type, props, key } = node;
    const here = `${path}/${typeof type === "function" ? type.name : String(type)}${key != null ? `#${key}` : ""}`;
    if (typeof type === "function") {
      let instance = this.instances.get(here);
      if (!instance) this.instances.set(here, (instance = new Instance(this)));
      this.seen.add(here);
      instance.n = 0;
      const before = runtime.current;
      runtime.current = instance;
      try {
        return this.resolve(type(props), here);
      } finally {
        runtime.current = before;
      }
    }
    if (type === Fragment || typeof type === "symbol") return this.resolve(props?.children, here);
    return { type, key, props: { ...props, children: this.resolve(props?.children, here) } };
  }
}
type Node = { type?: unknown; key?: unknown; props?: Record<string, any> };
function all(tree: unknown, check: (node: Node) => boolean, out: Node[] = []): Node[] {
  if (!tree || typeof tree !== "object") return out;
  if (Array.isArray(tree)) {
    for (const child of tree) all(child, check, out);
    return out;
  }
  const node = tree as Node;
  if (check(node)) out.push(node);
  all(node.props?.children, check, out);
  return out;
}
const text = (tree: unknown): string =>
  typeof tree === "string" || typeof tree === "number" ? String(tree) : Array.isArray(tree) ? tree.map(text).join("") : tree && typeof tree === "object" ? text((tree as Node).props?.children) : "";
const classed = (name: string) => (n: Node) => typeof n.props?.className === "string" && n.props.className.split(" ").includes(name);

// ── The page's world: its address, its storage, its network, recorded ──────────────────────────
const image = (id: string, origin: "user" | "agent") => ({ id, name: `${id}.png`, type: "image/png", size: 1, itemId: `i-${id}`, origin, ...(origin === "agent" ? { action: "generated" } : {}), createdAt: 1 });
const requests: Array<{ url: string; method?: string; body?: unknown }> = [];
const sockets: string[] = [];
const answers: Array<() => Promise<Response>> = [];
const store = new Map<string, string>();
beforeAll(() => {
  vi.stubGlobal("location", { hash: "#tok", pathname: "/", search: "?surface=tab&tab=media&conversation=c1" });
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
  vi.stubGlobal("history", { replaceState() {} });
  vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
    requests.push({ url, method: init.method, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const next = answers.shift();
    return next ? next() : Promise.reject(new Error("no answer prepared"));
  });
  for (const name of ["WebSocket", "EventSource"])
    vi.stubGlobal(
      name,
      class {
        constructor(url: string) {
          sockets.push(`${name} ${url}`);
          throw new Error("no socket on the Media view's page");
        }
      },
    );
  // The page's window and document, inert.
  const listening = { addEventListener() {}, removeEventListener() {} };
  vi.stubGlobal("window", { ...listening });
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("removeEventListener", () => {});
  vi.stubGlobal("innerHeight", 800);
  vi.stubGlobal("innerWidth", 1200);
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("CSS", { escape: (s: string) => s });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("document", {
    ...listening,
    body: {},
    querySelector: () => null,
    querySelectorAll: () => [],
    documentElement: { style: { setProperty() {} }, classList: { add() {}, remove() {} } },
    // The page holds a loaded thumbnail by drawing it on a canvas of this Mac: asks nothing.
    createElement: (tag: string) => {
      if (tag !== "canvas") throw new Error(`no ${tag} made by the Media view's page`);
      return {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage() {} }),
        toBlob: (done: (b: Blob) => void) => {
          const finish = () => done(new Blob([new Uint8Array(64)], { type: "image/jpeg" }));
          if (encoder.hold) encoder.waiting.push(finish);
          else finish();
        },
      };
    },
  });
});
afterAll(() => vi.unstubAllGlobals());

const answer = (status: number, result?: unknown, error = "Conversation not found") =>
  answers.push(async () => new Response(JSON.stringify(status === 200 ? { result } : { error }), { status }));
/** An answer held back until the test lets it go. */
/** The canvas's JPEG encoder, which can be held back to finish later. */
const encoder = { hold: false, waiting: [] as Array<() => void>, release: () => encoder.waiting.splice(0).forEach((finish) => finish()) };
const later = () => {
  let go!: (result: unknown) => void;
  const held = new Promise<unknown>((resolve) => (go = resolve));
  answers.push(async () => new Response(JSON.stringify({ result: await held }), { status: 200 }));
  return go;
};
const noAnswer = () => answers.push(() => Promise.reject(new TypeError("Failed to fetch")));
const settle = () => new Promise((r) => setTimeout(r, 5));

describe("a whole session of another Computer's Media view", () => {
  const mini = new Mini();
  const bound = new Set<string>();
  let tree: unknown;
  const draw = () => {
    tree = mini.render(() => TabSurface({ tabId: "media", conversationId: "c1" }));
    for (const img of all(tree, (n) => n.type === "img")) if (img.props!.src) bound.add(img.props!.src);
    return tree;
  };
  const tile = (id: string) => all(tree, classed("media-shot")).find((b) => all(b.props!.children, (n) => n.type === "img")[0]?.props!["data-media-id"] === id);
  const tiles = () => all(tree, classed("media-shot")).map((b) => all(b.props!.children, (n) => n.type === "img")[0]!.props!);
  const srcs = () => tiles().map((t) => t.src as string | undefined);
  const said = () => all(tree, classed("media-missing")).map(text);
  const click = (node: Node | undefined) => node!.props!.onClick({ currentTarget: { querySelector: () => null } });
  const state = () => all(tree, (n) => n.props?.role === "status").map(text);
  const T = (id: string) => `/attachments/${id}/thumb?token=tok`;
  const held = (src: string | undefined) => !!src && src.startsWith("blob:");
  /** The image a tile's load hands over: decoded, of some size. */
  const IMG = { naturalWidth: 16, naturalHeight: 10 };
  const a1 = image("a1", "user"), a2 = image("a2", "agent"), a3 = image("a3", "user"), a4 = image("a4", "agent");

  it("opens: reads that chat's list once, binds the thumbnails, and nothing else", async () => {
    answer(200, [a3, a2, a1]);
    draw();
    await settle();
    draw();
    expect(requests).toEqual([{ url: "/rpc", method: "POST", body: { method: "media.list", conversationId: "c1" } }]);
    expect(srcs()).toEqual([T("a1"), T("a2"), T("a3")]);
    expect(look.applied).toEqual([{ theme: "dark" }]);
    expect(look.sheets, "no style said: Flat, no sheet").toEqual([""]);
  });

  it("a thumbnail that loaded is held by the page: drawn again, it is the page's own picture", async () => {
    // The browser loads the first two tiles; the third is still below the fold.
    for (const t of tiles().slice(0, 2)) t.onLoad({ currentTarget: IMG });
    await settle();
    draw();
    const [one, two, three] = srcs();
    expect(held(one) && held(two) && one !== two).toBe(true);
    expect(three).toBe(T("a3"));
  });

  it("filters: nothing asked, the held pictures stay the page's own", () => {
    const before = srcs();
    const filters = () => all(tree, classed("media-filter"));
    click(filters()[1]);
    draw();
    expect(tiles().map((t) => t["data-media-id"])).toEqual(["a1", "a3"]);
    expect(srcs()).toEqual([before[0], T("a3")]);
    click(filters()[2]);
    draw();
    expect(srcs()).toEqual([before[1]]);
    click(filters()[0]);
    draw();
    expect(srcs()).toEqual(before);
    expect(requests).toHaveLength(1);
  });

  it("a tile is a still picture: nothing to click, nothing enlarged, nothing asked", () => {
    const shot = tile("a1")!;
    expect(shot.type).toBe("div");
    expect(shot.props!.onClick).toBeUndefined();
    expect(shot.props!.className).toBe("media-shot is-still");
    expect(requests).toHaveLength(1);
  });

  it("the link down: folding, unfolding and filtering ask nothing but the reads the unfolds ask, and bind none of Studio's addresses (MV2-A2)", async () => {
    const before = srcs();
    const reads = requests.length;
    // Observed from the moment the page knows (before, it rightly still binds what it would ask).
    let knows = false;
    const offline: Array<string | undefined> = [];
    const look = () => knows && offline.push(...srcs());
    const fold = async () => {
      context.visible = false;
      draw();
      look();
      noAnswer();
      context.visible = true;
      draw();
      look();
      await settle();
      draw();
      knows = true;
      look();
    };
    await fold();
    expect(state()).toEqual(["Studio non è raggiungibile ora: restano le immagini già caricate.Riprova"]);
    // What the page holds stays; the one never loaded binds nothing and says so.
    expect(srcs()).toEqual([before[0], before[1], undefined]);
    expect(said()).toEqual(["non caricata"]);
    await fold();
    const filters = () => all(tree, classed("media-filter"));
    for (const i of [1, 2, 0, 1, 0]) {
      click(filters()[i]);
      draw();
      look();
    }
    // Two unfolds, two reads of the list: nothing else of any kind.
    expect(requests.slice(reads)).toEqual(Array(2).fill({ url: "/rpc", method: "POST", body: { method: "media.list", conversationId: "c1" } }));
    expect(offline.filter((src) => src !== undefined && !held(src))).toEqual([]);
    expect(offline.filter(held).length).toBeGreaterThan(0);
  });

  it("back: «Riprova» reads once; answered, what came meanwhile shows, what is held stays held", async () => {
    const before = srcs();
    answer(200, [a4, a3, a2, a1]);
    click(all(tree, classed("media-retry"))[0]);
    await settle();
    draw();
    expect(requests).toHaveLength(4);
    expect(state()).toEqual([]);
    expect(srcs()).toEqual([before[0], before[1], T("a3"), T("a4")]);
  });

  it("a capture finishing after the offline repaint shows its picture with no further interaction (MV3-A1)", async () => {
    // a4 decoded online; its encoding is still running when the unfold's read is not answered.
    encoder.hold = true;
    tile("a4")!.props!.children[0].props.onLoad({ currentTarget: IMG });
    context.visible = false;
    draw();
    noAnswer();
    context.visible = true;
    draw();
    await settle();
    draw();
    expect(state()).toEqual(["Studio non è raggiungibile ora: restano le immagini già caricate.Riprova"]);
    expect(srcs()[3]).toBeUndefined();
    expect(said()).toEqual(["non caricata", "non caricata"]);
    const asked = redraws.asked;
    // The encoding finishes: the page is told to draw again, by itself, and the tile shows the picture.
    encoder.hold = false;
    encoder.release();
    await settle();
    expect(redraws.asked).toBeGreaterThan(asked);
    draw();
    expect(held(srcs()[3])).toBe(true);
    expect(said()).toEqual(["non caricata"]);
    expect(requests).toHaveLength(5);
  });

  it("online, a capture finishing changes nothing and asks nothing again", async () => {
    answer(200, [a4, a3, a2, a1]);
    click(all(tree, classed("media-retry"))[0]);
    await settle();
    draw();
    expect(requests).toHaveLength(6);
    expect(srcs()[2]).toBe(T("a3"));
    encoder.hold = true;
    tile("a3")!.props!.children[0].props.onLoad({ currentTarget: IMG });
    const asked = redraws.asked;
    encoder.hold = false;
    encoder.release();
    await settle();
    // Held, but no redraw asked and no request: the tile keeps showing what it shows until the page next draws.
    expect(redraws.asked).toBe(asked);
    expect(requests).toHaveLength(6);
    draw();
    expect(held(srcs()[2])).toBe(true);
    expect(requests).toHaveLength(6);
  });

  it("an unreadable record on a chat that is there (422): the read failed, the grid stays, «Riprova» (MV2-A1)", async () => {
    const before = srcs();
    answer(422, undefined, "Cadrega non riesce a leggere il record richiesto: x.");
    context.visible = false;
    draw();
    context.visible = true;
    draw();
    await settle();
    draw();
    expect(requests).toHaveLength(7);
    expect(state()).toEqual(["Questa lettura non è riuscita su Studio: restano le immagini già caricate.Riprova"]);
    expect(all(tree, (n) => n.props?.["data-media-chat"] === "c1")).toHaveLength(1);
    expect(srcs()).toEqual(before);
  });

  it("unfolded while an older read is on its way: it asks again, and the latest asked is what shows (MV2-A3)", async () => {
    const a5 = image("a5", "user");
    // «Riprova»: Studio produced its answer, held on the way.
    const older = later();
    click(all(tree, classed("media-retry"))[0]);
    draw();
    // Folded; Studio gets another image; unfolded before the older answer arrives.
    context.visible = false;
    draw();
    const newer = later();
    context.visible = true;
    draw();
    expect(requests).toHaveLength(9);
    older([a4, a3, a2, a1]);
    await settle();
    draw();
    // The older answer is not taken: still the failed read's state, and no a5.
    expect(state()).toEqual(["Questa lettura non è riuscita su Studio: restano le immagini già caricate.Riprova"]);
    newer([a5, a4, a3, a2, a1]);
    await settle();
    draw();
    expect(state()).toEqual([]);
    expect(tiles().map((t) => t["data-media-id"])).toEqual(["a1", "a2", "a3", "a4", "a5"]);
  });

  it("the chat retired on that Computer: only its «no such chat» says so, and its images go (MV-A3)", async () => {
    answer(400);
    context.visible = false;
    draw();
    context.visible = true;
    draw();
    await settle();
    draw();
    expect(requests).toHaveLength(10);
    expect(state()).toEqual(["Questa chat non c'è più su Studio.Riprova"]);
    expect(all(tree, (n) => n.props?.["data-media-chat"] !== undefined)).toEqual([]);
  });

  it("over the whole session: only that chat's list, only its images' thumbnails, no socket, no general client (MV-A1)", () => {
    expect(requests.every((r) => r.url === "/rpc" && r.method === "POST" && JSON.stringify(r.body) === JSON.stringify({ method: "media.list", conversationId: "c1" }))).toBe(true);
    expect([...bound].filter((src) => !held(src)).sort()).toEqual([T("a1"), T("a2"), T("a3"), T("a4"), T("a5")].sort());
    expect(sockets).toEqual([]);
    expect(general.asked).toEqual([]);
  });
});
