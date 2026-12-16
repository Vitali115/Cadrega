import { contextBridge, ipcRenderer, webUtils } from "electron";
import { EditorSeal, type QuitSeal } from "./editor-seal";
import { installReturnGuard, type ReturnCancel, type ReturnExpectation } from "./return-guard";
import { windowControlsOf } from "./window-chrome";
import type { UnifiedBounds, UnifiedEmbeddedBridge, UnifiedLook, UnifiedNavigateEvent, UnifiedSelectionReport, UnifiedSnapshot, UnifiedTarget } from "../../packages/contracts/src/unified-window";

if (process.isMainFrame) {
  /**
   * What the native shell's helper made this window for (shell-host.ts `openPage`:
   * `--cadrega-surface=<its query>`), the same for every document the window loads: not its
   * address, which the page tidies of its query and token as it starts (packages/client
   * httpTransport), so a reload kept nothing of it.
   */
  const SURFACE_QUERY = process.argv.find((a) => a.startsWith("--cadrega-surface="))?.slice("--cadrega-surface=".length) ?? null;

  // The composer's page of the native shell: Return guarded in the page itself, by a listener in the
  // window's capture phase registered here, before any of the page's own, in every document of the
  // window (return-guard.ts).
  if (new URLSearchParams(process.argv.find((a) => a.startsWith("--cadrega-surface="))?.slice("--cadrega-surface=".length) ?? "").get("surface") === "composer") {
    const guard = installReturnGuard(window as never, (word) => ipcRenderer.send("shell.return", word));
    ipcRenderer.on("shell.return", (_event, expectation: ReturnExpectation | ReturnCancel) => ("cancel" in expectation ? guard.cancel(expectation.cancel, expectation.tag) : guard.expect(expectation)));
  }
  /**
   * Another Computer's page inside the one window of Windows and Linux (apps/desktop/unified-window.ts):
   * its view was made with `--cadrega-embedded-computer=<pin>` (its pin alone, never a secret), and the
   * main process confirms that pin and says its name for this very page, or nothing.
   */
  const EMBEDDED = ((): { pin: string; name: string } | null => {
    const pin = process.argv.find((a) => a.startsWith("--cadrega-embedded-computer="))?.slice("--cadrega-embedded-computer=".length);
    if (!pin || !/^[A-Za-z0-9_-]{43}$/.test(pin)) return null;
    try {
      const said = ipcRenderer.sendSync("embeddedComputer.hello") as { pin?: unknown; name?: unknown } | null;
      return said && said.pin === pin && typeof said.name === "string" && said.name ? { pin, name: said.name } : null;
    } catch {
      return null;
    }
  })();
  /** The one window's own host page (Windows and Linux only; never asked on macOS, never in an embedded page). */
  const UNIFIED_HOST =
    !EMBEDDED &&
    process.platform !== "darwin" &&
    ((): boolean => {
      try {
        return ipcRenderer.sendSync("unified.hello") === true;
      } catch {
        return false;
      }
    })();
  /** The Computer the core runs on, when not this Mac (docs/connect.md); null for this Mac's own core. */
  const COMPUTER = EMBEDDED ? EMBEDDED.name : ((): string | null => {
    try {
      return ipcRenderer.sendSync("desktop.computer") ?? null;
    } catch {
      return null;
    }
  })();
  /** The owning Computer's pin when serving another Computer (D3 consent; never displayed on screen). */
  const COMPUTER_PIN = EMBEDDED ? EMBEDDED.pin : ((): string | null => {
    if (!COMPUTER) return null;
    try {
      return ipcRenderer.sendSync("desktop.computerPin") ?? null;
    } catch {
      return null;
    }
  })();
  /** This page is another Computer's, inside this Mac's window (the single window's helper, P1a). */
  const IN_WINDOW = EMBEDDED ? true : ((): boolean => {
    try {
      return ipcRenderer.sendSync("desktop.inWindow") === true;
    } catch {
      return false;
    }
  })();
  /** The key such a page keeps its drafts under, the same at every start of its helper (R1). */
  const DRAFTS_KEY = ((): string | null => {
    if (!IN_WINDOW || EMBEDDED) return null;
    try {
      return ipcRenderer.sendSync("desktop.draftsKey") ?? null;
    } catch {
      return null;
    }
  })();
  /**
   * Another Computer's page inside this window: its calls to that Computer's arbiter (stage 3). The
   * one window's embedded pages have no arbiter in this process: none (their sends go as the «Apri»
   * window's do).
   */
  const arbiter = IN_WINDOW && !EMBEDDED ? arbiterBridge(ipcRenderer) : undefined;
  // A document owner answers with the same ticket and its final dirty revisions.
  type DirtySnapshot = import("../../packages/contracts/src/shell").DirtySnapshot;
  let flushEdits: (() => Promise<DirtySnapshot>) | undefined;
  const editors = new EditorSeal();
  let ownerSequence = 0;
  // A new document obtains its admission state before it can create any editor.
  ipcRenderer.on("files.release", (_event, attemptId: number) => editors.release(attemptId));
  ipcRenderer.on("files.flush", async (_event, ticket: string, attempt?: QuitSeal) => {
    const receipt = attempt && editors.seal(attempt);
    if (attempt && !receipt) return;
    if (receipt) ipcRenderer.send("files.sealed", ticket, receipt);
    let snapshot: DirtySnapshot | undefined;
    try { snapshot = flushEdits ? await flushEdits() : {names: [], documents: []}; }
    catch { /* A failed renderer flush is explicitly unconfirmed. */ }
    ipcRenderer.send("files.flushed", ticket, snapshot?.names, receipt, snapshot?.documents, editors.admittedRevision());
  });

  // The one window's host page says where its titlebar may draw beside the system's controls.
  if (UNIFIED_HOST) reportControls(ipcRenderer);
  const locale = ipcRenderer.sendSync("desktop.locale") as { systemLocales?: string[]; language?: string } | undefined;
  const appUpdate = {
    capabilities: () => ipcRenderer.invoke("appUpdate.capabilities"),
    apply: (stagedPath: string, version: string) => ipcRenderer.invoke("appUpdate.apply", stagedPath, version),
  };
  contextBridge.exposeInMainWorld("cadregaDesktop", {
    appUpdate,
    systemLocales: locale?.systemLocales,
    language: locale?.language,
    openCodexLogin: (url: string) => ipcRenderer.invoke("codex.openLogin", url),
    openClaudeLogin: (url: string) => ipcRenderer.invoke("claude.openLogin", url),
    openAntigravityLogin: (url: string) => ipcRenderer.invoke("antigravity.openLogin", url),
    chooseDirectory: () => ipcRenderer.invoke("workspace.choose"),
    /** Where a dropped, picked or pasted file lives (a Finder copy included):
     * the core copies it from disk instead of receiving it over HTTP. */
    pathForFile: (file: File): string => (COMPUTER ? "" : webUtils.getPathForFile(file)),
    /** The Computer the core runs on, when not this Mac: a path of this Mac means nothing there,
     * so files go as bytes and what acts on this Mac's files says it cannot. */
    computer: COMPUTER,
    computerPin: COMPUTER_PIN,
    /** Another Computer's page inside this Mac's window (P1a): what its door refuses is not shown. */
    inWindow: IN_WINDOW,
    draftsKey: DRAFTS_KEY,
    /**
     * The one window of Windows and Linux (packages/contracts/src/unified-window.ts `UnifiedBridge`):
     * its host page alone, which shows this machine's pages or one paired Computer's.
     */
    unified: UNIFIED_HOST ? unifiedBridge(ipcRenderer) : undefined,
    /** Inside an embedded Computer's page alone (`UnifiedEmbeddedBridge`): where to go, what it shows. */
    embeddedComputer: EMBEDDED ? embeddedBridge(ipcRenderer, EMBEDDED) : undefined,
    /**
     * Another Computer's page inside this window (P5): its chats' typed drafts kept on this Mac,
     * sealed by the helper (drafts-store.ts): read once at the page's start, each change saved (its
     * answer the draft's stamp), `null` when a draft is sent or emptied. None for this Mac's pages,
     * and none for the «Apri» window (another process, outside the arbiter).
     */
    /**
     * Another Computer's page inside this window (P5): its chats' typed drafts kept on this Mac,
     * sealed by the helper (drafts-store.ts): read once at the page's start, each change saved (its
     * answer the draft's stamp), `null` when a draft is sent or emptied. None for this Mac's pages,
     * and none for the «Apri» window (another process, outside the arbiter).
     */
    drafts: arbiter?.drafts,
    /** Stage 3, the cut: the attempts of this page's Returns, held by that Computer's one arbiter. */
    attempts: arbiter?.attempts,
    /** True where the window is backed by a native blur the sidebar can show. */
    translucent: process.platform === "darwin",
    /** The system this window runs on: the page leaves room only for the controls it has (renderer windowChrome.ts). */
    platform: process.platform,
    /**
     * The window's own controls (window-chrome.ts): macOS's traffic lights over the page's top left,
     * the system's over its top right (`overlay`, Windows and Linux), or the system's own frame (`native`).
     */
    windowControls: windowControlsOf(process.argv) ?? (process.platform === "darwin" ? "mac" : undefined),
    setTheme: (theme: "system" | "light" | "dark") =>
      ipcRenderer.invoke("appearance.theme", theme),
    browser: {
      assign: (tabId: string, owner: unknown) =>
        ipcRenderer.invoke("browser.assign", tabId, owner),
      history: (conversationId: string) =>
        ipcRenderer.invoke("browser.history", conversationId),
      state: () => ipcRenderer.invoke("browser.state"),
      subscribe: (listener: (state: unknown) => void) => {
        const receive = (_event: unknown, state: unknown) => listener(state);
        ipcRenderer.on("browser.state", receive);
        return () => ipcRenderer.removeListener("browser.state", receive);
      },
      action: (owner: unknown, action: unknown) =>
        ipcRenderer.invoke("browser.action", owner, action),
      surface: (value: unknown) => ipcRenderer.invoke("browser.surface", value),
      freeze: (tabId: string) => ipcRenderer.invoke("browser.freeze", tabId),
      preview: (tabId: string) => ipcRenderer.invoke("browser.preview", tabId),
      takeControl: (conversationId: string) =>
        ipcRenderer.invoke("browser.takeControl", conversationId),
      handBack: (tabId: string) => ipcRenderer.invoke("browser.handBack", tabId),
      keep: (tabId: string) => ipcRenderer.invoke("browser.keep", tabId),
      pin: (tabId: string, on: boolean) => ipcRenderer.invoke("browser.pin", tabId, on),
      videoPip: (tabId: string) => ipcRenderer.invoke("browser.videoPip", tabId),
      savePassword: (tabId: string) =>
        ipcRenderer.invoke("browser.savePassword", tabId),
      fillPassword: (tabId: string) =>
        ipcRenderer.invoke("browser.fillPassword", tabId),
      forgetPasswords: (tabId: string) =>
        ipcRenderer.invoke("browser.forgetPasswords", tabId),
      evidence: (tabId: string) => ipcRenderer.invoke("browser.evidence", tabId),
      openEvidence: (uri: string) =>
        ipcRenderer.invoke("browser.openEvidence", uri),
      downloads: (conversationId: string) =>
        ipcRenderer.invoke("browser.downloads", conversationId),
      subscribeDownloads: (listener: (downloads: unknown) => void) => {
        const receive = (_event: unknown, value: unknown) => listener(value);
        ipcRenderer.on("browser.downloads", receive);
        return () => ipcRenderer.removeListener("browser.downloads", receive);
      },
      download: (action: unknown) =>
        ipcRenderer.invoke("browser.download", action),
      forgetVisit: (conversationId: string, url: string) =>
        ipcRenderer.invoke("browser.forgetVisit", conversationId, url),
      clearData: (conversationId: string, what: unknown) =>
        ipcRenderer.invoke("browser.clearData", conversationId, what),
      theme: (value: unknown) => ipcRenderer.invoke("browser.theme", value),
      find: (tabId: string, text: string, options?: unknown) =>
        ipcRenderer.invoke("browser.find", tabId, text, options),
      stopFind: (tabId: string) => ipcRenderer.invoke("browser.stopFind", tabId),
      print: (tabId: string) => ipcRenderer.invoke("browser.print", tabId),
      zoom: (tabId: string, factor: number) =>
        ipcRenderer.invoke("browser.zoom", tabId, factor),
    },
    /** A still of a region of the app's page (CSS pixels), for the tab previews. */
    capture: (rect: { x: number; y: number; width: number; height: number }) =>
      ipcRenderer.invoke("workspace.capture", rect),
    /** The moveset: three-finger swipes the window receives (left, right, up, down). */
    moveset: {
      onSwipe: (listener: (direction: string) => void) => {
        const handler = (_event: unknown, direction: string) => listener(direction);
        ipcRenderer.on("moveset.swipe", handler);
        return () => void ipcRenderer.removeListener("moveset.swipe", handler);
      },
      /** Two fingers as macOS tells them (native/trackpad.mm): each scroll event's phases. */
      onFingers: (listener: (phase: number, momentum: number, dx: number, dy: number, t: number) => void) => {
        const handler = (_event: unknown, phase: number, momentum: number, dx: number, dy: number, t: number) =>
          listener(phase, momentum, dx, dy, t);
        ipcRenderer.on("moveset.fingers", handler);
        return () => void ipcRenderer.removeListener("moveset.fingers", handler);
      },
      fingersHello: () => ipcRenderer.send("moveset.fingersHello"),
      /** Whether this window lists paired Computers' chats (its shell's `window.computers`), and its changes. */
      pairedComputers: () => ipcRenderer.invoke("moveset.pairedComputers"),
      onPairedComputers: (listener: (paired: boolean) => void) => {
        const heard = (_event: unknown, paired: unknown) => listener(paired === true);
        ipcRenderer.on("moveset.pairedComputers", heard);
        return () => void ipcRenderer.removeListener("moveset.pairedComputers", heard);
      },
    },
    /**
     * Settings › Computer (packages/contracts/src/computers.ts): this window's helper, never the core;
     * only in this Mac's own window (a window on another Computer has none: the page says so, and
     * the helper refuses every call from one anyway, power `computer.admin`).
     */
    computers: COMPUTER ? undefined : {
      view: () => ipcRenderer.invoke("computers.view"),
      setReachable: (on: boolean) => ipcRenderer.invoke("computers.setReachable", on),
      setBridge: (url: string | null) => ipcRenderer.invoke("computers.setBridge", url),
      setDirect: (on: boolean) => ipcRenderer.invoke("computers.setDirect", on),
      setBrowserFromOthers: (on: boolean) => ipcRenderer.invoke("computers.setBrowserFromOthers", on),
      setJobsFromOthers: (on: boolean) => ipcRenderer.invoke("computers.setJobsFromOthers", on),
      setName: (name: string) => ipcRenderer.invoke("computers.setName", name),
      restart: () => ipcRenderer.invoke("computers.restart"),
      stopAndQuit: () => ipcRenderer.invoke("computers.stopAndQuit"),
      removeVisitor: (id: string) => ipcRenderer.invoke("computers.removeVisitor", id),
      renameVisitor: (id: string, name: string) => ipcRenderer.invoke("computers.renameVisitor", id, name),
      setScreen: (id: string, on: boolean) => ipcRenderer.invoke("computers.setScreen", id, on),
      stopScreen: (id: string) => ipcRenderer.invoke("computers.stopScreen", id),
      openScreen: (id: string) => ipcRenderer.invoke("computers.openScreen", id),
      closeScreen: (id: string) => ipcRenderer.invoke("computers.closeScreen", id),
      forget: (id: string) => ipcRenderer.invoke("computers.forget", id),
      rename: (id: string, name: string) => ipcRenderer.invoke("computers.rename", id, name),
      setCloneDestination: (path: string | null) => ipcRenderer.invoke("computers.setCloneDestination", path),
      setCloneOwners: (owners: string[]) => ipcRenderer.invoke("computers.setCloneOwners", owners),
      addFolderRoot: (path: string) => ipcRenderer.invoke("computers.addFolderRoot", path),
      removeFolderRoot: (path: string) => ipcRenderer.invoke("computers.removeFolderRoot", path),
      adopt: (path: string) => ipcRenderer.invoke("computers.adopt", path),
      unadopt: (path: string) => ipcRenderer.invoke("computers.unadopt", path),
      open: (id: string) => ipcRenderer.invoke("computers.open", id),
      check: (id?: string) => ipcRenderer.invoke("computers.check", id),
      show: (id: string) => ipcRenderer.invoke("computers.show", id),
      offer: () => ipcRenderer.invoke("computers.offer"),
      accept: (code: string) => ipcRenderer.invoke("computers.accept", code),
      answer: (id: string, yes: boolean) => ipcRenderer.invoke("computers.answer", id, yes),
      cancel: (id: string) => ipcRenderer.invoke("computers.cancel", id),
      seen: (id: string) => ipcRenderer.invoke("computers.seen", id),
      subscribe: (listener: (event: unknown) => void) => {
        const heard = (_event: unknown, said: unknown) => listener(said);
        ipcRenderer.on("computers.event", heard);
        return () => void ipcRenderer.off("computers.event", heard);
      },
    },
    /** The apps that can open a chat's folder, and opening it with one of them. */
    openers: () => ipcRenderer.invoke("workspace.openers"),
    openWith: (id: string, path: string) =>
      ipcRenderer.invoke("workspace.openWith", id, path),
    /** The chat's images, by attachment id (the image viewer and the Media tab). */
    media: {
      apps: (id: string) => ipcRenderer.invoke("media.apps", id),
      open: (id: string, app?: string) => ipcRenderer.invoke("media.open", id, app),
      reveal: (id: string) => ipcRenderer.invoke("media.reveal", id),
      saveAs: (id: string) => ipcRenderer.invoke("media.saveAs", id),
      path: (id: string) => ipcRenderer.invoke("media.path", id),
    },
    appZoom: SURFACE_QUERY || EMBEDDED ? undefined : {
      get: () => ipcRenderer.invoke("app-zoom", "get"),
      step: (delta: 1 | -1) => ipcRenderer.invoke("app-zoom", delta),
      reset: () => ipcRenderer.invoke("app-zoom", 0),
      onChange: (listener: (percent: number) => void) => {
        const handler = (_: unknown, percent: number) => listener(percent);
        ipcRenderer.on("app-zoom.changed", handler);
        return () => ipcRenderer.removeListener("app-zoom.changed", handler);
      },
    } satisfies import("../renderer/src/appZoom").AppZoom,
    /** While the image viewer is open, Cmd+= / Cmd+− / Cmd+0 are its zoom. */
    imageViewer: {
      setOpen: (open: boolean) => ipcRenderer.send("image-viewer.open", open),
      onZoom: (listener: (command: 1 | -1 | 0) => void) => {
        const handler = (_: unknown, command: 1 | -1 | 0) => listener(command);
        ipcRenderer.on("image-viewer.zoom", handler);
        return () => ipcRenderer.removeListener("image-viewer.zoom", handler);
      },
    },
    /** A file of a chat's folder (the File tab's «Apri» menu); paths are relative to `cwd`. */
    files: {
      openLocal: (cwd: string, path: string) => ipcRenderer.invoke("files.openLocal", cwd, path),
      onOpenLocal: (listener: (file: { cwd: string; path: string }) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, file: { cwd: string; path: string }) => listener(file);
        ipcRenderer.on("files.openLocal", handler);
        return () => ipcRenderer.removeListener("files.openLocal", handler);
      },
      openWith: (id: string, cwd: string, path: string) =>
        ipcRenderer.invoke("files.openWith", id, cwd, path),
      reveal: (cwd: string, path: string) =>
        ipcRenderer.invoke("files.reveal", cwd, path),
      saveAs: (cwd: string, path: string, text: string) =>
        ipcRenderer.invoke("files.saveAs", cwd, path, text),
      /** A GitHub page the core found (files.remoteUrl). */
      openGitHub: (url: string) => ipcRenderer.invoke("files.openGitHub", url),
      /** The files with edits not on disk yet: a close or quit writes them first. */
      owner: (id:string, open:boolean) => {
        const sequence = ++ownerSequence;
        const result = ipcRenderer.sendSync("files.owner", id, open, sequence)
          ?? ipcRenderer.sendSync("files.quitSeal", id, open, sequence);
        if (result && result !== "registered") {
          for (const ticket of Array.isArray(result) ? result : [result]) editors.seal(ticket as QuitSeal);
        }
      },
      admitEdit: editors.admit,
      sealed: editors.sealed,
      onSealChanged: editors.subscribe,
      setUnsaved: (names: string[], documents: import("../../packages/contracts/src/shell").DirtyDocument[]) => {
        ipcRenderer.send("files.unsaved", names, documents);
      },
      saved: (path: string, digest: string, owner:string, revision:number, source:"read" | "write") => ipcRenderer.send("files.saved", { kind: "saved", path, digest, owner, revision, source }),
      /** Main asks for the pending writes before closing, quitting or reloading. */
      onFlush: (flush: () => Promise<DirtySnapshot>) => { flushEdits = flush; },
    },
    /** The pill over every app (pill.ts): its window, and its news for the app. */
    pill: {
      size: (value: { width: number; height: number; above?: number }) => ipcRenderer.invoke("pill.size", value),
      interactive: (on: boolean) => ipcRenderer.invoke("pill.interactive", on),
      glassKind: () => ipcRenderer.invoke("pill.glassKind"),
      glass: (surfaces: unknown) => ipcRenderer.invoke("pill.glass", surfaces),
      drag: (value: { phase: "start" | "move" | "end"; x: number; y: number }) => ipcRenderer.invoke("pill.drag", value),
      focus: (on: boolean) => ipcRenderer.invoke("pill.focus", on),
      open: (conversationId: string) => ipcRenderer.invoke("pill.open", conversationId),
      shortcuts: (value: { pill: string; voice: string }) => ipcRenderer.invoke("pill.shortcuts", value),
      setVisible: (visible: boolean) => ipcRenderer.invoke("pill.visible", visible),
      on: (channel: "voice" | "open" | "room", listener: (value: unknown) => void) => {
        const receive = (_event: unknown, value: unknown) => listener(value);
        ipcRenderer.on(`pill.${channel}`, receive);
        return () => ipcRenderer.removeListener(`pill.${channel}`, receive);
      },
    },
    /** The deck of the pages agents work on (pip.ts): its window, the pill, and the app's news for it. */
    pip: {
      context: (value: unknown) => ipcRenderer.invoke("pip.context", value),
      ready: () => ipcRenderer.invoke("pip.ready"),
      interactive: (on: boolean) => ipcRenderer.invoke("pip.interactive", on),
      visible: (on: boolean) => ipcRenderer.invoke("pip.visible", on),
      open: (value: { tabId: string; conversationId: string; place?: string }) => ipcRenderer.invoke("pip.open", value),
      showing: (value: { front: string | null; ids: string[] }) => ipcRenderer.invoke("pip.showing", value),
      dock: (where: "app" | "pill", show?: string) => ipcRenderer.invoke("pip.dock", where, show),
      size: (value: number) => ipcRenderer.invoke("pip.size", value),
      /** × on a card of the person's own page. */
      unpin: (tabId: string) => ipcRenderer.invoke("pip.unpin", tabId),
      /** «Video in PiP» on a card. */
      video: (tabId: string) => ipcRenderer.invoke("pip.video", tabId),
      on: (channel: "card" | "drop" | "context" | "dock" | "size" | "open" | "window" | "cursor" | "language", listener: (value: unknown) => void) => {
        const receive = (_event: unknown, value: unknown) => listener(value);
        ipcRenderer.on(`pip.${channel}`, receive);
        return () => ipcRenderer.removeListener(`pip.${channel}`, receive);
      },
    },
    /**
     * A surface of the native shell (helper mode, docs/shell.md): what the shell says
     * it is for now, and what it asks of the window (packages/contracts/src/shell.ts).
     * Requests are checked in the main process; elsewhere they fail.
     */
    shell: {
      onContext: (listener: (context: Record<string, unknown>) => void) => {
        let live = true;
        const receive = (_event: unknown, context: Record<string, unknown>) => listener(context);
        ipcRenderer.on("shell.context", receive);
        // What the shell said before the page listened.
        void ipcRenderer.invoke("shell.context").then(
          (context) => {
            if (live && context) listener(context);
          },
          () => {},
        );
        return () => {
          live = false;
          ipcRenderer.removeListener("shell.context", receive);
        };
      },
      request: (request: unknown) => ipcRenderer.invoke("shell.request", request),
      /** What the helper made this window for (its surface query), whatever its address says now. */
      query: SURFACE_QUERY,
      /** The composer's page: its composer mounted again, or a chat's field lost the focus (shell-host.ts `composerWord`). */
      composer: (word: { kind: "mounted" | "blur" | "focused"; chat?: string }) => ipcRenderer.send("shell.composer", word),
      /** What the page holds of the person's that its close would lose (shell-host.ts `heldBy`): kept while any. */
      holds: (reasons: string[]) => ipcRenderer.send("shell.holds", reasons),
      /** A tab page showing a Browser or Launcher home, or not (shell-host.ts `replaceHome`). */
      home: (isHome: boolean) => ipcRenderer.send("shell.home", isHome),
      /** Delivery 3, the viewer of another Computer's tab: its picture's road to the helper (browser-viewer.ts). */
      picture: {
        send: (message: unknown) => ipcRenderer.send("shell.picture", message),
        on: (listener: (message: unknown) => void) => {
          const receive = (_event: unknown, message: unknown) => listener(message);
          ipcRenderer.on("shell.picture", receive);
          return () => void ipcRenderer.removeListener("shell.picture", receive);
        },
      },
    },
    /** The chat that floats over a native page lives in a view of its own. */
    chat: {
      place: (value: unknown) => ipcRenderer.invoke("chat.place", value),
      ready: () => ipcRenderer.invoke("chat.ready"),
      size: (value: unknown) => ipcRenderer.invoke("chat.size", value),
      emit: (value: unknown) => ipcRenderer.invoke("chat.emit", value),
      draft: (value: unknown) => ipcRenderer.invoke("chat.draft", value),
      on: (
        channel: "context" | "event" | "draft" | "height",
        listener: (value: unknown) => void,
      ) => {
        const receive = (_event: unknown, value: unknown) => listener(value);
        ipcRenderer.on(`chat.${channel}`, receive);
        return () => ipcRenderer.removeListener(`chat.${channel}`, receive);
      },
    },
  });
  contextBridge.exposeInMainWorld("cadrega", { appUpdate });
}

