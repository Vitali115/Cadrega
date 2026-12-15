import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { type Server, type Socket } from "node:net";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CERTIFIED_STYLES } from "../../packages/contracts/src/styles";
import { EMBEDDED_CHANNELS, UNIFIED_CHANNELS, unifiedLookSchema, unifiedSnapshotSchema, type UnifiedSnapshot } from "../../packages/contracts/src/unified-window";
import { resetBackgroundForTests } from "./background";
import type { BootRecord } from "./standalone-boot.test.fixture";

/**
 * The one window of Windows and Linux, end to end in its process (unified-window.ts, wired by
 * main.ts and preload.ts): main.ts booted standalone on Linux with Electron's stand-ins
 * (standalone-boot.test.fixture.ts), its IPC captured, a broker that speaks the control protocol on
 * a real local socket, and each Computer's client a stand-in process. What is checked is the
 * security of who may say what (the host page, an embedded Computer's page, any other page), the
 * lazy start, where a click on another Computer's chat lands, the views' visibility, the native
 * shell's restart rule, and that closing the window leaves no process, handler or listener behind.
 */
type Ipc = { handlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>; listeners: Map<string, Set<(event: unknown, ...args: unknown[]) => void>> };
type Child = EventEmitter & { stdin: Writable; exitCode: number | null; signalCode: string | null; ended: boolean; kill(): boolean; pid: number };
type View = { options: { webPreferences: Record<string, unknown> }; contents: FakeContents; bounds?: unknown; visible?: boolean };
type FakeContents = EventEmitter & { id: number; mainFrame: object; sent: unknown[][]; closed: boolean; focused: number; loads: string[]; openHandler?: () => unknown; isDestroyed(): boolean; send(channel: string, ...args: unknown[]): void };
type BeforeRequest = (details: { url: string; method: string; uploadData?: Array<{ bytes?: Buffer }> }, callback: (answer: { cancel?: boolean }) => void) => void;
type Profile = EventEmitter & { name: string; cleared: number; check?: (...args: unknown[]) => boolean; request?: (...args: unknown[]) => void; beforeRequest?: BeforeRequest };

const fixture = vi.hoisted(() => ({
  record: { windows: [], loads: [], overlays: [], calls: [] } as unknown as BootRecord & { forks: unknown[]; channel?: EventEmitter & { listenerCount(e: string): number } },
  ipc: { handlers: new Map(), listeners: new Map() } as Ipc,
  views: [] as View[],
  profiles: new Map<string, Profile>(),
  brokers: [] as Array<{ data: string; child: Child; server: Server; token: string; hellos: number; refused: number; watches: number; sockets: Socket[] }>,
  clients: [] as Array<{ pairing: string; port?: number; child: Child; url: string }>,
  opened: [] as string[],
  /** What the emulated broker says on `directory.watch`. */
  said: [] as unknown[],
  contentsIds: 1000,
  /** The global shortcuts taken, and the windows shown without activation (the pill's way). */
  shortcuts: [] as string[],
  shownInactive: [] as string[],
}));

function child(onEnd?: () => void): Child {
  const c = Object.assign(new EventEmitter(), {
    exitCode: null as number | null,
    signalCode: null as string | null,
    ended: false,
    pid: 4000 + fixture.clients.length,
    stdin: new Writable({ write: (_chunk, _enc, done) => done(), final: (done) => { c.ended = true; done(); setImmediate(() => c.exit(0)); } }),
    exit(code: number | null, signal: string | null = null) {
      if (c.exitCode !== null || c.signalCode !== null) return;
      c.exitCode = code;
      c.signalCode = signal;
      onEnd?.();
      c.emit("exit", code, signal);
    },
    kill() {
      c.exit(null, "SIGTERM");
      return true;
    },
  });
  return c as Child & { exit(code: number | null, signal?: string | null): void };
}

