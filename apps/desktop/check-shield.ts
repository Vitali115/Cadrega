// Repository shell checks keep Electron's surfaces available for drawing without desktop input.
import { inBackground, refusedInBackground } from "./background";
import { app, BaseWindow, BrowserWindow, ipcMain, session, type BaseWindowConstructorOptions, type BrowserWindowConstructorOptions, type Session, type WebPreferences } from "electron";
import { basename, join } from "node:path";
import { createConnection } from "node:net";
import { lstatSync, realpathSync, writeSync } from "node:fs";
import { redact } from "./redact";

export const shieldViolation = 79;
const version = "cadrega-helper-shield-v5";

interface NativeShield {
  backstopVersion(): string;
  observe(): void;
  inspect(stage: string): void;
  lower(handle: Buffer): void;
}

const stateKey = Symbol.for("cadrega.repository-check-shield");
const state = globalThis as typeof globalThis & { [stateKey]?: NativeShield };

export function isShielded() {
  return state[stateKey] !== undefined;
}

/** The addon's way to say a refusal (apps/native/shield-backstop.h `shield_say_refusal`). */
type RefusalWriter = { sayRefusal?: (line: string) => void };

/**
 * An uncaught exception as its violation says it: the error, then where it was thrown, its stack's
 * frames on the same line. The error alone did not name the code that threw (`write after end`,
 * 2026-11-23: no stream named). Still a violation, always: this only says where.
 */
export function uncaughtWhy(error: unknown) {
  // A stack that cannot be read (a getter or an `Error.prepareStackTrace` that throws) leaves the error alone.
  let frames: string[] = [];
  try {
    if (error instanceof Error && typeof error.stack === "string") {
      // Node's own frames after the first are skipped: the native writer cuts the line at 512 bytes
      // (shield-backstop.h `SHIELD_REFUSAL_LINE`), and the frame of the code that threw must fit.
      let internal = 0;
      frames = error.stack.split("\n").filter((line) => /^\s+at /.test(line)).map((line) => line.trim())
        .filter((line) => !line.includes("node:internal/") || internal++ === 0).slice(0, 12);
    }
  } catch {
    frames = [];
  }
  return frames.length ? `${String(error)} (thrown ${frames.join(" < ")})` : String(error);
}

/** The shield's addon, macOS's alone: elsewhere it is never looked for (Windows, Linux: standalone.ts). */
const nativeHere = (platform: NodeJS.Platform = process.platform) => platform === "darwin";

export function failShield(why: unknown, loadNative = (): RefusalWriter => (nativeHere() ? (require("./check-shield.node") as RefusalWriter) : {})): never {
  // The reason is said before exiting, by the writer the native refusals use: a pipe
  // destination makes console.error asynchronous, and one synchronous write is refused by a
  // pipe that is full (a helper ended with status 79 and no reason anywhere, 2026-11-21). That
  // writer waits a little for the pipe, keeps the line in the check's profile if the pipe still
  // does not take it, and ends the process by itself if saying it takes too long. Where the
  // addon cannot be loaded the line is written once, as it always was. Whatever happens to the
  // line, the status is 79.
  try {
    let line = `helper shield violation pid ${process.pid}: ${why}`;
    try { line = redact(line); } catch { /* Keep the original diagnostic. */ }
    let said = false;
    try {
      const native = loadNative();
      if (native.sayRefusal) {
        native.sayRefusal(line + "\n");
        said = true;
      }
    } catch { /* The plain write below. */ }
    if (!said) writeSync(2, line + "\n");
  } finally {
    process.exit(shieldViolation);
  }
}

export function relayPairedShieldExit(child: {
  pid?: number;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
}) {
  child.once("exit", (code, signal) => {
    if (signal === null && code === shieldViolation) {
      failShield(`paired shell PID ${child.pid} exited with status ${code}; see its window log for the original refusal`);
    }
  });
}

export type ShellAdmission = { fd: number; executable: string; lane: "installed" | "check" | "bundle" };

