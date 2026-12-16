/**
 * The gallery's arrangement (docs/galleria.md, «La disposizione»): square cells in columns, their
 * size stepped along a ladder, and what happens to each tile when the arrangement changes. Pure
 * functions, no DOM: every number the grid draws comes from here.
 */
import { intlLocale } from "../i18n";
import { HERO_BEZIER } from "./motion";
import type { Proportions } from "./types";

/** The column counts a grid may have; which of them a pane allows depends on its width. */
export const LADDER = [1, 2, 3, 5, 7, 9, 12, 16, 20] as const;
/** A count is allowed when its cell's side is within these, in CSS px. */
export const MIN_CELL = 64;
export const MAX_CELL = 440;
/** The preferred cell side before the person chooses one. */
export const DEFAULT_CELL = 180;

/** The toolbar's row, floating over the grid's top: the grid's content starts below it. */
export const BAR_HEIGHT = 52;
/** `fit`: the margin at the sides, and the gap as a share of the cell's pitch, clamped. */
export const FIT_MARGIN = 18;
export const FIT_GAP_SHARE = 0.14;
export const FIT_GAP_MIN = 8;
export const FIT_GAP_MAX = 26;
/** `square`: cells edge to edge but for this gap, no side margin. */
export const SQUARE_GAP = 2;
/** Between the toolbar's row and the first row of cells. */
export const FIT_TOP = 12;
export const SQUARE_TOP = 2;
/** The two caption lines under a cell when captions are on (13 px and 12 px text). */
export const CAPTION_HEIGHT = 40;
/** The count at the grid's end. */
export const FOOTER_HEIGHT = 64;
/** A picture's corner radius as a share of its cell, clamped (`fit`; `square` has none). */
export const RADIUS_SHARE = 0.03;
export const RADIUS_MIN = 3;
export const RADIUS_MAX = 10;

/**
 * What the toolbar folds away as its pane narrows, in this order, each only while the row still
 * does not fit: whole pieces by priority, never a narrower control (gallery.css hides by these
 * names, a test checks; GalleryToolbar.tsx measures the row).
 */
