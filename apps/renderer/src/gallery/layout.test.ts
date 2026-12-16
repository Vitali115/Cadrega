import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  allowedColumns,
  anchoredScroll,
  arrange,
  at,
  BAR_HEIGHT,
  cellRect,
  chooseAnchor,
  columnsFor,
  datesLabel,
  DEFAULT_CELL,
  easeInOut,
  FOLDS,
  foldsAt,
  momentLabel,
  motionOf,
  mountedRows,
  pictureRect,
  pictureRadius,
  planChange,
  spacing,
  stepColumns,
  thumbRect,
  tileAt,
  tilesInView,
  type Arrangement,
  type Before,
} from "./layout";
import { HERO_BEZIER } from "./motion";

/** What is on screen of an arrangement at rest, scrolled to `scrollTop`. */
function atRest(a: Arrangement, scrollTop: number, viewport: number): Before {
  const visible: number[] = [];
  for (let i = 0; i < a.count; i++) {
    const r = cellRect(a, i);
    if (r.y + r.h > scrollTop && r.y < scrollTop + viewport) visible.push(i);
  }
  return {
    visible,
    rect: (i) => ({ ...cellRect(a, i), y: cellRect(a, i).y - scrollTop }),
    opacity: () => 1,
    columns: a.columns,
    proportions: a.proportions,
  };
}

describe("the ladder", () => {
  it("allows the counts whose cell is 64…440 px", () => {
    expect(allowedColumns(1324)).toEqual([3, 5, 7, 9, 12, 16]);
    expect(allowedColumns(700)).toEqual([2, 3, 5, 7, 9]);
    expect(allowedColumns(400)).toEqual([1, 2, 3, 5]);
    expect(allowedColumns(360)).toEqual([1, 2, 3]);
    // Always one: the nearest.
    expect(allowedColumns(60)).toEqual([1]);
    expect(allowedColumns(20000)).toEqual([20]);
  });
  it("uses the count nearest the preferred side, by ratio", () => {
    expect(columnsFor(1324, DEFAULT_CELL)).toBe(7);
    expect(columnsFor(700, DEFAULT_CELL)).toBe(3);
    expect(columnsFor(360, DEFAULT_CELL)).toBe(2);
    expect(columnsFor(1324, 125)).toBe(9);
    expect(columnsFor(1324, 10)).toBe(16);
    expect(columnsFor(1324, 4000)).toBe(3);
  });
  it("steps «+» to larger cells and «−» to smaller ones, and stops at the ends", () => {
    let cols = columnsFor(1324, DEFAULT_CELL);
    const one = stepColumns(1324, cols, 1)!;
    expect(one.columns).toBe(5);
    cols = columnsFor(1324, one.cell);
    expect(cols).toBe(5);
    const two = stepColumns(1324, cols, 1)!;
    expect(two.columns).toBe(3);
    expect(columnsFor(1324, two.cell)).toBe(3);
    expect(stepColumns(1324, 3, 1)).toBeNull();
    expect(stepColumns(1324, 16, -1)).toBeNull();
    expect(stepColumns(1324, 7, -1)!.columns).toBe(9);
    // The preference follows the pane: 5 columns' cell at 1324 is 3 columns at 700.
    expect(columnsFor(700, two.cell)).toBe(2);
  });
});

