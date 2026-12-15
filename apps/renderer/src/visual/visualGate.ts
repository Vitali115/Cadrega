import { Cell } from "@cadrega/client";
import { visualStyleSheet, visualThemeKey } from "@cadrega/contracts";
import { subscribeLocale, t } from "../i18n";
import { chooseLive, holds, HUNG_MS, LIVE_LIMIT, LOST_MS, pinned as pinnedList, unresponsive } from "./gateRules";

/**
 * When a visual block's page is live, and how tall it is. The timeline scrolls
 * over stills; a page turns live only where the reader stops, and never through
 * React: this module adds and removes the frames itself and sizes their boxes,
 * so a page going live, growing or going back to its still renders no
 * component, writes no Cell and touches no journal.
 *
 * - One IntersectionObserver for every block of the window, not one per turn row:
 *   a row here is a whole turn, mounted far beyond the view.
 * - Nothing happens while anything scrolls: the wheel, the scrollbar, the follow
 *   of a streaming turn. 150 ms after the last scroll the gate settles: the
 *   blocks in view go live, the three that show the most of themselves; the
 *   others go back to their still.
 * - While the view follows a streaming turn to its end, no page with a still
 *   turns live, even between two bursts of the stream: the stills look the same,
 *   and the turn's own growth keeps the scroll moving. A page without a still
 *   (nothing could measure it) has nothing else to show and goes live in view.
 * - A frame is sandboxed without allow-same-origin, so its document runs in a
 *   renderer process of its own (measured: a 1.5 s loop inside it lags the
 *   timeline by 2–5 ms). It is laid out at its own width and scaled to the
 *   column on the compositor.
 * - Its pages speak through the script the core puts in them (VISUAL_BOOTSTRAP
 *   in packages/core/src/canvas-show.ts), to this module alone:
 *   - size: the box follows the page's height as it changes. A block wholly
 *     above the view moves the scroll by as much, so what is read stays put.
 *   - interact: not taken (2026-11-17, review): any script may say it. A page the person
 *     used stays live (six at most) when the host sees the person use it: the press or key
 *     that woke it, or its frame taking the focus (the window's blur with the frame active)
 *     with the pointer over that frame (the host saw it enter the frame's element, and nothing
 *     since: not the pointer leaving it, a scroll, the window losing the focus) or a Tab just
 *     before. A focus with neither (a script's) pins nothing; one with them pins the page in
 *     the last place, behind every page in view (the third review, 2026-11-17: a script's
 *     focus may still come while the pointer rests there).
 *   - A frame that takes the focus with neither (a widget calling `input.focus()` as it loads,
 *     seen 2026-11-17 in the app: after each press on the composer) has it taken back at once:
 *     the element that had it gets it again, its selection as it was, so what the person types
 *     next goes where they were typing. Three such takings within a minute give that page up to
 *     its still, with «Questo widget prendeva la tastiera · Ricarica»; a press wakes it again.
 *     Not in an island of the native timeline, whose page never has the focus (`judgeFocus`).
 *   - busy: a page that holds its own thread stalls the timeline while it moves
 *     (measured: 33–42 ms frames while a page loops 300 ms of every 600, on wheel
 *     and scripted scroll alike; none at rest). A page busy in the last seconds (a long task,
 *     or more than 30 heights in a second) is held, its frame at opacity 0 over its still,
 *     from the first scroll until the gate settles, a stream followed included: at rest in
 *     view a busy page is shown live. Only that page: what a page says about itself affects
 *     only that page (the second review, 2026-11-17).
 *   - beat, lost, restored (2026-11-17): a page says it is alive every second and when a
 *     WebGL context of its own is taken away or given back. One that held its thread 5 s
 *     or more (it says so when it lets go: the others sharing its process only fell
 *     silent with it), one silent 15 s in view (a process hung or gone), or one that loses a
 *     context it does not get back within 2 s, is given up: its
 *     frame goes, its still comes back with «Questo widget non risponde · Ricarica», and a
 *     press loads it again. Never a dead rectangle. The clock starts again when the window's
 *     page becomes visible again and when the frame comes back into view: a time out of
 *     sight is no silence.
 * - A press or a key on a page that is not live (its still, its placeholder, its line)
 *   makes it live at once and keeps it (pinned), before every other page: the place it takes
 *   is freed first, then it is mounted. The press only wakes the page: it is not given to the
 *   page, which was not there when it was pressed.
 * - At most eight frames live at once (gateRules.ts `MAX_LIVE`): they share one renderer
 *   process, and Chromium takes away the oldest WebGL context past sixteen in a process.
 *   The gate is the one owner of its frames: `settle` alone mounts one, after unmounting
 *   what makes way for it, and its count is the frames there (`live`).
 */
