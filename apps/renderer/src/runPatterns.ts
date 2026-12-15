/* The sidebar's run indicator: nine dots in a 3×3 square lit by a pattern from
   the "Selezione · 31" board (canvas c900d2ed), all of them but the last, Vortice,
   whose dots leave the grid. A run takes a pattern that no other running chat is
   showing, keeps it until it ends and starts from the top of its cycle. Patterns
   are functions of time, so one shared animation frame paints every spinner.

   A pattern's f({ t, p, i, c, r, x, y }) gets the seconds since the run's spinner
   appeared, the cycle progress, the dot index (row * 3 + column), its column and
   row, and its centred coordinates. It returns a brightness 0..1, or { o } for a
   raw opacity, or { b, s } for a brightness and a scale. */

const LO = 0.17,
  TAU = Math.PI * 2;
const fr = (x: number) => x - Math.floor(x);
const cl = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const sm = (x: number) => {
  x = cl(x);
  return x * x * (3 - 2 * x);
};
const tri = (u: number) => 1 - Math.abs(2 * fr(u) - 1);
const hash = (n: number) => fr(Math.sin(n * 12.9898 + 78.233) * 43758.5453);
const lin = (d: number, w: number) => Math.max(0, 1 - d / w);
const circ = (a: number, b: number, n: number) => {
  const d = Math.abs(a - b) % n;
  return Math.min(d, n - d);
};
// The old sidebar keyframes (0.17 → 1 at 35% → 0.22 at 70%) as brightness 0..1.
const kf = (x: number) => {
  x = fr(x);
  return x < 0.35
    ? x / 0.35
    : x < 0.7
      ? 1 - ((x - 0.35) / 0.35) * 0.94
      : 0.06 * (1 - (x - 0.7) / 0.3);
};
const tail = (x: number, a: number, w: number) =>
  x < a ? x / a : Math.max(0, 1 - (x - a) / w);
const seq = (order: number[], p: number, i: number, w = 0.35) => {
  const k = order.indexOf(i);
  return k < 0 ? 0 : tail(fr(p - k / order.length), 0.03, w);
};

const ORIG = [3, 6, 7, 8, 5, 2, 1, 0]; // the old indicator's ring
const RING = [0, 1, 2, 5, 8, 7, 6, 3]; // clockwise from the top left
const RT = [1, 2, 5, 8, 7, 6, 3, 0]; // clockwise from the top
const TET = [6, 8, 7, 3, 5, 4, 1, 0, 2];
// prettier-ignore
const SHAPES = ["000010000", "010111010", "101010101", "111111111", "111101111", "101000101", "010101010"];

type Dot = number | { o?: number; b?: number; s?: number };
export type RunPattern = {
  id: number;
  name: string;
  dur: number;
  f: (dot: { t: number; p: number; i: number; c: number; r: number; x: number; y: number }) => Dot;
};

