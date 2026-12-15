import { checkWebPreferences, createBaseWindow } from "./check-shield";
import { BaseWindow, WebContentsView, type BaseWindowConstructorOptions } from "electron";
import { actor } from "./computer";
import { loadPage } from "./powers";
import { CURSOR_PAGE } from "./browser-cursor";
import type { CursorEvent } from "./browser-host";

/** A browser tab's surface, as far as the pointer needs it (shell-host.ts `Surface`). */
export interface PointerSurface {
  id: string;
  tabId?: string;
  window: BaseWindow;
  resting?: boolean;
}

/**
 * The pointer's page in a window of its own nobody sees, made as a tab's is (a `BaseWindow` holding
 * a transparent `WebContentsView`): the same page and motion as over the app window's panel
 * (browser-cursor.ts).
 */
class PointerPage {
  readonly window: BaseWindow;
  private view: WebContentsView;
  private ready: Promise<void>;
  private size = { width: 0, height: 0 };
  /** Shown by the page (the window stays on screen, unseen, once it has drawn). */
  shown = false;
  constructor(options: BaseWindowConstructorOptions, made: (window: BaseWindow) => void) {
    this.window = createBaseWindow({ show: false, frame: false, transparent: true, ...options });
    made(this.window);
    this.view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, javascript: true, ...checkWebPreferences() },
    });
    this.view.setBackgroundColor("#00000000");
    this.window.contentView.addChildView(this.view);
    const wc = this.view.webContents;
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-navigate", (event) => event.preventDefault());
    this.ready = loadPage(actor(), wc, `data:text/html;charset=utf-8,${encodeURIComponent(CURSOR_PAGE)}`, "own").then(
      () => {
        if (!this.window.isDestroyed()) this.window.showInactive();
      },
      () => {},
    );
  }
  place(origin: { x: number; y: number }, width: number, height: number) {
    if (this.window.isDestroyed()) return;
    if (width !== this.size.width || height !== this.size.height) {
      this.size = { width, height };
      this.window.setBounds({ ...origin, width, height });
      this.view.setBounds({ x: 0, y: 0, width, height });
    } else {
      const [x, y] = this.window.getPosition();
      if (x !== origin.x || y !== origin.y) this.window.setPosition(origin.x, origin.y);
    }
  }
  private run<T>(script: string): Promise<T | undefined> {
    return this.ready
      .then(() => (this.view.webContents.isDestroyed() ? undefined : (this.view.webContents.executeJavaScript(script, false) as Promise<T>)))
      .catch(() => undefined);
  }
  move(point: { x: number; y: number }, animate: boolean, wait: number): Promise<unknown> {
    this.shown = true;
    const arrived = this.run(`cursor.move(${point.x},${point.y},${animate})`);
    return wait > 0 ? Promise.race([arrived, new Promise((done) => setTimeout(done, wait))]) : Promise.resolve();
  }
  appear(point: { x: number; y: number }) {
    this.shown = true;
    void this.run(`cursor.appear(${point.x},${point.y})`);
  }
  hide(animate: boolean) {
    if (!this.shown) return;
    this.shown = false;
    void this.run(`cursor.hide(${animate})`);
  }
  /** The page's own pixels (transparent where it draws nothing), for a check's picture of the window. */
  capture() {
    return this.view.webContents.capturePage(undefined, { stayHidden: true });
  }
  destroy() {
    if (!this.view.webContents.isDestroyed()) this.view.webContents.close();
    if (!this.window.isDestroyed()) this.window.destroy();
  }
}

/**
 * The agent's pointer over a tab in the native shell (docs/shell.md, «Helper mode»; docs/browser.md,
 * «Cursore dell'agente e takeover»). The same transparent page as over the app window's panel
 * (browser-cursor.ts), with the same motion, in a window nobody sees the size of the tab's own
 * window; the shell hosts its layers in a layer of their own over the tab's page, placed with it
 * every frame (`surface.overlay`, surfaces.rs `pointer_id`): moved, scaled, cut, rounded and faded
 * with the page by the window server at the display's rate, under whatever floats over the page
 * (the floating chat, the menus), and taking no click: the shell gives its input to the page alone.
 * A page's captures (its screenshots, the deck's pictures) are of the page's own surface, never of
 * this window.
 *
 * One window for the shell, hosted where the tab the agent is on shows; a tab not shown keeps its
 * pointer's place here, and it is drawn there as soon as the shell shows the tab.
 */