export { BUSY_MS, LIVE_LIMIT, MAX_LIVE, PIN_LIMIT } from "./gateRules";
export const SETTLE_MS = 150;
/** The line over a page that stopped answering; a press on it loads the page again. */
export const stuckLine = () => t("widgets.visual.stuckLine");
/** The line over a page given up for taking the keyboard by itself. */
export const keyboardLine = () => t("widgets.visual.keyboardLine");
/** Takings of the focus with no sign of the person, within `TAKEN_MS`, that give a page up. */
const TAKINGS = 3,
  TAKEN_MS = 60_000;
/** A silence timer that fires this late was paused with the page: nothing is judged then. */
const PAUSED_MS = 1000;
/** A frame taking the focus this soon after a Tab was given it by the person's key. */
const TAB_MS = 1000;
const MIN_HEIGHT = 24,
  MAX_HEIGHT = 4000;
/** How long a loaded page may take to tell its height before it is shown. */
const UNSIZED_MS = 800;
/** How much of what is above a page still being drawn the view keeps. */
const ABOVE = 32;

/**
 * The furthest the timeline follows its end: never past the top of a page
 * still being drawn (VisualBlock marks it data-drawing). Its scripts run when
 * the agent's writing ends and often lay the page out again at once (+529 px on
 * a real Opus dashboard): followed, that growth carried what the reader was
 * looking at out of the view in a few frames. The page grows below instead,
 * and the view follows again once it is drawn.
 */
export function followLimit(scroller: HTMLElement) {
  const end = scroller.scrollHeight - scroller.clientHeight;
  const drawing = scroller.querySelector(".visual-block[data-drawing]");
  if (!drawing) return end;
  const top =
    scroller.scrollTop +
    drawing.getBoundingClientRect().top -
    scroller.getBoundingClientRect().top -
    ABOVE;
  return Math.min(end, Math.max(scroller.scrollTop, top));
}

/** An element of the page that had the focus, and its selection as it lost it. */
interface Holder {
  element: HTMLElement;
  start?: number | null;
  end?: number | null;
  direction?: "forward" | "backward" | "none" | null;
  range?: Range;
}

export interface VisualHost {
  /** The block's frame: a box of the page's ratio, holding the still. */
  element: HTMLElement;
  src: string;
  width: number;
  /** The page's height now: measured before it arrived, then as it tells it. */
  height: number;
  /** A canvas board has a fixed viewport, including when its content scrolls. */
  fixedViewport?: boolean;
  /** A still to show while the page is not live. */
  still: boolean;
  title: string;
  /** Its page has said something: it loaded, so a finished call may keep it. */
  spoke?: boolean;
  /** Its page has told its height: from then on the page sizes its box. */
  sized?: boolean;
  /** When its page last said anything (its beat included), on this page's clock. */
  heard?: number;
  /** When its page lost a WebGL context it has not been given back, and how many it has
   * lost and not had back (a page may have several canvases). */
  lost?: number;
  lostCount?: number;
  /** Given up: not answering, it waits for the person's press. */
  stuck?: boolean;
}