describe("the cells", () => {
  it("fit: margin 18, a gap of 14 % of the pitch clamped to 8…26, the picture whole", () => {
    const seven = spacing(1324, 7, "fit");
    expect(seven.margin).toBe(18);
    expect(seven.gap).toBe(26);
    expect(seven.cell).toBeCloseTo((1324 - 36 - 6 * 26) / 7, 6);
    const nine = spacing(1324, 9, "fit");
    expect(nine.gap / (nine.cell + nine.gap)).toBeCloseTo(0.14, 3);
    expect(nine.cell).toBeCloseTo(125, 0);
    expect(spacing(1324, 16, "fit").gap).toBeGreaterThanOrEqual(8);
    expect(spacing(300, 5, "fit").gap).toBe(8);
    // Every cell fills the pane exactly.
    for (const n of [3, 5, 7, 9, 12, 16]) {
      const a = arrange(1324, n, "fit", false, 100);
      const last = cellRect(a, n - 1);
      expect(last.x + last.w + a.margin).toBeCloseTo(1324, 6);
    }
  });
  it("square: no margin, gap 2", () => {
    const s = spacing(1324, 7, "square");
    expect(s).toEqual({ cell: (1324 - 12) / 7, gap: 2, margin: 0 });
    const a = arrange(1324, 7, "square", false, 30);
    expect(cellRect(a, 8)).toEqual({ x: s.cell + 2, y: a.top + s.cell + 2, w: s.cell, h: s.cell });
  });
  it("fits a picture at its own proportions, or crops it to the cell", () => {
    expect(pictureRect(160, "fit", 16 / 10)).toEqual({ x: 0, y: 30, w: 160, h: 100 });
    expect(pictureRect(160, "fit", 0.75)).toEqual({ x: 20, y: 0, w: 120, h: 160 });
    expect(pictureRect(160, "fit", undefined)).toEqual({ x: 0, y: 0, w: 160, h: 160 });
    expect(pictureRect(160, "square", 2)).toEqual({ x: 0, y: 0, w: 160, h: 160 });
    expect(thumbRect(160, "square", 2)).toEqual({ x: -80, y: 0, w: 320, h: 160 });
  });
  it("rounds a picture 3 % of its cell, 3…10 px, and not at all when square", () => {
    expect(pictureRadius(160, "fit")).toBeCloseTo(4.8);
    expect(pictureRadius(60, "fit")).toBe(3);
    expect(pictureRadius(420, "fit")).toBe(10);
    expect(pictureRadius(160, "square")).toBe(0);
  });
  it("makes room for two caption lines under each row", () => {
    const plain = arrange(1324, 7, "fit", false, 70);
    const captioned = arrange(1324, 7, "fit", true, 70);
    expect(captioned.rowPitch - plain.rowPitch).toBe(40);
    expect(plain.top).toBe(BAR_HEIGHT + 12);
    expect(plain.height).toBeCloseTo(plain.top + 10 * plain.rowPitch - plain.gap + 64, 6);
  });
});

describe("virtualisation", () => {
  it("mounts the rows in view and one viewport above and below", () => {
    const a = arrange(1324, 7, "fit", false, 10_000);
    const viewport = 900;
    expect(mountedRows(a, 0, viewport)).toEqual({ first: 0, last: Math.ceil((1800 - a.top) / a.rowPitch) });
    const top = 50_000;
    const { first, last } = mountedRows(a, top, viewport);
    expect(a.top + first * a.rowPitch).toBeLessThanOrEqual(top - viewport);
    expect(a.top + (first + 1) * a.rowPitch).toBeGreaterThan(top - viewport);
    expect(a.top + last * a.rowPitch).toBeGreaterThanOrEqual(top + 2 * viewport);
    expect(last - first).toBeLessThan(20);
    expect(mountedRows(a, a.height, viewport).last).toBe(a.rows);
  });
  it("tells which tiles are in view below the toolbar, and which is under a point", () => {
    const a = arrange(1324, 7, "fit", false, 100);
    expect(tilesInView(a, 0, 400)).toEqual({ start: 0, end: 14 });
    expect(tileAt(a, 30, a.top + 10)).toBe(0);
    expect(tileAt(a, 1300, a.top + a.rowPitch + 10)).toBe(13);
    expect(tileAt(a, 1300, 1e6)).toBe(99);
  });
});

