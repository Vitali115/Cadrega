import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ROUTINE_MAX_DEPTH, ROUTINE_RUNS_KEPT, type Conversation, type RoutineDraft, type RoutineTrigger } from "@cadrega/contracts";
import { Routines, type RoutinesHost } from "./routines";
import { fireAt } from "./schedule";

const minute = 60_000;
const epoch = Date.parse("2026-11-30T08:00:00Z");
const person = { kind: "person" } as const;
const every: RoutineTrigger = { kind: "every", id: "every", minutes: 5 };

function fixture() {
  let now = epoch;
  const chats = new Map<string, Conversation>();
  const busy = new Set<string>();
  const opened: Array<{ chat: string; turnId: string; prompt: string; revision?: number }> = [];
  const host: RoutinesHost = {
    get: (id) => chats.get(id),
    all: () => chats.values(),
    write: (c) => void chats.set(c.id, structuredClone(c)),
    busy: (id) => busy.has(id),
    open: (c, input) => {
      const turnId = `turn-${opened.length}`;
      input.commit(turnId);
      busy.add(c.id);
      opened.push({ chat: c.id, turnId, prompt: input.providerText, revision: input.routine.revision });
      return true;
    },
    notice: () => {},
    timeZone: () => "Europe/Rome",
    computerName: () => "Test Mac",
    closing: () => false,
    now: () => now,
  };
  const routines = new Routines(host);
  function chat(id: string) {
    chats.set(id, { id, title: id, provider: "codex", cwd: "/tmp" } as Conversation);
    return id;
  }
  function create(id: string, triggers = [every], fields: Partial<RoutineDraft> = {}) {
    return routines.create(id, { name: "Review", instruction: "Original instruction", triggers, ...fields }, person);
  }
  function endLast() {
    const turn = opened.at(-1)!;
    busy.delete(turn.chat);
    routines.turnEnded(turn.chat, turn.turnId, "completed");
  }
  return { host, chats, routines, busy, opened, chat, create, endLast, at: (time: number) => { now = time; } };
}

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "queueMicrotask"] }));
afterEach(() => vi.useRealTimers());

it("recovers the slot when power is lost after the cursor write", () => {
  const h = fixture();
  const chat = h.chat("a");
  const routine = h.create(chat);
  const write = h.host.write;
  const due = epoch + 5 * minute;
  h.host.write = (record) => {
    write(record);
    if (record.routines?.[0]?.cursors?.every === new Date(due).toISOString()) throw new Error("power lost after durable write");
  };
  h.at(due);
  expect(() => h.routines.tick()).toThrow("power lost");
  h.host.write = write;
  const restarted = new Routines(h.host);
  try {
    restarted.init();
    expect(restarted.get(chat, routine.id).runs).toEqual([
      expect.objectContaining({ state: "running", dueAt: due }),
    ]);
  } finally {
    restarted.close();
  }
});

it("recovers the newest eligible slot on the first tick after 500 older slots", () => {
  const h = fixture();
  const chat = h.chat("a");
  const routine = h.create(chat);
  const latest = epoch + 501 * 5 * minute;
  h.at(latest);
  try {
    h.routines.init();
    expect(h.routines.get(chat, routine.id).runs?.at(-1)).toMatchObject({ state: "running", dueAt: latest });
  } finally {
    h.routines.close();
  }
});

// Design (30 Nov): a «verso le» start never passes the next slot (schedule.ts `fireAt`), so two
// slots closer than the window keep their order and each gets its run (Sol's reading found the
// reversed order lost the earlier slot).
it("keeps both of two flexible slots closer than the window, in order", () => {
  const h = fixture();
  const chat = h.chat("a");
  const trigger = { kind: "schedule", id: "flex", cron: "0,5 9 * * *", timeZone: "UTC", window: 10 } as const;
  h.create(chat, [trigger]);
  const routine = h.chats.get(chat)!.routines![0]!;
  for (let day = 0; day < 60; day++) {
    const first = epoch + 60 * minute + day * 1440 * minute;
    expect(fireAt(trigger, first, routine.id)).toBeLessThan(fireAt(trigger, first + 5 * minute, routine.id));
  }
  const first = epoch + 60 * minute;
  for (let at = first; at <= first + 20 * minute; at += 30_000) {
    h.at(at);
    h.routines.tick();
    if (h.opened.length && h.busy.has(chat)) h.endLast();
  }
  expect(h.routines.get(chat, routine.id).runs?.map((run) => run.dueAt)).toEqual([first, first + 5 * minute]);
});

it("previews an existing flexible slot whose start is still ahead", () => {
  const h = fixture();
  const chat = h.chat("a");
  const trigger = { kind: "schedule", id: "flex", cron: "0 9 * * *", timeZone: "UTC", window: 120 } as const;
  h.create(chat, [trigger]);
  const routine = h.chats.get(chat)!.routines![0]!;
  routine.id = "rt_review_preview";
  const slot = epoch + 60 * minute;
  const start = fireAt(trigger, slot, routine.id);
  expect(start).toBeGreaterThan(slot);
  h.at(slot);
  expect(h.routines.preview(routine)[0]).toBe(start);
});

