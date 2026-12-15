import { t } from "@cadrega/i18n";
import type { FromBroker } from "../../packages/connect/src/control-protocol";
import { CATALOG_MAX_ROWS, catalogOrder, type Asked, type CatalogActivity, type CatalogBots, type CatalogProjects, type CatalogPulse, type CatalogRow } from "../../packages/contracts/src/catalog";
import type { MachineKind } from "../../packages/contracts/src/index";
import { navigationOf, type UnifiedComputerSnapshot, type UnifiedNavigateEvent, type UnifiedSelectionReport, type UnifiedSnapshot, type UnifiedTarget, type UnifiedViewState } from "../../packages/contracts/src/unified-window";

/**
 * The standalone desktop's one window on every paired Computer (Windows and Linux, Wave 10): its
 * state, and nothing else. No Electron, no process, no file: unified-window.ts feeds it what the
 * broker says (`receive`), what the person chooses (`select`, `closeView`), how each Computer's
 * client starts and ends (`viewReady`, `viewEnded`), and does what it answers (`UnifiedEffect`).
 *
 * - Keyed by pin alone; every catalog frame is checked against that pin's pairing (its incarnation)
 *   and generation, as the shell's own reader checks them (control-protocol.ts): a frame of an older
 *   generation, or of another incarnation, is dropped where it arrives.
 * - Lazy: no Computer's client nor view is started until the person chooses that Computer; a client
 *   restarts by itself only for a Computer whose view was asked for and not closed since.
 * - The restart rule of the native shell (apps/shell/src/computer_helpers.rs): code 3 (its core
 *   changed) started again at most RESTARTS times in RESTART_WINDOW_MS; code 0 asked (nothing
 *   restarts); code 2 not reached (started again once the broker says it is reachable); codes 4 (its
 *   key) and 5 (its wire) for good, until its pairing changes. A Computer retired, removed, whose
 *   access is not confirmed or whose wire is another loses its view at once, and the window falls
 *   back to this machine's own pages when it was the one shown.
 */

/** A view nobody has looked at for this long is let go (`idleEvictions`). */
export const IDLE_EVICT_MS = 15 * 60_000;
/** Restarts of one Computer's client after its core changed, within RESTART_WINDOW_MS (computer_helpers.rs `RESTARTS`). */
export const RESTARTS = 3;
export const RESTART_WINDOW_MS = 60_000;
/** The most overlays the host page may hold open at once: a defensive bound on its tokens. */
export const OVERLAY_TOKENS_MAX = 64;

/** Why a Computer's client is not running (computer_helpers.rs `Ended`, plus what the broker says). */
export type ViewEnded = "asked" | "unreachable" | "key" | "version" | "too-often" | "failed" | "access" | "retired";

/** What unified-window.ts does for the state. */
export type UnifiedEffect =
  /** Start that Computer's client, then its view. */
  | { kind: "start"; pin: string }
  /** Stop that Computer's client and destroy its view, at once (a start of a pin already running replaces it). */
  | { kind: "teardown"; pin: string; why: ViewEnded }
  /** Take that Computer's page there, once it can hear it. */
  | { kind: "navigate"; pin: string; nav: UnifiedNavigateEvent };

type Status = Extract<FromBroker, { type: "computers" }>["list"][number]["status"];
type Generation = { start: string; n: number };

interface View {
  state: UnifiedViewState;
  error?: string;
  ended?: ViewEnded;
  /** Asked for by the person and not closed since: only such a view restarts by itself. */
  wanted: boolean;
  /** Ended by its client for good (code 4, its key; code 5, its wire): refused until its pairing changes. */
  terminal?: "key" | "version";
  /** The restarts after a core change, within RESTART_WINDOW_MS. */
  restarts: number[];
  lastUsed: number;
}

interface Computer {
  pin: string;
  name: string;
  incarnation: string;
  machine?: MachineKind;
  status: Status;
  generation?: Generation;
  live: boolean;
  rows: Map<string, CatalogRow>;
  total: number;
  projects?: CatalogProjects;
  activity?: CatalogActivity;
  bots?: CatalogBots;
  pulses: Map<string, CatalogPulse>;
  view: View;
  selection?: UnifiedSelectionReport;
}