type Ipc = {
  sendSync(channel: string, ...args: unknown[]): any;
  invoke(channel: string, ...args: unknown[]): Promise<any>;
  send(channel: string, ...args: unknown[]): void;
  on(channel: string, listener: (...args: any[]) => void): unknown;
  removeListener(channel: string, listener: (...args: any[]) => void): unknown;
};

/**
 * The one window's host page and its main process (apps/desktop/unified-window.ts): the snapshot of
 * every paired Computer, what the window shows, where the embedded view goes, the overlays over it.
 * Every value is read again in the main process; nothing here decides.
 */
function unifiedBridge(ipc: Ipc) {
  return {
    snapshot: (): Promise<UnifiedSnapshot> => ipc.invoke("unified.snapshot"),
    subscribe: (listener: (snapshot: UnifiedSnapshot) => void) => {
      const heard = (_event: unknown, snapshot: UnifiedSnapshot) => listener(snapshot);
      ipc.on("unified.changed", heard);
      return () => void ipc.removeListener("unified.changed", heard);
    },
    select: (target: UnifiedTarget): Promise<UnifiedSnapshot> => ipc.invoke("unified.select", target),
    setBounds: (bounds: UnifiedBounds) => ipc.send("unified.bounds", bounds),
    setOverlay: (token: string, open: boolean) => ipc.send("unified.overlay", token, open),
    closeView: (pin: string): Promise<void> => ipc.invoke("unified.closeView", pin),
    openInNewWindow: (pin: string): Promise<void> => ipc.invoke("unified.openInNewWindow", pin),
    refresh: (): Promise<void> => ipc.invoke("unified.refresh"),
    setLook: (look: UnifiedLook) => ipc.send("unified.look", look),
  };
}

