import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SILENT_AFTER, Silence } from "./silence";

/**
 * The silence of open runs (silence.ts), alone: fake timers, no real waiting. `changed` records
 * each transition the engine would push, with whether the chat is silent then.
 */
// The silence reads the monotonic clock (`performance.now()`): faked with the timers.
beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] }));
afterEach(() => void vi.useRealTimers());

function rig() {
  const told: Array<[string, boolean]> = [];
  const s: Silence = new Silence((chat) => told.push([chat, s.is(chat)]));
  return { s, told };
}

it("a run that streams is never said silent, and hearing it touches no timer", () => {
  const { s, told } = rig();
  s.opened("a", "r1");
  expect(vi.getTimerCount()).toBe(1);
  const spy = vi.spyOn(globalThis, "setTimeout");
  for (let t = 0; t < 240; t++) {
    vi.advanceTimersByTime(SILENT_AFTER / 60);
    s.heard("a");
  }
  // Two minutes of events every half second: the one timer fired and was armed again, no more.
  expect(told).toEqual([]);
  expect(s.is("a")).toBe(false);
  expect(spy.mock.calls.length).toBeLessThanOrEqual(5);
  spy.mockRestore();
  expect(vi.getTimerCount()).toBe(1);
});

it("thirty seconds of nothing say it once, the next event unsays it once, and it can begin again", () => {
  const { s, told } = rig();
  s.opened("a", "r1");
  vi.advanceTimersByTime(SILENT_AFTER - 1);
  expect(told).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(told).toEqual([["a", true]]);
  expect(s.is("a")).toBe(true);
  expect(s.is("a", "r1")).toBe(true);
  expect(s.is("a", "r2")).toBe(false);
  // Silent: nothing armed, however long it lasts; nothing said again.
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(10 * SILENT_AFTER);
  expect(told).toEqual([["a", true]]);
  s.heard("a");
  s.heard("a");
  expect(told).toEqual([["a", true], ["a", false]]);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(SILENT_AFTER);
  expect(told).toEqual([["a", true], ["a", false], ["a", true]]);
});

it("a run that ends while silent leaves no flag, no timer and says nothing at its end", () => {
  const { s, told } = rig();
  s.opened("a", "r1");
  vi.advanceTimersByTime(SILENT_AFTER);
  expect(told).toEqual([["a", true]]);
  s.ending("a", "r1");
  // What the engine closes for the run is not news: still silent until the run lets go.
  s.heard("a");
  expect(s.is("a")).toBe(true);
  s.ended("a", "r1");
  expect(told).toEqual([["a", true]]);
  expect(s.is("a")).toBe(false);
  expect(s.size).toBe(0);
  expect(s.armed).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it("a run that ends while heard leaves no timer either; an older run's end does not end a newer one", () => {
  const { s, told } = rig();
  s.opened("a", "r1");
  s.opened("a", "r2");
  s.ended("a", "r1");
  expect(s.size).toBe(1);
  expect(s.armed).toBe(true);
  s.ended("a", "r2");
  expect(s.armed).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(5 * SILENT_AFTER);
  expect(told).toEqual([]);
});

it("two runs with different deadlines share one timer, and each turns silent at its own moment", () => {
  const { s, told } = rig();
  s.opened("a", "r1");
  vi.advanceTimersByTime(10_000);
  s.opened("b", "r2");
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(SILENT_AFTER - 10_000 - 1);
  expect(told).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(told).toEqual([["a", true]]);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(10_000 - 1);
  expect(told).toEqual([["a", true]]);
  vi.advanceTimersByTime(1);
  expect(told).toEqual([["a", true], ["b", true]]);
  expect(vi.getTimerCount()).toBe(0);
  // A run heard later moves its own deadline only.
  s.heard("a");
  vi.advanceTimersByTime(5_000);
  s.heard("b");
  vi.advanceTimersByTime(SILENT_AFTER - 5_000);
  expect(told.slice(2)).toEqual([["a", false], ["b", false], ["a", true]]);
  vi.advanceTimersByTime(5_000);
  expect(told.slice(5)).toEqual([["b", true]]);
});

it("a run replaced while silent is said not silent; a chat with no run is never heard", () => {
  const { s, told } = rig();
  s.heard("x");
  expect(s.size).toBe(0);
  s.opened("a", "r1");
  vi.advanceTimersByTime(SILENT_AFTER);
  s.opened("a", "r2");
  expect(told).toEqual([["a", true], ["a", false]]);
  expect(s.is("a")).toBe(false);
});

it("close leaves nothing armed, nothing held, and nothing is said after it", () => {
  const { s, told } = rig();
  s.opened("a", "r1");
  s.opened("b", "r2");
  s.close();
  expect(s.armed).toBe(false);
  expect(s.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  s.opened("c", "r3");
  vi.advanceTimersByTime(5 * SILENT_AFTER);
  expect(told).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});

it("measures inactivity on the monotonic clock: a wall clock moved forward or back says nothing", () => {
  const { s, told } = rig();
  s.opened("a", "r1");
  vi.advanceTimersByTime(SILENT_AFTER - 100);
  s.heard("a");
  vi.setSystemTime(Date.now() + 60 * 60_000);
  vi.advanceTimersByTime(1);
  expect(told).toEqual([]);
  vi.setSystemTime(Date.now() - 2 * 60 * 60_000);
  vi.advanceTimersByTime(SILENT_AFTER - 2);
  expect(told).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(told).toEqual([["a", true]]);
});

it("counts only the time the clock it reads advances: a pause of that clock (the Mac asleep) is no silence", () => {
  // An injected clock that stops, as Mach absolute time does while the Mac sleeps; its timer is
  // the loop's, which does not fire during the sleep either (simulated: no time passes for it).
  let awake = 0;
  const told: string[] = [];
  const s: Silence = new Silence((chat) => told.push(`${chat}:${s.is(chat)}`), () => awake);
  s.opened("a", "r1");
  awake = 20_000;
  vi.advanceTimersByTime(20_000);
  // Asleep for an hour: neither the clock nor the loop moved.
  awake = 29_999;
  vi.advanceTimersByTime(SILENT_AFTER);
  expect(told).toEqual([]);
  awake = 30_000;
  vi.advanceTimersByTime(1);
  expect(told).toEqual(["a:true"]);
  s.close();
});

it("the deadlines of one tick are all marked before anyone is told, and told together when asked", () => {
  const batches: string[][] = [];
  const single: string[] = [];
  const s: Silence = new Silence((chat) => single.push(chat), undefined, (chats) => batches.push([...chats].filter((c) => s.is(c))));
  for (let i = 0; i < 128; i++) s.opened(`c-${i}`, "r");
  vi.advanceTimersByTime(SILENT_AFTER);
  expect(batches).toHaveLength(1);
  expect(batches[0]).toHaveLength(128);
  expect(single).toEqual([]);
  // A wake is one chat, at once, alone.
  s.heard("c-7");
  expect(single).toEqual(["c-7"]);
  expect(batches).toHaveLength(1);
  s.close();
});