export const FOLDS = [
  /** The search field becomes a round button that opens it over the row. */
  "search",
  /** The title block goes: the tab already says it. */
  "title",
  /** The segments keep their words and lose their counts. */
  "counts",
  /** The item capsule's actions move into «…» (info stays); the view's action keeps its icon. */
  "actions",
  /** The segments become one capsule with the chosen word and a menu. */
  "segments",
  /** The proportions switch and the filter move into «…». */
  "view",
  /** The info button moves into «…». */
  "info",
  /** «− | +» moves into «…». */
  "zoom",
] as const;
export type Fold = (typeof FOLDS)[number];
/** The names folded at a depth (how many of FOLDS), with those a panel asks for whatever the room. */
export function foldsAt(depth: number, forced: readonly Fold[] = []): Fold[] {
  return FOLDS.filter((name, i) => i < depth || forced.includes(name));
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Arrangement {
  width: number;
  columns: number;
  proportions: Proportions;
  captions: boolean;
  count: number;
  cell: number;
  gap: number;
  margin: number;
  /** Where the first row starts, from the scroller's top. */
  top: number;
  /** From one row's top to the next one's: cell, captions, gap. */
  rowPitch: number;
  rows: number;
  /** The whole content's height, the count at its end included. */
  height: number;
  /** A picture's corner radius. */
  radius: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The cell side and gap of `columns` cells in a pane `width` wide. */
export function spacing(width: number, columns: number, proportions: Proportions): { cell: number; gap: number; margin: number } {
  if (proportions === "square") {
    return { cell: Math.max(1, (width - (columns - 1) * SQUARE_GAP) / columns), gap: SQUARE_GAP, margin: 0 };
  }
  const inner = Math.max(1, width - 2 * FIT_MARGIN);
  // gap = share × (cell + gap)  ⇒  gap = cell × share / (1 − share)
  const ratio = FIT_GAP_SHARE / (1 - FIT_GAP_SHARE);
  const first = inner / (columns + (columns - 1) * ratio);
  const gap = clamp(first * ratio, FIT_GAP_MIN, FIT_GAP_MAX);
  const cell = columns > 1 ? (inner - (columns - 1) * gap) / columns : inner;
  return { cell: Math.max(1, cell), gap, margin: FIT_MARGIN };
}

/**
 * The cell side that decides which counts are allowed and which is nearest the preference: the
 * `fit` arrangement's, whatever the proportions, so that switching proportions never changes the
 * count (every tile keeps its place, docs/galleria.md).
 */
export const ladderCell = (width: number, columns: number) => spacing(width, columns, "fit").cell;

/** The counts a pane `width` wide allows, fewest first: those whose cell is within MIN_CELL…MAX_CELL, or the nearest. */
export function allowedColumns(width: number): number[] {
  const ok = LADDER.filter((n) => {
    const c = ladderCell(width, n);
    return c >= MIN_CELL - 1e-6 && c <= MAX_CELL + 1e-6;
  });
  if (ok.length) return [...ok];
  // None fits: the one whose cell is nearest the range, by ratio.
  const off = (n: number) => {
    const c = ladderCell(width, n);
    return c > MAX_CELL ? Math.log(c / MAX_CELL) : Math.log(MIN_CELL / c);
  };
  return [LADDER.reduce((best, n) => (off(n) < off(best) ? n : best), LADDER[0] as number)];
}

/** The count in use: the allowed one whose cell is nearest the preferred side, by ratio. */
export function columnsFor(width: number, preferred: number): number {
  const allowed = allowedColumns(width);
  const off = (n: number) => Math.abs(Math.log(ladderCell(width, n) / Math.max(1, preferred)));
  return allowed.reduce((best, n) => (off(n) < off(best) - 1e-9 ? n : best), allowed[0]!);
}

/**
 * One step of «+» (1: larger cells, fewer columns) or «−» (-1: smaller cells, more columns): the
 * next allowed count that way and its cell side (the new preference), or null at the last level.
 */
export function stepColumns(width: number, columns: number, direction: 1 | -1): { columns: number; cell: number } | null {
  const allowed = allowedColumns(width);
  const next = direction === 1 ? [...allowed].reverse().find((n) => n < columns) : allowed.find((n) => n > columns);
  return next === undefined ? null : { columns: next, cell: ladderCell(width, next) };
}

export const pictureRadius = (cell: number, proportions: Proportions) =>
  proportions === "square" ? 0 : clamp(cell * RADIUS_SHARE, RADIUS_MIN, RADIUS_MAX);

export function arrange(width: number, columns: number, proportions: Proportions, captions: boolean, count: number): Arrangement {
  const { cell, gap, margin } = spacing(width, columns, proportions);
  const top = BAR_HEIGHT + (proportions === "square" ? SQUARE_TOP : FIT_TOP);
  const rowPitch = cell + gap + (captions ? CAPTION_HEIGHT : 0);
  const rows = Math.ceil(count / columns);
  const height = top + (rows ? rows * rowPitch - gap : 0) + FOOTER_HEIGHT;
  return { width, columns, proportions, captions, count, cell, gap, margin, top, rowPitch, rows, height, radius: pictureRadius(cell, proportions) };
}

/** Tile `index`'s cell, in the content's coordinates. */
export function cellRect(a: Arrangement, index: number): Rect {
  const row = Math.floor(index / a.columns);
  const col = index % a.columns;
  return { x: a.margin + col * (a.cell + a.gap), y: a.top + row * a.rowPitch, w: a.cell, h: a.cell };
}

export const rowOf = (a: { columns: number }, index: number) => Math.floor(index / a.columns);

/**
 * The picture's box inside a cell `cell` wide, relative to the cell: whole and centred at its own
 * proportions (`fit`), or the whole cell (`square`, and while its proportions are unknown).
 */
export function pictureRect(cell: number, proportions: Proportions, aspect: number | undefined): Rect {
  if (proportions === "square" || !aspect || !Number.isFinite(aspect)) return { x: 0, y: 0, w: cell, h: cell };
  const w = aspect >= 1 ? cell : cell * aspect;
  const h = aspect >= 1 ? cell / aspect : cell;
  return { x: (cell - w) / 2, y: (cell - h) / 2, w, h };
}

/**
 * The box the thumb is drawn in, relative to the cell: the picture's box in `fit`; in `square` the
 * picture at its own proportions covering the cell, centred (the picture box crops it).
 */
export function thumbRect(cell: number, proportions: Proportions, aspect: number | undefined): Rect {
  if (proportions === "fit" || !aspect || !Number.isFinite(aspect)) return pictureRect(cell, proportions, aspect);
  const w = aspect >= 1 ? cell * aspect : cell;
  const h = aspect >= 1 ? cell : cell / aspect;
  return { x: (cell - w) / 2, y: (cell - h) / 2, w, h };
}

/** The rows mounted for a scroll position: those in the viewport, and one viewport above and below. */
export function mountedRows(a: Arrangement, scrollTop: number, viewport: number): { first: number; last: number } {
  if (!a.rows || a.rowPitch <= 0) return { first: 0, last: 0 };
  const first = clamp(Math.floor((scrollTop - viewport - a.top) / a.rowPitch), 0, a.rows);
  const last = clamp(Math.ceil((scrollTop + 2 * viewport - a.top) / a.rowPitch), first, a.rows);
  return { first, last };
}

/** The tiles whose cells show between `from` and `to` (content coordinates), as an index range [start, end). */
export function tilesBetween(a: Arrangement, from: number, to: number): { start: number; end: number } {
  if (!a.count) return { start: 0, end: 0 };
  const firstRow = clamp(Math.floor((from - a.top + a.gap) / a.rowPitch), 0, a.rows - 1);
  const lastRow = clamp(Math.floor((to - a.top) / a.rowPitch), firstRow, a.rows - 1);
  // A row whose cells start below `to` shows nothing.
  const end = a.top + lastRow * a.rowPitch > to ? lastRow : lastRow + 1;
  return { start: firstRow * a.columns, end: Math.min(a.count, Math.max(firstRow + 1, end) * a.columns) };
}

/** The tiles in view below the toolbar: what the toolbar's dates are of. */
export const tilesInView = (a: Arrangement, scrollTop: number, viewport: number) => tilesBetween(a, scrollTop + BAR_HEIGHT, scrollTop + viewport);

/** The tile nearest a point in the content's coordinates. */
export function tileAt(a: Arrangement, x: number, y: number): number {
  if (!a.count) return -1;
  const col = clamp(Math.round((x - a.margin - a.cell / 2) / (a.cell + a.gap)), 0, a.columns - 1);
  const row = clamp(Math.floor((y - a.top + a.gap / 2) / a.rowPitch), 0, a.rows - 1);
  return Math.min(a.count - 1, row * a.columns + col);
}

// ————— A change of arrangement (docs/galleria.md, «Un cambio di misura») —————

/** What is on screen before a change: the tiles in view, where each cell shows now and how opaque. */
export interface Before {
  /** The tiles on screen, in the grid (leaving copies of an earlier change are not among them). */
  visible: number[];
  /** A tile's cell as it shows now, in the viewport's coordinates (the scroller's visible box). */
  rect(index: number): Rect;
  opacity(index: number): number;
  /** The column count of the arrangement the tiles belong to: their rows. */
  columns: number;
  proportions: Proportions;
}

export interface TileMotion {
  /** The cell at the start and at the end, in the viewport's coordinates after the change. */
  from: Rect;
  to: Rect;
  fromOpacity: number;
  toOpacity: number;
  /**
   * When the proportions change, the picture inside the cell: the start's picture box as insets
   * from the end's (end-cell px, negative outward), the thumb's start scale, and the start radius.
   */
  picture?: { inset: [number, number, number, number]; scale: number; radius: number };
}

export interface ChangePlan {
  anchor: number;
  scrollTop: number;
  /** Where the anchor's cell centre is before and after (viewport coordinates), and new cell ÷ old cell. */
  from: { x: number; y: number };
  to: { x: number; y: number };
  scale: number;
  /** Tiles drawn once, moving from their old box to their new one. */
  moving: Map<number, TileMotion>;
  /** Copies of old tiles that fade out following the old arrangement. */
  leaving: Map<number, TileMotion>;
  /** Whether every tile keeps its row (same column count): then any tile in view after moves. */
  allMove: boolean;
  proportionsFrom: Proportions;
}

const centre = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
/** `r` carried by a scaling of `k` that takes point `p` to point `q`. */
const carry = (r: Rect, p: { x: number; y: number }, q: { x: number; y: number }, k: number): Rect => ({
  x: q.x + (r.x - p.x) * k,
  y: q.y + (r.y - p.y) * k,
  w: r.w * k,
  h: r.h * k,
});
const shift = (r: Rect, dy: number): Rect => ({ ...r, y: r.y + dy });
const meets = (r: Rect, top: number, bottom: number) => r.y + r.h > top && r.y < bottom;

/**
 * The anchor of a change: the tile under the pointer (a pinch), else the selected tile if it is in
 * view, else the tile nearest the viewport's centre below the toolbar.
 */
export function chooseAnchor(before: Before, viewport: number, hint: { pointer?: { x: number; y: number }; selected?: number }): number {
  const shown = before.visible.filter((i) => before.opacity(i) > 0.5);
  const pool = shown.length ? shown : before.visible;
  if (!pool.length) return -1;
  const nearest = (p: { x: number; y: number }) => {
    let best = pool[0]!,
      bestD = Infinity;
    for (const i of pool) {
      const r = before.rect(i);
      const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.w));
      const dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.h));
      const d = dx * dx + dy * dy;
      // Inside a cell: that cell; between cells: the nearest centre breaks ties.
      const c = centre(r);
      const tie = ((c.x - p.x) ** 2 + (c.y - p.y) ** 2) * 1e-6;
      if (d + tie < bestD) {
        bestD = d + tie;
        best = i;
      }
    }
    return best;
  };
  if (hint.pointer) return nearest(hint.pointer);
  if (hint.selected !== undefined && hint.selected >= 0 && pool.includes(hint.selected) && meets(before.rect(hint.selected), BAR_HEIGHT, viewport)) return hint.selected;
  let width = 0;
  for (const i of pool) {
    const r = before.rect(i);
    width = Math.max(width, r.x + r.w);
  }
  return nearest({ x: width / 2, y: (BAR_HEIGHT + viewport) / 2 });
}

