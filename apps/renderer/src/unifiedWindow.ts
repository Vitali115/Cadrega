import { useEffect, useRef, useSyncExternalStore } from "react";
import type { Appearance, StyleDoc, WindowAppearance } from "@cadrega/contracts";
import {
  UNIFIED_BOUNDS_MAX,
  type UnifiedBounds,
  type UnifiedBridge,
  type UnifiedEmbeddedBridge,
  type UnifiedNavigateEvent,
  type UnifiedSelectionReport,
  type UnifiedSnapshot,
  type UnifiedTarget,
} from "../../../packages/contracts/src/unified-window";

/**
 * The page's side of the standalone desktop's ONE window on every paired Computer (Windows and
 * Linux, Wave 10; packages/contracts/src/unified-window.ts). Two pages read it:
 *
 * - the host page (`window.cadregaDesktop.unified`): the snapshot of every paired Computer, what
 *   the window shows, where the embedded view goes (`setBounds`) and the host's overlays over it
 *   (`setOverlay`, counted by token here so one overlay closing never uncovers another);
 * - an embedded Computer's page (`window.cadregaDesktop.embeddedComputer`): where to go
 *   (`onNavigate`, held here until the page's bootstrap has come) and what it shows
 *   (`reportSelection`);
 * - both, the host's look (Wave 10.1): the host says its theme, palette and style (`setLook`), an
 *   embedded page paints itself with them (`onLook`), never with its own Computer's.
 *
 * Neither exists on macOS (its native shell is the one window), in a window on one Computer
 * (`--computer=<key>`) nor in the web build: every reader here answers null / false / nothing
 * then, and no listener, observer or timer is made.
 */

type UnifiedDesktop = { unified?: UnifiedBridge; embeddedComputer?: UnifiedEmbeddedBridge };
const desktop = (): UnifiedDesktop | undefined =>
  typeof window === "undefined" ? undefined : (window as { cadregaDesktop?: UnifiedDesktop }).cadregaDesktop;

/**
 * `?embeddedComputer=1`, as the main process loads an embedded view (apps/desktop/unified-window.ts):
 * read as this module is first evaluated, before the transport tidies the address of its query
 * and token (packages/client httpTransport).
 */
const EMBEDDED_QUERY = typeof location === "undefined" ? false : new URLSearchParams(location.search).get("embeddedComputer") === "1";

/** The host page's bridge, in the standalone one window only. */
export function unifiedBridge(): UnifiedBridge | undefined {
  return desktop()?.unified ?? undefined;
}
/** An embedded Computer's bridge, inside its `WebContentsView` only. */
export function embeddedComputerBridge(): UnifiedEmbeddedBridge | undefined {
  return desktop()?.embeddedComputer ?? undefined;
}
/** This page is another Computer's, shown inside the one window: its own sidebar is the host's. */
export function isEmbeddedComputer(): boolean {
  return !!embeddedComputerBridge() || EMBEDDED_QUERY;
}

// ── The host page's snapshot ─────────────────────────────────────────────────────────────────

/**
 * One copy of the snapshot for the whole page: the sidebar, the Bots, the main pane and «Lavora in»
 * read the same one, through one subscription made when the first reader comes and dropped when
 * the last goes. Whatever comes last from the main process wins (its replies and its pushes leave
 * in order on one channel).
 */
export class UnifiedStore {
  private snap: UnifiedSnapshot | null = null;
  private readonly listeners = new Set<() => void>();
  private stop: (() => void) | undefined;
  private run = 0;
  constructor(readonly bridge: UnifiedBridge) {}
  readonly get = (): UnifiedSnapshot | null => this.snap;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.start();
    return () => {
      if (!this.listeners.delete(listener)) return;
      if (!this.listeners.size) this.halt();
    };
  };
  private start() {
    const run = ++this.run;
    this.stop = this.bridge.subscribe((snap) => this.set(snap));
    void this.bridge.snapshot().then(
      (snap) => run === this.run && this.set(snap),
      () => {},
    );
  }
  private halt() {
    this.run++;
    this.stop?.();
    this.stop = undefined;
  }
  set(snap: UnifiedSnapshot) {
    this.snap = snap;
    for (const listener of [...this.listeners]) listener();
  }
  /** Shows a target; the snapshot it answers is the page's at once. */
  select(target: UnifiedTarget): Promise<UnifiedSnapshot | null> {
    return this.bridge.select(target).then(
      (snap) => {
        this.set(snap);
        return snap;
      },
      () => null,
    );
  }
}

