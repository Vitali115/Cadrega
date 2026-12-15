import { describe, expect, it } from "vitest";
import { fromBrokerSchema, type FromBroker } from "../../packages/connect/src/control-protocol";
import { CATALOG_MAX_ROWS } from "../../packages/contracts/src/catalog";
import { unifiedSnapshotSchema } from "../../packages/contracts/src/unified-window";
import { IDLE_EVICT_MS, OVERLAY_TOKENS_MAX, RESTARTS, RESTART_WINDOW_MS, UnifiedWindowState, rowBusy } from "./unified-window-state";

/**
 * The one window's state (unified-window-state.ts), alone: the broker's frames as the broker sends
 * them (each read with its own schema first), the person's choices, each client's end. No Electron,
 * no process: the effects it answers are what unified-window.ts would do.
 */
const A = "A".repeat(43);
const B = "B".repeat(43);
const START = "0123456789abcdef";
const OTHER_START = "fedcba9876543210";
const INC = "1:2:3";

type Status = Extract<FromBroker, { type: "computers" }>["list"][number]["status"];
const status = (over: Partial<{ reach: Status["reach"]; access: Status["access"]; version: Status["version"] }> = {}): Status => ({
  reach: { state: "reachable", road: "direct" },
  access: { state: "ok" },
  version: { state: "same", here: "3.5" },
  ...over,
});
const said = (value: unknown) => fromBrokerSchema.parse(value);
const computers = (...list: Array<[string, string, Status?, string?]>) =>
  said({ type: "computers", list: list.map(([pin, incarnation, st, name]) => ({ computer: pin, name: name ?? `PC ${pin[0]}`, incarnation, status: st ?? status() })) });
const row = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: `chat ${id}`, cwd: "/w", provider: "codex", state: "idle", updatedAt: 100, waiting: false, ...extra });
const catalog = (pin: string, n: number, rows: unknown[], extra: Record<string, unknown> = {}) =>
  said({ type: "catalog", computer: pin, incarnation: INC, generation: { start: START, n }, live: true, total: rows.length, rows, ...extra });
const delta = (pin: string, n: number, upsert: unknown[], extra: Record<string, unknown> = {}) =>
  said({ type: "rows", computer: pin, incarnation: INC, generation: { start: START, n }, upsert, total: 0, ...extra });

function rig(enabled = true) {
  let now = 1_000_000;
  const state = new UnifiedWindowState(enabled, { now: () => now });
  return { state, at: (t: number) => (now = t), get now() { return now; }, advance: (ms: number) => (now += ms) };
}
const ids = (state: UnifiedWindowState, pin: string) => state.snapshot().computers.find((c) => c.pin === pin)!.rows.map((r) => r.id);
const view = (state: UnifiedWindowState, pin: string) => state.snapshot().computers.find((c) => c.pin === pin)!;

describe("lazy views", () => {
  it("lists the paired Computers and starts nothing until one is chosen", () => {
    const { state } = rig();
    expect(state.receive(computers([A, INC], [B, INC]))).toEqual([]);
    expect(state.receive(catalog(A, 0, [row("c1")]))).toEqual([]);
    const snap = state.snapshot();
    expect(unifiedSnapshotSchema.parse(snap)).toBeTruthy();
    expect(snap.active).toEqual({ kind: "here" });
    expect(snap.computers.map((c) => [c.pin, c.viewState, c.readable])).toEqual([[A, "closed", true], [B, "closed", true]]);
    expect(state.runningPins()).toEqual([]);
  });

  it("starts that Computer's client at its first choice, and takes its page to the chat or Bot chosen", () => {
    const { state } = rig();
    state.receive(computers([A, INC]));
    expect(state.select({ kind: "computer", pin: A, chatId: "c1", action: "chat" })).toEqual([
      { kind: "start", pin: A },
      { kind: "navigate", pin: A, nav: { chatId: "c1", action: "chat" } },
    ]);
    expect(view(state, A).viewState).toBe("starting");
    expect(state.shownPin()).toBeUndefined();
    state.viewReady(A);
    expect(state.shownPin()).toBe(A);
    // Chosen again with a Bot: no second start, only the navigation.
    expect(state.select({ kind: "computer", pin: A, botId: "bot1", action: "bot" })).toEqual([{ kind: "navigate", pin: A, nav: { botId: "bot1", action: "bot" } }]);
    // Back here: the view stays, hidden.
    expect(state.select({ kind: "here" })).toEqual([]);
    expect(state.shownPin()).toBeUndefined();
    expect(state.runningPins()).toEqual([A]);
  });

  it("refuses a Computer that is not paired, and every Computer in a window that shows none", () => {
    const { state } = rig();
    expect(() => state.select({ kind: "computer", pin: A })).toThrow(/non è abbinato/);
    const off = rig(false).state;
    off.receive(computers([A, INC]));
    expect(() => off.select({ kind: "computer", pin: A })).toThrow(/non mostra/);
    expect(off.snapshot().enabled).toBe(false);
  });
});

