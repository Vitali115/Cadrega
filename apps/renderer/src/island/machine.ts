import { PRIORITY, type Activity, type IslandMode } from "./types";

/** How long an alert keeps the island open when it does not say. */
export const DEFAULT_ALERT_MS = 4000;
/** When more alerts wait, each gets at most this long. */
export const QUEUED_ALERT_MS = 2600;
/** How long an arrival stays in front, compact, when it does not say. */
export const DEFAULT_PEEK_MS = 2600;
/** When others wait their turn in front, each gets at most this long. */
export const QUEUED_PEEK_MS = 1100;
/**
 * In a burst, how many peeks take their turn in front (the one showing
 * included); the others wait quietly in the queue (the dot, the «+N», the
 * pager). Twenty notices do not keep the pill turning for a minute.
 */
export const MAX_WAITING_PEEKS = 3;
/** After the pointer leaves an alert whose time ran out, it stays this much longer. */
export const RELEASE_GRACE_MS = 1200;

/**
 * Why the island is open: the person opened it, or an alert popped it open
 * (and will close it again by itself).
 */
export type ExpandedBy = "user" | "alert" | null;

export interface IslandState {
  mode: IslandMode;
  /** The ranked activities, as the queue last gave them. */
  activities: readonly Activity[];
  /** The activity in the main body. */
  focusId: string | null;
  /** The person chose what to look at (the second bubble, the pager): kept until it leaves or the island closes. */
  pinnedId: string | null;
  expandedBy: ExpandedBy;
  /** When the alert showing now gives the island back. */
  alertUntil: number | null;
  /** Alerts waiting for their turn, in order. */
  pendingAlerts: readonly string[];
  /** The newest `alertSeq` already seen: what is newer is a new alert. */
  alertWatermark: number;
  /** The pointer (or focus) is on the island: alerts hold still. */
  held: boolean;
  heldAt?: number;
  /**
   * A menu or a modal confirmation is open under the island: it makes way. Arrivals only peek
   * (the card never opens by itself), and an open card goes back to its pill.
   */
  quiet: boolean;
}

export type IslandEvent =
  | { type: "sync"; activities: readonly Activity[]; now: number }
  | { type: "expand"; id?: string; now: number }
  | { type: "collapse"; now: number }
  | { type: "toggle"; id?: string; now: number }
  | { type: "focus"; id: string; now: number }
  | { type: "tick"; now: number }
  | { type: "hold"; now?: number }
  | { type: "release"; now: number }
  | { type: "quiet"; on: boolean; now: number };

export function initialIslandState(): IslandState {
  return {
    mode: "hidden",
    activities: [],
    focusId: null,
    pinnedId: null,
    expandedBy: null,
    alertUntil: null,
    pendingAlerts: [],
    alertWatermark: 0,
    held: false,
    quiet: false,
  };
}

const find = (s: IslandState, id: string | null) => (id ? s.activities.find((a) => a.id === id) : undefined);

/** An arrival that brings the pill to the front instead of opening the card. */
export function isPeek(a: Activity) {
  return typeof a.alert === "object" && a.alert.mode === "peek";
}

/** A call is in front: what else arrives only peeks, the call's card is never covered by another. */
const callInFront = (s: IslandState) => s.activities[0]?.kind === "call";

/** How an alert shows itself now: a peek, or the card. */
function peeks(s: IslandState, a: Activity) {
  return !!a.presentation || isPeek(a) || s.quiet || (a.kind !== "call" && callInFront(s));
}

function alertMs(a: Activity, peek = isPeek(a)) {
  const own = typeof a.alert === "object" ? a.alert.ms : undefined;
  return own ?? (peek ? DEFAULT_PEEK_MS : DEFAULT_ALERT_MS);
}

const restMode = (a: Activity): IslandMode => (a.rest === "minimal" ? "minimal" : "compact");

/** The island at rest: the pinned activity or the first one, compact or minimal as it rests. */
function rest(s: IslandState): IslandState {
  const preferred = find(s, s.pinnedId) ?? s.activities[0];
  // A resting mark yields the capsule even to a timed notice without an arrival peek.
  const behindMark = preferred?.rest === "minimal" ? s.activities.find(a => a.presentation && !a.persistent) : undefined;
  const held = s.held ? find(s, s.pinnedId ?? s.focusId) : undefined;
  const main = held ?? behindMark ?? preferred;
  if (!main)
    return { ...s, mode: "hidden", focusId: null, pinnedId: null, expandedBy: null, alertUntil: null, pendingAlerts: [] };
  return { ...s, mode: restMode(main), focusId: main.id, expandedBy: null, alertUntil: null };
}

