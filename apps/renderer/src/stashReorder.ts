/**
 * Where a row sits vertically in the list's own content space (`offsetTop`), not
 * in the viewport: measured once per drag, the bands stay valid while the list
 * scrolls under the pointer. Ported from Cadrega-2's composerSnapshotReorder.
 */
export interface StashBand {
  id: string;
  top: number;
  bottom: number;
}

/** Pointer travel before a press becomes a drag. */
export const STASH_DRAG_THRESHOLD = 4;

export const stashDragStarted = (dx: number, dy: number) =>
  Math.abs(dx) >= STASH_DRAG_THRESHOLD || Math.abs(dy) >= STASH_DRAG_THRESHOLD;

/** A viewport pointer Y in the list's content space. */
export const stashContentY = (
  pointerY: number,
  listTop: number,
  scroll: number,
) => pointerY - listTop + scroll;

/**
 * The index the dragged row lands at, in the list without it. The row is left
 * out before the midpoint scan: counted, every index past its old place comes
 * out one too high.
 */
export function stashInsertionIndex(
  ids: readonly string[],
  bands: readonly StashBand[],
  y: number,
  moved: string,
): number {
  const without = ids.filter((id) => id !== moved),
    byId = new Map(bands.map((band) => [band.id, band]));
  for (let index = 0; index < without.length; index++) {
    const band = byId.get(without[index]!);
    // A row that was never measured cannot be aimed at.
    if (band && y < band.top + (band.bottom - band.top) / 2) return index;
  }
  return without.length;
}

/**
 * Content-space Y of the insertion line: halfway through the gap between the two
 * rows it falls between, or just outside the first or last row at the ends.
 */
export function stashInsertionLine(
  ids: readonly string[],
  bands: readonly StashBand[],
  index: number,
  moved: string,
): number | null {
  if (!Number.isFinite(index)) return null;
  const byId = new Map(bands.map((band) => [band.id, band])),
    without = ids.filter((id) => id !== moved),
    at = Math.max(0, Math.min(Math.trunc(index), without.length));
  let before: StashBand | undefined, after: StashBand | undefined;
  for (let i = at - 1; i >= 0 && !before; i--) before = byId.get(without[i]!);
  for (let i = at; i < without.length && !after; i++)
    after = byId.get(without[i]!);
  if (before && after) return (before.bottom + after.top) / 2;
  if (after) return Math.max(0, after.top - 2.5);
  if (before) return before.bottom + 2.5;
  return byId.get(moved)?.top ?? null;
}
