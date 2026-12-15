import { helperWork } from "./helper-quiescence";
import { nativeImage, type WebContents } from "electron";
import { readConnectSettings } from "../../packages/connect/src/app-files";
import { actor } from "./computer";
import { clipboardTextFor } from "./powers";
import {
  browserRemoteRequestSchema,
  type BrowserRemotePush,
  type BrowserRemoteReply,
} from "../../packages/contracts/src/browser-remote";
import type { PageHold } from "../../packages/browser/src/hold";
import type { BrowserTab } from "../../packages/contracts/src/browser";
import { RemoteBrowser, RemoteDownloads, RemoteRefused, type RemoteHost, type RemotePage } from "./browser-remote";
import { BrowserStreams, type StreamPage } from "./browser-stream";
import { holdDevTools, releaseDevTools } from "./devtools";
import { REMOTE_FIELD_WORLD } from "./browser-remote-field";
import { INPUT_SCRIPT } from "./shell-input";

/**
 * Delivery 3, this Computer's browser for a window elsewhere, wired in the helper that owns the pages:
 * BrowserHost's pages (`remoteAccess`) seen as `RemoteHost` (browser-remote.ts: the commands, the
 * hold, the checks, the states) and as `StreamPage` (browser-stream.ts: the pictures and the input),
 * the core's requests on the desktop link answered, and the helper's pushes sent on it: a page's
 * state, a download, text copied for its holder, where the pictures are served, the switch.
 */

/** A page of BrowserHost as the remote side reads it. */
export interface RemoteTabView {
  id: string;
  conversationId: string;
  life: number;
  document: number;
  hold: PageHold;
  info: BrowserTab;
  contents: WebContents;
  cursor(): { x: number; y: number } | null;
  expect(input: { kind: string; x?: number; y?: number; key?: string }): void;
  bounds(): { width: number; height: number };
  /** The page's wake if it was discarded (browser-discard.ts), null when it is live: every command from elsewhere waits for it, and fails with it. */
  ready(): Promise<void> | null;
  /** Text was put into the page from elsewhere (a paste, keys, an edit): it holds input until its next navigation. */
  input(): void;
}

/** What BrowserHost gives (browser-host.ts `remoteAccess`). */
export interface BrowserRemoteAccess {
  tabs(): RemoteTabView[];
  tab(id: string): RemoteTabView | undefined;
  open(conversationId: string, url: string): Promise<RemoteTabView>;
  act(id: string, action: { action: "navigate"; url: string } | { action: "back" | "forward" | "reload" | "close" }): Promise<unknown>;
  interrupt(id: string): void;
  download(id: string): { filename: string; path: string; total: number; received: number; state: string } | undefined;
  /** Keeps a watched page drawing though this Computer's window shows another chat. */
  watch(id: string, on: boolean): void;
}

export interface RemoteBrowserHostOptions {
  /** The core's link (a forked core's IPC or the shell's core socket): what is pushed to it. */
  send(message: BrowserRemotePush | BrowserRemoteReply): void;
  /** The switch «Browser da altri Computer» as this Computer's store says it now. */
  enabled(): boolean;
  /** The helper's own data folder: where the pictures' socket lives (browser-stream.ts `socketPlace`). */
  dataDir: string;
  clipboard(): string | Promise<string>;
  /** A JPEG made smaller (Electron's nativeImage). */
  shrink(jpeg: Buffer): Buffer;
}

/** A page's CSS viewport: the agent's fixed one, or its view's size at the page's zoom. */
export function viewportOf(view: { info: Pick<BrowserTab, "viewport" | "zoom">; bounds(): { width: number; height: number } }) {
  const zoom = view.info.zoom && view.info.zoom > 0 ? view.info.zoom : 1;
  const viewport = view.info.viewport;
  if (viewport.mode === "fixed") return { width: viewport.width, height: viewport.height, scale: zoom };
  const b = view.bounds();
  return { width: Math.max(1, Math.round(b.width / zoom)), height: Math.max(1, Math.round(b.height / zoom)), scale: zoom };
}