// prettier-ignore
export const RUN_PATTERNS: readonly RunPattern[] = [
  { id: 1, name: "Attuale", dur: 1.05,
    f: ({ t, i }) => { const k = ORIG.indexOf(i); return k < 0 ? { o: 0 } : kf((t + k * 0.13) / 1.05); } },
  { id: 2, name: "Orbita e nucleo", dur: 1.05,
    f: ({ t, p, i }) => { const k = ORIG.indexOf(i); return k < 0 ? 0.25 + 0.6 * (0.5 - 0.5 * Math.cos(TAU * p)) : kf((t + k * 0.13) / 1.05); } },
  { id: 3, name: "Doppia cometa", dur: 1.2,
    f: ({ p, i }) => { const k = RING.indexOf(i); if (k < 0) return 0; const d = fr((p * 8 - k) / 4) * 4; return d > 3.6 ? (d - 3.6) / 0.4 : lin(d, 2.4) ** 1.4; } },
  { id: 4, name: "Cometa lunga", dur: 1.5,
    f: ({ p, i }) => { const k = RING.indexOf(i); if (k < 0) return 0; const d = fr((p * 8 - k) / 8) * 8; return d > 7.6 ? (d - 7.6) / 0.4 : lin(d, 6.5) ** 1.8; } },
  { id: 5, name: "Lettura", dur: 1.8,
    f: ({ p, i }) => seq([0, 1, 2, 3, 4, 5, 6, 7, 8], p, i, 0.3) },
  { id: 6, name: "Serpente", dur: 1.6,
    f: ({ p, i }) => seq([0, 1, 2, 5, 4, 3, 6, 7, 8], p, i, 0.32) },
  { id: 7, name: "Spirale", dur: 2.2,
    f: ({ p, i }) => { const k = [0, 1, 2, 5, 8, 7, 6, 3, 4].indexOf(i); const s = 8 * (0.5 - 0.5 * Math.cos(TAU * p)); return lin(Math.abs(k - s), 1.6) ** 1.2; } },
  { id: 8, name: "Diagonale", dur: 1.2,
    f: ({ p, c, r }) => kf(p - (c + r) * 0.11) },
  { id: 9, name: "Righe", dur: 1.0,
    f: ({ p, r }) => kf(p - r * 0.17) },
  { id: 10, name: "Scanner", dur: 1.4,
    f: ({ p, c }) => { const X = 2 * (0.5 - 0.5 * Math.cos(TAU * p)); return lin(Math.abs(c - X), 1.1) ** 1.3; } },
  { id: 11, name: "Onda", dur: 1.3,
    f: ({ p, x, y }) => kf(p - (Math.abs(x) + Math.abs(y)) * 0.15) },
  { id: 12, name: "Implosione", dur: 1.3,
    f: ({ p, x, y }) => kf(p - (2 - Math.abs(x) - Math.abs(y)) * 0.15) },
  { id: 13, name: "Croce e X", dur: 1.6,
    f: ({ p, i, x, y }) => { if (i === 4) return 1; const s = sm(0.5 + 1.3 * Math.cos(TAU * p)); return x === 0 || y === 0 ? s : 1 - s; } },
  { id: 14, name: "Scacchiera", dur: 1.1,
    f: ({ p, c, r }) => { const s = sm(0.5 + 1.4 * Math.cos(TAU * p)); return (c + r) % 2 ? s : 1 - s; } },
  { id: 15, name: "Respiro", dur: 2.6,
    f: ({ p, x, y }) => { const e = 0.5 - 0.5 * Math.cos(TAU * (p - (Math.abs(x) + Math.abs(y)) * 0.035)); return { b: e ** 1.3, s: 0.72 + 0.36 * e }; } },
  { id: 16, name: "Scintille", dur: 1,
    f: ({ t, i }) => { const P = 0.75 + hash(i) * 0.9, o = hash(i + 17); return Math.max(0, Math.sin(TAU * (t / P + o))) ** 5; } },
  { id: 17, name: "Pioggia", dur: 1,
    f: ({ t, c, r }) => { const P = [0.95, 1.3, 1.1][c]!, o = [0, 0.45, 0.7][c]!; const d = fr(t / P + o) * 4.2 - 0.9 - r; return d >= 0 ? lin(d, 1.7) : lin(-d, 0.45); } },
  { id: 18, name: "Equalizzatore", dur: 1,
    f: ({ t, c, r }) => { const h = 0.3 + 2.7 * (0.5 + 0.5 * Math.sin((TAU * t) / [0.9, 0.7, 1.1][c]! + c * 2.1)) * (0.65 + 0.35 * Math.sin((TAU * t) / [1.7, 1.3, 2.1][c]! + c)); return cl(h - (2 - r)); } },
  { id: 19, name: "Riempimento", dur: 3.0,
    f: ({ p, i }) => { const k = [4, 0, 8, 2, 6, 1, 7, 3, 5].indexOf(i); return sm((p - 0.02 - (k / 9) * 0.42) / 0.04) * (1 - sm((p - 0.55 - (k / 9) * 0.4) / 0.06)); } },
  { id: 20, name: "Lancetta", dur: 2.4,
    f: ({ p, i }) => { if (i === 4) return 1; const u = p * 8, s = Math.floor(u) + sm((fr(u) - 0.72) / 0.28); return lin(circ(RT.indexOf(i), s, 8), 1); } },
  { id: 21, name: "Elica", dur: 1.6,
    f: ({ p, i, x, y }) => { if (i === 4) return 1; const u = p * 4, th = (Math.floor(u) + sm((fr(u) - 0.45) / 0.55)) * (Math.PI / 4); let d = Math.abs((Math.atan2(y, x) - th) % Math.PI); d = Math.min(d, Math.PI - d); return lin(d, Math.PI / 4); } },
  { id: 23, name: "Tetris", dur: 3.4,
    f: ({ p, i, c, r }) => {
      const L = 0.75 / 9;
      if (p >= 0.75) { const q = (p - 0.75) / 0.25; return q < 0.45 ? (Math.floor(q * 8) % 2 ? 0.3 : 1) : 1 - sm((q - 0.45) / 0.5); }
      const j = Math.floor(p / L);
      if (TET.indexOf(i) < j) return 1;
      const T = TET[j]!;
      if (c !== T % 3) return 0;
      const u = fr(p / L), y = -1 + (((T / 3) | 0) + 1) * Math.min(1, u * u * 1.15);
      return lin(Math.abs(r - y), 0.65);
    } },
  { id: 24, name: "Rimbalzo", dur: 1,
    f: ({ t, c, r }) => lin(Math.hypot(c - tri(t / 1.35) * 2, r - tri(t / 0.95) * 2), 1.05) ** 1.4 },
  { id: 25, name: "Radar", dur: 1.8,
    f: ({ t, p, i, x, y }) => {
      if (i === 4) return 0.7;
      const d = fr(p - fr(Math.atan2(x, -y) / TAU));
      const b = lin(d, 0.42) ** 1.5;
      return i === [2, 6, 8, 0, 5, 1][Math.floor(t / 1.8) % 6] ? Math.max(b, lin(d, 0.95)) : b;
    } },
  { id: 26, name: "Marea", dur: 1.8,
    f: ({ p, c, r }) => { const Y = -1.3 + 5 * p - c * 0.32; return Math.exp(-((r - Y) ** 2) / (2 * 0.42 * 0.42)); } },
  { id: 27, name: "Forme", dur: 4.2,
    f: ({ p, i }) => { const s = p * SHAPES.length, a = Math.floor(s), m = sm((fr(s) - 0.62) / 0.38); return +SHAPES[a]![i]! * (1 - m) + +SHAPES[(a + 1) % SHAPES.length]![i]! * m; } },
  { id: 28, name: "Angoli e lati", dur: 1.6,
    f: ({ p, i }) => seq([0, 2, 8, 6, 1, 5, 7, 3], p, i, 0.24) },
  { id: 29, name: "Sinusoide", dur: 1.3,
    f: ({ p, c, r }) => lin(Math.abs(r - (1 + Math.sin(TAU * (p + c * 0.17)) * 1.05)), 0.8) },
  { id: 30, name: "Livello", dur: 2.6,
    f: ({ p, r }) => { const lv = p < 0.45 ? 3 * sm(p / 0.45) : p < 0.55 ? 3 : 3 - 3 * sm((p - 0.55) / 0.45); return cl(lv - (2 - r)); } },
  { id: 32, name: "Lucciole", dur: 1,
    f: ({ t, c, r }) => {
      const g = (X: number, Y: number) => Math.exp(-((c - X) ** 2 + (r - Y) ** 2) / 0.45);
      return cl(g(1 + Math.cos((TAU * t) / 1.7) * 1.1, 1 + Math.sin((TAU * t) / 1.15) * 1.1) + g(1 + Math.cos((TAU * t) / 1.3 + 2) * 1.1, 1 + Math.sin((TAU * t) / 1.9 + 1) * 1.1));
    } },
];

