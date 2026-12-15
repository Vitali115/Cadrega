import { describe, expect, it } from "vitest";
import { ORCHESTRA_SIZES, isUnlimitedOrchestra } from "@cadrega/contracts";
import { CHANGE_MS, HERO_SCALE, MORE_CHIP_HEIGHT, RING_CAPS, UNIT_H, UNIT_W, constellation, constellationWords, frameAt, levelCounts, litCounts, moreChipWidth, type Limits } from "./constellationLayout";

// The four sizes that are numbers; «Senza limiti» has none to draw, and its own cases below.
const SIZES = Object.values(ORCHESTRA_SIZES).filter((size) => !isUnlimitedOrchestra(size));
const HAND = { parallel: 6, depth: 3, total: 40 };
/** Every size, the hand-set one of the pictures, the widest and narrowest numbers by hand. */
const CASES: Limits[] = [
  ...SIZES,
  HAND,
  { parallel: 32, depth: 6, total: 500 },
  { parallel: 32, depth: 1, total: 500 },
  { parallel: 1, depth: 6, total: 6 },
  { parallel: 4, depth: 4, total: 1 },
  { parallel: 1, depth: 1, total: 1 },
];
const lit = (limits: Limits) => [...constellation(limits).pearls.values()].filter((p) => p.lit);

describe("the Costellazione never lies", () => {
  it("draws a ring per level, the depth exactly, while the tree has the chats for it", () => {
    for (const limits of CASES) expect(constellation(limits).rings).toHaveLength(Math.min(limits.depth, limits.total));
    expect(levelCounts(ORCHESTRA_SIZES.light)).toEqual([8]);
    expect(levelCounts(ORCHESTRA_SIZES.recommended)).toEqual([4, 20]);
    expect(levelCounts(ORCHESTRA_SIZES.large)).toEqual([4, 12, 48]);
    expect(levelCounts(ORCHESTRA_SIZES.max)).toEqual([4, 12, 36, 148]);
  });

  it("holds `total` chats: on every ring the pearls drawn and its «+N» are its chats, and they add up", () => {
    for (const limits of CASES) {
      const c = constellation(limits);
      const counts = levelCounts(limits);
      expect(counts.reduce((a, b) => a + b, 0)).toBe(limits.total);
      c.rings.forEach((ring, level) => {
        const drawn = [...c.pearls.values()].filter((p) => p.ring === level).length;
        expect(ring.chats).toBe(counts[level]);
        expect(drawn + ring.more).toBe(ring.chats);
        expect(ring.more).toBeGreaterThanOrEqual(0);
      });
    }
  });

  it("lights a pearl for every chat at work at once, `parallel` of them while the tree has the chats", () => {
    for (const limits of CASES) {
      expect(lit(limits)).toHaveLength(Math.min(limits.parallel, limits.total));
      const c = constellation(limits);
      // Ring by ring, the lit ones are the level's chats at work, the places taken from the top.
      c.rings.forEach((ring, level) => {
        expect([...c.pearls.values()].filter((p) => p.ring === level && p.lit)).toHaveLength(ring.working);
      });
      expect(c.rings.map((r) => r.working)).toEqual(litCounts(limits));
    }
    expect(litCounts(ORCHESTRA_SIZES.max)).toEqual([4, 12, 0, 0]);
  });

  it("shows few pearls on a ring, its cap, unless more of its chats work than the cap", () => {
    for (const limits of CASES) {
      const c = constellation(limits);
      c.rings.forEach((ring, level) => {
        const drawn = ring.chats - ring.more;
        expect(drawn).toBeLessThanOrEqual(Math.max(RING_CAPS[level]!, ring.working));
        // A ring hides chats only where it is at its cap: then it is dotted and says «+N».
        if (ring.more > 0) expect(drawn).toBe(Math.max(RING_CAPS[level]!, ring.working));
      });
    }
    // Max: «+24» on the third ring, «+134» on the fourth; Light and Recommended's first ring show all.
    expect(constellation(ORCHESTRA_SIZES.max).rings.map((r) => r.more)).toEqual([0, 0, 24, 134]);
    expect(constellation(ORCHESTRA_SIZES.light).rings.map((r) => r.more)).toEqual([0]);
  });

  it("is born from its mother: every pearl's parent is a pearl of the ring inside, the first ring's the root", () => {
    for (const limits of CASES) {
      const c = constellation(limits);
      for (const p of c.pearls.values()) {
        if (p.ring === 0) expect(p.parent).toBe("root");
        else expect(c.pearls.get(p.parent)?.ring).toBe(p.ring - 1);
      }
    }
  });

  it("says the same in words", () => {
    expect(constellationWords(ORCHESTRA_SIZES.recommended)).toBe(
      "La tua chat al centro; 2 livelli: 4 chat nel 1° livello, 20 chat nel 2° livello. 4 lavorano insieme, le altre aspettano un posto.",
    );
    expect(constellationWords(ORCHESTRA_SIZES.light)).toBe("La tua chat al centro; un livello: 8 chat nel 1° livello. 2 lavorano insieme, le altre aspettano un posto.");
    expect(constellationWords({ parallel: 1, depth: 2, total: 5 })).toContain("Ne lavora una alla volta");
    expect(constellationWords({ parallel: 8, depth: 1, total: 3 })).toContain("Lavorano tutte insieme.");
    expect(constellationWords({ parallel: 4, depth: 4, total: 1 })).toBe("La tua chat al centro; un livello: 1 chat nel 1° livello. Lavora subito.");
  });

  it("plays a change and ends on the picture of the new numbers", () => {
    const from = constellation(ORCHESTRA_SIZES.light),
      to = constellation(ORCHESTRA_SIZES.max);
    const end = frameAt(from, to, CHANGE_MS);
    expect(end.rings).toHaveLength(4);
    for (const r of end.rings) expect(r.s).toBeCloseTo(1, 2);
    const shown = [...end.pearls.values()].filter((p) => p.o > 0.5);
    expect(shown).toHaveLength(to.pearls.size);
    expect(shown.filter((p) => p.lit > 0.5)).toHaveLength(16);
    // The reverse ends on Light: one ring, eight pearls, two lit.
    const back = frameAt(to, from, CHANGE_MS);
    expect(back.rings.filter((r) => r.o > 0.5)).toHaveLength(1);
    expect([...back.pearls.values()].filter((p) => p.o > 0.5)).toHaveLength(8);
    expect([...back.pearls.values()].filter((p) => p.o > 0.5 && p.lit > 0.5)).toHaveLength(2);
  });
});

