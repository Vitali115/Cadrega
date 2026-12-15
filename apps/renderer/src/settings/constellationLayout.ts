import { ORCHESTRA_SIZES, isUnlimitedLimit, type OrchestraSettings } from "@cadrega/contracts";
import { formatNumber, t, tPlural } from "../i18n";

/**
 * The Costellazione (Settings › Orchestra, chosen on 17 November 2026): the tree the numbers
 * allow, as the person's chat in the centre, one ring per level, one pearl per chat, the pearls
 * lit the chats that work at once. A ring holds as many pearls as reads well; the chats it
 * cannot show are said beside it as «+N», and its line is dotted. A change of size is a short
 * choreography (the third round of the design): rings open from the centre one after the other,
 * pearls are born from their mother and run along their ring, the lit ones light last; shrinking
 * is the reverse. No DOM here: the tests read it in Node, Constellation.tsx draws it.
 *
 * A number the person unlocked (0, contracts' `isUnlimitedLimit`) has nothing to count: a tree
 * without a ceiling of chats or of levels is drawn as Max's, the largest that reads, and one
 * without a limit at once lights every pearl; the words say «senza limite» where the picture
 * cannot. All four unlocked is «Senza limiti», which has a picture of its own (ResonanceScene.tsx).
 */
export type Limits = Pick<OrchestraSettings, "parallel" | "depth" | "total">;
/** The tree that is drawn: the numbers, with Max's where one is unlocked. */
const drawnTotal = (limits: Limits) => (isUnlimitedLimit(limits.total) ? ORCHESTRA_SIZES.max.total : limits.total);
const drawnDepth = (limits: Limits) => (isUnlimitedLimit(limits.depth) ? ORCHESTRA_SIZES.max.depth : limits.depth);

/**
 * Chats on each level of the tree the numbers allow, as the stage always drew it
 * (OrchestraSize.tsx `treeShape`): every level down to `depth`, each chat of a level starting as
 * many as the others, the top widened first while the tree fits in `total`; what is left over
 * goes to the last level. They add up to `total` exactly.
 */
export function levelCounts(limits: Limits): number[] {
  const room = Math.max(1, Math.round(drawnTotal(limits)));
  const depth = Math.max(1, Math.min(Math.round(drawnDepth(limits)), room));
  const fan = Array.from({ length: depth }, () => 1);
  const size = (f: number[]) => f.reduce((acc, x) => ({ n: acc.n * x, sum: acc.sum + acc.n * x }), { n: 1, sum: 0 }).sum;
  for (let grew = true; grew; ) {
    grew = false;
    for (let level = 0; level < depth; level++) {
      fan[level]!++;
      if (size(fan) <= room) grew = true;
      else fan[level]!--;
    }
  }
  const counts: number[] = [];
  let n = 1;
  for (const f of fan) {
    n *= f;
    counts.push(n);
  }
  counts[counts.length - 1]! += room - size(fan);
  return counts;
}

/**
 * The chats at work at once on each level: places are taken from the top, level by level, as
 * the tree fills; never more than the level holds, nor more in all than `parallel`. With no
 * limit at once every chat works.
 */
export function litCounts(limits: Limits, counts = levelCounts(limits)): number[] {
  let left = isUnlimitedLimit(limits.parallel) ? Infinity : Math.max(0, Math.round(limits.parallel));
  return counts.map((n) => {
    const lit = Math.min(n, left);
    left -= lit;
    return lit;
  });
}

/** The drawing's own units: every picture is this box, scaled. */
export const UNIT_W = 160;
export const UNIT_H = 100;
/** Pearls a ring may show, ring by ring, outward: few enough that each reads as a pearl. */
export const RING_CAPS = [8, 10, 12, 14, 16, 18];