export function remoteBrowserHost(access: BrowserRemoteAccess, options: RemoteBrowserHostOptions) {
  /** A protocol command of a window elsewhere that may write into the page (a key, text, a composition). */
  const typesText = (method: string, params?: Record<string, unknown>) =>
    method === "Input.insertText" ||
    method === "Input.imeSetComposition" ||
    (method === "Input.dispatchKeyEvent" && (!!params?.text || params?.key === "Backspace" || params?.key === "Delete" || params?.key === "Enter"));
  /** A command of a window elsewhere that this Computer's page could not do: said in the helper's log (never the page's address). */
  const said = (what: string) => (error: unknown) => console.error(`Browser: «${what}» asked from a window elsewhere was not done: ${String((error as Error)?.message ?? error).slice(0, 300)}`);
  /** The downloads of pages held from elsewhere, each with the window that held the page (dropped when that hold ends). */
  const downloads = new RemoteDownloads();
  const prune = () => (options.enabled() ? downloads.prune((pageId) => access.tab(pageId)?.hold.holder) : downloads.clear());
  const asPage = (view: RemoteTabView): RemotePage => ({
    id: view.id,
    conversationId: view.conversationId,
    life: view.life,
    document: view.document,
    hold: view.hold,
    url: view.info.url,
    title: view.info.title,
    loading: view.info.loading,
    canBack: view.info.canBack,
    canForward: view.info.canForward,
    viewport: () => viewportOf(view),
  });
  const host: RemoteHost = {
    pages: (conversationId) => access.tabs().filter((t) => !conversationId || t.conversationId === conversationId).map(asPage),
    page: (id) => {
      const view = access.tab(id);
      return view && asPage(view);
    },
    open: async (conversationId, url) => asPage(await access.open(conversationId, url)),
    navigate: async (id, url) => void (await access.act(id, { action: "navigate", url })),
    back: (id) => void access.act(id, { action: "back" }).catch(said("back")),
    forward: (id) => void access.act(id, { action: "forward" }).catch(said("forward")),
    reload: (id) => void access.act(id, { action: "reload" }).catch(said("reload")),
    close: (id) => void access.act(id, { action: "close" }).catch(said("close")),
    paste: async (id, text) => {
      const view = access.tab(id);
      if (!view || view.contents.isDestroyed()) return;
      // Into the page as it is now, never one still coming back; and the text marks it as holding input.
      await view.ready();
      view.input();
      const holder = {};
      holdDevTools(view.contents, holder);
      try {
        await view.contents.debugger.sendCommand("Input.insertText", { text });
      } finally {
        releaseDevTools(view.contents, holder);
      }
    },
    interrupt: (id) => access.interrupt(id),
    download: (id) => {
      const record = access.download(id);
      const made = downloads.get(id);
      if (!record || !made) return undefined;
      return { pageId: made.pageId, holder: made.holder, name: record.filename, size: record.total || record.received, path: record.path, mime: null, done: record.state === "completed" };
    },
  };
  const remote = new RemoteBrowser(host, {
    enabled: options.enabled,
    push: (state) => options.send({ type: "browser.pageState", state }),
    endStreams: (who) => streams.end(who),
    holdersChanged: () => streams.holdersChanged(),
  });
  /** One stream's hold on a page's protocol and rendering, let go when its pictures stop. */
  const streamPage = (id: string): StreamPage | undefined => {
    const first = access.tab(id);
    if (!first) return undefined;
    const contents = first.contents;
    const holder = {};
    const now = () => access.tab(id) ?? first;
    return {
      id,
      life: first.life,
      get document() {
        return now().document;
      },
      geometry: () => remote.geometry(asPage(now())),
      cursor: () => now().cursor(),
      cdp: {
        // No command reaches a discarded page before its main document is back (`ready`): the
        // screencast, the copy watch, the field, a key, all wait for the one wake, or fail with it.
        send: (method, params) => {
          const sendNow = () => {
            if (contents.isDestroyed()) return Promise.reject(new Error("closed"));
            if (typesText(method, params)) now().input();
            holdDevTools(contents, holder);
            return contents.debugger.sendCommand(method, params ?? {});
          };
          // A live page's commands go at once, in their order; a waking one's after its wake.
          const waking = now().ready();
          return waking ? waking.then(sendNow) : sendNow();
        },
        on: (listener) => {
          const heard = (_event: unknown, method: string, params: unknown, sessionId?: string) => {
            if (!sessionId) listener(method, params);
          };
          contents.debugger.on("message", heard);
          return () => contents.debugger.removeListener("message", heard);
        },
      },
      visible: {
        hold: () => access.watch(id, true),
        release: () => {
          access.watch(id, false);
          if (!contents.isDestroyed()) releaseDevTools(contents, holder);
        },
      },
      expect: (input) => now().expect(input),
      // The page's field for the holder's input method (browser-remote-field.ts): the shell's own field
      // script, in a world of its own, installed on a document that has none yet (a navigation).
      field: {
        run: async <T>(code: string): Promise<T | undefined> => {
          if (contents.isDestroyed()) return undefined;
          try {
            await now().ready();
          } catch {
            return undefined;
          }
          const exec = (source: string) => contents.executeJavaScriptInIsolatedWorld(REMOTE_FIELD_WORLD, [{ code: source }]) as Promise<T | undefined>;
          const call = `window.__cadrega ? (${code}) : undefined`;
          try {
            const value = await exec(call);
            if (value !== undefined) return value;
            await exec(INPUT_SCRIPT);
            return await exec(call);
          } catch {
            return undefined;
          }
        },
        zoom: () => (contents.isDestroyed() ? 1 : contents.getZoomFactor()),
      },
      edit: (command) => {
        const run = () => {
          if (contents.isDestroyed()) return;
          if (command !== "copy" && command !== "selectAll") now().input();
          if (command === "copy") contents.copy();
          else if (command === "cut") contents.cut();
          else if (command === "selectAll") contents.selectAll();
          else if (command === "undo") contents.undo();
          else if (command === "redo") contents.redo();
          else if (command === "delete") contents.delete();
        };
        const waking = now().ready();
        if (waking) void waking.then(run, () => {});
        else run();
      },
    };
  };
  const streams = new BrowserStreams({
    page: streamPage,
    enabled: options.enabled,
    check: (who, target) => {
      try {
        remote.check(who, target);
        return null;
      } catch (error) {
        return error instanceof RemoteRefused ? error.refused : "gone";
      }
    },
    clipboard: options.clipboard,
    holder: (pageId) => {
      const holder = access.tab(pageId)?.hold.holder;
      return holder?.kind === "remote" ? { computer: holder.computer, window: holder.window } : null;
    },
    // To the core only: it keeps the text for that holder, and only the holder's window reads it.
    // The pace of each viewer, said for the bench's check only (CADREGA_SHELL_CHECK or CADREGA_CHECK_T3_PACE): measures, no one's name.
    ...(process.env.CADREGA_SHELL_CHECK === "1" || process.env.CADREGA_CHECK_T3_PACE === "1" ? { pace: (line: string) => console.error(line) } : {}),
    copied: (pageId, text, who) => options.send({ type: "browser.copied", pageId, text: text.slice(0, 1_000_000), holder: { kind: "remote", ...who } }),
    shrink: options.shrink,
  });
  let where: { socket: string; token: string } | undefined;

  return {
    remote,
    streams,
    /** BrowserHost's hooks: its states, a page closed, a download of a page held from elsewhere. */
    hooks: {
      published: () => {
        remote.publish();
        streams.holdersChanged();
        prune();
      },
      closed: (id: string) => {
        streams.pageClosed(id);
        remote.publish();
      },
      downloaded: (tabId: string, downloadId: string, item: Electron.DownloadItem) => {
        const page = access.tab(tabId);
        if (!page || !options.enabled()) return;
        const holder = page.hold.holder;
        // Only a download a window elsewhere made while it held the page is ever fetched from elsewhere: by that window.
        if (holder.kind !== "remote") return;
        downloads.record(downloadId, tabId, holder);
        const say = (done: boolean) => {
          const record = access.download(downloadId);
          options.send({ type: "browser.download", downloadId, pageId: tabId, name: record?.filename ?? item.getFilename(), size: record?.total || item.getTotalBytes() || null, done, holder });
        };
        say(false);
        item.once("done", () => say(true));
      },
    },
    /** Serves the pictures, and says where at each link up (`browser.streams`). */
    async start() {
      where = await streams.listen(options.dataDir);
      options.send({ type: "browser.streams", ...where });
    },
    linkUp() {
      if (where) options.send({ type: "browser.streams", ...where });
    },
    /** A message of the core on the desktop link: true when it was one of these. */
    heard(message: any): boolean {
      if (message?.type !== "browser.remote") return false;
      const parsed = browserRemoteRequestSchema.safeParse(message);
      const id = typeof message.id === "string" ? message.id.slice(0, 100) : "";
      if (!parsed.success) {
        options.send({ type: "browser.remoteReply", id, refused: "gone", error: "Richiesta non valida." });
        return true;
      }
      const end = helperWork.begin("remote browser");
      void remote.handle(parsed.data.request).then(
        (result) => options.send({ type: "browser.remoteReply", id, result }),
        (error) =>
          options.send(
            error instanceof RemoteRefused
              ? { type: "browser.remoteReply", id, refused: error.refused, error: error.message }
              : { type: "browser.remoteReply", id, refused: "gone", error: String(error instanceof Error ? error.message : error).slice(0, 400) },
          ),
      ).finally(end);
      return true;
    },
    /** The switch written by this Computer's own Settings: off ends every picture and every hold from elsewhere. */
    switched(on: boolean) {
      remote.switched(on);
      if (!on) downloads.clear();
      // The core reads the switch again, tells the windows, and ends every stream when it is off (server.ts).
      options.send({ type: "connect.browser" });
    },
    async close() {
      await streams.close();
    },
  };
}
export type RemoteBrowserHostApi = ReturnType<typeof remoteBrowserHost>;