/** What the person reads of a client's end, never more (no token, no address). */
function endedWords(code: ViewEnded): string {
  switch (code) {
    case "asked": return t("desktop.unified.ended.asked");
    case "unreachable": return t("desktop.unified.ended.unreachable");
    case "key": return t("desktop.unified.ended.key");
    case "version": return t("desktop.unified.ended.version");
    case "too-often": return t("desktop.unified.ended.tooOften");
    case "failed": return t("desktop.unified.ended.failed");
    case "access": return t("desktop.unified.ended.access");
    case "retired": return t("desktop.unified.ended.retired");
  }
}

/** Whether a row shows work under way or something that waits for the person: its view is never let go for idleness. */
export function rowBusy(row: CatalogRow, pulse?: CatalogPulse): boolean {
  if (row.waiting || row.asked || row.runId) return true;
  if (row.state === "running" || row.state === "approval" || row.state === "cancelling") return true;
  if (row.orchestra?.live || row.orchestra?.pending) return true;
  return !!pulse && pulse.doing !== "idle";
}

/** Whether an access state closes a Computer to this machine (not «ok», not yet known). */
const accessRefused = (state: Status["access"]["state"]) => state === "unconfirmed" || state === "removed" || state === "unreadable";

export class UnifiedWindowState {
  private computers = new Map<string, Computer>();
  private active: UnifiedTarget = { kind: "here" };
  private overlays = new Set<string>();
  private changes = 0;
  private readonly now: () => number;

  constructor(readonly enabled: boolean, options: { now?: () => number } = {}) {
    this.now = options.now ?? Date.now;
  }

  /** Moves at every change of the snapshot: unified-window.ts publishes when it moved. */
  get revision() {
    return this.changes;
  }

  private changed() {
    this.changes++;
  }

  // ── The broker ───────────────────────────────────────────────────────────────────────────────

  /** One message of the broker's control socket, already read with `fromBrokerSchema`. */
  receive(message: FromBroker): UnifiedEffect[] {
    switch (message.type) {
      case "computers":
        return this.computersSaid(message.list);
      case "catalog":
        return this.baseline(message);
      case "rows":
        return this.delta(message);
      case "pulse":
        return this.pulse(message);
      default:
        // welcome, leases and writes: the shell's native reader's, never this window's.
        return [];
    }
  }

  /**
   * The broker went (its process ended, or its socket closed): every catalog is no longer live,
   * its rows kept as last known. The views keep running (each Computer's client is its own).
   */
  brokerGone() {
    let moved = false;
    for (const c of this.computers.values())
      if (c.live || c.pulses.size) {
        c.live = false;
        c.pulses.clear();
        c.activity = undefined;
        moved = true;
      }
    if (moved) this.changed();
  }

  private computersSaid(list: Extract<FromBroker, { type: "computers" }>["list"]): UnifiedEffect[] {
    const effects: UnifiedEffect[] = [];
    const listed = new Set(list.map((c) => c.computer));
    // A pairing gone: its view at once, and the Computer out of the window.
    for (const [pin, c] of this.computers)
      if (!listed.has(pin)) {
        effects.push(...this.endView(c, "retired"));
        this.computers.delete(pin);
        this.changed();
      }
    const ordered = new Map<string, Computer>();
    for (const said of list) {
      let c = this.computers.get(said.computer);
      if (c && c.incarnation !== said.incarnation) {
        // The pairing was replaced: everything of the old one goes, its view first.
        effects.push(...this.endView(c, "retired"));
        c = undefined;
      }
      if (!c) {
        c = { pin: said.computer, name: said.name, incarnation: said.incarnation, status: said.status, live: false, rows: new Map(), total: 0, pulses: new Map(), view: { state: "closed", wanted: false, restarts: [], lastUsed: 0 } };
        this.changed();
      }
      const before = JSON.stringify([c.name, c.machine, c.status]);
      c.name = said.name;
      if (said.machine) c.machine = said.machine;
      c.status = said.status;
      if (JSON.stringify([c.name, c.machine, c.status]) !== before) this.changed();
      ordered.set(c.pin, c);
      // Access not confirmed, or another wire: its view goes at once (shown again once the broker says otherwise).
      if (accessRefused(said.status.access.state)) effects.push(...this.endView(c, "access"));
      else if (said.status.version.state === "other") effects.push(...this.endView(c, "version"));
      else {
        // The broker's word changed back: what it alone had refused is no longer said.
        if (c.view.state === "error" && !c.view.terminal && (c.view.ended === "access" || c.view.ended === "version")) {
          c.view.state = "closed";
          c.view.ended = undefined;
          c.view.error = undefined;
          this.changed();
        }
        // Reachable again: a client that was not reached at its start is started again, if still wanted.
        if (said.status.reach.state === "reachable" && c.view.ended === "unreachable" && c.view.wanted) effects.push(...this.startView(c));
      }
    }
    this.computers = ordered;
    return effects;
  }