describe("the broker's frames, fenced by pairing and generation", () => {
  it("drops a frame of an older generation, of another pairing, or a change before its baseline", () => {
    const { state } = rig();
    state.receive(computers([A, INC]));
    // A change before any baseline: nothing held moves.
    state.receive(delta(A, 2, [row("early")]));
    expect(ids(state, A)).toEqual([]);
    state.receive(catalog(A, 2, [row("c1"), row("c2")]));
    expect(view(state, A).generation).toBe(2);
    // An older baseline and an older delta: dropped.
    state.receive(catalog(A, 1, [row("old")]));
    state.receive(delta(A, 1, [row("old")]));
    expect(ids(state, A).sort()).toEqual(["c1", "c2"]);
    // Another incarnation: not this pairing's.
    state.receive(said({ ...catalog(A, 9, [row("x")]), incarnation: "9:9:9" }));
    expect(ids(state, A).sort()).toEqual(["c1", "c2"]);
    // A delta of a newer generation before its baseline: dropped too.
    state.receive(delta(A, 3, [row("ahead")]));
    expect(ids(state, A)).not.toContain("ahead");
    // A Computer nobody paired: nothing.
    state.receive(catalog(B, 0, [row("b")]));
    expect(state.snapshot().computers.map((c) => c.pin)).toEqual([A]);
  });

  it("takes another broker start's baseline, and drops the old start's changes after it", () => {
    const { state } = rig();
    state.receive(computers([A, INC]));
    state.receive(catalog(A, 7, [row("c1")]));
    state.receive(said({ ...catalog(A, 0, [row("n1")]), generation: { start: OTHER_START, n: 0 } }));
    expect(ids(state, A)).toEqual(["n1"]);
    state.receive(delta(A, 7, [row("late")]));
    expect(ids(state, A)).toEqual(["n1"]);
  });

  it("merges upserts and removals, projects, activity and Bots as the broker says them", () => {
    const { state } = rig();
    state.receive(computers([A, INC]));
    const projects = { items: [{ cwd: "/w", pinned: true, hidden: false, chats: 2, origin: null, upstream: null, branch: "main" }], total: 1, defaultCwd: "/w" };
    state.receive(catalog(A, 1, [row("c1"), row("c2"), row("bot1", { bot: { name: "Ada", label: "aiuto", shape: "pebble", color: "blue" } })], { projects, activity: { working: 0, waiting: 0 }, bots: { total: 1 }, pulses: { bot1: { doing: "idle", at: 5 } } }));
    let snap = view(state, A);
    expect(snap.projects).toEqual(projects);
    expect(snap.bots).toEqual({ total: 1 });
    expect(snap.rows.find((r) => r.id === "bot1")?.bot).toMatchObject({ name: "Ada", shape: "pebble", color: "blue" });
    expect(snap.pulses).toEqual({ bot1: { doing: "idle", at: 5 } });
    state.receive(said({ type: "pulse", computer: A, incarnation: INC, generation: { start: START, n: 1 }, chat: "bot1", pulse: { doing: "tool", tool: "shell", at: 6 } }));
    expect(view(state, A).pulses?.bot1?.doing).toBe("tool");
    // A delta: present replaces, absent keeps.
    state.receive(delta(A, 1, [row("c3")], { remove: ["c1", "bot1"], activity: { working: 1, waiting: 0 }, total: 3 }));
    snap = view(state, A);
    expect(snap.rows.map((r) => r.id).sort()).toEqual(["c2", "c3"]);
    expect(snap.projects).toEqual(projects);
    expect(snap.activity).toEqual({ working: 1, waiting: 0 });
    expect(snap.bots).toEqual({ total: 1 });
    // The removed Bot's pulse went with its row.
    expect(snap.pulses).toBeUndefined();
    // A pulse of a chat not held: nothing.
    const before = state.revision;
    state.receive(said({ type: "pulse", computer: A, incarnation: INC, generation: { start: START, n: 1 }, chat: "nope", pulse: null }));
    expect(state.revision).toBe(before);
  });

  it("never holds more than CATALOG_MAX_ROWS rows: a delta past it is not applied", () => {
    const { state } = rig();
    state.receive(computers([A, INC]));
    const full = Array.from({ length: CATALOG_MAX_ROWS }, (_, i) => row(`r${i}`));
    state.receive(catalog(A, 1, full));
    expect(ids(state, A)).toHaveLength(CATALOG_MAX_ROWS);
    state.receive(delta(A, 1, [row("one-more")]));
    expect(ids(state, A)).not.toContain("one-more");
    // A delta that removes as many as it adds stays within the bound, and is applied.
    state.receive(delta(A, 1, [row("one-more")], { remove: ["r0"] }));
    expect(ids(state, A)).toContain("one-more");
    expect(ids(state, A)).toHaveLength(CATALOG_MAX_ROWS);
  });

  it("says which chats wait for the person, and their own open approvals", () => {
    const { state } = rig();
    state.receive(computers([A, INC]));
    state.receive(catalog(A, 1, [row("w1", { waiting: true, asked: { since: 42, permission: true } }), row("w2", { waiting: true, asked: {} }), row("calm")]));
    const snap = view(state, A);
    expect(snap.waitingIds.sort()).toEqual(["w1", "w2"]);
    expect(snap.asked).toEqual({ w1: { since: 42, permission: true }, w2: { permission: false } });
  });

  it("keeps a catalog as last known, no longer live, when the broker goes", () => {
    const { state } = rig();
    state.receive(computers([A, INC]));
    state.receive(catalog(A, 1, [row("c1")], { activity: { working: 1, waiting: 0 }, pulses: { c1: { doing: "tool", at: 1 } } }));
    state.brokerGone();
    const snap = view(state, A);
    expect([snap.live, snap.activity, snap.pulses, snap.rows.length]).toEqual([false, undefined, undefined, 1]);
  });
});

