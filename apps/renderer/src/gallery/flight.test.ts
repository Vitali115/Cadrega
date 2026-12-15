import { describe, expect, it } from "vitest";
import { FLIGHT_TIMING, flightKeyframes } from "./flight";
import { HERO_EASING, HERO_MS } from "./motion";

/** The CSS cubic-bezier(x1, y1, x2, y2) at time `t`, solved by bisection. */
function bezier(x1: number, y1: number, x2: number, y2: number, t: number) {
  const at = (a: number, b: number, s: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  let lo = 0,
    hi = 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (at(x1, x2, mid) < t) lo = mid;
    else hi = mid;
  }
  return at(y1, y2, (lo + hi) / 2);
}

describe("the flight", () => {
  const layer = { left: 260, top: 100 };
  const cell = { left: 300, top: 220, width: 159, height: 159 };
  const fitted = { left: 280, top: 164, width: 1284, height: 724 };

  it("goes from the cell's box to the fitted box, in the layer's own px, radius and all", () => {
    expect(flightKeyframes(layer, cell, fitted, { from: 5, to: 0 })).toEqual([
      { left: "40px", top: "120px", width: "159px", height: "159px", borderRadius: "5px" },
      { left: "20px", top: "64px", width: "1284px", height: "724px", borderRadius: "0px" },
    ]);
  });

  it("comes back the other way with the same function, the boxes swapped", () => {
    const [a, b] = flightKeyframes(layer, fitted, cell, { from: 0, to: 5 });
    expect(a).toMatchObject({ left: "20px", width: "1284px", borderRadius: "0px" });
    expect(b).toMatchObject({ left: "40px", width: "159px", borderRadius: "5px" });
  });

  // The curve fitted to the points read off Photos (motion.ts HERO_BEZIER).
  it("takes a quarter of a second on motion.ts's curve: 16 % at a quarter, 54 % at half, 87 % at three quarters", () => {
    expect(FLIGHT_TIMING).toEqual({ duration: HERO_MS, easing: HERO_EASING, fill: "forwards" });
    expect(HERO_MS).toBe(250);
    const [x1, y1, x2, y2] = HERO_EASING.match(/[\d.]+/g)!.map(Number) as [number, number, number, number];
    expect(bezier(x1, y1, x2, y2, 0.25)).toBeCloseTo(0.164, 3);
    expect(bezier(x1, y1, x2, y2, 0.5)).toBeCloseTo(0.536, 3);
    expect(bezier(x1, y1, x2, y2, 0.75)).toBeCloseTo(0.872, 3);
  });
});
