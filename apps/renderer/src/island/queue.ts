import { NOTIFICATION_DEFAULTS } from "@cadrega/contracts";
import { presentActivity, presentationActions } from "../notch/model";
import type { Activity, ActivityInput, IslandSnapshot } from "./types";

/** How long a non-persistent activity stays when it does not say. */
export const DEFAULT_TTL_MS = 8000;
/** How many activities the queue keeps; past it, the lowest that are not persistent leave. */
export const DEFAULT_LIMIT = 24;
/** When a pause ends, what was about to leave keeps at least this long. */
export const RESUME_FLOOR_MS = 1500;

/** Why time stands still: the pointer is on the island, or the window is out of sight. */
export type HoldReason = "pointer" | "hidden";

/**
 * How an activity left: the person closed it (×, Delete, «Chiudi tutte», an action that
 * dismisses) or its time ran out (seen and gone). One replaced by its group or removed by its
 * owner leaves no ending: it is not the person's answer.
 */
export type Ending = "closed" | "expired";
/** Endings kept, the oldest forgotten past it. */
const ENDINGS_KEPT = 200;

/** Highest priority first; then the newest; then the last pushed. */
export function rank(a: Activity, b: Activity) {
  return b.priority - a.priority || b.createdAt - a.createdAt || b.seq - a.seq;
}

export interface IslandQueueOptions {
  now?: () => number;
  limit?: number;
}

/**
 * Everything that wants the island, ranked. Any part of the app may push,
 * update or remove; the island subscribes. No timers inside: the host asks for
 * `nextExpiry()` and calls `prune()` then, so the queue stays testable and
 * nothing runs when nothing is queued.
 *
 * Time stands still (`hold` / `release`) while the pointer is on the island
 * and while the window is out of sight: nothing leaves unseen. What waits for
 * a look starts leaving when it gets one (`markSeen`).
 */
export class IslandQueue {
  private items = new Map<string, Activity>();
  private listeners = new Set<() => void>();
  private seq = 0;
  private alerts = 0;
  private presentedSeq: number | null = null;
  private version = 0;
  private holds = new Set<HoldReason>();
  /** How activities no longer queued ended, when it was the person's doing or their time. */
  private endings = new Map<string, Ending>();
  private heldAt: number | null = null;
  private snap: IslandSnapshot = { version: 0, activities: [] };
  readonly now: () => number;
  private readonly limit: number;

  constructor(options: IslandQueueOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.limit = options.limit ?? DEFAULT_LIMIT;
  }

  settings = NOTIFICATION_DEFAULTS;
  onClose?: (activity: Activity) => void;

  private expiry(input: ActivityInput, now: number, seenAt: number | null) {
    if (input.persistent) return null;
    if (input.untilSeenMs !== undefined) return seenAt === null ? null : now + input.untilSeenMs;
    return now + (input.ttlMs ?? DEFAULT_TTL_MS);
  }

  /** A timed notification has either a running deadline or a suspended visible-time budget. */
  private setExpiry(a: Activity, now: number) {
    if (a.presentation && !a.persistent) {
      const ms = a.ttlMs ?? a.presentation.lifeMs;
      a.remainingMs = a.seq === this.presentedSeq ? undefined : ms;
      a.expiresAt = a.seq === this.presentedSeq ? (this.heldAt ?? now) + ms : null;
    } else {
      a.remainingMs = undefined;
      a.expiresAt = this.expiry(a, now, a.seenAt);
    }
  }

  /** Only the occurrence actually drawn can spend its visible-time budget. */
  present(seq: number | null, now = this.now()) {
    if (seq === this.presentedSeq) return;
    this.presentedSeq = seq;
    const at = this.heldAt ?? now;
    let changed = false;
    for (const a of this.items.values()) {
      if (!a.presentation || a.persistent) continue;
      if (a.seq === seq && a.remainingMs !== undefined) {
        this.items.set(a.id, { ...a, expiresAt: at + a.remainingMs, remainingMs: undefined });
      } else if (a.seq !== seq && a.expiresAt !== null) {
        const remainingMs = a.expiresAt - at;
        if (remainingMs > 0) this.items.set(a.id, { ...a, expiresAt: null, remainingMs });
        else {
          this.items.delete(a.id);
          this.end(a.id, "expired");
        }
      } else continue;
      changed = true;
    }
    if (changed) this.changed();
  }

