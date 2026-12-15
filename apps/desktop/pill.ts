import { refusedInBackground, whenForeground } from "./background";
import { configureAuxiliaryWindow, createWindow } from "./check-shield";
import { actor } from "./computer";
import { atomicWrite } from "../../packages/shared/src/io";
import { BrowserWindow, ipcMain, screen, type IpcMainInvokeEvent } from "electron";
import { loadPage, registerShortcut, releaseShortcut } from "./powers";
import { loadFailure } from "./redact";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

/**
 * The pill over every app (canvas 04df24da): a window of its own, like Codex's
 * "Mini" overlay (window spec): a non-activating panel at the floating level on
 * every Space and over full-screen apps, transparent, clicks passing through
 * everything but the pill and its cards, sized by its page and anchored by its
 * top-right corner, 24 px inside the work area until it is dragged.
 */
/** `above`: how much of the page stands above the bar (the deck docked over it): the window grows upward by it. */
const sizeSchema = z.object({ width: z.number().int().min(40).max(10000), height: z.number().int().min(40).max(10000), above: z.number().min(0).max(10000).optional() });
const shortcutsSchema = z.object({ pill: z.string().max(64), voice: z.string().max(64) });
const dragSchema = z.object({ phase: z.enum(["start", "move", "end"]), x: z.number(), y: z.number() });
/** Where the pill was left, by its top-right corner (screen points). */
const placeSchema = z.object({ right: z.number(), top: z.number() });
const MARGIN = 24;
/** A pane of glass under one of the page's elements, in the window's points. */
const glassSchema = z
  .array(
    z.object({
      id: z.string().min(1).max(64),
      x: z.number().min(-10000).max(10000),
      y: z.number().min(-10000).max(10000),
      width: z.number().min(0).max(10000),
      height: z.number().min(0).max(10000),
      radius: z.number().min(0).max(1000),
      opacity: z.number().min(0).max(1),
    }),
  )
  .max(128);
type Glass = { release(handle: Buffer): void; update(handle: Buffer, surfaces: z.infer<typeof glassSchema>): void; kind(): string };
/** The native glass (native/glass.mm), when this build has it: macOS only. */
let glass: Glass | null | undefined;
function loadGlass() {
  if (glass !== undefined) return glass;
  try {
    glass = process.platform === "darwin" ? (require(join(__dirname, "glass.node")) as Glass) : null;
  } catch {
    glass = null;
  }
  return glass;
}

export class PillWindow {
  private win?: BrowserWindow;
  /** The corner the pill hangs from; moves with a drag. */
  private anchor?: { right: number; top: number };
  /** Shown only once its page has read Settings → Voice: no flash when it is off. */
  private wanted = false;
  private shortcuts: string[] = [];
  /** The shortcuts Settings › Voice names, kept while the helper is in the background (background.ts). */
  private keys?: z.infer<typeof shortcutsSchema>;
  private drag?: { x: number; y: number; left: number; top: number };
  /** How much of the page stands above the bar, as it last said: the anchor is the bar's top. */
  private above = 0;
  constructor(
    private url: string,
    private preload: string,
    private hooks: { open(conversationId: string): void },
    /** pill.json in the app's data: the corner it was dragged to. */
    private placeFile?: string,
  ) {
    // In the background (background.ts) the pill neither shows nor takes a shortcut; once the
    // person has the Collaudo, it does as Settings › Voice says.
    whenForeground(() => {
      if (this.keys) this.register(this.keys);
      this.setVisible(this.wanted);
    });
  }

  private saved() {
    if (!this.placeFile) return undefined;
    try {
      const place = placeSchema.parse(JSON.parse(readFileSync(this.placeFile, "utf8")));
      // Only a corner still on a screen: a display may have gone since.
      const area = screen.getDisplayNearestPoint({ x: Math.round(place.right) - 1, y: Math.round(place.top) }).workArea;
      const inside = place.right > area.x + 40 && place.right <= area.x + area.width + 1 && place.top >= area.y - 1 && place.top < area.y + area.height - 40;
      return inside ? place : undefined;
    } catch {
      return undefined;
    }
  }

  private writing = Promise.resolve();
  flushed() { return this.writing; }

  private save() {
    if (!this.placeFile || !this.anchor) return;
    const path = this.placeFile, data = JSON.stringify(this.anchor);
    this.writing = this.writing.then(() => atomicWrite(path, data))
      .catch(error => console.error("Could not save pill position", error));
  }

  get webContents() {
    return this.win && !this.win.isDestroyed() ? this.win.webContents : undefined;
  }

  create() {
    const area = screen.getPrimaryDisplay().workArea;
    const width = 440,
      height = 120;
    this.anchor = this.saved() ?? { right: area.x + area.width - MARGIN, top: area.y + MARGIN };
    const win = (this.win = createWindow({
      x: this.anchor.right - width,
      y: this.anchor.top,
      width,
      height,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      title: "Cadrega 3 · Pill",
      ...(process.platform === "darwin" ? { type: "panel" as const } : {}),
      webPreferences: {
        preload: this.preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    }));
    configureAuxiliaryWindow(win, true);
    // Nothing is clickable until the page says the pointer is over the pill.
    win.setIgnoreMouseEvents(true, { forward: true });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());

    win.once("ready-to-show", () => {
      if (this.wanted && !refusedInBackground("the pill")) win.showInactive();
    });
    // A load stopped by the window closing (the app quitting) rejects: said, never left unhandled.
    void loadPage(actor(), win.webContents, this.url, "app", this.url).catch((error) => {
      if (!win.isDestroyed()) console.error("Pill: page did not load", loadFailure(error, this.url));
    });
  }

  setVisible(visible: boolean) {
    this.wanted = visible;
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    if (!visible) return win.hide();
    if (refusedInBackground("the pill")) return;
    win.showInactive();
  }

