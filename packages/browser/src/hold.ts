import { BrowserError } from "./errors";

/**
 * A person's touch on a page an agent drives (docs/browser.md, «Cursore dell'agente e
 * takeover»). A brief touch (a few clicks, wheel turns or keys that write nothing) holds
 * the page for the person while they act and gives it back to the agent by itself after a
 * quiet time; real use (text typed into a field, a form sent, input that goes on for
 * several seconds, or the person choosing to keep it) makes it theirs, as before.
 *
 * Pure: it knows only what the host tells it, the global clock and timers (fake ones in
 * tests). Whether a field of the person's with text has the focus is the host's to read
 * from the page (`fieldInUse`): while one has, the page is not given back.
 */

/** No input from the person for this long, and the page goes back to the agent. */
export const HOLD_QUIET_MS = 4000;
/** The person's input going on this long without a quiet gap is real use: the page is theirs. */
export const HOLD_SUSTAIN_MS = 8000;
/** How long an agent's command waits for a held page before it fails, retryable. */
export const HOLD_WAIT_MS = 15000;
/**
 * A focused field with text holds the page only while the person is plausibly writing: this long
 * with no input of theirs at all (no key, no click, no wheel), and the page goes back to the agent
 * even with the field still focused, so that a misclick into a field the agent had filled never
 * blocks it for good. Text typed still makes the page theirs at once.
 */
export const HOLD_FIELD_MS = 30000;

/**
 * What the person did, as the host classifies it: a button pressed on the page, a wheel turn,
 * a key that writes nothing (arrows, Tab, Escape, Space or Enter outside a field, shortcuts),
 * text typed into a field (or an input method's), a form sent.
 */
export type PersonInput = "pointer" | "wheel" | "key" | "text" | "submit";
/** The page's edit commands: the Edit menu's items, and what their shortcuts run. */
export type EditCommand = "cut" | "copy" | "paste" | "undo" | "redo" | "selectAll";
/**
 * An input event on the page as Electron reports it (`before-mouse-event`, `before-input-event`),
 * a key the native shell passes on (`surface.key`), or an edit command of the Edit menu
 * (`type: "edit"`, `surface.edit`).
 */
export interface PageInputEvent {
  type: string;
  x?: number;
  y?: number;
  key?: string;
  /** The physical key (`KeyV`): a layout without Latin letters still names it. */
  code?: string;
  control?: boolean;
  meta?: boolean;
  alt?: boolean;
  shift?: boolean;
  command?: EditCommand;
}
/** Keys that write into a field, besides a character: deleting, a new line or sending, an input method's. */
const WRITING = new Set(["Backspace", "Delete", "Enter", "Process", "Dead"]);
/** Whether each edit command changes a field's content: from the menu or by its shortcut alike. */
const EDITS: Record<EditCommand, boolean> = { cut: true, paste: true, undo: true, redo: true, copy: false, selectAll: false };
/**
 * The edit command a shortcut runs, ⌘ on macOS or Ctrl elsewhere: paste ⌘V, ⌘⇧V, ⌘⌥⇧V; cut
 * ⌘X; undo ⌘Z; redo ⌘⇧Z, ⌘Y; copy ⌘C; select all ⌘A. None for any other key.
 */
function editShortcut(event: PageInputEvent): EditCommand | null {
  if (event.meta === event.control) return null;
  const key = (event.key ?? "").toLowerCase();
  const letter = /^[a-z]$/.test(key) ? key : (/^Key([A-Z])$/.exec(event.code ?? "")?.[1]?.toLowerCase() ?? "");
  const { alt = false, shift = false } = event;
  if (letter === "v") return !alt || shift ? "paste" : null;
  if (alt) return null;
  if (letter === "z") return shift ? "redo" : "undo";
  if (shift) return null;
  return ({ x: "cut", y: "redo", c: "copy", a: "selectAll" } as Record<string, EditCommand>)[letter] ?? null;
}
/**
 * What an event on the page is for the hold: null when it is no input of the person's (a
 * move, a key released, or the agent's own, which `own` recognises: it is asked only of a
 * press, a wheel turn or a key, once, as it consumes what it matches); "write" for a key
 * that writes if a field has the focus, which only the page knows (the host asks it, then
 * tells the hold "text" or "key"). One classification for every way in: an edit command
 * that changes a field (paste, cut, undo, redo) is typing whether it comes from the Edit
 * menu or its shortcut on the keyboard; copy and select all are brief touches either way.
 */
