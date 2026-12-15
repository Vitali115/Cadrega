import { expect, it } from "vitest";
import type { ReviewFile } from "@cadrega/contracts";
import {
  LARGE_REVIEW_FILES,
  LARGE_REVIEW_LINES,
  effectiveLevel,
  estimateRows,
  fileNote,
  fileStatus,
  formatCount,
  incompletePatchNote,
  isLargeReview,
  isNotRepository,
  levelsFor,
  neighbourFile,
  olderTurnLabel,
} from "../../../apps/renderer/src/code/reviewTabModel";
import { isPlaceholderDiff, placeholderDiff } from "../../../apps/renderer/src/code/pierre";

const file = (patch: Partial<ReviewFile>): ReviewFile => ({
  path: "a.ts",
  kind: "modify",
  binary: false,
  additions: 0,
  deletions: 0,
  ...patch,
});

it("writes counters as Codex does: Italian grouping from five digits", () => {
  expect(formatCount(1499)).toBe("1499");
  expect(formatCount(34650)).toBe("34.650");
  expect(formatCount(0)).toBe("0");
});

it("offers the chat levels only with a chat", () => {
  expect(levelsFor(true).map((l) => l.label)).toEqual([
    "Ultimo turno",
    "Tutta la chat",
    "Non committate",
    "In stage",
    "Non in stage",
    "Ramo",
  ]);
  expect(levelsFor(false).map((l) => l.kind)).toEqual(["uncommitted", "staged", "unstaged", "branch"]);
});

it("opens on the last turn with changes, else on the uncommitted changes", () => {
  expect(effectiveLevel(undefined, true, "run-1")).toBe("turn");
  expect(effectiveLevel(undefined, true, null)).toBe("uncommitted");
  expect(effectiveLevel(undefined, false, "run-1")).toBe("uncommitted");
  // A choice saved with the tab wins, except a chat level with no chat in front.
  expect(effectiveLevel("branch", true, "run-1")).toBe("branch");
  expect(effectiveLevel("chat", false, null)).toBe("uncommitted");
  expect(effectiveLevel("turn", true, null)).toBe("turn");
});

it("estimates a patch's rows from the summary counts", () => {
  expect(estimateRows(file({ kind: "create", additions: 120 }))).toBe(120);
  expect(estimateRows(file({ kind: "delete", deletions: 40 }))).toBe(40);
  expect(estimateRows(file({ binary: true, additions: null, deletions: null }))).toBe(0);
  expect(estimateRows(file({ kind: "rename" }))).toBe(0);
  // One hunk: the changed lines and three lines of context on each side.
  expect(estimateRows(file({ additions: 3, deletions: 1 }))).toBe(10);
  // More changes, more hunks, each with its context and a separator.
  const many = estimateRows(file({ additions: 140, deletions: 0 }));
  expect(many).toBe(140 + 10 * 6 + 9);
  // Untracked files too large to count have no lines to reserve.
  expect(estimateRows(file({ kind: "create", additions: null, deletions: null, large: true }))).toBe(0);
});

it("switches to one file at a time past the measured sizes", () => {
  const files = (n: number) => Array.from({ length: n }, (_, i) => file({ path: `f${i}` }));
  expect(isLargeReview({ files: files(LARGE_REVIEW_FILES), additions: 10, deletions: 0 })).toBe(false);
  expect(isLargeReview({ files: files(LARGE_REVIEW_FILES + 1), additions: 10, deletions: 0 })).toBe(true);
  expect(isLargeReview({ files: files(3), additions: LARGE_REVIEW_LINES, deletions: 1 })).toBe(true);
});

it("steps through files and stops at the ends", () => {
  const files = [{ path: "a" }, { path: "b" }, { path: "c" }];
  expect(neighbourFile(files, "b", 1)?.path).toBe("c");
  expect(neighbourFile(files, "b", -1)?.path).toBe("a");
  expect(neighbourFile(files, "c", 1)).toBeNull();
  expect(neighbourFile(files, "a", -1)).toBeNull();
  expect(neighbourFile(files, "gone", 1)?.path).toBe("a");
  expect(neighbourFile([], "a", 1)).toBeNull();
});

it("maps changes to the tree's statuses and notes", () => {
  expect(fileStatus({ kind: "create" })).toBe("added");
  expect(fileStatus({ kind: "delete" })).toBe("deleted");
  expect(fileStatus({ kind: "rename" })).toBe("renamed");
  expect(fileStatus({ kind: "mode" })).toBe("modified");
  expect(fileNote(file({ binary: true }))).toBe("File binario");
  expect(fileNote(file({ conflicted: true, binary: true }))).toBe("In conflitto");
  expect(fileNote(file({ kind: "mode" }))).toBe("Permessi modificati");
  expect(fileNote(file({}))).toBeUndefined();
});

it("recognises a folder that is not a repository", () => {
  expect(isNotRepository("fatal: not a git repository (or any of the parent directories): .git")).toBe(true);
  expect(isNotRepository("Not a Git working tree")).toBe(true);
  expect(isNotRepository("Base sconosciuta: main")).toBe(false);
  expect(isNotRepository(null)).toBe(false);
});

it("builds placeholders of the asked height, marked and shareable in the cache", () => {
  const a = placeholderDiff("src/a.ts", 40);
  expect(a.name).toBe("src/a.ts");
  expect(a.unifiedLineCount).toBe(40);
  expect(a.lang).toBe("text");
  expect(isPlaceholderDiff(a)).toBe(true);
  // Same blank rows, same highlighted result: one cache entry per size.
  expect(placeholderDiff("src/b.ts", 40).cacheKey).toBe(a.cacheKey);
  expect(placeholderDiff("src/b.ts", 41).cacheKey).not.toBe(a.cacheKey);
  const renamed = placeholderDiff("new.ts", 0, "old.ts");
  expect(renamed.prevName).toBe("old.ts");
  expect(renamed.hunks).toHaveLength(0);
  expect(isPlaceholderDiff({ ...a })).toBe(false);
});

it("switches to one file at a time where Codex does: under its +34.650 -1499 branch", () => {
  const files = (n: number) => Array.from({ length: n }, (_, i) => file({ path: `f${i}` }));
  expect(isLargeReview({ files: files(40), additions: 34650, deletions: 1499 })).toBe(true);
  expect(isLargeReview({ files: files(151), additions: 10, deletions: 0 })).toBe(true);
  expect(isLargeReview({ files: files(45), additions: 7981, deletions: 241 })).toBe(false);
});

it("names an older pinned turn by its time", () => {
  expect(olderTurnLabel("19:40")).toBe("Turno delle 19:40");
  expect(olderTurnLabel("")).toBe("Turno precedente");
});

it("says what an incomplete «Copia patch» left out", () => {
  expect(incompletePatchNote({ excluded: 0, cut: 0 })).toBeNull();
  expect(incompletePatchNote({ excluded: 1, cut: 0 })).toBe("Patch copiata incompleta: 1 file binario escluso.");
  expect(incompletePatchNote({ excluded: 3, cut: 2 })).toBe(
    "Patch copiata incompleta: 3 file binari esclusi; 2 file troppo grandi, troncati.",
  );
});
