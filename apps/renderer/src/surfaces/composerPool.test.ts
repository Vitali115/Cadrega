import { expect, it } from "vitest";
import { ComposerPool } from "./composerPool";

const chat = (conversation: string, width = 700, height = 800) => ({ conversation, width, height });
const slots = (pool: ComposerPool) => Object.fromEntries(pool.list().map((e) => [e.conversation, e.slot]));

it("gives a chat coming the slot the other does not hold, and keeps each where it is while on screen", () => {
  const pool = new ComposerPool();
  pool.show([chat("a")]);
  expect(slots(pool)).toEqual({ a: 0 });
  // A switch waits for b, then crosses: neither moves.
  pool.show([chat("a"), chat("b")]);
  expect(slots(pool)).toEqual({ a: 0, b: 1 });
  pool.show([chat("b"), chat("a")]);
  expect(slots(pool)).toEqual({ a: 0, b: 1 });
  // Crossed: a leaves the screen, b stays in its slot.
  pool.show([chat("b")]);
  expect(slots(pool)).toEqual({ a: null, b: 1 });
  // The next one takes the free slot.
  pool.show([chat("b"), chat("c")]);
  expect(slots(pool)).toEqual({ a: null, b: 1, c: 0 });
});

it("keeps every footer it showed until past its size, then lets the least recent go", () => {
  const pool = new ComposerPool(3);
  for (const id of ["a", "b", "c"]) pool.show([chat(id)]);
  expect(pool.list().map((e) => e.conversation)).toEqual(["a", "b", "c"]);
  expect(pool.show([chat("d")])).toEqual(["a"]);
  // b shown again is recent: c goes next.
  pool.show([chat("b")]);
  expect(pool.show([chat("e")])).toEqual(["c"]);
  expect(pool.list().map((e) => e.conversation)).toEqual(["b", "d", "e"]);
});

it("never lets go of a footer with something alive in it, nor of one on screen", () => {
  const pool = new ComposerPool(2);
  pool.show([chat("a")]);
  pool.pin("a", true);
  pool.show([chat("b")]);
  // Past its size, a is pinned and b is on screen: both stay, the pool grows for now.
  expect(pool.show([chat("b"), chat("c")])).toEqual([]);
  expect(pool.list().map((e) => e.conversation)).toEqual(["a", "b", "c"]);
  // c on screen; b may go now; a still uploads.
  expect(pool.show([chat("c")])).toEqual(["b"]);
  // The upload ends: a may go, once the pool is past its size.
  expect(pool.pin("a", false)).toEqual([]);
  expect(pool.show([chat("d")])).toEqual(["a"]);
});

it("takes each chat's column as the shell last said it", () => {
  const pool = new ComposerPool();
  pool.show([chat("a", 700, 800)]);
  pool.show([chat("a", 520, 640)]);
  expect(pool.get("a")).toMatchObject({ width: 520, height: 640 });
});