export function refuseShellAdmission(why: unknown): never {
  if (process.env.CADREGA_SHELL_HELPER_SHIELD === "1") failShield(why);
  console.error(`helper admission: ${why}`);
  process.exit(78);
}

export function connectToParentShell(path: string): ShellAdmission {
  // The shell and its admission are macOS's: elsewhere nothing native is loaded to admit one.
  if (!nativeHere()) refuseShellAdmission(`the native shell runs only on macOS, not on ${process.platform}`);
  try {
    const native: { connectShell(path: string): ShellAdmission } = require("./check-shield.node");
    return native.connectShell(path);
  } catch (error) {
    refuseShellAdmission(error);
  }
}

export function helperLane(
  lane: ShellAdmission["lane"] | undefined,
  env: NodeJS.ProcessEnv,
  mockKeychain: boolean,
): ShellAdmission["lane"] | undefined {
  if (lane === "check" && env.CADREGA_SHELL_HELPER_SHIELD === "1" &&
      env.CADREGA_CHECK_IMAGE && env.CADREGA_CHECK_DATA && mockKeychain) return lane;
  if (lane === "installed" && !Object.keys(env).some((name) =>
    /^CADREGA_(?:CHECK_|SHELL_SHIELD|SHELL_HELPER_SHIELD)/.test(name))) return lane;
}

export function armCheckShield(
  prohibit: () => void,
  loadNative = (): NativeShield => require("./check-shield.node") as NativeShield,
) {
  try {
    if (app.isReady() || process.platform !== "darwin") failShield("cannot arm before Electron is ready");
    if (!app.commandLine.hasSwitch("use-mock-keychain") || !process.env.CADREGA_CHECK_DATA) {
      failShield("shield requires the launcher data proof and --use-mock-keychain on its command line");
    }
    // Compiled into the repository build; failure to load it ends this helper before readiness.
    const shield = loadNative();
    if (shield.backstopVersion?.() !== "cadrega-appkit-backstop-v1") failShield("native window backstop unavailable");
    shield.observe();
    prohibit();
    state[stateKey] = shield;
    app.commandLine.appendSwitch("use-mock-keychain");
    console.error(`helper shield pid ${process.pid}: command line contains --use-mock-keychain`);
    app.commandLine.appendSwitch("mute-audio");
    app.commandLine.appendSwitch("force-webrtc-ip-handling-policy", "disable_non_proxied_udp");
    app.commandLine.appendSwitch("disable-quic");
    process.on("uncaughtException", (error) => {
      // Whatever was thrown, the violation is said with 79: an error that cannot even be printed
      // (`Object.create(null)`) makes this handler throw otherwise, and Node exit with 7, no line.
      let why = "an uncaught exception that cannot be printed";
      try { why = uncaughtWhy(error); } catch {}
      failShield(why);
    });
    shield.inspect(`armed [${version}]`);
    app.once("ready", () => shield.inspect("ready"));
    setInterval(() => shield.inspect("activation policy sample"), 250).unref();
    app.once("will-quit", () => shield.inspect("terminating"));
    app.on("activate", () => failShield("Electron reported activation"));
    app.on("did-become-active", () => failShield("Electron reported activity"));
    app.on("browser-window-focus", () => failShield("Electron reported window focus"));
    protectCheckSessions();
  } catch (error) {
    failShield(error);
  }
}

/** Deny the permission at Electron, before Chromium or AppKit can present a prompt. */
export function refusePermissions(profile: Session) {
  profile.setPermissionCheckHandler(() => false);
  profile.setPermissionRequestHandler((_contents, permission, callback) => {
    if (isShielded()) failShield(`refused permission (${permission})`);
    callback(false);
  });
}

export function checkNetworkAllowed(raw: string, declarations = process.env.CADREGA_CHECK_NETWORK_HOSTS ?? ""): boolean {
  try {
    const url = new URL(raw);
    if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol)) return true;
    const host = url.hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || declarations.split(",").includes(host);
  } catch { return false; }
}