describe("a Computer that goes, changes or is closed to this machine loses its view at once", () => {
  function shown() {
    const r = rig();
    r.state.receive(computers([A, INC], [B, INC]));
    r.state.select({ kind: "computer", pin: A });
    r.state.viewReady(A);
    return r;
  }

  it("its pairing replaced (another incarnation): torn down, the window back here", () => {
    const { state } = shown();
    expect(state.receive(computers([A, "5:5:5"], [B, INC]))).toEqual([{ kind: "teardown", pin: A, why: "retired" }]);
    expect(state.snapshot().active).toEqual({ kind: "here" });
    expect(view(state, A)).toMatchObject({ viewState: "closed", incarnation: "5:5:5", readable: true });
  });

  it("its pairing gone: torn down, out of the window", () => {
    const { state } = shown();
    expect(state.receive(computers([B, INC]))).toEqual([{ kind: "teardown", pin: A, why: "retired" }]);
    expect(state.snapshot()).toMatchObject({ active: { kind: "here" } });
    expect(state.has(A)).toBe(false);
  });

  it("its file gone from the folder before the broker says so: the same", () => {
    const { state } = shown();
    expect(state.pairingsOnDisk(new Set([B]))).toEqual([{ kind: "teardown", pin: A, why: "retired" }]);
    expect(state.has(A)).toBe(false);
    expect(state.snapshot().active).toEqual({ kind: "here" });
  });

  for (const [what, st, why] of [
    ["its access not confirmed", status({ access: { state: "unconfirmed" } }), "access"],
    ["its access removed", status({ access: { state: "removed" } }), "access"],
    ["another wire", status({ version: { state: "other", here: "3.5", there: "3.4", older: "there" } }), "version"],
  ] as const) {
    it(`${what}: torn down, the window back here, refused until the broker says otherwise`, () => {
      const { state } = shown();
      expect(state.receive(computers([A, INC, st], [B, INC]))).toEqual([{ kind: "teardown", pin: A, why }]);
      expect(state.snapshot().active).toEqual({ kind: "here" });
      expect(view(state, A).readable).toBe(false);
      expect(() => state.select({ kind: "computer", pin: A })).toThrow();
      // The broker's word changes back: shown again on the person's choice, never by itself.
      expect(state.receive(computers([A, INC], [B, INC]))).toEqual([]);
      expect(view(state, A)).toMatchObject({ readable: true, viewState: "closed" });
      expect(state.select({ kind: "computer", pin: A })).toEqual([{ kind: "start", pin: A }]);
    });
  }

  it("closed by the person: torn down, back here, and nothing restarts it", () => {
    const { state } = shown();
    expect(state.closeView(A)).toEqual([{ kind: "teardown", pin: A, why: "asked" }]);
    expect(state.snapshot().active).toEqual({ kind: "here" });
    expect(state.receive(computers([A, INC], [B, INC]))).toEqual([]);
    // Its client's late end changes nothing.
    expect(state.viewEnded(A, 0)).toEqual([]);
  });
});