/** Switching away from a timed occurrence puts its unspent turn back in the queue. */
function waitingAfterFocus(s: IslandState, target: string, pending = s.pendingAlerts): string[] {
  const waiting = pending.filter(id => id !== target);
  const current = find(s, s.focusId);
  if (current?.presentation && !current.persistent && current.id !== target && !waiting.includes(current.id))
    waiting.push(current.id);
  return waiting;
}

/** Opens the island on the next waiting alert, if any is still there; otherwise rests. */
function nextAlert(s: IslandState, now: number, take?: string): IslandState {
  const pending = s.pendingAlerts.filter((id) => find(s, id));
  const id = take ?? pending[0];
  if (!id) return rest({ ...s, pendingAlerts: [] });
  const a = find(s, id)!;
  const more = pending.length > 1;
  const peek = peeks(s, a);
  const ms = alertMs(a, peek);
  const duration = more && !a.presentation ? Math.min(ms, peek ? QUEUED_PEEK_MS : QUEUED_ALERT_MS) : ms;
  return {
    ...s,
    mode: peek ? "compact" : "expanded",
    focusId: id,
    expandedBy: "alert",
    // A timed notification leaves via the queue's visible-time clock, including after preemption.
    alertUntil: a.presentation && !a.persistent ? null : (s.heldAt ?? now) + duration,
    pendingAlerts: waitingAfterFocus(s, id, pending),
  };
}

/** Whether an arrival should get a turn in front. A user-opened card defers queued peeks. */
function queueArrival(s: IslandState, candidate: Activity): boolean {
  // An alert is showing: the new one waits its turn.
  if (s.expandedBy === "alert") return true;
  const peek = peeks(s, candidate);
  if (s.mode !== "expanded") {
    // Over a call only what wants a look comes to the front; news waits in the dot.
    if (peek && callInFront(s) && candidate.kind !== "call") return candidate.priority >= PRIORITY.attention;
    // At rest a peek always comes forward, briefly: it is small.
    if (peek) return true;
    // A card that opens by itself: only when nothing higher is in front, or when it blocks.
    const main = find(s, s.focusId);
    return !main || candidate.priority >= main.priority || candidate.priority >= PRIORITY.blocking;
  }
  // The person is reading a card: peeks wait quietly (the pager shows them); only
  // something blocking, and as important, takes it.
  if (peek) return candidate.id !== s.focusId;
  const open = find(s, s.focusId);
  return candidate.priority >= PRIORITY.blocking && (!open || candidate.priority >= open.priority);
}

/** Keep every notification. The legacy burst cap applies only to other compact activities. */
function capPeeks(ids: string[], s: IslandState): string[] {
  let count = 0;
  return ids.filter((id) => {
    const a = find(s, id);
    if (!a || a.presentation || !peeks(s, a)) return true;
    return ++count <= MAX_WAITING_PEEKS;
  });
}

/**
 * The island's state machine. Pure: the host feeds it the queue's ranked
 * activities (`sync`), the person's gestures, the clock (`tick`), and draws
 * what `islandView` derives from the state.
 *
 *   hidden ──sync(≥1)──▶ compact | minimal ──expand/toggle──▶ expanded(user)
 *      ▲                    ▲   │ new alert                    │ collapse / Escape / outside
 *      └──sync(0)───────────┤   ▼                              ▼
 *                           └── alert: peek (the pill in front) or open (the card)
 *                                 ──tick past alertUntil──▶ next alert | rest
 */
