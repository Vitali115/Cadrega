import { describe, expect, it } from "vitest";
import type { BodyId } from "./bodies";
import { createInteraction, type InteractionStage } from "./interaction";
import { Hinge, Orbit } from "./motion";
import type { PanelHit } from "./touch";

/**
 * A body of numbers: its lit screen is the middle of the view (x 0.3..0.7, y 0.2..0.8), the body a
 * little wider. `turned` puts the picture a quarter turn round, as a telephone on its side.
 */
function body(options: { bodyId?: BodyId; turned?: boolean } = {}) {
  const orbit = new Orbit();
  const hinge = new Hinge(180);
  let draws = 0;
  const hit = (x: number, y: number): PanelHit => ({ display: "main", x, y, distance: 1, inside: true, index: 0 });
  const onScreen = (x: number, y: number) => {
    const a = (x - 0.3) / 0.4,
      b = (y - 0.2) / 0.6;
    return options.turned ? { x: b, y: 1 - a } : { x: a, y: b };
  };
  const stage: InteractionStage = {
    bodyId: options.bodyId ?? "pro",
    orbit,
    hinge,
    screenPoint(x, y, held) {
      const at = onScreen(x, y);
      const inside = at.x >= 0 && at.x <= 1 && at.y >= 0 && at.y <= 1;
      if (!inside && !held) return null;
      const clamp = (v: number) => Math.min(1, Math.max(0, v));
      return { x: clamp(at.x), y: clamp(at.y), hit: hit(clamp(at.x), clamp(at.y)) };
    },
    overBody: (x, y) => x >= 0.25 && x <= 0.75 && y >= 0.15 && y <= 0.85,
    touch: () => void draws++,
  };
  return { stage, orbit, hinge, draws: () => draws };
}
function input(ready = true) {
  const sent: [string, number, number][] = [];
  const scrolled: { at: { x: number; y: number }; dx: number; dy: number }[] = [];
  const folded: number[] = [];
  return {
    sent,
    scrolled,
    folded,
    sink: {
      ready: () => ready,
      touch: (phase: string, x: number, y: number) => void sent.push([phase, x, y]),
      wheel: (at: { x: number; y: number }, dx: number, dy: number) => void scrolled.push({ at, dx, dy }),
      folded: (stop: number) => void folded.push(stop),
    },
  };
}
const near = (value: number, wanted: number) => expect(value).toBeCloseTo(wanted, 9);
const WHEEL = { deltaMode: 0, ctrlKey: false, width: 800, height: 1000 };

