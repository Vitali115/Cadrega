import { describe, expect, it } from "vitest";
import { cursorGlyphScale, cursorMotion, cursorOnCard, pictureFrame } from "./cursor-motion";

/** Runs a motion on a fake clock, a 120 Hz frame at a time, until it rests (or `ms`). */
function run(motion: ReturnType<typeof cursorMotion>, clock: { now: number }, ms = 4000) {
  const poses = [];
  for (let t = 0; t < ms; t += 1000 / 120) {
    clock.now += 1000 / 120;
    const busy = motion.advance(1 / 120);
    poses.push({ t, ...motion.pose() });
    if (!busy) break;
  }
  return poses;
}

describe("the agent's pointer's motion", () => {
  it("is self-contained, so the pointer's own page can take it as source", () => {
    // The data page over the browser view gets `cursorMotion.toString()` (browser-cursor.ts).
    const made = new Function(`return (${cursorMotion.toString()})`)() as typeof cursorMotion;
    const motion = made({ clock: () => 0 });
    motion.size(800, 600);
    motion.move(100, 120, false);
    expect(motion.state()).toMatchObject({ x: 100, y: 120, visible: 1 });
  });

  it("shows at once where it is first sent, then flies to the next point and says when it is there", () => {
    const clock = { now: 0 };
    const motion = cursorMotion({ clock: () => clock.now });
    motion.size(1280, 800);
    motion.move(100, 100, true);
    expect(motion.pose()).toMatchObject({ x: 100, y: 100, opacity: 1 });
    run(motion, clock);
    let arrived: boolean | undefined;
    // Far: a curved flight (a path), arriving within a second.
    motion.move(900, 600, true, (ok) => (arrived = ok));
    const poses = run(motion, clock);
    expect(arrived).toBe(true);
    const at = poses.findIndex((p) => Math.hypot(p.x - 900, p.y - 600) < 1);
    expect(at).toBeGreaterThan(0);
    expect(poses[at]!.t).toBeLessThan(1000);
    // On the way it leaves the straight line (the bend), and stays inside the area.
    const off = Math.max(...poses.map((p) => Math.abs((p.x - 100) * 500 - (p.y - 100) * 800) / Math.hypot(800, 500)));
    expect(off).toBeGreaterThan(20);
    expect(poses.every((p) => p.x >= 4 && p.x <= 1276 && p.y >= 4 && p.y <= 796)).toBe(true);
    expect(motion.state()).toMatchObject({ x: 900, y: 600, moving: false });
  });

  it("wobbles on arrival and then rests upright", () => {
    const clock = { now: 0 };
    const motion = cursorMotion({ clock: () => clock.now });
    motion.size(1280, 800);
    motion.move(200, 200, true);
    motion.move(260, 230, true);
    const poses = run(motion, clock);
    expect(Math.max(...poses.map((p) => Math.abs(p.rotate)))).toBeGreaterThan(5);
    expect(Math.abs(poses.at(-1)!.rotate)).toBeLessThan(0.1);
  });

  it("fades, shrinks and blurs out, and comes back where it was", () => {
    const clock = { now: 0 };
    const motion = cursorMotion({ clock: () => clock.now });
    motion.size(1280, 800);
    motion.move(300, 300, false);
    motion.hide(true);
    const out = run(motion, clock);
    expect(out[3]!.opacity).toBeLessThan(1);
    expect(out[3]!.blur).toBeGreaterThan(0);
    expect(out[3]!.scaleX).toBeLessThan(1);
    expect(motion.pose().opacity).toBeLessThan(0.01);
    motion.appear(300, 300);
    run(motion, clock);
    expect(motion.pose()).toMatchObject({ x: 300, y: 300 });
    expect(motion.pose().opacity).toBeGreaterThan(0.99);
  });

  it("with reduced motion goes straight there, with no wobble", () => {
    const clock = { now: 0 };
    const motion = cursorMotion({ reduce: true, clock: () => clock.now });
    motion.size(1280, 800);
    motion.move(10, 10, true);
    motion.move(700, 500, true);
    expect(motion.pose()).toMatchObject({ x: 700, y: 500, rotate: 0, opacity: 1 });
    expect(motion.advance(1 / 120)).toBe(false);
  });
});

describe("the agent's pointer on a picture-in-picture card", () => {
  const card = { w: 400, h: 250 };
  it("maps the tip through the part of the view the picture holds", () => {
    // A page at 100 % in a view of 1280 × 800: its picture holds the whole view.
    const frame = pictureFrame({ width: 1280, height: 800 }, 1, 1);
    expect(frame).toEqual({ width: 1280, height: 800 });
    expect(cursorOnCard({ x: 640, y: 400 }, frame, card)).toMatchObject({ x: 200, y: 125, k: 0.3125, inside: true });
    expect(cursorOnCard({ x: 0, y: 0 }, frame, card)).toMatchObject({ x: 0, y: 0 });
    expect(cursorOnCard({ x: 1280, y: 800 }, frame, card)).toMatchObject({ x: 400, y: 250 });
  });

  it("takes the page's zoom: a CSS point is zoom times as far in the view, and on the card", () => {
    // At 125 % the viewport is 1024 × 640 CSS pixels in the same 1280 × 800 view.
    const frame = pictureFrame({ width: 1024, height: 640 }, 1.25, 1);
    expect(frame).toEqual({ width: 1280, height: 800 });
    // The pointer is drawn at the CSS point × zoom (browser-host `overlayPoint`): CSS (512, 320) is the middle.
    const tip = { x: 512 * 1.25, y: 320 * 1.25 };
    expect(cursorOnCard(tip, frame, card)).toMatchObject({ x: 200, y: 125 });
  });

  it("takes a fixed viewport shrunk into a smaller view, and one that leaves a band", () => {
    // 1280 × 800 CSS pixels shown in a view of 640 × 400 points: inputScale 0.5.
    const half = pictureFrame({ width: 1280, height: 800 }, 1, 0.5);
    expect(half).toEqual({ width: 640, height: 400 });
    expect(cursorOnCard({ x: 1000 * 0.5, y: 600 * 0.5 }, half, card)).toMatchObject({ x: 312.5, y: 187.5, inside: true });
    // 1280 × 720 in a view 640 wide and taller: the picture holds 640 × 360 of it, and a tip
    // below that band is past the picture's edge.
    const band = pictureFrame({ width: 1280, height: 720 }, 1, 0.5);
    const banded = { w: 400, h: 225 };
    expect(cursorOnCard({ x: 320, y: 180 }, band, banded)).toMatchObject({ x: 200, y: 112.5, inside: true });
    expect(cursorOnCard({ x: 320, y: 380 }, band, banded).inside).toBe(false);
  });

  it("draws the glyph legible on small cards and never larger than over the page", () => {
    expect(cursorGlyphScale(0.3125)).toBeCloseTo(0.6875);
    expect(cursorGlyphScale(0.08)).toBe(0.55);
    expect(cursorGlyphScale(1)).toBe(0.85);
  });
});