export function personInput(event: PageInputEvent, own: (event: PageInputEvent) => boolean): PersonInput | "write" | null {
  if (event.type === "edit") return event.command && EDITS[event.command] ? "text" : "key";
  if (event.type !== "mouseDown" && event.type !== "mouseWheel" && event.type !== "keyDown") return null;
  if (own(event)) return null;
  if (event.type === "mouseDown") return "pointer";
  if (event.type === "mouseWheel") return "wheel";
  const command = editShortcut(event);
  if (command) return EDITS[command] ? "text" : "key";
  const key = event.key ?? "";
  const character = [...key].length === 1;
  // Deleting with a modifier still changes a field (⌘⌫ a line, ⌥⌫ a word, ⌥⌦), and so do the
  // text keys of macOS fields: Ctrl+H, D, K, O, T (Ctrl+Y is redo, above). They write when a
  // field has the focus, like a plain Backspace.
  if (key === "Backspace" || key === "Delete") return "write";
  if (event.control && !event.meta && !event.alt && /^[hdkot]$/i.test(key)) return "write";
  // Any other shortcut writes nothing (⌘…, Ctrl+…, Alt+arrows): a brief touch. Only a character
  // that Option (AltGr, reported as Ctrl+Alt off macOS) produces, or its dead key, writes.
  if (event.meta || (event.control && !event.alt)) return "key";
  if (event.alt || event.control) return character || key === "Dead" ? "write" : "key";
  return character || WRITING.has(key) ? "write" : "key";
}
/** Why a page became the person's. */
export type TakenReason = "typed" | "submitted" | "sustained" | "kept";
export type HoldState =
  | { mode: "agent" }
  /** `since`: when the person's input began going on without a quiet gap; `last`: their
   * latest input; `until`: when the page goes back if nothing else happens; `field`: a
   * field of theirs with text has the focus, so it waits for them to leave it. */
  | { mode: "held"; since: number; last: number; until: number; field: boolean }
  | { mode: "taken"; reason: TakenReason };

/**
 * Delivery 3: WHO HOLDS a page (the shell's contract: `agent | local | remote(pin, windowSession)`).
 * `local` is this machine's own (held or taken, by the person at this Computer: unchanged); `remote`
 * a window elsewhere that took the page explicitly («Prendi il controllo»), with no quiet timer.
 */
export type HoldHolder = { kind: "agent" } | { kind: "local" } | { kind: "remote"; computer: string; window: string };
/** A window elsewhere, by its Computer's key and its session. */
export interface RemoteHolder {
  computer: string;
  window: string;
}
/** Why a window elsewhere was refused the page: the generation it saw is old, someone else holds it, or it does not hold it. */
export type RemoteRefusal = "control" | "held" | "notHolder";
const same = (a: RemoteHolder | null, b: RemoteHolder) => !!a && a.computer === b.computer && a.window === b.window;

export interface HoldOptions {
  quietMs?: number;
  sustainMs?: number;
  fieldMs?: number;
  /** Whether a field with text has the focus in the page now: the page is not given back while one has. */
  fieldInUse?: () => Promise<boolean>;
  /** Every change of state, for the person's notice, the agent's pointer and the deck. */
  onChange?: (state: HoldState, previous: HoldState) => void;
  /** Delivery 3: every change of holder, with the control generation it opened. */
  onHolder?: (holder: HoldHolder, controlGeneration: number) => void;
}

const WHY: Record<TakenReason, string> = {
  typed: "they typed in it",
  submitted: "they sent a form in it",
  sustained: "they kept using it",
  kept: "they chose to keep it",
};

/** The page is the person's: no command of the agent's runs on it until they give it back or a new turn starts. */
export function takenError(reason?: TakenReason) {
  return new BrowserError(
    "InterruptedByHuman",
    `The person took this tab over${reason ? ` (${WHY[reason]})` : ""}, so it is theirs now. Do your work in another tab (open with newTab: true), or ask them to hand it back from the browser menu.`,
    { phase: "routing", retryable: false, ...(reason ? { details: { reason } } : {}) },
  );
}

/** A brief touch stopped the command in flight: the page comes back by itself. */
export function touchedError() {
  return new BrowserError(
    "InterruptedByHuman",
    `The person touched this tab (a click, scroll or key), so your command stopped. The tab is held for them and comes back to you by itself ${HOLD_QUIET_MS / 1000} s after their last input; your next command on it waits for that. Look again (snapshot) before acting: the page may have scrolled, changed or navigated.`,
    { phase: "routing", retryable: true },
  );
}

/** A command waited its time and the page is still held. */
export function heldError(state: Extract<HoldState, { mode: "held" }>, waitedMs: number) {
  return new BrowserError(
    "HeldByHuman",
    state.field
      ? "The person has a text field focused in this tab, so it stays theirs until they leave it, or until 30 s pass with no input of theirs. Try again later, or do your work in another tab (open with newTab: true)."
      : "The person is still using this tab. Try again in a few seconds, or do your work in another tab (open with newTab: true).",
    { phase: "routing", retryable: true, details: { waitedMs } },
  );
}

