import { describe, expect, it } from "vitest";
import {
  clampView,
  doubleClickScale,
  fitBox,
  FITTED,
  frameOf,
  limits,
  mixView,
  PAN_SLACK,
  PINCH_FLOOR,
  pinchEnd,
  pinchStep,
  resist,
  shownBox,
  swipeStep,
  unresist,
  zoomAround,
} from "./zoom";

const stage = { width: 1000, height: 700 };
// The frame: 20 to 980 across (960), 64 to 680 down (616).

describe("the fitted box", () => {
  it("fits a wide picture to the frame's width, centred down", () => {
    expect(frameOf(stage)).toEqual({ left: 20, top: 64, width: 960, height: 616 });
    const box = fitBox(stage, { width: 2980, height: 1682 });
    expect(box.width).toBe(960);
    expect(box.height).toBe(Math.round((1682 * 960) / 2980)); // 542
    expect(box.left).toBe(20);
    expect(box.top).toBe(Math.round(64 + (616 - 542) / 2));
  });
  it("fits a tall picture to the frame's height, centred across", () => {
    const box = fitBox(stage, { width: 1200, height: 2400 });
    expect(box.height).toBe(616);
    expect(box.width).toBe(308);
    expect(box.top).toBe(64);
    expect(box.left).toBe(20 + (960 - 308) / 2);
  });
  it("leaves a picture smaller than the frame at its own size", () => {
    expect(fitBox(stage, { width: 300, height: 200 })).toEqual({ left: 350, top: 272, width: 300, height: 200 });
  });
  it("takes other insets", () => {
    expect(fitBox(stage, { width: 100, height: 100 }, { top: 0, right: 0, bottom: 0, left: 0 })).toEqual({
      left: 450,
      top: 300,
      width: 100,
      height: 100,
    });
  });
});

describe("the limits", () => {
  it("are 1 and 5 when 200 % of the real pixels is under 5×", () => {
    expect(limits({ width: 960, height: 542 }, { width: 2000, height: 1129 })).toEqual({ min: 1, max: 5 });
    expect(limits({ width: 300, height: 200 }, { width: 300, height: 200 })).toEqual({ min: 1, max: 5 });
  });
  it("reach 200 % of the real pixels when that is more", () => {
    expect(limits({ width: 960, height: 540 }, { width: 6720, height: 3780 }).max).toBeCloseTo(14);
  });
});

describe("a zoom around a point", () => {
  const fitted = fitBox(stage, { width: 2980, height: 1682 });
  const contentPoint = (view: typeof FITTED, px: number, py: number) => {
    const box = shownBox(fitted, view);
    return [(px - box.left) / box.width, (py - box.top) / box.height];
  };
  it("leaves the content's point under the pointer where it was", () => {
    for (const [px, py, scale] of [
      [300, 200, 2.5],
      [900, 600, 4],
      [500, 350, 1.3],
    ] as const) {
      const before = contentPoint(FITTED, px, py);
      const zoomed = zoomAround(fitted, FITTED, scale, px, py);
      const after = contentPoint(zoomed, px, py);
      expect(after[0]).toBeCloseTo(before[0]!, 9);
      expect(after[1]).toBeCloseTo(before[1]!, 9);
      // And again from there, zooming back out around another point.
      const again = zoomAround(fitted, zoomed, 1.7, 100, 120);
      const p = contentPoint(zoomed, 100, 120),
        q = contentPoint(again, 100, 120);
      expect(q[0]).toBeCloseTo(p[0]!, 9);
      expect(q[1]).toBeCloseTo(p[1]!, 9);
    }
  });
  it("stays anchored all the way when the view is mixed linearly", () => {
    const target = zoomAround(fitted, FITTED, 3, 700, 300);
    const before = contentPoint(FITTED, 700, 300);
    for (const t of [0.25, 0.5, 0.75]) {
      const now = contentPoint(mixView(FITTED, target, t), 700, 300);
      expect(now[0]).toBeCloseTo(before[0]!, 9);
      expect(now[1]).toBeCloseTo(before[1]!, 9);
    }
  });
});