/** Chromium's Window Controls Overlay as the host page's preload reads it (`navigator.windowControlsOverlay`). */
type ControlsOverlay = {
  visible: boolean;
  getTitlebarAreaRect(): { x: number; y: number; width: number; height: number };
  addEventListener(type: "geometrychange", listener: () => void): void;
};

/**
 * The one window's host page: where its titlebar may draw beside the system's controls (Windows and
 * Linux, `titleBarOverlay`), said to the main process now and at each change of their geometry, so
 * that the embedded view's corner under them is kept clear (unified-window.ts `tellControls`). The
 * window's own page alone is told the overlay; a child view never is. Nothing without an overlay.
 */
function reportControls(ipc: Ipc) {
  const overlay = (globalThis.navigator as unknown as { windowControlsOverlay?: ControlsOverlay } | undefined)?.windowControlsOverlay;
  if (!overlay) return;
  const say = () => {
    try {
      if (!overlay.visible) return ipc.send("unified.controls", null);
      const area = overlay.getTitlebarAreaRect();
      ipc.send("unified.controls", { x: area.x, y: area.y, width: area.width, height: area.height });
    } catch {
      // A page going: its next document says it again.
    }
  };
  overlay.addEventListener("geometrychange", say);
  say();
}

/**
 * An embedded Computer's page and the one window: the navigations the host asked (kept until this
 * document's first listener, the latest only; then the main process is told it may send the ones
 * it kept), what the page shows, and its way out into a window of its own.
 */