describe("the change's end", () => {
  it("is still at CHANGE_MS whatever the change: nothing would move a frame later", () => {
    const all = [...SIZES, HAND, { parallel: 32, depth: 6, total: 500 }];
    for (const from of all)
      for (const to of all) {
        const a = constellation(from),
          b = constellation(to);
        expect(frameAt(a, b, CHANGE_MS)).toEqual(frameAt(a, b, CHANGE_MS + 500));
      }
    expect(frameAt(null, constellation(ORCHESTRA_SIZES.max), CHANGE_MS)).toEqual(frameAt(null, constellation(ORCHESTRA_SIZES.max), CHANGE_MS + 500));
  });
});

describe("the «+N» of a ring", () => {
  // The hero keeps its gaps for chips at its full width; narrower, the chips shrink with it.
  for (const k of [HERO_SCALE])
    it(`never sits on a pearl, the person's chat or another «+N», nor leaves the picture (${k} px a unit)`, () => {
      let chips = 0;
      for (let depth = 1; depth <= 6; depth++)
        for (let total = 1; total <= 500; total += total < 40 ? 1 : 9)
          for (const parallel of [1, 4, 8, 16, 32]) {
            const limits = { parallel, depth, total };
            const c = constellation(limits, k);
            const boxes = c.rings.flatMap((r, level) => {
              if (!r.more) return [];
              const w = moreChipWidth(r.more) / k, h = MORE_CHIP_HEIGHT / k;
              const x = c.cx + Math.cos(r.label) * r.rx, y = c.cy + Math.sin(r.label) * r.ry;
              return [{ level, x0: x - w / 2, x1: x + w / 2, y0: y - h / 2, y1: y + h / 2 }];
            });
            // The hero draws pearls at 0.78 of their size, the person's chat at 0.8.
            const round = [{ x: c.cx, y: c.cy, r: (c.root * 0.8) / 2 }, ...[...c.pearls.values()].map((p) => ({ x: c.cx + Math.cos(p.angle) * c.rings[p.ring]!.rx, y: c.cy + Math.sin(p.angle) * c.rings[p.ring]!.ry, r: (p.size * 0.78) / 2 }))];
            for (const b of boxes) {
              chips++;
              const where = `${JSON.stringify(limits)} ring ${b.level}`;
              expect(b.x0 >= 0 && b.x1 <= UNIT_W && b.y0 >= 0 && b.y1 <= UNIT_H, `${where} inside`).toBe(true);
              for (const p of round) {
                const dx = Math.max(b.x0 - p.x, 0, p.x - b.x1), dy = Math.max(b.y0 - p.y, 0, p.y - b.y1);
                if (Math.hypot(dx, dy) <= p.r) throw new Error(`${where} on a pearl`);
              }
              for (const o of boxes) if (o !== b && o.x0 < b.x1 && b.x0 < o.x1 && o.y0 < b.y1 && b.y0 < o.y1) throw new Error(`${where} on another «+N»`);
            }
          }
      expect(chips).toBeGreaterThan(3000);
    });

  it("goes to the bottom of the outermost ring that says one, the top of the next, and so on", () => {
    const max = constellation(ORCHESTRA_SIZES.max, 2.8);
    expect(max.rings.map((r) => (r.more ? (Math.sin(r.label) > 0 ? "bottom" : "top") : "-"))).toEqual(["-", "-", "top", "bottom"]);
    const deep = constellation({ parallel: 32, depth: 6, total: 500 }, 2.8);
    expect(deep.rings.map((r) => (r.more ? (Math.sin(r.label) > 0 ? "bottom" : "top") : "-"))).toEqual(["-", "-", "top", "bottom", "top", "bottom"]);
  });

  it("leaves the tiles, which write none, evenly spaced from the top as before", () => {
    const tile = constellation(ORCHESTRA_SIZES.max);
    for (const p of tile.pearls.values()) {
      const drawn = tile.rings[p.ring]!.chats - tile.rings[p.ring]!.more;
      expect(p.angle).toBeCloseTo(-Math.PI / 2 + ((p.index + 0.5) / drawn) * Math.PI * 2, 9);
    }
  });
});