export class ShellPointer {
  private page?: PointerPage;
  /** The surface its layers are hosted over, and the CAContext said for it. */
  private on?: { surface: string; tabId: string; context: number };
  /** The pointer each tab shows now, as the browser host last said. */
  private shown = new Map<string, CursorEvent>();
  private polling?: ReturnType<typeof setInterval>;
  constructor(
    private hooks: {
      surfaces(): Iterable<PointerSurface>;
      /** Tells the shell which layers to host over a surface's page (0: none). */
      say(id: string, contextId: number): void;
      contextId(handle: Buffer): number;
      /** Where the tabs' windows sit (the shell's window's top left). */
      origin(): { x: number; y: number } | undefined;
      /** The window's options and what they cannot say: nobody sees it, it takes no click. */
      options: BaseWindowConstructorOptions;
      made(window: BaseWindow): void;
    },
  ) {}

  /** The browser host moved, showed or hid the pointer; the tip's arrival, when it is drawn. */
  event(e: CursorEvent): Promise<unknown> | undefined {
    if (e.kind === "hide") {
      this.shown.delete(e.tabId);
      if (this.on?.tabId === e.tabId) this.page?.hide(e.animate);
      return undefined;
    }
    this.shown.set(e.tabId, e);
    const surface = this.surfaceOf(e.tabId);
    if (!surface) return undefined;
    const page = this.attach(surface);
    if (e.kind === "appear") {
      page.appear(e);
      return undefined;
    }
    return page.move(e, e.animate, e.animate ? 600 : 0);
  }

  /**
   * The surfaces changed (one opened, rested, woke, resized or closed): the pointer goes where its
   * tab shows. With no tab's surface left, its window and its watch go too (made again when a tab
   * shows the agent's page).
   */
  refresh() {
    const surfaces = [...this.hooks.surfaces()];
    const on = this.on && surfaces.find((s) => s.id === this.on!.surface);
    if (this.on && (!on || on.resting || on.window.isDestroyed() || on.tabId !== this.on.tabId)) this.detach();
    else if (on) this.size(on);
    if (!surfaces.some((s) => !s.window.isDestroyed())) return this.close();
    for (const [tabId, e] of this.shown) {
      if (this.on?.tabId === tabId) return;
      const surface = this.surfaceOf(tabId);
      if (!surface) continue;
      // Shown now: the pointer is where the agent left it, at once.
      void this.attach(surface).move(e, false, 0);
      return;
    }
  }

  /**
   * A check's picture of the shell's window asks each layer it places for its own pixels
   * (`surface.capture`): the pointer's are its page's, if it is hosted over that surface now.
   */
  async capture(surface: string) {
    if (!this.page || this.on?.surface !== surface) return null;
    return this.page.capture();
  }

  /** Its window and its watch go (the last tab's surface closed, or the helper quits). */
  close() {
    clearInterval(this.polling);
    this.polling = undefined;
    if (this.on) this.hooks.say(this.on.surface, 0);
    this.on = undefined;
    this.page?.destroy();
    this.page = undefined;
  }

  private surfaceOf(tabId: string) {
    for (const surface of this.hooks.surfaces()) if (surface.tabId === tabId && !surface.resting && !surface.window.isDestroyed()) return surface;
    return undefined;
  }

  private size(surface: PointerSurface) {
    const [width, height] = surface.window.getContentSize();
    this.page!.place(this.hooks.origin() ?? { x: 0, y: 0 }, Math.max(1, width!), Math.max(1, height!));
  }

  /** Over this surface's page from now on: the window sized as the tab's, its layers said to the shell. */
  private attach(surface: PointerSurface) {
    if (!this.page || this.page.window.isDestroyed()) this.page = new PointerPage(this.hooks.options, this.hooks.made);
    this.size(surface);
    if (this.on?.surface !== surface.id) {
      if (this.on) {
        this.hooks.say(this.on.surface, 0);
        // Not seen flying from one tab to another: it starts again where it is sent.
        this.page.hide(false);
      }
      this.on = { surface: surface.id, tabId: surface.tabId!, context: 0 };
      this.watch();
    }
    return this.page;
  }

  private detach() {
    if (!this.on) return;
    this.hooks.say(this.on.surface, 0);
    this.on = undefined;
    this.page?.hide(false);
    // Hosted nowhere: nothing to watch until it is again.
    clearInterval(this.polling);
    this.polling = undefined;
  }

  /** The window's layers (Chromium makes them once its page draws, and again if it must): said each time they change. */
  private watch() {
    if (this.polling) return;
    this.polling = setInterval(() => {
      const window = this.page?.window;
      if (!this.on || !window || window.isDestroyed() || !window.isVisible()) return;
      const context = this.hooks.contextId(window.getNativeWindowHandle());
      if (context && context !== this.on.context) {
        this.on.context = context;
        if (process.env.CADREGA_DECK_LOG) console.error(`cursor window ${context} ${JSON.stringify(window.getBounds())}`);
        this.hooks.say(this.on.surface, context);
      }
    }, 100);
  }
}
