/**
 * A turn that is open and says nothing (silence.ts), in the real engine with its journal: the
 * record windows are told carries `silent` exactly while the run says nothing for `SILENT_AFTER`,
 * pushed once at each change, the unmarking before the event that ends it; a beat that only
 * re-times a running tool is journaled and streamed but is no news; nothing of the flag is ever
 * written. Fake timers: the 30 s pass in no time (the journal here is synchronous SQLite).
 */
import { afterEach, expect, it, vi } from "vitest";
import type { Conversation, Push } from "@cadrega/contracts";
import { TurnEmitter, type ProviderContext } from "../../providers/src/types";
import { part } from "../../providers/src/activity";
import { cleanup, chat, setup } from "./orchestra.harness";
import { SILENT_AFTER } from "./silence";

afterEach(async () => {
  vi.useRealTimers();
  while (cleanup.length) await cleanup.pop()!().catch(() => {});
});

interface Turn {
  c: ProviderContext;
  e: TurnEmitter;
  end: () => void;
}

/** An engine whose turns are held open and emit only what the test makes them emit. */
async function rig() {
  const turns: Turn[] = [];
  let arrived: (() => void) | undefined;
  const opened = await setup(async (c) => {
    const e = new TurnEmitter(c);
    await new Promise<void>((resolve, reject) => {
      turns.push({ c, e, end: resolve });
      arrived?.();
      c.signal.addEventListener("abort", () => reject(new Error("stopped")));
    });
  });
  const { engine, pushes } = opened;
  // From here every timer the engine sets is fake: its runs, flushes and silence.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
  const start = async (cwd: string) => {
    const c = await chat(engine, cwd);
    const next = new Promise<void>((resolve) => (arrived = resolve));
    await engine.request({ method: "run.start", conversationId: c.id, text: "go" });
    await next;
    await settle();
    return { id: c.id, turn: turns.at(-1)! };
  };
  /** Lets the engine write and push what is queued, without moving the clock past its flush. */
  const settle = async () => {
    await vi.advanceTimersByTimeAsync(40);
    await engine.flush();
  };
  /** Every push of a chat's record, in order, with its index among all pushes. */
  const records = (id: string) =>
    pushes.flatMap((p, at) =>
      p.type === "events" ? p.events.flatMap((e) => (e.type === "conversation" && e.conversation.id === id ? [{ at, c: e.conversation as Conversation }] : [])) : [],
    );
  /** The flag's transitions as the windows saw them: each record that differs from the last in `silent`. */
  const transitions = (id: string) => {
    const out: boolean[] = [];
    let was = false;
    for (const { c } of records(id)) {
      const now = c.silent === true;
      if (now !== was) out.push(now);
      was = now;
    }
    return out;
  };
  const pushesOf = (pred: (p: Push) => boolean) => pushes.flatMap((p, at) => (pred(p) ? [at] : []));
  return { ...opened, start, settle, records, transitions, pushesOf, silence: (engine as any).silence as import("./silence").Silence };
}

