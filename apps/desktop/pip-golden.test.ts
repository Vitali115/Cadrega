import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { cursorMotion } from "../../packages/browser/src/cursor-motion";
import { CORNERS, SPRING, cardSize, landing, restingTargets, springTo, type PipCorner, type PipRect } from "../renderer/src/pip/deck";

/**
 * The vectors the native deck's port is held to (apps/shell/src/pip/layout.rs and cursor.rs,
 * `the_typescripts_*`): computed here by the TypeScript the Electron deck and the pill draw with,
 * compared with the files the Rust tests read. A change to deck.ts or cursor-motion.ts that moves
 * a number fails here first; `PIP_GOLDEN_WRITE=1` writes the files again, and the Rust tests then
 * say whether the port still follows.
 */
const GOLDEN = join(__dirname, "../shell/src/pip/golden");

/** A fixed sequence of numbers in [0, 1): the same cases every run. */
function numbers(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function deckVectors() {
  const next = numbers(7);
  const between = (a: number, b: number) => Math.round((a + (b - a) * next()) * 4) / 4;
  const areas: PipRect[] = [
    { x: 100, y: 50, width: 1000, height: 800 },
    { x: 0, y: 0, width: 1300, height: 900 },
    { x: 260.5, y: 44, width: 640, height: 512.25 },
  ];
  const resting = [];
  const landingCases = [];
  for (let n = 0; n < 48; n++) {
    const area = areas[n % areas.length]!;
    const corner = CORNERS[n % 4]!;
    const deckSize = between(100, 400);
    const sizes = Array.from({ length: 1 + (n % 5) }, () => cardSize({ width: between(300, 1600), height: between(300, 1200) }, deckSize));
    const obstacles = Array.from({ length: n % 4 }, () => ({
      x: area.x + between(0, area.width - 50),
      y: area.y + between(0, area.height - 50),
      width: between(0, 400),
      height: between(0, 300),
    }));
    resting.push({ area, corner, sizes, obstacles, targets: restingTargets(area, corner, sizes, obstacles) });
    const front = { x: area.x + between(0, area.width), y: area.y + between(0, area.height), ...sizes[0]! };
    const velocity = n % 6 === 0 ? { x: 0, y: 0 } : { x: between(-4000, 4000), y: between(-4000, 4000) };
    const fallback = CORNERS[(n * 3) % 4]!;
    const deck = { w: sizes[0]!.w + 28 * (sizes.length - 1), h: sizes[0]!.h + 22 * (sizes.length - 1) };
    landingCases.push({ area, front, velocity, fallback, deck, obstacles, corner: landing(area, front, velocity, fallback, deck, obstacles) });
  }
  const sizes = [
    [1280, 800, 400],
    [600, 900, 300],
    [800, 401, 400],
    [0, 0, 400],
    [1920, 1080, 137],
    [333, 777, 251],
  ].map(([width, height, size]) => ({ width, height, size, ...cardSize({ width: width!, height: height! }, size!) }));
  const springs = [
    { spring: SPRING.release(0), from: { x: 0, y: 0, vx: 0, vy: 0 }, target: { x: 300, y: -120 }, dt: 1 / 120, frames: 120 },
    { spring: SPRING.drag(0), from: { x: 0, y: 0, vx: 0, vy: 0 }, target: { x: 100, y: 0 }, dt: 1 / 30, frames: 40 },
    { spring: SPRING.release(3), from: { x: 200, y: 600, vx: 900, vy: -1400 }, target: { x: 676, y: 74 }, dt: 1 / 60, frames: 150 },
    { spring: SPRING.drag(4), from: { x: -50, y: 20, vx: 0, vy: 300 }, target: { x: 10, y: 10 }, dt: 0.3, frames: 12 },
  ].map(({ spring, from, target, dt, frames }) => {
    const body = { ...from };
    const out = [];
    for (let i = 0; i < frames; i++) {
      const rested = springTo(body, target, spring, dt);
      out.push({ ...body, rested });
    }
    return { spring, from, target, dt, frames: out };
  });
  return { resting, landing: landingCases, sizes, springs };
}

type Step =
  | { op: "size"; width: number; height: number }
  | { op: "move"; x: number; y: number; animate: boolean }
  | { op: "hide"; animate: boolean }
  | { op: "appear"; x: number; y: number }
  | { op: "advance"; dt: number; frames: number };

function cursorVectors() {
  const scenarios: { name: string; reduce: boolean; script: Step[] }[] = [
    {
      name: "a short move, then a long flight right and back left",
      reduce: false,
      script: [
        { op: "size", width: 800, height: 500 },
        { op: "move", x: 100, y: 100, animate: false },
        { op: "advance", dt: 1 / 60, frames: 10 },
        { op: "move", x: 250, y: 180, animate: true },
        { op: "advance", dt: 1 / 60, frames: 60 },
        { op: "move", x: 700, y: 420, animate: true },
        { op: "advance", dt: 1 / 60, frames: 90 },
        { op: "move", x: 80, y: 60, animate: true },
        { op: "advance", dt: 1 / 120, frames: 200 },
      ],
    },
    {
      name: "a flight cut short by another, past the edges",
      reduce: false,
      script: [
        { op: "size", width: 800, height: 500 },
        { op: "move", x: 400, y: 250, animate: true },
        { op: "advance", dt: 1 / 60, frames: 5 },
        { op: "move", x: 900, y: -20, animate: true },
        { op: "advance", dt: 1 / 60, frames: 12 },
        { op: "move", x: 10, y: 490, animate: true },
        { op: "advance", dt: 1 / 30, frames: 40 },
        { op: "advance", dt: 0.3, frames: 3 },
      ],
    },
    {
      name: "hidden, held and back",
      reduce: false,
      script: [
        { op: "size", width: 1280, height: 720 },
        { op: "move", x: 600, y: 300, animate: true },
        { op: "advance", dt: 1 / 60, frames: 30 },
        { op: "hide", animate: true },
        { op: "advance", dt: 1 / 60, frames: 45 },
        { op: "appear", x: 640, y: 320 },
        { op: "advance", dt: 1 / 60, frames: 45 },
        { op: "appear", x: 700, y: 200 },
        { op: "advance", dt: 1 / 60, frames: 30 },
        { op: "hide", animate: false },
        { op: "advance", dt: 1 / 60, frames: 3 },
      ],
    },
    {
      name: "Reduce motion",
      reduce: true,
      script: [
        { op: "size", width: 800, height: 500 },
        { op: "move", x: 100, y: 100, animate: true },
        { op: "advance", dt: 1 / 60, frames: 3 },
        { op: "move", x: 600, y: 400, animate: true },
        { op: "advance", dt: 1 / 60, frames: 3 },
        { op: "hide", animate: true },
        { op: "advance", dt: 1 / 60, frames: 3 },
        { op: "appear", x: 200, y: 200 },
        { op: "advance", dt: 1 / 60, frames: 3 },
      ],
    },
    {
      name: "no area yet: nothing clamped",
      reduce: false,
      script: [
        { op: "move", x: -30, y: 2000, animate: true },
        { op: "advance", dt: 1 / 60, frames: 4 },
        { op: "move", x: 300, y: 1700, animate: true },
        { op: "advance", dt: 1 / 60, frames: 80 },
      ],
    },
  ];
  return {
    scenarios: scenarios.map(({ name, reduce, script }) => {
      let now = 0;
      const motion = cursorMotion({ reduce, clock: () => now });
      const steps: unknown[] = [];
      for (const step of script) {
        if (step.op === "size") motion.size(step.width, step.height);
        else if (step.op === "move") motion.move(step.x, step.y, step.animate);
        else if (step.op === "hide") motion.hide(step.animate);
        else if (step.op === "appear") motion.appear(step.x, step.y);
        if (step.op !== "advance") {
          steps.push(step);
          continue;
        }
        for (let i = 0; i < step.frames; i++) {
          now += step.dt * 1000;
          const moving = motion.advance(step.dt);
          steps.push({ op: "advance", dt: step.dt, moving, pose: motion.pose() });
        }
      }
      return { name, reduce, steps };
    }),
  };
}

function holds(file: string, made: unknown) {
  const path = join(GOLDEN, file);
  const text = JSON.stringify(made) + "\n";
  if (process.env.PIP_GOLDEN_WRITE === "1") writeFileSync(path, text);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(JSON.parse(text));
}

it("the deck's geometry and springs are the ones the native deck is held to", () => {
  holds("deck.json", deckVectors());
});

it("the pointer's poses are the ones the native deck is held to", () => {
  holds("cursor-motion.json", cursorVectors());
});

it("covers every corner and both kinds of landing", () => {
  const { resting, landing: cases } = deckVectors();
  expect(new Set(resting.map((c) => c.corner as PipCorner)).size).toBe(4);
  expect(new Set(cases.map((c) => c.corner)).size).toBe(4);
  expect(cases.some((c) => c.velocity.x === 0 && c.velocity.y === 0)).toBe(true);
  expect(resting.some((c) => c.obstacles.length > 0 && c.targets[0]!.y !== c.area.y + 24 && c.targets[0]!.y + c.sizes[0]!.h !== c.area.y + c.area.height - 24)).toBe(true);
});