function embeddedBridge(ipc: Ipc, who: { pin: string; name: string }): UnifiedEmbeddedBridge {
  const listeners = new Set<(nav: UnifiedNavigateEvent) => void>();
  const lookListeners = new Set<(look: UnifiedLook) => void>();
  let kept: UnifiedNavigateEvent | undefined;
  /** The host device's look, the latest heard: a listener that comes later is given it at once. */
  let look: UnifiedLook | undefined;
  let told = false;
  /** The page listens (for its navigations or its look): the main process may send what it kept, once per document. */
  const ready = () => {
    if (told) return;
    told = true;
    ipc.send("embeddedComputer.ready");
  };
  ipc.on("embeddedComputer.navigate", (_event: unknown, nav: UnifiedNavigateEvent) => {
    if (!listeners.size) return void (kept = nav);
    for (const listener of listeners) listener(nav);
  });
  ipc.on("embeddedComputer.look", (_event: unknown, value: UnifiedLook) => {
    look = value;
    for (const listener of lookListeners) listener(value);
  });
  // The corner of this page under the window's own controls (Windows and Linux): kept clear as
  // runtime.css's `--window-controls-right`, which a child view cannot read from `env(titlebar-area-*)`.
  ipc.on("embeddedComputer.controls", (_event: unknown, value: { right?: unknown } | null) => {
    const said = value?.right;
    const right = typeof said === "number" && Number.isFinite(said) && said > 0 ? Math.min(10_000, Math.round(said)) : 0;
    const apply = () => document.documentElement?.style.setProperty("--window-controls-right", `${right}px`);
    if (document.documentElement) apply();
    else document.addEventListener("DOMContentLoaded", apply, { once: true });
  });
  return {
    pin: who.pin,
    name: who.name,
    onNavigate: (listener: (nav: UnifiedNavigateEvent) => void) => {
      listeners.add(listener);
      if (kept) {
        const nav = kept;
        kept = undefined;
        listener(nav);
      }
      ready();
      return () => void listeners.delete(listener);
    },
    reportSelection: (selection: UnifiedSelectionReport) => ipc.send("embeddedComputer.selection", selection),
    popOut: (): Promise<void> => ipc.invoke("embeddedComputer.popOut"),
    onLook: (listener: (look: UnifiedLook) => void) => {
      lookListeners.add(listener);
      if (look) listener(look);
      ready();
      return () => void lookListeners.delete(listener);
    },
  };
}