vi.mock("electron", async () => {
  const { electronStandIn, permissive } = await import("./standalone-boot.test.fixture");
  const base = electronStandIn(fixture.record);
  const ipcMain = permissive({
    handle: (channel: string, run: (event: unknown, ...args: unknown[]) => unknown) => void fixture.ipc.handlers.set(channel, run),
    removeHandler: (channel: string) => void fixture.ipc.handlers.delete(channel),
    on(channel: string, run: (event: unknown, ...args: unknown[]) => void) {
      if (!fixture.ipc.listeners.has(channel)) fixture.ipc.listeners.set(channel, new Set());
      fixture.ipc.listeners.get(channel)!.add(run);
      return ipcMain;
    },
    removeListener(channel: string, run: (event: unknown, ...args: unknown[]) => void) {
      fixture.ipc.listeners.get(channel)?.delete(run);
      return ipcMain;
    },
  });
  const contents = (): FakeContents => {
    let destroyed = false;
    const c = Object.assign(new EventEmitter(), {
      id: ++fixture.contentsIds,
      mainFrame: {},
      sent: [] as unknown[][],
      closed: false,
      focused: 0,
      loads: [] as string[],
      openHandler: undefined as undefined | (() => unknown),
      isDestroyed: () => destroyed,
      close() {
        destroyed = true;
        c.closed = true;
      },
      focus() {
        c.focused++;
      },
      send(channel: string, ...args: unknown[]) {
        c.sent.push([channel, ...args]);
      },
      setWindowOpenHandler(handler: () => unknown) {
        c.openHandler = handler;
      },
      loadURL: async (url: string) => void c.loads.push(url),
      getZoomFactor: () => 1,
      getURL: () => "",
    });
    return c;
  };
  class WebContentsView {
    webContents = contents();
    constructor(options: View["options"]) {
      const view: View = { options, contents: this.webContents };
      fixture.views.push(view);
      Object.assign(this, { setBounds: (b: unknown) => (view.bounds = b), setVisible: (v: boolean) => (view.visible = v) });
    }
  }
  // The app's window, with the content view the one window places its Computers' views in. As
  // Electron's: a view added again is moved to the top, never counted twice.
  class BrowserWindow extends (base.BrowserWindow as unknown as new (options: Record<string, unknown>) => object) {
    contentView = {
      children: [] as unknown[],
      addChildView(v: unknown) {
        this.children = [...this.children.filter((x) => x !== v), v];
      },
      removeChildView(v: unknown) {
        this.children = this.children.filter((x) => x !== v);
      },
    };
    showInactive() {
      fixture.shownInactive.push(String((this as unknown as { options: { title?: unknown } }).options.title ?? ""));
    }
  }
  const profile = (name: string): Profile => {
    // The app's own partitions (the browser's) are the fixture's; a Computer's view's are recorded here.
    if (!name.startsWith("persist:cadrega-computer-")) return base.session.fromPartition() as never;
    const known = fixture.profiles.get(name);
    if (known) return known;
    const p = Object.assign(new EventEmitter(), {
      name,
      cleared: 0,
      setPermissionCheckHandler(fn: (...args: unknown[]) => boolean) {
        p.check = fn;
      },
      setPermissionRequestHandler(fn: (...args: unknown[]) => void) {
        p.request = fn;
      },
      webRequest: {
        onBeforeRequest(fn: BeforeRequest) {
          p.beforeRequest = fn;
        },
      },
      clearStorageData: async () => void p.cleared++,
    }) as Profile;
    fixture.profiles.set(name, p);
    return p;
  };
  const globalShortcut = { ...base.globalShortcut, register: (accelerator: string) => (fixture.shortcuts.push(accelerator), true) };
  return { ...base, ipcMain, WebContentsView, BrowserWindow, BaseWindow: BrowserWindow, globalShortcut, session: { ...base.session, fromPartition: profile } };
});
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  const { coreChannel } = await import("./standalone-boot.test.fixture");
  return { ...real, fork: () => (fixture.record.channel = coreChannel() as never) };
});
vi.mock("./check-shield", async (load) => ({
  ...(await load<typeof import("./check-shield")>()),
  connectToParentShell: () => {
    throw new Error("no shell admission off macOS");
  },
  failShield: (why: unknown) => {
    throw new Error(`failShield ${String(why)}`);
  },
}));
vi.mock("./redact", async (load) => ({ ...(await load<object>()), installConsoleRedaction() {} }));
// The real powers.ts (pairings read from a real folder, the embedded permissions, loadPage), but no
// process: the broker is one that speaks the protocol here, the clients and windows stand-ins.
vi.mock("./powers", async (load) => {
  const real = await load<typeof import("./powers")>();
  const { createServer: listen } = await import("node:net");
  const { createInterface: lines } = await import("node:readline");
  const { mkdtempSync: temp, rmSync: remove } = await import("node:fs");
  const { join: path } = await import("node:path");
  return {
    ...real,
    startConnectBroker: async (_who: unknown, data: string) => {
      const folder = temp("/tmp/uw-broker-");
      const socket = path(folder, "b.sock");
      const token = "ab".repeat(32);
      const entry = { data, child: undefined as unknown as Child, server: undefined as unknown as Server, token, hellos: 0, refused: 0, watches: 0, sockets: [] as Socket[] };
      entry.server = listen((s) => {
        entry.sockets.push(s);
        let hello = false;
        lines({ input: s }).on("line", (line) => {
          const message = JSON.parse(line) as { type: string; token?: string };
          if (!hello) {
            if (message.type !== "hello" || message.token !== token) {
              entry.refused++;
              return void s.destroy();
            }
            hello = true;
            entry.hellos++;
            return void s.write(JSON.stringify({ type: "welcome" }) + "\n");
          }
          if (message.type === "directory.watch") {
            entry.watches++;
            for (const frame of fixture.said) s.write(JSON.stringify(frame) + "\n");
          }
        });
        s.on("error", () => {});
      });
      await new Promise<void>((resolve) => entry.server.listen(socket, resolve));
      entry.child = child(() => {
        for (const s of entry.sockets) s.destroy();
        entry.server.close();
      });
      fixture.brokers.push(entry);
      return { child: entry.child, socket, token, cleanup: () => remove(folder, { recursive: true, force: true }) };
    },
    startComputerClient: async (_who: unknown, pairing: string, _module: unknown, port?: number) => {
      const n = fixture.clients.length;
      const url = `http://127.0.0.1:${port ?? 4100 + n}`;
      const entry = { pairing, port, child: child(), url };
      fixture.clients.push(entry);
      return { child: entry.child, ready: { url, token: `door-secret-${n}`, link: { path: "/tmp/none.sock", token: "link" } } };
    },
    openComputerWindow: async (_who: unknown, _shell: unknown, key: string) => {
      fixture.opened.push(key);
      return Object.assign(child(), { said: () => "", started: Promise.resolve() });
    },
  };
});

const A = Buffer.alloc(32, 1).toString("base64url");
const B = Buffer.alloc(32, 2).toString("base64url");
const START = "0123456789abcdef";
const status = (over: Record<string, unknown> = {}) => ({ reach: { state: "reachable", road: "direct" }, access: { state: "ok" }, version: { state: "same", here: "3.5" }, ...over });
const computersFrame = (list: Array<[string, string, Record<string, unknown>?]>) => ({ type: "computers", list: list.map(([pin, name, st]) => ({ computer: pin, name, incarnation: "1:2:3", status: st ?? status() })) });
const row = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: id, cwd: "/w", provider: "codex", state: "idle", updatedAt: 1, waiting: false, ...extra });

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const data = mkdtempSync("/tmp/uw-data-");
const pairingFile = (pin: string) => join(data, "connect", "computers", `${pin}.json`);
function pair(pin: string, name: string) {
  mkdirSync(join(data, "connect", "computers"), { recursive: true, mode: 0o700 });
  writeFileSync(pairingFile(pin), JSON.stringify({ name, pin, identity: "../identity", remote: "127.0.0.1:9" }), { mode: 0o600 });
}

// ── The IPC as a page reaches it ─────────────────────────────────────────────────────────────────
const eventOf = (sender: { mainFrame: object }, frame: object = sender.mainFrame) => ({ sender, senderFrame: frame, returnValue: undefined as unknown });
async function invoke(channel: string, sender: { mainFrame: object }, ...args: unknown[]) {
  const run = fixture.ipc.handlers.get(channel);
  if (!run) throw new Error(`no handler for ${channel}`);
  return run(eventOf(sender), ...args);
}
function sendSync(channel: string, sender: { mainFrame: object }, ...args: unknown[]) {
  const event = eventOf(sender);
  for (const run of fixture.ipc.listeners.get(channel) ?? []) run(event, ...args);
  return event.returnValue;
}
const send = (channel: string, sender: { mainFrame: object }, ...args: unknown[]) => void sendSync(channel, sender, ...args);

