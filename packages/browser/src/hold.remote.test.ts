import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asBrowserError } from "./errors";
import { HOLD_QUIET_MS, HOLD_SUSTAIN_MS, PageHold, type HoldHolder, type HoldState, type PersonInput } from "./hold";

/**
 * Delivery 3, THE HOLD WITH A NAMED HOLDER: the agents, the person at this Computer (unchanged: the
 * first click, the quiet timers, «Tienila», «Restituisci all'agente»), or a window elsewhere that
 * takes the page explicitly with the control generation it saw, keeps it with no quiet timer, and
 * gives back only its own hold.
 */
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
});
afterEach(() => vi.useRealTimers());

const A = { computer: "A".repeat(43), window: "w1" };
const A2 = { computer: "A".repeat(43), window: "w2" };
const B = { computer: "B".repeat(43), window: "w1" };

describe("a page taken from a window elsewhere", () => {
  it("is granted with the generation the window saw; the agents' commands then get what they get when the person here keeps the page", async () => {
    const holders: [HoldHolder, number][] = [];
    const hold = new PageHold({ onHolder: (h, g) => holders.push([h, g]) });
    expect(hold.holder).toEqual({ kind: "agent" });
    expect(hold.takeRemote(A, 0)).toEqual({ ok: true });
    expect(hold.holder).toEqual({ kind: "remote", ...A });
    expect(hold.controlGeneration).toBe(1);
    expect(holders).toEqual([[{ kind: "remote", ...A }, 1]]);
    expect(hold.free).toBe(false);
    const error = await hold.whenFree(new AbortController().signal).catch((e) => asBrowserError(e));
    expect(error).toMatchObject({ code: "InterruptedByHuman", retryable: false });
    // No quiet timer: still held long after.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(hold.holder.kind).toBe("remote");
  });

  it("is refused when the generation is old, or when another window or the person here holds it", () => {
    const hold = new PageHold();
    expect(hold.takeRemote(A, 7)).toEqual({ ok: false, refused: "control" });
    expect(hold.takeRemote(A, 0)).toEqual({ ok: true });
    // Another window of the same Computer, another Computer: held.
    expect(hold.takeRemote(A2, 1)).toEqual({ ok: false, refused: "held" });
    expect(hold.takeRemote(B, 1)).toEqual({ ok: false, refused: "held" });
    // The same window again, at the generation it saw: already its own.
    expect(hold.takeRemote(A, 1)).toEqual({ ok: true });
    const local = new PageHold();
    local.input("pointer");
    expect(local.holder).toEqual({ kind: "local" });
    expect(local.takeRemote(A, local.controlGeneration)).toEqual({ ok: false, refused: "held" });
  });

  it("is released only by its own window, at the generation it saw; the page goes back to the agents", async () => {
    const hold = new PageHold();
    hold.takeRemote(A, 0);
    expect(hold.releaseRemote(B, 1)).toEqual({ ok: false, refused: "notHolder" });
    expect(hold.releaseRemote(A2, 1)).toEqual({ ok: false, refused: "notHolder" });
    expect(hold.releaseRemote(A, 0)).toEqual({ ok: false, refused: "control" });
    expect(hold.releaseRemote(A, 1)).toEqual({ ok: true });
    expect(hold.holder).toEqual({ kind: "agent" });
    expect(hold.controlGeneration).toBe(2);
    await expect(hold.whenFree(new AbortController().signal)).resolves.toMatchObject({ waitedMs: 0 });
    // The agent's next result says the page was used meanwhile.
    expect(hold.note()).toBe(true);
  });

  it("never by the person here: «Restituisci all'agente» and «Tienila» act only on this Computer's own hold", () => {
    const hold = new PageHold();
    hold.takeRemote(A, 0);
    hold.handBack();
    expect(hold.holder).toEqual({ kind: "remote", ...A });
    hold.keep();
    expect(hold.holder).toEqual({ kind: "remote", ...A });
    expect(hold.state.mode).toBe("agent");
  });

  it("and a window elsewhere never releases the page the person here holds", async () => {
    const hold = new PageHold();
    hold.input("pointer");
    const generation = hold.controlGeneration;
    expect(hold.releaseRemote(A, generation)).toEqual({ ok: false, refused: "notHolder" });
    expect(hold.dropRemote()).toBe(false);
    expect(hold.state.mode).toBe("held");
    // The quiet time still gives it back, as today.
    await vi.advanceTimersByTimeAsync(HOLD_QUIET_MS);
    expect(hold.holder).toEqual({ kind: "agent" });
  });

  it("the first click of the person here takes it from the window elsewhere, as from the agents", () => {
    const hold = new PageHold();
    hold.takeRemote(A, 0);
    hold.input("pointer");
    expect(hold.holder).toEqual({ kind: "local" });
    expect(hold.state.mode).toBe("held");
    expect(hold.releaseRemote(A, hold.controlGeneration)).toEqual({ ok: false, refused: "notHolder" });
  });

  it("ends with a new run in that chat, with the switch turned off, and when its window is gone past the grace (each by its own match)", () => {
    const run = new PageHold();
    run.takeRemote(A, 0);
    run.reset();
    expect(run.holder).toEqual({ kind: "agent" });
    const two = [new PageHold(), new PageHold()];
    two[0]!.takeRemote(A, 0);
    two[1]!.takeRemote(B, 0);
    // The window A gone past the grace: only its holds.
    expect(two.map((h) => h.dropRemote((who) => who.computer === A.computer && who.window === A.window))).toEqual([true, false]);
    expect(two.map((h) => h.holder.kind)).toEqual(["agent", "remote"]);
    // The switch off: every hold from elsewhere.
    expect(two[1]!.dropRemote()).toBe(true);
    expect(two[1]!.holder.kind).toBe("agent");
  });

  it("a new control generation at every change of holder, none for held → taken (both the person's here)", () => {
    const hold = new PageHold();
    const seen: number[] = [];
    const watch = () => seen.push(hold.controlGeneration);
    hold.input("pointer");
    watch(); // agent → local
    hold.input("text");
    watch(); // held → taken: still local
    hold.handBack();
    watch(); // local → agent
    hold.takeRemote(A, hold.controlGeneration);
    watch(); // agent → remote
    hold.dropRemote();
    watch(); // remote → agent
    expect(seen).toEqual([1, 1, 2, 3, 4]);
  });
});

