import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rubber, Spring, SPACES, velocity } from "./physics";
import { WheelGesture } from "./wheel";
import { arrange } from "./windows";

const wheel = (t: number, dx: number, dy = 0) => ({ timeStamp: t, deltaX: dx, deltaY: dy }) as WheelEvent;

describe("springs", () => {
  it("settles the Spaces release on its target, carrying the speed", () => {
    const s = new Spring(0, 0.25);
    void s.to(1135, SPACES, 4000);
    let t = 0;
    while (s.live && t < 3) { s.step(1 / 120); t += 1 / 120; }
    expect(s.x).toBe(1135);
    // the measured curve lands within a pixel in about 0.8–1 s
    expect(t).toBeGreaterThan(0.5);
    expect(t).toBeLessThan(1.4);
  });
  it("gives the same curve at 60 and 120 Hz", () => {
    const a = new Spring(0, 0.01), b = new Spring(0, 0.01);
    void a.to(100, SPACES); void b.to(100, SPACES);
    for (let i = 0; i < 12; i++) a.step(1 / 120);
    for (let i = 0; i < 6; i++) b.step(1 / 60);
    expect(Math.abs(a.x - b.x)).toBeLessThan(0.01);
  });
  it("resists more the further it is pulled", () => {
    expect(rubber(100, 1000)).toBeLessThan(100);
    expect(rubber(400, 1000) - rubber(300, 1000)).toBeLessThan(rubber(100, 1000));
    expect(rubber(-100, 1000)).toBe(-rubber(100, 1000));
  });
  it("measures speed over the last 80 ms", () => {
    expect(velocity([{ t: 0, v: 0 }, { t: 50, v: 100 }])).toBe(2000);
  });
  it("runs a motion ahead on a copy: the real one moves on only when told", async () => {
    const real = new Spring(0, 0.25);
    let landed = false;
    void real.to(100, SPACES, 300).then(() => (landed = true));
    const ghost = real.ghost();
    while (ghost.live) ghost.step(1 / 60);
    await Promise.resolve();
    expect(ghost.x).toBe(100);
    expect(real.x).toBe(0);
    expect(real.live).toBe(true);
    expect(landed).toBe(false);
    real.set(ghost.target);
    await Promise.resolve();
    expect(landed).toBe(true);
  });
  it("taken over midway it goes on as if it had never stopped", () => {
    const whole = new Spring(0, 0.01);
    void whole.to(100, SPACES, 300);
    const played = whole.ghost();
    for (let i = 0; i < 12; i++) played.step(1 / 60);
    const taken = whole.ghost();
    taken.place(played.x, played.v);
    for (let i = 0; i < 12; i++) {
      played.step(1 / 60);
      taken.step(1 / 60);
    }
    expect(taken.x).toBe(played.x);
    expect(taken.target).toBe(100);
  });
});