/** The scroll position that keeps the anchor's vertical centre where it was, within the scroll range. */
export function anchoredScroll(after: Arrangement, anchor: number, anchorCentreY: number, viewport: number): number {
  const c = cellRect(after, anchor);
  return clamp(c.y + c.h / 2 - anchorCentreY, 0, Math.max(0, after.height - viewport));
}

/**
 * How each tile goes from the arrangement on screen to `after`, anchored at `anchor` (a tile of
 * `before.visible`). A tile in view before whose row, counted from the anchor's, is the same after
 * moves; any other fades out following the old arrangement scaled around the anchor. Tiles in view
 * after that are not moving fade in from where the new arrangement, scaled the other way, has them
 * (`motionOf`).
 */
export function planChange(before: Before, after: Arrangement, anchor: number, viewport: number, aspectOf: (index: number) => number | undefined = () => undefined): ChangePlan {
  const a0 = before.rect(anchor);
  const from = centre(a0);
  const scrollTop = anchoredScroll(after, anchor, from.y, viewport);
  const a1 = shift(cellRect(after, anchor), -scrollTop);
  const to = centre(a1);
  const scale = after.cell / Math.max(1e-6, a0.w);
  const allMove = before.columns === after.columns;
  const mounted = mountedRows(after, scrollTop, viewport);
  const anchorRow0 = Math.floor(anchor / before.columns);
  const anchorRow1 = rowOf(after, anchor);
  const plan: ChangePlan = {
    anchor,
    scrollTop,
    from,
    to,
    scale,
    moving: new Map(),
    leaving: new Map(),
    allMove,
    proportionsFrom: before.proportions,
  };
  const picture = (index: number, endCell: number) => {
    if (before.proportions === after.proportions) return undefined;
    const aspect = aspectOf(index);
    const start = pictureRect(endCell, before.proportions, aspect);
    const end = pictureRect(endCell, after.proportions, aspect);
    const thumbStart = thumbRect(endCell, before.proportions, aspect);
    const thumbEnd = thumbRect(endCell, after.proportions, aspect);
    return {
      inset: [start.y - end.y, end.x + end.w - (start.x + start.w), end.y + end.h - (start.y + start.h), start.x - end.x] as [number, number, number, number],
      scale: thumbStart.w / Math.max(1e-6, thumbEnd.w),
      radius: pictureRadius(endCell, before.proportions),
    };
  };
  for (const i of before.visible) {
    if (i < 0 || i >= after.count) continue;
    const b0 = before.rect(i);
    const b1 = shift(cellRect(after, i), -scrollTop);
    const row = rowOf(after, i);
    const sameRow = Math.floor(i / before.columns) - anchorRow0 === row - anchorRow1;
    if (sameRow && row >= mounted.first && row < mounted.last) {
      plan.moving.set(i, { from: b0, to: b1, fromOpacity: before.opacity(i), toOpacity: 1, picture: picture(i, b1.w) });
    } else {
      const end = carry(b0, from, to, scale);
      plan.leaving.set(i, { from: b0, to: end, fromOpacity: before.opacity(i), toOpacity: 0 });
    }
  }
  if (allMove) {
    // Same rows: a tile that comes into view moves in from where the old arrangement had it.
    for (let row = mounted.first; row < mounted.last; row++)
      for (let i = row * after.columns; i < Math.min(after.count, (row + 1) * after.columns); i++) {
        if (plan.moving.has(i) || plan.leaving.has(i)) continue;
        const b1 = shift(cellRect(after, i), -scrollTop);
        plan.moving.set(i, { from: before.rect(i), to: b1, fromOpacity: 1, toOpacity: 1, picture: picture(i, b1.w) });
      }
  }
  return plan;
}

