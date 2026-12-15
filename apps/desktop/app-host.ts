import { refusedInBackground } from "./background";
import { nativeInteraction } from "./check-shield";
import {
  dialog,
  type BrowserWindow,
  type MessageBoxOptions,
  type OpenDialogOptions,
  type SaveDialogOptions,
  type WebContents,
} from "electron";

/**
 * Where the app's own pages live, as the rest of the desktop sees them. The app has
 * been one window holding one page (WindowHost); in helper mode (docs/shell.md) the
 * native shell owns the window, and the app's pages are its surfaces, each in a window
 * nobody sees (shell-host.ts). Whoever trusts a sender, pushes news, hangs a dialog or
 * brings a chat forward asks the host, never a window.
 */
export interface AppHost {
  /** Whether these contents are one of the app's own pages: the bridges trust them. */
  owns(contents: WebContents): boolean;
  /** Workspace tab containing this page, when hosted in a native tab surface. */
  workspaceTab?(contents: WebContents): string | undefined;
  /** The app's pages now. */
  pages(): WebContents[];
  /** News every page follows (the browser's state, its downloads). */
  send(channel: string, ...args: unknown[]): void;
  /** The one window, when there is one: what is drawn over it (the browser's pages in
   * the panel, the floating chat, the deck) follows it. None in helper mode. */
  window(): BrowserWindow | undefined;
  /** A dialog on the window; in helper mode the helper's own, brought in front. */
  modal<T>(show: (parent: BrowserWindow | undefined) => Promise<T>, sheet?: { signal?: AbortSignal }): Promise<T>;
  /** The person asked for the app (a second launch, a file to open): it comes in front. */
  reveal(): void;
  /**
   * A card of the pill (`pill.open`) or of the deck (`pip.open`, with its page) opens its chat;
   * with `place` (the chat in front, for a page a chat started under it drives) the page opens
   * in that chat's panel and that chat stays in front.
   */
  open(from: "pill.open" | "pip.open", conversationId: string, tabId?: string, place?: string): void;
  /**
   * A file of a chat's folder, from a link: in a File tab of the page that asked (`from`,
   * one of the app's pages), or of the chat in front when it came from elsewhere (the pill).
   */
  openFile(file: { cwd: string; path: string }, from?: WebContents): void;
}

/** The app as it has always been: one window, its page the only app page. */
export class WindowHost implements AppHost {
  /** Kept apart from the window: a closed window's contents can no longer be asked for. */
  private contents: WebContents;
  constructor(private win: BrowserWindow) {
    this.contents = win.webContents;
  }
  owns(contents: WebContents) {
    return contents === this.contents;
  }
  pages() {
    return this.contents.isDestroyed() ? [] : [this.contents];
  }
  send(channel: string, ...args: unknown[]) {
    for (const page of this.pages()) page.send(channel, ...args);
  }
  window() {
    return this.win.isDestroyed() ? undefined : this.win;
  }
  modal<T>(show: (parent: BrowserWindow | undefined) => Promise<T>) {
    return show(this.window());
  }
  reveal() {
    if (this.win.isDestroyed()) return;
    this.win.show();
    this.win.focus();
  }
  open(from: "pill.open" | "pip.open", conversationId: string, tabId?: string, place?: string) {
    if (this.win.isDestroyed()) return;
    this.reveal();
    this.send(from, from === "pip.open" ? { tabId, conversationId, place } : conversationId);
  }
  openFile(file: { cwd: string; path: string }, from?: WebContents) {
    for (const page of from ? [from] : this.pages()) page.send("files.openLocal", file);
    this.reveal();
  }
}

/** Discard dialogs are abortable sheets. Other alerts keep their host presentation. */
export const dialogs = {
  message: (host: AppHost, options: MessageBoxOptions & { focusId?: number; discard?: true }) => {
    // In the background nothing shows (background.ts): the answer is the dialog's cancel.
    if (refusedInBackground("a dialog")) return Promise.resolve({ response: options.cancelId ?? 0, checkboxChecked: false });
    const { focusId, discard, ...native } = options;
    const order = (native.buttons ?? []).map((_, i) => i);
    if (focusId !== undefined && process.platform === "darwin") {
      // NSAlert leaves its last added button focused for Space. Keep the logical
      // choice ids stable, including Electron's Return and Escape mappings.
      order.sort((a, b) => Number(a === focusId) - Number(b === focusId));
      native.buttons = order.map(i => options.buttons![i]!);
      native.defaultId = order.indexOf(options.defaultId!);
      native.cancelId = order.indexOf(options.cancelId!);
    }
    const present = () => host.modal(async parent => {
      if (!parent && discard) {
        return { response: options.cancelId ?? 0, checkboxChecked: false };
      }
      const answer = await (parent ? dialog.showMessageBox(parent, native) : dialog.showMessageBox(native));
      return { ...answer, response: order[answer.response] ?? answer.response };
    }, discard ? { signal: native.signal } : undefined);
    if (!discard) return present();
    return nativeInteraction(present, "show a discard sheet", {
      source: "helper", level: options.type ?? "none", title: options.message, detail: options.detail ?? "",
      buttons: (options.buttons ?? []).map((label, index) => ({
        label, default: index === options.defaultId, focus: index === focusId, cancel: index === options.cancelId,
      })),
    }, native.signal);
  },
  save: (host: AppHost, options: SaveDialogOptions) =>
    refusedInBackground("a file chooser")
      ? Promise.resolve({ canceled: true, filePath: "" })
      : host.modal((parent) => (parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options))),
  open: (host: AppHost, options: OpenDialogOptions) =>
    refusedInBackground("a file chooser")
      ? Promise.resolve({ canceled: true, filePaths: [] as string[] })
      : host.modal((parent) => (parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options))),
};
