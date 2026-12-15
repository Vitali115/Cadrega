import { describe, expect, it } from "vitest";
import { SPRINGS, dampingRatio, overshoot, settleTime, springEasing, stepSpring } from "./spring";

describe("island springs", () => {
  it("lands on the target and stays", () => {
    for (const c of Object.values(SPRINGS)) {
      let s = { x: 0, v: 0 };
      for (let i = 0; i < 240; i++) s = stepSpring(s.x, s.v, 100, c, 1 / 60);
      expect(s.x).toBeCloseTo(100, 3);
      expect(Math.abs(s.v)).toBeLessThan(0.01);
    }
  });

  it("is exact: one step of a second equals sixty steps of a sixtieth", () => {
    for (const c of [SPRINGS.open, SPRINGS.close, { mass: 1, stiffness: 100, damping: 40 }]) {
      const once = stepSpring(10, 50, 200, c, 0.25);
      let s = { x: 10, v: 50 };
      for (let i = 0; i < 15; i++) s = stepSpring(s.x, s.v, 200, c, 0.25 / 15);
      expect(s.x).toBeCloseTo(once.x, 6);
      expect(s.v).toBeCloseTo(once.v, 4);
    }
  });

  it("keeps the velocity when retargeted mid-flight", () => {
    const mid = stepSpring(0, 0, 100, SPRINGS.open, 0.05);
    expect(mid.v).toBeGreaterThan(0);
    const after = stepSpring(mid.x, mid.v, 0, SPRINGS.open, 1 / 240);
    // Still moving up an instant after being sent back down.
    expect(after.x).toBeGreaterThan(mid.x);
  });

  it("overshoots only below critical damping", () => {
    expect(dampingRatio(SPRINGS.close)).toBeCloseTo(1, 2);
    expect(overshoot(SPRINGS.close)).toBeLessThan(0.001);
    expect(overshoot({ mass: 1, stiffness: 100, damping: 60 })).toBe(0);
    expect(overshoot(SPRINGS.open)).toBeGreaterThan(0.01);
    expect(overshoot(SPRINGS.swap)).toBeGreaterThan(overshoot(SPRINGS.open));
  });

  it("settles in about the time Figma reports for the same spring", () => {
    // Figma's durations, stored next to each spring in the file.
    const figma: [keyof typeof SPRINGS, number][] = [
      ["open", 0.476],
      ["close", 0.326],
      ["swap", 0.847],
      ["settle", 0.875],
    ];
    for (const [name, seconds] of figma) {
      const t = settleTime(SPRINGS[name], 100, 0.1);
      expect(t).toBeGreaterThan(seconds * 0.6);
      expect(t).toBeLessThan(seconds * 1.4);
    }
  });

  it("turns a spring into a CSS linear() easing that ends at 1", () => {
    const { easing, ms } = springEasing(SPRINGS.open, 20);
    expect(easing.startsWith("linear(0, ")).toBe(true);
    expect(easing.endsWith(", 1)")).toBe(true);
    expect(ms).toBeGreaterThan(200);
    expect(ms).toBeLessThan(900);
  });
});