/**
 * Another Computer's page inside this window and that Computer's one arbiter, the helper's main
 * process (stage 3, the cut; apps/desktop/drafts-store.ts). Every call names this document (a token the
 * helper mints when this document first asks; a reload is a new document) and is numbered in the order
 * it leaves (the arbiter drops a save older than a call it took). `begin` and `claim` name the grant
 * the page made for that one gesture; `cancel` is taken at once. A refusal for a document no longer
 * current clears the cached token ONLY if it still holds the token that made that call: a late refusal
 * of an older token never retires a newer one (the arbiter's reader, point 5).
 */
function arbiterBridge(ipc: { sendSync(channel: string, ...args: unknown[]): any; invoke(channel: string, ...args: unknown[]): Promise<any>; send(channel: string, ...args: unknown[]): void; on(channel: string, listener: (...args: any[]) => void): unknown; removeListener(channel: string, listener: (...args: any[]) => void): unknown }) {
  let doc: string | null = null;
  // Each save of this document numbered (version 4.2: the numbering orders saves only).
  let saves = 0;
  const document = () => (doc ??= ipc.sendSync("desktop.attempts.hello") ?? null);
  const call = async (channel: string, ...args: unknown[]) => {
    const mine = document();
    const answer = await ipc.invoke(channel, mine, ...args);
    if ((answer as { refused?: string } | null)?.refused === "document" && doc === mine) doc = null;
    return answer;
  };
  return {
    drafts: {
      load: () => call("desktop.drafts.load"),
      // Refused or unanswered: not saved, said as that (memory.ts), never taken for a save that went.
      save: (chat: string, draft: unknown, clears: number) => call("desktop.drafts.save", chat, draft, clears, ++saves).catch(() => ({ failed: true })),
    },
    attempts: {
      read: () => ipc.invoke("desktop.attempts.read"),
      begin: (key: string, grant: string, content: unknown, clears: number) => call("desktop.attempts.begin", key, grant, content, clears),
      claim: (key: string, grant: string, attemptId: string) => call("desktop.attempts.claim", key, grant, attemptId),
      finish: (grant: string, outcome: unknown) => call("desktop.attempts.finish", grant, outcome),
      forget: (key: string, attemptId: string, to: "draft" | "nothing") => call("desktop.attempts.forget", key, attemptId, to),
      reset: (seen: { reason?: string; incarnation?: number }) => call("desktop.attempts.reset", seen),
      subscribe: (listener: (snapshot: unknown) => void) => {
        document();
        const receive = (_event: unknown, snapshot: unknown) => listener(snapshot);
        ipc.on("desktop.attempts.changed", receive);
        return () => void ipc.removeListener("desktop.attempts.changed", receive);
      },
    },
  };
}
