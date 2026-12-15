import { refusedInBackground } from "./background";
import { configureAuxiliaryWindow, createWindow } from "./check-shield";
import { atomicWrite } from "../../packages/shared/src/io";
import { BrowserWindow, ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron";
import { actor } from "./computer";
import { loadPage } from "./powers";
import { loadFailure } from "./redact";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { windowBounds, type CursorEvent, type PipCard, type PipEvent } from "./browser-host";
import { pipNewlyShown, pipPlace, type PipShowing } from "./pip-budget";
import { ShellFollower, type ShellFrame } from "./pip-follow";
import { pipHome } from "./pip-home";

const rectangle = z.object({
  x: z.number().min(-10000).max(10000),
  y: z.number().min(-10000).max(10000),
  width: z.number().min(0).max(10000),
  height: z.number().min(0).max(10000),
});
/** What the app's window tells about its chat: which one is in front, where it
 * is drawn (the app page's pixels), and whether its pages already show. */
const contextSchema = z.object({
  conversationId: z.string().max(64),
  area: rectangle.nullable(),
  /** What floats over the chat, which the deck keeps clear of (the activity panel). */
  obstacles: z.array(rectangle).max(16).default([]),
  presented: z.boolean(),
  /** The page the panel shows, when `presented`: only its card leaves the deck. */
  presentedPage: z.string().max(64).nullable().default(null),
  /** The chats started under it at any depth: the deck shows their pages too, labelled. */
  chats: z
    .array(z.object({ id: z.string().max(64), title: z.string().max(200), provider: z.string().max(40), depth: z.number().int().min(0).max(64) }))
    .max(500)
    .default([]),
});
/** A card's page; `place`, the chat in front, for a page a chat started under it drives:
 * it opens in that chat's panel, and that chat stays in front. A new chat in front has no id
 * yet (its context says `""`): its deck sends `place: ""`, which is no place (the shell opens a
 * page browsed with no chat, a new chat's own, in the panel of what is in front). */
const openSchema = z.object({
  tabId: z.string().uuid(),
  conversationId: z.string().uuid(),
  place: z.union([z.string().uuid(), z.literal("")]).optional(),
});
/** What a deck shows now (pip-budget.ts): its pictures are paid for by that. */
const showingSchema = z.object({ front: z.string().max(64).nullable(), ids: z.array(z.string().max(64)).max(64) });
const dockSchema = z.enum(["app", "pill"]);
/** The chat whose page led the pill's deck, when the deck comes back from it (pip-home.ts). */
const showSchema = z.union([z.string().uuid(), z.literal("")]).optional().catch(undefined);
/** The deck's size, its cards' longest side in points (Codex: 100 to 400). */
const sizeSchema = z.number().min(100).max(400);
export type PipDock = z.infer<typeof dockSchema>;
/**
 * The native shell's deck (apps/shell/src/pip, `pip.native` on): what the deck's windows are told,
 * said on the shell's socket too (shell-host.ts). Off, none of it is said there.
 */
export interface NativeDeck {
  /** Where the deck lives, its size, its cards and the pointer, at the moment it turns on. */
  state(state: { dock: PipDock; size: number; cards: PipCard[]; cursors: CursorEvent[] }): void;
  card(card: PipCard): void;
  drop(id: string): void;
  cursor(event: CursorEvent): void;
  dock(dock: PipDock): void;
  size(size: number): void;
}
/** The native shell's place among the decks that say what they show (`showing`): one key, never a page's. */
export const NATIVE_SHOWING = -1;
/** The context as the picture-in-picture draws it: the chat's area in its own points. */
type Rect = { x: number; y: number; width: number; height: number };
export type PipContext = Omit<z.infer<typeof contextSchema>, "area" | "obstacles"> & {
  area: Rect | null;
  obstacles: Rect[];
};

/**
 * Codex's "Remote Hosted PiP": the pages agents work on, as a deck of pictures
 * over the chat, while the person keeps writing. A native page paints above the
 * app's own page, so the deck is a transparent child window over the whole
 * window, letting every click through but those on its cards. It follows the
 * app's window; it can also go to the pill over every app (dock "pill"), which
 * then shows the pages of every chat at work.
 *
 * In helper mode (docs/shell.md) the app's window is the native shell's, in another
 * process, and cannot be a parent: the deck is a panel of its own over it, at the
 * shell's frame (`follow`, from `shell.window`), floating while the shell is the app in
 * front and hidden when it is not, so it never covers another app. The shell says what
 * the web build's page says of its chat (`context`), already in the window's points. It
 * cannot move with the shell's window, so while that moves, resizes or goes full screen it
 * steps aside and comes back where it belongs once the window is still (pip-follow.ts).
 */
export class PipWindow {
  private win?: BrowserWindow;
  private context: PipContext = { conversationId: "", area: null, obstacles: [], presented: false, presentedPage: null, chats: [] };
  /** The chat in front and the chats started under it: the pages the deck shows. */
  private tree = new Set<string>();
  /** What each deck (this window's, the pill's) shows, by its page. */
  private showing = new Map<number, PipShowing>();
  dock: PipDock = "app";
  size = 400;
  /** Whether the window takes clicks now: only over a card or a control. */
  interactive = false;
  /** In helper mode: the shell's window, and whether it is in front. */
  private shell?: Rect & { active: boolean };
  /** In helper mode: the window over the shell's, stepped aside while that one moves. */
  private follower = new ShellFollower({
    place: (frame) => {
      const win = this.win;
      if (win && !win.isDestroyed()) win.setBounds(frame);
    },
    aside: (on) => this.stepAside(on),
  });
  /** The page wants the deck shown (it has cards to show, or is letting them go). */
  private shown = false;
  /** The native shell's deck, while it asked for one (`pip.native`): told what the windows are. */
  private native?: NativeDeck;
  constructor(
    private parent: BrowserWindow | undefined,
    private url: string,
    private preload: string,
    private hooks: {
      cards(): PipCard[];
      /** The chats the person can see changed: their pages get pictures. */
      refresh(): void;
      /** A card's page, opened in the app's panel (in `place`'s, for a page of its tree). */
      open(tabId: string, conversationId: string, place?: string): void;
      /** Cards that came into a deck's view: their pictures are caught up. */
      shown(ids: string[]): void;
      /** Other windows that draw the deck (the pill). */
      others(): (WebContents | undefined)[];
      /** The app in front, with this chat in front: where a deck brought back from the pill shows. */
      show?(conversationId: string): void;
      /** Where the agent's pointer is shown now, for a deck that opens (browser-host.ts `cursors`). */
      cursors?(): CursorEvent[];
      /** × on a card of the person's own page: it leaves the picture-in-picture. */
      unpin?(tabId: string): void;
      /** «Video in PiP» on a card: the page's video floats in Chromium's own window. */
      video?(tabId: string): void;
    },
    /** pip.json in the app's data: where the deck lives. */
    private placeFile?: string,
  ) {
    try {
      const saved = placeFile ? JSON.parse(readFileSync(placeFile, "utf8")) : {};
      this.dock = dockSchema.catch("app").parse(saved.dock);
      this.size = sizeSchema.catch(400).parse(saved.size);
    } catch {
      /* the app's window and Codex's largest size, as at first */
    }
  }

  get webContents() {
    return this.win && !this.win.isDestroyed() ? this.win.webContents : undefined;
  }

  /** Whether the person can see this chat's pages now: the chat in front's and its tree's. */
  wanted(conversationId: string) {
    return this.dock === "pill" || (!!conversationId && this.tree.has(conversationId));
  }

  /** Where a page's card stands in the decks, which sets what its pictures may cost. */
  place(tabId: string) {
    return pipPlace(tabId, this.showing.values());
  }

  create() {
    const parent = this.parent,
      shell = this.follower.current;
    // The native shell draws the deck itself (`pip.native`): no second window over its own.
    if (this.native || (this.win && !this.win.isDestroyed()) || !(parent || shell)) return;
    const win = (this.win = createWindow({
      ...(parent
        ? { parent }
        : // Over a window of another process: a panel, which a click does not bring
          // in front, so the shell stays the app in front.
          { ...shell!, type: "panel" as const, alwaysOnTop: true }),
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      focusable: false,
      acceptFirstMouse: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hiddenInMissionControl: true,
      backgroundColor: "#00000000",
      title: "Cadrega 3 · Picture-in-Picture",
      webPreferences: {
        preload: this.preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
        // A session of its own: the app's zoom (per origin in Chromium) stays
        // out, so a point of this page is a point of the screen, as Codex's.
        partition: "cadrega-pip",
      },
    }));
    win.excludedFromShownWindowsMenu = true;
    // Nothing is clickable until the page says the pointer is over a card.
    win.setIgnoreMouseEvents(true, { forward: true });
    // Made while the shell's window moves: unseen until it is still.
    if (!parent && this.follower.aside) win.setOpacity(0);
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    if (parent) {
      const place = () => {
        if (!win.isDestroyed() && !parent.isDestroyed()) win.setBounds(parent.getContentBounds());
      };
      place();
      for (const event of ["move", "resize", "enter-full-screen", "leave-full-screen", "restore"] as const)
        parent.on(event as "move", place);
    } else {
      configureAuxiliaryWindow(win, true);
    }
    // A load stopped by the window closing (the app quitting) rejects: said, never left unhandled.
    void loadPage(actor(), win.webContents, this.url, "app", this.url).catch((error) => {
      if (!win.isDestroyed()) console.error("PiP: page did not load", loadFailure(error, this.url));
    });
  }

  /**
   * Helper mode: the shell's window moved, resized, or came in front or went behind. The
   * deck covers it, and shows only while the shell is in front and the page wants it; while
   * the shell's window moves it steps aside (`follower`).
   */
  follow(frame: ShellFrame & { active: boolean }) {
    this.shell = frame;
    this.follower.follow(frame);
    this.reveal();
  }

  /**
   * Stepped aside while the shell's window moves: transparent at once, letting every click
   * through, and the page told (it lets a drag go and rests its cards where they belong). Back,
   * the page fades in (pip.css) as the window is opaque again, at the shell's last frame.
   */
  private stepAside(on: boolean) {
    const win = this.win;
    // CADREGA_DECK_LOG=1, as the shell's `deck` lines: when the deck went aside and came back, and where.
    if (process.env.CADREGA_DECK_LOG) console.error(`deck window ${on ? "aside" : "back"} at ${Date.now()} ${JSON.stringify(this.follower.current ?? null)}`);
    if (!win || win.isDestroyed()) return;
    if (on) {
      win.setOpacity(0);
      win.setIgnoreMouseEvents(true, { forward: true });
    } else {
      win.setIgnoreMouseEvents(!this.interactive, { forward: true });
      win.setOpacity(1);
    }
    if (!win.webContents.isDestroyed()) win.webContents.send("pip.window", { aside: on });
  }

  /** The window as the page wants it, and in helper mode only over a shell in front. */
  private reveal() {
    const win = this.win;
    if (!win || win.isDestroyed() || this.native) return;
    // Never in the background (background.ts): the deck shows once the person has the Collaudo.
    const on = this.shown && !refusedInBackground("the picture-in-picture deck") && (this.parent ? true : !!this.shell?.active);
    if (on && !win.isVisible()) win.showInactive();
    else if (!on && win.isVisible()) {
      this.interactive = false;
      win.setIgnoreMouseEvents(true, { forward: true });
      win.hide();
    }
  }

  /**
   * What the window shows of its chat: in front, where (in this window's points, `placed`
   * turning the page's into them), what floats over it, whether its pages already show.
   */
  setContext(next: z.infer<typeof contextSchema>, placed: (r: Rect) => Rect = (r) => r) {
    const area = next.area && next.area.width > 0 && next.area.height > 0 ? placed(next.area) : null;
    const obstacles = next.obstacles.filter((o) => o.width > 0 && o.height > 0).map(placed);
    const tree = new Set([next.conversationId, ...next.chats.map((c) => c.id)].filter(Boolean));
    // A chat in front or a chat of its tree came or went: the pages now wanted get pictures.
    const changed = tree.size !== this.tree.size || [...tree].some((id) => !this.tree.has(id));
    this.tree = tree;
    this.context = { ...next, area, obstacles };
    this.send("context", this.context);
    if (changed) this.hooks.refresh();
  }

  private send(channel: string, value: unknown) {
    for (const contents of [this.webContents, ...this.hooks.others()])
      if (contents && !contents.isDestroyed()) contents.send(`pip.${channel}`, value);
  }

  /** A picture changed or left. The window opens with the first one: until an
   * agent works in a browser someone watches, there is no page to keep. With the native
   * shell's deck on, none opens: the shell and the pill hear the card. */
  publish(event: PipEvent) {
    if (event.type === "card" && !this.win && !this.native) this.create();
    this.send(event.type, event.type === "card" ? event.card : event.id);
    if (event.type === "card") this.native?.card(event.card);
    else this.native?.drop(event.id);
  }

  /**
   * The native shell turned its deck on or off (`pip.native`). On, it is told everything at once
   * (`state`, then each card with its picture) and from then on what the windows are told; off,
   * nothing more, and what it showed no longer pays for pictures.
   */
  setNative(native: NativeDeck | undefined) {
    this.native = native;
    if (!native) {
      this.showingFrom(NATIVE_SHOWING, { front: null, ids: [] });
      // The window's deck again (the fallback): it opens now if there are cards to show.
      if (this.hooks.cards().length) this.create();
      return;
    }
    // The shell draws the deck: the window drawn so far over it goes, and what it showed pays
    // for no picture any more (pip-budget.ts). The pill keeps hearing every card (`send`).
    this.closeWindow();
    const cards = this.hooks.cards();
    native.state({ dock: this.dock, size: this.size, cards, cursors: this.hooks.cursors?.() ?? [] });
    for (const card of cards) native.card(card);
  }

  /** What a deck shows now, by its key (a window's page, or `NATIVE_SHOWING`): pictures come into view caught up. */
  showingFrom(key: number, value: unknown) {
    const before = [...this.showing.values()];
    const next = showingSchema.parse(value);
    if (next.ids.length || next.front) this.showing.set(key, next);
    else this.showing.delete(key);
    const shown = pipNewlyShown(before, this.showing.values());
    if (shown.length) this.hooks.shown(shown);
  }

  /** What the native shell's deck shows now (`pip.showing`): one deck more, under its own key. */
  nativeShowing(value: unknown) {
    this.showingFrom(NATIVE_SHOWING, value);
  }

  /** The deck resized (a deck's page, or the native shell's): one size for every deck, kept in pip.json. */
  setSize(value: unknown) {
    this.size = Math.round(sizeSchema.parse(value));
    this.send("size", this.size);
    this.native?.size(this.size);
    this.save();
  }

  /**
   * The agent's pointer moved, showed or went (browser-host.ts `CursorEvent`): the decks draw it
   * on its page's card, live, with the motion of the pointer over the page (PipCursor.tsx). It
   * never opens the window: a card does.
   */
  cursor(event: CursorEvent) {
    this.send("cursor", event);
    this.native?.cursor(event);
  }

  private writing = Promise.resolve();
  flushed() { return this.writing; }

  private save() {
    if (!this.placeFile) return;
    const path = this.placeFile, data = JSON.stringify({ dock: this.dock, size: this.size });
    this.writing = this.writing.then(() => atomicWrite(path, data))
      .catch(error => console.error("Could not save pip position", error));
  }

  /**
   * Where the deck lives. Brought back from the pill (`show`: the chat whose page led the pill's
   * deck), the app comes in front over the chat it shows there (pip-home.ts): a deck that only
   * left the pill while the person was in another app would otherwise be seen nowhere.
   */
  setDock(dock: PipDock, show?: string) {
    if (dock !== this.dock) {
      this.dock = dock;
      this.save();
      this.send("dock", dock);
      this.native?.dock(dock);
      this.hooks.refresh();
    }
    if (dock === "app" && show !== undefined) {
      const home = pipHome(this.context.conversationId, this.tree, this.hooks.cards(), show);
      if (home) this.hooks.show?.(home);
    }
  }

  installIpc(isApp: (event: IpcMainInvokeEvent) => boolean, isPill: (event: IpcMainInvokeEvent) => boolean) {
    const fromDeck = (event: IpcMainInvokeEvent) => event.sender === this.webContents || isPill(event);
    ipcMain.handle("pip.context", (event, value: unknown) => {
      if (!isApp(event)) return;
      // In the window's points; with no window, as the page measured them.
      const parent = this.parent;
      this.setContext(contextSchema.parse(value), (r) => (parent ? windowBounds(parent, r) : r));
    });
    ipcMain.handle("pip.ready", (event) => {
      if (!fromDeck(event)) return null;
      return { cards: this.hooks.cards(), context: this.context, dock: this.dock, size: this.size, cursors: this.hooks.cursors?.() ?? [] };
    });
    ipcMain.handle("pip.interactive", (event, on: unknown) => {
      if (event.sender !== this.webContents || !this.win) return;
      this.interactive = on === true;
      // Stepped aside, every click goes through until it is back.
      if (!this.follower.aside) this.win.setIgnoreMouseEvents(!this.interactive, { forward: true });
    });
    ipcMain.handle("pip.visible", (event, on: unknown) => {
      if (event.sender !== this.webContents) return;
      this.shown = on === true;
      this.reveal();
    });
    ipcMain.handle("pip.open", (event, value: unknown) => {
      if (!fromDeck(event)) return;
      const { tabId, conversationId, place } = openSchema.parse(value);
      this.hooks.open(tabId, conversationId, place && place !== conversationId ? place : undefined);
    });
    ipcMain.handle("pip.showing", (event, value: unknown) => {
      if (!fromDeck(event)) return;
      this.showingFrom(event.sender.id, value);
    });
    ipcMain.handle("pip.unpin", (event, value: unknown) => {
      if (!fromDeck(event)) return;
      this.hooks.unpin?.(z.string().uuid().parse(value));
    });
    ipcMain.handle("pip.video", (event, value: unknown) => {
      if (!fromDeck(event)) return;
      this.hooks.video?.(z.string().uuid().parse(value));
    });
    ipcMain.handle("pip.size", (event, value: unknown) => {
      if (!fromDeck(event)) return;
      this.setSize(value);
    });
    ipcMain.handle("pip.dock", (event, value: unknown, show: unknown) => {
      if (!fromDeck(event)) return;
      this.setDock(dockSchema.parse(value), showSchema.parse(show));
    });
  }

  /** The deck's own window goes (the native shell's deck took its place), its place in the budget with it. */
  private closeWindow() {
    const win = this.win;
    this.win = undefined;
    this.shown = false;
    this.interactive = false;
    if (!win || win.isDestroyed()) return;
    if (!win.webContents.isDestroyed()) this.showingFrom(win.webContents.id, { front: null, ids: [] });
    win.destroy();
  }

  close() {
    this.follower.dispose();
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
  }
}