export interface Pearl {
  key: string;
  ring: number;
  index: number;
  /** The pearl it is born from: «root» for the first ring. */
  parent: string;
  angle: number;
  /** Diameter, in units. */
  size: number;
  lit: boolean;
}
export interface Ring {
  rx: number;
  ry: number;
  /** Chats of the level the ring cannot show: «+N». */
  more: number;
  /** Real chats of the level, and real ones at work. */
  chats: number;
  working: number;
  /**
   * Where its «+N» sits on it, an angle: the bottom (π/2) or the top (−π/2), the rings that say
   * one taking turns from the outermost; in the hero's layout a gap is kept there for it.
   */
  label: number;
}
export interface Layout {
  cx: number;
  cy: number;
  /** The person's chat, its diameter in units. */
  root: number;
  rings: Ring[];
  pearls: Map<string, Pearl>;
}

/**
 * The picture of these numbers, in units: every ring (the depth is exact), on each ring its cap
 * of pearls at most, spaced evenly from the top, unless more of its chats work at once: then as
 * many as work, so every chat at work is a lit pearl and the lit pearls are `parallel` exactly
 * (with no limit at once, every pearl shown is lit).
 * The lit ones come first along the ring; the chats a ring cannot show are its «+N».
 *
 * No two pearls ever touch, nor a pearl the person's chat: a pearl is as big as its ring's share
 * of the ellipse allows (10 at most), then no bigger than 0.8 of the least distance between two
 * neighbours on its ring (an ellipse brings them closest at its ends), and two rings side by
 * side share the least distance between their pearls evenly, each taking 0.9 of it.
 *
 * `labels` (pixels to a unit) is for a picture that writes the «+N» (the hero): each ring that
 * says one keeps an empty arc for it, at the bottom or the top where rings side by side are
 * furthest from the chip, so the chip never sits on a pearl. The tiles write none and keep
 * their pearls evenly spaced.
 */
export function constellation(limits: Limits, labels?: number): Layout {
  const counts = levelCounts(limits),
    working = litCounts(limits, counts);
  const cx = UNIT_W / 2,
    cy = UNIT_H / 2,
    RX = UNIT_W / 2 - 10,
    RY = UNIT_H / 2 - 8,
    ROOT = 10;
  // With no limit at once every chat works: a ring then shows its cap of pearls, all lit, not one for each.
  const all = isUnlimitedLimit(limits.parallel);
  const drawnOf = (n: number, level: number) => Math.min(n, Math.max(all ? 0 : working[level]!, RING_CAPS[level] ?? RING_CAPS[RING_CAPS.length - 1]!));
  // Where each «+N» goes: the bottom of the outermost ring that says one, the top of the next,
  // and so on, so two «+N» are never on rings side by side at the same end.
  const sides = new Map<number, number>();
  for (let level = counts.length - 1, turn = 0; level >= 0; level--)
    if (counts[level]! > drawnOf(counts[level]!, level)) sides.set(level, turn++ % 2 ? -Math.PI / 2 : Math.PI / 2);
  const shapes = counts.map((n, level) => {
    const t = counts.length === 1 ? 0.62 : 0.34 + 0.66 * (level / (counts.length - 1));
    const rx = RX * t,
      ry = RY * t;
    const around = Math.PI * Math.sqrt(2 * (rx * rx + ry * ry));
    const lit = working[level]!;
    const drawn = drawnOf(n, level);
    const side = sides.get(level);
    // Drawn with its «+N» (`labels`, pixels to a unit: the hero), a ring keeps a gap for it, as
    // wide as the chip and a pearl at most: its pearls share the rest of the ring evenly.
    const gap = side === undefined || labels === undefined ? 0 : 2 * Math.asin(Math.min(1, (moreChipWidth(n - drawn) / labels + 11) / (2 * rx)));
    const angles = Array.from({ length: drawn }, (_, j) => {
      const along = ((j + 0.5) / drawn) * (Math.PI * 2 - gap);
      // From the top, clockwise; a gap at the top comes first, one at the bottom is stepped over.
      if (side === -Math.PI / 2) return -Math.PI / 2 + gap / 2 + along;
      return -Math.PI / 2 + along + (gap && along >= Math.PI - gap / 2 ? gap : 0);
    });
    const at = angles.map((a) => [cx + Math.cos(a) * rx, cy + Math.sin(a) * ry] as const);
    let size = Math.min(10, Math.max(6, (around / drawn) * 0.46));
    for (let j = 0; drawn > 1 && j < drawn; j++) size = Math.min(size, 0.8 * distance(at[j]!, at[(j + 1) % drawn]!));
    return { n, rx, ry, lit, drawn, angles, at, size, side };
  });
  shapes.forEach((ring, level) => {
    if (level === 0) ring.size = Math.min(ring.size, 1.8 * nearest(ring.at, [[cx, cy]]) - ROOT);
    else {
      const room = 0.9 * nearest(ring.at, shapes[level - 1]!.at);
      ring.size = Math.min(ring.size, room);
      shapes[level - 1]!.size = Math.min(shapes[level - 1]!.size, room);
    }
  });
  const rings: Ring[] = [],
    pearls = new Map<string, Pearl>();
  let drawnBefore = 1;
  shapes.forEach(({ n, rx, ry, lit, drawn, angles, size, side }, level) => {
    rings.push({ rx, ry, more: n - drawn, chats: n, working: lit, label: side ?? 0 });
    angles.forEach((angle, j) => {
      pearls.set(`${level}:${j}`, {
        key: `${level}:${j}`,
        ring: level,
        index: j,
        parent: level === 0 ? "root" : `${level - 1}:${Math.floor((j * drawnBefore) / drawn)}`,
        angle,
        size,
        lit: all || j < lit,
      });
    });
    drawnBefore = drawn;
  });
  return { cx, cy, root: ROOT, rings, pearls };
}