let shared: { bridge: UnifiedBridge; store: UnifiedStore } | undefined;
/** The page's one store, or null where there is no one window. */
export function unifiedStore(): UnifiedStore | null {
  const bridge = unifiedBridge();
  if (!bridge) return null;
  if (shared?.bridge !== bridge) shared = { bridge, store: new UnifiedStore(bridge) };
  return shared.store;
}

const NONE = () => null;
const NO_SUBSCRIPTION = () => () => {};
/** The snapshot of the one window, followed; null where there is none (macOS, web, a remote window). */
export function useUnifiedWindow(): UnifiedSnapshot | null {
  const store = unifiedStore();
  return useSyncExternalStore(store ? store.subscribe : NO_SUBSCRIPTION, store ? store.get : NONE, NONE);
}

/** The window lists other Computers: the one window, with at least one pairing. */
export function unifiedShowsOthers(snap: UnifiedSnapshot | null | undefined): snap is UnifiedSnapshot {
  return !!snap && snap.enabled && snap.computers.length > 0;
}
/** The Computer the window shows in place of this machine's pages, or null. */
export function shownPin(snap: UnifiedSnapshot | null | undefined): string | null {
  return snap?.enabled && snap.active.kind === "computer" ? snap.active.pin : null;
}

/**
 * Back to this machine's pages, when a Computer's are shown: what every local road of the host
 * calls first (a local chat or Bot, New Chat, Settings, Connect, Immagini), so the embedded view
 * hides at once and the local pane is on screen. Nothing where there is no one window.
 */
export function returnHere(): void {
  const store = unifiedStore();
  if (store && shownPin(store.get())) void store.select({ kind: "here" });
}

/** A target shown in this window (a row of another Computer, its «Apri qui»). */
export function showTarget(target: UnifiedTarget): Promise<UnifiedSnapshot | null> {
  return unifiedStore()?.select(target) ?? Promise.resolve(null);
}

/**
 * «Lavora in» in the one window (workWhere.ts `openComputer`): a paired Computer the snapshot lists
 * and may show is shown in this window, never in a second one; null when this page cannot (no one
 * window, the snapshot not read yet, a Computer it does not list or cannot show): the caller's door
 * then, as before.
 */
export function showComputerHere(pin: string): Promise<void> | null {
  const store = unifiedStore(),
    snap = store?.get();
  if (!store || !unifiedShowsOthers(snap) || !snap.computers.some((c) => c.pin === pin && c.readable)) return null;
  return store.select({ kind: "computer", pin }).then(() => undefined);
}
/** Whether «Lavora in» shows the paired Computers in this window. */
export function computersInWindow(): boolean {
  return unifiedShowsOthers(unifiedStore()?.get());
}

// ── Overlays over the embedded view ──────────────────────────────────────────────────────────

/**
 * The host's overlays, counted per token: the main process keeps one flag per token, so two
 * holders of one token (two menus of the same kind, a remount) close it only when the last lets go.
 */
export class OverlayCounter {
  private readonly counts = new Map<string, number>();
  constructor(private readonly send: (token: string, open: boolean) => void) {}
  /** Opens `token` (said once, on its first holder); the function returned lets go, once. */
  acquire(token: string): () => void {
    const held = this.counts.get(token) ?? 0;
    this.counts.set(token, held + 1);
    if (!held) this.send(token, true);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.counts.get(token) ?? 1) - 1;
      if (left > 0) return void this.counts.set(token, left);
      this.counts.delete(token);
      this.send(token, false);
    };
  }
  /** The tokens open now. */
  open(): string[] {
    return [...this.counts.keys()];
  }
}

let counter: { bridge: UnifiedBridge; counter: OverlayCounter } | undefined;
function overlayCounter(): OverlayCounter | null {
  const bridge = unifiedBridge();
  if (!bridge) return null;
  if (counter?.bridge !== bridge) counter = { bridge, counter: new OverlayCounter((token, open) => bridge.setOverlay(token, open)) };
  return counter.counter;
}

