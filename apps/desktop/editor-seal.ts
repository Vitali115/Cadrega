/** One instance in each document's preload, shared by every editor in it. */
export type QuitSeal = {
  attemptId: number;
  mode: "ordinary" | "flush-only" | "force-seal";
  durationMs: number;
};
export type SealReceipt = { attemptId: number; revision: number };

export const RECEIPT_WAIT_MS = 1500;
export const PAGE_MARGIN_MS = 250;

export class EditorSeal {
  private leases = new Map<number, { monotonicEnd:number; timer:ReturnType<typeof setTimeout> }>();
  private latest = 0;
  private latestClose = 0;
  private revision = 0;
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private expire() {
    for (const [id, lease] of this.leases) {
      if (performance.now() >= lease.monotonicEnd) this.release(id);
    }
  }
  sealed = () => { this.expire(); return this.leases.size > 0; };
  admittedRevision = () => this.revision;
  admit = () => {
    if (this.sealed()) return false;
    this.revision++;
    return true;
  };
  seal(attempt: QuitSeal): SealReceipt | undefined {
    this.expire();
    const id = attempt.attemptId;
    if (!this.leases.has(id)) {
      if (id > 0 ? id <= this.latest : id >= this.latestClose) return;
      if (id > 0) {
        this.release(this.latest);
        this.latest = id;
      } else this.latestClose = id;
      if (!Number.isFinite(attempt.durationMs) || attempt.durationMs <= 0) return;
      const duration = attempt.durationMs + PAGE_MARGIN_MS;
      const monotonicEnd = performance.now() + duration;
      const timer = setTimeout(() => this.release(id), Math.ceil(duration));
      this.leases.set(id, {monotonicEnd, timer});
      this.changed();
    }
    return {attemptId:id, revision:this.revision};
  }
  release(id: number) {
    if (id > 0) this.latest = Math.max(this.latest, id);
    if (id < 0) this.latestClose = Math.min(this.latestClose, id);
    const lease = this.leases.get(id);
    if (!lease) return;
    clearTimeout(lease.timer);
    this.leases.delete(id);
    this.changed();
  }
  private changed() {
    for (const listener of this.listeners) listener();
  }
}