describe("pearls at rest", () => {
  it("never touch each other nor the person's chat, at the tiles' scale (the hero draws them smaller)", () => {
    let pairs = 0;
    for (let depth = 1; depth <= 6; depth++)
      for (let total = 1; total <= 500; total += total < 40 ? 1 : 7)
        for (const parallel of [1, 3, 8, 16, 24, 32]) {
          for (const c of [constellation({ parallel, depth, total }), constellation({ parallel, depth, total }, 2.8)]) {
          const all = [{ x: c.cx, y: c.cy, size: c.root }, ...[...c.pearls.values()].map((p) => ({ x: c.cx + Math.cos(p.angle) * c.rings[p.ring]!.rx, y: c.cy + Math.sin(p.angle) * c.rings[p.ring]!.ry, size: p.size }))];
          for (let i = 0; i < all.length; i++)
            for (let j = i + 1; j < all.length; j++) {
              const a = all[i]!, b = all[j]!;
              pairs++;
              if (Math.hypot(a.x - b.x, a.y - b.y) <= (a.size + b.size) / 2) throw new Error(`${JSON.stringify({ parallel, depth, total })} ${i} ${j}`);
            }
          }
        }
    expect(pairs).toBeGreaterThan(1_000_000);
  });

  it("keep the presets' look: only Max's two outer rings, which touched in the tiles, are smaller", () => {
    const sizes = (l: Limits) => constellation(l).rings.map((_, ring) => +[...constellation(l).pearls.values()].find((p) => p.ring === ring)!.size.toFixed(2));
    expect(sizes(ORCHESTRA_SIZES.light)).toEqual([10]);
    expect(sizes(ORCHESTRA_SIZES.recommended)).toEqual([10, 10]);
    expect(sizes(ORCHESTRA_SIZES.large)).toEqual([10, 10, 10]);
    expect(sizes(ORCHESTRA_SIZES.max)).toEqual([10, 7.79, 8.47, 8.47]);
  });
});

