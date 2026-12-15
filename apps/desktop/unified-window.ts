import { t } from "@cadrega/i18n";
import { ipcMain, session, WebContentsView, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from "electron";
import type { ChildProcess } from "node:child_process";
import { createConnection, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fromBrokerSchema, parseLine } from "../../packages/connect/src/control-protocol";
import { shownName } from "../../packages/contracts/src/computers";
import {
  clampBounds,
  embeddedControlsInset,
  embeddedLookWrite,
  embeddedPartition,
  EMBEDDED_CHANNELS,
  EMBEDDED_SWITCH,
  UNIFIED_CHANNELS,
  UNIFIED_PIN,
  unifiedLookSchema,
  unifiedOverlayTokenSchema,
  unifiedSelectionReportSchema,
  unifiedTargetSchema,
  type UnifiedBounds,
  type UnifiedLook,
  type UnifiedNavigateEvent,
  type UnifiedSnapshot,
} from "../../packages/contracts/src/unified-window";
import { isEntryPoint } from "../../packages/shared/src/entry-points";
import { localSocket } from "../../packages/shared/src/local-socket";
import { confineAppFrames } from "./app-frames";
import { refusedInBackground } from "./background";
import { checkWebPreferences, requireCheckNetwork } from "./check-shield";
import { actor } from "./computer";
import { installEmbeddedPermissions, loadPage, pairedComputerKeys, startComputerClient, startConnectBroker, watchPairings } from "./powers";
import { loadFailure } from "./redact";
import { ClientEnded, clientPortOf } from "./standalone";
import { UnifiedWindowState, type UnifiedEffect } from "./unified-window-state";
import { windowControlsArguments } from "./window-chrome";

/**
 * The standalone desktop's ONE window on every paired Computer (Windows and Linux, Wave 10): the
 * app's own window shows this machine's pages, or one paired Computer's, chosen from its sidebar,
 * without a second window. Started by main.ts only for the standalone host window (never on macOS,
 * never in a window on one Computer: `--computer=<key>`); everything it decides is
 * unified-window-state.ts's; this file only acts.
 *
 * - ONE broker (`connect.mjs broker`, powers.ts `startConnectBroker`) while at least one pairing
 *   exists, authenticated on its control socket with the token of its ready line (never written
 *   anywhere, never logged), stopped when no pairing is left and when the window closes.
 * - The pairings' folder watched (debounced) and read again every minute and on `refresh()` (a
 *   pairing just made or forgotten here: main.ts wires Settings › Computer to it).
 * - Each Computer chosen gets its own Connect client (powers.ts `startComputerClient`, the same as a
 *   standalone window's, on this window's life line) and its own `WebContentsView` in the window, in a
 *   partition of its own, sandboxed, with the same preload as the app's pages and nothing but its pin
 *   in its arguments. Nothing starts before the person chooses a Computer; a view nobody used for
 *   15 minutes is let go (never the one shown, never one with work under way or something waiting).
 * - A view is shown only for the Computer chosen, ready, with a place (`setBounds`) and no overlay
 *   of the host over it; the others are hidden (and throttled by Chromium).
 * - The embedded page reaches only `embeddedComputer.*`, for its own pin; the host's channels and
 *   every other channel of the app refuse it (main.ts `isApp` never counts it).
 * - Every embedded page is drawn with THIS device's look (`unified.look`, the host page's theme,
 *   appearance and style), pushed at each change and again whenever its page is there; its writes of
 *   that Computer's appearance and styles never leave its session (`refusesLookWrite`,
 *   contracts unified-window.ts `EMBEDDED_LOOK_WRITES`).
 * - Windows and Linux draw the system's controls over the window's top right (`titleBarOverlay`):
 *   they stay above every view of the window, the embedded one included, and a child view is never
 *   told the overlay's `env(titlebar-area-*)`. The embedded page is told its controls
 *   (`--cadrega-window-controls`) and the CSS pixels of its corner under them (`embeddedComputer.controls`).
 */

const IDLE_TICK_MS = 60_000;
const PAIRINGS_DEBOUNCE_MS = 250;
/** A child asked to end (its stdin closed) is killed past this. */
const STOP_GRACE_MS = 5_000;
const BROKER_RETRY_MAX_MS = 60_000;
/** An embedded page's «popOut» at most this often: a page cannot open windows in a loop. */
const POP_OUT_EVERY_MS = 2_000;
/**
 * The host page is sent the whole snapshot at most this often: a burst of catalog changes (up to
 * 64 Computers of 2,000 rows each) is one message, never one per change.
 */
const PUBLISH_EVERY_MS = 50;

export interface UnifiedWindowOptions {
  /** The standalone host window: its own page is the host page. */
  window: BrowserWindow;
  /** This installation's data folder (userData): its `connect/computers` are the pairings. */
  data: string;
  /** The app's preload (preload.cjs), given to each embedded view as well. */
  preload: string;
  /** That Computer in a standalone window of its own (Settings › Computer's «Apri»). */
  openWindow(pin: string): Promise<void>;
  /** This installation's Connect module, when not `dist/connect/connect.mjs` beside this code (tests). */
  connectModule?: string;
  /** The window went to another Computer, or came back to this machine (`UnifiedWindow.away`). */
  onAway?(away: boolean): void;
  log?(line: string): void;
}

export interface UnifiedWindow {
  /** The pairings read again now. */
  refresh(): Promise<void>;
  /** The Computer an embedded view's contents show, or nothing for any other contents. Its name is never empty. */
  embeddedOf(contents: WebContents | null | undefined): { pin: string; name: string } | undefined;
  /** Whether these contents are the host window's own page (never an embedded view). */
  isHost(contents: WebContents | null | undefined): boolean;
  snapshot(): UnifiedSnapshot;
  /** The window shows another Computer (chosen, whatever its view's state): this machine's own pages are not on screen. */
  away(): boolean;
  /** The view on screen back above every other view of the window (one of this machine's pages just joined it). */
  raise(): void;
  /** Everything stopped: broker, clients, views, timers, watchers, IPC handlers. */
  close(): Promise<void>;
}

interface Runtime {
  id: number;
  pin: string;
  child?: ChildProcess;
  view?: WebContentsView;
  /** The client's door, the only origin its page may be at. */
  origin?: string;
  /** Its page listens for navigations (`embeddedComputer.ready`) since its last document began. */
  listening: boolean;
  /** The latest navigation asked before its page listened: only the last one counts. */
  pending?: UnifiedNavigateEvent;
  /** Its view on screen at the last layout. */
  visible: boolean;
  /**
   * The corner under the window's controls its current document keeps clear (`embeddedComputer.controls`):
   * 0 for a new document, which keeps none until told (a child view reads no `env(titlebar-area-*)`).
   */
  inset: number;
  disposed: boolean;
  poppedAt?: number;
}

interface BrokerRun {
  child: ChildProcess;
  socket?: Socket;
  stopping: boolean;
}

let running: UnifiedWindow | undefined;

const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

/** A child on its stdin's life line asked to end: its stdin closed, killed past STOP_GRACE_MS. */
function stopChild(child: ChildProcess) {
  if (exited(child)) return;
  try {
    child.stdin?.end();
  } catch {
    // Its pipe already gone: the kill below ends it.
  }
  const timer = setTimeout(() => {
    if (!exited(child)) child.kill();
  }, STOP_GRACE_MS);
  timer.unref();
  child.once("exit", () => clearTimeout(timer));
}

const ended = (child: ChildProcess) => (exited(child) ? Promise.resolve() : new Promise<void>((resolve) => child.once("exit", () => resolve())));

export function startUnifiedWindow(options: UnifiedWindowOptions): UnifiedWindow {
  if (running) throw new Error("the one window is already running");
  const log = (line: string) => options.log?.(`one window: ${line}`);
  const state = new UnifiedWindowState(true);
  const runtimes = new Map<string, Runtime>();
  /** Each Computer's door port, given again at its client's next start (its page keeps its origin). */
  const ports = new Map<string, number>();
  /** The Computers that had a view in this run: their partition is emptied when their pairing goes. */
  const viewed = new Set<string>();
  const prepared = new Map<string, Electron.Session>();
  let runtimeIds = 0;
  let bounds: UnifiedBounds | undefined;
  /** This device's look, as the host page last said it: every embedded page is drawn with it. */
  let lastLook: UnifiedLook | null = null;
  /** Where the host page's titlebar may draw beside the system's controls (its CSS pixels), or null with no overlay. */
  let controlsArea: UnifiedBounds | null = null;
  let wasAway = false;
  let closed = false;
  let closing: Promise<void> | undefined;

  // ── What the host page reads ─────────────────────────────────────────────────────────────────
  let published = -1;
  let publishedAt = -Infinity;
  let queued: NodeJS.Timeout | undefined;
  function publish() {
    if (queued || closed) return;
    queued = setTimeout(() => {
      queued = undefined;
      if (closed || state.revision === published) return;
      const host = options.window;
      if (host.isDestroyed() || host.webContents.isDestroyed()) return;
      published = state.revision;
      publishedAt = performance.now();
      host.webContents.send(UNIFIED_CHANNELS.changed, state.snapshot());
    }, Math.max(0, publishedAt + PUBLISH_EVERY_MS - performance.now()));
    queued.unref();
  }

  function layout() {
    const host = options.window;
    if (host.isDestroyed()) return;
    const shown = state.shownPin();
    // The host page says CSS pixels; a view is placed in the window's own (its zoom applied).
    const zoom = host.webContents.isDestroyed() ? 1 : host.webContents.getZoomFactor();
    const placed =
      bounds && bounds.width > 0 && bounds.height > 0
        ? { x: Math.round(bounds.x * zoom), y: Math.round(bounds.y * zoom), width: Math.round(bounds.width * zoom), height: Math.round(bounds.height * zoom) }
        : undefined;
    for (const runtime of runtimes.values()) {
      const view = runtime.view;
      if (!view || view.webContents.isDestroyed()) continue;
      const visible = runtime.pin === shown && !!placed;
      if (visible) view.setBounds(placed!);
      // Coming on screen: above whatever of this machine's pages joined the window since (its
      // browser's pages, its floating chat), never under them.
      if (visible && !runtime.visible) host.contentView.addChildView(view);
      view.setVisible(visible);
      runtime.visible = visible;
      if (visible) tellControls(runtime);
    }
    const away = state.away;
    if (away !== wasAway) {
      wasAway = away;
      options.onAway?.(away);
    }
  }

  /** Its page told the corner under the window's controls when it changed for its document. */
  function tellControls(runtime: Runtime) {
    const contents = runtime.view?.webContents;
    if (!contents || contents.isDestroyed()) return;
    const host = options.window;
    const hostZoom = host.isDestroyed() || host.webContents.isDestroyed() ? 1 : host.webContents.getZoomFactor();
    const right = embeddedControlsInset(bounds, controlsArea, hostZoom, contents.getZoomFactor());
    if (runtime.inset === right) return;
    runtime.inset = right;
    contents.send(EMBEDDED_CHANNELS.controls, { right });
  }

  /** Its page given this device's look, when the host said one. */
  function tellLook(runtime: Runtime) {
    const contents = runtime.view?.webContents;
    if (!lastLook || !contents || contents.isDestroyed()) return;
    contents.send(EMBEDDED_CHANNELS.look, lastLook);
  }

  function apply(effects: UnifiedEffect[]) {
    for (const effect of effects) {
      if (effect.kind === "start") start(effect.pin);
      else if (effect.kind === "teardown") dispose(effect.pin);
      else navigate(effect.pin, effect.nav);
    }
  }

  /** After any change: the effects done, the views placed, the snapshot published. */
  function settle(effects: UnifiedEffect[] = []) {
    apply(effects);
    layout();
    publish();
  }

  // ── Each Computer's client and view ──────────────────────────────────────────────────────────
  function runtimeOf(contents: WebContents | null | undefined) {
    if (!contents) return undefined;
    for (const runtime of runtimes.values()) if (runtime.view && !runtime.view.webContents.isDestroyed() && runtime.view.webContents === contents) return runtime;
    return undefined;
  }

  function start(pin: string) {
    dispose(pin);
    if (closed) return;
    const runtime: Runtime = { id: ++runtimeIds, pin, listening: false, visible: false, inset: 0, disposed: false };
    runtimes.set(pin, runtime);
    const pairing = join(options.data, "connect", "computers", `${pin}.json`);
    void startComputerClient(actor(), pairing, options.connectModule, ports.get(pin)).then(
      ({ child, ready }) => {
        if (runtime.disposed) return stopChild(child);
        runtime.child = child;
        child.once("exit", (code) => clientEnded(runtime, code));
        if (exited(child)) return clientEnded(runtime, child.exitCode);
        const port = clientPortOf(ready.url);
        if (port) ports.set(pin, port);
        runtime.origin = ready.url;
        show(runtime, ready);
      },
      (error) => {
        if (runtime.disposed) return;
        // Its words name no token (standalone.ts `readClientReady`): only the code decides.
        log(`a client did not start (${(error as Error).message})`);
        clientEnded(runtime, error instanceof ClientEnded ? error.code : null);
      },
    );
  }

  /** Its client ended (or its page went): the view goes, and the native shell's rule says what follows. */
  function clientEnded(runtime: Runtime, code: number | null) {
    if (runtime.disposed || runtimes.get(runtime.pin) !== runtime) return;
    dispose(runtime.pin);
    settle(state.viewEnded(runtime.pin, code));
  }

  function prepare(pin: string) {
    const partition = embeddedPartition(pin);
    const known = prepared.get(partition);
    if (known) return partition;
    const profile = session.fromPartition(partition);
    prepared.set(partition, profile);
    installEmbeddedPermissions(actor(), profile, (contents, origin, mainFrame) => {
      const runtime = runtimeOf(contents);
      if (!runtime || runtime.pin !== pin || !mainFrame || !runtime.origin) return false;
      try {
        return new URL(origin).origin === new URL(runtime.origin).origin;
      } catch {
        return false;
      }
    });
    // A download from another Computer's page lands nowhere on this machine (the window on it, «Apri», has the panel for that).
    profile.on("will-download", refuseDownload);
    // Its page is drawn with this device's look: its writes of that Computer's are stopped here,
    // before they reach its client's door (the check's network rule kept first, as on every session).
    profile.webRequest.onBeforeRequest((details, callback) => {
      requireCheckNetwork(details.url);
      const runtime = runtimes.get(pin);
      const refused = refusesLookWrite(details, runtime?.origin);
      if (refused) log(`refused a write of a Computer's look from its page (${refused})`);
      callback(refused ? { cancel: true } : {});
    });
    return partition;
  }

  function show(runtime: Runtime, ready: { url: string; token: string }) {
    const host = options.window;
    if (host.isDestroyed()) return clientEnded(runtime, null);
    const pin = runtime.pin;
    const view = new WebContentsView({
      webPreferences: {
        partition: prepare(pin),
        preload: options.preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: true,
        webviewTag: false,
        ...checkWebPreferences(),
        // Its pin, and the window's own controls (window-chrome.ts: the page keeps their corner clear):
        // never its door's secret, which comes in its address's fragment as every page's does.
        additionalArguments: [`${EMBEDDED_SWITCH}${pin}`, ...windowControlsArguments(process.platform, process.env)],
      },
    });
    runtime.view = view;
    viewed.add(pin);
    const contents = view.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    // Its page goes only to this Mac's own entry points at its client's door (entry-points.ts).
    const guard = (details: { url: string; preventDefault(): void }) => {
      if (!isEntryPoint(details.url, ready.url)) details.preventDefault();
    };
    contents.on("will-navigate", guard);
    contents.on("will-redirect", guard);
    contents.on("will-attach-webview", (event) => event.preventDefault());
    confineAppFrames(contents);
    contents.on("did-start-navigation", (details) => {
      if (details.isMainFrame && !details.isSameDocument) {
        runtime.listening = false;
        // A new document keeps no corner clear until told (at its `dom-ready`).
        runtime.inset = 0;
      }
    });
    contents.on("dom-ready", () => {
      if (runtimes.get(pin) !== runtime) return;
      // Its preload listens by now: the page paints with this device's look from its first frame on,
      // its corner under the window's controls kept clear.
      tellLook(runtime);
      tellControls(runtime);
      state.viewReady(pin);
      settle();
    });
    contents.on("render-process-gone", () => clientEnded(runtime, null));
    contents.on("before-input-event", () => state.touch(pin));
    contents.on("focus", () => state.touch(pin));
    view.setVisible(false);
    host.contentView.addChildView(view);
    void loadPage(actor(), contents, `${ready.url}/?embeddedComputer=1#${ready.token}`, "app", ready.url).catch((error) => {
      if (runtimes.get(pin) !== runtime) return;
      // Its code and its address without the fragment: never the token.
      log(`a Computer's page did not load (${loadFailure(error, ready.url)})`);
      clientEnded(runtime, null);
    });
  }

  function dispose(pin: string) {
    const runtime = runtimes.get(pin);
    if (!runtime) return;
    runtime.disposed = true;
    runtimes.delete(pin);
    const view = runtime.view;
    runtime.view = undefined;
    if (view) {
      if (!options.window.isDestroyed())
        try {
          options.window.contentView.removeChildView(view);
        } catch {
          // Not a child any more: the window is going.
        }
      if (!view.webContents.isDestroyed()) view.webContents.close();
    }
    if (runtime.child) stopChild(runtime.child);
  }

  function navigate(pin: string, nav: UnifiedNavigateEvent) {
    const runtime = runtimes.get(pin);
    if (!runtime) return;
    runtime.pending = nav;
    flush(runtime);
  }

  function flush(runtime: Runtime) {
    const contents = runtime.view?.webContents;
    if (!runtime.listening || !runtime.pending || !contents || contents.isDestroyed()) return;
    const nav = runtime.pending;
    runtime.pending = undefined;
    contents.send(EMBEDDED_CHANNELS.navigate, nav);
  }

  function forgetPartition(pin: string) {
    if (!viewed.delete(pin)) return;
    // Its pairing gone («Dimentica»): what its pages kept on this machine goes too.
    void session.fromPartition(embeddedPartition(pin)).clearStorageData().catch(() => {});
  }

  // ── The broker ───────────────────────────────────────────────────────────────────────────────
  let broker: BrokerRun | undefined;
  let brokerStarting: Promise<void> | undefined;
  let wantBroker = false;
  let brokerFailures = 0;
  let brokerRetry: NodeJS.Timeout | undefined;

  function retryBroker() {
    if (closed || brokerRetry) return;
    const wait = Math.min(BROKER_RETRY_MAX_MS, 2000 * 2 ** brokerFailures++);
    brokerRetry = setTimeout(() => {
      brokerRetry = undefined;
      void refresh();
    }, wait);
    brokerRetry.unref();
  }

  function ensureBroker(): Promise<void> {
    if (closed || broker) return Promise.resolve();
    return (brokerStarting ??= (async () => {
      let started: Awaited<ReturnType<typeof startConnectBroker>>;
      try {
        started = await startConnectBroker(actor(), options.data, options.connectModule);
      } catch (error) {
        log(`the broker did not start (${(error as Error).message})`);
        retryBroker();
        return;
      }
      const run: BrokerRun = { child: started.child, stopping: false };
      started.child.once("exit", (code) => {
        started.cleanup();
        if (broker !== run) return;
        broker = undefined;
        run.socket?.destroy();
        state.brokerGone();
        settle();
        if (run.stopping || closed) return;
        // Ended by itself: no pairing left (0), read again; anything else, started again after a while.
        if (code === 0) void refresh();
        else retryBroker();
      });
      if (closed || !wantBroker || exited(started.child)) {
        run.stopping = true;
        stopChild(started.child);
        return;
      }
      broker = run;
      attach(run, started.socket, started.token);
    })().finally(() => (brokerStarting = undefined)));
  }

  /** This window on the broker's control socket: hello with its token, then its directory. */
  function attach(run: BrokerRun, path: string, token: string) {
    const socket = createConnection(localSocket(path));
    run.socket = socket;
    socket.setEncoding("utf8");
    socket.on("error", () => socket.destroy());
    socket.once("connect", () => socket.write(JSON.stringify({ type: "hello", token }) + "\n"));
    const lines = createInterface({ input: socket, crlfDelay: Infinity });
    let welcomed = false;
    lines.on("line", (line) => {
      if (broker !== run) return;
      const message = parseLine(fromBrokerSchema, line);
      if (!message) return;
      if (message.type === "welcome") {
        if (welcomed) return;
        welcomed = true;
        brokerFailures = 0;
        socket.write(JSON.stringify({ type: "directory.watch" }) + "\n");
        return;
      }
      if (!welcomed) return;
      settle(state.receive(message));
    });
    socket.once("close", () => {
      lines.close();
      if (broker !== run || run.stopping || closed) return;
      // The broker let this window go (or its socket broke): a new broker, after a while.
      stopBroker();
      settle();
      retryBroker();
    });
  }

  function stopBroker() {
    const run = broker;
    if (!run) return;
    broker = undefined;
    run.stopping = true;
    run.socket?.destroy();
    stopChild(run.child);
    state.brokerGone();
  }

  // ── The pairings ─────────────────────────────────────────────────────────────────────────────
  let lastPins = new Set<string>();
  let reading: Promise<void> | undefined;
  let again = false;
  function refresh(): Promise<void> {
    if (closed) return Promise.resolve();
    if (reading) {
      again = true;
      return reading;
    }
    reading = (async () => {
      do {
        again = false;
        const pins = new Set(pairedComputerKeys(actor(), options.data));
        const gone = [...lastPins].filter((pin) => !pins.has(pin));
        lastPins = pins;
        // Its view torn down first, then what its pages kept emptied.
        settle(state.pairingsOnDisk(pins));
        for (const pin of gone) forgetPartition(pin);
        wantBroker = pins.size > 0;
        if (wantBroker) await ensureBroker();
        else if (broker) {
          stopBroker();
          settle();
        }
      } while (again && !closed);
    })().finally(() => (reading = undefined));
    return reading;
  }

  let debounce: NodeJS.Timeout | undefined;
  const stopWatching = watchPairings(actor(), options.data, () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => void refresh(), PAIRINGS_DEBOUNCE_MS);
    debounce.unref();
  });
  const tick = setInterval(() => {
    for (const pin of state.idleEvictions()) apply(state.evict(pin));
    settle();
    void refresh();
  }, IDLE_TICK_MS);
  tick.unref();

  // ── IPC ──────────────────────────────────────────────────────────────────────────────────────
  /** A Computer's name as its pages say it: never empty (an empty one would read as this machine's own core). */
  const nameOf = (pin: string) => shownName(state.nameOf(pin));
  const isHost = (event: IpcMainEvent | IpcMainInvokeEvent) => {
    const host = options.window;
    return !closed && !host.isDestroyed() && event.sender === host.webContents && event.senderFrame === event.sender.mainFrame && !runtimeOf(event.sender);
  };
  const hostOnly = (event: IpcMainEvent | IpcMainInvokeEvent) => {
    if (!isHost(event)) throw new Error(t("desktop.computers.appPageOnly"));
  };
  const pinOf = (value: unknown) => {
    if (typeof value !== "string" || !UNIFIED_PIN.test(value) || !state.has(value)) throw new Error(t("core.computer.notPaired"));
    return value;
  };
  /** An embedded page, in its main frame: its own runtime, never another's. */
  const embeddedSender = (event: IpcMainEvent | IpcMainInvokeEvent) => {
    const runtime = runtimeOf(event.sender);
    return runtime && event.senderFrame === event.sender.mainFrame ? runtime : undefined;
  };

  const handled: string[] = [];
  const listened: Array<[string, (event: IpcMainEvent, ...args: unknown[]) => void]> = [];
  const handle = (channel: string, run: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => {
    ipcMain.handle(channel, run);
    handled.push(channel);
  };
  const listen = (channel: string, run: (event: IpcMainEvent, ...args: unknown[]) => void) => {
    ipcMain.on(channel, run);
    listened.push([channel, run]);
  };

  handle(UNIFIED_CHANNELS.snapshot, (event) => {
    hostOnly(event);
    return state.snapshot();
  });
  handle(UNIFIED_CHANNELS.select, (event, raw) => {
    hostOnly(event);
    const read = unifiedTargetSchema.safeParse(raw);
    if (!read.success) throw new Error(t("desktop.unified.notAChoice"));
    settle(state.select(read.data));
    // The Computer chosen takes the keyboard once it is on screen.
    const shown = state.shownPin();
    if (shown && !refusedInBackground("the focus")) runtimes.get(shown)?.view?.webContents.focus();
    return state.snapshot();
  });
  listen(UNIFIED_CHANNELS.bounds, (event, raw) => {
    if (!isHost(event)) return;
    const next = clampBounds(raw);
    if (!next) return;
    bounds = next;
    layout();
  });
  listen(UNIFIED_CHANNELS.overlay, (event, token, open) => {
    if (!isHost(event) || typeof open !== "boolean") return;
    const read = unifiedOverlayTokenSchema.safeParse(token);
    if (!read.success) return;
    state.setOverlay(read.data, open);
    settle();
  });
  handle(UNIFIED_CHANNELS.closeView, (event, pin) => {
    hostOnly(event);
    settle(state.closeView(pinOf(pin)));
  });
  handle(UNIFIED_CHANNELS.openInNewWindow, async (event, pin) => {
    hostOnly(event);
    await options.openWindow(pinOf(pin));
  });
  handle(UNIFIED_CHANNELS.refresh, async (event) => {
    hostOnly(event);
    await refresh();
  });

  listen(EMBEDDED_CHANNELS.hello, (event) => {
    const runtime = embeddedSender(event);
    event.returnValue = runtime ? { pin: runtime.pin, name: nameOf(runtime.pin) } : null;
  });
  listen(UNIFIED_CHANNELS.look, (event, raw) => {
    // The host page alone says this device's look; one that does not read changes nothing.
    if (!isHost(event)) return;
    const read = unifiedLookSchema.safeParse(raw);
    if (!read.success) return;
    lastLook = read.data;
    for (const runtime of runtimes.values()) tellLook(runtime);
  });
  listen(UNIFIED_CHANNELS.controls, (event, raw) => {
    if (!isHost(event)) return;
    if (raw === null) controlsArea = null;
    else {
      const next = clampBounds(raw);
      if (!next) return;
      controlsArea = next;
    }
    layout();
  });

  listen(EMBEDDED_CHANNELS.ready, (event) => {
    const runtime = embeddedSender(event);
    if (!runtime) return;
    runtime.listening = true;
    flush(runtime);
    // Its page listens now (`onLook` or `onNavigate`): the look again, for a listener its preload had no look for yet.
    tellLook(runtime);
  });
  listen(EMBEDDED_CHANNELS.selection, (event, raw) => {
    const runtime = embeddedSender(event);
    const read = unifiedSelectionReportSchema.safeParse(raw);
    if (!runtime || !read.success) return;
    state.setSelection(runtime.pin, read.data);
    publish();
  });
  handle(EMBEDDED_CHANNELS.popOut, async (event) => {
    const runtime = embeddedSender(event);
    if (!runtime) throw new Error("Solo la pagina di un computer di questa finestra");
    const now = Date.now();
    if (runtime.poppedAt !== undefined && now - runtime.poppedAt < POP_OUT_EVERY_MS) return;
    runtime.poppedAt = now;
    const pin = runtime.pin;
    await options.openWindow(pin);
    // Out of this window, into its own: its view here closes, and the window shows this machine again.
    if (runtimes.get(pin) === runtime) settle(state.closeView(pin));
  });

  // The host page reloaded: its overlays and its place for the view are said again by the new document.
  const hostNavigated = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    bounds = undefined;
    state.resetOverlays();
    settle();
  };
  options.window.webContents.on("did-start-navigation", hostNavigated);

  void refresh();

  const instance: UnifiedWindow = {
    refresh,
    embeddedOf(contents) {
      const runtime = runtimeOf(contents);
      return runtime ? { pin: runtime.pin, name: nameOf(runtime.pin) } : undefined;
    },
    isHost(contents) {
      const host = options.window;
      return !!contents && !closed && !host.isDestroyed() && contents === host.webContents && !runtimeOf(contents);
    },
    snapshot: () => state.snapshot(),
    away: () => !closed && state.away,
    raise() {
      const host = options.window;
      if (closed || host.isDestroyed()) return;
      for (const runtime of runtimes.values()) if (runtime.visible && runtime.view && !runtime.view.webContents.isDestroyed()) host.contentView.addChildView(runtime.view);
    },
    close() {
      return (closing ??= (async () => {
        closed = true;
        clearTimeout(queued);
        clearInterval(tick);
        clearTimeout(debounce);
        clearTimeout(brokerRetry);
        stopWatching();
        for (const channel of handled) ipcMain.removeHandler(channel);
        for (const [channel, run] of listened) ipcMain.removeListener(channel, run);
        if (!options.window.isDestroyed() && !options.window.webContents.isDestroyed()) options.window.webContents.removeListener("did-start-navigation", hostNavigated);
        for (const profile of prepared.values()) profile.removeListener("will-download", refuseDownload);
        const children = [...runtimes.values()].flatMap((r) => (r.child ? [r.child] : []));
        if (broker) children.push(broker.child);
        for (const pin of [...runtimes.keys()]) dispose(pin);
        stopBroker();
        // Every child asked to end; their exits waited for, bounded (each is killed past its grace).
        await Promise.race([Promise.all(children.map(ended)), new Promise<void>((resolve) => setTimeout(resolve, STOP_GRACE_MS + 500).unref())]);
        if (running === instance) running = undefined;
      })());
    },
  };
  running = instance;
  return instance;
}