describe("a change of size", () => {
  const viewport = 900;
  const seven = arrange(1324, 7, "fit", false, 300);
  const five = arrange(1324, 5, "fit", false, 300);
  it("anchors at the pointer's tile, else the selected tile in view, else the centre's", () => {
    const before = atRest(seven, 1000, viewport);
    const under = before.visible[10]!;
    const r = before.rect(under);
    expect(chooseAnchor(before, viewport, { pointer: { x: r.x + 5, y: r.y + 5 } })).toBe(under);
    // Between two cells: the nearest.
    expect(chooseAnchor(before, viewport, { pointer: { x: r.x + r.w + 3, y: r.y + 5 } })).toBe(under);
    const sel = before.visible[3]!;
    expect(chooseAnchor(before, viewport, { selected: sel })).toBe(sel);
    // Selected but out of view: the centre's tile.
    const centred = chooseAnchor(before, viewport, { selected: 299 });
    const c = before.rect(centred);
    expect(c.y).toBeLessThan((BAR_HEIGHT + viewport) / 2);
    expect(c.y + c.h + seven.gap).toBeGreaterThan((BAR_HEIGHT + viewport) / 2);
    expect(c.x).toBeLessThan(662);
    expect(c.x + c.w + seven.gap).toBeGreaterThan(662);
  });
  it("keeps the anchor's vertical centre where it was, within the scroll range", () => {
    const before = atRest(seven, 1000, viewport);
    const anchor = 45;
    const plan = planChange(before, five, anchor, viewport);
    const after = cellRect(five, anchor);
    expect(after.y + after.h / 2 - plan.scrollTop).toBeCloseTo(before.rect(anchor).y + before.rect(anchor).h / 2, 6);
    expect(plan.to.y).toBeCloseTo(plan.from.y, 6);
    expect(plan.scale).toBeCloseTo(five.cell / seven.cell, 6);
    // Near the top the place is clamped.
    expect(anchoredScroll(five, 0, 1e6, viewport)).toBe(0);
    expect(anchoredScroll(five, 299, 1e6, viewport)).toBe(0);
    expect(anchoredScroll(five, 299, -1e6, viewport)).toBe(five.height - viewport);
  });
  it("moves the tiles that keep their row counted from the anchor, and makes the others jump", () => {
    const before = atRest(seven, 0, viewport);
    const anchor = 7; // the second row's first tile
    const plan = planChange(before, five, anchor, viewport);
    // 7 → 5 columns: the anchor's row starts at 7 before and its row after is 7..9 ⊂ row 1.
    // Same row from the anchor: 7, 8, 9 (row 1 both times); 10..13 were row 1, are row 2: they jump.
    for (const i of [7, 8, 9]) expect(plan.moving.has(i), `tile ${i}`).toBe(true);
    for (const i of [10, 11, 12, 13]) expect(plan.leaving.has(i), `tile ${i}`).toBe(true);
    // Row 0 before (0..6) is row 0..1 after: 0..4 stay in row 0 relative -1 → after rows 0 → -1: moves.
    for (const i of [0, 1, 2, 3, 4]) expect(plan.moving.has(i), `tile ${i}`).toBe(true);
    for (const i of [5, 6]) expect(plan.leaving.has(i), `tile ${i}`).toBe(true);
    // The anchor slides and grows from its box to the new one.
    const m = plan.moving.get(anchor)!;
    expect(m.from).toEqual(before.rect(anchor));
    expect(at(m, 1).rect.w).toBeCloseTo(five.cell, 6);
    // A jumping tile leaves where the old arrangement scaled around the anchor carries it…
    const leave = plan.leaving.get(10)!;
    expect(leave.toOpacity).toBe(0);
    expect(leave.to.w).toBeCloseTo(seven.cell * plan.scale, 6);
    expect(leave.to.x - plan.to.x).toBeCloseTo((leave.from.x - plan.from.x) * plan.scale, 6);
    // …and comes in from where the new arrangement scaled back has it.
    const enter = motionOf(plan, five, 10);
    expect(enter.fromOpacity).toBe(0);
    expect(enter.from.w).toBeCloseTo(seven.cell, 6);
    expect(enter.from.x - plan.from.x).toBeCloseTo((enter.to.x - plan.to.x) / plan.scale, 6);
    // Both arrangements coincide at the anchor at every instant.
    for (const p of [0, 0.3, 0.7, 1]) {
      const r = at(m, p).rect;
      expect(r.x + r.w / 2).toBeCloseTo(plan.from.x + (plan.to.x - plan.from.x) * p, 6);
    }
  });
  it("moves every tile when only the proportions change, its picture growing to the cell", () => {
    const square = arrange(1324, 7, "square", false, 300);
    const before = atRest(seven, 0, viewport);
    const plan = planChange(before, square, 3, viewport, () => 2);
    expect(plan.allMove).toBe(true);
    expect(plan.leaving.size).toBe(0);
    for (const i of before.visible) expect(plan.moving.has(i)).toBe(true);
    const pic = plan.moving.get(3)!.picture!;
    // A 2:1 picture fitted is a band in the middle of its cell; square it is the whole cell.
    expect(pic.inset[0]).toBeCloseTo(square.cell / 4, 6);
    expect(pic.inset[1]).toBeCloseTo(0, 6);
    expect(pic.scale).toBeCloseTo(0.5, 6);
  });
});

