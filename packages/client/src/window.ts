import type { Item, Page } from "@cadrega/contracts";

/**
 * Records a timeline keeps in memory. A turn of a long run is several hundred
 * records; the window holds many such turns whole, so a reader scrolling a long
 * chat never meets a turn read in part. Past it, whole runs leave from the far
 * end, never the run being read or the one still working.
 */
export const TIMELINE_WINDOW = 6000;
/** Records asked per page; the core grows a page to whole runs. */
export const TIMELINE_PAGE = 100;

/**
 * Keeps `keep` of a window sorted by order, dropping whole runs from the other
 * end until it fits. `protect` (the live run) is never dropped, nor the last
 * run standing: a window over its size is better than a turn in pieces.
 */
export function fitWindow(
  items: Item[],
  keep: "head" | "tail",
  limit = TIMELINE_WINDOW,
  protect?: string | null,
): Item[] {
  if (items.length <= limit) return items;
  let start = 0,
    end = items.length;
  while (end - start > limit) {
    // The run at the end being dropped, and where it begins or ends.
    const edge = keep === "tail" ? items[start]! : items[end - 1]!;
    if (edge.runId === protect) break;
    let next = keep === "tail" ? start : end;
    if (keep === "tail")
      while (next < end && items[next]!.runId === edge.runId) next++;
    else while (next > start && items[next - 1]!.runId === edge.runId) next--;
    if (keep === "tail" ? next >= end : next <= start) break;
    if (keep === "tail") start = next;
    else end = next;
  }
  return items.slice(start, end);
}

/**
 * Runs a window holds only in part: a run too long for one page is cut at the
 * page's far edge. A backward page cuts a run's beginning, a forward one its end;
 * a later page in the same direction that reaches past the run completes it.
 */
export function cutRuns(
  current: ReadonlyMap<string, "head" | "tail">,
  page: Page,
  direction: "latest" | "older" | "newer",
  kept: readonly Item[],
): Map<string, "head" | "tail"> {
  const side = direction === "newer" ? "tail" : "head";
  const next = new Map(direction === "latest" ? [] : current);
  for (const item of page.items)
    if (next.get(item.runId) === side && item.runId !== page.cut)
      next.delete(item.runId);
  if (page.cut) next.set(page.cut, side);
  const runs = new Set(kept.map((i) => i.runId));
  for (const run of next.keys()) if (!runs.has(run)) next.delete(run);
  return next;
}