export function requireCheckNetwork(raw: string) {
  if (isShielded() && !checkNetworkAllowed(raw)) failShield("undeclared network host in shielded check");
}

export function restoreCheckNetwork(profile: Session) {
  if (isShielded()) {
    profile.webRequest.onBeforeRequest((details, callback) => {
      requireCheckNetwork(details.url);
      callback({});
    });
  } else profile.webRequest.onBeforeRequest(null);
}

function protectCheckSessions() {
  const protectedProfiles = new WeakSet<Session>();
  const printPreload = join(__dirname, "check-shield-preload.cjs");
  function protectProfile(profile: Session) {
    if (protectedProfiles.has(profile)) return;
    try {
      refusePermissions(profile);
      restoreCheckNetwork(profile);
      profile.setDisplayMediaRequestHandler(() => failShield("refused display capture"), { useSystemPicker: false });
      profile.on("will-download", (event) => {
        event.preventDefault();
        failShield("refused system handoff (download)");
      });
      profile.registerPreloadScript({ type: "frame", filePath: printPreload });
      protectedProfiles.add(profile);
    } catch (error) {
      failShield(`cannot protect the check's web session: ${error}`);
    }
  }
  ipcMain.on("check-shield.print", () => failShield("refused system handoff (page print)"));
  ipcMain.on("check-shield.peer-network", () => failShield("refused direct peer networking"));
  ipcMain.on("check-shield.preload-ready", (event: Electron.IpcMainEvent) => {
    if (event.senderFrame && event.senderFrame === event.sender.mainFrame)
      console.error(`helper shield pid ${process.pid}: renderer ${event.sender.id} main-frame guard installed`);
  });
  ipcMain.on("check-shield.preload-failed", () => failShield("cannot install the page print guard"));
  app.on("session-created", protectProfile);
  app.once("ready", () => protectProfile(session.defaultSession));
  app.on("web-contents-created", (_event, contents) => {
    protectProfile(contents.session);
    // Electron lets the main process ignore the page's beforeunload veto.
    contents.on("will-prevent-unload", (event) => event.preventDefault());
    contents.on("preload-error", (_event, path) => {
      failShield(path === printPreload ? "cannot load the page print guard" : "application preload failed: " + basename(path));
    });
    contents.on("console-message", (details: Electron.WebContentsConsoleMessageEventParams) => {
      if (details.sourceId !== "node:electron/js2c/sandbox_bundle" ||
          !details.message.includes("binding.startupData") || !details.message.includes("as it is null")) return;
      const frame = details.frame;
      const attached = frame && !frame.detached;
      const scope = attached ? (frame === contents.mainFrame ? "main frame" : "subframe") : "unknown frame";
      const document = attached ? (!frame.url || frame.url === "about:blank" ? "blank" : "nonblank") : "unknown";
      console.error(`helper shield pid ${process.pid}: renderer ${contents.id} Electron startupData missing (${scope}, ${document} document)`);
    });
    contents.once("did-finish-load", () => console.error("helper shield pid " + process.pid + ": renderer " + contents.id + " loaded"));
    contents.on("render-process-gone", (_event, details) => {
      console.error("helper shield pid " + process.pid + ": renderer " + contents.id + " exited (" + details.reason + ", " + details.exitCode + ")");
    });
  });
}

interface ShieldPrompt {
  source: "helper";
  level: string;
  title: string;
  detail: string;
  buttons: { label: string; default: boolean; focus: boolean; cancel: boolean }[];
}
let promptData: string | undefined;

// Called only after verifying the helper's authenticated check parent.
export function admitCheckPromptData(proofText: string | undefined) {
  if (!isShielded() || !proofText) return;
  try {
    const proof = JSON.parse(proofText);
    const data = realpathSync(proof.path);
    const stat = lstatSync(data, { bigint: true });
    if (data === proof.path && stat.isDirectory() && (stat.mode & 0o777n) === 0o700n &&
        stat.uid === BigInt(process.getuid!()) && String(stat.dev) === proof.dev && String(stat.ino) === proof.ino) {
      promptData = data;
    }
  } catch {
    // A prompt without a verified launcher channel fails closed.
  }
}

