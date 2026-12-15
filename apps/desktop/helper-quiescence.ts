/**
 * Whether this helper holds anything its end would lose: the helper's own half of idle retirement
 * (apps/shell/src/helper.rs `Line::retire_if_idle`, CADREGA_HELPER_IDLE_MS in
 * docs/configuration.md). The shell retires a helper only on its word, and only once it has confirmed that
 * word when asked (`helper.retire`), after every line the shell sent before the question.
 *
 * FAIL-CLOSED. Quiescent means: every required source is registered, no work is in flight, nothing
 * was touched lately, and every source answers «nothing». A source that is not yet registered, that
 * answers `undefined` or that throws counts as work. Nothing is assumed idle.
 *
 * Two kinds of evidence:
 * - sources (`probe`): read each time, the state of a subsystem (surfaces, browser pages, windows,
 *   files): a busy reason, or null/false for nothing;
 * - work (`helperWork`, the module's one ledger): what a subsystem does now, counted from its start
 *   to its end (`begin`/`track`: a wallet request, a render, a dialog, a message of the shell's being
 *   handled) or, when its end cannot be seen, for a while after it (`touch`).
 *
 * What the shell is told (`helper.quiescence`): a change, `false` at once (before the work that
 * caused it runs: `begin` evaluates synchronously) and `true` only after `settleMs` of quiet; and the
 * answer to each retirement asked, decided at that moment, with the core link let go first if yes.
 */

/** A subsystem's state: what keeps the helper busy, or null/false for nothing; `undefined`: unknown, busy. */
export type Probe = () => string | null | false | undefined;

export type QuiescenceWord = { quiescent: boolean; seq?: number; reason?: string };

/** What the helper's subsystems are doing now (see the file's comment). One per process. */
export class WorkLedger {
  private counts = new Map<string, number>();
  private until = new Map<string, number>();
  private listeners = new Set<() => void>();
  constructor(private now: () => number = () => performance.now()) {}

  /** Work started: busy until the function returned is called (once; later calls do nothing). */
  begin(name: string): () => void {
    this.counts.set(name, (this.counts.get(name) ?? 0) + 1);
    this.changed();
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      const left = (this.counts.get(name) ?? 1) - 1;
      if (left > 0) this.counts.set(name, left);
      else this.counts.delete(name);
      this.changed();
    };
  }

  /** Work that ends when `work` settles, whichever way. */
  track<T>(name: string, work: Promise<T>): Promise<T> {
    const end = this.begin(name);
    return work.finally(end);
  }

  /** Something happened whose end cannot be seen: busy for `ms` from now. */
  touch(name: string, ms: number) {
    this.until.set(name, Math.max(this.until.get(name) ?? 0, this.now() + ms));
    this.changed();
  }

  /** The first work in flight, or null. */
  busy(): string | null {
    for (const [name, count] of this.counts) if (count > 0) return `${name}: ${count} in flight`;
    const now = this.now();
    for (const [name, until] of this.until) {
      if (until > now) return `${name}: lately`;
      this.until.delete(name);
    }
    return null;
  }

  /** The soonest a `touch` ends, for a re-evaluation then (ms from now), or undefined. */
  nextExpiry(): number | undefined {
    const now = this.now();
    const left = [...this.until.values()].filter((until) => until > now).map((until) => until - now);
    return left.length ? Math.min(...left) : undefined;
  }

  onChange(listener: () => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private changed() {
    for (const listener of [...this.listeners]) listener();
  }
}

/** This process's ledger: the modules that do work for the core or the shell count it here. */
export const helperWork = new WorkLedger();

export type QuiescenceOptions = {
  /** Sources that must be registered before the helper may ever be quiescent. */
  required: readonly string[];
  say: (word: QuiescenceWord) => void;
  work?: WorkLedger;
  /** How long quiet must hold before `true` is said. */
  settleMs?: number;
  /** How often the sources are read again (they say nothing when they change). */
  pollMs?: number;
};

export class Quiescence {
  private probes = new Map<string, Probe>();
  private work: WorkLedger;
  /** The last change said; nothing said yet: undefined (the shell holds false). */
  private said?: boolean;
  private settle?: ReturnType<typeof setTimeout>;
  private expiry?: ReturnType<typeof setTimeout>;
  private poll?: ReturnType<typeof setInterval>;
  private stopWork?: () => void;
  private running = false;
  /** Retirement accepted: from here nothing is quiescent, and nothing more is said. */
  private retiring = false;