type Point = readonly [number, number];
const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
/** The least distance between a point of one set and a point of the other. */
function nearest(a: readonly Point[], b: readonly Point[]) {
  let least = Infinity;
  for (const p of a) for (const q of b) least = Math.min(least, distance(p, q));
  return least;
}

/**
 * How wide a ring's «+N» is drawn, in pixels (12 px tabular figures and the chip's padding,
 * orchestra-constellation.css), with a little to spare; and how tall.
 */
export const moreChipWidth = (more: number) => 7.5 * (String(more).length + 1) + 10 + 4;
export const MORE_CHIP_HEIGHT = 16;
/**
 * Pixels to a unit of the hero at its full width (448): the gaps for the «+N» are kept for
 * chips of this size. In a narrower window the chips shrink with the picture (Constellation.tsx).
 */
export const HERO_SCALE = 448 / UNIT_W;

/** The picture in words, for a screen reader and for whoever reads before looking. */
export function constellationWords(limits: Limits) {
  const counts = levelCounts(limits),
    working = litCounts(limits, counts),
    atWork = working.reduce((a, b) => a + b, 0);
  const total = counts.reduce((a, b) => a + b, 0);
  const rings = counts
    .map((n, i) => tPlural("settings.orchestra.words.ring", n, { count: formatNumber(n), level: formatNumber(i + 1) }))
    .join(", ");
  const work = isUnlimitedLimit(limits.parallel)
    ? t("settings.orchestra.words.work.unlimited")
    : atWork === total
      ? total === 1
        ? t("settings.orchestra.words.work.single")
        : t("settings.orchestra.words.work.all")
      : tPlural("settings.orchestra.words.work.some", atWork, { count: formatNumber(atWork) });
  const levels = tPlural("settings.orchestra.words.levels", counts.length, { count: formatNumber(counts.length) });
  // What is unlocked is said, and the rings are only what the picture shows of it.
  const [openDepth, openTotal] = [isUnlimitedLimit(limits.depth), isUnlimitedLimit(limits.total)];
  if (openDepth || openTotal) {
    const unlocked = t(openDepth && openTotal ? "settings.orchestra.words.unlocked.both" : openDepth ? "settings.orchestra.words.unlocked.levels" : "settings.orchestra.words.unlocked.chats");
    return t("settings.orchestra.words.pictureUnlocked", { unlocked, levels, rings, work });
  }
  return t("settings.orchestra.words.picture", { levels, rings, work });
}