/**
 * THE LOCAL HOLD UNCHANGED: the same input from the person here, the same clocks, give the same
 * states and the same answers to the agents whether or not a window elsewhere held the page before.
 */
describe("this Computer's own hold, with and without a remote holder before", () => {
  type Step = { at: number; input?: PersonInput; handBack?: true; keep?: true };
  const script: Step[] = [
    { at: 0, input: "pointer" },
    { at: 1000, input: "wheel" },
    { at: 2500, input: "key" },
    { at: 2500 + HOLD_QUIET_MS + 10 },
    { at: 9000, input: "pointer" },
    { at: 9000 + HOLD_SUSTAIN_MS - 10, input: "pointer" },
    { at: 9000 + HOLD_SUSTAIN_MS + 500, input: "pointer" },
    { at: 30_000, handBack: true },
    { at: 31_000, input: "text" },
    { at: 32_000, keep: true },
    { at: 40_000, handBack: true },
  ];
  async function play(hold: PageHold, start: number) {
    const seen: string[] = [];
    for (const step of script) {
      await vi.advanceTimersByTimeAsync(start + step.at - Date.now());
      if (step.input) hold.input(step.input);
      if (step.handBack) hold.handBack();
      if (step.keep) hold.keep();
      const s: HoldState = hold.state;
      seen.push(`${s.mode}${s.mode === "held" ? `:${s.until - start}` : s.mode === "taken" ? `:${s.reason}` : ""}:${hold.free}`);
    }
    return seen;
  }
  it("the same states, the same quiet ends, the same freedom for the agents", async () => {
    const plain = await play(new PageHold(), Date.now());
    const before = new PageHold();
    before.takeRemote(A, 0);
    before.releaseRemote(A, 1);
    before.takeRemote(B, 2);
    before.dropRemote();
    const after = await play(before, Date.now());
    expect(after).toEqual(plain);
    expect(plain).toContain("taken:typed:false");
  });
});