describe("the native shell's restart rule (computer_helpers.rs)", () => {
  function started() {
    const r = rig();
    r.state.receive(computers([A, INC]));
    r.state.select({ kind: "computer", pin: A });
    r.state.viewReady(A);
    return r;
  }

  it(`code 3: started again at most ${RESTARTS} times a minute, then said and left ended`, () => {
    const r = started();
    const t0 = r.now;
    for (let n = 0; n < RESTARTS; n++) {
      r.at(t0 + n * 1000);
      expect(r.state.viewEnded(A, 3), `restart ${n}`).toEqual([{ kind: "start", pin: A }]);
      r.state.viewReady(A);
    }
    r.at(t0 + 10_000);
    expect(r.state.viewEnded(A, 3)).toEqual([{ kind: "teardown", pin: A, why: "too-often" }]);
    expect(view(r.state, A)).toMatchObject({ viewState: "error", readable: false });
    // The window stays on it, saying why; the person may try again.
    expect(r.state.snapshot().active).toEqual({ kind: "computer", pin: A });
    r.at(t0 + RESTART_WINDOW_MS + 2000);
    expect(r.state.select({ kind: "computer", pin: A })).toEqual([{ kind: "start", pin: A }]);
    r.state.viewReady(A);
    // A minute after the first ones, restarts count from then.
    expect(r.state.viewEnded(A, 3)).toEqual([{ kind: "start", pin: A }]);
  });

  it("code 0: ended as asked, nothing restarts it, the window back here", () => {
    const r = started();
    expect(r.state.viewEnded(A, 0)).toEqual([{ kind: "teardown", pin: A, why: "asked" }]);
    expect(view(r.state, A).viewState).toBe("closed");
    expect(r.state.snapshot().active).toEqual({ kind: "here" });
  });

  it("code 2: not reached, started again once the broker says it is reachable, if still wanted", () => {
    const r = started();
    r.state.receive(computers([A, INC, status({ reach: { state: "unreachable" } })]));
    expect(r.state.viewEnded(A, 2)).toEqual([{ kind: "teardown", pin: A, why: "unreachable" }]);
    expect(view(r.state, A)).toMatchObject({ viewState: "error", readable: true });
    expect(r.state.snapshot().active).toEqual({ kind: "computer", pin: A });
    expect(r.state.receive(computers([A, INC, status({ reach: { state: "connecting" } })]))).toEqual([]);
    expect(r.state.receive(computers([A, INC]))).toEqual([{ kind: "start", pin: A }]);
    // Closed meanwhile instead: never started by itself.
    r.state.viewEnded(A, 2);
    r.state.closeView(A);
    expect(r.state.receive(computers([A, INC]))).toEqual([]);
  });

  for (const [code, terminal] of [[4, "key"], [5, "version"]] as const) {
    it(`code ${code}: for good, back here, refused until its pairing changes`, () => {
      const r = started();
      expect(r.state.viewEnded(A, code)).toEqual([{ kind: "teardown", pin: A, why: terminal }]);
      expect(r.state.snapshot().active).toEqual({ kind: "here" });
      expect(view(r.state, A)).toMatchObject({ viewState: "error", readable: false });
      expect(() => r.state.select({ kind: "computer", pin: A })).toThrow();
      // The broker reachable again does not cure it.
      expect(r.state.receive(computers([A, INC]))).toEqual([]);
      expect(() => r.state.select({ kind: "computer", pin: A })).toThrow();
      // Paired again (another incarnation): shown again.
      r.state.receive(computers([A, "8:8:8"]));
      expect(r.state.select({ kind: "computer", pin: A })).toEqual([{ kind: "start", pin: A }]);
    });
  }

  it("any other end (a crash, a signal): said, not started again", () => {
    const r = started();
    expect(r.state.viewEnded(A, null)).toEqual([{ kind: "teardown", pin: A, why: "failed" }]);
    expect(r.state.receive(computers([A, INC]))).toEqual([]);
    expect(view(r.state, A)).toMatchObject({ viewState: "error", readable: true });
  });
});

