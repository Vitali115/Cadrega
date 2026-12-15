/*
 * Gli uniformi della GPU con le aggiunte di Cadrega. Si parte dal pack del
 * motore (motore/gpu/pack.ts, slot 0–50) e si riscrivono gli occhi (8–13),
 * più quello che lo shader del motore non ha:
 *
 * 44–48  i tratti in più dei segni degli occhi
 * 52–59  fino a due rettangoli per occhio (i blocchetti, la finestra)
 * 71     lo spessore dei tratti in più (sinistro xy, destro zw)
 *
 * Puro, senza GPU.
 */
import type { CubeFrame } from "../motore/engine";
import type { EyeStyle } from "../motore/eyes";
import type { Vec2 } from "../motore/math";
import type { PoseBot } from "../animazioni/tipi";
import { packUniforms, type GpuLook } from "../motore/gpu/pack";
import { occhiDelVolto, type Volto } from "../volti";

export const SLOTS = 72;

export interface GpuLookCadrega extends GpuLook {
  volto: Volto;
  style: EyeStyle;
}

/** Il punto «lontano» dove si parcheggia il tratto di un occhio fatto solo di rettangoli. */
const FAR = 50;

export function packCadrega(frame: { body: CubeFrame["body"]; pose: PoseBot }, look: GpuLookCadrega, time: number, stato: string, out = new Float32Array(SLOTS * 4)) {
  packUniforms(frame, look, time, out);
  const put = (slot: number, a: number, b: number, c: number, d: number) => {
    out[slot * 4] = a;
    out[slot * 4 + 1] = b;
    out[slot * 4 + 2] = c;
    out[slot * 4 + 3] = d;
  };
  const pose = frame.pose;
  const grow = look.eyeScale ?? 1;
  const occhi = occhiDelVolto(pose, look.style, look.volto, time, stato, grow);
  const extra: [number, number] = [0, 0];
  /** Lo spessore dei due segmenti in più di ogni occhio (slot 71; 0 = quello del tratto principale). */
  const larghezze = [0, 0, 0, 0];
  occhi.forEach((occhio, side) => {
    // la GPU disegna i pezzi del volto finché l'occhio non si piega nella V, poi la V del motore
    const crudo = occhio.pezzi.find((p) => p.crudo);
    const usaCrudo = !!crudo && (crudo.alpha > 0.5 || occhio.pezzi.length === 1);
    const pezzi = usaCrudo ? [crudo!] : occhio.pezzi.filter((p) => !p.crudo);
    const rects = pezzi.filter((p) => p.blocco).slice(0, 2);
    const linee = pezzi.find((p) => !p.blocco);
    const ref = linee ?? rects[0] ?? crudo;
    const lid = Math.max(1 - occhio.lid * 0.86, 0.08);
    const base = 8 + side * 3;
    if (!ref) {
      // un occhio senza segni: niente da disegnare
      put(base, FAR, FAR, FAR, FAR);
      put(base + 1, FAR, FAR, 0, lid);
      put(base + 2, 0, 0, side, 0);
      for (let i = 0; i < 2; i++) {
        put(52 + side * 4 + i * 2, 0, 0, 0, 0);
        put(53 + side * 4 + i * 2, 0, 0, 0, 0);
      }
      return;
    }

    let main: [Vec2, Vec2, Vec2] = [[FAR, FAR], [FAR, FAR], [FAR, FAR]];
    let w = 0;
    const segs: [Vec2, Vec2][] = [];
    const segW: number[] = [];
    if (linee) {
      w = linee.w;
      const [first, ...rest] = linee.linee;
      const l = first!;
      main = l.length >= 3 ? [l[0]!, l[1]!, l[2]!] : [l[0]!, [(l[0]![0] + l[1]![0]) / 2, (l[0]![1] + l[1]![1]) / 2], l[1]!];
      rest.forEach((r, i) => {
        segs.push(r.length >= 3 ? [r[0]!, r[2]!] : [r[0]!, r[1]!]);
        segW.push(linee.ws?.[i + 1] ?? linee.w);
      });
    }
    put(base, main[0][0], main[0][1], main[1][0], main[1][1]);
    put(base + 1, main[2][0], main[2][1], w, lid);
    // c.y fa sparire il rilievo degli occhi quando non ci sono; c.z dice allo shader quale occhio è
    put(base + 2, ref.cy, pose.eyeAlpha * ref.alpha, side, 0);
    const n = Math.min(2, segs.length);
    for (let i = 0; i < n; i++) put(44 + side * 2 + i, segs[i]![0][0], segs[i]![0][1], segs[i]![1][0], segs[i]![1][1]);
    extra[side] = n;
    larghezze[side * 2] = segW[0] ?? 0;
    larghezze[side * 2 + 1] = segW[1] ?? 0;

    for (let i = 0; i < 2; i++) {
      const slot = 52 + side * 4 + i * 2;
      const r = rects[i]?.blocco;
      // la GPU non sa sfumare un rettangolo: lo rimpicciolisce con la sua alpha (come i tratti si assottigliano);
      // un rettangolo a misura zero non si disegna, se no resta un puntino
      const a = rects[i]?.alpha ?? 0;
      const hw = r ? r.hw * Math.min(1, a) : 0;
      const hh = r ? r.hh * Math.min(1, a) : 0;
      if (r && a > 0.02 && hw > 1e-3 && hh > 1e-3) {
        put(slot, r.cx, r.cy, hw, hh);
        put(slot + 1, Math.min(r.rx, hw, hh), r.cornice ?? 0, 1, 0);
      } else {
        put(slot, 0, 0, 0, 0);
        put(slot + 1, 0, 0, 0, 0);
      }
    }
  });
  put(48, extra[0], extra[1], 0, 0);
  put(71, larghezze[0]!, larghezze[1]!, larghezze[2]!, larghezze[3]!);
  return out;
}