async function requestCheckPrompt(prompt: ShieldPrompt, signal?: AbortSignal): Promise<{ response: number; checkboxChecked: boolean }> {
  console.error(`shield prompt: ${JSON.stringify(prompt)}`);
  signal?.throwIfAborted();
  if (!promptData) failShield("no matching launcher answer for the discard sheet");
  const path = join(promptData, ".prompt.sock");
  try {
    const stat = lstatSync(path);
    if (!stat.isSocket() || stat.uid !== process.getuid!() || (stat.mode & 0o777) !== 0o600) throw new Error("not private");
  } catch {
    failShield("no matching launcher answer for the discard sheet");
  }
  const response = await new Promise<number>((resolve, reject) => {
    const socket = createConnection(path);
    function abort() {
      socket.destroy();
      reject(signal?.reason);
    }
    signal?.addEventListener("abort", abort, { once: true });
    socket.once("close", () => signal?.removeEventListener("abort", abort));
    socket.once("connect", () => socket.write(JSON.stringify(prompt) + "\n"));
    socket.setTimeout(90_000, () => socket.destroy(new Error("prompt reply timed out")));
    socket.once("error", reject);
    let reply = "";
    socket.setEncoding("utf8").on("data", (chunk) => {
      reply += chunk;
      if (reply.length > 256) socket.destroy(new Error("oversize prompt reply"));
    });
    socket.once("close", () => {
      if (signal?.aborted) return;
      const value = Number.parseInt(reply, 10);
      if (reply !== JSON.stringify(value) + "\n" || value < 0 || value >= prompt.buttons.length) {
        reject(new Error("unmatched prompt"));
      } else resolve(value);
    });
  }).catch((error) => {
    if (signal?.aborted) throw error;
    failShield("no matching launcher answer for the discard sheet");
  });
  console.error(`shield prompt answer: ${response}`);
  return { response, checkboxChecked: false };
}

// Only product-owned setup calls use this list. Requested system actions use nativeInteraction.
const neutralizations = {
  "register a global shortcut": "the pill handles an unavailable binding; the scene sends its own input",
  "hide the helper Dock icon": "Prohibited activation already keeps the helper out of the Dock",
  "repair the shared open-panel size": "the check never opens a native file panel",
  "use an ordinary auxiliary window": "Electron panels join all Spaces; the scene drives surfaces directly",
  "configure auxiliary window placement": "the shield sets a fixed level and the scene drives surfaces directly",
} as const;
const reportedNeutralizations = new Set<keyof typeof neutralizations>();

export function neutralizeCheck(operation: keyof typeof neutralizations): boolean {
  if (!isShielded()) return false;
  if (!Object.hasOwn(neutralizations, operation)) failShield("unknown startup neutralization");
  if (!reportedNeutralizations.has(operation)) {
    reportedNeutralizations.add(operation);
    console.error("helper shield pid " + process.pid + ": neutralized: " + operation + " (" + neutralizations[operation] + ")");
  }
  return true;
}

export function configureAuxiliaryWindow(window: BaseWindow, floating = false) {
  if (neutralizeCheck("configure auxiliary window placement")) return;
  if (floating) window.setAlwaysOnTop(true, "floating");
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
}

export function nativeInteraction<T>(action: () => T, handoff: string): T | undefined;
export function nativeInteraction<T>(action: () => Promise<T>, handoff: string, prompt: ShieldPrompt, signal?: AbortSignal):
  Promise<T | { response: number; checkboxChecked: boolean }>;
