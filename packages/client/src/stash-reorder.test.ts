import { expect, it } from "vitest";
import {
  STASH_DRAG_THRESHOLD,
  stashContentY,
  stashDragStarted,
  stashInsertionIndex,
  stashInsertionLine,
  type StashBand,
} from "../../../apps/renderer/src/stashReorder";

// Four 33px rows, 5px apart, under the list's 4px top padding.
const ids = ["a", "b", "c", "d"];
const bands: StashBand[] = ids.map((id, i) => ({
  id,
  top: 4 + i * 38,
  bottom: 4 + i * 38 + 33,
}));

it("waits for 4px of travel on either axis before a press becomes a drag", () => {
  expect(STASH_DRAG_THRESHOLD).toBe(4);
  expect(stashDragStarted(0, 3.9)).toBe(false);
  expect(stashDragStarted(3, -3)).toBe(false);
  expect(stashDragStarted(0, -4)).toBe(true);
  expect(stashDragStarted(4, 0)).toBe(true);
});

it("measures the pointer in the list's content space, scroll included", () => {
  expect(stashContentY(300, 200, 0)).toBe(100);
  expect(stashContentY(300, 200, 150)).toBe(250);
});

it("finds the insertion index with the dragged row left out", () => {
  // A row dragged down from the top: b's midpoint (58.5) is the first boundary.
  expect(stashInsertionIndex(ids, bands, 0, "a")).toBe(0);
  expect(stashInsertionIndex(ids, bands, 58, "a")).toBe(0);
  expect(stashInsertionIndex(ids, bands, 59, "a")).toBe(1);
  // Past every midpoint: the end of the list without the row, not its length.
  expect(stashInsertionIndex(ids, bands, 500, "a")).toBe(3);
  // Dragged up from the bottom: b's lower half lands after b, a's after a.
  expect(stashInsertionIndex(ids, bands, 65, "d")).toBe(2);
  expect(stashInsertionIndex(ids, bands, 30, "d")).toBe(1);
  expect(stashInsertionIndex(ids, bands, 10, "d")).toBe(0);
  // A row that was never measured cannot be aimed at.
  expect(
    stashInsertionIndex(
      ids,
      bands.filter((b) => b.id !== "b"),
      50,
      "a",
    ),
  ).toBe(1);
});

it("draws the insertion line halfway through a gap and just outside the ends", () => {
  // Between b (42–75) and c (80–113) when a is moving.
  expect(stashInsertionLine(ids, bands, 1, "a")).toBe(77.5);
  // At the top: 2.5px above the first remaining row, never below zero.
  expect(stashInsertionLine(ids, bands, 0, "a")).toBe(39.5);
  expect(stashInsertionLine(ids, bands, 0, "d")).toBe(1.5);
  // At the bottom: 2.5px under the last remaining row.
  expect(stashInsertionLine(ids, bands, 3, "a")).toBe(153.5);
  expect(stashInsertionLine(ids, bands, 99, "a")).toBe(153.5);
  expect(stashInsertionLine(ids, bands, -5, "d")).toBe(1.5);
  // Alone in the list, the line marks where the row already is.
  expect(stashInsertionLine(["a"], bands, 0, "a")).toBe(4);
  expect(stashInsertionLine(ids, bands, Number.NaN, "a")).toBeNull();
});