  /** Whether a frame names this Computer's current pairing, and a generation not older than the one held. */
  private fenced(message: { computer: string; incarnation: string; generation: Generation }, exact: boolean): Computer | undefined {
    const c = this.computers.get(message.computer);
    if (!c || c.incarnation !== message.incarnation) return undefined;
    const held = c.generation;
    if (!held) return exact ? undefined : c;
    // Another start of the broker: its generations count again from its own start.
    if (held.start !== message.generation.start) return exact ? undefined : c;
    if (exact ? message.generation.n !== held.n : message.generation.n < held.n) return undefined;
    return c;
  }

  private baseline(m: Extract<FromBroker, { type: "catalog" }>): UnifiedEffect[] {
    const c = this.fenced(m, false);
    if (!c) return [];
    c.generation = { ...m.generation };
    c.rows = new Map(m.rows.slice(0, CATALOG_MAX_ROWS).map((row) => [row.id, row]));
    c.total = Math.max(m.total, c.rows.size);
    c.live = m.live;
    // On a baseline the block present is the block, absent is none; activity, pulses and Bots only while live.
    c.projects = m.projects;
    c.activity = m.live ? m.activity : undefined;
    c.bots = m.live ? m.bots : undefined;
    c.pulses = new Map();
    if (m.live && m.pulses) for (const [chat, pulse] of Object.entries(m.pulses)) if (c.rows.has(chat)) c.pulses.set(chat, pulse);
    this.changed();
    return [];
  }

  private delta(m: Extract<FromBroker, { type: "rows" }>): UnifiedEffect[] {
    const c = this.fenced(m, true);
    // A change before its baseline, or of another generation, is no change of anything held.
    if (!c || !c.live) return [];
    const rows = new Map(c.rows);
    for (const id of m.remove ?? []) rows.delete(id);
    for (const row of m.upsert) rows.set(row.id, row);
    // The limit holds across deltas, or the frame is not the broker's: one past it is not applied.
    if (rows.size > CATALOG_MAX_ROWS) return [];
    c.rows = rows;
    for (const id of m.remove ?? []) c.pulses.delete(id);
    c.total = Math.max(m.total, rows.size);
    // On a delta the block present replaces, absent keeps.
    if (m.projects !== undefined) c.projects = m.projects;
    if (m.activity !== undefined) c.activity = m.activity;
    if (m.bots !== undefined) c.bots = m.bots;
    this.changed();
    return [];
  }

  private pulse(m: Extract<FromBroker, { type: "pulse" }>): UnifiedEffect[] {
    const c = this.fenced(m, true);
    if (!c || !c.live || !c.rows.has(m.chat)) return [];
    if (m.pulse) c.pulses.set(m.chat, m.pulse);
    else if (!c.pulses.delete(m.chat)) return [];
    this.changed();
    return [];
  }

  /**
   * The pairings on disk, as the folder says them now (unified-window.ts reads it): a Computer the
   * broker still lists whose file is gone loses its view at once, before the broker's next word.
   */
  pairingsOnDisk(pins: ReadonlySet<string>): UnifiedEffect[] {
    const effects: UnifiedEffect[] = [];
    for (const [pin, c] of this.computers)
      if (!pins.has(pin)) {
        effects.push(...this.endView(c, "retired"));
        this.computers.delete(pin);
        this.changed();
      }
    return effects;
  }

  // ── The person ───────────────────────────────────────────────────────────────────────────────

  /** What the window shows now. A Computer that cannot be shown is refused, with why. */
  select(target: UnifiedTarget): UnifiedEffect[] {
    if (target.kind === "here") {
      if (this.active.kind !== "here") {
        this.active = { kind: "here" };
        this.changed();
      }
      return [];
    }
    if (!this.enabled) throw new Error(t("desktop.unified.notShowingComputers"));
    const c = this.computers.get(target.pin);
    if (!c) throw new Error(t("core.computer.notPaired"));
    const refusal = this.refusal(c);
    if (refusal) throw new Error(refusal);
    const effects: UnifiedEffect[] = [];
    this.active = { ...target };
    c.view.wanted = true;
    c.view.lastUsed = this.now();
    // Lazy: its client and view start at its first choice, or again after an end a new start may cure.
    if (c.view.state === "closed" || c.view.state === "error") effects.push(...this.startView(c, true));
    const nav = navigationOf(target);
    if (nav) effects.push({ kind: "navigate", pin: c.pin, nav });
    this.changed();
    return effects;
  }

