import { readFileSync } from "node:fs";
import { applyLanguagePreference, getLanguagePreference, initRuntimeLocale, subscribeLocale, t } from "@cadrega/i18n";
import { collaudoHelper, inBackground } from "./background";
import { quietPages } from "./background-pages";
import { verifyBundlePeer, verifyShellPeer } from "./check-admission";
import { requireElectronEntry } from "../../scripts/electron-entry.cjs";
import { admitCheckPromptData, createWindow, nativeInteraction, neutralizeCheck, armCheckShield, connectToParentShell, failShield, helperLane, isShielded, refuseShellAdmission } from "./check-shield";
import { isEntryPoint } from "../../packages/shared/src/entry-points";
import { actor, dialogMessage, localOnly, need, remoteComputer, setComputer, setConsent } from "./computer";
import { helperPin } from "./computer-media";
import { computers, notifyJobsSwitched, type CoreConnect } from "./computers";
import { randomUUID } from "node:crypto";
import { holdComputerWindow, holdInWindowProfile, sameFolder } from "../../packages/connect/src/computer-locks";
import type { HostState, ScreenWatch } from "../../packages/core/src/connect-host";
import { fileInside, folderOf, holdStandaloneWindow, installPermissions, listApps, loadPage, finishForgetting, openComputerWindow, openPath, openWebPage, openWithApp, openWithProgram, removeComputerFiles, revealPath, saveChosenFile, showScreenViewer, startComputerClient, startScreenViewer } from "./powers";
import { isTerminal, openersFor } from "./openers";
import { computerKeyOf, shellRefusedHere, standaloneComputerFolders, standaloneDesktop } from "./standalone";
import { titleBarOverlay, windowChrome, windowControlsArguments, windowControlsFor } from "./window-chrome";
import { z } from "zod";
import { cleanup } from "../../packages/shared/src/cleanup";
import { CoreLink, type CoreChannel } from "../../packages/shared/src/desktop-link";
import { confineAppFrames, holdAppPages } from "./app-frames";
import { installCodexLogin } from "./codex-login";
import { installClaudeLogin } from "./claude-login";
import { installAntigravityLogin } from "./antigravity-login";
import { installMediaFiles } from "./media-files";
import { installAppZoom } from "./app-zoom";
import { WindowHost, dialogs, type AppHost } from "./app-host";
import { trackAdmittedShell, ShellHost } from "./shell-host";
import { installConsoleRedaction, loadFailure } from "./redact";
import { armDesktopUpdate, detectDesktopUpdateMode } from "./updater";
import type { AppUpdateStatus } from "@cadrega/contracts";
import { UnsavedFiles } from "./unsaved-files";
import { CanvasRenderer, connectCanvasRenderer } from "./canvas-renderer";
import { CanvasPreviewer, connectCanvasPreviewer } from "./canvas-previewer";
import { startRemoteBrowser, type RemoteBrowserHostApi } from "./browser-remote-host";
import { helperWork } from "./helper-quiescence";
import { startUnifiedWindow, type UnifiedWindow } from "./unified-window";
import { UNIFIED_CHANNELS } from "../../packages/contracts/src/unified-window";
import {
  app,
  BaseWindow,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeTheme,
  type WebContents,
  webContents,
} from "electron";
import { fork, type ChildProcess } from "node:child_process";
import { Socket } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import { legacyDraftReader } from "./native-draft-migration";
import { nativeDrafts } from "./native-drafts";
import { draftsStore, electronSealer, quietDrafts, type Finish } from "./drafts-store";
import { pageDocuments } from "./arbiter-pages";
import { connectBrowserProcess } from "./browser-process";
import { connectWalletProcess } from "./wallet-process";
import { BrowserHost, windowBounds } from "./browser-host";
import { ChatOverlay } from "./chat-overlay";
import { PillWindow } from "./pill";
import { PipWindow } from "./pip";
import { loadTrackpad } from "./trackpad";
/** What "Apri con" offers for a chat's folder: Finder, and the editors and
 * terminals found in the usual application folders; on Windows and Linux the
 * file manager and the programs found where they install or on PATH (openers.ts). */
const OPENERS = openersFor(process.platform);
/** Each with its own icon, as Codex's "Apri con" shows them (powers.ts lists them, never to a Computer). */
function installedOpeners() {
  return listApps(actor(), OPENERS);
}
/** A chat's folder opened with one of the openers: the Finder shows it, the others are given it. */
async function openWith(id: unknown, path: unknown) {
  // Whether the page asks it or the shell's own menu, the folder is checked and opened by powers.ts.
  const folder = folderOf(actor(), path);
  if (id === "finder") return openPath(actor(), folder);
  const opener = OPENERS.find((o) => o.id === id);
  if (!opener) throw new Error("Unknown application");
  if (process.platform === "darwin") await openWithApp(actor(), opener.app!, folder);
  else await openWithProgram(actor(), opener, folder, folder);
}
/** «Apri in GitHub»: only a GitHub page, which the core worked out (files.remoteUrl). */
function githubPage(url: unknown) {
  if (typeof url !== "string") return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === "github.com" ? parsed.href : null;
  } catch {
    return null;
  }
}
/**
 * The app's pages: its window, or in helper mode the shell's surfaces of the app
 * (app-host.ts). Everything that trusts a sender or pushes to the app asks it.
 */
let host: AppHost | undefined;
/**
 * Windows and Linux: the app's own window as the ONE window on every paired Computer
 * (unified-window.ts); undefined on macOS, in a helper, and in a window on one Computer.
 */
let unified: UnifiedWindow | undefined;
/** Settings › Computer's service (computers.ts), for the one window's «Apri» of a Computer. */
let computersService: ReturnType<typeof computers> | undefined;
/**
 * The app's own pages. Another Computer's page shown inside the one window is NEVER one of them,
 * whatever window it sits in: it is that Computer's, refused every channel of the app (Settings ›
 * Computer's `computer.admin` included) but its own `embeddedComputer.*` (unified-window.ts).
 */
const isApp = (contents: WebContents | null | undefined) => !!contents && !unified?.embeddedOf(contents) && !!host?.owns(contents);
/** Edits not on disk yet: a close or quit writes them first. */
const unsaved = new UnsavedFiles(() => host);
let rendererOrigin: string | undefined;
let auxiliaryClosing: Promise<void> = Promise.resolve();
const trustedOrigin = (url: string) => {
  try { return !!rendererOrigin && new URL(url).origin === rendererOrigin; } catch { return false; }
};
let browser: BrowserHost | undefined, chat: ChatOverlay | undefined;
/** Delivery 3: this Computer's browser for its paired Computers' windows (browser-remote-host.ts). */
let remoteBrowser: RemoteBrowserHostApi | undefined;
/** The pill over every app: new chats, voice chats and the chats at work. */
let pill: PillWindow | undefined;
/** The pages agents work on, as a deck over the chat (pip.ts). */
let pip: PipWindow | undefined;
/** The core: forked here, or in helper mode the one the shell started, over its link. */
let core: CoreChannel | undefined,
  /** Forked here, as the app's own core: it stops with the app. */
  forked: ChildProcess | undefined,
  /** In helper mode, the core's desktop link: the core outlives the helper, which lets go of it. */
  link: CoreLink | undefined,
  /** A standalone window on another Computer: its own Connect client, which its link reaches (standalone.ts). */
  computerClient: ChildProcess | undefined,
  window: BrowserWindow | undefined,
  quitting = false;
/**
 * Helper mode (docs/shell.md): the native shell owns the window and passes the
 * path of its socket. Electron runs beside it with no Dock icon and no window of
 * its own: it reaches the core the shell started over the core's desktop link,
 * keeps the core's bridges, and holds the web content the shell shows.
 */
const shellSocket = process.env.CADREGA_SHELL_SOCKET;
/**
 * Windows and Linux (standalone.ts): no native shell there to admit this desktop, so it starts
 * standalone, its own window over the core it forks, from a repository as from a package, and
 * loads nothing of the shell's admission (check-shield.node, verifyShellPeer). A shell's socket
 * named there is refused before anything native is loaded. macOS is exactly as it was: no
 * standalone, and a repository desktop without an admitted shell refuses to start.
 */