describe("the hand on the 3D body", () => {
  it("a press on the lit screen is a finger on the simulator, at that point, and the body does not move", () => {
    const b = body(),
      i = input();
    let clock = 0;
    const hand = createInteraction(() => b.stage, i.sink, () => clock);
    expect(hand.down(1, 0.5, 0.5, 400, 500)).toBe("touch");
    clock = 16;
    hand.move(1, 0.6, 0.35, 480, 350);
    hand.up(1);
    expect(i.sent.map(([phase]) => phase)).toEqual(["begin", "move", "end"]);
    near(i.sent[0]![1], 0.5);
    near(i.sent[0]![2], 0.5);
    near(i.sent[1]![1], 0.75);
    near(i.sent[1]![2], 0.25);
    // Lifted where it last was.
    near(i.sent[2]![1], 0.75);
    near(i.sent[2]![2], 0.25);
    expect([b.orbit.yaw, b.orbit.pitch]).toEqual([0, 0]);
  });

  it("a drag that leaves the screen stays a finger on its edge until it is lifted", () => {
    const b = body(),
      i = input();
    const hand = createInteraction(() => b.stage, i.sink, () => 0);
    hand.down(1, 0.65, 0.5, 520, 500);
    hand.move(1, 0.95, 0.5, 760, 500);
    hand.move(1, 0.95, 0.95, 760, 950);
    hand.up(1);
    expect(i.sent.map(([phase, x, y]) => [phase, Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000])).toEqual([
      ["begin", 0.875, 0.5],
      ["move", 1, 0.5],
      ["move", 1, 1],
      ["end", 1, 1],
    ]);
    expect(b.orbit.yaw).toBe(0);
  });

  it("a press beside the screen turns the body by the distance dragged, and sends no touch", () => {
    const b = body(),
      i = input();
    let clock = 0;
    const hand = createInteraction(() => b.stage, i.sink, () => clock);
    expect(hand.down(1, 0.1, 0.5, 80, 500)).toBe("orbit");
    clock = 16;
    hand.move(1, 0.2, 0.45, 160, 450);
    expect(b.orbit.yaw).toBeGreaterThan(0);
    expect(b.orbit.pitch).toBeLessThan(0);
    expect(b.orbit.held).toBe(true);
    clock = 600;
    hand.up(1);
    expect(b.orbit.held).toBe(false);
    expect(i.sent).toEqual([]);
    expect(b.draws()).toBeGreaterThan(0);
  });

  it("⌥ turns the body even over the screen; so does a press while the simulator takes no input", () => {
    const b = body(),
      i = input();
    const hand = createInteraction(() => b.stage, i.sink, () => 0);
    expect(hand.down(1, 0.5, 0.5, 400, 500, { alt: true })).toBe("orbit");
    hand.up(1);
    const deaf = input(false);
    const other = createInteraction(() => b.stage, deaf.sink, () => 0);
    expect(other.down(1, 0.5, 0.5, 400, 500)).toBe("orbit");
    other.up(1);
    expect(i.sent).toEqual([]);
    expect(deaf.sent).toEqual([]);
  });

  it("one press at a time, and whatever ends it lifts the finger: another pointer changes nothing", () => {
    const b = body(),
      i = input();
    const hand = createInteraction(() => b.stage, i.sink, () => 0);
    hand.down(1, 0.5, 0.5, 400, 500);
    expect(hand.down(2, 0.1, 0.1, 80, 100)).toBeNull();
    hand.move(2, 0.2, 0.2, 160, 200);
    hand.up(2);
    expect(i.sent).toHaveLength(1);
    // The window loses its focus: the finger is lifted.
    hand.cancel();
    expect(i.sent.at(-1)![0]).toBe("end");
    expect(hand.pressed).toBeNull();
    hand.up(1);
    expect(i.sent).toHaveLength(2);
  });

  it("two fingers over the screen scroll the simulator there, by the picture's own measure", () => {
    const b = body(),
      i = input();
    const hand = createInteraction(() => b.stage, i.sink, () => 0);
    expect(hand.wheel({ ...WHEEL, x: 0.5, y: 0.5, deltaX: 0, deltaY: 60 })).toBe(true);
    expect(i.scrolled).toHaveLength(1);
    near(i.scrolled[0]!.at.x, 0.5);
    // The screen is 600 of the view's 1000 pixels tall: 60 pixels are a tenth of the picture.
    near(i.scrolled[0]!.dy, 0.1);
    near(i.scrolled[0]!.dx, 0);
    expect(b.orbit.yaw).toBe(0);
  });

  it("on a body turned on its side a scroll still follows the picture as it stands", () => {
    const b = body({ turned: true }),
      i = input();
    const hand = createInteraction(() => b.stage, i.sink, () => 0);
    hand.wheel({ ...WHEEL, x: 0.5, y: 0.5, deltaX: 0, deltaY: 60 });
    // Down the view is across the picture, backwards.
    near(i.scrolled[0]!.dx, 0.1);
    near(i.scrolled[0]!.dy, 0);
    hand.wheel({ ...WHEEL, x: 0.5, y: 0.5, deltaX: 32, deltaY: 0 });
    near(i.scrolled[1]!.dx, 0);
    near(i.scrolled[1]!.dy, -0.1);
  });

  it("two fingers beside the screen turn the body; a scroll that slid off the screen does not", () => {
    const b = body(),
      i = input();
    const hand = createInteraction(() => b.stage, i.sink, () => 0);
    expect(hand.wheel({ ...WHEEL, x: 0.05, y: 0.5, deltaX: -50, deltaY: 0 })).toBe(true);
    expect(b.orbit.yaw).toBeGreaterThan(0);
    expect(i.scrolled).toEqual([]);
    const yaw = b.orbit.yaw;
    hand.wheelEnd();
    hand.wheel({ ...WHEEL, x: 0.5, y: 0.5, deltaX: 0, deltaY: 20 });
    hand.wheel({ ...WHEEL, x: 0.05, y: 0.5, deltaX: 0, deltaY: 20 });
    expect(i.scrolled).toHaveLength(1);
    expect(b.orbit.yaw).toBe(yaw);
    // The trackpad went quiet: the next one beside the screen turns again.
    hand.wheelEnd();
    hand.wheel({ ...WHEEL, x: 0.05, y: 0.5, deltaX: -20, deltaY: 0 });
    expect(b.orbit.yaw).toBeGreaterThan(yaw);
  });

  it("a pinch comes closer and goes away, and ends inside its limits", () => {
    const b = body(),
      i = input();
    const hand = createInteraction(() => b.stage, i.sink, () => 0);
    for (let n = 0; n < 5; n++) expect(hand.wheel({ ...WHEEL, ctrlKey: true, x: 0.5, y: 0.5, deltaX: 0, deltaY: -20 })).toBe(true);
    for (let n = 0; n < 120; n++) b.orbit.step(1 / 60);
    expect(b.orbit.zoom).toBeGreaterThan(1.5);
    expect(i.scrolled).toEqual([]);
    expect(b.hinge.angle).toBe(180);
    hand.wheelEnd();
    expect(i.folded).toEqual([]);
  });

  it("over the Duo's body a pinch is the fold: it follows the fingers, and let go it rests at a stop the simulator is told", () => {
    const b = body({ bodyId: "duo" }),
      i = input();
    let clock = 0;
    const hand = createInteraction(() => b.stage, i.sink, () => clock);
    // Fingers together: it closes.
    for (let n = 0; n < 11; n++) {
      clock += 16;
      hand.wheel({ ...WHEEL, ctrlKey: true, x: 0.5, y: 0.5, deltaX: 0, deltaY: 12 });
    }
    expect(b.hinge.angle).toBeCloseTo(180 - 11 * 12 * 1.2, 6);
    expect(b.hinge.grabbed).toBe(true);
    expect(b.orbit.zoom).toBe(1);
    clock += 400;
    hand.wheelEnd();
    expect(b.hinge.grabbed).toBe(false);
    expect(i.folded).toEqual([0]);
    for (let n = 0; n < 240; n++) b.hinge.step(1 / 60);
    expect(b.hinge.angle).toBe(0);
  });

  it("beside the Duo's body a pinch is a pinch", () => {
    const b = body({ bodyId: "duo" }),
      i = input();
    const hand = createInteraction(() => b.stage, i.sink, () => 0);
    hand.wheel({ ...WHEEL, ctrlKey: true, x: 0.05, y: 0.05, deltaX: 0, deltaY: -30 });
    hand.wheelEnd();
    expect(b.hinge.angle).toBe(180);
    expect(i.folded).toEqual([]);
  });

  it("with no stage (it is being made, or was let go) nothing is taken and nothing breaks", () => {
    const i = input();
    const hand = createInteraction(() => null, i.sink, () => 0);
    expect(hand.down(1, 0.5, 0.5, 1, 1)).toBeNull();
    expect(hand.wheel({ ...WHEEL, x: 0.5, y: 0.5, deltaX: 1, deltaY: 1 })).toBe(false);
    hand.move(1, 0, 0, 0, 0);
    hand.up(1);
    hand.cancel();
    expect(i.sent).toEqual([]);
  });
});
