import { t } from "../i18n";

/**
 * The visual gate's decisions, apart from the DOM (visualGate.ts applies them): which pages are
 * live, which go back to their still, what a busy page does, and when a page that stopped
 * answering is given up. Pure, so the rules are tested as rules (gateRules.test.ts).
 */

/** Pages live in view at rest, the ones showing most of themselves. */
export const LIVE_LIMIT = 3;
/** Pages the person used (or woke), kept live out of sight too. */
export const PIN_LIMIT = 6;
/**
 * Frames mounted at once, whatever their reason. The pages' frames share one renderer
 * process, and Chromium keeps at most 16 live WebGL contexts in a process (past that it
 * takes the oldest one's away, which a three.js page does not get back); a frame let go
 * keeps its contexts until its document is collected, so the budget leaves room for those.
 */
export const MAX_LIVE = 8;
/** How long a long task marks a page as busy. */
export const BUSY_MS = 3000;
/**
 * A long task this long, reported by the page itself once it ends, gives that page up: it did
 * not answer for as long. Its frame shares a renderer process (one main thread) with the other
 * pages' frames, which fall silent with it; only the page that held the thread says so.
 */
export const SILENT_MS = 5000;
/** Silent this long (no beat, no report: a page that never ends its task, or a process gone),
 * every page in view that is so is given up: the frames in that process are all stuck. */
export const HUNG_MS = 15000;
/** A WebGL context lost and not given back within this, the page is given up. */
export const LOST_MS = 2000;

export interface Seen<T> {
  host: T;
  /** Pixels of it on screen now. */
  pixels: number;
  /** It has a still (or a placeholder) to show while it is not live. */
  still: boolean;
}

/**
 * The pages to have live after the reader stopped. First what the person woke just now (a
 * press, a key: `first`), in view or not, then the person's pages in view (pinned): their
 * explicit choice comes before every other page. Then, in view, those without a still
 * (nothing else to show, a page being written), then the `limit` with a still that show the
 * most; while the view follows a stream, only those without a still. Then the person's pages
 * out of view, the most recently used first. A page given up (stuck) waits for the person's
 * press. Past `max`, the frames let go are the last in that order: the least recently used of
 * those not in view, then the smallest in view. A page pinned from a focus alone (`weak`) is
 * never among the person's pages in view: it is in the last place, wherever it is.
 */
export function chooseLive<T>(input: {
  seen: Seen<T>[];
  live: T[];
  pinned: T[];
  stuck: Set<T>;
  /** When each live page was last used: mounted, pressed, woken (later is larger). */
  used: Map<T, number>;
  following: boolean;
  limit?: number;
  max?: number;
  /** What the person woke just now. */
  first?: T[];
  /** Pinned from a focus alone, not a press or a key on the page: kept out of view, but in the
   * last place, giving way to every page in view. */
  weak?: Set<T>;
}): { mount: T[]; unmount: T[] } {
  const { seen, live, pinned, stuck, used, following, limit = LIVE_LIMIT, max = MAX_LIVE, first = [], weak = new Set<T>() } = input;
  const own = (h: T) => pinned.includes(h) && !weak.has(h);
  const visible = seen.filter((s) => s.pixels > 0 && !stuck.has(s.host));
  const bare = visible.filter((s) => !s.still).sort((a, b) => b.pixels - a.pixels);
  const ranked = following
    ? []
    : visible
        .filter((s) => s.still && !own(s.host))
        .sort((a, b) => b.pixels - a.pixels)
        .slice(0, limit);
  const inView = new Set(visible.map((s) => s.host));
  const keepPinned = pinned.filter((h) => !stuck.has(h) && (!following || live.includes(h)));
  const recent = (a: T, b: T) => (used.get(b) ?? 0) - (used.get(a) ?? 0);
  // In the order they are worth keeping.
  const order: T[] = [];
  const add = (h: T) => {
    if (!order.includes(h)) order.push(h);
  };
  first.forEach(add);
  keepPinned.filter((h) => inView.has(h) && !weak.has(h)).sort(recent).forEach(add);
  for (const s of [...bare, ...ranked]) add(s.host);
  // Last, the rest of the person's: out of view, or pinned from a focus alone.
  keepPinned.sort(recent).forEach(add);
  // While the view follows a stream, pages drawn from it that left the view and have a still
  // go back to it; those in view stay as they are (nothing flickers).
  if (following)
    for (const h of live)
      if (inView.has(h) && !stuck.has(h)) add(h);
  const wanted = order.slice(0, max);
  return {
    mount: wanted.filter((h) => !live.includes(h)),
    unmount: live.filter((h) => !wanted.includes(h)),
  };
}

/** A page the person used or woke goes on the pinned list; the oldest past the limit leaves it. */
export function pinned<T>(list: T[], host: T, limit = PIN_LIMIT): { list: T[]; dropped?: T } {
  const next = [...list.filter((h) => h !== host), host];
  return next.length > limit ? { list: next.slice(1), dropped: next[0] } : { list: next };
}

/**
 * Whether a live page is held over its still: only while the view moves, and only when that
 * page itself was busy in the last `BUSY_MS` (`busyAt`: its own reports). What a page says
 * about itself affects only that page. At rest a busy page in view is shown live.
 */
export function holds(moving: boolean, busyAt: number[], now: number) {
  return moving && busyAt.some((at) => now - at <= BUSY_MS);
}

/**
 * Whether a live page has stopped answering: it reported a long task of `SILENT_MS` or more
 * (it held its thread that long), or, in view (out
 * of view Chromium may slow a cross-origin frame's timers), nothing came from it for `HUNG_MS`
 * from the moment it went live (its thread never let go, even before its first word; its
 * process went), or a WebGL context it lost was not given back
 * within `LOST_MS`. Silence alone for less is not enough: a page sharing its process with one
 * that holds the thread falls silent too, and speaks again when that one lets go.
 */
export function unresponsive(page: { inView: boolean; heard: number; lost?: number; longest?: number }, now: number) {
  if ((page.longest ?? 0) >= SILENT_MS) return true;
  if (!page.inView) return false;
  return now - page.heard >= HUNG_MS || (page.lost !== undefined && now - page.lost >= LOST_MS);
}

/** What a block shows when its page is not live: its still, else a calm placeholder with its title. */
export function face(block: { live: boolean; still: boolean; stuck: boolean }) {
  return {
    page: block.live,
    still: !block.live && block.still,
    placeholder: !block.live && !block.still,
    line: block.stuck ? t("widgets.visual.stuckLine") : undefined,
  };
}
