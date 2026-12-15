import { expect, it } from "vitest";
import { processFile } from "@pierre/diffs";
import {
  PREVIEW_GEOMETRY,
  placePreview,
  previewBodyHeight,
  slicePatch,
} from "../../../apps/renderer/src/code/previewGeometry";
import { CODE_METRICS } from "../../../apps/renderer/src/code/pierre";

const chrome = PREVIEW_GEOMETRY.border * 2 + PREVIEW_GEOMETRY.header + PREVIEW_GEOMETRY.rule;
const bounds = { left: 0, right: 1450, height: 950 };

it("sits above the row, 1.9 px away, 48 px wider than the card on each side", () => {
  const box = placePreview({ left: 338, width: 948 }, { top: 600, bottom: 641 }, 300, bounds);
  expect(box.side).toBe("top");
  expect(box.left).toBe(338 - 48);
  expect(box.width).toBe(948 + 96);
  expect(box.top + box.height).toBeCloseTo(600 - 1.9);
  expect(box.height).toBeCloseTo(chrome + 300);
});

it("caps the height at 480 px, header included", () => {
  const box = placePreview({ left: 338, width: 948 }, { top: 800, bottom: 841 }, 5000, bounds);
  expect(box.height).toBe(480);
});

it("keeps the full overhang in the default layout, the sidebar included in its room", () => {
  // Measured in the real app at 1450 px, no tool panel: the card 19.5 px from
  // the chat column's left edge (313). Only the window bounds it there.
  const box = placePreview({ left: 332.5, width: 948 }, { top: 600, bottom: 641 }, 300, bounds);
  expect(box.width).toBe(948 + 96);
  expect(box.left).toBe(332.5 - 48);
});

it("stays clear of a tool panel, narrowing around the card's centre", () => {
  const margin = PREVIEW_GEOMETRY.margin;
  // A card near the panel's edge: the popover keeps the card's centre and
  // gives up width on both sides, never sliding over the native page.
  const box = placePreview(
    { left: 470, width: 600 },
    { top: 700, bottom: 741 },
    100,
    { left: 450, right: 1100, height: 950 },
  );
  expect(box.left + box.width / 2).toBe(770);
  expect(box.left).toBe(450 + margin);
  expect(box.width).toBe(2 * (320 - margin));
  expect(box.left + box.width).toBeLessThanOrEqual(1100 - margin);
  // A roomy column: the full 48 px overhang on each side.
  const wide = placePreview({ left: 600, width: 600 }, { top: 700, bottom: 741 }, 100, {
    left: 300,
    right: 1500,
    height: 950,
  });
  expect(wide.left).toBe(600 - 48);
  expect(wide.width).toBe(600 + 96);
});

it("flips below the row when it does not fit above, and shrinks when neither side fits", () => {
  const below = placePreview({ left: 338, width: 948 }, { top: 120, bottom: 161 }, 300, bounds);
  expect(below.side).toBe("bottom");
  expect(below.top).toBeCloseTo(161 + 1.9);
  const squeezed = placePreview({ left: 338, width: 948 }, { top: 400, bottom: 441 }, 5000, {
    ...bounds,
    height: 700,
  });
  expect(squeezed.side).toBe("top");
  expect(squeezed.top).toBeCloseTo(PREVIEW_GEOMETRY.margin);
});

it("measures a one-line-context patch as CodeView lays it out: rows plus a band between hunks", () => {
  const patch = [
    "diff --git a/a.ts b/a.ts",
    "index 1111111..2222222 100644",
    "--- a/a.ts",
    "+++ b/a.ts",
    "@@ -11,2 +11,4 @@",
    " import { z } from \"zod\";",
    "+import { t } from \"./t\";",
    "+export * from \"./t\";",
    " import type { A } from \"./a\";",
    "@@ -99,3 +101,3 @@",
    " /** doc */",
    "-  type: z.enum([\"a\"]),",
    "+  type: z.enum([\"a\", \"b\"]),",
    "   title: z.string(),",
    "",
  ].join("\n");
  const fileDiff = processFile(patch, { isGitDiff: true })!;
  expect(fileDiff.hunks).toHaveLength(2);
  // 4 + 4 unified rows, one separator between the two hunks.
  expect(previewBodyHeight(fileDiff)).toBeCloseTo(8 * CODE_METRICS.lineHeight + CODE_METRICS.simpleSeparator);
  expect(previewBodyHeight(null)).toBe(CODE_METRICS.lineHeight);
});

const bigPatch = (rows: number) =>
  [
    "diff --git a/big.json b/big.json",
    "new file mode 100644",
    "index 0000000..1111111",
    "--- /dev/null",
    "+++ b/big.json",
    `@@ -0,0 +1,${rows} @@`,
    ...Array.from({ length: rows }, (_, i) => `+  "k${i}": ${i},`),
    "",
  ].join("\n");

it("slices a huge patch to the rows a preview can show, as a valid patch", () => {
  const sliced = slicePatch(bigPatch(30_000), 400);
  expect(sliced.sliced).toBe(true);
  expect(sliced.text).toContain("@@ -0,0 +1,400 @@\n");
  const fileDiff = processFile(sliced.text, { isGitDiff: true })!;
  expect(fileDiff.hunks).toHaveLength(1);
  expect(fileDiff.hunks[0]!.additionLines).toBe(400);
  expect(previewBodyHeight(fileDiff)).toBeCloseTo(400 * CODE_METRICS.lineHeight);
});

it("keeps a small patch whole, and cuts between hunks when a whole one fills the slice", () => {
  const small = bigPatch(20);
  expect(slicePatch(small, 400)).toEqual({ text: small, sliced: false });
  const twoHunks = [
    "diff --git a/a.ts b/a.ts",
    "index 1111111..2222222 100644",
    "--- a/a.ts",
    "+++ b/a.ts",
    "@@ -1,3 +1,3 @@",
    " a",
    "-b",
    "+B",
    "@@ -10,2 +10,3 @@",
    " x",
    "+y",
    " z",
    "",
  ].join("\n");
  const cut = slicePatch(twoHunks, 3);
  expect(cut.sliced).toBe(true);
  expect(cut.text.endsWith("+B\n")).toBe(true);
  expect(processFile(cut.text, { isGitDiff: true })!.hunks).toHaveLength(1);
  // Inside a hunk: the header counts the old and new rows kept.
  const inside = slicePatch(twoHunks, 2);
  expect(inside.text).toContain("@@ -1,2 +1,1 @@\n a\n-b\n");
  expect(inside.text).not.toContain("+B");
});
