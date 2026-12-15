/**
 * Activity's clock: the one timer behind its times («4m 12s», «waiting for you · 3m», «ended
 * 18m ago»). Each time says when its words become others (`activityTime(...).next`); the clock
 * sleeps until the earliest of those among the rows in sight, wakes once, and the rows say their
 * new words. Nothing runs while no row in sight would change, while the page is hidden, or
 * outside Activity: the clock lives with Activity's list and ends with it (docs/sidebar.md).
 */

/** Where the clock reads the time and keeps its timer: the page's, or a test's. */
export interface ClockEnv {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  hidden: () => boolean;
  /** Calls `fn` whenever the page comes back (`whenBack`); answers its stop. */
  back: (fn: () => void) => () => void;
}

/** A browser's timer cannot sleep longer than this (2^31 − 1 ms); the clock wakes and sleeps again. */
export const LONGEST = 2_147_483_647;
/** A timer is late, never early; this keeps a wake from landing a hair before its instant. */
export const SLACK = 1;

const pageEnv = (): ClockEnv => ({
  now: () => Date.now(),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
  hidden: () => document.visibilityState === "hidden",
  back: whenBack,
});

/**
 * Calls `fn` at each event a page gets when the Mac wakes or the window comes back to the person:
 * shown again, focused, back on the network, shown from the page cache. A timer counts on a clock
 * that stops while the Mac sleeps, so whoever waits for a moment looks again then. Answers its stop.
 */
export function whenBack(fn: () => void): () => void {
  const onWindow = ["focus", "online", "pageshow"] as const;
  document.addEventListener("visibilitychange", fn);
  for (const type of onWindow) window.addEventListener(type, fn);
  return () => {
    document.removeEventListener("visibilitychange", fn);
    for (const type of onWindow) window.removeEventListener(type, fn);
  };
}

/**
 * One timer for a moment, that does not trust the timer alone: armed to `at` (capped at the
 * longest a browser waits), and checked again whenever the page comes back (`whenBack`), when it
 * fires at once if `at` has passed meanwhile. `at` null: nothing armed. Answers its stop.
 */
export function wakeAt(at: number | null, fire: () => void, env: Pick<ClockEnv, "now" | "setTimeout" | "clearTimeout" | "back"> = pageEnv()): () => void {
  if (at === null) return () => {};
  const timer = env.setTimeout(fire, Math.min(LONGEST, Math.max(0, at - env.now()) + SLACK));
  const off = env.back(() => {
    if (env.now() >= at) fire();
  });
  return () => {
    env.clearTimeout(timer);
    off();
  };
}

export class ActivityClock {
  private nextOf = new Map<Element, number>();
  private inSight = new Set<Element>();
  private listeners = new Set<() => void>();
  private timer: unknown = null;
  private sight: IntersectionObserver | null = null;
  /** Stops looking again when the page comes back. */
  private offBack: (() => void) | null = null;
  now: number;

  constructor(private env: ClockEnv = pageEnv()) {
    this.now = env.now();
    // Back from a sleep or another Space: a wake that the timer counted late is looked at again now.
    this.offBack = env.back(() => this.schedule());
  }

  /** Watches which rows are in sight inside `root` (the sidebar's scroller) and the page's visibility. */
  attach(root: Element | null) {
    this.sight = new IntersectionObserver(
      (entries) => {
        for (const e of entries) e.isIntersecting ? this.inSight.add(e.target) : this.inSight.delete(e.target);
        this.schedule();
      },
      { root },
    );
    for (const el of this.nextOf.keys()) this.sight.observe(el);
  }

  /** A row's time, and the moment its words change. */
  track(el: Element, next: number) {
    if (!this.nextOf.has(el)) this.sight?.observe(el);
    this.nextOf.set(el, next);
    this.schedule();
  }

  untrack(el: Element) {
    this.nextOf.delete(el);
    this.inSight.delete(el);
    this.sight?.unobserve(el);
    this.schedule();
  }

  /** For tests and for rows the page knows are in sight without an observer. */
  setInSight(el: Element, seen: boolean) {
    seen ? this.inSight.add(el) : this.inSight.delete(el);
    this.schedule();
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  snapshot = () => this.now;

  /** Whether a wake is set: false whenever no row in sight would change, or the page is hidden. */
  get sleeping() {
    return this.timer !== null;
  }

  private schedule() {
    if (this.timer !== null) this.env.clearTimeout(this.timer);
    this.timer = null;
    if (this.env.hidden()) return;
    let soonest = Infinity;
    for (const el of this.inSight) soonest = Math.min(soonest, this.nextOf.get(el) ?? Infinity);
    if (!Number.isFinite(soonest)) return;
    const wait = Math.min(LONGEST, Math.max(0, Math.ceil(soonest - this.env.now())) + SLACK);
    this.timer = this.env.setTimeout(() => {
      this.timer = null;
      this.now = this.env.now();
      this.listeners.forEach((fn) => fn());
      this.schedule();
    }, wait);
  }

  dispose() {
    if (this.timer !== null) this.env.clearTimeout(this.timer);
    this.timer = null;
    this.sight?.disconnect();
    this.sight = null;
    this.offBack?.();
    this.offBack = null;
    this.nextOf.clear();
    this.inSight.clear();
    this.listeners.clear();
  }
}