/**
 * An overlay of the host, open or not: while open, the embedded view is hidden (an Electron
 * `WebContentsView` paints over the page, so a menu or a modal under it would be cut). Let go on
 * close, on a token change and on unmount: the view is never left hidden by a gone overlay.
 */
export function useUnifiedOverlay(token: string, open: boolean): void {
  useEffect(() => {
    if (!open) return;
    return overlayCounter()?.acquire(token);
  }, [token, open]);
}

/** What counts as an overlay of the host page that may cross into the pane under the view. */
export const OVERLAY_SELECTOR = [
  "[data-cx-menu]",
  ".menu[role]",
  ".runtime-catalog",
  "dialog[open]",
  '[role="dialog"]',
  ".modal-backdrop",
  ".cb-backdrop",
].join(",");

export interface OverlayWatchEnv {
  /** Whether an overlay is in the page now. */
  present(): boolean;
  /** Calls `check` on every change of the page; answers the function that stops. */
  observe(check: () => void): () => void;
  frame(cb: () => void): number;
  cancelFrame(id: number): void;
}
/**
 * The page's overlays as they come and go, read once a frame at most: held as one token while any
 * is in the page. Answers the function that stops (letting the token go).
 */
export function watchOverlays(env: OverlayWatchEnv, acquire: () => () => void): () => void {
  let release: (() => void) | undefined,
    frame = 0;
  const check = () => {
    frame = 0;
    const present = env.present();
    if (present && !release) release = acquire();
    else if (!present && release) {
      release();
      release = undefined;
    }
  };
  const schedule = () => {
    if (!frame) frame = env.frame(check);
  };
  const stop = env.observe(schedule);
  check();
  return () => {
    stop();
    if (frame) env.cancelFrame(frame);
    frame = 0;
    release?.();
    release = undefined;
  };
}
/** The pane the embedded view covers: what is drawn inside it (a nudge, an app's ask) is under the view anyway. */
export const COVERED_PANE = ".cc-main";
/** Whether one of `found` is an overlay of the host over the view: anything outside the covered pane. */
export const overlayOutside = (found: Iterable<{ closest(selector: string): unknown }>) => {
  for (const el of found) if (!el.closest(COVERED_PANE)) return true;
  return false;
};
const domOverlayEnv = (): OverlayWatchEnv => ({
  present: () => overlayOutside(document.querySelectorAll(OVERLAY_SELECTOR)),
  observe: (check) => {
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open", "role"] });
    return () => observer.disconnect();
  },
  frame: (cb) => requestAnimationFrame(cb),
  cancelFrame: (id) => cancelAnimationFrame(id),
});
/**
 * Every menu, popover and dialog of the host while a Computer is shown (`active`): the explicit
 * flags (Settings, the palette) say theirs at once; this catches the rest (a row's menu, a
 * confirmation, a portal). Nothing is observed while this machine's pages are shown.
 */
export function useOverlayWatch(active: boolean): void {
  useEffect(() => {
    if (!active || typeof document === "undefined") return;
    const overlays = overlayCounter();
    if (!overlays) return;
    return watchOverlays(domOverlayEnv(), () => overlays.acquire("host-dom"));
  }, [active]);
}

// ── Where the embedded view goes ─────────────────────────────────────────────────────────────

/** A rectangle of the page as the main process reads it: rounded, finite, clamped to 0…UNIFIED_BOUNDS_MAX. */
export function toBounds(rect: { x: number; y: number; width: number; height: number }): UnifiedBounds | null {
  const values = [rect.x, rect.y, rect.width, rect.height];
  if (!values.every((v) => typeof v === "number" && Number.isFinite(v))) return null;
  const [x, y, width, height] = values.map((v) => Math.min(UNIFIED_BOUNDS_MAX, Math.max(0, Math.round(v)))) as [number, number, number, number];
  return { x, y, width, height };
}
const sameBounds = (a: UnifiedBounds | null, b: UnifiedBounds) => !!a && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export interface BoundsEnv {
  frame(cb: () => void): number;
  cancelFrame(id: number): void;
  /** Calls `wake` when the element or the window may have moved; answers the function that stops. */
  observe(el: Element, wake: () => void): () => void;
}
const domBoundsEnv = (): BoundsEnv => ({
  frame: (cb) => requestAnimationFrame(cb),
  cancelFrame: (id) => cancelAnimationFrame(id),
  observe: (el, wake) => {
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(wake);
    observer?.observe(el);
    // A move without a change of size (the sidebar's motion ending, the rail coming): after it.
    window.addEventListener("resize", wake);
    document.addEventListener("transitionend", wake, true);
    document.addEventListener("animationend", wake, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", wake);
      document.removeEventListener("transitionend", wake, true);
      document.removeEventListener("animationend", wake, true);
    };
  },
});

