import { describe, expect, it } from "vitest";
import { ActivityClock, wakeAt, type ClockEnv } from "./activityClock";

/** A clock on a hand-turned time: its one timer is visible and fires when told. */
function bench() {
  let now = 1_000_000;
  let hidden = false;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const backs = new Set<() => void>();
  let id = 0;
  const env: ClockEnv = {
    now: () => now,
    setTimeout: (fn, ms) => (timers.set(++id, { at: now + ms, fn }), id),
    clearTimeout: (h) => void timers.delete(h as number),
    hidden: () => hidden,
    back: (fn) => (backs.add(fn), () => void backs.delete(fn)),
  };
  return {
    clock: new ActivityClock(env),
    timers,
    /** The one wake set, as ms from now, or null. */
    wake: () => {
      expect(timers.size).toBeLessThanOrEqual(1);
      const t = [...timers.values()][0];
      return t ? t.at - now : null;
    },
    advance(ms: number) {
      now += ms;
      for (const [k, t] of [...timers]) if (t.at <= now) (timers.delete(k), t.fn());
    },
    hide: (h: boolean) => (hidden = h),
    env,
    /** The Mac sleeps: the wall clock moves on, the timers' clock does not (they are as far off as before). */
    sleep(ms: number) {
      now += ms;
      for (const t of timers.values()) t.at += ms;
    },
    /** The page comes back (shown, focused, online, from the page cache). */
    comeBack: () => [...backs].forEach((fn) => fn()),
    backs,
    get now() {
      return now;
    },
  };
}
const row = () => ({}) as Element;

describe("Activity's clock", () => {
  it("sets no timer while no row of Activity is tracked: Projects has none", () => {
    const b = bench();
    expect(b.wake()).toBeNull();
    expect(b.clock.sleeping).toBe(false);
  });

  it("sleeps until the earliest change among the rows in sight, and only one timer", () => {
    const b = bench();
    const running = row(),
      idle = row(),
      far = row();
    b.clock.track(idle, b.now + 3_600_000);
    b.clock.track(running, b.now + 1_000);
    b.clock.track(far, b.now + 400);
    b.clock.setInSight(idle, true);
    b.clock.setInSight(running, true);
    // `far` changes first but is out of sight: it does not wake the clock.
    expect(b.wake()).toBe(1_001);
    b.clock.setInSight(running, false);
    expect(b.wake()).toBe(3_600_001);
  });

  it("wakes once at the change, tells the rows, and sleeps again until their next", () => {
    const b = bench();
    const r = row();
    let told = 0;
    b.clock.subscribe(() => {
      told++;
      // The row says its new words and when they change next.
      b.clock.track(r, b.now + 1_000);
    });
    b.clock.track(r, b.now + 1_000);
    b.clock.setInSight(r, true);
    b.advance(999);
    expect(told).toBe(0);
    b.advance(2);
    expect(told).toBe(1);
    expect(b.wake()).toBe(1_001);
  });

  it("stops while the page is hidden and starts again when it is seen", () => {
    const b = bench();
    const r = row();
    b.clock.track(r, b.now + 1_000);
    b.hide(true);
    b.clock.setInSight(r, true);
    expect(b.wake()).toBeNull();
    b.hide(false);
    b.clock.track(r, b.now + 1_000);
    expect(b.wake()).toBe(1_001);
  });

  it("forgets a row that leaves, and ends with the list", () => {
    const b = bench();
    const r = row();
    b.clock.track(r, b.now + 1_000);
    b.clock.setInSight(r, true);
    b.clock.untrack(r);
    expect(b.wake()).toBeNull();
    b.clock.track(r, b.now + 1_000);
    b.clock.setInSight(r, true);
    b.clock.dispose();
    expect(b.wake()).toBeNull();
  });

  it("a change whose moment passed while the Mac slept is told as soon as the page comes back, not when the timer catches up", () => {
    const b = bench();
    const r = row();
    let told = 0;
    b.clock.subscribe(() => told++);
    b.clock.track(r, b.now + 60_000);
    b.clock.setInSight(r, true);
    b.advance(10_000);
    // Asleep for an hour: the timer still has 50 s to run on its own clock.
    b.sleep(3_600_000);
    expect(b.wake()).toBe(50_001);
    b.comeBack();
    expect(b.wake()).toBe(1);
    b.advance(1);
    expect(told).toBe(1);
  });

  it("ends looking for the page's return with the list", () => {
    const b = bench();
    expect(b.backs.size).toBe(1);
    b.clock.dispose();
    expect(b.backs.size).toBe(0);
  });
});

describe("one timer for a moment, looked at again when the page comes back (the island's and the switch's)", () => {
  it("fires at its moment; after a sleep past it, at the first event of the page coming back", () => {
    const b = bench();
    // The bench's own clock looks for the page's return too.
    const before = b.backs.size;
    let fired = 0;
    const stop = wakeAt(b.now + 60_000, () => fired++, b.env);
    b.sleep(3_600_000);
    // The timer has not fired: its clock stood still.
    b.advance(0);
    expect(fired).toBe(0);
    b.comeBack();
    expect(fired).toBe(1);
    stop();
    expect(b.backs.size).toBe(before);
  });

  it("does nothing on the page's return before its moment, and arms nothing with no moment", () => {
    const b = bench();
    let fired = 0;
    wakeAt(b.now + 60_000, () => fired++, b.env);
    b.comeBack();
    expect(fired).toBe(0);
    b.advance(60_001);
    expect(fired).toBe(1);
    const looking = b.backs.size;
    const none = wakeAt(null, () => fired++, b.env);
    expect(b.backs.size).toBe(looking);
    none();
  });
});