const standalone = standaloneDesktop(process.platform, shellSocket);
const shellRefused = shellRefusedHere(process.platform, shellSocket);
if (shellRefused) refuseShellAdmission(shellRefused);
let authenticatedShell: Socket | undefined;
if (!standalone && ((!app.isPackaged && (shellSocket || !isShielded())) || (app.isPackaged && shellSocket && process.env.CADREGA_NATIVE_COMPOSER === "1"))) {
  if (!shellSocket) failShield("repository desktop requires an admitted shell");
  const admission = connectToParentShell(shellSocket);
  const lane = app.isPackaged ? (verifyBundlePeer(admission, process.execPath) ? "bundle" : undefined) : helperLane(admission.lane, process.env, app.commandLine.hasSwitch("use-mock-keychain"));
  if (!lane || (lane !== "bundle" && !verifyShellPeer(admission, process.env)) || (lane === "installed" && isShielded())) refuseShellAdmission("shell admission does not match the helper's lane");
  if (lane === "check" && !isShielded()) armCheckShield(() => app.setActivationPolicy("prohibited"));
  if (lane === "check") admitCheckPromptData(process.env.CADREGA_CHECK_DATA);
  authenticatedShell = new Socket({ fd: admission.fd, readable: true, writable: true });
  trackAdmittedShell(authenticatedShell);
}
requireElectronEntry(undefined, app.isPackaged || !!authenticatedShell || standalone);
// The installed development helper runs from Electron.app, without the
// packaged helper's LSUIElement. Set its policy before constructing any host
// or window. The shell remains the application with a Dock icon.
if (shellSocket && process.platform === "darwin" && !neutralizeCheck("hide the helper Dock icon")) {
  app.setActivationPolicy("accessory");
}
/**
 * A standalone window on another Computer (`--computer=<key>`: powers.ts `openComputerWindow`),
 * named its folder (CADREGA_DATA_DIR) and its pairing (CADREGA_COMPUTER) by the window that opened
 * it. A switch that names no key, or no pairing, and it does not start.
 */
const standaloneKey = standalone ? computerKeyOf(process.argv) : undefined;
if (standaloneKey === null || (standaloneKey && !process.env.CADREGA_COMPUTER)) {
  console.error("standalone: a window on another Computer needs --computer=<key> and its pairing (CADREGA_COMPUTER); it does not start");
  process.exit(2);
}
delete process.env.CADREGA_SHELL_HELPER_SHIELD;
// Whatever the helper logs goes through one redaction: the core's addresses lose their query
// and fragment, its tokens are replaced (redact.ts). From a bundle this output is the person's log.
installConsoleRedaction();
const helper = shellSocket
  ? new ShellHost(
      join(__dirname, "preload.cjs"),
      (page) => unsaved.settle("close", [page]),
      { list: installedOpeners, open: openWith },
      unsaved,
    )
  : undefined;
if (helper) {
  // Its windows are covered by the shell's, and by each other: they must still draw.
  app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  app.commandLine.appendSwitch("disable-features", "MacWebContentsOcclusion");
}
// A Cadrega Collaudo's helper runs only under its own shell, which admitted its installation and
// names its folders: started alone it would take the person's app's (review B2). It goes.
if (app.isPackaged && collaudoHelper() && !process.env.CADREGA_SHELL_SOCKET) {
  console.error("Cadrega Collaudo: its helper runs only under its own shell; it does not start");
  process.exit(78);
}
// «Cadrega Collaudo» for the Collaudo, never taken for the person's app (its menu, macOS's list of
// apps); «Cadrega 3» otherwise, as always (a renamed build keeps its Keychain's «Safe Storage»).
app.setName(app.isPackaged && collaudoHelper() ? "Cadrega Collaudo" : "Cadrega 3");
if (process.platform === "win32") app.setAppUserModelId?.("app.cadrega.desktop");
// What a page could do by itself (a dialog, printing, a download's panel, Picture-in-Picture, sound),
// in a Collaudo in the background: nothing (background-pages.ts, review B1).
if (helper) quietPages(join(__dirname, "background-preload.cjs"));
app.setPath(
  "userData",
  resolve(
    process.env.CADREGA_DATA_DIR ?? join(app.getPath("appData"), "Cadrega 3"),
  ),
);
/**
 * A window on another Computer (CADREGA_COMPUTER): its folder, this helper's userData, held through
 * that Computer's use lock, SHARED, for this helper's whole life and before anything touches the
 * folder (packages/connect/src/computer-locks.ts), as its shell holds it before making it
 * (apps/shell/src/computer_hold.rs). «Dimentica» refuses while either holds it, even once the shell
 * has gone (GPT-6.2 Astra's third reading, rule 4). Its pairing gone, or a «Dimentica» of it open,
 * and this helper does not start. The descriptor is a raw one, which nothing closes (Node never
 * closes a descriptor by itself): the process's end lets it go.
 */
function holdThisComputer() {
  const pairing = process.env.CADREGA_COMPUTER;
  if (!pairing) return;
  // Electron takes its userData by path: the path must still name the folder the shell's door holds
  // (CADREGA_WINDOW_FOLDER_ID, device:inode: apps/shell/src/computer_hold.rs), checked under this
  // helper's own hold before anything touches it, and again once Electron is ready. A standalone
  // window (no shell: standalone.ts) holds and makes its folder itself, and checks that one.
  let folder = process.env.CADREGA_WINDOW_FOLDER_ID ?? "";
  // Another Computer's helper inside this Mac's single window: a profile of its own inside that
  // window folder (CADREGA_PROFILE_FOLDER_ID), so that the mirror window («Apri») and it live
  // together; the window folder held all the same.
  const inWindow = process.env.CADREGA_SECOND_HELPER === "1";
  const profileId = process.env.CADREGA_PROFILE_FOLDER_ID ?? "";
  try {
    if (inWindow) holdInWindowProfile(app.getPath("userData"), pairing, folder, profileId);
    else if (standaloneKey) {
      standaloneComputerFolders(standaloneKey, app.getPath("userData"), pairing);
      folder = holdStandaloneWindow(actor(), app.getPath("userData"), pairing);
    } else holdComputerWindow(app.getPath("userData"), pairing, folder);
  } catch (error) {
    console.error(`helper: this window on a Computer does not start: ${(error as Error).message}`);
    process.exit(3);
  }
  void app.whenReady().then(() => {
    const profile = app.getPath("userData");
    if (inWindow ? !sameFolder(dirname(profile), folder) || !sameFolder(profile, profileId) : !sameFolder(profile, folder)) {
      console.error("helper: this window's folder is no longer the one its shell holds; it ends");
      app.exit(3);
    }
  });
}
holdThisComputer();
// Where the browser saves downloads; a test instance keeps them out of the person's folder.
if (process.env.CADREGA_DOWNLOADS_DIR)
  app.setPath("downloads", resolve(process.env.CADREGA_DOWNLOADS_DIR));