/** A tile's motion in the new grid: its own when it moves, else fading in from the new arrangement scaled back (old ÷ new). */
export function motionOf(plan: ChangePlan, after: Arrangement, index: number): TileMotion {
  const own = plan.moving.get(index);
  if (own) return own;
  const b1 = shift(cellRect(after, index), -plan.scrollTop);
  return { from: carry(b1, plan.to, plan.from, 1 / plan.scale), to: b1, fromOpacity: 0, toOpacity: 1 };
}

/** Where a motion is at progress `p` (0 to 1): every box and opacity goes linearly with the one progress. */
export function at(m: TileMotion, p: number): { rect: Rect; opacity: number } {
  const l = (a: number, b: number) => a + (b - a) * p;
  return {
    rect: { x: l(m.from.x, m.to.x), y: l(m.from.y, m.to.y), w: l(m.from.w, m.to.w), h: l(m.from.h, m.to.h) },
    opacity: l(m.fromOpacity, m.toOpacity),
  };
}

/**
 * A motion as the custom properties a tile's transform and opacity read through `calc()` with the
 * grid's one `--p` (gallery.css): the tile is placed at its end box, the transform (origin top
 * left) takes it back to the start as `--p` goes to 0.
 */
export function motionVars(m: TileMotion): Record<string, number> {
  const k = m.from.w / Math.max(1e-6, m.to.w);
  const vars: Record<string, number> = {
    "--dx": round(m.from.x - m.to.x),
    "--dy": round(m.from.y - m.to.y),
    "--ds": round(k, 5),
    "--o0": round(m.fromOpacity, 4),
    "--o1": round(m.toOpacity, 4),
  };
  if (m.picture) {
    const [t, r, b, l] = m.picture.inset;
    Object.assign(vars, { "--ct": round(t), "--cr": round(r), "--cb": round(b), "--cl": round(l), "--ts": round(m.picture.scale, 5), "--r0": round(m.picture.radius / k) });
  }
  return vars;
}
const round = (v: number, digits = 2) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