describe("a number the person unlocked", () => {
  const MAX = ORCHESTRA_SIZES.max;
  const every: Limits[] = [];
  for (const parallel of [0, 1, 6, 32]) for (const depth of [0, 1, 3, 6]) for (const total of [0, 1, 5, 40, 500]) every.push({ parallel, depth, total });
  const open = every.filter((l) => !l.parallel || !l.depth || !l.total);

  it("is never drawn as nothing: no chats or no levels at most is Max's tree, never a lone pearl nor a division by zero", () => {
    expect(levelCounts(ORCHESTRA_SIZES.unlimited)).toEqual(levelCounts(MAX));
    expect(levelCounts({ parallel: 4, depth: 2, total: 0 })).toEqual(levelCounts({ parallel: 4, depth: 2, total: MAX.total }));
    expect(levelCounts({ parallel: 4, depth: 0, total: 40 })).toEqual(levelCounts({ parallel: 4, depth: MAX.depth, total: 40 }));
    // Levels without a limit still cannot be more than the chats there are.
    expect(levelCounts({ parallel: 4, depth: 0, total: 2 })).toEqual([1, 1]);
    for (const limits of open) {
      const c = constellation(limits),
        hero = constellation(limits, HERO_SCALE);
      for (const layout of [c, hero]) {
        expect(layout.rings.length).toBeGreaterThan(0);
        expect(layout.pearls.size).toBeGreaterThan(0);
        for (const ring of layout.rings) for (const value of Object.values(ring)) expect(Number.isFinite(value), JSON.stringify(limits)).toBe(true);
        for (const pearl of layout.pearls.values()) {
          expect(Number.isFinite(pearl.angle) && Number.isFinite(pearl.size) && pearl.size > 0, JSON.stringify(limits)).toBe(true);
          if (pearl.ring) expect(layout.pearls.get(pearl.parent)?.ring).toBe(pearl.ring - 1);
        }
        layout.rings.forEach((ring, level) => {
          const drawn = [...layout.pearls.values()].filter((p) => p.ring === level).length;
          expect(drawn + ring.more).toBe(ring.chats);
          expect(ring.more).toBeGreaterThanOrEqual(0);
        });
      }
      // And its change settles like any other.
      expect(frameAt(constellation(MAX), c, CHANGE_MS)).toEqual(frameAt(constellation(MAX), c, CHANGE_MS + 500));
    }
  });

  it("lights every pearl shown when nothing limits the chats at work at once, a ring's cap of them at most", () => {
    expect(litCounts({ parallel: 0, depth: 2, total: 24 })).toEqual([4, 20]);
    const c = constellation({ parallel: 0, depth: 2, total: 24 });
    expect([...c.pearls.values()].every((p) => p.lit)).toBe(true);
    expect(c.rings.map((r) => r.chats - r.more)).toEqual([4, RING_CAPS[1]]);
    expect(c.rings.map((r) => r.working)).toEqual([4, 20]);
    // A finite limit beside an unlocked total lights that many, as ever.
    expect(lit({ parallel: 6, depth: 0, total: 0 })).toHaveLength(6);
  });

  it("is said in words, where the picture cannot", () => {
    expect(constellationWords({ parallel: 0, depth: 2, total: 24 })).toBe(
      "La tua chat al centro; 2 livelli: 4 chat nel 1° livello, 20 chat nel 2° livello. Lavorano tutte insieme, senza limite.",
    );
    expect(constellationWords({ parallel: 6, depth: 0, total: 40 })).toBe(
      "La tua chat al centro; livelli senza limite: il disegno ne mostra 4 livelli, 2 chat nel 1° livello, 4 chat nel 2° livello, 8 chat nel 3° livello, 26 chat nel 4° livello. 6 lavorano insieme, le altre aspettano un posto.",
    );
    expect(constellationWords({ parallel: 6, depth: 3, total: 0 })).toContain("chat senza limite: il disegno ne mostra 3 livelli, ");
    expect(constellationWords(ORCHESTRA_SIZES.unlimited)).toBe(
      "La tua chat al centro; livelli e chat senza limite: il disegno ne mostra 4 livelli, 4 chat nel 1° livello, 12 chat nel 2° livello, 36 chat nel 3° livello, 148 chat nel 4° livello. Lavorano tutte insieme, senza limite.",
    );
    for (const limits of open) expect(constellationWords(limits)).not.toMatch(/NaN|Infinity|\b0 chat|\b0 livelli/);
  });
});
