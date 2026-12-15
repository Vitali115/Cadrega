/** Dirty summaries are replaceable. Keep one entry per chat and read one at a
 * time. A change during a read gets another pass after the quiet period. */
export class SummaryRefresh {
  private dirty = new Map<string, boolean>();
  private active?: string;
  private timer?: NodeJS.Timeout;
  private closed = false;

  constructor(private read: (id: string, immediate: boolean) => Promise<void>, private delay = 0) {}

  has(id: string) {
    return this.active === id || this.dirty.has(id);
  }

  add(id: string, immediate = false) {
    if (this.closed) return;
    this.dirty.set(id, immediate || this.dirty.get(id) === true);
    this.schedule();
  }

  private schedule() {
    if (this.active !== undefined || this.timer || !this.dirty.size) return;
    if (this.delay) this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.drain();
    }, this.delay);
    else void this.drain();
  }

  private async drain() {
    // A pass takes only the chats dirty at its start. Changes during it join
    // the next pass, so a busy turn cannot keep reading itself in a loop.
    for (const id of [...this.dirty.keys()]) {
      if (this.closed) break;
      this.active = id;
      const immediate = this.dirty.get(id)!;
      this.dirty.delete(id);
      try { await this.read(id, immediate); }
      catch (error) { if (!this.closed) console.error("Could not refresh execution summaries", id, error); }
    }
    this.active = undefined;
    this.schedule();
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.dirty.clear();
  }
}