it("a run that streams is never silent; thirty seconds of nothing mark it once; the next event unmarks it once, before that event", async () => {
  const { root, engine, start, settle, records, transitions, pushesOf, silence } = await rig();
  const { id, turn } = await start(root);
  turn.e.start("answer", "assistant", "Answer", "");
  // Two minutes of streaming, a delta every five seconds: never silent, no push for the flag.
  for (let t = 0; t < 24; t++) {
    turn.e.delta("answer", `word ${t} `);
    await vi.advanceTimersByTimeAsync(5_000);
  }
  await settle();
  expect(transitions(id)).toEqual([]);
  expect(silence.is(id)).toBe(false);
  // Thirty seconds of nothing: one push, the committed record with `silent`, beside its run.
  await vi.advanceTimersByTimeAsync(SILENT_AFTER);
  expect(transitions(id)).toEqual([true]);
  const quiet = records(id).at(-1)!.c;
  expect(quiet).toMatchObject({ silent: true, state: "running", runId: expect.any(String) });
  // Silent for ten minutes: nothing more is pushed for it.
  const before = records(id).length;
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(records(id).length).toBe(before);
  // The next event: the record without the flag is pushed BEFORE the event reaches anyone.
  turn.e.delta("answer", "again");
  const unmarked = records(id).at(-1)!;
  expect(unmarked.c.silent).toBeUndefined();
  await settle();
  const delta = pushesOf((p) => p.type === "events" && p.events.some((e) => (e.type === "item.delta" || e.type === "item.part") && e.conversationId === id && e.text.includes("again")));
  expect(delta.length).toBe(1);
  expect(unmarked.at).toBeLessThan(delta[0]!);
  expect(transitions(id)).toEqual([true, false]);
  // The bootstrap a window opens with says the same as the pushes.
  await vi.advanceTimersByTimeAsync(SILENT_AFTER);
  const boot = (await engine.request({ method: "bootstrap" })) as { conversations: Conversation[] };
  expect(boot.conversations.find((c) => c.id === id)?.silent).toBe(true);
  // Nothing of it is ever written: the chat's stored record has no such field.
  expect(engine.conversations.get(id)?.silent).toBeUndefined();
  expect(JSON.stringify((engine as any).committed.get(id))).not.toContain("silent");
  turn.e.complete("answer");
  turn.end();
  await settle();
  await vi.advanceTimersByTimeAsync(100);
  await engine.flush();
});

it("a run whose only events are beats for two minutes is marked once at 30 s and stays so; the first real event unmarks it at once", async () => {
  const { root, start, settle, records, transitions, pushesOf, silence } = await rig();
  const { id, turn } = await start(root);
  turn.e.start("tool:bash", "tool", "Long build", "", {}, { activity: { kind: "command", command: "pnpm build" } });
  await settle();
  // A beat every 10 s, and the 30 s heartbeat exactly at the edge: journaled, streamed, no news.
  for (let s = 10; s <= 120; s += 10) {
    await vi.advanceTimersByTimeAsync(10_000);
    turn.e.beat(() => {
      turn.e.update("tool:bash", { activity: { kind: "command", command: "pnpm build", elapsedMs: s * 1000 } });
      turn.e.snapshot("tool:bash", part("progress", "progress"), `Running · ${s}s`);
    });
  }
  await settle();
  expect(transitions(id)).toEqual([true]);
  expect(silence.is(id)).toBe(true);
  // The beats themselves reached the windows as always.
  expect(pushesOf((p) => p.type === "events" && p.events.some((e) => e.type === "item.update" && e.conversationId === id)).length).toBeGreaterThanOrEqual(10);
  // A real event, whatever it is (an item's end here): unmarked at once, before it is pushed.
  const at = records(id).length;
  turn.e.complete("tool:bash");
  expect(records(id).length).toBe(at + 1);
  expect(records(id).at(-1)!.c.silent).toBeUndefined();
  expect(transitions(id)).toEqual([true, false]);
  turn.end();
  await settle();
});

it("a run that ends while silent leaves no flag and no timer, and is never drawn at work again before its end", async () => {
  const { root, engine, start, settle, records, transitions, silence } = await rig();
  const { id, turn } = await start(root);
  turn.e.start("answer", "assistant", "Answer", "Started.");
  await settle();
  await vi.advanceTimersByTimeAsync(SILENT_AFTER);
  expect(transitions(id)).toEqual([true]);
  // The adapter returns with its answer still open: the engine closes it, then ends the turn.
  turn.end();
  for (let i = 0; i < 10 && engine.runs.size; i++) await settle();
  expect(engine.runs.size).toBe(0);
  const all = records(id);
  const last = all.at(-1)!.c;
  expect(last.runId).toBeNull();
  expect(last.silent).toBeUndefined();
  // No record with the run still on it was pushed without the flag after it was set.
  const firstSilent = all.findIndex((r) => r.c.silent);
  expect(all.slice(firstSilent).filter((r) => r.c.runId && !r.c.silent)).toEqual([]);
  expect(silence.size).toBe(0);
  expect(silence.armed).toBe(false);
});