/**
 * Says where `el` is to the main process, once a frame at most and only when it changed (a sidebar
 * dragged is one message a frame, a window at rest none). Answers the function that stops; stopping
 * hides the view (a width of 0), so a pane gone never leaves the view where it was.
 */
export function reportBounds(el: Element, bridge: Pick<UnifiedBridge, "setBounds">, env: BoundsEnv = domBoundsEnv()): () => void {
  let last: UnifiedBounds | null = null,
    frame = 0,
    stopped = false;
  const measure = () => {
    frame = 0;
    if (stopped) return;
    const rect = el.getBoundingClientRect();
    const next = toBounds({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
    if (!next || sameBounds(last, next)) return;
    last = next;
    bridge.setBounds(next);
  };
  const wake = () => {
    if (!frame && !stopped) frame = env.frame(measure);
  };
  const stop = env.observe(el, wake);
  measure();
  return () => {
    stopped = true;
    stop();
    if (frame) env.cancelFrame(frame);
    frame = 0;
    if (last) bridge.setBounds({ x: 0, y: 0, width: 0, height: 0 });
  };
}

/** The embedded view placed over `el` while `active`; hidden when it is not. */
export function useUnifiedBounds(el: Element | null, active: boolean): void {
  useEffect(() => {
    const bridge = unifiedBridge();
    if (!active || !el || !bridge) return;
    return reportBounds(el, bridge);
  }, [el, active]);
}

// ── An embedded Computer's page ──────────────────────────────────────────────────────────────

/** What a navigation asks of the page, once it can act. */
export type EmbeddedStep = { kind: "chat"; id: string } | { kind: "bot"; id: string } | { kind: "new-chat" } | { kind: "new-bot" };

/** The step a navigation asks for, or null for one that asks nothing (a Computer chosen without a row). */
export function stepOf(nav: UnifiedNavigateEvent): EmbeddedStep | null {
  if (nav.action === "new-bot") return { kind: "new-bot" };
  if (nav.action === "new-chat") return { kind: "new-chat" };
  if (nav.action === "bot" || (nav.botId && nav.action !== "chat")) {
    const id = nav.botId ?? nav.chatId;
    return id ? { kind: "bot", id } : null;
  }
  const id = nav.chatId ?? nav.botId;
  return id ? { kind: "chat", id } : null;
}

/**
 * The navigations the host asks, held while the page cannot act yet (its bootstrap on its way): the
 * latest only, as the preload keeps them, done as soon as the page is ready.
 */
export class EmbeddedNavigator {
  private pending: EmbeddedStep | null = null;
  private ready = false;
  constructor(private readonly act: (step: EmbeddedStep) => void) {}
  hear(nav: UnifiedNavigateEvent) {
    const step = stepOf(nav);
    if (!step) return;
    if (this.ready) this.act(step);
    else this.pending = step;
  }
  setReady(ready: boolean) {
    this.ready = ready;
    if (!ready || !this.pending) return;
    const step = this.pending;
    this.pending = null;
    this.act(step);
  }
  /** The step held, for tests and checks. */
  held(): EmbeddedStep | null {
    return this.pending;
  }
}

const CHAT_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** What the page says it shows, as the main process reads it (a value that does not read is refused whole). */
export function selectionReport(selected: string, conversation: { title?: string; bot?: unknown } | undefined): UnifiedSelectionReport {
  const chatId = selected && CHAT_ID.test(selected) ? selected : null;
  const title = conversation?.title?.slice(0, 300);
  return { chatId, ...(chatId && conversation?.bot ? { isBot: true } : chatId ? { isBot: false } : {}), ...(chatId && title ? { title } : {}) };
}
/** Says the selection when it changed, never twice the same. */
export class SelectionReporter {
  private last = "";
  constructor(private readonly send: (sel: UnifiedSelectionReport) => void) {}
  report(sel: UnifiedSelectionReport) {
    const key = JSON.stringify(sel);
    if (key === this.last) return;
    this.last = key;
    this.send(sel);
  }
}

export interface EmbeddedActions {
  chat(id: string): void;
  bot(id: string): void;
  newChat(): void;
  newBot(): void;
}
/**
 * Inside an embedded Computer's page: listens once to the host's navigations (its first listener
 * tells the main process it may send the ones it kept) and acts once the page's bootstrap is there
 * (`ready`); says what the page shows each time it changes.
 */
export function useEmbeddedComputer(ready: boolean, actions: EmbeddedActions, selected: string, conversation: { title?: string; bot?: unknown } | undefined): void {
  const bridge = embeddedComputerBridge();
  const latest = useLatest(actions);
  const navigator = useOnce(() => (bridge ? new EmbeddedNavigator((step) => runStep(step, latest.current)) : null));
  const reporter = useOnce(() => (bridge ? new SelectionReporter((sel) => bridge.reportSelection(sel)) : null));
  useEffect(() => {
    if (!bridge || !navigator) return;
    return bridge.onNavigate((nav) => navigator.hear(nav));
  }, [bridge, navigator]);
  useEffect(() => navigator?.setReady(ready), [navigator, ready]);
  const report = reporter ? selectionReport(selected, conversation) : null;
  const reportKey = report ? JSON.stringify(report) : "";
  useEffect(() => {
    if (reporter && report) reporter.report(report);
    // `reportKey` is the report's value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reporter, reportKey]);
}
export function runStep(step: EmbeddedStep, actions: EmbeddedActions) {
  if (step.kind === "chat") actions.chat(step.id);
  else if (step.kind === "bot") actions.bot(step.id);
  else if (step.kind === "new-chat") actions.newChat();
  else actions.newBot();
}

// Small hooks without a dependency of their own.
function useLatest<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}
function useOnce<T>(make: () => T): T {
  const ref = useRef<{ value: T } | null>(null);
  if (!ref.current) ref.current = { value: make() };
  return ref.current.value;
}

// ── The host's look, on its embedded Computers' pages ────────────────────────────────────────

/**
 * The host window's look as its embedded pages take it (contracts unified-window.ts
 * `UnifiedLookPayload`, Wave 10.1): its light or dark, its palette, font and glass
 * (`windowAppearanceSchema`), its style. Said here as well, so this page reads it whether or not
 * the bridge of its build has the words yet (`setLook` and `onLook` are optional on both sides).
 */
export interface UnifiedLook {
  theme: "light" | "dark";
  appearance?: WindowAppearance | null;
  style?: StyleDoc | null;
}
type LookHostBridge = UnifiedBridge & { setLook?(look: UnifiedLook): void };
type LookEmbeddedBridge = UnifiedEmbeddedBridge & { onLook?(listener: (look: UnifiedLook) => void): () => void };

const glassOf = (g: { enabled: boolean; intensity: number }) => ({ enabled: g.enabled, intensity: g.intensity });
const chromeOf = (t: { preset: string; accent: string; surface: string; ink: string; contrast: number }) => ({
  preset: t.preset,
  accent: t.accent,
  surface: t.surface,
  ink: t.ink,
  contrast: t.contrast,
});
/**
 * What of this window's Settings › Appearance its embedded pages paint with: the keys of
 * `windowAppearanceSchema` alone, each object with its own keys alone (the main process reads it
 * strictly and refuses the whole of anything more). Never the theme's choice ("system"): the look
 * says the theme shown.
 */
export function windowAppearanceOf(a: Pick<Appearance, "language" | "sidebar" | "center" | "panels" | "menus" | "font" | "themes" | "timelineIcons">): WindowAppearance {
  return {
    language: a.language,
    sidebar: glassOf(a.sidebar),
    center: glassOf(a.center),
    panels: glassOf(a.panels),
    menus: glassOf(a.menus),
    font: a.font,
    themes: { dark: chromeOf(a.themes.dark), light: chromeOf(a.themes.light) },
    timelineIcons: a.timelineIcons,
  };
}

/** Says the look when it changed, never twice the same. */
export class LookSender {
  private last = "";
  constructor(private readonly send: (look: UnifiedLook) => void) {}
  say(look: UnifiedLook) {
    const key = JSON.stringify(look);
    if (key === this.last) return;
    this.last = key;
    this.send(look);
  }
}

/** A value the look is read from, followed (a `Cell` of the page's stores). */
export interface LookSource<T> {
  get(): T;
  subscribe(listener: () => void): () => void;
}
export interface LookSources {
  /** The theme on screen, "system" resolved (appearance.ts `AppearanceStore.theme`). */
  theme: LookSource<"light" | "dark">;
  /** Settings › Appearance (`AppearanceStore.state`). */
  appearance: LookSource<Appearance>;
  /** The style on the window, the one being edited included (styles/store.ts `StyleStore.active`). */
  style: LookSource<StyleDoc>;
}
export interface LookEnv {
  frame(cb: () => void): number;
  cancelFrame(id: number): void;
}
const domLookEnv = (): LookEnv => ({ frame: (cb) => requestAnimationFrame(cb), cancelFrame: (id) => cancelAnimationFrame(id) });

/**
 * The host page's look to its embedded pages: said at once, then once a frame at most when its
 * theme, appearance or style changes (a slider dragged is one message a frame), and never twice
 * the same. Nothing where the bridge has no `setLook`. Answers the function that stops.
 */
export function followHostLook(bridge: UnifiedBridge, sources: LookSources, env: LookEnv = domLookEnv()): () => void {
  const host = bridge as LookHostBridge;
  if (typeof host.setLook !== "function") return () => {};
  const sender = new LookSender((look) => host.setLook?.(look));
  let frame = 0;
  const say = () => {
    frame = 0;
    sender.say({ theme: sources.theme.get(), appearance: windowAppearanceOf(sources.appearance.get()), style: sources.style.get() });
  };
  const wake = () => {
    if (!frame) frame = env.frame(say);
  };
  const offs = [sources.theme.subscribe(wake), sources.appearance.subscribe(wake), sources.style.subscribe(wake)];
  say();
  return () => {
    for (const off of offs) off();
    if (frame) env.cancelFrame(frame);
    frame = 0;
  };
}

/**
 * When the host says its look again from the start: once the one window is on, and again each time
 * a Computer's view comes ready (a new page, after a reload or a crash, has heard nothing yet).
 * Null without the one window.
 */
export function lookRound(snap: UnifiedSnapshot | null | undefined): string | null {
  if (!snap?.enabled) return null;
  return snap.computers
    .filter((c) => c.viewState === "ready")
    .map((c) => c.pin)
    .join(" ");
}

/**
 * Inside an embedded Computer's page: the host's look as it comes (`apply`: surfaces/windowLook.ts
 * `thisWindowLook`), a look that does not say light or dark left out. Nothing where the bridge has
 * no `onLook`. Answers the function that stops.
 */
export function followEmbeddedLook(apply: (look: UnifiedLook) => void, bridge: UnifiedEmbeddedBridge | undefined = embeddedComputerBridge()): () => void {
  const embedded = bridge as LookEmbeddedBridge | undefined;
  if (!embedded || typeof embedded.onLook !== "function") return () => {};
  // Read as it comes, whatever the bridge's own word for it: the look is the main process's, checked again here.
  return embedded.onLook((said: unknown) => {
    const look = said as Partial<UnifiedLook> | null | undefined;
    if (look && (look.theme === "light" || look.theme === "dark")) apply({ theme: look.theme, appearance: look.appearance ?? null, style: look.style ?? null });
  });
}

/**
 * The classes an embedded Computer's page takes on its root (Windows and Linux): its view reaches
 * the window's top right, under the system's minimize, maximize and close (the host's Window
 * Controls Overlay, painted over every view of the window), which this page cannot measure
 * (`env(titlebar-area-*)` is the host page's alone): runtime.css keeps a fixed room for them. A
 * desktop that says its frame is the system's own ("native"), or macOS's: none.
 */
export function embeddedChromeClasses(desktop: { platform?: string; windowControls?: string } | undefined): string[] {
  if (!desktop) return [];
  const controls = desktop.windowControls ?? (!desktop.platform || desktop.platform === "darwin" ? "mac" : "overlay");
  return controls === "overlay" ? ["window-controls-overlay", "embedded-under-controls"] : [];
}