describe("time and words", () => {
  it("eases in and out as HERO_EASING does", () => {
    const [x1, y1, x2, y2] = HERO_BEZIER;
    // The curve's own definition: at parameter s, time x(s) and progress y(s).
    const bez = (a: number, b: number, s: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
    for (const s of [0.1, 0.3, 0.5, 0.7, 0.9]) expect(easeInOut(bez(x1, x2, s))).toBeCloseTo(bez(y1, y2, s), 4);
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(1)).toBe(1);
  });
  it("says the dates of what is in view", () => {
    const a = new Date(2023, 7, 21, 10).getTime();
    const b = new Date(2026, 10, 19, 3).getTime();
    expect(datesLabel([b, undefined, a])).toBe("21 ago 2023 – 19 nov 2026");
    expect(datesLabel([b, b + 3600_000])).toBe("19 nov 2026");
    expect(datesLabel([undefined])).toBe("");
    expect(momentLabel(new Date(2026, 10, 19, 3, 0, 42).getTime())).toBe("19 novembre 2026 alle ore 03:00:42");
  });
  it("folds whole pieces of the toolbar away by the names gallery.css hides by, in order", () => {
    const css = readFileSync(join(__dirname, "gallery.css"), "utf8");
    for (const name of FOLDS) expect(css, name).toContain(`.gl-bar-grid[data-fold~="${name}"]`);
    expect(foldsAt(0)).toEqual([]);
    expect(foldsAt(2)).toEqual(["search", "title"]);
    // What a panel asks for whatever the room keeps its place in the order.
    expect(foldsAt(1, ["segments"])).toEqual(["search", "segments"]);
    expect(foldsAt(FOLDS.length)).toEqual([...FOLDS]);
  });
  it("never narrows a round button to make room: one rule sizes it, the same on both axes", () => {
    const css = readFileSync(join(__dirname, "gallery.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const sized = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .map(([, selector, body]) => ({ selector: selector!.trim(), body: body! }))
      // The button itself (whatever its state), not a drawing inside it.
      .filter((rule) => rule.selector.split(",").some((part) => /\.gl-icon-button\S*$/.test(part.trim()) && !part.includes("::")))
      .filter((rule) => /(^|[;\s])(width|height|min-width|max-width|flex)\s*:/.test(rule.body));
    expect(sized.map((rule) => rule.selector)).toEqual([".gl-icon-button"]);
    expect(sized[0]!.body).toMatch(/width:\s*var\(--gl-ctl\);\s*height:\s*var\(--gl-ctl\);\s*aspect-ratio:\s*1;/);
    expect(sized[0]!.body).toMatch(/flex:\s*none;/);
    expect(css).toMatch(/--gl-ctl:\s*36px;/);
  });
});