it("two runs with different deadlines each turn silent at their own moment, on one timer; the engine's close leaves nothing armed", async () => {
  const { root, engine, start, transitions, silence } = await rig();
  const a = await start(root);
  await vi.advanceTimersByTimeAsync(10_000);
  const b = await start(root);
  expect(silence.size).toBe(2);
  await vi.advanceTimersByTimeAsync(SILENT_AFTER - 10_000 - 200);
  expect([transitions(a.id), transitions(b.id)]).toEqual([[], []]);
  await vi.advanceTimersByTimeAsync(400);
  expect([transitions(a.id), transitions(b.id)]).toEqual([[true], []]);
  await vi.advanceTimersByTimeAsync(10_000);
  expect([transitions(a.id), transitions(b.id)]).toEqual([[true], [true]]);
  expect(silence.armed).toBe(false);
  // B heard again: one timer armed for it; then the engine closes with both runs open.
  b.turn.e.start("note", "assistant", "Answer", "x");
  expect(silence.armed).toBe(true);
  const closing = engine.close();
  expect(silence.armed).toBe(false);
  expect(silence.size).toBe(0);
  vi.useRealTimers();
  await closing;
});

it("the diagnostic provider's «silenzio 90 10» is silent from 30 s to 90 s, at work while it prints, then ends (the shell's rest scene)", async () => {
  const { demo } = await import("../../providers/src/demo");
  const opened = await setup(async (c) => demo(c));
  const { engine, pushes, root } = opened;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
  const silence = (engine as any).silence as import("./silence").Silence;
  const c = (await engine.request({ method: "conversation.create", title: "Quiet", cwd: root, provider: "demo" })) as Conversation;
  await engine.request({ method: "run.start", conversationId: c.id, text: "silenzio 90 10" });
  const flags = () =>
    pushes.flatMap((p) => (p.type === "events" ? p.events.flatMap((e) => (e.type === "conversation" && e.conversation.id === c.id ? [e.conversation as Conversation] : [])) : []));
  const transitions = () => {
    const out: boolean[] = [];
    let was = false;
    for (const r of flags()) if ((r.silent === true) !== was) out.push((was = r.silent === true));
    return out;
  };
  const at = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    await engine.flush();
  };
  await at(29_000);
  expect([transitions(), engine.runs.size]).toEqual([[], 1]);
  await at(2_000);
  expect(transitions()).toEqual([true]);
  expect(silence.is(c.id)).toBe(true);
  await at(58_000);
  expect(transitions()).toEqual([true]);
  // The command prints: heard again, the turn still open, at work.
  await at(2_000);
  expect(transitions()).toEqual([true, false]);
  expect(engine.runs.size).toBe(1);
  expect(flags().at(-1)).toMatchObject({ state: "running" });
  // Ten seconds of lines, then its end: no flag, no run, nothing armed.
  for (let i = 0; i < 20 && engine.runs.size; i++) await at(1_000);
  expect(engine.runs.size).toBe(0);
  expect(flags().at(-1)!.silent).toBeUndefined();
  expect(flags().at(-1)!.runId).toBeNull();
  expect(transitions()).toEqual([true, false]);
  expect([silence.size, silence.armed]).toEqual([0, false]);
});

/**
 * What a window reading the chat receives, frame by frame: the engine's pushes through the rule
 * server.ts applies to each live client (its listener, synchronously and in order: a chat's record
 * to every window, the read chat's root events to its readers), serialised as the socket sends them.
 */
function windowOf(engine: import("./engine").Engine, reading: string) {
  const frames: Array<{ type: string; events?: Array<Record<string, any>> }> = [];
  engine.listeners.add((push) => {
    const seen =
      push.type === "events"
        ? {
            ...push,
            events: push.events.filter(
              (e) =>
                e.type === "conversation" ||
                e.type === "outbox.updated" ||
                ((e.type === "item.start" ? e.item.conversationId : e.conversationId) === reading && (!e.context?.scope || e.context.scope === "root")),
            ),
          }
        : push;
    if (seen.type === "events" && !seen.events.length) return;
    frames.push(JSON.parse(JSON.stringify(seen)));
  });
  return frames;
}

