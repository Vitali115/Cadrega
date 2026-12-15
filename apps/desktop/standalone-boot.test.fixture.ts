import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

/**
 * Stand-ins for Electron in the standalone desktop's boot tests (standalone-boot.test.ts,
 * standalone-computer-boot.test.ts): what main.ts and the modules it starts call, recorded; anything
 * else they reach is a method that does nothing. Not a test of Electron: of what main.ts asks of it.
 */
export interface BootRecord {
  windows: Array<{ options: Record<string, unknown>; window: EventEmitter & Record<string, unknown> }>;
  loads: string[];
  overlays: unknown[];
  calls: string[];
  ready(): void;
  app: EventEmitter;
  nativeTheme: EventEmitter & { shouldUseDarkColors: boolean; themeSource: string };
}

/** Any member a stand-in was not given: a method that does nothing (never `then`, so it is not taken for a promise). */
export function permissive<T extends object>(base: T): T {
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (prop in target || typeof prop === "symbol" || prop === "then" || prop === "toJSON") return Reflect.get(target, prop, receiver);
      return () => undefined;
    },
  });
}

export function electronStandIn(record: BootRecord) {
  let readyNow!: () => void;
  const whenReady = new Promise<void>((resolve) => (readyNow = resolve));
  const paths = new Map<string, string>();
  const app = Object.assign(new EventEmitter(), {
    isPackaged: false,
    isReady: () => false,
    whenReady: () => whenReady,
    requestSingleInstanceLock: () => true,
    commandLine: { hasSwitch: () => false, appendSwitch: () => {} },
    dock: { hide: () => record.calls.push("dock.hide") },
    setActivationPolicy: () => record.calls.push("setActivationPolicy"),
    setName() {},
    setPath: (name: string, value: string) => paths.set(name, value),
    getPath: (name: string) => paths.get(name) ?? paths.get("userData")!,
    getAppPath: () => "/repo",
    getVersion: () => "3.5.0",
    quit: () => record.calls.push("quit"),
    exit: (code: number) => record.calls.push(`exit ${code}`),
    getFileIcon: async () => ({ isEmpty: () => true }),
  });
  record.app = app;
  record.ready = () => {
    app.emit("ready");
    readyNow();
  };
  const profile = () =>
    permissive(Object.assign(new EventEmitter(), {
      webRequest: permissive({}),
      protocol: permissive({}),
      cookies: permissive(Object.assign(new EventEmitter(), { get: async () => [] })),
      getUserAgent: () => "Mozilla/5.0",
      getStoragePath: () => paths.get("userData") ?? "",
    }));
  const defaultSession = profile();
  const session = { defaultSession, fromPartition: () => profile(), fromPath: () => profile() };
  let ids = 0;
  const contents = () => {
    const webContents = Object.assign(new EventEmitter(), {
      id: ++ids,
      session: defaultSession,
      mainFrame: { url: "", detached: false },
      loadURL: async (url: string) => {
        record.loads.push(url.split("#")[0]!);
      },
      isDestroyed: () => false,
      isDevToolsOpened: () => false,
      getURL: () => "",
      getZoomFactor: () => 1,
      setWindowOpenHandler() {},
      executeJavaScript: async () => undefined,
    });
    return permissive(webContents);
  };
  class BrowserWindow extends EventEmitter {
    webContents = contents();
    constructor(readonly options: Record<string, unknown>) {
      super();
      const window = permissive(this as unknown as EventEmitter & Record<string, unknown>);
      record.windows.push({ options, window });
      return window as unknown as BrowserWindow;
    }
    isDestroyed() {
      return false;
    }
    isVisible() {
      return false;
    }
    getOpacity() {
      return 1;
    }
    getTitle() {
      return String(this.options.title ?? "");
    }
    getBounds() {
      return { x: 0, y: 0, width: 1450, height: 950 };
    }
    getContentBounds() {
      return { x: 0, y: 0, width: 1450, height: 950 };
    }
    getNativeWindowHandle() {
      return Buffer.alloc(8);
    }
    setTitleBarOverlay(options: unknown) {
      record.overlays.push(options);
    }
    static getAllWindows() {
      return [];
    }
    static fromWebContents() {
      return null;
    }
  }
  const nativeTheme = Object.assign(new EventEmitter(), { shouldUseDarkColors: true, themeSource: "system" });
  record.nativeTheme = nativeTheme;
  const ipcMain = permissive(Object.assign(new EventEmitter(), { handle() {}, removeHandler() {} }));
  const workArea = { x: 0, y: 0, width: 1440, height: 900 };
  return {
    app,
    session,
    ipcMain,
    BrowserWindow,
    BaseWindow: BrowserWindow,
    WebContentsView: class extends EventEmitter {
      webContents = contents();
    },
    Menu: permissive({ setApplicationMenu() {}, buildFromTemplate: (items: unknown[]) => items }),
    screen: permissive(Object.assign(new EventEmitter(), { getPrimaryDisplay: () => ({ workArea, bounds: workArea, scaleFactor: 1 }), getDisplayNearestPoint: () => ({ workArea, bounds: workArea }), getAllDisplays: () => [] })),
    globalShortcut: { register: () => true, unregister: () => {}, isRegistered: () => false },
    systemPreferences: permissive({}),
    clipboard: permissive({}),
    shell: permissive({}),
    dialog: permissive({}),
    nativeTheme,
    webContents: { getAllWebContents: () => record.windows.map(({ window }) => window.webContents), fromId: () => undefined },
    nativeImage: permissive({ createEmpty: () => permissive({ isEmpty: () => true }) }),
    safeStorage: permissive({ isEncryptionAvailable: () => false, getSelectedStorageBackend: () => "basic_text" }),
    contextBridge: permissive({}),
    ipcRenderer: permissive({}),
    webUtils: permissive({}),
    desktopCapturer: permissive({}),
    utilityProcess: permissive({}),
    protocol: permissive({}),
    net: permissive({}),
  };
}

/** A core channel as a forked core is, or as a desktop link is: messages, `send`, `connected`. */
export function coreChannel() {
  const channel = Object.assign(new EventEmitter(), {
    connected: true,
    exitCode: null as number | null,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    sent: [] as Array<Record<string, unknown>>,
    send(message: Record<string, unknown>, callback?: (error: Error | null) => void) {
      channel.sent.push(message);
      if (message.type === "connect.reconcile") queueMicrotask(() => channel.emit("message", { type: "connect.state", id: message.id, state: "off", bridge: null }));
      callback?.(null);
      return true;
    },
    kill() {
      return true;
    },
    close() {},
  });
  return channel;
}