function refuseDownload(event: Electron.Event) {
  event.preventDefault();
}

/**
 * Whether one request of an embedded page writes its Computer's look, and which write: a POST to
 * `/rpc` at its client's door (`origin`) whose command is one of `EMBEDDED_LOOK_WRITES`, or whose
 * body this process cannot read (a blob, a file: never how the pages send a command). Anything
 * else goes on.
 */
export function refusesLookWrite(details: { url: string; method: string; uploadData?: ReadonlyArray<{ bytes?: Buffer }> }, origin: string | undefined): string | undefined {
  if (details.method.toUpperCase() !== "POST" || !origin) return undefined;
  let url: URL;
  let door: URL;
  try {
    url = new URL(details.url);
    door = new URL(origin);
  } catch {
    return undefined;
  }
  let path: string;
  try {
    path = decodeURIComponent(url.pathname).replace(/\/+$/, "");
  } catch {
    path = url.pathname;
  }
  if (url.origin !== door.origin || path !== "/rpc") return undefined;
  const parts = details.uploadData ?? [];
  if (!parts.length) return undefined;
  if (parts.some((part) => !part.bytes)) return "a command this process cannot read";
  return embeddedLookWrite(Buffer.concat(parts.map((part) => part.bytes!)).toString("utf8"));
}
