import { t } from "@cadrega/i18n";
import { randomUUID } from "node:crypto";
import type { QuitEntry } from "../../packages/contracts/src/shell";
/** Helper-owned writes span the chooser, permission check and filesystem acknowledgement. */
export class ChosenWrites {
  private pending = new Set<QuitEntry>();
  private publishing = new Set<Promise<void>>();
  private refused = new Set<QuitEntry>();
  constructor(
    private sealed: () => boolean,
    private changed: () => void,
    private forceSealed: () => boolean = () => false,
  ) {}

  get busy() {
    return this.pending.size > 0;
  }
  entries() {
    return [...new Set([...this.refused, ...this.pending])].map(entry => ({...entry}));
  }
  release() {
    this.refused.clear();
  }

  async drain(until: number) {
    if (!this.publishing.size) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([Promise.all([...this.publishing]), new Promise<void>(done => {
        timer = setTimeout(done, Math.max(0, until - performance.now()));
      })]);
    } finally { clearTimeout(timer); }
  }

  async run<T>(
    name: string,
    work: (admit: () => void, rename: (next: string) => void, check: () => void) => Promise<T>,
  ): Promise<T> {
    const save: QuitEntry = {path:name, owner:randomUUID(), generation:"chooser", revision:0, status:"unconfirmed"};
    const check = () => {
      if (!this.sealed()) return;
      // After force collection begins a fresh chooser is never admitted.
      // Previously admitted writes remain named until their acknowledgement.
      if (!this.forceSealed() || this.pending.has(save)) {
        this.refused.add(save);
        this.changed();
      }
      throw new Error(t("desktop.chosen.saveSuspended", { name }));
    };
    check();
    let finish!: () => void;
    const publication = new Promise<void>(resolve => { finish = resolve; });
    const admit = () => {
      check();
      this.publishing.add(publication);
    };
    this.pending.add(save);
    this.changed();
    try {
      return await work(admit, next => { name = save.path = next; this.changed(); }, check);
    } catch (error) {
      if (this.sealed()) this.refused.add(save);
      throw error;
    } finally {
      this.pending.delete(save);
      this.publishing.delete(publication);
      finish();
      this.changed();
    }
  }
}