// ── The choreography ─────────────────────────────────────────────────────────────────────
/** A spring with a little overshoot (about 6 %), settled at 1. */
const spring = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : 1 - Math.exp(-7 * u) * Math.cos(8 * u));
const ease = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : 1 - Math.pow(1 - u, 3));
const clamp01 = (u: number) => Math.max(0, Math.min(1, u));
const RING_GAP = 70,
  RING_DUR = 360,
  PEARL_SPREAD = 130,
  PEARL_DUR = 380,
  LIGHT_AT = 470,
  LIGHT_SPREAD = 200;
/**
 * How long a change of size plays, in ms; nothing moves after it. The last pearl lights at most
 * `LIGHT_SPREAD` after the first, in 160 ms, and a shrinking change lights 60 ms later.
 */
export const CHANGE_MS = LIGHT_AT + 60 + LIGHT_SPREAD + 160;
/** A time past every stagger: what `frameAt` draws from `CHANGE_MS` on. */
const SETTLED = 1e6;

export interface RingFrame {
  rx: number;
  ry: number;
  /** Scale from the centre, and opacity. */
  s: number;
  o: number;
  more: number;
  /** The «+N»'s opacity: it comes once its ring has settled; and its angle on the ring. */
  moreO: number;
  label: number;
}
export interface PearlFrame {
  x: number;
  y: number;
  s: number;
  o: number;
  /** How lit, 0 to 1. */
  lit: number;
  size: number;
}
export interface Frame {
  rings: RingFrame[];
  pearls: Map<string, PearlFrame>;
  rootS: number;
  cx: number;
  cy: number;
  root: number;
}

/**
 * Where everything is `t` ms into the change from `a` to `b` (`a` null: the first entrance).
 * Growing, new rings open outward one after the other and the new pearls are born from their
 * mother and travel out along their ring; the old lit ones dim at once and the new ones light
 * last, one after the other. Shrinking, what stays waits for the outer rings to gather first.
 * From `CHANGE_MS` on, it is `b` exactly (the stagger of a deep entrance is cut short there).
 */