let host: FakeContents & { getZoomFactor(): number };
let hostWindow: { contentView: { children: unknown[] } } & EventEmitter;
let stranger: FakeContents;
const pushed: unknown[][] = [];
const snapshot = async () => unifiedSnapshotSchema.parse(await invoke(UNIFIED_CHANNELS.snapshot, host)) as UnifiedSnapshot;
const computerOf = async (pin: string) => (await snapshot()).computers.find((c) => c.pin === pin);
const lastView = () => fixture.views.at(-1)!;

beforeAll(async () => {
  pair(A, "Mini A");
  pair(B, "Studio B");
  fixture.said = [
    computersFrame([[A, "Mini A"], [B, "Studio B"]]),
    { type: "catalog", computer: A, incarnation: "1:2:3", generation: { start: START, n: 1 }, live: true, total: 2, rows: [row("c1"), row("bot1", { bot: { name: "Ada", label: "aiuto", shape: "pebble", color: "blue" } })], activity: { working: 0, waiting: 0 } },
  ];
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  vi.stubEnv("CADREGA_DATA_DIR", data);
  vi.stubEnv("CADREGA_SHELL_SOCKET", "");
  vi.stubEnv("CADREGA_WINDOW_FRAME", "");
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  await import("./main");
  fixture.record.ready();
  await vi.waitFor(() => expect(fixture.record.channel?.listenerCount("message")).toBeGreaterThan(0));
  fixture.record.channel!.emit("message", { type: "ready", url: "http://127.0.0.1:12121", token: "fixture" });
  const main = fixture.record.windows.find(({ options }) => options.title === "Cadrega 3")!;
  if (!main) throw new Error(`the app's window was not made: ${JSON.stringify((console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => c.map(String).join(" ")).slice(-5))}`);
  hostWindow = main.window as never;
  host = main.window.webContents as never;
  // What the host page is pushed.
  (host as unknown as { send: (channel: string, ...args: unknown[]) => void }).send = (channel, ...args) => void pushed.push([channel, ...args]);
  // The host window is ready before the auxiliary page used as an unrelated sender.
  hostWindow.emit("ready-to-show");
  await vi.waitFor(() => expect(fixture.record.windows.length).toBeGreaterThan(1));
  stranger = fixture.record.windows.find(({ options }) => options.title !== "Cadrega 3")!.window.webContents as never;
}, 30_000);

afterAll(() => {
  for (const b of fixture.brokers) b.server.close();
  Object.defineProperty(process, "platform", platform);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(data, { recursive: true, force: true });
});

describe("the host page alone is the one window's host", () => {
  it("answers the host page, refuses any other page, and reads the broker with its token", async () => {
    expect(sendSync(UNIFIED_CHANNELS.hello, host)).toBe(true);
    expect(sendSync(UNIFIED_CHANNELS.hello, stranger)).toBe(false);
    // A subframe of the host page is not the host page.
    expect(sendSync(UNIFIED_CHANNELS.hello, host, ...[])).toBe(true);
    const sub = eventOf(host, {});
    for (const run of fixture.ipc.listeners.get(UNIFIED_CHANNELS.hello)!) run(sub);
    expect(sub.returnValue).toBe(false);
    await expect(invoke(UNIFIED_CHANNELS.snapshot, stranger)).rejects.toThrow(/Solo la pagina/);
    await vi.waitFor(async () => expect((await snapshot()).computers.map((c) => c.pin)).toEqual([A, B]), { timeout: 5000 });
    // One broker, on this data folder, authenticated once with its token, its directory asked.
    expect(fixture.brokers).toHaveLength(1);
    expect(fixture.brokers[0]).toMatchObject({ data, hellos: 1, refused: 0, watches: 1 });
    const a = (await computerOf(A))!;
    expect(a).toMatchObject({ name: "Mini A", live: true, viewState: "closed", readable: true });
    // The host page was pushed the snapshot, whole, in the contract's form.
    const lastPushed = () => unifiedSnapshotSchema.parse(pushed.filter(([c]) => c === UNIFIED_CHANNELS.changed).at(-1)?.[1]);
    await vi.waitFor(() => expect(lastPushed().computers.map((c) => c.pin)).toEqual([A, B]));
    expect(a.rows.find((r) => r.id === "bot1")?.bot).toMatchObject({ shape: "pebble", color: "blue" });
  });

  it("starts no client and no view before a Computer is chosen", () => {
    expect(fixture.clients).toEqual([]);
    expect(fixture.views).toEqual([]);
  });
});

