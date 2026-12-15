/** A window's size: the one it has at home, never another (docs/moveset.md). */
export interface Size {
  w: number;
  h: number;
}
export interface Placed {
  x: number;
  y: number;
}
/**
 * The windows in rows, in their order and shapes, at one scale: the rows that give
 * the largest. Each row fills up to about its share of all the widths, is centred,
 * and centres its windows in its height. `x` and `y` are within the area.
 */
export function arrange(sizes: readonly Size[], areaW: number, areaH: number, gap: number, most = 0.9): { placed: Placed[]; s: number } {
  const n = sizes.length;
  let best = { rows: [] as number[][], s: 0 };
  const total = sizes.reduce((sum, size) => sum + size.w, 0);
  for (let count = 1; count <= n; count++) {
    const share = total / count,
      rows: number[][] = [];
    let row: number[] = [],
      used = 0;
    sizes.forEach((size, i) => {
      const left = count - rows.length;
      // A window goes on the next row when it would pass the share by more than half
      // of itself, or when the windows left are only enough for the rows left.
      if (row.length && left > 1 && (used + size.w / 2 > share || n - i < left)) {
        rows.push(row);
        row = [];
        used = 0;
      }
      row.push(i);
      used += size.w;
    });
    rows.push(row);
    const widest = Math.min(
        ...rows.map((r) => (areaW - gap * (r.length - 1)) / r.reduce((sum, i) => sum + sizes[i]!.w, 0)),
      ),
      tall = rows.reduce((sum, r) => sum + Math.max(...r.map((i) => sizes[i]!.h)), 0),
      s = Math.min(widest, (areaH - gap * (rows.length - 1)) / tall, most);
    if (s > best.s) best = { rows, s };
  }
  // So many windows that the gaps alone pass the area: they go first; with no area at
  // all, they still have a place.
  if (!best.rows.length && gap > 0) return arrange(sizes, areaW, areaH, 0, most);
  if (!best.rows.length) best = { rows: [sizes.map((_, i) => i)], s: 0.01 };
  const { rows, s } = best,
    heights = rows.map((r) => Math.max(...r.map((i) => sizes[i]!.h)) * s),
    placed: Placed[] = new Array(n);
  let y = (areaH - (heights.reduce((sum, h) => sum + h, 0) + gap * (rows.length - 1))) / 2;
  rows.forEach((r, k) => {
    let x = (areaW - (r.reduce((sum, i) => sum + sizes[i]!.w * s, 0) + gap * (r.length - 1))) / 2;
    for (const i of r) {
      placed[i] = { x, y: y + (heights[k]! - sizes[i]!.h * s) / 2 };
      x += sizes[i]!.w * s + gap;
    }
    y += heights[k]! + gap;
  });
  return { placed, s };
}