  /**
   * Adds an activity, or replaces the one with the same id: it keeps its place
   * in time (createdAt) and its turn (seq), its time to live starts again, and
   * it alerts again only when it says `realert`.
   */
  push<D>(input: ActivityInput<D>): Activity<D> {
    const now = this.now();
    input = presentActivity(input, this.settings, now);
    const previous = this.items.get(input.id) as Activity<D> | undefined;
    const known = previous?.occurrence === input.occurrence ? previous : undefined;
    if (input.group)
      for (const other of this.items.values())
        if (other.group === input.group && other.id !== input.id) this.items.delete(other.id);
    const alerting = !!input.alert && (!known || !!input.realert);
    // Back with something new to look at: not seen any more.
    const seenAt = alerting ? null : (known?.seenAt ?? null);
    const next: Activity<D> = {
      ...input,
      receipt: known && !known.receipt ? undefined : input.receipt,
      createdAt: known?.createdAt ?? now,
      updatedAt: now,
      revision: known ? (known.revision ?? 0) + 1 : 0,
      expiresAt: null,
      alertedAt: alerting ? now : (known?.alertedAt ?? null),
      alertSeq: alerting ? ++this.alerts : (known?.alertSeq ?? null),
      seq: known?.seq ?? ++this.seq,
      seenAt,
    };
    this.setExpiry(next as Activity, now);
    this.items.set(input.id, next as Activity);
    this.endings.delete(input.id);
    this.trim();
    this.changed();
    return next;
  }

  /** How an activity that is no longer queued ended, if the person or its time ended it. */
  ending(id: string): Ending | undefined {
    return this.items.has(id) ? undefined : this.endings.get(id);
  }

  /** Forgets how an activity ended (its owner is done with it). */
  forget(id: string) {
    this.endings.delete(id);
  }

  private end(id: string, how: Ending) {
    this.endings.delete(id);
    this.endings.set(id, how);
    if (this.endings.size > ENDINGS_KEPT) this.endings.delete(this.endings.keys().next().value!);
  }

  /** Changes some fields of a known activity; returns false when there is none. */
  update<D>(id: string, patch: Partial<ActivityInput<D>> | ((a: Activity<D>) => Partial<ActivityInput<D>>)): boolean {
    const known = this.items.get(id) as Activity<D> | undefined;
    if (!known) return false;
    const change = typeof patch === "function" ? patch(known) : patch;
    const now = this.now();
    const next: Activity<D> = { ...known, ...change, id, updatedAt: now, revision: (known.revision ?? 0) + 1 };
    if (change.persistent !== undefined || change.ttlMs !== undefined || change.untilSeenMs !== undefined)
      this.setExpiry(next as Activity, now);
    if (change.alert && change.realert) {
      next.alertedAt = now;
      next.alertSeq = ++this.alerts;
    }
    if (change.actions && next.presentation) next.presentation = { ...next.presentation, actions: presentationActions(change.actions) };
    this.items.set(id, next as Activity);
    this.changed();
    return true;
  }

  /** Another surface finished this occurrence. Keep unresolved requests available at rest. */
  deliveredElsewhere(id: string, suppressed = false) {
    if (!suppressed && this.get(id)?.kind === "ask") this.update(id, { receipt: undefined, alert: false });
    else if (this.items.delete(id)) {
      this.end(id, "expired");
      this.changed();
    }
  }

  /** Its owner takes it away (over, answered elsewhere, replaced): no ending is kept. */
  remove(id: string): boolean {
    if (!this.items.delete(id)) return false;
    this.endings.delete(id);
    this.changed();
    return true;
  }

