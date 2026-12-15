/*
 * I volti del Bot Cubo: come sono fatti gli occhi. «Pillole» sono gli occhi del
 * motore così come sono, due capsule. «Rettangoli» sono due blocchetti e
 * «Terminale» un prompt `>` col cursore `_`: segni che ereditano dal motore
 * tutto quello che conta (posizione, sguardo, grandezza, palpebre, comparsa),
 * e la V di «fatto» resta quella del motore: quando l'occhio si piega il segno
 * sfuma nella V. Un'animazione può dare per un fotogramma segni suoi
 * (`PoseBot.segni`).
 */
import type { EyeStyle } from "./motore/eyes";
import { DEG, smoothstep, type Vec2 } from "./motore/math";
import type { Pose } from "./motore/states";
import type { PoseBot } from "./animazioni/tipi";

export type VoltoId = "pillole" | "rettangoli" | "terminale";

/** Un tratto del segno: punti in unità dell'altezza dell'occhio a riposo, spessore in unità della sua larghezza. */
interface Tratto {
  pts: Vec2[];
  w: number;
}

/**
 * Un rettangolo dell'occhio: centro (x, y) e mezza altezza `hh` in unità
 * dell'altezza dell'occhio, mezza larghezza `hw` in unità della sua larghezza,
 * raggio `rx` come quota di `hw`. `cornice` (in unità dell'altezza) lo fa vuoto
 * con quel mezzo spessore; `pupilla` lo fa seguire lo sguardo più del resto.
 */
interface Rett {
  x: number;
  y: number;
  hw: number;
  hh: number;
  rx: number;
  cornice?: number;
  pupilla?: boolean;
}

export interface Volto {
  id: VoltoId;
  /** Ritocco delle proporzioni degli occhi del motore. */
  occhi?: (s: EyeStyle) => EyeStyle;
  /** I segni dell'occhio sinistro e destro; senza, la capsula del motore. */
  segni?: [Tratto[], Tratto[]];
  /** Occhi fatti di rettangoli. */
  rettangoli?: [Rett[], Rett[]];
  /** Il segno ruota: gradi, dal tempo e dallo stato. */
  giro?: (T: number, stato: string, lato: number) => number;
  /** L'occhio destro lampeggia come un cursore (solo dove un'animazione non decide altro). */
  cursore?: boolean;
}

const lineaO = (h: number, y: number, w: number): Tratto => ({ pts: [[-h, y], [0, y], [h, y]], w });
const blocchetto: Rett = { x: 0, y: 0, hw: 0.56, hh: 0.44, rx: 0.32 };

export const VOLTI: Record<VoltoId, Volto> = {
  pillole: { id: "pillole" },
  rettangoli: {
    id: "rettangoli",
    rettangoli: [[blocchetto], [blocchetto]],
    occhi: (s) => ({ ...s, gap: s.gap * 1.12, width: s.width * 1.08, height: s.height * 0.86 }),
  },
  terminale: {
    id: "terminale",
    occhi: (s) => ({ ...s, gap: Math.max(s.gap, 0.32) }),
    segni: [[{ pts: [[-0.15, 0.31], [0.15, 0.05], [-0.15, -0.21]], w: 0.78 }], [lineaO(0.19, -0.3, 0.78)]],
  },
};

export const VOLTO_IDS = Object.keys(VOLTI) as VoltoId[];

/** Le proporzioni degli occhi di una forma con un volto. */
export const occhiPer = (style: EyeStyle, volto: Volto): EyeStyle => (volto.occhi ? volto.occhi(style) : style);

/** Un pezzo da disegnare di un occhio, sul piano della faccia. */
export interface PezzoOcchio {
  /** Polilinee (2 o 3 punti) con lo spessore `w`; `ws` dà lo spessore di ognuna, se diverso. */
  linee: Vec2[][];
  w: number;
  ws?: number[];
  /** Un blocchetto al posto delle linee: centro, mezzi lati, raggio degli angoli. */
  blocco?: { cx: number; cy: number; hw: number; hh: number; rx: number; cornice?: number };
  /** Centro e altezza dell'occhio: la palpebra lo schiaccia attorno a `cy`. */
  cx: number;
  cy: number;
  tall: number;
  alpha: number;
  /** L'occhio del motore così com'è (la V di «fatto» mentre il segno sfuma). */
  crudo?: boolean;
}

export interface OcchioDisegno {
  pezzi: PezzoOcchio[];
  lid: number;
  /** Quanto l'occhio è piegato nella V di «fatto» (0 dritto). */
  piega: number;
}

