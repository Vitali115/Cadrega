/**
 * A turn that is open and says nothing (the performance session, 27 Nov 2026). Measured on the
 * owner's app: one turn open that had answered and only waited for a background process of its
 * own kept his shell at 22 % of a core (twenty whole-window draws a second for a glyph, a shimmer
 * and a dot) while no agent used any CPU; with no turn open it rests at 1.2 %.
 *
 * The core is the one owner of «silent»: the engine sees every event of every run. A run is SILENT
 * when nothing of it has been heard for `SILENT_AFTER`; the engine says it on the chat's record as
 * published (`Conversation.silent`) and on its catalog row, pushed once when the silence begins and
 * once when it ends (the run's next event, before that event reaches anyone, or the run's end).
 * What the engine counts as heard is its own rule (`Engine.enqueue`): every event of the chat
 * while its run is open but a beat that only re-times a running tool or agent (its source says so:
 * `TurnEmitter.beat`), the person's own changes of the record and the outbox.
 *
 * Live state, never stored: the archive has no word of it, and after a core's restart an open run
 * becomes silent again on its own, `SILENT_AFTER` after it is opened.
 *
 * Cheap and leak-free: hearing a run is a clock read and a field written (no timer touched while a
 * run streams); ONE timer, unref'd, armed for the nearest deadline only while a run that is not
 * silent is open, cleared when none is and at `close`. Armed lazily: a deadline only moves later
 * while it is armed (a run heard again, a run opened now), so the timer fires at the nearest
 * deadline or before it, and is armed again for the nearest one then.
 *
 * Inactivity is measured on a MONOTONIC clock (`performance.now()`, Sol's reading of 27 Nov: a
 * wall clock moved forward a minute marked a writing turn silent 1 ms after its last delta). In
 * Node it is libuv's `uv_hrtime`, on macOS the Mach absolute time, which does not advance while
 * the Mac sleeps, as the loop's own timers do not: after a wake a run is said silent only after
 * 30 s of AWAKE time without an event, never by the sleep itself (a run that waited before the
 * sleep goes on waiting where it was).
 *
 * The deadlines that fall in one tick are all marked first and told together (`together`: the
 * engine's one push for them, one update for another Computer's catalog); a run heard again is
 * told at once, alone.
 */

/**
 * How long a run says nothing before it is silent. Ordinary pauses end within it (a model
 * thinking before it writes, a tool that answers in seconds, a provider's step between two
 * calls); what lasts longer is a wait (a background process, the person, chats it started), and
 * a wait has nothing to animate but its time, which goes on counting.
 */
export const SILENT_AFTER = 30_000;

interface Open {
  run: string;
  /** When it was last heard, by `now`. */
  at: number;
  silent: boolean;
  /** Its end has begun: what the engine closes for it is not heard (`ending`). */
  ending: boolean;
}

export class Silence {
  /** Each chat with a run open: by chat, as the engine keeps its runs. */
  private readonly open = new Map<string, Open>();
  /** How many of them are silent: the timer is needed while fewer than all are. */
  private quiet = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;

  /**
   * `changed`: a chat's silence began or ended; the engine pushes its record. `together`: the chats
   * whose silence began in one tick, told at once (absent: each told by `changed`, after all of
   * them are marked). `now`: the monotonic clock (a test injects its own).
   */
  constructor(
    private readonly changed: (chat: string) => void,
    private readonly now: () => number = () => performance.now(),
    private readonly together?: (chats: readonly string[]) => void,
  ) {}

  /** A run opened on a chat: heard now. A run that replaces another takes its place. */
  opened(chat: string, run: string) {
    if (this.closed) return;
    const was = this.open.get(chat);
    if (was?.silent) this.quiet--;
    this.open.set(chat, { run, at: this.now(), silent: false, ending: false });
    if (was?.silent) this.changed(chat);
    this.arm();
  }

  /** Something of the chat's run was heard. Nothing to do for a chat with no run open. */
  heard(chat: string) {
    const entry = this.open.get(chat);
    if (!entry || entry.ending) return;
    entry.at = this.now();
    if (!entry.silent) return;
    entry.silent = false;
    this.quiet--;
    this.changed(chat);
    this.arm();
  }

  /**
   * The run's end has begun (its adapter returned): what the engine closes for it (its open items,
   * its agents' rows, its end) is not news, so a silent run stays so until its record says it
   * ended, never drawn at work again for the moment between. Its silence still begins as any
   * run's would, if its end is slow. No push.
   */
  ending(chat: string, run: string) {
    const entry = this.open.get(chat);
    if (entry?.run === run) entry.ending = true;
  }

  /** The run let go of its chat. No push: its end is pushed with its record, which has no run. */
  ended(chat: string, run: string) {
    const entry = this.open.get(chat);
    if (!entry || entry.run !== run) return;
    this.open.delete(chat);
    if (entry.silent) this.quiet--;
    if (this.quiet >= this.open.size) this.disarm();
  }

  /** The chat's run is silent now; with `run`, only if it is that run. */
  is(chat: string, run?: string | null) {
    const entry = this.open.get(chat);
    return !!entry?.silent && (run === undefined || entry.run === run);
  }

  /** The engine closes: nothing armed, nothing held, nothing said again. */
  close() {
    this.closed = true;
    this.disarm();
    this.open.clear();
    this.quiet = 0;
  }

  /** For the hygiene checks: runs held, and whether the timer is armed. */
  get size() {
    return this.open.size;
  }
  get armed() {
    return this.timer !== undefined;
  }

  private arm() {
    if (this.timer || this.closed) return;
    let nearest = Infinity;
    for (const entry of this.open.values()) if (!entry.silent && entry.at < nearest) nearest = entry.at;
    if (nearest === Infinity) return;
    this.timer = setTimeout(() => this.fire(), Math.max(0, nearest + SILENT_AFTER - this.now()));
    this.timer.unref?.();
  }

  private disarm() {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private fire() {
    this.timer = undefined;
    const now = this.now();
    // Every deadline of this tick marked before anyone is told: whoever reads the facts while
    // being told (a catalog's hub) sees them all at once.
    const began: string[] = [];
    for (const [chat, entry] of this.open) {
      if (entry.silent || now - entry.at < SILENT_AFTER) continue;
      entry.silent = true;
      this.quiet++;
      began.push(chat);
    }
    if (began.length) {
      if (this.together) this.together(began);
      else for (const chat of began) this.changed(chat);
    }
    this.arm();
  }
}