class Gate {
  private hosts = new Map<Element, VisualHost>();
  /** Blocks the observer reports in view; measured only when the gate settles. */
  private inView = new Set<VisualHost>();
  private live = new Map<VisualHost, HTMLIFrameElement>();
  /** The last long task each live page reported, on this page's clock. */
  private busy = new Map<VisualHost, number>();
  /** Pages the person used or woke, oldest first: they stay live. */
  private pinned: VisualHost[] = [];
  /** When each live page was last mounted, pressed or woken: the least recent goes first. */
  private used = new Map<VisualHost, number>();
  /** Each live page's silence: given up when it runs out (`HUNG_MS`, `LOST_MS`). */
  private silence = new Map<VisualHost, number>();
  /** Each live page's last height told this display frame, applied at the frame's start: at
   * most one a frame (a page may say a thousand), and how many it said in the last second. */
  private sizes = new Map<VisualHost, number>();
  private sizeFrame = 0;
  private sizeCounts = new Map<VisualHost, { since: number; count: number }>();
  /** Loaded frames waiting for their page's height before they are shown. */
  private unsized = new Map<HTMLIFrameElement, number>();
  /** Between the first scroll and the next settle. */
  private moving = false;
  private observer: IntersectionObserver | undefined;
  private resize: ResizeObserver | undefined;
  private lastScroll = 0;
  private timer = 0;
  private listening = false;
  /** The live frame the pointer is over (the host saw it enter), and when Tab was last pressed. */
  private pointed: HTMLIFrameElement | undefined;
  private tabbed = -Infinity;
  /** Pages pinned from their frame taking the focus, not a press or a key on them: in the last
   * place (`chooseLive`'s `weak`). */
  private weak = new Set<VisualHost>();
  /** Whether a frame taking the focus is judged (pinned, or the focus taken back): not in an
   * island of the native timeline, whose pages the shell pins from its own press or key alone
   * and whose page never has the focus (IslandSurface). */
  judgeFocus = true;
  /** The element of this page that has the focus (read as the listeners start, then from each
   * `focusin`), and the one a `focusout` just left with its selection: the field a frame took
   * the focus from. No history: the last word only, and nothing kept while the gate is quiet. */
  private holder: Holder | undefined;
  /** When each live page took the focus with no sign of the person, within the last minute. */
  private takings = new Map<VisualHost, number[]>();
  /** Why each stuck page was given up, so its line updates when the interface language changes. */
  private stuckKind = new Map<VisualHost, "stuck" | "keyboard">();
  private unsubLocale: (() => void) | undefined;
  /** Live pages at most; probes set 0 to measure the stills alone. */
  limit = LIVE_LIMIT;
  /** Tests and probes read the gate's state; nothing else depends on it. */
  stats = { mounts: 0, unmounts: 0, holds: 0, busy: 0, resizes: 0, pins: 0, woken: 0, stuck: 0, lost: 0, focus: 0, taken: 0 };

  add(host: VisualHost) {
    this.hosts.set(host.element, host);
    this.observe().observe(host.element);
    this.listen();
    // A press or a key on the still (or the placeholder, or the line of a page given up)
    // wakes this page; inside a live page the press is the page's and never reaches here.
    host.element.tabIndex = 0;
    host.element.addEventListener("pointerdown", () => {
      if (!this.live.has(host)) this.wake(host);
    });
    host.element.addEventListener("keydown", (event) => {
      if (event.target === host.element && (event.key === "Enter" || event.key === " ") && !this.live.has(host)) {
        event.preventDefault();
        this.wake(host);
      }
    });
  }
  remove(host: VisualHost) {
    this.hosts.delete(host.element);
    this.inView.delete(host);
    this.pinned = this.pinned.filter((h) => h !== host);
    this.weak.delete(host);
    this.takings.delete(host);
    this.stuckKind.delete(host);
    this.observer?.unobserve(host.element);
    this.unmount(host);
    if (!this.hosts.size) this.quiet();
  }
  /**
   * The call that streamed a page has ended: the block now has the stored page,
   * its stills and its measured height. A frame that drew the stream keeps
   * drawing it, so nothing reloads; one that got nothing (the page came from a
   * file) makes way for the stored page.
   */
  revise(
    host: VisualHost,
    next: { src: string; still: boolean; title: string; height?: number },
  ) {
    const frame = this.live.get(host);
    const moved = host.src !== next.src;
    Object.assign(host, { src: next.src, still: next.still, title: next.title });
    if (frame && moved && !host.spoke) {
      this.unmount(host);
      this.schedule();
    }
    // A page that told its height sizes its own box; otherwise the measure
    // does (a page reports when its thread is idle, maybe after the call ended).
    if (next.height !== undefined && !(this.live.has(host) && host.sized))
      this.resizeBox(host, next.height, this.live.get(host));
  }
  /** The person's theme, as the core puts it in every page (visualStyleSheet):
   * Cadrega's own until Settings' is read. Its key versions the pages' URLs. */
  private theme = visualStyleSheet();
  readonly themeKey = new Cell(visualThemeKey(this.theme));
  /**
   * A new palette, or the first: every live page takes it at once, without
   * reloading; a page that starts later takes it when it first speaks.
   */
  setTheme(sheet: string) {
    if (sheet === this.theme) return;
    this.theme = sheet;
    this.themeKey.set(visualThemeKey(sheet));
    for (const frame of this.live.values())
      frame.contentWindow?.postMessage({ cadregaTheme: sheet }, "*");
  }
  /** Live pages now, for probes. */
  get size() {
    return this.live.size;
  }
  get pins() {
    return this.pinned.length;
  }

