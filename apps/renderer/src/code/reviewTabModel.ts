/**
 * The Revisione tab's decisions that do not need React or Pierre (design §5):
 * which levels a chat offers and what they are called, which one opens first,
 * how tall a file will be before its patch arrives, when the comparison is too
 * large to show all at once, and how Codex writes its counters. Kept apart so
 * the tests reach them without a DOM.
 */
import type { ReviewFile, ReviewSummary } from "@cadrega/contracts";
import { intlLocale, t, tPlural } from "../i18n";
import type { PathStatus } from "./pierre";
import type { ReviewScopeKind } from "./reviewStore";

/** Codex's labels are not in the recordings (video-review.md §10.1): ours, in its tone. */
export const REVIEW_LEVELS: readonly { kind: ReviewScopeKind; label: string; needsChat: boolean }[] = [
  { kind: "turn", get label() { return t("code.review.level.turn"); }, needsChat: true },
  { kind: "chat", get label() { return t("code.review.level.chat"); }, needsChat: true },
  { kind: "uncommitted", get label() { return t("code.review.level.uncommitted"); }, needsChat: false },
  { kind: "staged", get label() { return t("code.review.level.staged"); }, needsChat: false },
  { kind: "unstaged", get label() { return t("code.review.level.unstaged"); }, needsChat: false },
  { kind: "branch", get label() { return t("code.review.level.branch"); }, needsChat: false },
];
export const levelLabel = (kind: ReviewScopeKind) =>
  REVIEW_LEVELS.find((level) => level.kind === kind)?.label ?? kind;
export const levelsFor = (hasChat: boolean) =>
  REVIEW_LEVELS.filter((level) => hasChat || !level.needsChat);
/**
 * The pill of a turn level pinned to a turn that is no longer the latest (a
 * turn card's row or «Controllo» opened it): «Ultimo turno» would be false.
 */
export const olderTurnLabel = (time: string) =>
  time ? t("code.review.turnAt", { time }) : t("code.review.previousTurn");

/**
 * The level a tab shows: the one chosen and saved with the tab; before any
 * choice «Ultimo turno» when the chat has a turn that changed files, else
 * «Non committate». A chat level without a chat (a project with no chat in
 * front) falls back to the Git one.
 */
export function effectiveLevel(
  chosen: ReviewScopeKind | undefined,
  hasChat: boolean,
  latestRun: string | null,
): ReviewScopeKind {
  if (chosen && (hasChat || (chosen !== "turn" && chosen !== "chat"))) return chosen;
  return hasChat && latestRun ? "turn" : "uncommitted";
}

/** Codex's counters: «+34.650», «-1499» (Italian grouping starts at five digits). */
let counterLocale = "";
let counter: Intl.NumberFormat | null = null;
export const formatCount = (value: number) => {
  const locale = intlLocale();
  if (!counter || counterLocale !== locale) {
    counterLocale = locale;
    counter = new Intl.NumberFormat(locale);
  }
  return counter.format(value);
};

/** How a change shows in the tree: Codex's outlined squares (pierre.ts TREE_CSS). */
export function fileStatus(file: Pick<ReviewFile, "kind">): PathStatus {
  switch (file.kind) {
    case "create":
      return "added";
    case "delete":
      return "deleted";
    case "rename":
      return "renamed";
    default:
      return "modified";
  }
}

/** Git's default context: three lines on each side of a change. */
const CONTEXT = 3;
/** A hunk every so many changed lines, on average, in ordinary edits. */
const LINES_PER_HUNK = 14;
/**
 * Rows a file's unified patch will take, from the summary's counts alone:
 * the height its placeholder reserves, so the list does not jump much when
 * the patch lands. New and deleted files are exact; an edit adds the context
 * of an estimated number of hunks and a separator row between them.
 */
export function estimateRows(
  file: Pick<ReviewFile, "kind" | "binary" | "additions" | "deletions">,
): number {
  if (file.binary) return 0;
  const additions = file.additions ?? 0,
    deletions = file.deletions ?? 0;
  if (file.kind === "create") return additions;
  if (file.kind === "delete") return deletions;
  const changed = additions + deletions;
  if (!changed) return 0;
  const hunks = Math.max(1, Math.min(60, Math.round(changed / LINES_PER_HUNK)));
  return changed + hunks * 2 * CONTEXT + (hunks - 1);
}

/**
 * Past these a comparison is shown one file at a time (Codex's banner), not
 * as one list: design §5 («indicativamente più di 150 file o più di 40 000
 * righe») and Codex, which already shows one file at a time for a branch of
 * +34.650 −1499 (rev-09, rev-24): the line limit sits under those 36 149
 * lines, not at the design's rounder 40 000. The list itself would stay smooth further:
 * measured in the real app on 2026-09-27 (120 Hz, 400 and 3000 px a frame),
 * 100 to 1000 files keep p95 frames at 17–25 ms and 40 files with 120 000
 * lines at 9 ms. The limit is the reader's, not the renderer's: a list this
 * long is read file by file anyway, and at 150 files every highlighted patch
 * of the list stays in the worker pool's cache (CODE_POOL_CACHE, 240
 * entries), so scrolling back never meets an evicted, uncoloured file.
 */
export const LARGE_REVIEW_FILES = 150;
export const LARGE_REVIEW_LINES = 30_000;
export function isLargeReview(summary: Pick<ReviewSummary, "files" | "additions" | "deletions">) {
  return (
    summary.files.length > LARGE_REVIEW_FILES ||
    summary.additions + summary.deletions > LARGE_REVIEW_LINES
  );
}

/** The file before or after `path` in list order, or null at either end. */
export function neighbourFile<T extends { path: string }>(
  files: readonly T[],
  path: string | null | undefined,
  step: -1 | 1,
): T | null {
  if (!files.length) return null;
  const at = path ? files.findIndex((file) => file.path === path) : -1;
  if (at < 0) return step > 0 ? files[0]! : null;
  return files[at + step] ?? null;
}

/** "Not a Git working tree" and Git's own wording, whichever reached the renderer. */
export const isNotRepository = (error: string | null | undefined) =>
  !!error && /not a git (repository|working tree)/i.test(error);

/** A short note for a file whose patch has no rows to show. */
export function fileNote(
  file: Pick<ReviewFile, "kind" | "binary" | "additions" | "large" | "conflicted">,
): string | undefined {
  if (file.conflicted) return t("code.review.note.conflicted");
  if (file.binary) return t("code.diff.binaryFile");
  if (file.large) return t("code.review.note.large");
  if (file.kind === "mode") return t("code.review.note.mode");
  return undefined;
}

/**
 * What the tab says after «Copia patch» left something out: binary files have
 * no text patch, and a file's patch past the store's size cap is cut at a hunk.
 */
export function incompletePatchNote({ excluded, cut }: { excluded: number; cut: number }): string | null {
  const parts: string[] = [];
  if (excluded) parts.push(tPlural("code.review.patchExcludedBinary", excluded));
  if (cut) parts.push(tPlural("code.review.patchTruncatedLarge", cut));
  return parts.length ? t("code.review.incompletePatch", { details: parts.join("; ") }) : null;
}