describe("a Computer chosen", () => {
  it("gets its own client and a sandboxed view in its own partition, with nothing but its pin in its arguments", async () => {
    const after = (await invoke(UNIFIED_CHANNELS.select, host, { kind: "computer", pin: A, chatId: "c1", action: "chat" })) as UnifiedSnapshot;
    expect(after.active).toEqual({ kind: "computer", pin: A, chatId: "c1", action: "chat" });
    await vi.waitFor(() => expect(fixture.views).toHaveLength(1));
    expect(fixture.clients).toHaveLength(1);
    expect(fixture.clients[0]).toMatchObject({ pairing: pairingFile(A), port: undefined });
    const { options, contents } = lastView();
    expect(options.webPreferences).toMatchObject({
      partition: `persist:cadrega-computer-${A}`,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: true,
      webviewTag: false,
      // Its pin and the window's own controls (the overlay of Windows and Linux): nothing secret.
      additionalArguments: [`--cadrega-embedded-computer=${A}`, "--cadrega-window-controls=overlay"],
    });
    expect(String(options.webPreferences.preload)).toMatch(/preload\.cjs$/);
    expect(JSON.stringify(options)).not.toContain("door-secret");
    // Its page: this Mac's entry point at its client's door, the door's secret in the fragment only.
    expect(contents.loads).toEqual(["http://127.0.0.1:4100/?embeddedComputer=1#door-secret-0"]);
    expect(hostWindow.contentView.children).toHaveLength(1);
    expect(contents.openHandler?.()).toEqual({ action: "deny" });
    expect((await computerOf(A))?.viewState).toBe("starting");
  });

  it("is shown once its page is there, in the place the host gave, its zoom applied", async () => {
    const view = lastView();
    expect(view.visible).toBe(false);
    view.contents.emit("dom-ready");
    expect((await computerOf(A))?.viewState).toBe("ready");
    // No place yet: still hidden.
    expect(view.visible).toBe(false);
    host.getZoomFactor = () => 1.25;
    send(UNIFIED_CHANNELS.bounds, host, { x: 300.4, y: -5, width: 800, height: 600.6 });
    // Clamped to whole CSS pixels first (300, 0, 800, 601), then the zoom.
    expect(view).toMatchObject({ visible: true, bounds: { x: 375, y: 0, width: 1000, height: 751 } });
    host.getZoomFactor = () => 1;
    send(UNIFIED_CHANNELS.bounds, host, { x: 300, y: 50, width: 800, height: 600 });
    expect(view.bounds).toEqual({ x: 300, y: 50, width: 800, height: 600 });
    // Bounds that do not read change nothing.
    send(UNIFIED_CHANNELS.bounds, host, { x: Infinity, y: 0, width: 1, height: 1 });
    send(UNIFIED_CHANNELS.bounds, host, "nope");
    expect(view.bounds).toEqual({ x: 300, y: 50, width: 800, height: 600 });
  });

  it("lands on the chat clicked once its page listens, and only then", async () => {
    const { contents } = lastView();
    expect(contents.sent.filter(([c]) => c === EMBEDDED_CHANNELS.navigate)).toEqual([]);
    // Another page saying it listens changes nothing for this one.
    send(EMBEDDED_CHANNELS.ready, stranger);
    expect(contents.sent).toEqual([]);
    send(EMBEDDED_CHANNELS.ready, contents);
    expect(contents.sent).toEqual([[EMBEDDED_CHANNELS.navigate, { chatId: "c1", action: "chat" }]]);
    // Listening, a new click goes at once; a new document listens again before it hears.
    await invoke(UNIFIED_CHANNELS.select, host, { kind: "computer", pin: A, botId: "bot1", action: "bot" });
    expect(contents.sent.at(-1)).toEqual([EMBEDDED_CHANNELS.navigate, { botId: "bot1", action: "bot" }]);
    contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    await invoke(UNIFIED_CHANNELS.select, host, { kind: "computer", pin: A, action: "new-chat" });
    await invoke(UNIFIED_CHANNELS.select, host, { kind: "computer", pin: A, chatId: "c1" });
    expect(contents.sent).toHaveLength(2);
    send(EMBEDDED_CHANNELS.ready, contents);
    // The latest click alone.
    expect(contents.sent.at(-1)).toEqual([EMBEDDED_CHANNELS.navigate, { chatId: "c1" }]);
    expect(contents.sent).toHaveLength(3);
    expect(fixture.clients).toHaveLength(1);
  });

  it("is hidden under the host's overlays, when this machine is shown, and with no room", async () => {
    const view = lastView();
    send(UNIFIED_CHANNELS.overlay, host, "menu", true);
    send(UNIFIED_CHANNELS.overlay, host, "sheet", true);
    expect(view.visible).toBe(false);
    expect((await snapshot()).overlayHidden).toBe(true);
    send(UNIFIED_CHANNELS.overlay, host, "menu", false);
    expect(view.visible).toBe(false);
    send(UNIFIED_CHANNELS.overlay, host, "sheet", false);
    expect(view.visible).toBe(true);
    // Tokens that do not read are not counted.
    send(UNIFIED_CHANNELS.overlay, host, "bad token!", true);
    send(UNIFIED_CHANNELS.overlay, host, "ok", "yes");
    expect(view.visible).toBe(true);
    await invoke(UNIFIED_CHANNELS.select, host, { kind: "here" });
    expect(view.visible).toBe(false);
    await invoke(UNIFIED_CHANNELS.select, host, { kind: "computer", pin: A });
    expect(view.visible).toBe(true);
    expect(view.contents.focused).toBeGreaterThan(0);
    const focused = view.contents.focused;
    resetBackgroundForTests(true);
    try {
      await invoke(UNIFIED_CHANNELS.select, host, { kind: "computer", pin: A });
      expect(view.contents.focused).toBe(focused);
    } finally {
      resetBackgroundForTests(false);
    }
    send(UNIFIED_CHANNELS.bounds, host, { x: 0, y: 0, width: 0, height: 600 });
    expect(view.visible).toBe(false);
    send(UNIFIED_CHANNELS.bounds, host, { x: 300, y: 50, width: 800, height: 600 });
    expect(view.visible).toBe(true);
  });
});

