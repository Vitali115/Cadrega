import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { voiceSettingsSchema } from "@cadrega/contracts";

const fixture = vi.hoisted(() => ({
  channel: undefined as unknown as EventEmitter,
  shell: undefined as unknown as import("node:stream").Duplex,
  sent: [] as string[],
  handlers: new Map<string, (...args: any[]) => unknown>(),
  windows: [] as { title: string; options: { type?: string }; webContents: unknown }[],
  loads: [] as string[],
  switches: new Set(["use-mock-keychain"]),
  policy: [] as string[],
  inspections: [] as string[],
  handoffs: [] as string[],
  register: vi.fn(() => true),
  unregister: vi.fn(),
  hideDock: vi.fn(),
  app: undefined as unknown as EventEmitter & { ready(): void },
}));

vi.mock("node:net", async (load) => {
  const real = await load<typeof import("node:net")>();
  const { Duplex } = await import("node:stream");
  class FakeShellSocket extends Duplex {
    constructor() { super(); fixture.shell = this; }
    _read() {}
    _write(data: Buffer, _encoding: string, done: () => void) {
      fixture.sent.push(data.toString());
      done();
    }
  }
  return { ...real, Socket: FakeShellSocket };
});

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  let ready = false;
  let readyNow!: () => void;
  const whenReady = new Promise<void>((resolve) => { readyNow = resolve; });
  const paths = new Map<string, string>();
  const emitter = new EventEmitter();
  fixture.app = Object.assign(emitter, {
    isPackaged: false,
    isReady: () => ready,
    whenReady: () => whenReady,
    ready() { ready = true; emitter.emit("ready"); readyNow(); },
    requestSingleInstanceLock: () => true,
    commandLine: {
      hasSwitch: (name: string) => fixture.switches.has(name),
      appendSwitch: (name: string) => fixture.switches.add(name),
    },
    dock: { hide: fixture.hideDock },
    setActivationPolicy: (policy: string) => fixture.policy.push(policy),
    setName() {},
    setPath: (name: string, value: string) => paths.set(name, value),
    getPath: (name: string) => paths.get(name) ?? process.env.CADREGA_DATA_DIR!,
    quit: vi.fn(), exit: vi.fn(),
  });
  const profile = () => Object.assign(new EventEmitter(), {
    setPermissionCheckHandler() {}, setPermissionRequestHandler() {},
    setDisplayMediaRequestHandler() {}, registerPreloadScript() {},
    webRequest: { onBeforeRequest() {}, onBeforeSendHeaders() {}, onHeadersReceived() {} },
  });
  const session = { defaultSession: profile(), fromPartition: () => {
    const p = profile();
    fixture.app.emit("session-created", p);
    return p;
  } };
  class BrowserWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      id: fixture.windows.length + 1,
      session: session.defaultSession,
      loadURL: async (url: string) => {
        fixture.loads.push(url.split("#")[0]!);
        this.webContents.emit("did-finish-load");
      },
      isDestroyed: () => false, setWindowOpenHandler() {},
      send() {}, setZoomFactor() {}, getZoomFactor: () => 1,
    });
    constructor(readonly options: { title: string; type?: string; show: boolean; focusable: boolean }) {
      super();
      expect(options).toMatchObject({ show: false, focusable: false });
      fixture.windows.push({ title: options.title, options, webContents: this.webContents });
      fixture.app.emit("web-contents-created", {}, this.webContents);
    }
    setIgnoreMouseEvents(ignored: boolean) { expect(ignored).toBe(true); }
    getNativeWindowHandle() { return Buffer.alloc(8); }
    isDestroyed() { return false; }
    setOpacity() {}
    setAlwaysOnTop() { throw new Error("native floating"); }
    setVisibleOnAllWorkspaces() { throw new Error("native Spaces change"); }
    showInactive() {}
  }
  const ipcMain = Object.assign(new EventEmitter(), {
    handle: (channel: string, callback: (...args: any[]) => unknown) => fixture.handlers.set(channel, callback),
  });
  const workArea = { x: 0, y: 0, width: 1440, height: 900 };
  return {
    app: fixture.app, session, ipcMain, BrowserWindow, BaseWindow: BrowserWindow,
    Menu: { setApplicationMenu() {}, buildFromTemplate: (items: unknown[]) => items },
    screen: { getPrimaryDisplay: () => ({ workArea }), getDisplayNearestPoint: () => ({ workArea }) },
    globalShortcut: { register: fixture.register, unregister: fixture.unregister },
    systemPreferences: {}, clipboard: {}, shell: {}, dialog: {}, nativeTheme: {},
    webContents: { getAllWebContents: () => fixture.windows.map(({ webContents }) => webContents) }, nativeImage: {}, WebContentsView: class {}, safeStorage: {},
  };
});

vi.mock("./check-admission", () => ({ verifyShellPeer: () => true }));
vi.mock("./remote", () => ({ loadRemote: () => undefined }));
vi.mock("./redact", async (load) => ({ ...await load<object>(), installConsoleRedaction() {} }));
vi.mock("../../packages/shared/src/desktop-link", async () => {
  const { EventEmitter } = await import("node:events");
  fixture.channel = Object.assign(new EventEmitter(), {
    send(message: { type: string; id: string }) {
      if (message.type === "connect.reconcile") {
        fixture.channel.emit("message", { type: "connect.state", id: message.id, state: "off", bridge: null });
      }
    },
  });
  return { CoreLink: { connect: async () => fixture.channel } };
});
vi.mock("./check-shield", async (load) => {
  const actual = await load<typeof import("./check-shield")>();
  return {
    ...actual,
    connectToParentShell: () => ({ fd: 7, lane: "check" }),
    armCheckShield: (prohibit: () => void) => actual.armCheckShield(prohibit, () => ({
      backstopVersion: () => "cadrega-appkit-backstop-v1",
      observe() {}, lower() {},
      inspect: (stage) => fixture.inspections.push(stage),
    })),
    nativeInteraction: (action: () => unknown, handoff: string) => {
      fixture.handoffs.push(handoff);
      return actual.nativeInteraction(action, handoff);
    },
  };
});