describe("idle eviction", () => {
  function two() {
    const r = rig();
    r.state.receive(computers([A, INC], [B, INC]));
    r.state.receive(catalog(B, 1, [row("b1")], { activity: { working: 0, waiting: 0 } }));
    r.state.select({ kind: "computer", pin: B });
    r.state.viewReady(B);
    r.state.select({ kind: "computer", pin: A });
    return r;
  }

  it(`lets go of a view nobody used for ${IDLE_EVICT_MS / 60_000} minutes, never the one shown nor one starting`, () => {
    const r = two();
    expect(r.state.idleEvictions()).toEqual([]);
    r.advance(IDLE_EVICT_MS);
    // A is shown and still starting; B is idle.
    expect(r.state.idleEvictions()).toEqual([B]);
    expect(r.state.evict(B)).toEqual([{ kind: "teardown", pin: B, why: "asked" }]);
    expect(view(r.state, B).viewState).toBe("closed");
    // Never restarted by itself after that.
    expect(r.state.receive(computers([A, INC], [B, INC]))).toEqual([]);
    // The shown one, ready and idle: still never.
    r.state.viewReady(A);
    r.advance(IDLE_EVICT_MS * 2);
    expect(r.state.idleEvictions()).toEqual([]);
  });

  it("a view used meanwhile starts its idle time again", () => {
    const r = two();
    r.advance(IDLE_EVICT_MS - 1000);
    r.state.touch(B);
    r.advance(2000);
    expect(r.state.idleEvictions()).toEqual([]);
  });

  for (const [what, frame] of [
    ["a chat at work", () => delta(B, 1, [row("b2", { state: "running", runId: "r1" })])],
    ["a chat waiting for the person", () => delta(B, 1, [row("b2", { waiting: true })])],
    ["an open approval", () => delta(B, 1, [row("b2", { asked: { since: 1 } })])],
    ["work counted by its activity", () => delta(B, 1, [], { activity: { working: 2, waiting: 0 } })],
    ["a Bot that is doing something", () => said({ type: "pulse", computer: B, incarnation: INC, generation: { start: START, n: 1 }, chat: "b1", pulse: { doing: "writing", at: 9 } })],
  ] as const) {
    it(`never lets go of a Computer with ${what}`, () => {
      const r = two();
      r.state.receive(frame());
      r.advance(IDLE_EVICT_MS * 3);
      expect(r.state.idleEvictions()).toEqual([]);
      expect(r.state.evict(B)).toEqual([]);
    });
  }

  it("reads a row's work as the sidebar does", () => {
    const base = row("x") as Parameters<typeof rowBusy>[0];
    expect(rowBusy(base)).toBe(false);
    expect(rowBusy({ ...base, state: "approval" })).toBe(true);
    expect(rowBusy({ ...base, orchestra: { parent: "p", root: "p", depth: 1, live: true } })).toBe(true);
    expect(rowBusy(base, { doing: "idle", at: 1 })).toBe(false);
  });
});

describe("overlays, counted by token", () => {
  it("hides the view while any overlay is open, at most OVERLAY_TOKENS_MAX of them", () => {
    const { state } = rig();
    state.receive(computers([A, INC]));
    state.select({ kind: "computer", pin: A });
    state.viewReady(A);
    expect(state.shownPin()).toBe(A);
    state.setOverlay("menu", true);
    state.setOverlay("sheet", true);
    expect([state.overlayHidden, state.shownPin()]).toEqual([true, undefined]);
    state.setOverlay("menu", false);
    expect(state.overlayHidden).toBe(true);
    state.setOverlay("sheet", false);
    expect([state.overlayHidden, state.shownPin()]).toEqual([false, A]);
    // Closing what was never open changes nothing.
    const before = state.revision;
    state.setOverlay("never", false);
    expect(state.revision).toBe(before);
    for (let i = 0; i < OVERLAY_TOKENS_MAX + 10; i++) state.setOverlay(`t${i}`, true);
    for (let i = 0; i < OVERLAY_TOKENS_MAX; i++) state.setOverlay(`t${i}`, false);
    // The tokens past the bound were never taken: nothing is left open.
    expect(state.overlayHidden).toBe(false);
  });
});

describe("what the embedded page says", () => {
  it("keeps its selection in the snapshot, as the contract reads it", () => {
    const { state } = rig();
    state.receive(computers([A, INC]));
    state.setSelection(A, { chatId: "c1", isBot: false, title: "Una chat" });
    state.setSelection(B, { chatId: "nope" });
    expect(view(state, A).selection).toEqual({ chatId: "c1", isBot: false, title: "Una chat" });
    expect(unifiedSnapshotSchema.parse(state.snapshot()).computers).toHaveLength(1);
    expect(state.nameOf(A)).toBe("PC A");
  });
});