export function islandReducer(s: IslandState, e: IslandEvent): IslandState {
  switch (e.type) {
    case "sync": {
      const next: IslandState = { ...s, activities: e.activities };
      if (!e.activities.length) return rest({ ...next, pinnedId: null, pendingAlerts: [] });
      if (next.pinnedId && !find(next, next.pinnedId)) next.pinnedId = null;
      // New alerts: whatever alerted after the watermark (ranked, as the queue gives them).
      const fresh = e.activities.filter((a) => a.alertSeq !== null && a.alertSeq > s.alertWatermark);
      if (fresh.length) next.alertWatermark = Math.max(s.alertWatermark, ...fresh.map((a) => a.alertSeq!));
      const focus = find(next, next.focusId);
      const showingAlert = next.expandedBy === "alert" && !!focus && focus.alert !== false;
      const reading = next.expandedBy === "user" && !!focus;
      const waiting = new Set(next.pendingAlerts.filter(id => {
        const a = find(next, id);
        return a?.alert || (a?.presentation && !a.persistent);
      }));
      for (const a of fresh) {
        // The card showing alerted again (a call that changed state): its time starts again.
        if (showingAlert && a.id === next.focusId) {
          if (!a.presentation || a.persistent) next.alertUntil = (next.heldAt ?? e.now) + alertMs(a, next.mode !== "expanded");
        } else if (a.alert && queueArrival(next, a)) {
          waiting.add(a.id);
        }
        // Otherwise it waits in the queue quietly: the second dot, the count, the pager.
      }
      next.pendingAlerts = capPeeks(
        e.activities.filter((a) => waiting.has(a.id)).map((a) => a.id),
        next,
      );
      // An alert showing finishes its time; the others wait their turn. A peek in a burst gives way sooner.
      if (showingAlert) {
        if (!focus.presentation && next.mode !== "expanded" && next.pendingAlerts.length && next.alertUntil !== null)
          next.alertUntil = Math.min(next.alertUntil, e.now + QUEUED_PEEK_MS);
        return next;
      }
      if (reading) {
        const interrupt = next.pendingAlerts.find(id => !peeks(next, find(next, id)!));
        return interrupt && !next.held ? nextAlert(next, e.now, interrupt) : next;
      }
      if (next.pendingAlerts.length && !next.held) return nextAlert(next, e.now);
      return rest(next);
    }
    case "expand": {
      const target = find(s, e.id ?? null) ?? find(s, s.focusId) ?? s.activities[0];
      if (!target) return s;
      return {
        ...s,
        mode: "expanded",
        focusId: target.id,
        pinnedId: e.id ? target.id : s.pinnedId,
        expandedBy: "user",
        alertUntil: null,
        pendingAlerts: waitingAfterFocus(s, target.id),
      };
    }
    case "collapse": {
      if (s.mode !== "expanded") return s;
      return nextAlert({ ...s, pinnedId: null }, e.now);
    }
    case "toggle": {
      if (s.mode === "expanded" && (!e.id || e.id === s.focusId)) return islandReducer(s, { type: "collapse", now: e.now });
      return islandReducer(s, { type: "expand", id: e.id, now: e.now });
    }
    case "focus": {
      if (!find(s, e.id)) return s;
      if (s.mode === "expanded") return islandReducer(s, { type: "expand", id: e.id, now: e.now });
      return rest({ ...s, pinnedId: e.id });
    }
    case "tick": {
      if (s.expandedBy !== "alert" || s.alertUntil === null || e.now < s.alertUntil || s.held) return s;
      return nextAlert(s, e.now);
    }
    case "quiet": {
      if (s.quiet === e.on) return s;
      const next = { ...s, quiet: e.on };
      // Making way: an open card goes back to its pill; what waits to show only peeks from now.
      if (e.on && next.mode === "expanded") return rest({ ...next, pinnedId: null });
      return next;
    }
    case "hold":
      return s.held ? s : { ...s, held: true, heldAt: e.now };
    case "release": {
      if (!s.held) return s;
      const next = { ...s, held: false, heldAt: undefined };
      if (s.heldAt !== undefined && find(s, s.focusId)?.presentation && next.alertUntil !== null) next.alertUntil += Math.max(0, e.now - s.heldAt);
      else if (next.expandedBy === "alert" && next.alertUntil !== null && next.alertUntil < e.now + RELEASE_GRACE_MS)
        next.alertUntil = e.now + RELEASE_GRACE_MS;
      // An alert that arrived while held gets its turn now.
      if (next.expandedBy !== "alert" && next.mode !== "expanded" && next.pendingAlerts.length) return nextAlert(next, e.now);
      return next;
    }
  }
}

/** When the machine next needs a `tick`, or null. */
export function nextWake(s: IslandState): number | null {
  return s.expandedBy === "alert" && !s.held ? s.alertUntil : null;
}

export interface IslandView {
  mode: IslandMode;
  main: Activity | null;
  /** The second activity, as a dot beside the main one (compact or minimal only). */
  secondary: Activity | null;
  /** Blocking requests already at rest. Waiting arrivals still have their compact turn ahead. */
  restingCount: number;
  /** Activities not on screen. */
  more: number;
  /** The main activity's place in the ranked list, and the list's length (the expanded card's pager). */
  index: number;
  total: number;
}

export function islandView(s: IslandState): IslandView {
  const main = find(s, s.focusId) ?? null;
  const total = s.activities.length;
  const restingCount = s.activities.filter(a =>
    a.presentation?.severity === "block" && !s.pendingAlerts.includes(a.id) &&
    !(a.id === s.focusId && s.expandedBy === "alert")
  ).length;
  if (!main || s.quiet || s.mode === "hidden") return { mode: "hidden", main: null, secondary: null, restingCount, more: 0, index: 0, total };
  const index = s.activities.indexOf(main);
  const secondary = s.mode === "expanded" ? null : (s.activities.find((a) => a !== main) ?? null);
  const shown = 1 + (secondary ? 1 : 0);
  return { mode: s.mode, main, secondary, restingCount, more: Math.max(0, total - shown), index, total };
}
