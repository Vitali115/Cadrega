/*
 * Vettori, rotazioni, curve e caso deterministico del motore a cubo.
 * Coordinate del corpo: x a destra, y in alto, z verso chi guarda.
 */

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
/** Matrice 3×3 per righe. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

export const DEG = Math.PI / 180;

export const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

export const ease = {
  inCubic: (t: number) => t * t * t,
  outCubic: (t: number) => 1 - (1 - t) ** 3,
  inOutCubic: (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
  inOutSine: (t: number) => -(Math.cos(Math.PI * t) - 1) / 2,
  /** Arriva con un piccolo rimbalzo oltre la meta. */
  outBack: (t: number) => {
    const c = 1.6;
    return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2;
  },
};

/** Un impulso che sale in fretta e si spegne oscillando: gli atterraggi e i tocchi. */
export function damped(dt: number, amplitude: number, decay: number, frequency: number) {
  if (dt < 0) return 0;
  return amplitude * Math.exp(-decay * dt) * Math.cos(frequency * dt);
}

/** Campana breve centrata in `at`: i tocchi dei tasti. */
export const pulse = (dt: number, at: number, width: number) => Math.exp(-(((dt - at) / width) ** 2));

// ---------------------------------------------------------------------------
// Rotazioni (gradi). rotX positivo porta la faccia di sopra verso chi guarda,
// rotY positivo gira il davanti verso destra, rotZ positivo ruota in senso antiorario.

export function rotX(deg: number): Mat3 {
  const c = Math.cos(deg * DEG);
  const s = Math.sin(deg * DEG);
  return [1, 0, 0, 0, c, -s, 0, s, c];
}

export function rotY(deg: number): Mat3 {
  const c = Math.cos(deg * DEG);
  const s = Math.sin(deg * DEG);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
}

export function rotZ(deg: number): Mat3 {
  const c = Math.cos(deg * DEG);
  const s = Math.sin(deg * DEG);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

export function mul(a: Mat3, b: Mat3): Mat3 {
  const out = new Array<number>(9) as Mat3;
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++) out[r * 3 + c] = a[r * 3]! * b[c]! + a[r * 3 + 1]! * b[3 + c]! + a[r * 3 + 2]! * b[6 + c]!;
  return out;
}

export const apply = (m: Mat3, [x, y, z]: Vec3): Vec3 => [
  m[0] * x + m[1] * y + m[2] * z,
  m[3] * x + m[4] * y + m[5] * z,
  m[6] * x + m[7] * y + m[8] * z,
];

export const normalize3 = ([x, y, z]: Vec3): Vec3 => {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
};

export const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// ---------------------------------------------------------------------------
// Caso deterministico: stesso seme, stessa vita.

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Un numero in [0, 1) per l'intero `n`. */
export function hash(n: number, seed: number) {
  let h = Math.imul((n | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(seed | 0, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 13), 0x27d4eb2f);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Rumore liscio in [-1, 1]: interpolazione coseno tra valori casuali sugli interi. */
export function noise(t: number, seed: number) {
  const i = Math.floor(t);
  const f = t - i;
  const k = (1 - Math.cos(f * Math.PI)) / 2;
  return lerp(hash(i, seed), hash(i + 1, seed), k) * 2 - 1;
}

/**
 * Un calendario di eventi: istanti distanziati tra `minGap` e `maxGap`, ripetuti
 * ogni `period` secondi. Si interroga in tempo costante con `lastEvent`.
 */
export function schedule(seed: number, minGap: number, maxGap: number, period = 600) {
  const next = mulberry32(seed);
  const times: number[] = [];
  for (let t = minGap * next(); t < period; t += lerp(minGap, maxGap, next())) times.push(t);
  return { times, period };
}

/** L'ultimo evento non dopo `t`, con il suo indice e l'istante del successivo; null prima del primo. */
export function lastEvent({ times, period }: { times: number[]; period: number }, t: number) {
  if (times.length === 0 || t < times[0]!) return null;
  const n = times.length;
  const lap = Math.floor(t / period);
  const local = t - lap * period;
  const at = (i: number) => Math.floor(i / n) * period + times[((i % n) + n) % n]!;
  let index: number;
  if (local < times[0]!) index = lap * n - 1;
  else {
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (times[mid]! <= local) lo = mid;
      else hi = mid - 1;
    }
    index = lap * n + lo;
  }
  return { at: at(index), index, next: at(index + 1) };
}

// ---------------------------------------------------------------------------

/** Inviluppo convesso in senso antiorario (y in alto), senza punti doppi o allineati. */
export function convexHull(points: Vec2[]): Vec2[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Vec2[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 1e-9) lower.pop();
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 1e-9) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Arrotonda per l'SVG: tre decimali bastano su un corpo di raggio 1. */
export const r3 = (v: number) => Math.round(v * 1000) / 1000;