/**
 * Gli occhi della posa con il volto: per ognuno i pezzi da disegnare.
 * `grow` ingrandisce ogni occhio attorno al suo centro (l'eyeScale della GPU).
 */
export function occhiDelVolto(pose: Pose, style: EyeStyle, voltoBase: Volto, T: number, stato: string, grow = 1): OcchioDisegno[] {
  // un'animazione può dare, per questo fotogramma, i segni degli occhi al posto di quelli del volto
  const segni = (pose as PoseBot).segni;
  const volto: Volto = segni
    ? {
        ...voltoBase,
        segni: segni[0].tratti || segni[1].tratti ? [segni[0].tratti ?? [], segni[1].tratti ?? []] : undefined,
        rettangoli: segni[0].rettangoli || segni[1].rettangoli ? [segni[0].rettangoli ?? [], segni[1].rettangoli ?? []] : undefined,
        giro: undefined,
        cursore: false,
      }
    : voltoBase;
  return [pose.eyes.l, pose.eyes.r].map((eye, lato) => {
    const cu = (eye.pts[0][0] + eye.pts[2][0]) / 2;
    const cv = (eye.pts[0][1] + eye.pts[2][1]) / 2;
    // occhi più grandi si allontanano anche un poco tra loro, se no quelli larghi si toccano
    const spread = 1 + (grow - 1) * 0.7;
    const at = eye.pts.map(([u, v]) => [cu * spread + (u - cu) * grow + pose.gu, cv + (v - cv) * grow + pose.gv] as Vec2);
    const w = eye.w * grow;
    const ys = at.map((p) => p[1]);
    const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
    const cx = (at[0]![0] + at[1]![0] + at[2]![0]) / 3;
    const tall = Math.max(...ys) - Math.min(...ys) + w;
    const lid = pose.lids[lato]!;
    const H = style.height * grow;
    const W = style.width * grow;
    const piega = (Math.abs(at[0]![0] - at[1]![0]) + Math.abs(at[2]![0] - at[1]![0])) / H;
    const crudo: PezzoOcchio = { linee: [at], w, cx, cy, tall, alpha: 1, crudo: true };
    if (!volto.segni && !volto.rettangoli) return { pezzi: [crudo], lid, piega };

    const v = smoothstep(0.04, 0.18, piega);
    const sy = tall / H;
    const sx = (w / W + sy) / 2;
    let alpha = 1 - v;
    if (volto.cursore && lato === 1 && stato === "idle") alpha *= T % 1.1 < 0.68 ? 1 : 0;
    const pezzi: PezzoOcchio[] = [];
    if (volto.rettangoli?.[lato]?.length) {
      // la pupilla segue lo sguardo il doppio del riquadro, senza uscirne
      const extraU = pose.gu * 1.4;
      const extraV = pose.gv * 1.4;
      for (const r of volto.rettangoli[lato]!) {
        const hw = W * r.hw * sx;
        const hh = H * r.hh * sy;
        let bx = cx + r.x * H * sx;
        let by = cy + r.y * H * sy;
        if (r.pupilla) {
          const frame = volto.rettangoli[lato]![0]!;
          const fw = W * frame.hw * sx - (frame.cornice ?? 0) * H * 2 - hw;
          const fh = H * frame.hh * sy - (frame.cornice ?? 0) * H * 2 - hh;
          bx = cx + Math.max(-fw, Math.min(fw, r.x * H * sx + extraU));
          by = cy + Math.max(-fh, Math.min(fh, r.y * H * sy + extraV));
        }
        const cornice = r.cornice !== undefined ? r.cornice * H : undefined;
        pezzi.push({ linee: [], w: 0, blocco: { cx: bx, cy: by, hw, hh, rx: hw * r.rx, ...(cornice !== undefined ? { cornice } : {}) }, cx, cy, tall, alpha });
      }
    } else if (volto.segni?.[lato]?.length) {
      const giro = (volto.giro?.(T, stato, lato) ?? 0) * DEG;
      const c = Math.cos(giro);
      const s = Math.sin(giro);
      const map = ([gx, gy]: Vec2): Vec2 => {
        const x = gx * H;
        const y = gy * H;
        return [cx + (x * c - y * s) * sx, cy + (x * s + y * c) * sy];
      };
      const tratti = volto.segni![lato]!;
      pezzi.push({ linee: tratti.map((t) => t.pts.map(map)), w: tratti[0]!.w * W * sx, ws: tratti.map((t) => t.w * W * sx), cx, cy, tall, alpha });
    }
    // un occhio senza segni (per esempio il cursore spento da un'animazione) non disegna niente
    if (v > 0.001) pezzi.push({ ...crudo, alpha: v });
    return { pezzi, lid, piega };
  });
}