it("boots the armed helper through ready, its first windows and the pill's shortcut IPC", async () => {
  const data = mkdtempSync(join(tmpdir(), "helper-startup-"));
  const listenerSet = new Set(process.listeners("uncaughtException"));
  const key = Symbol.for("cadrega.repository-check-shield");
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const fatal = vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error("exit " + code); });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  try {
    vi.stubEnv("CADREGA_DATA_DIR", data);
    vi.stubEnv("CADREGA_SHELL_SOCKET", join(data, "shell.sock"));
    vi.stubEnv("CADREGA_SHELL_HELPER_SHIELD", "1");
    vi.stubEnv("CADREGA_CHECK_IMAGE", "image");
    vi.stubEnv("CADREGA_CHECK_DATA", "proof");
    await import("./main");
    expect(fixture.policy).toEqual(["prohibited"]);
    fixture.app.ready();
    await vi.waitFor(() => expect(fixture.sent).toContain('{"type":"shield.armed"}\n'));
    const url = "http://127.0.0.1:12121";
    fixture.shell.push(JSON.stringify({ type: "core.ready", url, token: "fixture", link: { path: "/fixture", token: "fixture" } }) + "\n");
    await vi.waitFor(() => expect(fixture.channel.listenerCount("message")).toBeGreaterThan(0));
    fixture.channel.emit("message", { type: "ready", url, token: "fixture" });
    expect(fixture.sent.some((line) => line.includes('"type":"ready"'))).toBe(true);
    expect(fixture.handlers.has("pill.shortcuts")).toBe(true);
    expect(fixture.windows).toHaveLength(0);
    fixture.shell.push(JSON.stringify({ type: "surface.open", id: "overlay#1", epoch: 1, width: 800, height: 600, query: { surface: "overlay" } }) + "\n");
    await vi.waitFor(() => expect(fixture.loads).toContain(url + "/?surface=overlay"));
    expect(fixture.windows).toHaveLength(1);
    expect(fixture.loads).not.toContain(url + "/?overlay=pill");
    vi.advanceTimersByTime(250);
    const pill = fixture.windows.find((window) => window.title?.includes("Pill"));
    expect(pill).toBeDefined();
    vi.advanceTimersByTime(2_000);
    expect(fixture.loads.filter((load) => load.endsWith("?overlay=pill"))).toHaveLength(1);
    expect(pill?.options.type).toBeUndefined();
    const { ipcMain } = await import("electron");
    const contents = pill!.webContents as EventEmitter & { mainFrame?: object; id: number };
    const mainFrame = { url: "", detached: false };
    contents.mainFrame = mainFrame;
    contents.emit("console-message", {
      sourceId: "node:electron/js2c/sandbox_bundle",
      message: "Cannot destructure property 'preloadScripts' of 'binding.startupData' as it is null.",
      frame: mainFrame,
    });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("renderer 2 Electron startupData missing (main frame, blank document)"));
    (ipcMain as EventEmitter).emit("check-shield.preload-ready", { sender: contents, senderFrame: {} });
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining("main-frame guard installed"));
    (ipcMain as EventEmitter).emit("check-shield.preload-ready", { sender: contents, senderFrame: mainFrame });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("renderer 2 main-frame guard installed"));
    const shortcuts = fixture.handlers.get("pill.shortcuts")!;
    for (let update = 0; update < 2; update++) {
      await shortcuts({ sender: pill!.webContents }, { pill: "Alt+Space", voice: "Alt+Shift+Space" });
    }
    // The pill stays hidden until the person enables it.
    expect(voiceSettingsSchema.parse({}).pill).toBe(false);
    await fixture.handlers.get("pill.visible")!({ sender: pill!.webContents }, true);
    expect(fixture.inspections).toContain("before ordering window");
    expect(fixture.inspections).toContain("window ordered");
    expect(fixture.inspections).toContain("ready");
    expect(fixture.inspections.filter((stage) => stage === "window created")).toHaveLength(2);
    expect(fixture.handoffs).toEqual([]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("renderer 2 loaded"));
    const neutralized = log.mock.calls.map(([line]) => String(line)).filter((line) => line.includes(": neutralized: "));
    expect(neutralized.map((line) => line.split(": neutralized: ")[1]!.split(" (")[0])).toEqual([
      "hide the helper Dock icon", "repair the shared open-panel size",
      "configure auxiliary window placement", "use an ordinary auxiliary window", "register a global shortcut",
    ]);
    expect(fixture.register).not.toHaveBeenCalled();
    expect(fixture.unregister).not.toHaveBeenCalled();
    expect(fixture.hideDock).not.toHaveBeenCalled();
    expect(fatal).not.toHaveBeenCalled();
  } finally {
    fixture.shell?.destroy();
    for (const listener of process.listeners("uncaughtException")) {
      if (!listenerSet.has(listener)) process.removeListener("uncaughtException", listener);
    }
    Reflect.deleteProperty(globalThis, key);
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    log.mockRestore();
    fatal.mockRestore();
    rmSync(data, { recursive: true, force: true });
  }
});
