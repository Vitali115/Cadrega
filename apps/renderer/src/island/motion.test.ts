import { describe, expect, it } from "vitest";
import { SpringDriver, type FrameClock } from "./motion";
import { SPRINGS } from "./spring";

/** A frame clock run by hand: each `frame()` advances 1/60 s. */
function handClock() {
  let next: ((now: number) => void) | null = null;
  let t = 0;
  let requests = 0;
  const clock: FrameClock = {
    request: (cb) => {
      next = cb;
      requests++;
      return requests;
    },
    cancel: () => {
      next = null;
    },
  };
  return {
    clock,
    frame() {
      const cb = next;
      next = null;
      t += 1000 / 60;
      cb?.(t);
    },
    get pending() {
      return next !== null;
    },
  };
}

describe("SpringDriver", () => {
  it("applies the start at once, then moves only while a value is off target", () => {
    const h = handClock();
    const seen: number[] = [];
    const d = new SpringDriver({ w: 38 }, (v) => seen.push(v.w), h.clock);
    expect(seen).toEqual([38]);
    expect(h.pending).toBe(false);
    d.to({ w: 200 }, SPRINGS.open);
    expect(h.pending).toBe(true);
    for (let i = 0; i < 120 && h.pending; i++) h.frame();
    expect(h.pending).toBe(false);
    expect(seen.at(-1)).toBe(200);
    // The open spring overshoots a little on the way.
    expect(Math.max(...seen)).toBeGreaterThan(200);
  });

  it("jumps when asked (reduced motion) without starting frames", () => {
    const h = handClock();
    let last = 0;
    const d = new SpringDriver({ w: 0, h: 0 }, (v) => (last = v.w + v.h), h.clock);
    d.to({ w: 10, h: 5 }, SPRINGS.close, true);
    expect(last).toBe(15);
    expect(h.pending).toBe(false);
  });

  it("retargets mid-flight from where it is, and stops on dispose", () => {
    const h = handClock();
    const seen: number[] = [];
    const d = new SpringDriver({ w: 0 }, (v) => seen.push(v.w), h.clock);
    d.to({ w: 100 }, SPRINGS.close);
    for (let i = 0; i < 4; i++) h.frame();
    const mid = seen.at(-1)!;
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(100);
    d.to({ w: 0 }, SPRINGS.close);
    h.frame();
    // Its velocity carries it on a little before it turns back.
    expect(seen.at(-1)!).toBeGreaterThanOrEqual(mid - 1);
    d.dispose();
    expect(h.pending).toBe(false);
  });

  it("does not start frames for a target it already rests on", () => {
    const h = handClock();
    const d = new SpringDriver({ w: 38 }, () => {}, h.clock);
    d.to({ w: 38 }, SPRINGS.open);
    expect(h.pending).toBe(false);
    expect(d.moving).toBe(false);
  });
});

describe("SpringDriver: springs per target", () => {
  it("keeps the spring a value is on when the same target is asked again", () => {
    const h = handClock();
    const bouncy: number[] = [];
    const d = new SpringDriver({ w: 0 }, (v) => bouncy.push(v.w), h.clock);
    d.to({ w: 100 }, SPRINGS.swap);
    h.frame();
    // A re-measure that lands on the same size, with another spring.
    d.to({ w: 100 }, SPRINGS.close);
    for (let i = 0; i < 200 && h.pending; i++) h.frame();
    // Still the bouncy one: it went past the target.
    expect(Math.max(...bouncy)).toBeGreaterThan(110);
  });
});