  /** That Computer's view and client closed by the person: nothing restarts them. */
  closeView(pin: string): UnifiedEffect[] {
    const c = this.computers.get(pin);
    if (!c) return [];
    c.view.wanted = false;
    return this.endView(c, "asked");
  }

  /** The host's overlays, counted by token: while any is open the embedded view is hidden. */
  setOverlay(token: string, open: boolean) {
    const before = this.overlays.size > 0;
    if (open) {
      if (this.overlays.size < OVERLAY_TOKENS_MAX || this.overlays.has(token)) this.overlays.add(token);
    } else this.overlays.delete(token);
    if (before !== this.overlays.size > 0) this.changed();
  }

  get overlayHidden() {
    return this.overlays.size > 0;
  }

  /** The host page's document went (a reload): its overlays went with it. */
  resetOverlays() {
    if (!this.overlays.size) return;
    this.overlays.clear();
    this.changed();
  }

  /** What an embedded page said it shows. */
  setSelection(pin: string, report: UnifiedSelectionReport) {
    const c = this.computers.get(pin);
    if (!c) return;
    if (JSON.stringify(c.selection) === JSON.stringify(report)) return;
    c.selection = { ...report };
    c.view.lastUsed = this.now();
    this.changed();
  }

  /** The person used that Computer's view (a click, a key): its idle time starts again. */
  touch(pin: string) {
    const c = this.computers.get(pin);
    if (c) c.view.lastUsed = this.now();
  }

  // ── Each Computer's client ───────────────────────────────────────────────────────────────────

  /** Its client said it is ready, and its view is loading its page. */
  viewReady(pin: string) {
    const c = this.computers.get(pin);
    if (!c || c.view.state !== "starting") return;
    c.view.state = "ready";
    c.view.error = undefined;
    c.view.ended = undefined;
    this.changed();
  }

  /**
   * Its client ended (`code`: its exit code, null for a signal), before or after it was ready.
   * Not asked by this state (a teardown already said its own end): the native shell's rule.
   */
  viewEnded(pin: string, code: number | null): UnifiedEffect[] {
    const c = this.computers.get(pin);
    if (!c || (c.view.state !== "starting" && c.view.state !== "ready")) return [];
    const now = this.now();
    switch (code) {
      case 3: {
        c.view.restarts = c.view.restarts.filter((at) => now - at < RESTART_WINDOW_MS);
        if (c.view.wanted && c.view.restarts.length < RESTARTS) {
          c.view.restarts.push(now);
          return this.startView(c, false, true);
        }
        return this.endView(c, "too-often");
      }
      case 0:
        return this.endView(c, "asked");
      case 2:
        return this.endView(c, "unreachable");
      case 4:
        c.view.terminal = "key";
        return this.endView(c, "key");
      case 5:
        c.view.terminal = "version";
        return this.endView(c, "version");
      default:
        return this.endView(c, "failed");
    }
  }

  /**
   * The views nobody has used for IDLE_EVICT_MS, to let go: never the one shown, never one
   * starting, never one whose Computer has work under way or something waiting for the person.
   */
  idleEvictions(now = this.now()): string[] {
    const out: string[] = [];
    const shown = this.active.kind === "computer" ? this.active.pin : undefined;
    for (const c of this.computers.values()) {
      if (c.view.state !== "ready" || c.pin === shown) continue;
      if (now - c.view.lastUsed < IDLE_EVICT_MS) continue;
      if (this.busy(c)) continue;
      out.push(c.pin);
    }
    return out;
  }

  /** Let go for idleness: closed as the person would close it, nothing restarts it until chosen again. */
  evict(pin: string): UnifiedEffect[] {
    const c = this.computers.get(pin);
    if (!c || !this.idleEvictions().includes(pin)) return [];
    c.view.wanted = false;
    return this.endView(c, "asked");
  }

  private busy(c: Computer) {
    if (c.activity && (c.activity.working > 0 || c.activity.waiting > 0)) return true;
    for (const row of c.rows.values()) if (rowBusy(row, c.pulses.get(row.id))) return true;
    return false;
  }

  /** Why a Computer cannot be shown now, or nothing. */
  private refusal(c: Computer): string | undefined {
    if (c.view.terminal) return endedWords(c.view.terminal);
    if (accessRefused(c.status.access.state)) return endedWords("access");
    if (c.status.version.state === "other") return endedWords("version");
    return undefined;
  }

