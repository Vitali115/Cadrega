import { describe, expect, it } from "vitest";
import { spring, springEasing, SPRING_MS } from "./motion";

describe("the gallery's spring", () => {
  it("goes as Photos' grid does: half way at 0.14 s, 79 % at 0.24 s, 92 % at 0.34 s, never past the end", () => {
    expect(spring(0)).toBe(0);
    expect(spring(0.14)).toBeCloseTo(0.5, 1);
    expect(spring(0.243)).toBeCloseTo(0.79, 2);
    expect(spring(0.343)).toBeCloseTo(0.92, 2);
    for (let t = 0; t < 2; t += 0.01) expect(spring(t)).toBeLessThanOrEqual(1);
    expect(spring(SPRING_MS / 1000)).toBeGreaterThan(0.995);
  });
  it("is a CSS easing that starts at 0, ends at 1 and only rises", () => {
    const stops = springEasing(20).slice("linear(".length, -1).split(", ").map(Number);
    expect(stops).toHaveLength(21);
    expect(stops[0]).toBe(0);
    expect(stops.at(-1)).toBe(1);
    for (let i = 1; i < stops.length; i++) expect(stops[i]!).toBeGreaterThanOrEqual(stops[i - 1]!);
  });
});