export function frameAt(a: Layout | null, b: Layout, t: number): Frame {
  // At the end time and after, the final picture whatever the size: an entrance of six levels
  // staggers its last pearls past it, and the last frame drawn must be the picture at rest.
  if (t >= CHANGE_MS) t = SETTLED;
  const grow = !a || b.rings.length >= a.rings.length;
  const T0 = grow ? 0 : 200,
    LIT = grow ? LIGHT_AT : LIGHT_AT + 60;
  const ts = Math.max(0, t - T0);
  const rings: RingFrame[] = [];
  const nA = a?.rings.length ?? 0,
    n = Math.max(nA, b.rings.length);
  for (let l = 0; l < n; l++) {
    const ra = a?.rings[l],
      rb = b.rings[l];
    if (ra && rb) {
      const p = spring(clamp01(ts / RING_DUR));
      rings.push({ rx: ra.rx + (rb.rx - ra.rx) * p, ry: ra.ry + (rb.ry - ra.ry) * p, s: 1, o: 1, more: rb.more, moreO: clamp01((t - LIT) / 200), label: rb.label });
    } else if (rb) {
      const d = (l - nA) * RING_GAP,
        p = spring(clamp01((t - d) / RING_DUR));
      rings.push({ rx: rb.rx, ry: rb.ry, s: p, o: clamp01((t - d) / 120), more: rb.more, moreO: clamp01((t - LIGHT_AT) / 200), label: rb.label });
    } else if (ra) {
      const d = (nA - 1 - l) * RING_GAP * 0.6 + 40,
        u = ease(clamp01((t - d) / 240));
      rings.push({ rx: ra.rx, ry: ra.ry, s: 1 - u, o: 1 - u, more: ra.more, moreO: 1 - clamp01(t / 120), label: ra.label });
    }
  }
  const pearls = new Map<string, PearlFrame>();
  const at = (L: Layout, p: Pearl, scale = 1) => ({ x: L.cx + Math.cos(p.angle) * L.rings[p.ring]!.rx * scale, y: L.cy + Math.sin(p.angle) * L.rings[p.ring]!.ry * scale });
  const lighting = [...b.pearls.values()].filter((p) => p.lit),
    step = lighting.length ? Math.min(45, LIGHT_SPREAD / lighting.length) : 0;
  const litAt = new Map(lighting.map((p, i) => [p.key, LIT + i * step]));
  const perRing = new Map<number, number>();
  for (const p of b.pearls.values()) perRing.set(p.ring, (perRing.get(p.ring) ?? 0) + 1);
  for (const pb of b.pearls.values()) {
    const pa = a?.pearls.get(pb.key),
      lit = litAt.has(pb.key) ? clamp01((t - litAt.get(pb.key)!) / 160) : 0;
    const wasLit = pa?.lit ? 1 - clamp01(t / 120) : 0;
    if (pa && a) {
      // It stays: it glides along its ring to its new place (angle eased, radius sprung).
      const pr = spring(clamp01(ts / PEARL_DUR)),
        pAng = ease(clamp01(ts / PEARL_DUR));
      const ang = pa.angle + (pb.angle - pa.angle) * pAng;
      const ra = a.rings[pb.ring]!,
        rb = b.rings[pb.ring]!;
      const rx = ra.rx + (rb.rx - ra.rx) * pr,
        ry = ra.ry + (rb.ry - ra.ry) * pr;
      pearls.set(pb.key, { x: b.cx + Math.cos(ang) * rx, y: b.cy + Math.sin(ang) * ry, s: 1, o: 1, lit: Math.max(wasLit, lit), size: pa.size + (pb.size - pa.size) * pAng });
    } else {
      // It is born from its mother and travels out to its ring, and along it to its place.
      const d = T0 + Math.max(0, pb.ring - nA) * RING_GAP + 60 + (grow ? (pb.index / Math.max(1, perRing.get(pb.ring)!)) * PEARL_SPREAD : 0);
      const u = clamp01((t - d) / PEARL_DUR),
        pr = spring(u),
        pAng = ease(u);
      const mother = pb.parent === "root" ? null : b.pearls.get(pb.parent)!;
      const from = mother ? { ...at(b, mother, rings[mother.ring]?.s ?? 1), angle: mother.angle } : { x: b.cx, y: b.cy, angle: pb.angle };
      const ang = from.angle + (pb.angle - from.angle) * pAng;
      const R = b.rings[pb.ring]!,
        r0 = mother ? Math.hypot((from.x - b.cx) / R.rx, (from.y - b.cy) / R.ry) : 0,
        r = r0 + (1 - r0) * pr;
      pearls.set(pb.key, { x: b.cx + Math.cos(ang) * R.rx * r, y: b.cy + Math.sin(ang) * R.ry * r, s: 0.25 + 0.75 * ease(u * 1.6), o: clamp01(u * 3), lit, size: pb.size });
    }
  }
  if (a) {
    const aRing = new Map<number, number>();
    for (const p of a.pearls.values()) aRing.set(p.ring, (aRing.get(p.ring) ?? 0) + 1);
    for (const pa of a.pearls.values()) {
      if (b.pearls.has(pa.key)) continue;
      // It goes back into its mother, the outermost and the last first.
      const d = (a.rings.length - 1 - pa.ring) * RING_GAP * 0.6 + (1 - pa.index / Math.max(1, aRing.get(pa.ring)!)) * 60,
        u = ease(clamp01((t - d) / 220));
      const mother = a.pearls.get(pa.parent),
        from = at(a, pa),
        to = mother ? at(a, mother) : { x: a.cx, y: a.cy };
      pearls.set(pa.key, { x: from.x + (to.x - from.x) * u, y: from.y + (to.y - from.y) * u, s: 1 - 0.7 * u, o: 1 - u, lit: pa.lit ? 1 - clamp01(t / 120) : 0, size: pa.size });
    }
  }
  return { rings, pearls, rootS: a ? 1 : spring(clamp01(t / 300)), cx: b.cx, cy: b.cy, root: b.root };
}