  /** The person closed it through one of its actions (one that dismisses), dismissible or not. */
  close(id: string): boolean {
    const a = this.items.get(id);
    if (!a) return false;
    this.items.delete(id);
    this.onClose?.(a);
    this.end(id, "closed");
    this.changed();
    return true;
  }

  /** The person saw it: what waited for a look starts leaving. */
  markSeen(id: string): boolean {
    const known = this.items.get(id);
    if (!known || known.seenAt !== null) return false;
    const now = this.now();
    const next: Activity = { ...known, seenAt: now };
    if (!known.presentation && known.untilSeenMs !== undefined && !known.persistent) next.expiresAt = now + known.untilSeenMs;
    this.items.set(id, next);
    this.changed();
    return true;
  }

  /** What the person may do: removes only what says it is dismissible. */
  dismiss(id: string): boolean {
    const known = this.items.get(id);
    if (!known?.dismissible) return false;
    return this.close(id);
  }

  /** «Chiudi tutte»: removes everything dismissible; how many went. */
  dismissAll(): number {
    let gone = 0;
    for (const a of [...this.items.values()])
      if (a.dismissible) {
        this.items.delete(a.id);
        this.onClose?.(a);
        this.end(a.id, "closed");
        gone++;
      }
    if (gone) this.changed();
    return gone;
  }

  /** Stops time for a reason; it runs again when no reason is left. */
  hold(reason: HoldReason, now = this.now()) {
    if (this.holds.has(reason)) return;
    if (!this.holds.size) this.heldAt = now;
    this.holds.add(reason);
    this.changed();
  }

  release(reason: HoldReason, now = this.now()) {
    if (!this.holds.delete(reason) || this.holds.size) return;
    const heldAt = this.heldAt ?? now;
    this.heldAt = null;

    for (const a of this.items.values()) {
      if (a.expiresAt === null) continue;
      // Each gets back the time it stood still, no more: what came during the pause counts from when it came.
      const paused = Math.max(0, now - (a.presentation ? heldAt : Math.max(heldAt, a.updatedAt, a.seenAt ?? 0)));
      const expiresAt = a.presentation ? a.expiresAt + paused : Math.max(a.expiresAt + paused, now + RESUME_FLOOR_MS);
      if (expiresAt !== a.expiresAt) {
        this.items.set(a.id, { ...a, expiresAt });
      }
    }
    this.changed();
  }

  get pausedAt() { return this.heldAt; }

  get held() {
    return this.holds.size > 0;
  }

  clear() {
    if (!this.items.size) return;
    this.items.clear();
    this.changed();
  }

  get(id: string): Activity | undefined {
    return this.items.get(id);
  }

  /** Removes what has expired; returns their ids. Nothing leaves while time stands still. */
  prune(now = this.now()): string[] {
    if (this.holds.size) return [];
    const gone: string[] = [];
    for (const a of this.items.values())
      if (a.expiresAt !== null && a.expiresAt <= now) {
        this.items.delete(a.id);
        this.end(a.id, "expired");
        gone.push(a.id);
      }
    if (gone.length) this.changed();
    return gone;
  }

  /** The next moment something expires, or null (also while time stands still). */
  nextExpiry(): number | null {
    if (this.holds.size) return null;
    let next: number | null = null;
    for (const a of this.items.values())
      if (a.expiresAt !== null && (next === null || a.expiresAt < next)) next = a.expiresAt;
    return next;
  }

  snapshot = (): IslandSnapshot => this.snap;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private trim() {
    if (this.items.size <= this.limit) return;
    const lowest = [...this.items.values()].filter((a) => !a.persistent).sort(rank).reverse();
    while (this.items.size > this.limit && lowest.length) this.items.delete(lowest.shift()!.id);
  }

  private changed() {
    this.version++;
    this.snap = { version: this.version, activities: [...this.items.values()].sort(rank) };
    for (const l of [...this.listeners]) l();
  }
}