/** Said with the agent's first result after the person touched the page. */
export const TOUCH_NOTE =
  "The person used this tab while you were away from it (a click, scroll or key): it may have scrolled, changed or navigated. Take a fresh snapshot before acting on earlier refs or coordinates.";

export class PageHold {
  private current: HoldState = { mode: "agent" };
  /** Delivery 3: a window elsewhere that holds the page explicitly, beside this machine's own state. */
  private remote: RemoteHolder | null = null;
  /** Delivery 3: a new one at every change of holder (agent, local, a remote window). */
  private control = 0;
  /** Delivery 3: an agent's command asked for the page while a window elsewhere held it (since the last change of holder). */
  private wanted = false;
  /** The person touched the page since the agent's last result: the next one says so. */
  private touched = false;
  /** Bumped when the page is given back or a turn starts or ends (`generation`). */
  private era = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private waiters = new Set<() => void>();
  private readonly quiet: number;
  private readonly fieldLimit: number;
  private readonly sustain: number;
  constructor(private options: HoldOptions = {}) {
    this.quiet = options.quietMs ?? HOLD_QUIET_MS;
    this.fieldLimit = options.fieldMs ?? HOLD_FIELD_MS;
    this.sustain = options.sustainMs ?? HOLD_SUSTAIN_MS;
  }
  get state(): HoldState {
    return this.current;
  }
  /**
   * Which hand-over the page is in: «Restituisci all'agente», a new turn or the end of one, and
   * the page's closing start a new one. An answer the host awaited about the person's input
   * (whether a key wrote in a field) counts only in the generation it was asked in: a late one
   * never undoes a hand-back or takes the next turn's page.
   */
  get generation() {
    return this.era;
  }
  /** Whether the agent may act on the page now. */
  get free() {
    return this.current.mode === "agent" && !this.remote;
  }
  /** Delivery 3: who holds the page now. */
  get holder(): HoldHolder {
    if (this.remote) return { kind: "remote", ...this.remote };
    return this.current.mode === "agent" ? { kind: "agent" } : { kind: "local" };
  }
  /** Delivery 3: the control generation, a new one at every change of holder. */
  get controlGeneration() {
    return this.control;
  }
  /**
   * Delivery 3: an agent is really waiting for the page: one of its commands waits for it now (the
   * person here holds it), or asked for it while a window elsewhere holds it (refused, as when the
   * person here keeps a page): said to the holder until the page changes hands.
   */
  get agentWaiting() {
    return this.waiters.size > 0 || (!!this.remote && this.wanted);
  }
  /**
   * Delivery 3, «Prendi il controllo» from a window elsewhere: granted only if the control
   * generation is still the one that window saw, and nobody else holds the page (the person at
   * this Computer, or another window). The agent's commands then get what they get when the person
   * here keeps the page (`takenError`); there is no quiet timer.
   */
  takeRemote(who: RemoteHolder, expected: number): { ok: true } | { ok: false; refused: RemoteRefusal } {
    if (expected !== this.control) return { ok: false, refused: "control" };
    if (same(this.remote, who)) return { ok: true };
    if (this.remote || this.current.mode !== "agent") return { ok: false, refused: "held" };
    this.remote = { computer: who.computer, window: who.window };
    this.touched = true;
    this.holderChanged();
    for (const wake of [...this.waiters]) wake();
    return { ok: true };
  }
  /** Delivery 3, «Rilascia»: only that window's own hold, at the generation it saw; the page goes back to the agents. */
  releaseRemote(who: RemoteHolder, generation: number): { ok: true } | { ok: false; refused: RemoteRefusal } {
    if (!same(this.remote, who)) return { ok: false, refused: "notHolder" };
    if (generation !== this.control) return { ok: false, refused: "control" };
    this.dropRemote();
    return { ok: true };
  }
  /**
   * Delivery 3: a remote hold ends without its window asking: the switch turned off, that window
   * gone past the grace (`match` names which). Whether one ended.
   */
  dropRemote(match: (who: RemoteHolder) => boolean = () => true): boolean {
    if (!this.remote || !match(this.remote)) return false;
    this.remote = null;
    this.era++;
    this.touched = true;
    this.holderChanged();
    for (const wake of [...this.waiters]) wake();
    return true;
  }
  /**
   * The person's input (never the agent's own: the host recognises that first). Text and a
   * form make the page theirs at once; anything else holds it, and makes it theirs when it
   * has gone on for `sustainMs` with no quiet gap between two inputs.
   */
  input(kind: PersonInput, now = Date.now()): HoldState {
    const state = this.current;
    if (state.mode === "taken") return state;
    // Delivery 3: the person AT this Computer acts on a page a window elsewhere holds: the first
    // click here takes it, as it takes it from the agents; that window's hold ends.
    if (this.remote) {
      this.remote = null;
      this.holderChanged();
    }
    this.touched = true;
    if (kind === "text") return this.take("typed");
    if (kind === "submit") return this.take("submitted");
    // A quiet gap ends a burst of input: only one that goes on without pausing is real use.
    const since = state.mode === "held" && now - state.last < this.quiet ? state.since : now;
    if (now - since >= this.sustain) return this.take("sustained");
    this.set({ mode: "held", since, last: now, until: now + this.quiet, field: false });
    this.arm(this.quiet);
    return this.current;
  }
  /** «Tienila»: the person keeps the page. */
  keep() {
    // Delivery 3: never over a window elsewhere's hold (each holder acts only on its own).
    if (this.remote) return;
    if (this.current.mode !== "taken") this.take("kept");
  }
  /** «Restituisci all'agente»: the page goes back now, held or taken. */
  handBack() {
    this.era++;
    if (this.current.mode === "agent") return;
    this.clear();
    this.touched = true;
    this.set({ mode: "agent" });
  }
  /** A new turn, or the end of one: the page is nobody's but the next run's (a window elsewhere's hold too). */
  reset() {
    this.era++;
    this.clear();
    this.touched = false;
    if (this.remote) {
      this.remote = null;
      this.holderChanged();
    }
    if (this.current.mode !== "agent") this.set({ mode: "agent" });
  }
  /** Once per touch: whether the agent's next result says the person used the page. */
  note() {
    if (!this.touched || !this.free) return false;
    this.touched = false;
    return true;
  }
  /**
   * Resolves when the agent may act on the page, at once if it may now. Fails when the page
   * became the person's, when it is still held after `waitMs`, or when `signal` aborts.
   */
  async whenFree(signal: AbortSignal, waitMs = HOLD_WAIT_MS): Promise<{ waitedMs: number }> {
    const start = Date.now();
    for (;;) {
      signal.throwIfAborted();
      const state = this.current;
      const waitedMs = Date.now() - start;
      // Delivery 3: a window elsewhere holds the page: what the person here keeping it gives.
      if (this.remote) {
        if (!this.wanted) {
          this.wanted = true;
          this.options.onHolder?.(this.holder, this.control);
        }
        throw takenError("kept");
      }
      if (state.mode === "agent") return { waitedMs };
      if (state.mode === "taken") throw takenError(state.reason);
      if (waitedMs >= waitMs) throw heldError(state, waitedMs);
      await new Promise<void>((resolve, reject) => {
        const done = () => {
          cleanup();
          resolve();
        };
        const abort = () => {
          cleanup();
          reject(signal.reason);
        };
        const timer = setTimeout(done, waitMs - waitedMs);
        const cleanup = () => {
          clearTimeout(timer);
          this.waiters.delete(done);
          signal.removeEventListener("abort", abort);
        };
        this.waiters.add(done);
        signal.addEventListener("abort", abort, { once: true });
      });
    }
  }
  /** The page closed: a command waiting for it goes on, and finds it closed. */
  dispose() {
    this.era++;
    this.clear();
    this.current = { mode: "agent" };
    this.remote = null;
    for (const wake of [...this.waiters]) wake();
  }
  private take(reason: TakenReason) {
    this.clear();
    this.set({ mode: "taken", reason });
    return this.current;
  }
  private set(state: HoldState) {
    const previous = this.current;
    this.current = state;
    for (const wake of [...this.waiters]) wake();
    this.options.onChange?.(state, previous);
    // Delivery 3: from the agents to the person here or back is a change of holder (held and taken are both theirs).
    if (!this.remote && (previous.mode === "agent") !== (state.mode === "agent")) this.holderChanged();
  }
  /** Delivery 3: a new control generation, said. */
  private holderChanged() {
    this.control++;
    this.wanted = false;
    this.options.onHolder?.(this.holder, this.control);
  }
  private arm(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.quietTime(), ms);
  }
  private clear() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
  /**
   * The quiet time passed: the page goes back, unless a field of the person's with text has the
   * focus and they gave some input within HOLD_FIELD_MS; past that, it goes back all the same.
   */
  private async quietTime() {
    this.timer = undefined;
    const state = this.current;
    if (state.mode !== "held") return;
    let field = false;
    try {
      field = (await this.options.fieldInUse?.()) ?? false;
    } catch {
      field = false;
    }
    const now = this.current;
    // The person acted again while the page was read, or it changed hands: that decides.
    if (now.mode !== "held" || now.last !== state.last || this.timer) return;
    const left = now.last + this.fieldLimit - Date.now();
    if (field && left > 0) {
      const next = Math.min(this.quiet, left);
      this.set({ ...now, until: Date.now() + next, field: true });
      this.arm(next);
      return;
    }
    this.set({ mode: "agent" });
  }
}