/**
 * Starts it in this Computer's own helper (main.ts): the switch read from this Computer's store, the
 * pictures' socket served, BrowserHost's hooks set, the core's requests heard on its link.
 */
export function startRemoteBrowser(browser: { remoteAccess(): BrowserRemoteAccess; onRemote?: RemoteBrowserHostApi["hooks"] }, send: (message: BrowserRemotePush | BrowserRemoteReply) => void, dataDir: string) {
  let allowed = false;
  const api = remoteBrowserHost(browser.remoteAccess(), {
    send,
    enabled: () => allowed,
    dataDir,
    clipboard: () => clipboardTextFor(actor()).catch(() => ""),
    shrink: (jpeg) => {
      const image = nativeImage.createFromBuffer(jpeg);
      const { width } = image.getSize();
      return image.resize({ width: Math.max(1, Math.round(width / 2)) }).toJPEG(60);
    },
  });
  browser.onRemote = api.hooks;
  void readConnectSettings(dataDir).then(
    (saved) => {
      allowed = saved.browserFromOthers;
      if (allowed) api.remote.switched(true);
    },
    () => {},
  );
  void api.start().catch((error: Error) => console.error("Cadrega: the browser for other Computers could not open its channel:", error.message));
  const switched = api.switched;
  return {
    ...api,
    switched(on: boolean) {
      allowed = on;
      switched(on);
    },
  };
}