export type RunSlot = { pattern: RunPattern; start: number };
const slots = new Map<string, RunSlot>();

/** The run's pattern, picked the first time its spinner shows, at random among
 * those no running chat is showing (the least used once all thirty are taken). */
export function runSlot(runId: string): RunSlot {
  let slot = slots.get(runId);
  if (slot) return slot;
  const uses = new Map<RunPattern, number>();
  for (const s of slots.values()) uses.set(s.pattern, (uses.get(s.pattern) ?? 0) + 1);
  const least = Math.min(...RUN_PATTERNS.map((p) => uses.get(p) ?? 0));
  const free = RUN_PATTERNS.filter((p) => (uses.get(p) ?? 0) === least);
  slot = { pattern: free[Math.floor(Math.random() * free.length)]!, start: performance.now() };
  slots.set(runId, slot);
  return slot;
}

/** Frees the patterns of the runs that have ended. A run waiting for approval
 * still has its id, so it finds its own spinner again afterwards. */
export function keepRunSlots(conversations: readonly { runId: string | null }[]) {
  const running = new Set(conversations.map((c) => c.runId));
  for (const id of slots.keys()) if (!running.has(id)) slots.delete(id);
}

type Painted = { dots: HTMLElement[]; slot: RunSlot; opacity: string[]; transform: string[] };
const painted = new Set<Painted>();
let frame = 0;

/** Animates a spinner's nine dots until the returned cleanup. With reduced
 * motion nothing moves and the stylesheet's still frame shows. */
export function paintRun(el: HTMLElement, slot: RunSlot) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return () => {};
  const item: Painted = { dots: [...el.children] as HTMLElement[], slot, opacity: [], transform: [] };
  painted.add(item);
  paint(item, performance.now());
  if (!frame) frame = requestAnimationFrame(tick);
  return () => {
    painted.delete(item);
    if (!painted.size && frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };
}

function tick(now: number) {
  for (const item of painted) paint(item, now);
  frame = painted.size ? requestAnimationFrame(tick) : 0;
}

function paint(item: Painted, now: number) {
  const { pattern, start } = item.slot;
  const t = Math.max(0, now - start) / 1000,
    p = fr(t / pattern.dur);
  for (let i = 0; i < 9; i++) {
    const dot = item.dots[i];
    if (!dot) continue;
    const c = i % 3,
      r = (i / 3) | 0,
      v = pattern.f({ t, p, i, c, r, x: c - 1, y: r - 1 });
    const o = typeof v === "number" ? LO + (1 - LO) * cl(v) : (v.o ?? LO + (1 - LO) * cl(v.b ?? 0)),
      s = typeof v === "number" ? 1 : (v.s ?? 1);
    // Only what changed is written: most dots of most patterns rest between beats.
    const opacity = cl(o).toFixed(3),
      transform = s === 1 ? "" : `scale(${Math.max(0, s).toFixed(3)})`;
    if (item.opacity[i] !== opacity) dot.style.opacity = item.opacity[i] = opacity;
    if (item.transform[i] !== transform) dot.style.transform = item.transform[i] = transform;
  }
}