  constructor(private options: QuiescenceOptions) {
    this.work = options.work ?? helperWork;
  }

  /** A source, by name (a second one of the same name replaces it). Returns its removal. */
  probe(name: string, probe: Probe): () => void {
    this.probes.set(name, probe);
    this.evaluate();
    return () => {
      if (this.probes.get(name) !== probe) return;
      this.probes.delete(name);
      this.evaluate();
    };
  }

  /** What keeps the helper busy now, or null when it is quiescent. */
  reason(): string | null {
    if (this.retiring) return "retiring";
    for (const name of this.options.required) if (!this.probes.has(name)) return `${name}: not started`;
    const working = this.work.busy();
    if (working) return working;
    for (const [name, probe] of this.probes) {
      let state: ReturnType<Probe>;
      try {
        state = probe();
      } catch (error) {
        return `${name}: unreadable (${String((error as Error)?.message ?? error).slice(0, 80)})`;
      }
      if (state === undefined) return `${name}: unknown`;
      if (state) return `${name}: ${state}`.slice(0, 200);
    }
    return null;
  }

  quiescent() {
    return this.reason() === null;
  }

  /** From now on the shell is told each change (once the helper said `ready`). */
  start() {
    if (this.running || this.retiring) return;
    this.running = true;
    this.stopWork = this.work.onChange(() => this.evaluate());
    this.poll = setInterval(() => this.evaluate(), this.options.pollMs ?? 1000);
    this.poll.unref?.();
    this.evaluate();
  }

  stop() {
    this.running = false;
    this.stopWork?.();
    this.stopWork = undefined;
    clearInterval(this.poll);
    clearTimeout(this.settle);
    clearTimeout(this.expiry);
    this.poll = this.settle = this.expiry = undefined;
  }

  /** Read the sources again now: a change to busy is said at once, a change to quiet after `settleMs`. */
  evaluate() {
    if (!this.running) return;
    const reason = this.reason();
    if (reason !== null) {
      clearTimeout(this.settle);
      this.settle = undefined;
      if (this.said !== false) {
        this.said = false;
        this.options.say({ quiescent: false, reason });
      }
      this.watchExpiry();
      return;
    }
    if (this.said === true || this.settle) return;
    this.settle = setTimeout(() => {
      this.settle = undefined;
      if (!this.running) return;
      const still = this.reason();
      if (still !== null) return this.evaluate();
      if (this.said !== true) {
        this.said = true;
        this.options.say({ quiescent: true });
      }
    }, this.options.settleMs ?? 250);
    this.settle.unref?.();
  }

  /** A `touch` that ends is no change anyone says: looked at again when it ends. */
  private watchExpiry() {
    const next = this.work.nextExpiry();
    if (next === undefined || this.expiry) return;
    this.expiry = setTimeout(() => {
      this.expiry = undefined;
      this.evaluate();
    }, next + 5);
    this.expiry.unref?.();
  }

  private attempt?: number;

  cancel(seq: number) {
    if (seq !== this.attempt) return false;
    this.attempt = undefined;
    this.retiring = false;
    this.said = false;
    this.start();
    this.evaluate();
    return true;
  }

  /** Drain the core socket and check work again after its ordered acknowledgement.
   * Keep the socket resumable until the shell actually commits by closing its own link. */
  async retire(seq: number, letGo: () => Promise<void> | void,
    drain?: () => Promise<boolean>, resume?: () => void): Promise<boolean> {
    let reason = this.reason();
    if (reason === null) {
      this.attempt = seq;
      if (drain) {
        const ready = await drain().catch(() => false);
        if (this.attempt !== seq) return false;
        reason = ready ? this.reason() : "core link did not drain";
        if (reason !== null) resume?.();
      }
    }
    if (reason !== null) {
      // The shell holds false after a refusal: the next quiet must be said again.
      this.said = false;
      this.options.say({ quiescent: false, seq, reason });
      this.evaluate();
      return false;
    }
    this.retiring = true;
    this.stop();
    try {
      await letGo();
    } catch (error) {
      console.error("Helper: retirement cleanup failed", error);
      if (this.cancel(seq)) resume?.();
      this.options.say({ quiescent: false, seq, reason: "retirement cleanup failed" });
      return false;
    }
    if (this.attempt !== seq) return false;
    this.options.say({ quiescent: true, seq });
    return true;
  }

  get retired() {
    return this.retiring;
  }
}
