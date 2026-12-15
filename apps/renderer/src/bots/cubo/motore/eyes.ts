/*
 * Gli occhi sono tratti di tre punti sul piano della faccia davanti, con una
 * larghezza: dritto e verticale è la capsula di riposo, piegato diventa la
 * spunta. Ogni forma ha gli stessi tre punti, così da una all'altra si passa
 * interpolando, senza sostituire niente. Il battito di ciglia non è una forma:
 * il disegno schiaccia l'occhio in verticale.
 */
import { lerp, type Vec2 } from "./math";

export interface Eye {
  pts: [Vec2, Vec2, Vec2];
  w: number;
}

export interface EyePair {
  l: Eye;
  r: Eye;
}

/** Le proporzioni degli occhi di un agente, in unità della faccia (il cubo va da -1 a 1). */
export interface EyeStyle {
  /** Distanza di ciascun occhio dal centro. */
  gap: number;
  /** Larghezza della capsula. */
  width: number;
  /** Altezza della capsula, punte comprese. */
  height: number;
  /** Altezza del centro degli occhi. */
  v: number;
}

function capsule(u: number, v: number, w: number, h: number): Eye {
  const half = Math.max(0, h - w) / 2;
  return {
    pts: [
      [u, v + half],
      [u, v],
      [u, v - half],
    ],
    w,
  };
}

/** Occhi aperti; `tall` e `wide` li allungano o li allargano. */
export function eyesOpen(s: EyeStyle, tall = 1, wide = 1): EyePair {
  return { l: capsule(-s.gap, s.v, s.width * wide, s.height * tall), r: capsule(s.gap, s.v, s.width * wide, s.height * tall) };
}

/** Concentrati: più bassi, per scrivere e per lavorare. */
export const eyesFocus = (s: EyeStyle) => eyesOpen(s, 0.78);
/** Spalancati: per leggere. */
export const eyesWide = (s: EyeStyle) => eyesOpen(s, 1.16, 1.06);

/**
 * La V del lavoro finito, al posto di un occhio solo: l'altro resta com'è.
 * I tre punti seguono quelli della capsula (alto, centro, basso), così la
 * capsula si piega nella V senza incrociarsi.
 */
export function eyeCheck(s: EyeStyle, u: number): Eye {
  const h = s.height;
  const at = (x: number, y: number): Vec2 => [u + x * h, s.v + y * h];
  return { pts: [at(0.36, 0.38), at(-0.07, -0.2), at(-0.3, 0.03)], w: s.width * 0.66 };
}

/** Un occhio ingrandito attorno al suo centro: `k` in tutto, `tall` solo in altezza, `wide` solo in larghezza. */
export function scaleEye(e: Eye, k: number, tall = 1, wide = 1): Eye {
  const cx = (e.pts[0][0] + e.pts[2][0]) / 2;
  const cy = (e.pts[0][1] + e.pts[2][1]) / 2;
  return {
    pts: e.pts.map(([u, v]) => [cx + (u - cx) * k * wide, cy + (v - cy) * k * tall]) as Eye["pts"],
    w: e.w * k * wide,
  };
}

const lerpEye = (a: Eye, b: Eye, t: number): Eye => ({
  pts: a.pts.map((p, i) => [lerp(p[0], b.pts[i]![0], t), lerp(p[1], b.pts[i]![1], t)]) as Eye["pts"],
  w: lerp(a.w, b.w, t),
});

export const lerpEyes = (a: EyePair, b: EyePair, t: number): EyePair => ({ l: lerpEye(a.l, b.l, t), r: lerpEye(a.r, b.r, t) });