it("rejects a once trigger already in the past when created", () => {
  const h = fixture();
  const chat = h.chat("a");
  expect(() => h.create(chat, [{ id: "past", kind: "once", at: "2026-11-30T07:59", timeZone: "UTC" }])).toThrow();
});

it("expires a waiting run when freed after its deadline and before a tick", () => {
  const h = fixture();
  const chat = h.chat("a");
  const routine = h.create(chat);
  h.busy.add(chat);
  h.routines.runNow(chat, routine.id, person);
  vi.runAllTicks();
  h.at(epoch + 121 * minute);
  h.busy.delete(chat);
  h.routines.turnEnded(chat, "person-turn", "completed");
  vi.runOnlyPendingTimers();
  expect(h.routines.get(chat, routine.id).runs?.at(-1)?.state).toBe("expired");
});

it("admits a fresh slot independently of an expired waiting run", () => {
  const h = fixture();
  const chat = h.chat("a");
  const routine = h.create(chat);
  h.busy.add(chat);
  h.routines.runNow(chat, routine.id, person);
  vi.runAllTicks();
  h.busy.delete(chat);
  const freshSlot = epoch + 125 * minute;
  h.at(freshSlot);
  h.routines.tick();
  expect(h.routines.get(chat, routine.id).runs?.map((run) => [run.state, run.dueAt])).toEqual([
    ["expired", undefined], ["running", freshSlot],
  ]);
});

it("pauses a waiting run when enabled is changed by routines_update", () => {
  const h = fixture();
  const chat = h.chat("a");
  const routine = h.create(chat);
  h.busy.add(chat);
  h.at(epoch + 5 * minute);
  h.routines.tick();
  h.routines.update(chat, routine.id, routine.revision, { enabled: false }, person);
  h.busy.delete(chat);
  h.routines.startWaiting(chat);
  expect(h.routines.get(chat, routine.id).runs?.at(-1)?.state).toBe("skipped");
});

it("records the revision actually executed when a waiting trigger is edited", () => {
  const h = fixture();
  const chat = h.chat("a");
  const routine = h.create(chat);
  h.busy.add(chat);
  h.at(epoch + 5 * minute);
  h.routines.tick();
  h.routines.update(chat, routine.id, routine.revision, { instruction: "New instruction", triggers: [{ ...every, minutes: 10 }] }, person);
  h.busy.delete(chat);
  h.routines.startWaiting(chat);
  const run = h.routines.get(chat, routine.id).runs?.at(-1);
  expect(h.opened.at(-1)?.revision).toBe(run?.revision);
});

it("keeps a running turn addressable when the receipt history reaches its cap", () => {
  const h = fixture();
  const chat = h.chat("a");
  const trigger = { kind: "schedule", id: "minute", cron: "* * * * *", timeZone: "UTC" } as const;
  const routine = h.create(chat, [trigger]);
  for (let i = 1; i <= ROUTINE_RUNS_KEPT + 1; i++) {
    h.at(epoch + i * minute);
    h.routines.tick();
  }
  expect(h.opened).toHaveLength(1);
  expect(() => h.routines.finish(chat, h.opened[0]!.turnId, "silent")).not.toThrow();
  expect(h.routines.get(chat, routine.id).runs?.some((run) => run.state === "running")).toBe(true);
});

it("enforces the per-hour limit even after skipped receipts fill the retained history", () => {
  const h = fixture();
  const chat = h.chat("a");
  const trigger = { kind: "schedule", id: "minute", cron: "* * * * *", timeZone: "UTC" } as const;
  h.create(chat, [trigger], { perHour: 1 });
  h.at(epoch + minute);
  h.routines.tick();
  h.endLast();
  for (let i = 2; i <= ROUTINE_RUNS_KEPT + 2; i++) {
    h.at(epoch + i * minute);
    h.routines.tick();
  }
  expect(h.opened).toHaveLength(1);
});

it("restores optional limits to their defaults on undo", () => {
  const h = fixture();
  const chat = h.chat("a");
  const routine = h.create(chat);
  h.routines.update(chat, routine.id, 1, { catchUpHours: 24, perHour: 42 }, person);
  const undone = h.routines.restore(chat, routine.id, undefined, person);
  expect([undone.catchUpHours, undone.perHour]).toEqual([undefined, undefined]);
});

it("restores the explicitly requested revision", () => {
  const h = fixture();
  const chat = h.chat("a");
  const routine = h.create(chat);
  h.routines.update(chat, routine.id, 1, { name: "Second" }, person);
  h.routines.update(chat, routine.id, 2, { name: "Third" }, person);
  const restored = h.routines.restore(chat, routine.id, 2, person);
  expect(restored.name).toBe("Second");
});