  private startView(c: Computer, chosen = false, restart = false): UnifiedEffect[] {
    // A Computer that cannot be shown starts nothing, whoever asks.
    if (this.refusal(c)) return [];
    if (!chosen && !restart && !c.view.wanted) return [];
    c.view.state = "starting";
    c.view.error = undefined;
    c.view.ended = undefined;
    this.changed();
    return [{ kind: "start", pin: c.pin }];
  }

  /** Its view ended for `why`: torn down at once, and the window back here when it was shown and cannot come back by itself. */
  private endView(c: Computer, why: ViewEnded): UnifiedEffect[] {
    const running = c.view.state === "starting" || c.view.state === "ready";
    const keepsError = why !== "asked";
    const state: UnifiedViewState = keepsError ? "error" : "closed";
    const fallback = why === "asked" || why === "key" || why === "version" || why === "access" || why === "retired";
    // A Computer removed or replaced, its access refused, its key or wire another: the window falls back here.
    if (fallback && this.active.kind === "computer" && this.active.pin === c.pin) {
      this.active = { kind: "here" };
      this.changed();
    }
    if (why === "key" || why === "version" || why === "access" || why === "retired") c.view.wanted = false;
    if (c.view.state !== state || c.view.ended !== why) {
      c.view.state = state;
      c.view.ended = why;
      c.view.error = keepsError ? endedWords(why) : undefined;
      this.changed();
    }
    return running ? [{ kind: "teardown", pin: c.pin, why }] : [];
  }

  // ── What the host page reads ─────────────────────────────────────────────────────────────────

  /**
   * The window is on another Computer (chosen, whatever its view's state): this machine's own
   * floating chat, drawn over its own pages (chat-overlay.ts), has nothing to float over.
   */
  get away(): boolean {
    return this.active.kind === "computer";
  }

  /** The pin whose view is on screen now, if any: the one shown, ready, not under an overlay. */
  shownPin(): string | undefined {
    if (this.active.kind !== "computer" || this.overlayHidden) return undefined;
    const c = this.computers.get(this.active.pin);
    return c?.view.state === "ready" ? c.pin : undefined;
  }

  /** The pins whose client should be running now (starting or ready). */
  runningPins(): string[] {
    return [...this.computers.values()].filter((c) => c.view.state === "starting" || c.view.state === "ready").map((c) => c.pin);
  }

  has(pin: string) {
    return this.computers.has(pin);
  }

  nameOf(pin: string) {
    return this.computers.get(pin)?.name;
  }

  snapshot(): UnifiedSnapshot {
    return {
      enabled: this.enabled,
      active: { ...this.active },
      overlayHidden: this.overlayHidden,
      computers: [...this.computers.values()].map((c) => this.computerSnapshot(c)),
    };
  }

  private computerSnapshot(c: Computer): UnifiedComputerSnapshot {
    const rows = [...c.rows.values()].sort(catalogOrder);
    const waitingIds: string[] = [];
    const asked: Record<string, Asked> = {};
    for (const row of rows) {
      if (row.waiting) waitingIds.push(row.id);
      if (row.asked) asked[row.id] = { ...(row.asked.since !== undefined ? { since: row.asked.since } : {}), permission: row.asked.permission === true };
    }
    const s = c.status;
    return {
      pin: c.pin,
      name: c.name,
      ...(c.machine ? { machine: c.machine } : {}),
      reach: { state: s.reach.state, ...(s.reach.road ? { road: s.reach.road } : {}) },
      access: { state: s.access.state },
      version: { state: s.version.state, ...(s.version.older ? { olderSide: s.version.older } : {}), ...(s.version.there ? { release: s.version.there } : {}) },
      readable: !this.refusal(c) && c.view.ended !== "too-often",
      live: c.live,
      rows,
      total: Math.max(c.total, rows.length),
      ...(c.projects ? { projects: c.projects } : {}),
      ...(c.bots ? { bots: c.bots } : {}),
      ...(c.activity ? { activity: c.activity } : {}),
      ...(c.live && c.pulses.size ? { pulses: Object.fromEntries(c.pulses) } : {}),
      waitingIds,
      asked,
      viewState: c.view.state,
      ...(c.view.error ? { viewError: c.view.error } : {}),
      ...(c.selection ? { selection: { ...c.selection } } : {}),
      incarnation: c.incarnation,
      ...(c.generation ? { generation: c.generation.n } : {}),
    };
  }
}