describe("this device's look and the window's controls, on every embedded page", () => {
  const fume = CERTIFIED_STYLES.find((style) => style.id === "fume")!;
  const LOOK = {
    theme: "light",
    appearance: { font: "system", themes: { light: { preset: "custom", accent: "#ff3366", surface: "#fafafa", ink: "#111111", contrast: 60 } } },
    style: fume,
  };
  const looks = (contents: FakeContents) => contents.sent.filter(([channel]) => channel === EMBEDDED_CHANNELS.look).map(([, look]) => look);
  const corners = (contents: FakeContents) => contents.sent.filter(([channel]) => channel === EMBEDDED_CHANNELS.controls).map(([, said]) => said);

  it("takes the look from the host page alone, read whole, and pushes it at once to the page shown", () => {
    const { contents } = lastView();
    expect(looks(contents)).toEqual([]);
    // Not a look: "system" is the host's to resolve, an unknown key or colour is refused whole.
    send(UNIFIED_CHANNELS.look, host, { theme: "system" });
    send(UNIFIED_CHANNELS.look, host, { ...LOOK, extra: 1 });
    send(UNIFIED_CHANNELS.look, host, { ...LOOK, appearance: { themes: { light: { accent: "red", surface: "#fafafa", ink: "#111111" } } } });
    send(UNIFIED_CHANNELS.look, host, "dark");
    expect(looks(contents)).toEqual([]);
    // The embedded page, any other page, a subframe of the host: never this device's look.
    send(UNIFIED_CHANNELS.look, contents, LOOK);
    send(UNIFIED_CHANNELS.look, stranger, LOOK);
    for (const run of fixture.ipc.listeners.get(UNIFIED_CHANNELS.look)!) run(eventOf(host, {}), LOOK);
    expect(looks(contents)).toEqual([]);
    send(UNIFIED_CHANNELS.look, host, LOOK);
    expect(looks(contents)).toEqual([unifiedLookSchema.parse(LOOK)]);
    // Flat or Cadrega's own: null, as the contract says them.
    send(UNIFIED_CHANNELS.look, host, { theme: "dark", appearance: null, style: null });
    expect(looks(contents).at(-1)).toEqual({ theme: "dark", appearance: null, style: null });
    send(UNIFIED_CHANNELS.look, host, LOOK);
  });

  it("gives the latest look again when the page listens, and to each new document as it is there", () => {
    const view = lastView();
    const before = looks(view.contents).length;
    send(EMBEDDED_CHANNELS.ready, view.contents);
    expect(looks(view.contents)).toHaveLength(before + 1);
    expect(looks(view.contents).at(-1)).toEqual(unifiedLookSchema.parse(LOOK));
    // Another page saying it listens changes nothing for this one.
    send(EMBEDDED_CHANNELS.ready, stranger);
    expect(looks(view.contents)).toHaveLength(before + 1);
    // A new document: its look at its `dom-ready`, before the window places it again.
    view.contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    view.contents.emit("dom-ready");
    expect(looks(view.contents)).toHaveLength(before + 2);
    send(EMBEDDED_CHANNELS.ready, view.contents);
  });

  it("keeps the page's corner under the window's controls clear, measured from the host's titlebar area", () => {
    const view = lastView();
    expect(corners(view.contents)).toEqual([]);
    // The host's titlebar may draw on 962 of its 1100 CSS pixels, 50 tall: the controls take the rest.
    send(UNIFIED_CHANNELS.controls, host, { x: 0, y: 0, width: 962, height: 50 });
    // The view starts under the titlebar's band (y 50): nothing of it is under the controls.
    expect(corners(view.contents)).toEqual([]);
    send(UNIFIED_CHANNELS.bounds, host, { x: 300, y: 0, width: 800, height: 650 });
    expect(corners(view.contents)).toEqual([{ right: 138 }]);
    // The same again says nothing; another page's word changes nothing.
    send(UNIFIED_CHANNELS.bounds, host, { x: 300, y: 0, width: 800, height: 650 });
    send(UNIFIED_CHANNELS.controls, view.contents, { x: 0, y: 0, width: 100, height: 50 });
    send(UNIFIED_CHANNELS.controls, stranger, null);
    send(UNIFIED_CHANNELS.controls, host, "nope");
    expect(corners(view.contents)).toEqual([{ right: 138 }]);
    // A new document keeps no corner until told, at its dom-ready.
    view.contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    view.contents.emit("dom-ready");
    expect(corners(view.contents)).toEqual([{ right: 138 }, { right: 138 }]);
    send(EMBEDDED_CHANNELS.ready, view.contents);
    // No overlay any more (a native frame, a window manager without one): nothing to keep clear.
    send(UNIFIED_CHANNELS.controls, host, null);
    expect(corners(view.contents).at(-1)).toEqual({ right: 0 });
    send(UNIFIED_CHANNELS.bounds, host, { x: 300, y: 50, width: 800, height: 600 });
  });

  it("comes on screen above whatever of this machine's pages joined the window meanwhile", async () => {
    const view = lastView();
    const mine = () => hostWindow.contentView.children.findIndex((child) => (child as { webContents?: unknown }).webContents === view.contents);
    await invoke(UNIFIED_CHANNELS.select, host, { kind: "here" });
    expect(view.visible).toBe(false);
    // One of this machine's pages (its browser's, its floating chat) joins the window over it.
    const page = { webContents: {} };
    hostWindow.contentView.children.push(page);
    await invoke(UNIFIED_CHANNELS.select, host, { kind: "computer", pin: A });
    expect(view.visible).toBe(true);
    expect(mine()).toBe(hostWindow.contentView.children.length - 1);
    hostWindow.contentView.children = hostWindow.contentView.children.filter((child) => child !== page);
    expect(hostWindow.contentView.children).toHaveLength(1);
  });
});