it("enforces the thirty-day restore cutoff before the next purge tick", () => {
  const h = fixture();
  const chat = h.chat("a");
  const routine = h.create(chat);
  h.routines.remove(chat, routine.id, person);
  h.at(epoch + 30 * 1440 * minute);
  h.routines.tick();
  h.at(epoch + 30 * 1440 * minute + 1);
  expect(() => h.routines.restore(chat, routine.id, undefined, person)).toThrow();
});

it("stops an actual two-chat ping-pong at the depth guard", () => {
  const h = fixture();
  const a = h.chat("a");
  const b = h.chat("b");
  const ra = h.create(a, [{ kind: "chat-turn", id: "on-b", conversationId: b, by: "any" }]);
  const rb = h.create(b, [{ kind: "chat-turn", id: "on-a", conversationId: a, by: "any" }]);
  h.routines.turnEnded(a, "person-turn", "completed");
  for (let i = 0; i <= ROUTINE_MAX_DEPTH; i++) {
    h.routines.tick();
    expect(h.opened).toHaveLength(i + 1);
    h.endLast();
  }
  h.routines.tick();
  expect(h.opened).toHaveLength(ROUTINE_MAX_DEPTH + 1);
  const final = [...h.routines.get(a, ra.id).runs!, ...h.routines.get(b, rb.id).runs!];
  expect(final).toContainEqual(expect.objectContaining({ depth: ROUTINE_MAX_DEPTH + 1, state: "skipped" }));
});

it("deduplicates a slot when turn-end draining and the tick both try to open it", () => {
  const h = fixture();
  const chat = h.chat("a");
  const routine = h.create(chat);
  h.busy.add(chat);
  h.at(epoch + 5 * minute);
  h.routines.tick();
  h.busy.delete(chat);
  h.routines.turnEnded(chat, "person-turn", "completed");
  h.routines.tick();
  vi.runOnlyPendingTimers();
  h.endLast();
  h.routines.tick();
  expect(h.routines.get(chat, routine.id).runs).toHaveLength(1);
  expect(h.opened).toHaveLength(1);
});

it("resuming through routines_update discards the pause backlog", () => {
  const h = fixture();
  const chat = h.chat("a");
  const routine = h.create(chat, [every], { enabled: false });
  h.at(epoch + 35 * minute);
  h.routines.update(chat, routine.id, routine.revision, { enabled: true }, person);
  h.routines.tick();
  expect(h.opened).toHaveLength(0);
});

it("a rejected run-now does not modify the waiting run", () => {
  const h = fixture();
  const chat = h.chat("a");
  const routine = h.create(chat);
  h.busy.add(chat);
  h.at(epoch + 5 * minute);
  h.routines.tick();
  const previous = structuredClone(h.routines.get(chat, routine.id).runs);
  expect(() => h.routines.runNow(chat, routine.id, person)).toThrow();
  expect(h.routines.get(chat, routine.id).runs).toEqual(previous);
});

it("honours an explicitly configured catch-up limit on a once trigger", () => {
  const h = fixture();
  const chat = h.chat("a");
  const routine = h.create(chat, [{ id: "once", kind: "once", at: "2026-11-30T08:05", timeZone: "UTC" }], { catchUpHours: 1 });
  h.at(epoch + 125 * minute);
  h.routines.tick();
  expect(h.routines.get(chat, routine.id).runs?.at(-1)?.state).toBe("missed");
});

it("previews the same interval phase the clock is armed for", () => {
  const h = fixture();
  const chat = h.chat("a");
  const routine = h.create(chat);
  h.at(epoch + minute);
  expect(h.routines.preview(routine)[0]).toBe(routine.nextAt);
});

it("does not fire an interval before it reaches its explicit future anchor", () => {
  const h = fixture();
  const chat = h.chat("a");
  const from = epoch + 8 * minute;
  const routine = h.create(chat, [{ ...every, from }]);
  h.at(from - minute);
  h.routines.tick();
  expect(h.opened).toHaveLength(0);
  h.at(from);
  h.routines.tick();
  expect(h.routines.get(chat, routine.id).runs?.at(-1)).toMatchObject({ dueAt: from, state: "running" });
});

it("keeps the newest skipped receipt when all retained starts are protected", () => {
  const h = fixture();
  const chat = h.chat("a");
  const trigger = { kind: "schedule", id: "minute", cron: "* * * * *", timeZone: "UTC" } as const;
  const routine = h.create(chat, [trigger], { perHour: ROUTINE_RUNS_KEPT });
  for (let i = 1; i <= ROUTINE_RUNS_KEPT; i++) {
    h.at(epoch + i * minute);
    h.routines.tick();
    h.endLast();
  }
  expect(h.opened).toHaveLength(ROUTINE_RUNS_KEPT);
  const dueAt = epoch + (ROUTINE_RUNS_KEPT + 1) * minute;
  h.at(dueAt);
  h.routines.tick();
  expect(h.opened).toHaveLength(ROUTINE_RUNS_KEPT);
  expect(h.routines.get(chat, routine.id).runs?.at(-1)).toMatchObject({ state: "skipped", dueAt });
});