export function nativeInteraction<T>(action: () => T, handoff: string, prompt?: ShieldPrompt, signal?: AbortSignal) {
  // A Collaudo in the background (background.ts) hands nothing to the system: no dialog, no other
  // app, no focus. Giving back what it never took (a shortcut) is the one handoff that goes on.
  if (!isShielded() && handoff !== "unregister a global shortcut" && refusedInBackground(handoff))
    return prompt ? Promise.resolve({ response: Math.max(0, prompt.buttons.findIndex((button) => button.cancel)), checkboxChecked: false }) : undefined;
  if (!isShielded()) return action();
  if (prompt && handoff === "show a discard sheet") return requestCheckPrompt(prompt, signal);
  failShield(`refused system handoff (${handoff})`);
}

export function checkWebPreferences(preferences: WebPreferences = {}): WebPreferences {
  if (!isShielded()) {
    if (!inBackground()) return {};
    // A Collaudo in the background (background.ts, review B1): no page's dialog in any frame, and the
    // background's frame guard (background-pages.ts) in every frame of a sandboxed renderer, iframes
    // and child windows too, as under the shield; a renderer with Node gets no preload in its frames.
    // Contents made now keep it until they are made again.
    const sandboxed = preferences.sandbox !== false && preferences.contextIsolation !== false && preferences.nodeIntegration !== true;
    return { disableDialogs: true, ...(sandboxed ? { sandbox: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: true } : {}) };
  }
  // Sandboxed renderers get the refusal preload in every frame. The desktop's own
  // preloads separately confine their privileged bridges to the main frame.
  const sandboxed = preferences.sandbox !== false && preferences.contextIsolation !== false;
  return {
    disableDialogs: true,
    ...(sandboxed ? { sandbox: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: true } : {}),
  };
}

export function createWindow(options: BrowserWindowConstructorOptions): BrowserWindow {
  return protect(new BrowserWindow(isShielded() ? {
    ...shieldOptions(options),
    webPreferences: { ...options.webPreferences, ...checkWebPreferences(options.webPreferences) },
  } : inBackground() ? { ...options, webPreferences: { ...options.webPreferences, ...checkWebPreferences(options.webPreferences) } } : options));
}

export function createBaseWindow(options: BaseWindowConstructorOptions): BaseWindow {
  return protect(new BaseWindow(isShielded() ? shieldOptions(options) : options));
}

function shieldOptions<T extends BaseWindowConstructorOptions>(options: T): T {
  const hidden = { ...options, show: false, focusable: false, alwaysOnTop: false, acceptFirstMouse: false };
  // ElectronNSPanel adds CanJoinAllSpaces itself, regardless of our calls.
  if (hidden.type === "panel" && neutralizeCheck("use an ordinary auxiliary window")) delete hidden.type;
  return hidden;
}

export function protect<T extends BaseWindow>(window: T): T {
  const shield = state[stateKey];
  if (!shield) return window;
  const ignore = window.setIgnoreMouseEvents.bind(window);
  ignore(true);
  shield.lower(window.getNativeWindowHandle());
  shield.inspect("window created");
  // Every input/order request (including IPC handlers) goes through this window.
  window.setIgnoreMouseEvents = (ignores) => {
    if (!ignores) failShield("refused to enable window pointer input");
    ignore(true);
  };
  window.setFocusable = (enabled) => {
    if (enabled) failShield("refused window focusability");
  };
  window.setFullScreen = () => failShield("refused Electron full screen");
  window.setSimpleFullScreen = () => failShield("refused Electron simple full screen");
  window.setKiosk = () => failShield("refused Electron kiosk mode");
  if ("webContents" in window) {
    (window as unknown as BrowserWindow).webContents.focus = () => failShield("refused webContents focus");
  }
  window.focus = () => failShield("refused window focus");
  window.show = () => failShield("refused active window show");
  window.moveTop = () => failShield("refused raising a window");
  window.setAlwaysOnTop = () => failShield("refused floating a window");
  window.setVisibleOnAllWorkspaces = () => failShield("refused placing a window on all Spaces");
  const showInactive = window.showInactive.bind(window);
  window.showInactive = () => {
    shield.inspect("before ordering window");
    showInactive();
    shield.inspect("window ordered");
  };
  return window;
}