describe("an embedded Computer's page is that Computer's, never the app's", () => {
  it("is refused every host channel", async () => {
    const { contents } = lastView();
    for (const [channel, args] of [
      [UNIFIED_CHANNELS.snapshot, []],
      [UNIFIED_CHANNELS.select, [{ kind: "here" }]],
      [UNIFIED_CHANNELS.closeView, [A]],
      [UNIFIED_CHANNELS.openInNewWindow, [A]],
      [UNIFIED_CHANNELS.refresh, []],
    ] as const)
      await expect(invoke(channel, contents, ...args), channel).rejects.toThrow(/Solo la pagina/);
    send(UNIFIED_CHANNELS.overlay, contents, "x", true);
    send(UNIFIED_CHANNELS.bounds, contents, { x: 0, y: 0, width: 0, height: 0 });
    expect(lastView().visible).toBe(true);
    expect((await snapshot()).overlayHidden).toBe(false);
    expect(sendSync(UNIFIED_CHANNELS.hello, contents)).toBe(false);
    expect(fixture.opened).toEqual([]);
  });

  it("is that Computer by its view: its name and pin, inside the window, no drafts key, no arbiter", () => {
    const { contents } = lastView();
    expect(sendSync(EMBEDDED_CHANNELS.hello, contents)).toEqual({ pin: A, name: "Mini A" });
    expect(sendSync("desktop.computer", contents)).toBe("Mini A");
    expect(sendSync("desktop.computerPin", contents)).toBe(A);
    expect(sendSync("desktop.inWindow", contents)).toBe(true);
    expect(sendSync("desktop.draftsKey", contents)).toBeNull();
    expect(sendSync("desktop.attempts.hello", contents)).toBeNull();
    // The host page and any other page are this machine's own.
    for (const page of [host, stranger]) {
      expect(sendSync(EMBEDDED_CHANNELS.hello, page)).toBeNull();
      expect(sendSync("desktop.computer", page)).toBeNull();
      expect(sendSync("desktop.computerPin", page)).toBeNull();
      expect(sendSync("desktop.inWindow", page)).toBe(false);
    }
  });

  it("is refused Settings › Computer (computer.admin) and the app's own channels", async () => {
    const { contents } = lastView();
    for (const [channel, args] of [
      ["computers.view", []],
      ["computers.forget", [A]],
      ["computers.open", [A]],
      ["computers.setReachable", [true]],
      ["computers.offer", []],
    ] as const)
      await expect(invoke(channel, contents, ...args), channel).rejects.toThrow(/Solo la pagina/);
    await expect(invoke("files.openLocal", contents, "/", "x")).rejects.toThrow(/Untrusted/);
    expect(await invoke("workspace.openers", contents)).toEqual([]);
    expect(await invoke("workspace.choose", contents)).toBeNull();
    expect(fixture.opened).toEqual([]);
  });

  it("has no permission but writing to the clipboard, and only in its own page, main frame, at its client's door", () => {
    const { contents } = lastView();
    const profile = fixture.profiles.get(`persist:cadrega-computer-${A}`)!;
    const check = (who: unknown, permission: string, origin: string, isMainFrame = true) => profile.check!(who, permission, origin, { isMainFrame });
    expect(check(contents, "clipboard-sanitized-write", "http://127.0.0.1:4100")).toBe(true);
    for (const permission of ["media", "clipboard-read", "notifications", "geolocation", "fullscreen"]) expect(check(contents, permission, "http://127.0.0.1:4100"), permission).toBe(false);
    expect(check(contents, "clipboard-sanitized-write", "http://127.0.0.1:4101")).toBe(false);
    expect(check(contents, "clipboard-sanitized-write", "http://127.0.0.1:4100", false)).toBe(false);
    expect(check(host, "clipboard-sanitized-write", "http://127.0.0.1:4100")).toBe(false);
    const answers: boolean[] = [];
    profile.request!(contents, "media", (yes: boolean) => answers.push(yes), { requestingUrl: "http://127.0.0.1:4100", isMainFrame: true });
    expect(answers).toEqual([false]);
    // A download from it lands nowhere.
    const download = { preventDefault: vi.fn() };
    profile.emit("will-download", download);
    expect(download.preventDefault).toHaveBeenCalled();
  });

  it("asks this machine's browser and floating chat in vain, quietly: never given them, never a stack trace; any other page is still refused", async () => {
    const { contents } = lastView();
    const views = fixture.views.length;
    const chat = randomUUID();
    const placement = { slot: { room: { x: 10, y: 60, width: 500, height: 400 }, panel: { x: 10, y: 10, width: 500, height: 450 } }, context: { conversationId: chat, directory: "/w", projects: [], geometry: { anchor: "right", width: 400, height: 300, minimized: true }, chats: [] } };
    // The browser: unavailable, with nothing in it.
    expect(await invoke("browser.state", contents)).toEqual({ available: false, tabs: [], active: {}, passwordStorage: false });
    expect(await invoke("browser.history", contents, chat)).toEqual([]);
    expect(await invoke("browser.downloads", contents, chat)).toEqual([]);
    expect(await invoke("browser.theme", contents, "dark")).toBeUndefined();
    expect(await invoke("browser.assign", contents, chat, { conversationId: chat, cwd: "/w" })).toBeUndefined();
    expect(await invoke("browser.action", contents, { conversationId: chat, cwd: "/w" }, { type: "navigate", url: "https://example.com/" })).toBeUndefined();
    // The floating chat: nothing, and no view of it made for that page.
    expect(await invoke("chat.place", contents, placement)).toBeUndefined();
    expect(await invoke("chat.draft", contents, { key: "k", draft: { text: "x" } })).toBeUndefined();
    expect(await invoke("chat.size", contents, { anchor: "right", width: 400, shown: 42, height: 42, dx: 0, dy: 0, expanded: false })).toBeUndefined();
    expect(await invoke("chat.emit", contents, { type: "sideChat" })).toBeUndefined();
    expect(fixture.views).toHaveLength(views);
    // Any other page that is not the app's: refused as before (a thrown refusal).
    await expect(invoke("browser.state", stranger)).rejects.toThrow(/Untrusted browser bridge sender/);
    await expect(invoke("browser.history", stranger, chat)).rejects.toThrow(/Untrusted browser bridge sender/);
    await expect(invoke("chat.place", stranger, placement)).rejects.toThrow(/Untrusted chat bridge sender/);
    await expect(invoke("chat.draft", stranger, { key: "k" })).rejects.toThrow(/Untrusted chat bridge sender/);
    expect(fixture.views).toHaveLength(views);
  });

  it("never writes that Computer's look: its appearance and style writes stop on its own session, everything else goes on", async () => {
    const profile = fixture.profiles.get(`persist:cadrega-computer-${A}`)!;
    const door = "http://127.0.0.1:4100";
    const ask = (method: string, url: string, uploadData?: Array<{ bytes?: Buffer }>) =>
      new Promise<{ cancel?: boolean }>((resolve) => profile.beforeRequest!({ url, method, uploadData }, resolve));
    const command = (body: unknown) => [{ bytes: Buffer.from(JSON.stringify(body)) }];
    for (const method of ["appearance.save", "style.activate", "style.botLight", "style.create", "style.delete", "style.name", "style.revert", "style.update"])
      expect(await ask("POST", `${door}/rpc`, command({ method, id: "fume" })), method).toEqual({ cancel: true });
    // Its chats, Bots, tabs, terminals, branches and its look's reads: as the window's.
    for (const method of ["run.start", "queue.send", "bot.create", "workspace.apply", "terminal.open", "git.checkout", "appearance.get", "style.list", "style.get", "style.history"])
      expect(await ask("POST", `${door}/rpc`, command({ method, conversationId: "c1" })), method).toEqual({});
    // A body in pieces is read whole; one it cannot read is not let through; the path as the door reads it.
    const whole = JSON.stringify({ method: "appearance.save", appearance: {} });
    expect(await ask("POST", `${door}/rpc`, [{ bytes: Buffer.from(whole.slice(0, 9)) }, { bytes: Buffer.from(whole.slice(9)) }])).toEqual({ cancel: true });
    expect(await ask("POST", `${door}/rpc`, [{}])).toEqual({ cancel: true });
    expect(await ask("POST", `${door}/%72pc/`, command({ method: "style.update" }))).toEqual({ cancel: true });
    // Not a command at its door: not this rule's.
    expect(await ask("GET", `${door}/rpc`)).toEqual({});
    expect(await ask("POST", `${door}/files`, command({ method: "appearance.save" }))).toEqual({});
    expect(await ask("POST", `${door}/rpc`)).toEqual({});
    expect(await ask("POST", `${door}/rpc`, [{ bytes: Buffer.from("not json") }])).toEqual({});
    expect(await ask("GET", `${door}/assets/app.js`)).toEqual({});
  });

  it("goes only to this Mac's entry points at its client's door", () => {
    const { contents } = lastView();
    for (const [url, refused] of [
      ["https://elsewhere.example/", true],
      ["http://127.0.0.1:4101/", true],
      ["http://127.0.0.1:4100/api/rpc", true],
      ["http://127.0.0.1:4100/", false],
      ["http://127.0.0.1:4100/index.html?x=1", false],
    ] as const) {
      for (const event of ["will-navigate", "will-redirect"]) {
        const details = { url, preventDefault: vi.fn() };
        contents.emit(event, details);
        expect(details.preventDefault.mock.calls.length > 0, `${event} ${url}`).toBe(refused);
      }
    }
    const attach = { preventDefault: vi.fn() };
    contents.emit("will-attach-webview", attach);
    expect(attach.preventDefault).toHaveBeenCalled();
  });

  it("says what it shows, for its own pin, in the form the contract reads", async () => {
    const { contents } = lastView();
    send(EMBEDDED_CHANNELS.selection, contents, { chatId: "c1", isBot: false, title: "c1" });
    send(EMBEDDED_CHANNELS.selection, stranger, { chatId: "other" });
    send(EMBEDDED_CHANNELS.selection, contents, { chatId: "c1", extra: "refused whole" });
    await vi.waitFor(async () => expect((await computerOf(A))?.selection).toEqual({ chatId: "c1", isBot: false, title: "c1" }));
    expect((await computerOf(B))?.selection).toBeUndefined();
  });

  it("pops out into a window of its own, and its view here closes", async () => {
    const view = lastView();
    await expect(invoke(EMBEDDED_CHANNELS.popOut, host)).rejects.toThrow();
    await invoke(EMBEDDED_CHANNELS.popOut, view.contents);
    expect(fixture.opened).toEqual([A]);
    expect(view.contents.closed).toBe(true);
    expect(hostWindow.contentView.children).toEqual([]);
    // Its client asked to end (its stdin closed).
    expect(fixture.clients[0]!.child.ended).toBe(true);
    const snap = await snapshot();
    expect(snap.active).toEqual({ kind: "here" });
    expect(snap.computers.find((c) => c.pin === A)?.viewState).toBe("closed");
    // Its contents are no Computer's any more.
    expect(sendSync("desktop.computer", view.contents)).toBeNull();
  });
});