// ————— Time —————

/** `cubic-bezier(x1, y1, x2, y2)` at time `t` (0 to 1): the ease the opening and the proportions use (motion.ts HERO_EASING). */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const bx = (s: number) => 3 * x1 * s * (1 - s) ** 2 + 3 * x2 * s * s * (1 - s) + s ** 3;
  const by = (s: number) => 3 * y1 * s * (1 - s) ** 2 + 3 * y2 * s * s * (1 - s) + s ** 3;
  return (t: number) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let lo = 0,
      hi = 1;
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      if (bx(mid) < t) lo = mid;
      else hi = mid;
    }
    return by((lo + hi) / 2);
  };
}
/** The HERO_EASING of motion.ts as a function: the opening's curve, and the proportions'. */
export const easeInOut = cubicBezier(...HERO_BEZIER);

// ————— The toolbar's words —————

let formatLocale = "";
let dayFormat: Intl.DateTimeFormat;
let momentFormat: Intl.DateTimeFormat;
function dateFormats() {
  const loc = intlLocale();
  if (loc !== formatLocale) {
    formatLocale = loc;
    dayFormat = new Intl.DateTimeFormat(loc, { day: "numeric", month: "short", year: "numeric" });
    momentFormat = new Intl.DateTimeFormat(loc, { dateStyle: "long", timeStyle: "medium" });
  }
  return { dayFormat, momentFormat };
}

/** The dates of the items in view: «21 ago 2023 – 19 nov 2026», one date when they share a day, nothing without dates. */
export function datesLabel(times: Iterable<number | undefined>): string {
  let lo = Infinity,
    hi = -Infinity;
  for (const t of times) {
    if (t === undefined || !Number.isFinite(t)) continue;
    lo = Math.min(lo, t);
    hi = Math.max(hi, t);
  }
  if (lo === Infinity) return "";
  const { dayFormat: fmt } = dateFormats();
  const a = fmt.format(lo),
    b = fmt.format(hi);
  return a === b ? a : `${a} – ${b}`;
}

/** An item's date and time for the detail's heading: «19 novembre 2026 alle ore 03:00:42». */
export const momentLabel = (time: number) => dateFormats().momentFormat.format(time);