describe("the pan's clamping", () => {
  const frame = frameOf(stage);
  const fitted = fitBox(stage, { width: 2980, height: 1682 }); // 960 × 542 at 20, 101
  it("keeps a fitted content where it is, whatever it is asked", () => {
    expect(clampView(fitted, frame, { scale: 1, x: 300, y: -200 })).toEqual({ scale: 1, x: 0, y: 0 });
  });
  it("stops a zoomed content's edges at the frame's plus the slack, on both axes", () => {
    const far = clampView(fitted, frame, { scale: 3, x: 5000, y: 5000 });
    const box = shownBox(fitted, far);
    expect(box.left).toBeCloseTo(frame.left + PAN_SLACK);
    expect(box.top).toBeCloseTo(frame.top + PAN_SLACK);
    const other = shownBox(fitted, clampView(fitted, frame, { scale: 3, x: -5000, y: -5000 }));
    expect(other.left + other.width).toBeCloseTo(frame.left + frame.width - PAN_SLACK);
    expect(other.top + other.height).toBeCloseTo(frame.top + frame.height - PAN_SLACK);
  });
  it("centres an axis where the zoomed content is still smaller than the frame, and frees the other", () => {
    // At 1.1× it is 1056 wide (wider than 960) and 596 high (lower than 616).
    // Across it may go from −120 (right edge at 980 − 24) to +24 (left edge at 20 + 24).
    const view = clampView(fitted, frame, { scale: 1.1, x: -100, y: 80 });
    const box = shownBox(fitted, view);
    expect(box.top + box.height / 2).toBeCloseTo(frame.top + frame.height / 2);
    expect(view.x).toBe(-100);
    expect(clampView(fitted, frame, { scale: 1.1, x: 40, y: 0 }).x).toBe(24);
    expect(clampView(fitted, frame, { scale: 1.1, x: -400, y: 0 }).x).toBe(-120);
  });
  it("leaves a view that is within the limits as it is", () => {
    expect(clampView(fitted, frame, { scale: 2, x: -500, y: -300 })).toEqual({ scale: 2, x: -500, y: -300 });
  });
});

describe("the pinch", () => {
  const max = 5;
  it("goes freely between fitted and the maximum", () => {
    expect(pinchStep(1, -10, max)).toBeCloseTo(Math.exp(0.1), 9);
    expect(pinchStep(2, 20, max)).toBeCloseTo(2 * Math.exp(-0.2), 9);
  });
  it("resists under 1: the further under, the less each event moves it, never under the floor", () => {
    let scale = 1;
    const moves: number[] = [];
    for (let i = 0; i < 40; i++) {
      const next = pinchStep(scale, 10, max);
      moves.push(scale - next);
      scale = next;
    }
    for (let i = 1; i < moves.length; i++) expect(moves[i]!).toBeLessThan(moves[i - 1]!);
    expect(scale).toBeGreaterThan(PINCH_FLOOR);
    expect(scale).toBeLessThan(PINCH_FLOOR + 0.02);
    // The first step under 1 moves less than it would without resistance.
    expect(1 - pinchStep(1, 10, max)).toBeLessThan(1 - Math.exp(-0.1));
  });
  it("resumes where it is: resist and unresist undo each other", () => {
    for (const s of [0.61, 0.7, 0.95, 1, 3, 5, 5.5, 6.9]) expect(resist(unresist(s, max), max)).toBeCloseTo(s, 9);
    expect(pinchStep(0.8, -10, max)).toBeGreaterThan(0.8);
  });
  it("decides at its end: under 0.85 close, 0.9 back to fitted, 6 back to the maximum", () => {
    expect(pinchEnd(0.8, max)).toEqual({ kind: "dismiss" });
    expect(pinchEnd(0.9, max)).toEqual({ kind: "spring", to: 1 });
    expect(pinchEnd(6, max)).toEqual({ kind: "spring", to: 5 });
    expect(pinchEnd(2.4, max)).toEqual({ kind: "stay" });
    expect(pinchEnd(1, max)).toEqual({ kind: "stay" });
  });
});

describe("the double click", () => {
  it("goes from fitted to the real pixels, or to 2× for a small picture, and back", () => {
    expect(doubleClickScale(1, { width: 960, height: 542 }, { width: 2980, height: 1682 })).toBeCloseTo(2980 / 960);
    expect(doubleClickScale(1, { width: 300, height: 200 }, { width: 300, height: 200 })).toBe(2);
    expect(doubleClickScale(3.1, { width: 960, height: 542 }, { width: 2980, height: 1682 })).toBe(1);
  });
});

describe("the sideways swipe", () => {
  it("steps once the horizontal travel dominates and passes 60 px", () => {
    expect(swipeStep(59, 0)).toBe(0);
    expect(swipeStep(61, 10)).toBe(1);
    expect(swipeStep(-80, 20)).toBe(-1);
    expect(swipeStep(80, 120)).toBe(0);
  });
});