describe("the pill on Windows and Linux", () => {
  it("is made, but never shown and takes no global shortcut: its page's asks are answered with nothing", async () => {
    expect(fixture.record.windows.some(({ options }) => String(options.title).includes("Pill"))).toBe(true);
    expect(await invoke("pill.visible", stranger, true)).toBeUndefined();
    expect(await invoke("pill.visible", host, true)).toBeUndefined();
    expect(await invoke("pill.shortcuts", stranger, { pill: "Alt+Shift+P", voice: "Alt+Shift+V" })).toBeUndefined();
    expect(fixture.shownInactive).not.toContain("Cadrega 3 · Pill");
    expect(fixture.shortcuts).not.toContain("Alt+Shift+P");
    expect(fixture.shortcuts).not.toContain("Alt+Shift+V");
  });
});

describe("each Computer's client, by the native shell's rule", () => {
  it("restarts after its core changed, on the port it had, then ends for good on another key", async () => {
    await invoke(UNIFIED_CHANNELS.select, host, { kind: "computer", pin: A });
    await vi.waitFor(() => expect(fixture.clients).toHaveLength(2));
    // The port its door had: its page keeps its origin.
    expect(fixture.clients[1]!.port).toBe(4100);
    lastView().contents.emit("dom-ready");
    (fixture.clients[1]!.child as Child & { exit(code: number): void }).exit(3);
    await vi.waitFor(() => expect(fixture.clients).toHaveLength(3));
    expect(fixture.clients[2]!.port).toBe(4100);
    await vi.waitFor(() => expect(fixture.views).toHaveLength(3));
    expect(fixture.views[1]!.contents.closed).toBe(true);
    lastView().contents.emit("dom-ready");
    expect((await snapshot()).active).toEqual({ kind: "computer", pin: A });
    (fixture.clients[2]!.child as Child & { exit(code: number): void }).exit(4);
    await vi.waitFor(async () => expect((await computerOf(A))?.viewState).toBe("error"));
    const snap = await snapshot();
    expect(snap.active).toEqual({ kind: "here" });
    expect(snap.computers.find((c) => c.pin === A)).toMatchObject({ readable: false });
    expect(lastView().contents.closed).toBe(true);
    await expect(invoke(UNIFIED_CHANNELS.select, host, { kind: "computer", pin: A })).rejects.toThrow(/chiave/);
    expect(fixture.clients).toHaveLength(3);
  });
});

describe("pairings and the broker", () => {
  it("a pairing forgotten: its view at once, its partition emptied; no pairing left: no broker", async () => {
    await invoke(UNIFIED_CHANNELS.select, host, { kind: "computer", pin: B });
    await vi.waitFor(() => expect(fixture.clients).toHaveLength(4));
    const view = lastView();
    view.contents.emit("dom-ready");
    unlinkSync(pairingFile(B));
    await invoke(UNIFIED_CHANNELS.refresh, host);
    expect(view.contents.closed).toBe(true);
    expect(fixture.clients[3]!.child.ended).toBe(true);
    expect(fixture.profiles.get(`persist:cadrega-computer-${B}`)?.cleared).toBe(1);
    expect((await snapshot()).computers.map((c) => c.pin)).toEqual([A]);
    expect(fixture.brokers[0]!.child.ended).toBe(false);
    unlinkSync(pairingFile(A));
    await invoke(UNIFIED_CHANNELS.refresh, host);
    expect(fixture.brokers[0]!.child.ended).toBe(true);
    expect((await snapshot()).computers).toEqual([]);
  });

  it("paired again: one broker again, authenticated", async () => {
    fixture.said = [computersFrame([[A, "Mini A"]])];
    pair(A, "Mini A");
    await invoke(UNIFIED_CHANNELS.refresh, host);
    expect(fixture.brokers).toHaveLength(2);
    await vi.waitFor(async () => expect((await snapshot()).computers.map((c) => c.pin)).toEqual([A]));
    expect(fixture.brokers[1]).toMatchObject({ hellos: 1, refused: 0, watches: 1 });
    // Paired again, another key's end no longer holds (another incarnation is another pairing, as the broker says it).
    fixture.brokers[1]!.sockets[0]!.write(JSON.stringify({ ...computersFrame([[A, "Mini A"]]), list: [{ computer: A, name: "Mini A", incarnation: "7:7:7", status: status() }] }) + "\n");
    await vi.waitFor(async () => expect((await computerOf(A))?.readable).toBe(true));
  });

  it("access no longer confirmed: the view goes at once and the window comes back here", async () => {
    await invoke(UNIFIED_CHANNELS.select, host, { kind: "computer", pin: A });
    await vi.waitFor(() => expect(fixture.clients).toHaveLength(5));
    const view = lastView();
    view.contents.emit("dom-ready");
    fixture.brokers[1]!.sockets[0]!.write(JSON.stringify({ type: "computers", list: [{ computer: A, name: "Mini A", incarnation: "7:7:7", status: status({ access: { state: "unconfirmed" } }) }] }) + "\n");
    await vi.waitFor(() => expect(view.contents.closed).toBe(true));
    expect((await snapshot()).active).toEqual({ kind: "here" });
    expect(fixture.clients[4]!.child.ended).toBe(true);
  });
});