  private observe() {
    return (this.observer ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const host = this.hosts.get(entry.target);
          if (!host) continue;
          if (entry.isIntersecting) {
            const back = !this.inView.has(host);
            this.inView.add(host);
            // Out of view its silence was not counted: from now on.
            if (back && this.live.has(host)) this.hearAfresh(host);
          } else this.inView.delete(host);
        }
        this.schedule();
      },
      { threshold: 0 },
    ));
  }
  private onScroll = () => {
    this.lastScroll = performance.now();
    // What moves under a resting pointer is no longer what it entered.
    this.pointed = undefined;
    if (!this.moving) {
      this.moving = true;
      this.holdIfBusy();
    }
    this.schedule();
  };
  /**
   * The person pressed or keyed a page that is not live: live now, before every other page,
   * and kept (pinned). A page given up loads again. `settle` frees its place first, the frame
   * last in its order going, then mounts it.
   */
  wake(host: VisualHost) {
    if (!this.hosts.has(host.element) || !host.src) return;
    this.stats.woken++;
    this.unstick(host);
    this.pin(host);
    // The person's own, from now on.
    this.weak.delete(host);
    this.settle([host]);
  }
  /** What a page says about itself. Only frames this gate made are heard. */
  private onMessage = (event: MessageEvent) => {
    const data = event.data;
    if (event.origin !== "null" || data?.cadregaVisual !== 1) return;
    for (const [host, frame] of this.live) {
      if (frame.contentWindow !== event.source) continue;
      // A page cached under an older palette takes the person's.
      if (data.type === "hello")
        frame.contentWindow?.postMessage({ cadregaTheme: this.theme }, "*");
      host.spoke = true;
      host.heard = performance.now();
      this.listenTo(host);
      if (data.type === "beat") return;
      // A page may have several canvases: its alarm stands until every context it lost is back.
      if (data.type === "lost") {
        host.lost ??= performance.now();
        host.lostCount = (host.lostCount ?? 0) + 1;
        this.stats.lost++;
        this.listenTo(host);
        return;
      }
      if (data.type === "restored") {
        host.lostCount = Math.max(0, (host.lostCount ?? 0) - 1);
        if (!host.lostCount) host.lost = undefined;
        this.listenTo(host);
        return;
      }
      if (data.type === "busy") {
        this.busy.set(host, performance.now());
        this.stats.busy++;
        // It held its thread long enough not to answer: given up (the others that fell silent
        // with it, sharing its process, speak again now).
        if (unresponsive({ inView: this.inView.has(host), heard: host.heard ?? 0, longest: Number(data.ms) || 0 }, performance.now())) {
          this.stick(host);
          return;
        }
        if (this.moving) this.holdIfBusy();
      } else if (data.type === "size" && Number.isFinite(data.height)) this.told(host, Number(data.height));
      // A page's own word that the person used it is not taken for pinning: any script may say
      // it. What the host sees is (`wake`, the frame taking the focus: `onBlur`).
      else if (data.type === "interact") return;
      // The pointer over a frame gives the chat no :hover: the block's corner
      // button shows by this instead.
      else if (data.type === "hover")
        host.element.parentElement?.toggleAttribute("data-hover", !!data.on);
      this.reveal(host, frame);
      return;
    }
  };
  private listen() {
    if (this.listening) return;
    this.listening = true;
    // Element scrolls do not bubble, but they pass the document while capturing.
    document.addEventListener("scroll", this.onScroll, {
      capture: true,
      passive: true,
    });
    document.addEventListener("wheel", this.onScroll, {
      capture: true,
      passive: true,
    });
    window.addEventListener("message", this.onMessage);
    window.addEventListener("blur", this.onBlur);
    document.addEventListener("keydown", this.onKey, { capture: true });
    document.addEventListener("visibilitychange", this.onVisible);
    document.addEventListener("focusin", this.onFocusIn, { capture: true });
    document.addEventListener("focusout", this.onFocusOut, { capture: true });
    this.unsubLocale = subscribeLocale(() => {
      for (const [host, kind] of this.stuckKind) {
        const shown = host.element.querySelector(".visual-stuck");
        if (shown) shown.textContent = kind === "keyboard" ? keyboardLine() : stuckLine();
      }
    });
    // A field already being written in when the first page came (the fourth review's F2).
    this.holder = this.holding(document.activeElement) ? { element: document.activeElement as HTMLElement } : undefined;
  }
  /**
   * The person pressed or typed into a live page: the window lost the focus to its frame,
   * with the pointer over that frame or a Tab just before. A page's own script may take the
   * focus too: with neither, the focus pins nothing.
   */
  private onBlur = () => {
    const active = document.activeElement;
    const tabbed = performance.now() - this.tabbed < TAB_MS;
    const pointed = this.pointed;
    // The window lost the focus: the pointer's entry is spent.
    this.pointed = undefined;
    this.stats.focus += Number([...this.live.values()].some((frame) => frame === active));
    if (!this.judgeFocus) return;
    for (const [host, frame] of this.live) {
      if (frame !== active) continue;
      if (frame === pointed || tabbed) {
        if (!this.pinned.includes(host)) this.weak.add(host);
        this.pin(host);
      } else this.takeBack(host, frame);
    }
  };
  /**
   * A frame took the focus by itself: the element that had it gets it back, its selection as
   * it was; the third time within a minute the page is given up to its still. Given back once
   * the browser has finished moving the focus into the frame (one task later): given back in
   * the blur itself, the page's own record said the composer's field while the browser went on
   * sending the keys to the frame (seen in the app, 2026-11-17: «pa» in the composer, «rola»
   * in the widget).
   */
  private takeBack(host: VisualHost, frame: HTMLIFrameElement) {
    this.stats.taken++;
    window.setTimeout(() => {
      // The person put the focus somewhere since: theirs.
      const now = document.activeElement;
      if (now && now !== frame && now !== document.body) return;
      // What the focus left for the frame (its `focusout`, whenever it came), or what had it.
      const held = this.holder;
      if (held && held.element !== frame && held.element.isConnected !== false) {
        held.element.focus({ preventScroll: true });
        const field = held.element as HTMLElement & Partial<HTMLInputElement>;
        if (held.start != null && held.end != null && typeof field.setSelectionRange === "function") field.setSelectionRange(held.start, held.end, held.direction ?? undefined);
        else if (held.range) {
          const selection = getSelection();
          selection?.removeAllRanges();
          selection?.addRange(held.range);
        }
      } else {
        // No element had it: the page's own, as before the frame took it.
        frame.blur?.();
        window.focus?.();
      }
    }, 0);
    const now = performance.now();
    const times = (this.takings.get(host) ?? []).filter((at) => now - at < TAKEN_MS);
    times.push(now);
    this.takings.set(host, times);
    if (times.length >= TAKINGS) this.stick(host, "keyboard");
  }
  /** An element of this page that may hold the focus: not the page itself, not a live frame. */
  private holding(element: Element | null | undefined): element is HTMLElement {
    return !!element && element !== document.body && typeof (element as HTMLElement).focus === "function" && ![...this.live.values()].some((frame) => frame === element);
  }
  /** The element that has the focus. */
  private onFocusIn = (event: FocusEvent) => {
    const target = event.target as Element | null;
    if (this.holding(target)) this.holder = { element: target };
  };
  /** The element the focus leaves, and its selection then (a field keeps its own; a text being
   * edited not): what a frame taking the focus next took it from. */
  private onFocusOut = (event: FocusEvent) => {
    const target = event.target as Element | null;
    if (!this.holding(target)) return;
    const held: Holder = { element: target };
    const field = target as HTMLElement & Partial<HTMLInputElement>;
    if (typeof field.selectionStart === "number") Object.assign(held, { start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection });
    else if (target.isContentEditable) {
      const selection = getSelection();
      if (selection?.rangeCount) held.range = selection.getRangeAt(0).cloneRange();
    }
    this.holder = held;
  };
  private onKey = (event: KeyboardEvent) => {
    if (event.key === "Tab") this.tabbed = performance.now();
  };
  /** The window's page visible again: every live page's silence counted from now. */
  private onVisible = () => {
    if (document.visibilityState !== "visible") return;
    for (const host of this.live.keys()) this.hearAfresh(host);
  };
  /**
   * A height a page told: applied at the next display frame, the last one told by then, so a
   * page that says a thousand resizes its box once a frame at most. One equal to the box's is
   * nothing; one past the widgets' maximum is clamped (`resizeBox`). A page that keeps telling
   * (more than 30 in a second) is busy as one holding its thread is: held itself, alone.
   */
  private told(host: VisualHost, height: number) {
    const now = performance.now();
    const seen = this.sizeCounts.get(host);
    const tally = seen && now - seen.since < 1000 ? seen : { since: now, count: 0 };
    tally.count++;
    this.sizeCounts.set(host, tally);
    if (tally.count > 30) {
      this.busy.set(host, now);
      if (this.moving) this.holdIfBusy();
    }
    this.sizes.set(host, height);
    if (this.sizeFrame) return;
    this.sizeFrame = requestAnimationFrame(() => {
      this.sizeFrame = 0;
      const told = [...this.sizes];
      this.sizes.clear();
      for (const [host, height] of told) {
        const frame = this.live.get(host);
        if (frame) this.fit(host, frame, height);
      }
    });
  }
  private quiet() {
    if (!this.listening) return;
    this.listening = false;
    document.removeEventListener("scroll", this.onScroll, { capture: true });
    document.removeEventListener("wheel", this.onScroll, { capture: true });
    window.removeEventListener("message", this.onMessage);
    window.removeEventListener("blur", this.onBlur);
    document.removeEventListener("keydown", this.onKey, { capture: true });
    document.removeEventListener("visibilitychange", this.onVisible);
    document.removeEventListener("focusin", this.onFocusIn, { capture: true });
    document.removeEventListener("focusout", this.onFocusOut, { capture: true });
    this.unsubLocale?.();
    this.unsubLocale = undefined;
    // Deaf until the next page comes: what had the focus is read again then.
    this.holder = undefined;
    clearTimeout(this.timer);
    this.timer = 0;
  }
  /** One timer, re-armed only when it fires early: scroll events cost nothing more. */
  private schedule() {
    if (this.timer) return;
    const wait = () => {
      const idle = performance.now() - this.lastScroll;
      if (idle < SETTLE_MS) {
        this.timer = window.setTimeout(wait, SETTLE_MS - idle + 1);
        return;
      }
      this.timer = 0;
      this.settle();
    };
    this.timer = window.setTimeout(wait, SETTLE_MS);
  }

  /** The one decision on which frames are live: what goes is unmounted before what comes is
   * mounted, so the count never passes the budget. `first`: what the person just woke. */
  private settle(first: VisualHost[] = []) {
    const following = this.following();
    // A tall page never shows much of its ratio: rank by the pixels on screen.
    const shown = (host: VisualHost) => {
      const r = host.element.getBoundingClientRect(),
        clip = host.element.closest(".chat-scroll")?.getBoundingClientRect();
      const top = Math.max(r.top, clip?.top ?? 0, 0),
        bottom = Math.min(r.bottom, clip?.bottom ?? innerHeight, innerHeight);
      return Math.max(0, bottom - top);
    };
    const { mount, unmount } = chooseLive({
      seen: [...this.inView].map((host) => ({ host, pixels: shown(host), still: host.still })),
      live: [...this.live.keys()],
      pinned: this.pinned,
      stuck: new Set([...this.hosts.values()].filter((h) => h.stuck)),
      used: this.used,
      following,
      limit: this.limit,
      first,
      weak: this.weak,
    });
    for (const host of unmount) this.unmount(host);
    for (const host of mount) this.mount(host);
    // Settled, nothing moves: a page held through the scroll comes back as it was, a stream
    // followed included (its next scroll holds it again, if it is still busy).
    this.moving = false;
    for (const host of this.live.keys())
      if (host.element.dataset.live === "held") host.element.dataset.live = "ready";
    if (following)
      // Asked again until the view lets go of the stream: a timer, no listener.
      this.timer = window.setTimeout(() => {
        this.timer = 0;
        this.schedule();
      }, SETTLE_MS);
  }

  /** A timeline with a block in view follows a streaming turn at its end:
   * the turn streams and the view is pinned to it (Transcript sets both). An
   * island of the native timeline is alone in its page, in no `.chat-scroll`:
   * never following, its page is live while the turn still runs (islands.rs). */
  private following() {
    for (const host of this.inView) {
      const scroller = host.element.closest<HTMLElement>(".chat-scroll");
      if (scroller?.dataset.following && scroller.hasAttribute("data-pinned"))
        return true;
    }
    return false;
  }

  /** Each live page busy of late is held while the view moves: that page alone. */
  private holdIfBusy() {
    const now = performance.now();
    for (const host of this.live.keys()) {
      const at = this.busy.get(host);
      if (at === undefined || !holds(this.moving, [at], now) || host.element.dataset.live === "held") continue;
      host.element.dataset.live = "held";
      this.stats.holds++;
    }
  }

  private pin(host: VisualHost) {
    this.used.set(host, performance.now());
    if (this.pinned.includes(host)) return;
    this.stats.pins++;
    // The oldest one goes back to the gate's ordinary rule.
    const { list, dropped } = pinnedList(this.pinned, host);
    this.pinned = list;
    if (dropped) this.weak.delete(dropped);
  }

  /** A live page heard as from now (the window visible again, the frame back in view): its
   * silence, and a lost context's grace, counted again. */
  private hearAfresh(host: VisualHost) {
    host.heard = performance.now();
    if (host.lost !== undefined) host.lost = performance.now();
    this.listenTo(host);
  }

  /** Counts a live page's silence from now, or what is left of a lost context's grace if
   * that comes first (a beat must not put it off): given up then, if still so. */
  private listenTo(host: VisualHost) {
    const wait = host.lost === undefined ? HUNG_MS : Math.max(0, LOST_MS - (performance.now() - host.lost));
    const due = performance.now() + wait + 50;
    clearTimeout(this.silence.get(host));
    this.silence.set(
      host,
      window.setTimeout(() => {
        const frame = this.live.get(host);
        if (!frame) return;
        // This page itself was paused (the window out of sight: the helper freezes its pages,
        // Chromium slows a hidden one's timers), and the frames with it: what it did not hear
        // meanwhile is no silence. Counted again from now.
        if (performance.now() - due > PAUSED_MS || document.visibilityState !== "visible") {
          // (A paused frame's lost contexts stay counted.)
          this.hearAfresh(host);
          return;
        }
        // The clock started when the frame went live: a page blocked before its first word is
        // as silent as one blocked later.
        if (unresponsive({ inView: this.inView.has(host), heard: host.heard ?? 0, lost: host.lost }, performance.now())) this.stick(host);
        // Out of view, or spoken since: counted again once it is back in view (the observer).
      }, wait + 50),
    );
  }

  /** A page that stopped answering (or took the keyboard by itself: `kind`): its frame goes, its
   * still (or placeholder) comes back with one line; a press on it loads it again (`wake`). */
  private stick(host: VisualHost, kind: "stuck" | "keyboard" = "stuck") {
    const text = kind === "keyboard" ? keyboardLine() : stuckLine();
    this.unmount(host);
    this.pinned = this.pinned.filter((h) => h !== host);
    this.weak.delete(host);
    this.takings.delete(host);
    this.stuckKind.set(host, kind);
    host.stuck = true;
    host.lost = undefined;
    host.lostCount = 0;
    this.stats.stuck++;
    host.element.dataset.stuck = "";
    const shown = host.element.querySelector(".visual-stuck");
    if (shown) shown.textContent = text;
    else {
      const line = document.createElement("button");
      line.type = "button";
      line.className = "visual-stuck";
      line.textContent = text;
      // A press reaches the block too (pointerdown); Return and Space on the button are its click.
      line.addEventListener("click", () => {
        if (!this.live.has(host)) this.wake(host);
      });
      host.element.appendChild(line);
    }
  }
  private unstick(host: VisualHost) {
    if (!host.stuck) return;
    host.stuck = false;
    this.stuckKind.delete(host);
    delete host.element.dataset.stuck;
    host.element.querySelector(".visual-stuck")?.remove();
  }

  /**
   * The box follows the page's height. A block that starts above the view
   * moves the scroll by as much, so what is read below it stays put; one in view
   * grows downward, as anything that opens does, and so does one under the
   * pointer, so a button just pressed stays under it. A row wholly above is the
   * virtualizer's to compensate, not this. A view at the timeline's end stays
   * at the end, in this frame: the timeline would put it back one frame later.
   * A page still being drawn is left to the timeline's glide instead, up to its
   * top (followLimit): set here, its growth moved the view in one frame.
   *
   * Out of view Chromium does not lay out a cross-origin frame, so a page that
   * changes there tells its height when it comes back to the edge of the view.
   */
  private fit(host: VisualHost, frame: HTMLIFrameElement, reported: number) {
    const first = !host.sized;
    host.sized = true;
    if (!host.fixedViewport) this.resizeBox(host, reported, frame);
    // The size message called reveal before this animation frame applied it.
    // A quiet page may never send another message before the 800 ms fallback.
    if (first) this.reveal(host, frame);
  }
  private resizeBox(
    host: VisualHost,
    reported: number,
    frame: HTMLIFrameElement | undefined,
  ) {
    const height = Math.max(
      MIN_HEIGHT,
      Math.min(MAX_HEIGHT, Math.ceil(reported)),
    );
    if (Math.abs(height - host.height) < 2) return;
    const box = host.element,
      scroller = box.closest<HTMLElement>(".chat-scroll"),
      row = box.closest<HTMLElement>("[data-index]");
    const scale = box.clientWidth > 0 ? box.clientWidth / host.width : 1;
    let compensate = false;
    const atEnd =
      !!scroller &&
      scroller.hasAttribute("data-pinned") &&
      scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 100;
    if (scroller) {
      const view = scroller.getBoundingClientRect().top + 0.5;
      compensate =
        box.getBoundingClientRect().top < view &&
        !box.matches(":hover") &&
        (!row || row.getBoundingClientRect().bottom > view);
    }
    const delta = (height - host.height) * scale;
    host.height = height;
    box.style.aspectRatio = `${host.width} / ${height}`;
    if (frame) frame.style.height = `${height}px`;
    if (compensate && scroller) scroller.scrollTop += delta;
    else if (atEnd && scroller && !box.closest("[data-drawing]"))
      scroller.scrollTop = scroller.scrollHeight;
    this.stats.resizes++;
  }

  private mount(host: VisualHost) {
    const frame = document.createElement("iframe");
    frame.className = "visual-live";
    // Scripts and forms, nothing else: no same origin, no popups, no top navigation.
    frame.setAttribute("sandbox", "allow-scripts allow-forms");
    if (!host.fixedViewport) frame.setAttribute("scrolling", "no");
    frame.setAttribute("tabindex", "0");
    frame.title = host.title;
    frame.style.width = `${host.width}px`;
    frame.style.height = `${host.height}px`;
    this.scale(host, frame);
    frame.addEventListener("load", () => this.reveal(host, frame), {
      once: true,
    });
    // The pointer over the frame, as the host sees it enter and leave the element: the
    // person's, for a focus the frame takes then (`onBlur`).
    frame.addEventListener("pointerenter", () => (this.pointed = frame));
    frame.addEventListener("pointerleave", () => {
      if (this.pointed === frame) this.pointed = undefined;
    });
    frame.src = host.src;
    // Transparent until it has drawn: embedding a new frame's surface before its
    // first frame makes the compositor wait for it (measured: two 33–42 ms frames
    // as a streamed block appeared while the view followed).
    host.element.dataset.live = "loading";
    host.element.appendChild(frame);
    this.live.set(host, frame);
    if (!this.used.has(host)) this.used.set(host, performance.now());
    host.heard = performance.now();
    host.lost = undefined;
    host.lostCount = 0;
    // Its silence is counted from now: a page that never says a word is given up as one that
    // stopped (`unresponsive`).
    this.listenTo(host);
    (this.resize ??= new ResizeObserver((entries) => {
      for (const entry of entries) {
        const host = this.hosts.get(entry.target);
        const frame = host && this.live.get(host);
        if (frame) this.scale(host, frame, entry.contentRect.width);
      }
    })).observe(host.element);
    this.stats.mounts++;
  }
  /** Two frames after the page told its height, its first paint at that size
   * is in: it fades in, over an equal still or over nothing. A frame resized
   * while shown makes the timeline wait for its paint at the new size
   * (measured: 26–83 ms frames as a 1267 px page landed whole at 96 px); while
   * transparent, it does not. A page that never tells its height is shown
   * once it would have (it reports within 600 ms of being idle). */
  private reveal(host: VisualHost, frame: HTMLIFrameElement, anyway = false) {
    if (host.element.dataset.live !== "loading") return;
    if (!host.sized && !host.fixedViewport && !anyway) {
      if (!this.unsized.has(frame))
        this.unsized.set(
          frame,
          window.setTimeout(() => this.reveal(host, frame, true), UNSIZED_MS),
        );
      return;
    }
    clearTimeout(this.unsized.get(frame));
    this.unsized.delete(frame);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (
          this.live.get(host) === frame &&
          host.element.dataset.live === "loading"
        )
          host.element.dataset.live = "ready";
      }),
    );
  }
  private unmount(host: VisualHost) {
    const frame = this.live.get(host);
    if (!frame) return;
    this.live.delete(host);
    this.busy.delete(host);
    this.used.delete(host);
    clearTimeout(this.silence.get(host));
    this.silence.delete(host);
    this.sizes.delete(host);
    this.sizeCounts.delete(host);
    clearTimeout(this.unsized.get(frame));
    this.unsized.delete(frame);
    if (this.pointed === frame) this.pointed = undefined;
    this.resize?.unobserve(host.element);
    frame.remove();
    // The box keeps the page's last height: going back to the still moves nothing.
    delete host.element.dataset.live;
    host.element.parentElement?.removeAttribute("data-hover");
    this.stats.unmounts++;
  }
  /** Laid out at its own width, drawn at the column's: a transform, never a reflow. */
  private scale(
    host: VisualHost,
    frame: HTMLIFrameElement,
    width = host.element.clientWidth,
  ) {
    const scale = width > 0 ? Math.min(1, width / host.width) : 1;
    frame.style.transform = scale === 1 ? "" : `scale(${scale})`;
  }
}

export const visualGate = new Gate();
// Probes read it from the page: how many pages are live, how many came and went.
(globalThis as { __cadregaVisualGate?: Gate }).__cadregaVisualGate =
  visualGate;