  toggle() {
    this.setVisible(!(this.win?.isVisible() ?? false));
  }

  private from(event: IpcMainInvokeEvent) {
    return !!this.win && !this.win.isDestroyed() && event.sender === this.win.webContents;
  }

  /** Global shortcuts: show/hide the pill, start a voice chat from anywhere. */
  private register(keys: z.infer<typeof shortcutsSchema>) {
    for (const accelerator of this.shortcuts) releaseShortcut(accelerator);
    this.shortcuts = [];
    this.keys = keys;
    if (refusedInBackground("a global shortcut")) return;
    // This Mac's global shortcuts: none for a window on another Computer (powers.ts asks).
    const who = actor();
    const add = (accelerator: string, run: () => void) => {
      if (!accelerator) return;
      try {
        if (registerShortcut(who, accelerator, run)) this.shortcuts.push(accelerator);
      } catch {
        /* an accelerator Electron cannot parse is simply not registered */
      }
    };
    add(keys.pill, () => this.toggle());
    add(keys.voice, () => {
      this.setVisible(true);
      this.webContents?.send("pill.voice");
    });
  }

  installIpc(isApp: (event: IpcMainInvokeEvent) => boolean) {
    ipcMain.handle("pill.size", (event, value: unknown) => {
      if (!this.from(event) || !this.win || !this.anchor) return;
      const area = screen.getDisplayNearestPoint({ x: this.anchor.right - 1, y: this.anchor.top }).workArea;
      // The page keeps its list within half the screen; a window never grows past the work area.
      const asked = sizeSchema.parse(value);
      const size = { width: Math.min(asked.width, area.width), height: Math.min(asked.height, area.height) };
      // The bar stays where it is: what stands above it (the deck) grows the window upward.
      this.above = Math.min(asked.above ?? 0, size.height);
      const x = Math.max(area.x, Math.min(this.anchor.right - size.width, area.x + area.width - size.width));
      const y = Math.max(area.y, Math.min(this.anchor.top - this.above, area.y + area.height - size.height));
      this.win.setBounds({ x, y, width: size.width, height: size.height });
      // The room above the bar, for the page to dock the deck there or, without it, under the cards.
      return { room: this.anchor.top - area.y };
    });
    // Dragged by its page, as Codex's: a native drag region cannot work in a
    // window that lets clicks through everywhere else.
    ipcMain.handle("pill.drag", (event, value: unknown) => {
      if (!this.from(event) || !this.win) return;
      const d = dragSchema.parse(value);
      const b = this.win.getBounds();
      if (d.phase === "start") {
        this.drag = { x: d.x, y: d.y, left: b.x, top: b.y };
        return;
      }
      if (!this.drag) return;
      const area = screen.getDisplayNearestPoint({ x: Math.round(d.x), y: Math.round(d.y) }).workArea;
      // `|| 0`: Math.round gives -0 just left of a screen's edge, and setPosition(-0) throws.
      const x = Math.round(Math.max(area.x - b.width + 80, Math.min(this.drag.left + d.x - this.drag.x, area.x + area.width - 80))) || 0;
      const y = Math.round(Math.max(area.y, Math.min(this.drag.top + d.y - this.drag.y, area.y + area.height - 60))) || 0;
      this.win.setPosition(x, y);
      this.anchor = { right: x + b.width, top: y + this.above };
      if (d.phase === "end") {
        this.drag = undefined;
        this.save();
        // Moved, it has another room above: the page may dock the deck the other way.
        this.win.webContents.send("pill.room", this.anchor.top - area.y);
      }
    });
    // Real glass under the bar, the cards and their ×: the page names where.
    ipcMain.handle("pill.glassKind", (event) => (this.from(event) ? (loadGlass()?.kind() ?? null) : null));
    ipcMain.handle("pill.glass", (event, value: unknown) => {
      if (!this.from(event) || !this.win) return;
      // The page measures in its own pixels; the window places in points.
      const zoom = this.win.webContents.getZoomFactor();
      const surfaces = glassSchema.parse(value).map((g) => ({
        ...g,
        x: g.x * zoom,
        y: g.y * zoom,
        width: g.width * zoom,
        height: g.height * zoom,
        radius: g.radius * zoom,
      }));
      loadGlass()?.update(this.win.getNativeWindowHandle(), surfaces);
    });
    ipcMain.handle("pill.interactive", (event, on: unknown) => {
      if (!this.from(event)) return;
      this.win!.setIgnoreMouseEvents(!on, { forward: true });
    });
    // Typing in the pill (a new chat, «Prosegui»): it takes the keyboard, then gives it back.
    ipcMain.handle("pill.focus", (event, on: unknown) => {
      if (!this.from(event)) return;
      if (on && !refusedInBackground("the focus")) this.win!.focus();
      else if (!on) this.win!.blur();
    });
    ipcMain.handle("pill.open", (event, id: unknown) => {
      if (!this.from(event) || typeof id !== "string" || id.length > 64) return;
      this.hooks.open(id);
    });
    ipcMain.handle("pill.shortcuts", (event, value: unknown) => {
      if (!this.from(event) && !isApp(event)) return;
      this.register(shortcutsSchema.parse(value));
    });
    ipcMain.handle("pill.visible", (event, value: unknown) => {
      if (!this.from(event) && !isApp(event)) return;
      this.setVisible(value === true);
    });
  }

  close() {
    for (const accelerator of this.shortcuts) releaseShortcut(accelerator);
    this.shortcuts = [];
    if (this.win && !this.win.isDestroyed()) {
      try { loadGlass()?.release(this.win.getNativeWindowHandle()); }
      finally { this.win.destroy(); }
    }
  }
}