describe("wheel gesture", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(performance.now()), 16));
    vi.stubGlobal("cancelAnimationFrame", (id: ReturnType<typeof setTimeout>) => clearTimeout(id));
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
  const record = (accept = true) => {
    const log: string[] = [];
    let sum = 0;
    const g = new WheelGesture({
      begin: (axis) => { log.push("begin " + axis); return accept; },
      move: (d) => { sum += d; },
      end: () => log.push("end " + Math.round(sum)),
    });
    return { g, log, sum: () => sum };
  };
  it("locks an axis, follows the fingers and ends on a quiet gap", () => {
    vi.useFakeTimers();
    const { g, log } = record();
    for (let i = 0; i < 10; i++) g.feed(wheel(i * 8, 30, 2));
    expect(log).toEqual(["begin x"]);
    vi.advanceTimersByTime(70);
    expect(log).toEqual(["begin x"]);
    vi.advanceTimersByTime(16);
    expect(log).toEqual(["begin x", "end 300"]);
  });
  it("ends on the momentum tail and swallows it", () => {
    vi.useFakeTimers();
    const { g, log } = record();
    let t = 0;
    for (let i = 0; i < 8; i++) g.feed(wheel((t += 8), 40));
    const tail = [30, 24, 18, 13, 9, 6, 4, 3, 2, 1];
    const taken = tail.map((d) => g.feed(wheel((t += 8), d)));
    expect(log[1]).toMatch(/^end/);
    expect(taken.every(Boolean)).toBe(true); // the tail is ours, not the page's
    expect(log.filter((l) => l.startsWith("begin"))).toHaveLength(1);
  });
  it("lets a gesture go when its owner does not want it", () => {
    vi.useFakeTimers();
    const { g, log } = record(false);
    const taken = [g.feed(wheel(0, 0, 10)), g.feed(wheel(8, 0, 10))];
    expect(taken).toEqual([false, false]);
    vi.advanceTimersByTime(70);
    expect(log).toEqual(["begin y"]);
  });

  describe("as macOS tells it", () => {
    const BEGAN = 1, CHANGED = 4, ENDED = 8, CANCELLED = 16, MAY_BEGIN = 32;
    /** The clock macOS's events count on, at a fixed distance from a wheel event's. */
    const ZERO = 300_000_000;
    /** What macOS says of `t`, on a wheel event's clock, read as it happened. */
    const told = (g: WheelGesture, phase: number, momentum: number, dx: number, dy: number, t: number) =>
      g.fingers(phase, momentum, dx, dy, ZERO + t, t);
    const swipe = (g: WheelGesture, from: number, deltas: number[]) => {
      let t = from;
      told(g, BEGAN, 0, 0, 0, t);
      for (const d of deltas) told(g, CHANGED, 0, d, 0, (t += 8));
      return t;
    };
    it("starts when they touch and ends the moment they lift", () => {
      const { g, log } = record();
      const t = swipe(g, 0, [20, 30, 30]);
      g.feed(wheel(t, 80));
      expect(log).toEqual(["begin x"]);
      expect(g.busy).toBe(true);
      told(g, ENDED, 0, 0, 0, t + 8);
      expect(log).toEqual(["begin x", "end 80"]);
      expect(g.busy).toBe(false);
    });
    it("takes the deltas from macOS, however the wheel events came merged", () => {
      const { g, sum } = record();
      const t = swipe(g, 0, [10, 20, 30, 40]);
      // A long task: one late event for all four.
      g.feed(wheel(t, 100));
      told(g, CHANGED, 0, 5, 0, t + 8);
      expect(sum()).toBe(105);
    });
    it("momentum moves nothing, and stays ours to stop", () => {
      const { g, log, sum } = record();
      let t = swipe(g, 0, [40, 40]);
      g.feed(wheel(t, 40));
      told(g, ENDED, 0, 0, 0, (t += 8));
      for (const [momentum, d] of [[BEGAN, 30], [CHANGED, 20], [CHANGED, 10]]) {
        told(g, 0, momentum!, d!, 0, (t += 8));
        expect(g.feed(wheel(t, d!))).toBe(true);
      }
      expect(sum()).toBe(80);
      expect(log).toEqual(["begin x", "end 80"]);
    });
    it("a second swipe right behind the first counts, however late its events reach the page", () => {
      const { g, log, sum } = record();
      let t = swipe(g, 0, [60, 60, 60]);
      g.feed(wheel(t, 60));
      told(g, ENDED, 0, 0, 0, (t += 8));
      told(g, 0, BEGAN, 40, 0, (t += 8));
      // New fingers stop the momentum, 8 ms after it began.
      t = swipe(g, t + 8, [20, 30, 40]);
      // All of it was in line behind a chat mounting: late, large, close behind.
      vi.setSystemTime(Date.now() + 400);
      expect(g.feed(wheel(t, 90))).toBe(true);
      told(g, ENDED, 0, 0, 0, t + 8);
      expect(log).toEqual(["begin x", "end 180", "begin x", "end 270"]);
      expect(sum()).toBe(270);
    });
    it("they may lift before any of it reaches the page", () => {
      const { g, log } = record();
      const t = swipe(g, 0, [30, 30]);
      told(g, ENDED, 0, 0, 0, t + 8);
      expect(log).toEqual([]);
      expect(g.feed(wheel(t, 60))).toBe(true);
      expect(log).toEqual(["begin x", "end 60"]);
    });
    it("a gesture that is not ours goes free, momentum too", () => {
      const { g, log } = record(false);
      let t = swipe(g, 0, [30, 30]);
      expect(g.feed(wheel(t, 60))).toBe(false);
      told(g, ENDED, 0, 0, 0, (t += 8));
      told(g, 0, BEGAN, 20, 0, (t += 8));
      expect(g.feed(wheel(t, 20))).toBe(false);
      expect(log).toEqual(["begin x"]);
    });
    it("fingers that rest and lift without moving are nothing", () => {
      const { g, log } = record();
      told(g, MAY_BEGIN, 0, 0, 0, 0);
      told(g, CANCELLED, 0, 0, 0, 80);
      expect(log).toEqual([]);
      expect(g.busy).toBe(false);
    });
    it("fingers touching mid momentum, then moving: one new gesture", () => {
      const { g, log } = record();
      let t = swipe(g, 0, [50, 50]);
      g.feed(wheel(t, 50));
      told(g, ENDED, 0, 0, 0, (t += 8));
      told(g, 0, BEGAN, 40, 0, (t += 8));
      told(g, MAY_BEGIN, 0, 0, 0, (t += 8));
      t = swipe(g, t + 40, [15, 15]);
      g.feed(wheel(t, 15));
      expect(log).toEqual(["begin x", "end 100", "begin x"]);
    });
    it("a wheel event ahead of macOS's word of the same fingers: the same gesture", () => {
      const { g, log, sum } = record();
      const at = performance.now();
      // A word from macOS, long since: it speaks here.
      told(g, CANCELLED, 0, 0, 0, at);
      vi.advanceTimersByTime(1000);
      expect(g.feed(wheel(at + 990, 20))).toBe(false);
      expect(log).toEqual([]);
      told(g, MAY_BEGIN, 0, 0, 0, at + 985);
      told(g, BEGAN, 0, 20, 0, at + 990);
      told(g, CHANGED, 0, 30, 0, at + 998);
      vi.advanceTimersByTime(100);
      told(g, ENDED, 0, 0, 0, at + 1006);
      expect(log).toEqual(["begin x", "end 50"]);
      expect(sum()).toBe(50);
    });
    it("a mouse's wheel gets no word from macOS, and is read from its events", () => {
      const { g, log } = record();
      const at = performance.now();
      told(g, CANCELLED, 0, 0, 0, at);
      vi.advanceTimersByTime(1000);
      g.feed(wheel(at + 1000, 30));
      expect(log).toEqual([]);
      vi.advanceTimersByTime(20);
      expect(log).toEqual(["begin x"]);
      vi.advanceTimersByTime(100);
      expect(log).toEqual(["begin x", "end 30"]);
    });
    it("with no module, a wheel is read at once", () => {
      const { g, log } = record();
      g.feed(wheel(0, 30));
      expect(log).toEqual(["begin x"]);
    });
    it("no word of the lift and new fingers: the old gesture ends first", () => {
      const { g, log } = record();
      const at = performance.now();
      const t = swipe(g, at, [40, 40]);
      g.feed(wheel(t, 40));
      vi.advanceTimersByTime(300);
      swipe(g, t + 300, [10]);
      expect(log).toEqual(["begin x", "end 80"]);
    });
    it("a mouse's wheel afterwards is read from its events", () => {
      const { g, log } = record();
      const t = swipe(g, 0, [40, 40]);
      g.feed(wheel(t, 40));
      told(g, ENDED, 0, 0, 0, t + 8);
      vi.advanceTimersByTime(300);
      // The clock of wheel events runs at a fixed distance: this one is later than the lift.
      g.feed(wheel(t + 400, 30));
      vi.advanceTimersByTime(150);
      expect(log).toEqual(["begin x", "end 80", "begin x", "end 110"]);
    });
    it("a gesture read from wheel events alone before any word from macOS stays so: one count", () => {
      const { g, sum, log } = record();
      g.feed(wheel(0, 60));
      expect(sum()).toBe(60);
      told(g, BEGAN, 0, 0, 0, 0);
      told(g, CHANGED, 0, 60, 0, 8);
      g.feed(wheel(8, 50));
      told(g, CHANGED, 0, 50, 0, 16);
      expect(sum()).toBe(110);
      expect(log).toEqual(["begin x"]);
      expect(g.busy).toBe(true);
      told(g, ENDED, 0, 0, 0, 24);
      // What was in line before the lift still counts, read after word of it.
      g.feed(wheel(16, 40));
      vi.advanceTimersByTime(100);
      expect(log).toEqual(["begin x", "end 150"]);
      expect(g.busy).toBe(false);
    });
    it("a wheel event of the next fingers, taken by a gesture read alone, does not cost them theirs", () => {
      const { g, log } = record();
      const at = performance.now();
      told(g, CANCELLED, 0, 0, 0, at);
      vi.advanceTimersByTime(1000);
      // The first swipe, read from its wheel events, with macOS's word well behind them.
      g.feed(wheel(at + 1000, 2));
      vi.advanceTimersByTime(20);
      g.feed(wheel(at + 1016, 150));
      told(g, MAY_BEGIN, 0, 0, 0, at + 995);
      told(g, BEGAN, 0, 2, 0, at + 1000);
      told(g, CHANGED, 0, 150, 0, at + 1016);
      // The first of the next fingers' wheel events, ahead of all macOS says from here on.
      g.feed(wheel(at + 1080, 2));
      vi.advanceTimersByTime(100);
      told(g, ENDED, 0, 0, 0, at + 1040);
      told(g, 0, BEGAN, 25, 0, at + 1050);
      told(g, MAY_BEGIN, 0, 0, 0, at + 1075);
      told(g, BEGAN, 0, 2, 0, at + 1080);
      told(g, CHANGED, 0, 60, 0, at + 1090);
      told(g, CHANGED, 0, 60, 0, at + 1100);
      expect(g.feed(wheel(at + 1100, 120))).toBe(true);
      told(g, ENDED, 0, 0, 0, at + 1110);
      expect(log.filter((l) => l.startsWith("begin"))).toHaveLength(2);
      expect(log.filter((l) => l.startsWith("end"))).toHaveLength(2);
    });
    it("all of a gesture's wheel events taken by the one before: right behind it, it still counts", () => {
      const { g, log } = record();
      const at = performance.now();
      told(g, CANCELLED, 0, 0, 0, at);
      vi.advanceTimersByTime(1000);
      g.feed(wheel(at + 1000, 150));
      vi.advanceTimersByTime(20);
      told(g, MAY_BEGIN, 0, 0, 0, at + 995);
      told(g, BEGAN, 0, 150, 0, at + 1000);
      told(g, ENDED, 0, 0, 0, at + 1040);
      told(g, MAY_BEGIN, 0, 0, 0, at + 1060);
      told(g, BEGAN, 0, 150, 0, at + 1070);
      expect(log).toEqual(["begin x", "end 150"]);
      vi.advanceTimersByTime(50);
      expect(log).toEqual(["begin x", "end 150", "begin x"]);
    });
    it("a flick read from its wheel events ends when it lifted, not when they fell silent", () => {
      const ends: unknown[] = [];
      const g = new WheelGesture({ begin: () => true, move: () => {}, end: (t) => ends.push(t) });
      const at = performance.now();
      told(g, CANCELLED, 0, 0, 0, at);
      vi.advanceTimersByTime(1000);
      g.feed(wheel(at + 1000, 90));
      vi.advanceTimersByTime(20);
      told(g, MAY_BEGIN, 0, 0, 0, at + 995);
      told(g, BEGAN, 0, 90, 0, at + 1000);
      told(g, ENDED, 0, 0, 0, at + 1008);
      vi.advanceTimersByTime(100);
      expect(ends).toEqual([at + 1008]);
    });
    it("macOS's word well behind the wheel events: all of the swipe still counts", () => {
      const { g, sum, log } = record();
      const at = performance.now();
      told(g, CANCELLED, 0, 0, 0, at);
      vi.advanceTimersByTime(1000);
      g.feed(wheel(at + 1000, 20));
      vi.advanceTimersByTime(20);
      expect(log).toEqual(["begin x"]);
      told(g, MAY_BEGIN, 0, 0, 0, at + 995);
      told(g, BEGAN, 0, 20, 0, at + 1000);
      for (let k = 1; k <= 6; k++) {
        g.feed(wheel(at + 1000 + k * 8, 30));
        told(g, CHANGED, 0, 30, 0, at + 1000 + k * 8);
      }
      told(g, ENDED, 0, 0, 0, at + 1056);
      vi.advanceTimersByTime(100);
      expect(log).toEqual(["begin x", "end 200"]);
      expect(sum()).toBe(200);
    });
    it("released from wheel events alone before macOS's word came: not read again", () => {
      const { g, log } = record();
      const at = performance.now();
      told(g, CANCELLED, 0, 0, 0, at);
      vi.advanceTimersByTime(1000);
      for (const d of [0, 8, 16]) g.feed(wheel(at + 1000 + d, 60));
      vi.advanceTimersByTime(300);
      expect(log).toEqual(["begin x", "end 180"]);
      told(g, MAY_BEGIN, 0, 0, 0, at + 995);
      told(g, BEGAN, 0, 60, 0, at + 1000);
      told(g, CHANGED, 0, 120, 0, at + 1016);
      // One more of its wheel events, late: nothing new either.
      g.feed(wheel(at + 1024, 30));
      told(g, CHANGED, 0, 30, 0, at + 1024);
      told(g, ENDED, 0, 0, 0, at + 1032);
      expect(log).toEqual(["begin x", "end 180"]);
    });
    it("a flick's speed is on one clock, whichever came first", () => {
      const times: number[] = [];
      const g = new WheelGesture({ begin: () => true, move: (_d, t) => times.push(t), end: () => {} });
      const at = performance.now();
      told(g, CANCELLED, 0, 0, 0, at);
      vi.advanceTimersByTime(1000);
      g.feed(wheel(at + 1000, 30));
      g.feed(wheel(at + 1008, 30));
      told(g, MAY_BEGIN, 0, 0, 0, at + 990);
      told(g, BEGAN, 0, 30, 0, at + 1000);
      told(g, CHANGED, 0, 30, 0, at + 1008);
      told(g, CHANGED, 0, 30, 0, at + 1016);
      expect(times).toEqual([ZERO + at + 1000, ZERO + at + 1008, ZERO + at + 1016]);
    });
    it("a merged wheel event with a turn in it invents nothing", () => {
      const { g, sum } = record();
      const at = performance.now();
      told(g, CANCELLED, 0, 0, 0, at);
      vi.advanceTimersByTime(1000);
      g.feed(wheel(at + 1016, 100));
      told(g, MAY_BEGIN, 0, 0, 0, at + 990);
      told(g, BEGAN, 0, -10, 0, at + 1000);
      told(g, CHANGED, 0, 55, 0, at + 1008);
      told(g, CHANGED, 0, 55, 0, at + 1016);
      told(g, ENDED, 0, 0, 0, at + 1024);
      expect(sum()).toBe(100);
    });
    it("fingers that rest and lift, told after the wheel events of the next: one gesture", () => {
      const { g, log, sum } = record();
      const at = performance.now();
      told(g, CANCELLED, 0, 0, 0, at);
      vi.advanceTimersByTime(1000);
      g.feed(wheel(at + 1050, 60));
      g.feed(wheel(at + 1058, 60));
      told(g, MAY_BEGIN, 0, 0, 0, at + 990);
      told(g, CANCELLED, 0, 0, 0, at + 1000);
      told(g, MAY_BEGIN, 0, 0, 0, at + 1040);
      told(g, BEGAN, 0, 60, 0, at + 1050);
      told(g, CHANGED, 0, 60, 0, at + 1058);
      told(g, ENDED, 0, 0, 0, at + 1066);
      expect(log).toEqual(["begin x", "end 120"]);
      expect(sum()).toBe(120);
    });
    it("a wheel event of the next gesture does not speak for one over an iframe", () => {
      const seen: string[] = [];
      const g = new WheelGesture({ begin: (axis, event) => (seen.push(`begin ${axis} ${event.deltaX}`), true), move: () => {}, end: () => seen.push("end") });
      const at = performance.now();
      told(g, CANCELLED, 0, 0, 0, at);
      vi.advanceTimersByTime(2000);
      told(g, MAY_BEGIN, 0, 0, 0, at + 1010);
      told(g, BEGAN, 0, 180, 0, at + 1020);
      // No wheel of it reached the page. The next one's did, ahead of all the rest of macOS's word.
      g.feed(wheel(at + 1080, 160));
      expect(seen).toEqual([]);
      told(g, ENDED, 0, 0, 0, at + 1030);
      told(g, MAY_BEGIN, 0, 0, 0, at + 1060);
      told(g, BEGAN, 0, 160, 0, at + 1070);
      told(g, CHANGED, 0, 10, 0, at + 1080);
      told(g, ENDED, 0, 0, 0, at + 1090);
      expect(seen).toEqual(["begin x 160", "end"]);
    });
    it("read late with no word yet, the clocks are still known", () => {
      const seen: string[] = [];
      const g = new WheelGesture({ begin: (axis, event) => (seen.push(`begin ${axis} ${event.deltaX}`), true), move: () => {}, end: () => seen.push("end") });
      const at = performance.now();
      // Asked when the page was idle, long before.
      g.fingers(0, 0, 0, 0, ZERO + at, at);
      vi.advanceTimersByTime(200);
      // All of it read long after it happened: the clocks look further apart, and are not.
      g.fingers(MAY_BEGIN, 0, 0, 0, ZERO + at + 10, at + 200);
      g.fingers(BEGAN, 0, 150, 0, ZERO + at + 20, at + 200);
      g.fingers(ENDED, 0, 0, 0, ZERO + at + 40, at + 200);
      g.fingers(0, ENDED, 0, 0, ZERO + at + 60, at + 200);
      expect(g.feed(wheel(at + 20, 150))).toBe(true);
      expect(seen).toEqual(["begin x 150", "end"]);
    });
    it("a ⌘ gesture right behind another: the last one's wheel event does not say no for it", () => {
      const seen: string[] = [];
      const g = new WheelGesture({
        begin: (axis, event) => {
          seen.push(`${axis} ${event.metaKey}`);
          return axis === "x" || !!event.metaKey;
        },
        move: () => {},
        end: () => {},
      });
      const at = performance.now();
      told(g, MAY_BEGIN, 0, 0, 0, at);
      told(g, BEGAN, 0, 150, 0, at);
      g.feed({ ...wheel(at, 150), metaKey: false });
      vi.advanceTimersByTime(10);
      told(g, ENDED, 0, 0, 0, at + 10);
      vi.advanceTimersByTime(10);
      told(g, MAY_BEGIN, 0, 0, 0, at + 20);
      told(g, BEGAN, 0, 0, -60, at + 20);
      // Its own wheel event late: nothing is decided for it meanwhile.
      vi.advanceTimersByTime(60);
      expect(seen).toEqual(["x false"]);
      expect(g.feed({ ...wheel(at + 20, 0, -60), metaKey: true })).toBe(true);
      expect(seen).toEqual(["x false", "y true"]);
    });
    it("five whole gestures read before any of their wheel events all count", () => {
      const seen: number[] = [];
      const g = new WheelGesture({ begin: (_axis, event) => (seen.push(event.deltaX), true), move: () => {}, end: () => {} });
      const at = performance.now();
      told(g, CANCELLED, 0, 0, 0, at);
      vi.advanceTimersByTime(1000);
      for (let k = 0; k < 5; k++) {
        const from = at + k * 100;
        told(g, MAY_BEGIN, 0, 0, 0, from);
        told(g, BEGAN, 0, 150 + k, 0, from + 8);
        told(g, ENDED, 0, 0, 0, from + 16);
      }
      told(g, 0, ENDED, 0, 0, at + 500);
      for (let k = 0; k < 5; k++) g.feed(wheel(at + k * 100 + 8, 150 + k));
      expect(seen).toEqual([150, 151, 152, 153, 154]);
    });
    it("a wheel event in line since before new fingers belongs to the last gesture", () => {
      const seen: string[] = [];
      const g = new WheelGesture({
        begin: (axis, event) => { seen.push(`begin ${axis} ${event.metaKey}`); return false; },
        move: () => {},
        end: () => {},
      });
      const at = performance.now();
      told(g, BEGAN, 0, 0, 0, at);
      told(g, CHANGED, 0, 40, 0, at);
      g.feed(wheel(at, 40));
      expect(seen).toEqual(["begin x undefined"]);
      vi.advanceTimersByTime(300);
      told(g, ENDED, 0, 0, 0, at + 300);
      vi.advanceTimersByTime(100);
      // A vertical scroll, and behind it in line a wheel of the swipe before.
      told(g, BEGAN, 0, 0, 0, at + 400);
      told(g, CHANGED, 0, 0, 30, at + 400);
      expect(g.feed(wheel(at + 200, 0, 30))).toBe(false);
      expect(seen).toEqual(["begin x undefined"]);
      expect(g.feed(wheel(at + 400, 0, 30))).toBe(false);
      expect(seen).toEqual(["begin x undefined", "begin y undefined"]);
    });
    it("a whole gesture over before its first wheel event reached the page still counts", () => {
      const { g, log, sum } = record();
      const at = performance.now();
      told(g, BEGAN, 0, 0, 0, at);
      for (const d of [60, 60, 60]) told(g, CHANGED, 0, d, 0, at);
      told(g, ENDED, 0, 0, 0, at);
      told(g, 0, BEGAN, 40, 0, at);
      told(g, 0, ENDED, 0, 0, at);
      expect(log).toEqual([]);
      expect(g.feed(wheel(at, 180))).toBe(true);
      expect(log).toEqual(["begin x", "end 180"]);
      expect(sum()).toBe(180);
    });
    it("the only wheel event of new fingers came before macOS's word of them", () => {
      const { g, log } = record();
      const at = performance.now();
      told(g, BEGAN, 0, 0, 0, at);
      told(g, CHANGED, 0, 60, 0, at);
      g.feed(wheel(at, 60));
      vi.advanceTimersByTime(8);
      told(g, ENDED, 0, 0, 0, at + 8);
      // The second swipe, all of it in one late event, ahead of its phases.
      vi.advanceTimersByTime(40);
      expect(g.feed(wheel(at + 30, 180))).toBe(true);
      told(g, BEGAN, 0, 0, 0, at + 20);
      for (const d of [60, 60, 60]) told(g, CHANGED, 0, d, 0, at + 24);
      told(g, ENDED, 0, 0, 0, at + 34);
      expect(log).toEqual(["begin x", "end 60", "begin x", "end 240"]);
    });
    it("the wheel event of new fingers overtook the word that the last ones lifted", () => {
      const { g, log } = record();
      const at = performance.now();
      told(g, BEGAN, 0, 0, 0, at);
      told(g, CHANGED, 0, 60, 0, at);
      g.feed(wheel(at, 60));
      vi.advanceTimersByTime(40);
      // Input goes first: the second swipe, in one event, ahead of all macOS said since.
      expect(g.feed(wheel(at + 30, 180))).toBe(true);
      told(g, ENDED, 0, 0, 0, at + 8);
      told(g, MAY_BEGIN, 0, 0, 0, at + 16);
      told(g, BEGAN, 0, 0, 0, at + 20);
      for (const d of [60, 60, 60]) told(g, CHANGED, 0, d, 0, at + 24);
      told(g, ENDED, 0, 0, 0, at + 34);
      expect(log).toEqual(["begin x", "end 60", "begin x", "end 240"]);
    });
    it("fingers resting before they move: what is in line is still the gesture before", () => {
      const { g, log } = record();
      const at = performance.now();
      told(g, BEGAN, 0, 0, 0, at);
      told(g, CHANGED, 0, 60, 0, at);
      g.feed(wheel(at, 60));
      vi.advanceTimersByTime(8);
      told(g, ENDED, 0, 0, 0, at + 8);
      vi.advanceTimersByTime(8);
      told(g, 0, BEGAN, 40, 0, at + 16);
      vi.advanceTimersByTime(44);
      told(g, MAY_BEGIN, 0, 0, 0, at + 60);
      vi.advanceTimersByTime(40);
      told(g, BEGAN, 0, 0, 0, at + 100);
      vi.advanceTimersByTime(8);
      told(g, CHANGED, 0, 0, 30, at + 108);
      // Its momentum, out of a long task: ours to stop, and it says nothing of these.
      expect(g.feed(wheel(at + 30, 40))).toBe(true);
      expect(log).toEqual(["begin x", "end 60"]);
    });
    it("a lift that never came: the gesture is over, and fingers still there start anew", () => {
      const { g, log } = record();
      const at = performance.now();
      told(g, BEGAN, 0, 0, 0, at);
      told(g, CHANGED, 0, 40, 0, at);
      g.feed(wheel(at, 40));
      expect(g.touching).toBe(true);
      vi.advanceTimersByTime(7000);
      expect(g.touching).toBe(true);
      vi.advanceTimersByTime(2000);
      expect(g.touching).toBe(false);
      expect(log).toEqual(["begin x", "end 40"]);
      told(g, CHANGED, 0, 30, 0, at + 9000);
      g.feed(wheel(at + 9000, 30));
      expect(log).toEqual(["begin x", "end 40", "begin x"]);
    });
    it("fingers resting, then moving, are one gesture, with their wheel event read first", () => {
      const { g, log, sum } = record();
      const at = performance.now();
      told(g, CANCELLED, 0, 0, 0, at);
      vi.advanceTimersByTime(1000);
      // The page was busy: the wheel event read first, what macOS said of it after.
      g.feed(wheel(at + 1024, 180));
      expect(log).toEqual([]);
      told(g, MAY_BEGIN, 0, 0, 0, at + 1000);
      told(g, BEGAN, 0, 60, 0, at + 1008);
      told(g, CHANGED, 0, 60, 0, at + 1016);
      expect(log).toEqual([]);
      told(g, CHANGED, 0, 60, 0, at + 1024);
      expect(log).toEqual(["begin x"]);
      vi.advanceTimersByTime(32);
      g.feed(wheel(at + 1032, 20));
      told(g, CHANGED, 0, 20, 0, at + 1032);
      told(g, ENDED, 0, 0, 0, at + 1040);
      expect(log).toEqual(["begin x", "end 200"]);
      expect(sum()).toBe(200);
    });
    it("two whole gestures read before any of their wheel events, each told by its own", () => {
      const seen: string[] = [];
      const g = new WheelGesture({
        begin: (axis, event) => (seen.push(`begin ${axis} ${event.deltaX}`), true),
        move: () => {},
        end: () => seen.push("end"),
      });
      const at = performance.now();
      const whole = (from: number, d: number) => {
        told(g, MAY_BEGIN, 0, 0, 0, at + from);
        told(g, BEGAN, 0, 0, 0, at + from + 8);
        told(g, CHANGED, 0, d, 0, at + from + 16);
        told(g, ENDED, 0, 0, 0, at + from + 24);
      };
      // What says how the clocks stand, read at once.
      told(g, CANCELLED, 0, 0, 0, at);
      vi.advanceTimersByTime(100);
      whole(0, 150);
      whole(40, 180);
      told(g, 0, ENDED, 0, 0, at + 72);
      expect(seen).toEqual([]);
      vi.advanceTimersByTime(4);
      expect(g.feed(wheel(at + 16, 150))).toBe(true);
      expect(seen).toEqual(["begin x 150", "end"]);
      expect(g.feed(wheel(at + 56, 180))).toBe(true);
      expect(seen).toEqual(["begin x 150", "end", "begin x 180", "end"]);
    });
    it("several gestures' wheel events read before any word of them, each tells its own", () => {
      const seen: string[] = [];
      const g = new WheelGesture({
        begin: (axis, event) => (seen.push(`begin ${axis} ${event.deltaX}`), true),
        move: () => {},
        end: () => seen.push("end"),
      });
      const at = performance.now();
      told(g, MAY_BEGIN, 0, 0, 0, at);
      told(g, BEGAN, 0, 150, 0, at + 8);
      g.feed(wheel(at + 8, 150));
      vi.advanceTimersByTime(100);
      // Input goes first: two more gestures, read ahead of all macOS said of them.
      g.feed(wheel(at + 56, 160));
      g.feed(wheel(at + 88, 170));
      told(g, ENDED, 0, 0, 0, at + 16);
      told(g, MAY_BEGIN, 0, 0, 0, at + 40);
      told(g, BEGAN, 0, 160, 0, at + 48);
      told(g, ENDED, 0, 0, 0, at + 64);
      told(g, MAY_BEGIN, 0, 0, 0, at + 72);
      told(g, BEGAN, 0, 170, 0, at + 80);
      told(g, ENDED, 0, 0, 0, at + 96);
      expect(seen).toEqual(["begin x 150", "end", "begin x 160", "end", "begin x 170", "end"]);
    });
    it("fingers over a page or an iframe: no wheel event comes, and nothing is ours", () => {
      const { g, log } = record();
      const at = performance.now();
      told(g, MAY_BEGIN, 0, 0, 0, at);
      told(g, BEGAN, 0, 150, 0, at);
      vi.advanceTimersByTime(100);
      told(g, ENDED, 0, 0, 0, at + 100);
      vi.advanceTimersByTime(300);
      expect(log).toEqual([]);
      // Much later, over the chat: that gesture is not told by this one's wheel.
      vi.advanceTimersByTime(2000);
      told(g, MAY_BEGIN, 0, 0, 0, at + 2400);
      told(g, BEGAN, 0, 40, 0, at + 2400);
      g.feed(wheel(at + 2400, 40));
      expect(log).toEqual(["begin x"]);
    });
    it("fingers right behind one of ours, with all their wheel events lost in the switch, still count", () => {
      const { g, log } = record();
      const at = performance.now();
      told(g, MAY_BEGIN, 0, 0, 0, at);
      told(g, BEGAN, 0, 150, 0, at);
      g.feed(wheel(at, 150));
      vi.advanceTimersByTime(16);
      told(g, ENDED, 0, 0, 0, at + 16);
      vi.advanceTimersByTime(16);
      told(g, 0, BEGAN, 40, 0, at + 32);
      vi.advanceTimersByTime(8);
      told(g, MAY_BEGIN, 0, 0, 0, at + 40);
      told(g, BEGAN, 0, 150, 0, at + 48);
      expect(log).toEqual(["begin x", "end 150"]);
      vi.advanceTimersByTime(40);
      expect(log).toEqual(["begin x", "end 150", "begin x"]);
      told(g, ENDED, 0, 0, 0, at + 88);
      expect(log).toEqual(["begin x", "end 150", "begin x", "end 300"]);
    });
    it("macOS taking a gesture back says so", () => {
      const ends: unknown[] = [];
      const g = new WheelGesture({ begin: () => true, move: () => {}, end: (t, cancelled) => ends.push([t, cancelled]) });
      const t = swipe(g, 0, [40, 30]);
      g.feed(wheel(t, 30));
      told(g, CANCELLED, 0, 0, 0, t);
      expect(ends).toEqual([[ZERO + t, true]]);
    });
    it("what was in line since before the end is not a new gesture", () => {
      const { g, log } = record();
      const at = performance.now();
      told(g, BEGAN, 0, 0, 0, at);
      told(g, CHANGED, 0, 40, 0, at);
      expect(g.feed(wheel(at, 40))).toBe(true);
      vi.advanceTimersByTime(8);
      told(g, ENDED, 0, 0, 0, at + 8);
      vi.advanceTimersByTime(300);
      expect(g.feed(wheel(at + 4, 40))).toBe(true);
      expect(log).toEqual(["begin x", "end 40"]);
    });
  });
});

