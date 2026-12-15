/**
 * The pictures behind a page's card: fields of dots, the language of Immagini's
 * «Generazione» (imagine/ImaginePage.tsx, Making), still. Each page draws its own
 * from its id, always the same one.
 */

/** How bright a dot is, 0..1, at (u, v) in the picture. */
type Field = (u: number, v: number, r: () => number) => number;

function random(seed: string) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smooth = (x: number) => Math.max(0, Math.min(1, x)) ** 2 * (3 - 2 * Math.max(0, Math.min(1, x)));

/** Six compositions: a band, rings, waves, a swoosh, a corner, clouds. */
function fields(r: () => number): Field[] {
  const angle = r() * Math.PI,
    phase = r() * Math.PI * 2,
    cx = 0.15 + r() * 0.7,
    cy = r() * 0.9,
    corner = Math.floor(r() * 4),
    blobs = Array.from({ length: 4 }, () => ({ x: r(), y: r(), s: 0.12 + r() * 0.2 }));
  const ca = Math.cos(angle),
    sa = Math.sin(angle);
  return [
    // A soft band across, as the one that runs down an image being made.
    (u, v) => Math.max(0, Math.sin((u * ca + v * sa) * 5.5 + phase)) ** 3,
    // Rings around a point.
    (u, v) => {
      const d = Math.hypot((u - cx) * 1.9, v - cy);
      return (0.5 + 0.5 * Math.cos(d * 26)) ** 2 * smooth(1.2 - d);
    },
    // Waves that bend.
    (u, v) => Math.max(0, Math.sin(u * 9 + Math.sin(v * 5 + phase) * 1.8)) ** 4,
    // A swoosh: a U open at the top, behind the sheet.
    (u, v) => {
      const d = Math.hypot((u - 0.5) / 0.62, (v + 0.05) / 1.1);
      return smooth(1 - Math.abs(d - 0.88) / 0.11);
    },
    // Light from a corner.
    (u, v) => {
      const x = corner & 1 ? 1 - u : u,
        y = corner & 2 ? 1 - v : v;
      return smooth(1 - Math.hypot(x * 0.9, y * 1.4)) ** 1.4;
    },
    // Clouds.
    (u, v) => Math.min(1, blobs.reduce((sum, b) => sum + Math.exp(-((u - b.x) ** 2 + ((v - b.y) * 0.6) ** 2) / (2 * b.s * b.s)), 0) * 0.8),
  ];
}

/** Draws the page's picture on the canvas, at its size, in the dot colour given. */
export function drawDots(canvas: HTMLCanvasElement, seed: string, dot: string, strength: number) {
  const w = canvas.clientWidth,
    h = canvas.clientHeight,
    dpr = devicePixelRatio || 1;
  if (!w || !h) return;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const r = random(seed);
  const f = fields(r)[Math.floor(random(`${seed}:field`)() * 6)]!;
  const gap = 9;
  ctx.fillStyle = dot;
  for (let y = gap / 2; y < h; y += gap)
    for (let x = gap / 2; x < w; x += gap) {
      // Each dot keeps a little of its own, as in Immagini's.
      const a = f(x / w, y / h, r) * (0.35 + 0.65 * r()) * strength;
      if (a < 0.03) continue;
      ctx.globalAlpha = Math.min(1, a);
      ctx.beginPath();
      ctx.arc(x, y, 1.15, 0, Math.PI * 2);
      ctx.fill();
    }
  ctx.globalAlpha = 1;
}