/** The app's window, with what only a window has: the trackpad, closing, reloading. */
function openWindow(url: string) {
  // package-desktop.mjs puts the icon beside main.cjs. The source tree keeps
  // it in resources. Neither layout needs a filesystem probe at window creation.
  const icon = process.platform === "darwin" ? undefined
    : join(__dirname, basename(dirname(__dirname)) === "apps" ? "resources/desktop/icon-512.png" : "icon.png");
  const window = createWindow({
    width: 1450,
    height: 950,
    minWidth: 800,
    minHeight: 600,
    title: "Cadrega 3",
    ...(icon ? { icon } : {}),
    // macOS backs the translucent sidebar with window vibrancy, so the window
    // itself is transparent there, under its traffic lights. Elsewhere a transparent
    // window only bleeds: the theme's ground, and the system's minimize, maximize and
    // close over the page's titlebar, or its own frame (window-chrome.ts).
    ...windowChrome(process.platform, process.env, nativeTheme.shouldUseDarkColors),
    webPreferences: {
      // Which controls the window has, for the page's titlebar (preload.ts `windowControls`).
      ...(process.platform === "darwin" ? {} : { additionalArguments: windowControlsArguments(process.platform, process.env) }),
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      // The motion probes (.test-data/moveset) measure frames: their window
      // keeps drawing even when other windows cover it.
      backgroundThrottling: process.env.CADREGA_PROBE_FRAMES !== "1",
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  // The overlay's symbols follow the app's theme (Settings › Appearance sets nativeTheme's source).
  if (windowControlsFor(process.platform, process.env) === "overlay") {
    const follow = () => {
      if (!window.isDestroyed()) window.setTitleBarOverlay(titleBarOverlay(nativeTheme.shouldUseDarkColors));
    };
    nativeTheme.on("updated", follow);
    window.once("closed", () => nativeTheme.off("updated", follow));
  }
  installAppZoom(window.webContents);
  // Closing with edits in the air: they are written first (see unsaved-files.ts).
  // Three fingers on the trackpad (when macOS gives them to apps: Trackpad →
  // Altri gesti → Scorri tra le pagine con tre dita): the moveset's commands.
  window.on("swipe", (_event, direction) => {
    if (["left", "right", "up", "down"].includes(direction))
      window.webContents.send("moveset.swipe", direction);
  });
  // Two fingers as macOS tells them: when they touch, lift, and what is momentum.
  const stopFingers = loadTrackpad()?.watch(window.getNativeWindowHandle(), (phase, momentum, dx, dy, t) => {
    if (window.isDestroyed()) return;
    // In the page's own pixels, as its wheel events are.
    const zoom = window.webContents.getZoomFactor();
    window.webContents.send("moveset.fingers", phase, momentum, dx / zoom, dy / zoom, t);
  });
  window.once("closed", () => stopFingers?.());
  const contents = window.webContents;
  unsaved.guardWindow(window, next => isEntryPoint(next, url), next => loadPage(actor(), contents, next, "app", url));
  window.webContents.on("will-redirect", (event, next) => {
    if (!isEntryPoint(next, url)) event.preventDefault();
  });
  confineAppFrames(window.webContents);
  holdAppPages(window.webContents);
  return window;
}
/** The app's own core, outside helper mode: this Mac's, run by Electron as Node. */
function forkCore(systemLocales: readonly string[] | undefined) {
  return fork(join(__dirname, "../core/core.mjs"), [], {
    execPath: process.execPath,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      CADREGA_DESKTOP_BROWSER: "1",
      CADREGA_SYSTEM_LOCALES: systemLocales?.join(","),
      CADREGA_DATA_DIR:
        process.env.CADREGA_DATA_DIR ?? app.getPath("userData"),
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
}
/**
 * This Mac's core's private Connect commands (packages/core/src/connect-host.ts), over the core's
 * channel (the desktop link, or the fork's IPC): `connect.reconcile`, answered with its id; the changes the core says without one are kept as its last word. Never
 * sent from a window on another Computer: its channel leads to that Computer's client.
 */
function coreConnect(): CoreConnect {
  let last: HostState | undefined;
  const listeners = new Set<(state: HostState) => void>();
  const waiting = new Map<string, (message: Record<string, unknown>) => void>();
  const watchers = new Set<(watch: ScreenWatch) => void>();
  const watchOf = (value: unknown): ScreenWatch | undefined => {
    if (value === null) return null;
    const w = value as { peer?: unknown; state?: unknown } | null;
    return w && typeof w.peer === "string" && /^[A-Za-z0-9_-]{43}$/.test(w.peer) && (w.state === "opening" || w.state === "open" || w.state === "waiting") ? { peer: w.peer, state: w.state } : undefined;
  };
  let heard: CoreChannel | undefined;
  const listen = () => {
    if (!core || heard === core) return core;
    heard = core;
    core.on("message", (value: unknown) => {
      const message = value as Record<string, unknown> | null;
      if (message?.type === "connect.screen") {
        if (typeof message.id === "string") {
          waiting.get(message.id)?.(message);
        } else {
          const watch = watchOf(message.watch);
          if (watch !== undefined) for (const listener of watchers) listener(watch);
        }
        return;
      }
      if (message?.type === "connect.screen.stopped" || message?.type === "connect.places") {
        if (typeof message.id === "string") waiting.get(message.id)?.(message);
        return;
      }
      if (message?.type !== "connect.state") return;
      const id = typeof message.id === "string" ? message.id : undefined;
      // In the order the core said them: its last word, with the revision of the settings it
      // answers and the digest of the values it applied.
      last = {
        state: message.state as HostState["state"],
        bridge: (message.bridge as string | null) ?? null,
        ...(typeof message.error === "string" ? { error: message.error } : {}),
        ...(typeof message.applied === "string" ? { applied: message.applied } : {}),
        ...(typeof message.values === "string" ? { values: message.values } : {}),
      };
      if (!id) for (const listener of listeners) listener(last);
      else waiting.get(id)?.(message);
    });
    return core;
  };
  // Each counted until answered (helper-quiescence.ts): no retirement under a Connect request.
  const ask = (type: "connect.reconcile" | "connect.screen.get" | "connect.screen.stop" | "connect.places.get" | "connect.places", extra: Record<string, string> = {}, timeout = 30_000) =>
    helperWork.track("connect request", new Promise<Record<string, unknown>>((resolve, reject) => {
      if (process.env.CADREGA_COMPUTER) return reject(new Error(t("desktop.core.remoteCannotReach")));
      const channel = listen();
      if (!channel) return reject(new Error(t("desktop.core.notConnected")));
      const id = randomUUID();
      const timer = setTimeout(() => (waiting.delete(id), reject(new Error(t("desktop.core.noReply")))), timeout);
      waiting.set(id, (message) => (clearTimeout(timer), waiting.delete(id), resolve(message)));
      channel.send({ ...extra, type, id });
    }));
  return {
    async reconcile() {
      // The answer is the core's word once it has reconciled, with the revision it applied.
      await ask("connect.reconcile");
      return last!;
    },
    state: () => (listen(), last),
    onState(listener) {
      listen();
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async screen() {
      return watchOf((await ask("connect.screen.get", {}, 2000)).watch);
    },
    onScreen(listener) {
      listen();
      watchers.add(listener);
      return () => void watchers.delete(listener);
    },
    async stopScreen(peer) {
      // True only on the core's word that every socket of that viewing has closed.
      return (await ask("connect.screen.stop", { peer })).ok === true;
    },
    async places(changed) {
      // Delivery 2: the «Cadrega projects» folder as the core decides it; after a change, once the
      // core has read the owner's folders again.
      const answer = await ask(changed ? "connect.places" : "connect.places.get", {}, changed ? 30_000 : 2000);
      const cadrega = answer.cadrega as { path?: unknown; made?: unknown } | null | undefined;
      if (cadrega === null) return null;
      return cadrega && typeof cadrega.path === "string" && cadrega.path.startsWith("/") && typeof cadrega.made === "boolean" ? { path: cadrega.path, made: cadrega.made } : undefined;
    },
    jobsSwitched() {
      // Delivery 4: tell this Mac's core (`connect.jobs`) so paired Computers learn the switch changed.
      if (!process.env.CADREGA_COMPUTER) notifyJobsSwitched(core);
    },
  };
}

/**
 * Settings › Computer, served here (computers.ts): the app's own page, its main frame, and this
 * Mac's own core only (power `computer.admin`: a window on another Computer is refused). Nothing of
 * it is a route of the core; a paired machine cannot reach it.
 */
function installComputers() {
  const data = app.getPath("userData");
  const shellExecutable = process.env.CADREGA_SHELL_EXE || undefined;
  const service = computers({
    data,
    coreBundle: join(__dirname, "../core/core.mjs"),
    shell: shellExecutable,
    // Windows and Linux: a Computer opens in a standalone window of its own (standalone.ts).
    standaloneWindows: standalone,
    core: coreConnect(),
    powers: {
      openWindow: (key) => openComputerWindow(actor(), shellExecutable!, key),
      removeFiles: (pin, name, patience) => removeComputerFiles(actor(), data, pin, name, patience),
      finishForgetting: () => finishForgetting(actor(), data),
      // The viewing's module is this installation's own, resolved by processes.ts from where this
      // code runs (`connectModule`): never given here.
      startScreen: (key) => startScreenViewer(actor(), data, key),
      showScreen: (port) => showScreenViewer(actor(), port),
    },
    // This window's shell, if it is one (helper mode), reads the pairings again; the one window
    // of Windows and Linux too (unified-window.ts), at once.
    pairingsChanged: () => {
      helper?.computersChanged();
      void unified?.refresh();
    },
    // «Browser da altri Computer» written here: this helper's browser follows at once.
    browserSwitched: (on) => remoteBrowser?.switched(on),
    releaseComputer: (pin: string) => helper?.releaseComputer(pin),
    releaseEnded: (pin: string) => helper?.releaseEnded(pin),
    // And says which Computers its sidebar hides, and shows one again («Mostra»).
    sidebar: helper,
    send: (event) => {
      for (const contents of webContents.getAllWebContents())
        if (isApp(contents) && !contents.isDestroyed())
          try {
            contents.send("computers.event", event);
          } catch {
            // A page whose frame is going: it reads the view again when it comes back.
          }
    },
  });
  computersService = service;
  // Settings › Moveset's words: whether this window lists paired Computers, as its shell says
  // (`window.computers`), and nothing of the Computers' view (Astra's fourth reading).
  ipcMain.handle("moveset.pairedComputers", (event) => isApp(event.sender) && helper?.pairedComputers() === true);
  helper?.onPairedComputers(() => {
    for (const contents of webContents.getAllWebContents())
      if (isApp(contents) && !contents.isDestroyed())
        try {
          contents.send("moveset.pairedComputers", helper?.pairedComputers() === true);
        } catch {
          // A page whose frame is going: it asks again when it comes back.
        }
  });
  // A window on another Computer never makes this Mac reachable (its folder is the pairing's).
  if (!process.env.CADREGA_COMPUTER) void helperWork.track("computers start", service.started()).catch(() => {});
  helper?.quiescence.probe("computers", service.pendingWork);
  app.once("will-quit", () => service.close());
  const allowed = async (event: Electron.IpcMainInvokeEvent) => {
    if (!isApp(event.sender) || event.senderFrame !== event.sender.mainFrame) throw new Error(t("desktop.computers.appPageOnly"));
    await need("computer.admin", actor());
  };
  const text = (value: unknown) => (typeof value === "string" ? value.slice(0, 2048) : "");
  // A folder's path whole, or refused: never cut (a cut path may name a wider folder that exists).
  const folderPath = (value: unknown) => {
    if (typeof value !== "string" || !value.startsWith("/") || value.length > 4096) throw new Error(t("desktop.folder.notOnThisMac"));
    return value;
  };
  // «Cartelle per gli altri computer»: what the other Computers may reach of this Mac, decided only
  // in this Mac's own window (besides `computer.admin`, the files' rule: never a window on another Computer).
  const ownFolders = <T,>(run: () => Promise<T>) => {
    localOnly(t("desktop.localOnly.folders"), actor());
    return run();
  };
  const handlers: Record<string, (...args: unknown[]) => Promise<unknown>> = {
    view: () => service.view(),
    setReachable: (on) => service.setReachable(on === true),
    setBridge: (url) => service.setBridge(typeof url === "string" ? text(url) : null),
    setDirect: (on) => service.setDirect(on === true),
    // Delivery 3: what other Computers may do with this Computer's browser, decided only in its own window.
    setBrowserFromOthers: (on) => {
      localOnly(t("desktop.localOnly.browser"), actor());
      return service.setBrowserFromOthers(on === true);
    },
    // Delivery 4: whether paired Computers' agents may start jobs here, decided only in this Mac's own window.
    setJobsFromOthers: (on) => {
      localOnly(t("desktop.localOnly.jobs"), actor());
      return service.setJobsFromOthers(on === true);
    },
    setName: (name) => service.setName(text(name)),
    removeVisitor: (id) => service.removeVisitor(text(id)),
    renameVisitor: (id, name) => service.renameVisitor(text(id), text(name)),
    setScreen: (id, on) => service.setScreen(text(id), on === true),
    stopScreen: (id) => service.stopScreen(text(id)),
    openScreen: (id) => service.openScreen(text(id)),
    closeScreen: (id) => service.closeScreen(text(id)),
    forget: (id) => service.forget(text(id)),
    rename: (id, name) => service.rename(text(id), text(name)),
    setCloneDestination: (path) => service.setCloneDestination(typeof path === "string" ? text(path) : null),
    setCloneOwners: (owners) => service.setCloneOwners(Array.isArray(owners) ? owners.slice(0, 20).map(text) : []),
    addFolderRoot: (path) => ownFolders(() => service.addFolderRoot(folderPath(path))),
    removeFolderRoot: (path) => ownFolders(() => service.removeFolderRoot(folderPath(path))),
    adopt: (path) => service.adopt(text(path)),
    unadopt: (path) => service.unadopt(text(path)),
    open: (id) => service.open(text(id)),
    check: (id) => service.check(typeof id === "string" ? text(id) : undefined),
    show: (id) => service.show(text(id)),
    offer: () => service.offer(),
    accept: (code) => service.accept(text(code)),
    answer: (id, yes) => service.answer(text(id), yes === true),
    cancel: (id) => service.cancel(text(id)),
    seen: (id) => service.seen(text(id)),
  };
  for (const [name, handle] of Object.entries(handlers))
    ipcMain.handle(`computers.${name}`, async (event, ...args: unknown[]) => {
      const done = helperWork.begin("computers request");
      try {
        await allowed(event);
        return await handle(...args);
      } finally { done(); }
    });
}

/**
 * A window someone can see (the pill, the deck, the floating chat, a sheet, any other), or DevTools
 * open: the helper's end would take them away (helper-quiescence.ts). The unseen windows (opacity 0:
 * the surfaces', the browser's) are the other sources' to count.
 */
function windowInSight(): string | null {
  for (const window of BaseWindow.getAllWindows())
    if (!window.isDestroyed() && window.isVisible() && window.getOpacity() > 0) {
      const title = window.getTitle();
      return `a window in sight${title ? ` («${title.slice(0, 40)}»)` : ""}`;
    }
  for (const contents of webContents.getAllWebContents())
    if (!contents.isDestroyed() && contents.isDevToolsOpened()) return "DevTools open";
  return null;
}

/**
 * Give the first app page a head start on its lazy chunks. A native-only window may
 * never load a page, so bound the wait for the pill's global voice shortcut.
 * Keep the IPC handlers available throughout, including Settings' visibility switch.
 */
function deferPill(pages: AppHost, pending: PillWindow) {
  const main = pages.window();
  let waiting = true;
  const watch = (_event: unknown, contents: WebContents) => {
    contents.once("did-finish-load", () => {
      if (waiting && pages.owns(contents)) loaded();
    });
  };
  const stopWatching = () => {
    waiting = false;
    clearTimeout(timer);
    app.off("web-contents-created", watch);
    main?.off("ready-to-show", loaded);
  };
  const cancel = () => {
    stopWatching();
    app.off("will-quit", cancel);
    main?.off("closed", cancel);
  };
  const create = () => {
    cancel();
    if (!quitting && !unsaved.ending && pill === pending) pill.create();
  };
  const loaded = () => {
    stopWatching();
    timer = setTimeout(create, 250).unref();
  };
  let timer = setTimeout(create, 2_000).unref();
  app.once("will-quit", cancel);
  if (main) {
    main.once("ready-to-show", loaded);
    main.once("closed", cancel);
  } else app.on("web-contents-created", watch);
}

/**
 * A helper whose profile another process still holds (the one before it, still ending) ends at
 * once with this code, never through the quit road (it has no window, no page and nothing to save,
 * and that road's guards kept it alive and never ready: `p1a-restart`, 2026-11-21): the shell's
 * watch sees the end and starts it again (apps/shell/src/helper.rs `PROFILE_HELD`).
 */
const PROFILE_HELD = 77;
function savedLanguage(): string | undefined {
  try {
    const saved = JSON.parse(readFileSync(join(app.getPath("userData"), "appearance.json"), "utf8"));
    return typeof saved?.language === "string" ? saved.language : undefined;
  } catch {
    return undefined;
  }
}

if (!app.requestSingleInstanceLock()) {
  if (shellSocket) app.exit(PROFILE_HELD);
  else app.quit();
} else {
  app.on("second-instance", () => host?.reveal());
  void app.whenReady().then(async () => {
    const systemLocales = app.getPreferredSystemLanguages?.();
    if (systemLocales?.length) initRuntimeLocale(systemLocales);
    applyLanguagePreference(savedLanguage());
    ipcMain.on("desktop.locale", (event) => {
      event.returnValue = { systemLocales, language: getLanguagePreference() };
    });
    // PiP has no core client, so it cannot hear the appearance push itself.
    subscribeLocale(() => pip?.webContents?.send("pip.language", getLanguagePreference()));
    if (helper) {
      helper.installQuitMenu();
      subscribeLocale(() => helper.installQuitMenu());
    }
    // The shell is up before the helper: without it there is nothing to do.
    if (helper && shellSocket) {
      await helper.connect(shellSocket, () => {
        // Final teardown after the shell’s decision. A signal cannot open another question.
        unsaved.ending = true;
        app.quit();
        // The shell is gone, and its helper has no reason to be. A quit can be held back (a
        // window that will not close, a wait that never ends), and nothing then ended it: a
        // helper left behind keeps its profile's lock, and every helper a later shell starts
        // on the same data goes away at once, for as long as it lives (seen 2026-11-11: one
        // forty minutes old, its shell long closed). Past the clean-up's own eight seconds it
        // just goes.
        setTimeout(() => app.exit(0), 12_000);
      }, authenticatedShell);
    }
    // Dictation gets the microphone and the code editor reads the clipboard, only for the app's
    // pages (the chat over a page is the app too), as powers.ts and the table decide.
    installPermissions(actor(), (contents, origin, mainFrame) =>
      (isApp(contents) || (!!contents && (contents === chat?.webContents || contents === pill?.webContents))) && mainFrame && trustedOrigin(origin),
    );
    let channel: CoreChannel;
    if (helper) {
      // The shell started the core and says where it is. A helper that crashed and was
      // started again connects again: the core and its agents' turns go on meanwhile.
      const where = await helper.core;
      channel = link = await CoreLink.connect(where.link.path, where.link.token);
    } else if (standaloneKey) {
      // A standalone window on another Computer: its own Connect client, then its desktop link,
      // as a helper reaches the client its shell started (standalone.ts, powers.ts).
      const client = await startComputerClient(actor(), process.env.CADREGA_COMPUTER!);
      computerClient = client.child;
      app.once("will-quit", () => computerClient?.stdin?.end());
      channel = link = await CoreLink.connect(client.ready.link.path, client.ready.link.token);
    } else {
      channel = forked = forkCore(systemLocales);
      forked.stdout?.pipe(process.stdout);
      forked.stderr?.pipe(process.stderr);
    }
    core = channel;
    connectBrowserProcess(core, () => browser, () => remoteBrowser);
    connectCanvasRenderer(core, new CanvasRenderer());
    connectCanvasPreviewer(core, new CanvasPreviewer());
    connectWalletProcess(core);
    const shownArchiveRows = new Set<string>();
    const showStartupWarnings = (rows: string[]) => {
      if (!host || remoteComputer()) return;
      const fresh=rows.filter(row=>!shownArchiveRows.has(row));
      if (!fresh.length) return;
      for (const row of fresh) shownArchiveRows.add(row);
      void dialogs.message(host,{type:"warning",message:t("desktop.startup.dataUnreadable"),
        detail:t("desktop.startup.otherChats", { rows: fresh.join("\n") })});
    };
    const inWindowPage = (sender: WebContents) => !!remoteComputer() && process.env.CADREGA_SECOND_HELPER === "1" && isApp(sender);
    const botWebDrafts = () => !!remoteComputer() && process.env.CADREGA_SECOND_HELPER === "1" && process.env.CADREGA_NATIVE_COMPOSER === "1";
    const subscribePageDrafts = (store: ReturnType<typeof draftsStore>) => {
      // What the composer surface renders: pushed to it only (version 5.1: the admission covers every
      // call and every push; a Media view of this helper hears nothing of the attempts).
      store.subscribe((snapshot) => {
        for (const page of webContents.getAllWebContents())
          if (!page.isDestroyed() && inWindowPage(page) && !!helper?.composerSurface(page)) page.send("desktop.attempts.changed", snapshot);
      });
      return store;
    };
    let drafts: ReturnType<typeof draftsStore> | undefined;
    const arbiter = () =>
      (drafts ??= (() => {
        const mirror = !!remoteComputer() && process.env.CADREGA_NATIVE_COMPOSER === "1" && process.env.CADREGA_SECOND_HELPER !== "1";
        const folder = remoteComputer() && !mirror ? dirname(app.getPath("userData")) : app.getPath("userData");
        const store = draftsStore(folder, electronSealer, (line) => console.error(`helper: ${line}`), quietDrafts(inBackground), { mirror });
        return botWebDrafts() ? store : subscribePageDrafts(store);
      })());
    let botDrafts: ReturnType<typeof draftsStore> | undefined;
    // Under CADREGA_NATIVE_COMPOSER=1, normal paired chats own `bozze-native-v1.enc` (fencing legacy
    // `bozze.json`), while paired bubble Bots still render in this helper's embedded web composer and
    // need their own `bot-bozze.json` archive so typing and sending to remote Bots keep working.
    const pageArbiter = () =>
      botWebDrafts()
        ? (botDrafts ??= subscribePageDrafts(
            draftsStore(dirname(app.getPath("userData")), electronSealer, (line) => console.error(`helper: ${line}`), quietDrafts(inBackground), { bot: true }),
          ))
        : arbiter();
    let update: AppUpdateStatus | undefined;
    core.on("message", (value: unknown) => {
      if (forked && value && typeof value === "object" && "type" in value && value.type === "app.update" && "update" in value) {
        update = value.update as AppUpdateStatus;
        return;
      }
      // The local core announces successful saves over the private desktop link.
      if (value && typeof value === "object" && "type" in value && value.type === "appearance.language") {
        if (!remoteComputer() && "language" in value && typeof value.language === "string") applyLanguagePreference(value.language);
        return;
      }
      const parsed = z.object({ type: z.literal("ready"), url: z.url(), token: z.string().min(1), language: z.string().optional(), previousFileSaves: z.array(z.uuid()).nullish(), startupWarnings:z.array(z.string()).optional(), computer: z.object({ name: z.string().min(1).max(100) }).nullish() }).safeParse(value);
      if (!parsed.success) return;
      const message = parsed.data;
      // A Connect client's link names the Computer the core runs on (docs/connect.md).
      setComputer(message.computer?.name);
      if (!remoteComputer() && message.language) applyLanguagePreference(message.language);
      // What a window on another Computer may do on this Mac is asked here, once per Computer
      // (computer.ts); the answers are kept in this window's folder, which is the pairing's.
      setConsent({
        file: join(app.getPath("userData"), "connect-consents.json"),
        ask: async (computer, what) =>
          (
            await nativeInteraction(() => dialog.showMessageBox({
              type: "question",
              buttons: [t("desktop.consent.allow"), t("desktop.consent.deny")],
              defaultId: 1,
              cancelId: 1,
              message: t("desktop.consent.message", { computer, what }),
              detail: t("desktop.consent.detail"),
            }), "ask for Computer consent")
          )?.response === 0,
      });
      rendererOrigin = new URL(message.url).origin;
      if (!helper) unsaved.connectCore(message);
      if (!helper) window = openWindow(message.url);
      const pages: AppHost = helper ?? new WindowHost(window!);
      host = pages;
      // Windows and Linux: this window is the ONE window on every paired Computer (unified-window.ts),
      // before its page loads (its preload asks whether it is the host). Never on macOS (`standalone`
      // is false there), never in a window on one Computer (`standaloneKey`).
      if (window && standalone && !standaloneKey && !unified)
        unified = startUnifiedWindow({
          window,
          data: app.getPath("userData"),
          preload: join(__dirname, "preload.cjs"),
          openWindow: async (pin) => {
            if (!computersService) throw new Error(t("desktop.computers.notReady"));
            await computersService.open(pin);
          },
          // On another Computer, this machine's floating chat is not drawn (chat-overlay.ts `suppressed`).
          onAway: () => chat?.relayout(),
          log: (line) => console.error(line),
        });
      showStartupWarnings(message.startupWarnings ?? []);
      if (!remoteComputer() && (message.previousFileSaves === null || message.previousFileSaves?.length))
        void unsaved.recover(message.previousFileSaves).catch(error => console.error("File draft recovery failed", error));
      browser = new BrowserHost(pages, app.getPath("userData"));
      // Another Computer's page inside the one window asks this machine's browser too: answered with
      // nothing, quietly, never given it (browser-host.ts `embedded`).
      browser.embedded = (contents) => !!unified?.embeddedOf(contents);
      browser.installIpc();
      // Delivery 3: only this Computer's own helper serves its browser to other Computers' windows
      // (never a window on another Computer, nor the second helper beside the window's own).
      if (!remoteComputer() && process.env.CADREGA_SECOND_HELPER !== "1")
        remoteBrowser = startRemoteBrowser(browser, (message) => void (core?.connected && core.send(message, () => {})), app.getPath("userData"));
      chat = new ChatOverlay(
        pages,
        message.url + "/?overlay=chat#" + message.token,
        join(__dirname, "preload.cjs"),
      );
      // The same for the floating chat; and on another Computer this machine's chat is not drawn at all.
      chat.embedded = (contents) => !!unified?.embeddedOf(contents);
      chat.suppressed = () => !!unified?.away();
      chat.installIpc();
      // A page of this machine's browser joined the window: the floating chat back above it, and the
      // Computer shown (unified-window.ts) above both.
      browser.onStack = () => {
        chat?.raise();
        unified?.raise();
      };
      browser.chatCard = () => chat?.card ?? null;
      if (window) {
        window.on("closed", () => {
          const ownedPip = pip, ownedPill = pill, ownedChat = chat, ownedUnified = unified;
          auxiliaryClosing = cleanup([
            // First, whatever waits after it: the one window's broker, every Computer's client and
            // view (unified-window.ts). Nothing of them outlives the window.
            () => ownedUnified?.close(),
            () => ownedChat?.close(), () => ownedPip?.close(), () => ownedPill?.close(),
            () => ownedPip?.flushed(), () => ownedPill?.flushed(),
          ]).catch(error => console.error("Window cleanup failed", error));
          pip = undefined;
          pill = undefined;
          unified = undefined;
        });
        void loadPage(actor(), window.webContents, message.url + "/#" + message.token, "app", message.url).catch(error => {
          // Its code and the address without its fragment: the error's message repeats the URL, token and all.
          console.error("Main window could not load", loadFailure(error, message.url));
          nativeInteraction(() => dialog.showErrorBox(t("desktop.window.openFailed"), loadFailure(error, message.url)), "show window startup error");
          app.quit();
        });
      }
      // A helper the shell starts beside its own, for another Computer's pages (P1a, the single
      // window; apps/shell/src/helper.rs `CADREGA_SECOND_HELPER`), makes neither the pill nor the
      // deck: both are this Mac's, with effects on the system (the pill's shortcuts, its windows),
      // and have one owner, the window's own helper.
      const second = process.env.CADREGA_SECOND_HELPER === "1";
      if (second) console.error("helper: started beside the window's own, for another Computer's pages: no pill, no deck");
      if (!second) pip = new PipWindow(pages.window(), message.url + "/?overlay=pip#" + message.token, join(__dirname, "preload.cjs"), {
        cards: () => browser?.pipCards() ?? [],
        refresh: () => browser?.pipRefresh(),
        // A card opens its page in the app's panel, which takes the deck's place.
        open: (tabId, conversationId, place) => pages.open("pip.open", conversationId, tabId, place),
        shown: (ids) => browser?.pipShown(ids),
        others: () => [pill?.webContents],
        // Brought back from the pill: the app in front, over the chat the deck shows.
        show: (conversationId) => pages.open("pill.open", conversationId),
        cursors: () => browser?.cursors() ?? [],
        unpin: (tabId) => browser?.pin(tabId, false),
        video: (tabId) => void browser?.personVideoPip(tabId).catch(() => false),
      }, join(app.getPath("userData"), "pip.json"));
      pip?.installIpc(
        (event) => pages.owns(event.sender),
        (event) => !!pill?.webContents && event.sender === pill.webContents,
      );
      // In helper mode the deck floats over the shell's window, as the shell says.
      if (pip) helper?.setDeck(pip);
      browser.pipWanted = (conversationId) => pip?.wanted(conversationId) ?? false;
      browser.pipPlace = (tabId) => pip?.place(tabId) ?? "front";
      browser.onPip = (event) => pip?.publish(event);
      // The agent's pointer, drawn live on its page's card.
      browser.hearCursor((event) => pip?.cursor(event));
      // Everything the shell may ask for is in place: it can now read the core.
      const nativePin = remoteComputer() ? helperPin()
        : process.env.CADREGA_COMPUTER || process.env.CADREGA_SECOND_HELPER === "1" ? undefined : "local";
      if (process.env.CADREGA_NATIVE_COMPOSER === "1" && !helper?.nativeDraftRequest && nativePin && authenticatedShell && helper) {
        const socket = authenticatedShell;
        const legacy = nativePin === "local" && !remoteComputer() ? legacyDraftReader(message.token, rendererOrigin, () =>
          webContents.getAllWebContents().find(page => !page.isDestroyed() && helper.owns(page) && trustedOrigin(page.getURL()))
        ) : undefined;
        const native = nativeDrafts(nativePin, arbiter, line => {
          if (!socket.destroyed && !socket.writableEnded) socket.write(JSON.stringify(line) + "\n");
        }, legacy);
        helper.nativeDraftRequest = native.request;
        socket.once("close", native.close);
      }
      if (helper) {
        // What else the helper's end would lose, beside the shell's own (shell-host.ts
        // `QUIESCENCE_SOURCES`): read each time it is asked, fail-closed until both are here.
        helper.quiescence.probe("browser", () => (browser ? browser.quiescence() : undefined));
        helper.quiescence.probe("windows", windowInSight);
        // Keep the drained link until the shell actually closes its socket. A delayed
        // acknowledgement can cross a timeout/cancel and must leave this desktop usable.
        helper.prepareRetire = () => link?.drain() ?? Promise.resolve(false);
        helper.resumeRetire = () => link?.resume();
      }
      helper?.start(message, browser);
      // A standalone window on another Computer makes no pill either: the app's own window has it.
      if (!pill && !second && !standaloneKey) {
        pill = new PillWindow(message.url + "/?overlay=pill#" + message.token, join(__dirname, "preload.cjs"), {
          // A card of the pill opens its chat in the app.
          open: (conversationId) => pages.open("pill.open", conversationId),
        }, join(app.getPath("userData"), "pill.json"));
        pill.installIpc((event) => isApp(event.sender));
        // Windows and Linux: the pill is made (its page answers as on macOS) but never shown and takes
        // no global shortcut, unless CADREGA_PILL=1. Anchored 24 px inside the screen's top right and
        // above every window, it sat over the system's minimize, maximize and close of a maximized
        // window there (macOS keeps its traffic lights on the left): its page's asks to show it and to
        // take the shortcuts are answered with nothing. macOS: as it always was.
        if (process.platform !== "darwin" && process.env.CADREGA_PILL !== "1")
          for (const channel of ["pill.visible", "pill.shortcuts"]) {
            ipcMain.removeHandler(channel);
            ipcMain.handle(channel, () => undefined);
          }
        deferPill(pages, pill);
      }
    });
    core.once("exit", (code) => {
      void browser?.close().catch(error => console.error("Browser cleanup failed", error));
      if (!quitting) {
        // In helper mode the shell tells the person: it sees the core go.
        if (helper) console.error("Cadrega core went away: its link closed");
        else
          nativeInteraction(() => dialog.showErrorBox(
            t("desktop.core.stopped"),
            t("desktop.core.stoppedDetail", { code: code ?? "null" }),
          ), "show core shutdown error");
        app.quit();
      }
    });
    const install = { platform: process.platform, execPath: process.execPath, appImageEnv: process.env.APPIMAGE, isHelper: !!helper };
    const updatePage = (event: Electron.IpcMainInvokeEvent) =>
      !helper && !!forked && !remoteComputer() && !isShielded() && isApp(event.sender) && event.senderFrame === event.sender.mainFrame;
    ipcMain.handle("appUpdate.capabilities", (event) => ({
      mode: updatePage(event) ? detectDesktopUpdateMode({ ...install, assetName: update?.assetName }) : "external",
    }));
    let applying = false;
    ipcMain.handle("appUpdate.apply", async (event, path: unknown, version: unknown) => {
      if (!updatePage(event) || applying || quitting || unsaved.ending) throw new Error("Update unavailable");
      applying = true;
      try {
        await armDesktopUpdate(install, app.getPath("userData"), update, path, version, async (apply) => {
          // Settle before arming so a cancelled quit cannot silently install on a later exit.
          if (!await unsaved.settle("quit") || quitting || unsaved.ending) return;
          unsaved.ending = true;
          await new Promise<void>((done) => {
            app.once("will-quit", () => {
              try {
                if (forked?.exitCode !== 0) throw new Error("Core did not exit cleanly");
                app.releaseSingleInstanceLock();
                apply();
              } catch (error) {
                console.error("Could not install update", error);
              } finally {
                done();
              }
            });
            app.quit();
          });
        });
      } finally {
        applying = false;
      }
    });
    // The window's blur material follows the native theme, so it must follow the app's.
    ipcMain.on("moveset.fingersHello", (event) => {
      const trackpad = loadTrackpad();
      if (trackpad && event.sender === window?.webContents) event.sender.send("moveset.fingers", 0, 0, 0, 0, trackpad.now());
    });
    ipcMain.handle("appearance.theme", (event, theme: unknown) => {
      if (!isApp(event.sender) && event.sender !== chat?.webContents) return;
      if (theme === "light" || theme === "dark" || theme === "system")
        nativeTheme.themeSource = theme;
    });
    // A still of a tool tab drawn in the app's own page (the tab previews): only
    // what is on screen now, in the page's pixels, scaled down to the card's 2×.
    ipcMain.handle("workspace.capture", async (event, raw: unknown) => {
      const window = isApp(event.sender) ? BrowserWindow.fromWebContents(event.sender) : null;
      if (!window) return null;
      const r = raw as Partial<Electron.Rectangle> | null;
      const values = [r?.x, r?.y, r?.width, r?.height];
      if (!values.every((v) => typeof v === "number" && Number.isFinite(v)))
        return null;
      const content = window.getContentBounds(),
        placed = windowBounds(window, r as Electron.Rectangle),
        x = Math.max(0, placed.x),
        y = Math.max(0, placed.y),
        rect = {
          x,
          y,
          width: Math.min(placed.x + placed.width, content.width) - x,
          height: Math.min(placed.y + placed.height, content.height) - y,
        };
      if (rect.width < 8 || rect.height < 8) return null;
      try {
        const image = await Promise.race([
          window.webContents.capturePage(rect),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 250)),
        ]);
        if (!image || image.isEmpty()) return null;
        const small =
          image.getSize().width > 736
            ? image.resize({ width: 736, quality: "good" })
            : image;
        return `data:image/jpeg;base64,${small.toJPEG(82).toString("base64")}`;
      } catch {
        return null;
      }
    });
    ipcMain.handle("workspace.openers", (event) =>
      isApp(event.sender) || event.sender === chat?.webContents
        ? installedOpeners()
        : [],
    );
    ipcMain.handle("workspace.openWith", async (event, id: unknown, path: unknown) => {
      if (!isApp(event.sender)) return;
      await openWith(id, path);
    });
    // The File tab's «Apri» menu: a file of a chat's folder with an app, in
    // the Finder, on GitHub, or saved elsewhere («Salva con nome...»).
    ipcMain.handle("files.openLocal", async (event, cwd: unknown, path: unknown) => {
      const pages = host;
      if (!pages || !(isApp(event.sender) || event.sender === chat?.webContents || event.sender === pill?.webContents) || event.senderFrame !== event.sender.mainFrame)
        throw new Error("Untrusted file link");
      const file = await fileInside(actor(), cwd, path, "file");
      // To the app's page that asked; from the floating chat or the pill, to the app.
      pages.openFile({ cwd: dirname(file), path: basename(file) }, isApp(event.sender) ? event.sender : undefined);
    });
    ipcMain.handle("files.openWith", async (event, id: unknown, cwd: unknown, path: unknown) => {
      if (!isApp(event.sender)) return;
      const file = await fileInside(actor(), cwd, path);
      // The file's default application, as Codex's «Default app».
      if (id === "finder") return openPath(actor(), file);
      const opener = OPENERS.find((o) => o.id === id);
      if (!opener) throw new Error("Unknown application");
      // A terminal would try to run the file: it opens in the file's folder.
      const target = isTerminal(opener) ? dirname(file) : file;
      if (process.platform === "darwin") await openWithApp(actor(), opener.app!, target);
      else await openWithProgram(actor(), opener, target, dirname(file));
    });
    ipcMain.handle("files.reveal", async (event, cwd: unknown, path: unknown) => {
      if (!isApp(event.sender)) return;
      revealPath(actor(), await fileInside(actor(), cwd, path));
    });
    ipcMain.handle(
      "files.saveAs",
      async (event, cwd: unknown, path: unknown, text: unknown) => {
        const pages = host;
        if (!pages || !isApp(event.sender) || typeof text !== "string")
          return null;
        // The text is here already: for a core elsewhere only the name is proposed, in Downloads.
        return unsaved.writes.run(resolve(String(cwd), String(path)), async (admit, rename, check) => {
          const file = remoteComputer() ? join(app.getPath("downloads"), basename(String(path))) : await fileInside(actor(), cwd, path);
          check();
          // For a Computer the dialog says whose file it is (computer.ts).
          const message = dialogMessage(actor(), { save: true });
          const result = await dialogs.save(pages, {
            defaultPath: file,
            properties: ["createDirectory", "showOverwriteConfirmation"],
            ...(message ? { message } : {}),
          });
          if (result.canceled || !result.filePath) return null;
          // The buffer as shown, which autosave may not have written yet, where the person chose.
          check();
          rename(result.filePath);
          await saveChosenFile(actor(), result.filePath, text, admit);
          return result.filePath;
        });
      },
    );
    installMediaFiles(() => host, unsaved.writes);
    const appOrChat = (event: Electron.IpcMainInvokeEvent) =>
      (isApp(event.sender) || (!!host && event.sender === chat?.webContents)) &&
      event.senderFrame === event.sender.mainFrame;
    installCodexLogin(appOrChat);
    installClaudeLogin(appOrChat);
    installAntigravityLogin(appOrChat);
    ipcMain.handle("files.openGitHub", async (event, url: unknown) => {
      if (!isApp(event.sender)) return;
      const page = githubPage(url);
      if (!page) throw new Error(t("desktop.github.notAPage"));
      await openWebPage(actor(), page);
    });
    unsaved.installIpc();
    installComputers();
    // The preload asks once, as its window opens, whether the core is on another Computer. A page
    // of another Computer inside the one window (unified-window.ts) is that Computer's, by its view:
    // never this machine's own core, whatever this process serves.
    ipcMain.on("desktop.computer", (event) => {
      event.returnValue = unified?.embeddedOf(event.sender)?.name ?? remoteComputer() ?? null;
    });
    // The owning Computer's pin for a page of another Computer (D3 consent; never shown on screen).
    ipcMain.on("desktop.computerPin", (event) => {
      const embedded = unified?.embeddedOf(event.sender);
      event.returnValue = embedded ? embedded.pin : remoteComputer() ? (helperPin() ?? null) : null;
    });
    // And whether its pages are another Computer's inside this Mac's window (the single window's
    // helper, apps/shell/src/helper.rs `CADREGA_SECOND_HELPER`; the one window of Windows and Linux):
    // what its door's table refuses from there is not shown (packages/connect/src/helper-table.ts).
    ipcMain.on("desktop.inWindow", (event) => {
      event.returnValue = !!unified?.embeddedOf(event.sender) || (!!remoteComputer() && process.env.CADREGA_SECOND_HELPER === "1");
    });
    // Windows and Linux: whether the page asking is the one window's own host page (preload.ts
    // exposes `unified` to it alone). Never asked on macOS.
    if (standalone)
      ipcMain.on(UNIFIED_CHANNELS.hello, (event) => {
        event.returnValue = !!unified?.isHost(event.sender) && event.senderFrame === event.sender.mainFrame;
      });
    // The key such a page keeps its drafts under (apps/shell/src/computer_helpers.rs `Kept::drafts`):
    // the same at every start of its helper for the app's life, while its door's secret is new each
    // time (R1). It opens nothing; only another Computer's page inside this window has one.
    ipcMain.on("desktop.draftsKey", (event) => {
      const key = process.env.CADREGA_DRAFTS_KEY ?? "";
      event.returnValue = !!remoteComputer() && process.env.CADREGA_SECOND_HELPER === "1" && /^[0-9a-f]{64}$/.test(key) ? key : null;
    });
    // Another Computer's pages inside this window (P5; stage 3, the cut, version 5): this helper's
    // main process is THAT Computer's one arbiter (one helper per Computer, by its single-instance
    // lock): its typed drafts and the attempts of its Returns, one file in that Computer's folder
    // beside this profile (drafts-store.ts). Only these pages; the «Apri» window is another process
    // and keeps the installed line's way (no store). In a test installation in the background
    // nothing may reach the Keychain (drafts-store.ts `quietDrafts`).
    // A grant is bound to the document that made it (arbiter-pages.ts): a reload is a new document.
    const documents = pageDocuments((doc) => (botWebDrafts() ? botDrafts : drafts)?.pageGone(doc));
    ipcMain.on("desktop.attempts.hello", (event) => {
      event.returnValue = inWindowPage(event.sender) ? documents.hello(event.sender) : null;
    });
    const fromDocument = (event: Electron.IpcMainInvokeEvent, doc: unknown) => inWindowPage(event.sender) && documents.current(event.sender.id, doc);
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    // A save names the key's clear number its content is based on (none: -1, refused).
    const clearsOf = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : -1);
    // Each document numbers its SAVES (preload.ts): the arbiter refuses a save numbered lower than one it took from that document for that key.
    const seqOf = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined);
    // Version 4.2: only the composer surface's document holds the typed drafts, and a composer
    // surface's document that does not hold them may not act on an attempt. Which page that is, this
    // process knows: it made it (shell-host.ts `composerSurface`).
    const composer = (event: Electron.IpcMainInvokeEvent) => !!helper?.composerSurface(event.sender);
    // Every call: (document, ...its arguments[, a save's number]).
    // A document whose token ended (a navigation that started and was abandoned) is told so: its preload
    // forgets the token and says hello again at its next call, and its page reads again to hold the
    // drafts (version 5.1: a field is enabled only while its page holds them).
    ipcMain.handle("desktop.drafts.load", async (event, doc: unknown) => {
      if (!fromDocument(event, doc)) return { state: "unavailable", reason: "notHolder", refused: "document" };
      return pageArbiter().load(doc as string, composer(event));
    });
    ipcMain.handle("desktop.drafts.save", async (event, doc: unknown, chat: unknown, draft: unknown, cleared: unknown, seq: unknown) => {
      if (!fromDocument(event, doc)) return { failed: true, notHolder: true, refused: "document" };
      if (typeof chat !== "string") return { failed: true };
      return pageArbiter().save(chat, draft ?? null, clearsOf(cleared), doc as string, seqOf(seq));
    });
    ipcMain.handle("desktop.attempts.read", async (event) => (inWindowPage(event.sender) && composer(event) ? pageArbiter().read() : null));
    // Version 5: one actor, the holder (the arbiter refuses any other document); a Return names the
    // clear number of the field's content, as a save does.
    ipcMain.handle("desktop.attempts.begin", async (event, doc: unknown, key: unknown, grant: unknown, content: unknown, cleared: unknown) => {
      if (!fromDocument(event, doc)) return { refused: "document" };
      return pageArbiter().begin(text(key), text(grant), doc as string, content, clearsOf(cleared));
    });
    ipcMain.handle("desktop.attempts.claim", async (event, doc: unknown, key: unknown, grant: unknown, attemptId: unknown) => {
      if (!fromDocument(event, doc)) return { refused: "document" };
      return pageArbiter().claim(text(key), text(grant), doc as string, text(attemptId));
    });
    ipcMain.handle("desktop.attempts.finish", async (event, doc: unknown, grant: unknown, outcome: unknown) => {
      if (!fromDocument(event, doc) || !outcome || typeof (outcome as { kind?: unknown }).kind !== "string") return { refused: "document" };
      return pageArbiter().finish(text(grant), outcome as Finish, doc as string);
    });
    ipcMain.handle("desktop.attempts.forget", async (event, doc: unknown, key: unknown, attemptId: unknown, to: unknown) => {
      if (!fromDocument(event, doc) || (to !== "draft" && to !== "nothing")) return { refused: "document" };
      return pageArbiter().forget(text(key), text(attemptId), to, doc as string);
    });

    // «Ricomincia da vuoto…»: the person's own gesture, after the page's warning, naming the
    // unavailability it saw (its reason and incarnation): any other is refused.
    ipcMain.handle("desktop.attempts.reset", async (event, doc: unknown, seen: unknown) => {
      if (!fromDocument(event, doc)) return { refused: "document" };
      const saw = seen as { reason?: unknown; incarnation?: unknown } | null;
      return pageArbiter().reset(
        {
          reason: typeof saw?.reason === "string" ? saw.reason : undefined,
          incarnation: typeof saw?.incarnation === "number" ? saw.incarnation : undefined,
        },
        doc as string,
      );
    });
    ipcMain.handle("workspace.choose", async (event) => {
      if (!host || !isApp(event.sender)) return null;
      // A folder of this Mac means nothing to a core elsewhere.
      localOnly(t("desktop.folder.choose"), actor());
      const result = await dialogs.open(host, {
        properties: ["openDirectory"],
      });
      return result.canceled ? null : result.filePaths[0];
    });
  }).catch(error => {
    console.error("Desktop startup failed", error);
    if (!helper) nativeInteraction(() => dialog.showErrorBox(t("desktop.startup.failed"), String(error)), "show application startup error");
    app.quit();
    if (helper) setTimeout(() => app.exit(1), 12_000);
  });
  // A helper's windows come and go with the shell's surfaces: it goes when the shell does.
  app.on("window-all-closed", () => {
    if (!helper) app.quit();
  });
  app.on("before-quit", (event) => {
    // Edits still to be written go to disk before the core stops.
    // Only the helper menu sends quit.request. Other Electron quits keep their
    // local dirty-file guard and bounded cleanup, even if the shell is silent.
    const closeWindows = () => cleanup([() => unified?.close(), () => auxiliaryClosing, () => pill?.close(), () => pip?.close(),
      () => helper?.closePointer(), () => pill?.flushed(), () => pip?.flushed(), () => browser?.close()])
      .catch(error => console.error("Desktop cleanup failed", error));
    if (helper && (unsaved.quietExitInProgress || (!unsaved.ending && unsaved.shellOwnsQuestion))) {
      event.preventDefault();
      if (unsaved.quietExitInProgress) return;
      quitting = true;
      const files = unsaved.settle("helper-exit");
      const closing = closeWindows();
      // Page receipts, writes already in the filesystem and cleanup share one deadline.
      // Arm this after the drain so its final named inventory is sent before exit.
      setTimeout(() => {
        try { unsaved.reportHelperExit(true); } finally { app.exit(0); }
      }, unsaved.standaloneTeardownRemaining()).unref();
      void Promise.all([files,closing]).then(() => {
        unsaved.finishHelperExit();
        if (core?.connected) link?.close();
        app.quit();
      });
      return;
    }
    if (!quitting && !unsaved.ending && (helper ? unsaved.count > 0 : host)) {
      event.preventDefault();
      void unsaved.settle(helper ? "helper-exit" : "quit").then((go) => {
        if (!go || unsaved.ending) return;
        unsaved.ending = true;
        app.quit();
      });
      return;
    }
    if (quitting || !core || (forked ? forked.exitCode !== null : !core.connected)) return;
    event.preventDefault();
    quitting = true;
    // The browser keeps its sign-ins before the app goes (a few ms).
    const closing = closeWindows();
    core.once("exit", () => void closing.then(() => app.quit()));
    // The forked core stops with the app; the shell's core is the shell's to stop.
    // On Windows kill(SIGTERM) terminates immediately. Disconnect asks Core to flush and release its lock.
    if (process.platform === "win32" && forked?.connected) forked.disconnect();
    else if (forked) forked.kill("SIGTERM");
    else void closing.then(() => link?.close());
    setTimeout(() => {
      forked?.kill("SIGKILL");
      app.quit();
    }, unsaved.standaloneTeardownRemaining()).unref();
  });
}