describe("closing the window", () => {
  it("leaves no broker, client, view, handler or listener behind", async () => {
    fixture.brokers[1]!.sockets[0]!.write(JSON.stringify({ type: "computers", list: [{ computer: A, name: "Mini A", incarnation: "7:7:7", status: status() }] }) + "\n");
    await vi.waitFor(async () => expect((await computerOf(A))?.readable).toBe(true));
    await invoke(UNIFIED_CHANNELS.select, host, { kind: "computer", pin: A });
    await vi.waitFor(() => expect(fixture.clients).toHaveLength(6));
    const view = lastView();
    hostWindow.emit("closed");
    await vi.waitFor(() => expect(fixture.ipc.handlers.has(UNIFIED_CHANNELS.snapshot)).toBe(false));
    for (const channel of [UNIFIED_CHANNELS.snapshot, UNIFIED_CHANNELS.select, UNIFIED_CHANNELS.closeView, UNIFIED_CHANNELS.openInNewWindow, UNIFIED_CHANNELS.refresh, EMBEDDED_CHANNELS.popOut]) expect(fixture.ipc.handlers.has(channel), channel).toBe(false);
    for (const channel of [UNIFIED_CHANNELS.bounds, UNIFIED_CHANNELS.overlay, UNIFIED_CHANNELS.look, UNIFIED_CHANNELS.controls, EMBEDDED_CHANNELS.hello, EMBEDDED_CHANNELS.ready, EMBEDDED_CHANNELS.selection]) expect(fixture.ipc.listeners.get(channel)?.size ?? 0, channel).toBe(0);
    expect(view.contents.closed).toBe(true);
    await vi.waitFor(() => expect(fixture.clients.every((c) => c.child.exitCode !== null || c.child.signalCode !== null)).toBe(true));
    await vi.waitFor(() => expect(fixture.brokers.every((b) => b.child.exitCode !== null)).toBe(true));
    expect(host.listenerCount("did-start-navigation")).toBe(0);
    // main.ts's own question stays, and now says no: no window is the one window.
    expect(sendSync(UNIFIED_CHANNELS.hello, host)).toBe(false);
    expect(sendSync("desktop.computer", view.contents)).toBeNull();
  });
});

describe("the wiring in main.ts and preload.ts", () => {
  const main = readFileSync(join(__dirname, "main.ts"), "utf8");
  const preload = readFileSync(join(__dirname, "preload.ts"), "utf8");

  it("never counts an embedded page as the app's, and starts the one window only standalone, never in a window on one Computer", () => {
    expect(main).toMatch(/const isApp = \(contents: WebContents \| null \| undefined\) => !!contents && !unified\?\.embeddedOf\(contents\) && !!host\?\.owns\(contents\);/);
    expect(main).toMatch(/if \(window && standalone && !standaloneKey && !unified\)\s+unified = startUnifiedWindow\(/);
    expect(main).toMatch(/if \(standalone\)\s+ipcMain\.on\(UNIFIED_CHANNELS\.hello/);
  });

  it("answers an embedded page's asks of the browser and the floating chat quietly, hides the chat while away, and keeps the pill off screen off macOS", () => {
    expect(main).toMatch(/browser\.embedded = \(contents\) => !!unified\?\.embeddedOf\(contents\);/);
    expect(main).toMatch(/chat\.embedded = \(contents\) => !!unified\?\.embeddedOf\(contents\);/);
    expect(main).toMatch(/chat\.suppressed = \(\) => !!unified\?\.away\(\);/);
    expect(main).toMatch(/onAway: \(\) => chat\?\.relayout\(\),/);
    expect(main).toMatch(/if \(process\.platform !== "darwin" && process\.env\.CADREGA_PILL !== "1"\)/);
    // The pill is still made everywhere (standalone-boot.test.ts).
    expect(main).toMatch(/pill\.create\(\);/);
  });

  it("the preload speaks exactly the contract's channels, and asks nothing new on macOS", () => {
    for (const channel of [...Object.values(UNIFIED_CHANNELS).filter((c) => c !== UNIFIED_CHANNELS.changed), ...Object.values(EMBEDDED_CHANNELS).filter((c) => c !== EMBEDDED_CHANNELS.navigate)])
      expect(preload, channel).toContain(`"${channel}"`);
    expect(preload).toContain(`ipc.on("${UNIFIED_CHANNELS.changed}"`);
    expect(preload).toContain(`ipc.on("${EMBEDDED_CHANNELS.navigate}"`);
    expect(preload).toMatch(/const UNIFIED_HOST =\s+!EMBEDDED &&\s+process\.platform !== "darwin" &&/);
    expect(preload).toMatch(/unified: UNIFIED_HOST \? unifiedBridge\(ipcRenderer\) : undefined/);
    expect(preload).toMatch(/embeddedComputer: EMBEDDED \? embeddedBridge\(ipcRenderer, EMBEDDED\) : undefined/);
    // An embedded page has no arbiter of this process and no Settings › Computer.
    expect(preload).toMatch(/const arbiter = IN_WINDOW && !EMBEDDED \? arbiterBridge\(ipcRenderer\) : undefined;/);
    expect(preload).toMatch(/computers: COMPUTER \? undefined : \{/);
  });
});
