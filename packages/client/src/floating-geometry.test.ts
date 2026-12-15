import { expect, it } from "vitest";
import {
  FLOATING,
  Spring,
  anchoredRight,
  dragOffset,
  ease,
  fitGeometry,
  nearestAnchor,
  release,
  resizeWidth,
  resizeHeight,
} from "../../../apps/renderer/src/floatingGeometry";

const room = { width: 1400, height: 900 };

it("rests on the right or in the middle, 18 px from the edges", () => {
  expect(anchoredRight("right", 791, room)).toBe(1400 - 18);
  expect(anchoredRight("center", 791, room)).toBe((1400 + 791) / 2);
  expect(fitGeometry(undefined, room)).toEqual({
    anchor: "right",
    width: 791,
    height: 547,
    minimized: false,
  });
  // A narrow room keeps the margins; a saved size larger than the room shrinks.
  expect(fitGeometry({ width: 2000, height: 2000 }, { width: 600, height: 500 })).toMatchObject({
    width: 600 - 36,
    height: 500 - 36,
  });
  expect(fitGeometry({ width: 10 }, room).width).toBe(FLOATING.minWidth);
});

it("lands on the nearer anchor, and a card dropped on the left goes to the middle", () => {
  const width = 623;
  expect(nearestAnchor(1400 - 18 - width / 2 - 40, width, room)).toBe("right");
  expect(nearestAnchor(700, width, room)).toBe("center");
  expect(nearestAnchor(18 + width / 2, width, room)).toBe("center");
  // Dragged up and to the left from the right anchor: it lands in the middle,
  // and the landing starts from where it was let go.
  const dropped = release({ dx: -500, dy: -300 }, { anchor: "right", width }, room);
  expect(dropped.anchor).toBe("center");
  const before = anchoredRight("right", width, room) - 500,
    after = anchoredRight("center", width, room) + dropped.offset.dx;
  expect(after).toBeCloseTo(before);
  expect(dropped.offset.dy).toBe(-300);
});

it("keeps the card inside the room while it is dragged", () => {
  const card = { anchor: "right" as const, width: 791, height: 103 };
  const far = dragOffset({ dx: 0, dy: 0 }, { x: -5000, y: -5000 }, card, room);
  // Left edge on the room's left, top edge on the room's top.
  expect(anchoredRight("right", 791, room) + far.dx).toBe(791);
  expect(900 - 18 + far.dy).toBe(103);
  const out = dragOffset({ dx: 0, dy: 0 }, { x: 500, y: 500 }, card, room);
  expect(out).toEqual({ dx: 18, dy: 18 });
});

it("resizes from one side while the other stays, then goes back to its anchor", () => {
  // On the right anchor, the left edge moves and the right edge does not.
  const left = resizeWidth("left", { width: 791, offset: { dx: 0, dy: 0 } }, -200, "right", room);
  expect(left).toEqual({ width: 991, offset: { dx: 0, dy: 0 } });
  // The right edge pulled in: the left edge stays, the card is off its anchor.
  const right = resizeWidth("right", { width: 791, offset: { dx: 0, dy: 0 } }, -168, "right", room);
  expect(right.width).toBe(623);
  expect(anchoredRight("right", 623, room) + right.offset.dx - 623).toBe(
    anchoredRight("right", 791, room) - 791,
  );
  // In the middle the right edge moves with the width until the card re-centres.
  const middle = resizeWidth("right", { width: 623, offset: { dx: 0, dy: 0 } }, 100, "center", room);
  expect(middle.offset.dx).toBe(50);
  // Never narrower than the minimum, never wider than the room.
  expect(resizeWidth("left", { width: 791, offset: { dx: 0, dy: 0 } }, 900, "right", room).width).toBe(FLOATING.minWidth);
  expect(resizeWidth("left", { width: 791, offset: { dx: 0, dy: 0 } }, -9000, "right", room).width).toBe(1400 - 36);
  expect(resizeHeight(547, -300, room)).toBe(847);
  expect(resizeHeight(547, -3000, room)).toBe(900 - 36);
});

it("moves on Codex's curves", () => {
  // CSS ease: the landing's shape, 6 %, 30 %, 68 %, 93 % of the way at 17, 50, 100, 167 ms of 250.
  expect(ease(17 / 250)).toBeCloseTo(0.05, 1);
  expect(ease(0.5)).toBeCloseTo(0.8, 1);
  expect(ease(1)).toBe(1);
  // The spring from rest: 30 %, 65 %, 84 %, 97 % at 33, 67, 100, 167 ms (restore, measured).
  const s = new Spring(0);
  s.set(1, 0);
  const at = (t: number) => (s.step(t), s.value);
  expect(at(33)).toBeCloseTo(0.3, 1);
  expect(at(67)).toBeCloseTo(0.65, 1);
  expect(at(100)).toBeCloseTo(0.84, 1);
  expect(at(167)).toBeCloseTo(0.97, 1);
  expect(s.step(2000)).toBe(true);
  expect(s.value).toBe(1);
  // Turned around halfway it keeps its speed instead of starting from rest.
  const back = new Spring(0);
  back.set(1, 0);
  back.step(40);
  const moving = back.value;
  back.set(0, 40);
  back.step(56);
  expect(back.value).toBeGreaterThan(moving);
});
