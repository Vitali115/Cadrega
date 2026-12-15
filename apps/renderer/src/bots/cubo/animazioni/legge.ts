/*
 * Legge (reading): il Bot legge un file o guarda un'immagine.
 *
 * «Testo»: su tutti e tre i volti lo stesso sguardo percorre una riga a fermate
 * morbide, torna a sinistra e scende; a volte rilegge una parola socchiudendo
 * appena; ogni quattro righe risale in cima con un battito e la testa appena
 * inclinata. Il terminale tiene il suo `>_`: i due segni si muovono insieme come
 * due occhi.
 *
 * Tutto è funzione pura del tempo (hash col seme, niente Math.random).
 */
import type { Animazione, PersonaBot, PoseBot } from "./tipi";
import { blinkShape, both, life, scaled } from "../motore/states";
import { eyesOpen } from "../motore/eyes";
import { clamp, ease, hash, lerp } from "../motore/math";

const PI = Math.PI;

// ---------------------------------------------------------------------------
// Testo: le righe, a fissazioni

const ROWS = 4;
const RET = 0.34;
const PAGE = 1.1;

interface Riga {
  /** Lunghezza della riga, 0–1 (l'ultima del paragrafo è corta). */
  L: number;
  /** Dove si ferma lo sguardo lungo la riga (0–1 della riga piena), in ordine di lettura. */
  fix: number[];
  /** Quale fissazione è il ritorno indietro (rilettura), -1 se nessuna. */
  back: number;
}

function riga(n: number, seed: number): Riga {
  const last = n % ROWS === ROWS - 1;
  const L = last ? lerp(0.38, 0.55, hash(n, seed + 71)) : lerp(0.78, 1, hash(n, seed + 72));
  const count = last ? 2 : hash(n, seed + 73) < 0.5 ? 3 : 4;
  const fix: number[] = [];
  for (let i = 0; i < count; i++) {
    const j = i === 0 || i === count - 1 ? 0 : (hash(n * 7 + i, seed + 74) - 0.5) * 0.12;
    fix.push(clamp(lerp(0.04, L - 0.04, i / (count - 1)) + j));
  }
  let back = -1;
  if (!last && count >= 3 && hash(n, seed + 75) < 0.22) {
    // torna sulla parola prima, socchiude, e riprende
    fix.splice(2, 0, fix[1]! - 0.04);
    back = 2;
  }
  return { L, fix, back };
}

function testo(t: number, T: number, p: PersonaBot): PoseBot {
  const pose: PoseBot = life(T, p);
  const term = p.volto === "terminale";
  const SW = 1.7 / p.tempo;
  const RW = SW + RET;
  const cycle = ROWS * RW + PAGE;
  const page = Math.floor(t / cycle);
  const ct = t - page * cycle;
  const top = 0.05;
  const step = 0.034;
  const GU0 = -0.1;
  const GUL = 0.2;

  // occhi appena più grandi e palpebre un po' abbassate: guarda giù, sulla pagina.
  // Terminale tiene il suo >_ (nessun segno al posto suo): si muove con lo sguardo come due occhi
  if (!term) pose.eyes = eyesOpen(p.style, 1.06, 1.03);
  pose.pitch -= 4;
  const lidBase = term ? 0.06 : 0.14;
  pose.lids = both(pose, lidBase);

  let gu = GU0;
  let gv = top;
  let smear = 0;

  if (ct < ROWS * RW) {
    const r = Math.floor(ct / RW);
    const n = page * ROWS + r;
    const R = riga(n, p.seed);
    const rt = ct - r * RW;
    gv = top - r * step;
    if (rt < SW) {
      // fermate lungo la riga: un salto morbido e poi fermo sulla parola
      const D = SW / R.fix.length;
      const i = Math.min(R.fix.length - 1, Math.floor(rt / D));
      const lt = rt - i * D;
      const from = i === 0 ? R.fix[0]! : R.fix[i - 1]!;
      const f = lerp(from, R.fix[i]!, ease.inOutSine(clamp(lt / 0.16)));
      if (i === R.back) {
        // rilettura: socchiude appena e si avvicina un poco
        const s = Math.sin(PI * clamp(lt / D));
        pose.lids = both(pose, lidBase + 0.22 * s);
        pose.pitch -= 1.5 * s;
      }
      gu = GU0 + GUL * f;
    } else {
      // a capo: torna a sinistra e scende di una riga
      const b = (rt - SW) / RET;
      const e = ease.inOutCubic(b);
      const f = lerp(R.fix[R.fix.length - 1]!, R.fix[0]!, e);
      gu = GU0 + GUL * f;
      gv = top - (r + e) * step;
      smear = term ? 0 : 0.16 * Math.sin(PI * b);
    }
  } else {
    // pagina nuova: lo sguardo risale in cima, la testa si inclina appena, un battito
    const pt = (ct - ROWS * RW) / PAGE;
    gu = GU0;
    gv = lerp(top - ROWS * step, top, ease.inOutCubic(pt));
    const lato = hash(page, p.seed + 76) < 0.5 ? 1 : -1;
    pose.roll += 3.5 * lato * Math.sin(PI * pt);
    pose.y += 0.012 * Math.sin(PI * pt);
    pose.lids = both(pose, blinkShape((pt - 0.45) * PAGE));
  }

  pose.gu += gu;
  pose.gv += gv;
  if (smear > 0) pose.eyes = scaled(pose.eyes, 1, 1 - smear * 0.4, 1 + smear);
  pose.yaw += gu * 26;
  return pose;
}

export const ANIMAZIONE: Animazione = {
  id: "legge",
  nome: "Legge",
  stati: {
    reading: [{ nome: "Testo", blinkIn: true, segue: 0.12, pose: testo }],
  },
};