describe("windows in rows", () => {
  const box = (w: number, h: number) => ({ w, h });
  it("keeps every shape and one scale, inside the area", () => {
    const sizes = [box(663, 1030), ...Array.from({ length: 7 }, () => box(684, 980))],
      { placed, s } = arrange(sizes, 1304, 900, 22);
    expect(s).toBeGreaterThan(0.3);
    sizes.forEach((size, i) => {
      expect(placed[i]!.x).toBeGreaterThanOrEqual(-0.01);
      expect(placed[i]!.y).toBeGreaterThanOrEqual(-0.01);
      expect(placed[i]!.x + size.w * s).toBeLessThanOrEqual(1304.01);
      expect(placed[i]!.y + size.h * s).toBeLessThanOrEqual(900.01);
    });
  });
  it("gives a window alone the largest scale, centred", () => {
    const { placed, s } = arrange([box(1000, 800)], 1000, 800, 22);
    expect(s).toBe(0.9);
    expect(placed[0]!.x).toBeCloseTo(50);
    expect(placed[0]!.y).toBeCloseTo(40);
  });
  it("has a place for every window however many, whatever the area", () => {
    const many = Array.from({ length: 500 }, () => ({ w: 684, h: 720 }));
    for (const [w, h] of [[420, 596], [800, 600], [0, 0]] as const) {
      const { placed, s } = arrange(many, w, h, 22);
      expect(placed.filter(Boolean)).toHaveLength(500);
      expect(s).toBeGreaterThan(0);
    }
  });
  it("never leaves a row empty and keeps the order", () => {
    const { placed } = arrange(Array.from({ length: 5 }, () => box(600, 400)), 1300, 900, 22);
    // In reading order: down the rows, then along each.
    for (let i = 1; i < placed.length; i++) {
      const before = placed[i - 1]!,
        now = placed[i]!;
      expect(now.y > before.y || now.x > before.x).toBe(true);
    }
  });
});
