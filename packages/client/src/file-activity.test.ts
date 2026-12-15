import { expect, it } from "vitest";
import type { Item } from "@cadrega/contracts";
import { fileActivityDiffs } from "./file-activity";
const item = {
  status: "completed",
  activity: { kind: "file.change", files: [{ path: "a.ts" }] },
  parts: [
    {
      id: "diff-0",
      kind: "diff",
      label: "a.ts",
      format: "diff",
      text: "-old\n+new",
      length: 9,
    },
  ],
} as Item;
it("reads complete legacy patches but does not present truncated previews, turn totals or failed proposals as operation counts", () => {
  expect(fileActivityDiffs(item)[0]?.diff).toEqual({
    additions: 1,
    deletions: 1,
  });
  expect(
    fileActivityDiffs({
      ...item,
      parts: [{ ...item.parts![0]!, length: 10000 }],
    })[0]?.diff,
  ).toBeNull();
  expect(fileActivityDiffs({ ...item, status: "failed" })[0]?.diff).toBeNull();
  expect(
    fileActivityDiffs({
      ...item,
      activity: { ...item.activity!, scope: "turn" },
    }),
  ).toEqual([]);
  expect(
    fileActivityDiffs({
      ...item,
      parts: [],
      activity: {
        kind: "file.change",
        files: [{ path: "a.ts", diff: { additions: 1000, deletions: 20 } }],
      },
    })[0]?.diff,
  ).toEqual({ additions: 1000, deletions: 20 });
});
