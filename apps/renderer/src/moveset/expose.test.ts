import { beforeEach, expect, it } from "vitest";
import { KEEP, keep, keptTabs } from "./expose";

const owners = () => [...keptTabs.get().keys()];

beforeEach(() => keptTabs.set(new Map()));

it("keeps what a chat had mounted, the latest chat first, its tabs added up", () => {
  keep("a", ["a1", "a2"], "b");
  keep("b", ["b1"], "c");
  keep("a", ["a3", "a1"], "c");
  expect(owners()).toEqual(["a", "b"]);
  expect(keptTabs.get().get("a")).toEqual(["a1", "a2", "a3"]);
});

it("lets the chat left longest ago go past KEEP, never the one in front", () => {
  keep("front", ["f1"], "x");
  for (let i = 0; i < KEEP + 2; i++) keep(`c${i}`, [`t${i}`], "front");
  // The chat in front keeps its tabs and does not count; the others are the latest KEEP.
  expect(owners()).toEqual([
    ...Array.from({ length: KEEP }, (_, i) => `c${KEEP + 1 - i}`),
    "front",
  ]);
  expect(keptTabs.get().get("front")).toEqual(["f1"]);
});

it("moves a chat ahead without tabs, and keeps nothing for a chat with none", () => {
  keep("a", ["a1"], "z");
  keep("b", ["b1"], "z");
  keep("a", [], "z");
  expect(owners()).toEqual(["a", "b"]);
  keep("empty", [], "z");
  expect(owners()).toEqual(["a", "b"]);
});