it("a window receives the record with silent once, alone, 30 s after the last real event; a beat changes nothing; a real event comes right after the record without silent", async () => {
  const { root, engine, start, settle } = await rig();
  const { id, turn } = await start(root);
  turn.e.start("tool:bash", "tool", "Long build", "", {}, { activity: { kind: "command", command: "pnpm build" } });
  await settle();
  const frames = windowOf(engine, id);
  const records = (from = 0) => frames.slice(from).filter((f) => f.events?.some((e) => e.type === "conversation" && e.conversation.id === id));
  // The last real event, then 30 s less a little: nothing about the flag.
  turn.e.delta("tool:bash", "compiling\n");
  await settle();
  const quietFrom = frames.length;
  await vi.advanceTimersByTimeAsync(SILENT_AFTER - 200);
  expect(records(quietFrom)).toEqual([]);
  await vi.advanceTimersByTimeAsync(400);
  // Once, alone: one frame whose only event is the chat's record, with the flag.
  const marked = records(quietFrom);
  expect(marked).toHaveLength(1);
  expect(marked[0]!.events).toHaveLength(1);
  expect(marked[0]!.events![0]).toMatchObject({ type: "conversation", conversation: { id, silent: true, state: "running" } });
  // The volatile record parses where the Rust client reads it (core-client push.rs: `seq` a u64).
  const seq = marked[0]!.events![0]!.seq;
  expect(Number.isSafeInteger(seq) && seq >= 0).toBe(true);
  // One beat: its event reaches the window as always; the record and the flag do not move.
  const beatFrom = frames.length;
  turn.e.beat(() => turn.e.update("tool:bash", { activity: { kind: "command", command: "pnpm build", elapsedMs: 45_000 } }));
  await settle();
  expect(records(beatFrom)).toEqual([]);
  expect(frames.slice(beatFrom).flatMap((f) => f.events ?? []).map((e) => e.type)).toEqual(["item.update"]);
  // A real event: the record without silent, then the event, nothing between.
  const realFrom = frames.length;
  turn.e.delta("tool:bash", "done\n");
  await settle();
  const after = frames.slice(realFrom).flatMap((f) => f.events ?? []);
  expect(after.map((e) => [e.type, e.type === "conversation" ? e.conversation.silent ?? null : e.text])).toEqual([
    ["conversation", null],
    ["item.part", "done\n"],
  ]);
  expect(after.every((e) => Number.isSafeInteger(e.seq) && e.seq >= 0)).toBe(true);
  turn.end();
  await settle();
});

it("runs whose deadlines fall in the same tick are said silent in ONE push, every record in it; a wake is one record alone", async () => {
  const { root, engine, pushes, start, silence } = await rig();
  const a = await start(root);
  const b = await start(root);
  // Both heard at the same instant: one deadline.
  a.turn.e.start("x", "assistant", "Answer", "a");
  b.turn.e.start("x", "assistant", "Answer", "b");
  await vi.advanceTimersByTimeAsync(40);
  await engine.flush();
  const from = pushes.length;
  await vi.advanceTimersByTimeAsync(SILENT_AFTER);
  const marked = pushes.slice(from).filter((p) => p.type === "events" && p.events.some((e) => e.type === "conversation" && e.conversation.silent));
  expect(marked).toHaveLength(1);
  const records = (marked[0] as Extract<Push, { type: "events" }>).events.map((e) => (e.type === "conversation" ? e.conversation : null));
  expect(records.map((c) => [c?.id, c?.silent]).sort()).toEqual([[a.id, true], [b.id, true]].sort());
  expect([silence.is(a.id), silence.is(b.id)]).toEqual([true, true]);
  const wake = pushes.length;
  a.turn.e.delta("x", " again");
  const woke = pushes.slice(wake).filter((p) => p.type === "events" && p.events.some((e) => e.type === "conversation"));
  expect(woke).toHaveLength(1);
  expect((woke[0] as Extract<Push, { type: "events" }>).events.map((e) => (e.type === "conversation" ? [e.conversation.id, e.conversation.silent ?? null] : null))).toEqual([[a.id, null]]);
  a.turn.end();
  b.turn.end();
  await vi.advanceTimersByTimeAsync(100);
  await engine.flush();
});
