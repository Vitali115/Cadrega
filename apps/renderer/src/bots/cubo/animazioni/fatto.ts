/*
 * Fatto (done): il turno è finito bene. L'app lo mostra 8 s e poi torna a fermo;
 * ogni variante qui finisce prima da sola (`duration`, `next: "idle"`). Si vede a
 * ogni turno finito, quindi il motore le suona a rotazione:
 *
 * - Salto e V     il salto del motore, un occhio che diventa una V, i tasselli.
 *                 Terminale: il cursore _ si piega in una spunta.
 * - Contento      due saltelli dondolando, gli occhi chiusi a ^ ^ (un battito copre
 *                 il cambio). Terminale: ^ ^ che saltellano uno dopo l'altro.
 * - Giravolta     si accuccia, salta e fa un giro intero su se stesso, atterra e
 *                 riapre gli occhi un po' più grandi, fiero. Terminale: il prompt
 *                 riappare e poco dopo il cursore _ spunta e fa un saltino.
 * - Annuisce      la più calma: due cenni di sì a occhi chiusi - - (un battito
 *                 copre il cambio). Terminale: > _ si piegano in - - mentre annuisce.
 *
 * Tutte sono funzioni pure del tempo.
 */
import type { Animazione, PoseBot, TrattoOcchio, Variante } from "./tipi";
import { STATES, both, life, scaled } from "../motore/states";
import { eyesOpen, scaleEye, type Eye, type EyeStyle } from "../motore/eyes";
import { clamp, damped, ease, hash, lerp, smoothstep, type Vec2 } from "../motore/math";

const TAU = Math.PI * 2;

// ---------------------------------------------------------------------------
// I segni del terminale, nelle unità di volti.ts (posizioni in altezze d'occhio, spessore in larghezze)

const W = 0.78;
const PROMPT: TrattoOcchio = { pts: [[-0.15, 0.31], [0.15, 0.05], [-0.15, -0.21]], w: W };
const CURSORE: TrattoOcchio = { pts: [[-0.19, -0.3], [0, -0.3], [0.19, -0.3]], w: W };
/** La spunta: da sinistra, giù, su a destra (gli stessi tre punti del cursore, così uno si piega nell'altra). */
const SPUNTA: TrattoOcchio = { pts: [[-0.24, 0.0], [-0.07, -0.2], [0.27, 0.25]], w: 0.72 };
const CAPPELLO: TrattoOcchio = { pts: [[-0.21, -0.1], [0, 0.14], [0.21, -0.1]], w: W };
const LINEA: TrattoOcchio = { pts: [[-0.2, 0.0], [0, 0.0], [0.2, 0.0]], w: W };

const mix = (a: TrattoOcchio, b: TrattoOcchio, k: number): TrattoOcchio => ({
  pts: a.pts.map((pa, i) => [lerp(pa[0], b.pts[i]![0], k), lerp(pa[1], b.pts[i]![1], k)] as Vec2),
  w: lerp(a.w, b.w, k),
});
/** Un segno spostato (dy in alto) e ingrandito attorno al suo centro. */
const muovi = (a: TrattoOcchio, dx: number, dy: number, k = 1): TrattoOcchio => {
  const cx = a.pts.reduce((s, q) => s + q[0], 0) / a.pts.length;
  const cy = a.pts.reduce((s, q) => s + q[1], 0) / a.pts.length;
  return { pts: a.pts.map(([x, y]) => [cx + (x - cx) * k + dx, cy + (y - cy) * k + dy] as Vec2), w: a.w * Math.max(k, 0.001) };
};

// ---------------------------------------------------------------------------
// Aiuti

/** Occhio felice chiuso ad arco (^), centrato dove sta la capsula. */
function arco(s: EyeStyle, u: number): Eye {
  const h = s.height;
  return { pts: [[u - 0.2 * h, s.v - 0.06 * h], [u, s.v + 0.1 * h], [u + 0.2 * h, s.v - 0.06 * h]], w: s.width * 0.52 };
}

/** Occhio chiuso in pace (-), orizzontale: abbastanza piegato da diventare l'occhio del motore anche coi rettangoli. */
function chiuso(s: EyeStyle, u: number): Eye {
  const h = s.height;
  return { pts: [[u - 0.2 * h, s.v - 0.02 * h], [u, s.v - 0.02 * h], [u + 0.2 * h, s.v - 0.02 * h]], w: s.width * 0.56 };
}

/** Un salto: accucciata di `crouch` s, volo di `air` s alto `height`, atterraggio smorzato. Ritorna y e schiacciamento. */
function salto(t: number, crouch: number, air: number, height: number, sq = 0.09): { y: number; squash: number; u: number } {
  if (t < 0) return { y: 0, squash: 0, u: 0 };
  if (t < crouch) return { y: 0, squash: sq * ease.outCubic(t / crouch), u: 0 };
  if (t < crouch + air) {
    const u = (t - crouch) / air;
    return { y: height * 4 * u * (1 - u), squash: -0.06 * (1 - u) ** 2, u };
  }
  return { y: 0, squash: damped(t - crouch - air, sq * 1.1, 8, 16), u: 1 };
}

const schiaccia = (pose: PoseBot, squash: number) => {
  pose.sy -= squash;
  pose.sx += squash * 0.55;
};

/** Una campana di durata `d` che parte a `a`. */
const campana = (t: number, a: number, d: number) => (t < a || t > a + d ? 0 : Math.sin((Math.PI * (t - a)) / d));

// ---------------------------------------------------------------------------
// 1. Salto e V: quella del motore; per Terminale il cursore si piega nella spunta.

const fattoMotore = STATES.done;
const pieghe = (t: number) => (t < 1.45 ? ease.outBack(clamp((t - 0.2) / 0.26)) : 1 - ease.inOutCubic(clamp((t - 1.45) / 0.26)));

const saltoEV: Variante = {
  nome: "Salto e V",
  duration: fattoMotore.duration,
  next: "idle",
  blinkIn: false,
  segue: 0.25,
  pose: (t, T, p) => {
    const pose = fattoMotore.pose(t, T, p) as PoseBot;
    if (p.volto === "terminale") {
      // l'occhio destro resta dritto (se si piega la GPU disegna la V del motore), il segno fa la spunta
      const m = pieghe(t);
      pose.eyes = { l: pose.eyes.l, r: scaleEye(eyesOpen(p.style).r, 1 + 0.08 * clamp(m)) };
      pose.segni = [{ tratti: [PROMPT] }, { tratti: [mix(CURSORE, SPUNTA, m)] }];
    }
    return pose;
  },
};

// ---------------------------------------------------------------------------
// 2. Contento: un battito, e gli occhi diventano ^ ^; due saltelli dondolando.

const contento: Variante = {
  nome: "Contento",
  duration: 2.1,
  next: "idle",
  blinkIn: false,
  segue: 0.2,
  pose: (t, T, p) => {
    const pose = life(T, p) as PoseBot;
    const lato = hash(p.seed, 71) < 0.5 ? -1 : 1;
    // due saltelli bassi
    const a = salto(t - 0.12, 0.12, 0.34, 0.13, 0.08);
    const b = salto(t - 0.74, 0.12, 0.34, 0.13, 0.08);
    const s = t < 0.74 ? a : b;
    pose.y += s.y;
    schiaccia(pose, s.squash + (t >= 0.74 ? a.squash : 0) * 0.3);
    // dondola da un lato all'altro, una volta per saltello
    const env = smoothstep(0.08, 0.3, t) * (1 - smoothstep(1.35, 1.75, t));
    pose.roll += lato * 6 * Math.sin((TAU * (t - 0.12)) / 1.24) * env;
    pose.pitch += 5 * env;
    pose.gv += 0.02 * env;
    // gli occhi: il battito copre il cambio, all'andata e al ritorno
    const felice = t > 0.1 && t < 1.62;
    const chiudi = Math.max(campana(t, 0.02, 0.18), campana(t, 1.53, 0.2));
    pose.lids = t < 1.8 ? [chiudi, chiudi] : pose.lids;
    if (p.volto === "terminale") {
      // ^ ^ che saltellano uno dopo l'altro, tre volte
      const hop = (k: number) => 0.13 * Math.max(0, Math.sin(TAU * ((t - 0.3 - k * 0.17) / 0.62))) * smoothstep(0.25, 0.4, t) * (1 - smoothstep(1.3, 1.5, t));
      pose.segni = felice ? [{ tratti: [muovi(CAPPELLO, 0, hop(0))] }, { tratti: [muovi(CAPPELLO, 0, hop(1))] }] : [{ tratti: [PROMPT] }, { tratti: [CURSORE] }];
    } else if (felice) {
      pose.eyes = { l: arco(p.style, -p.style.gap), r: arco(p.style, p.style.gap) };
    }
    return pose;
  },
};

// ---------------------------------------------------------------------------
// 3. Giravolta: un salto con un giro intero, poi fiero a occhi grandi.

const CROUCH = 0.18;
const AIR = 0.78;
const LAND = CROUCH + AIR;

const giravolta: Variante = {
  nome: "Giravolta",
  duration: 2.1,
  next: "idle",
  blinkIn: false,
  segue: 0.2,
  pose: (t, T, p) => {
    const pose = life(T, p) as PoseBot;
    const verso = hash(p.seed, 73) < 0.5 ? -1 : 1;
    const s = salto(t, CROUCH, AIR, 0.34, 0.12);
    pose.y += s.y;
    schiaccia(pose, s.squash);
    if (t >= CROUCH && t < LAND) {
      const k = clamp((t - CROUCH - 0.02) / (AIR - 0.08));
      // finito il giro il corpo è uguale a prima: si riparte da zero
      pose.turnY = k < 1 ? verso * 360 * ease.inOutCubic(k) : 0;
      pose.roll += -verso * 4 * Math.sin(Math.PI * k);
    }
    // gli occhi si chiudono partendo e si riaprono atterrando (come nel quarto di giro di «ragiona»)
    pose.eyeAlpha = clamp(1 - smoothstep(CROUCH - 0.02, CROUCH + 0.06, t) + smoothstep(LAND - 0.06, LAND + 0.04, t));
    if (t < LAND + 0.3) pose.lids = both(pose, t < CROUCH ? smoothstep(0.06, CROUCH, t) : 1 - smoothstep(LAND - 0.02, LAND + 0.18, t));
    // fiero: occhi un po' più grandi, testa alta e appena inclinata
    const fiero = smoothstep(LAND, LAND + 0.25, t) * (1 - smoothstep(1.55, 1.95, t));
    pose.eyes = scaled(eyesOpen(p.style), 1 + 0.12 * fiero * (1 + damped(t - LAND, 0.35, 7, 14)));
    pose.pitch += 5 * fiero;
    pose.roll += verso * 4 * fiero;
    pose.gv += 0.025 * fiero;
    if (p.volto === "terminale") {
      // il prompt riappare subito, il cursore spunta un attimo dopo e fa un saltino
      const c = ease.outBack(clamp((t - LAND - 0.3) / 0.22));
      const hop = 0.12 * campana(t, LAND + 0.68, 0.3);
      pose.segni = [{ tratti: [PROMPT] }, t < CROUCH ? { tratti: [CURSORE] } : c > 0.02 ? { tratti: [muovi(CURSORE, 0, hop, c)] } : {}];
    }
    return pose;
  },
};

// ---------------------------------------------------------------------------
// 4. Annuisce: la più calma, due cenni di sì a occhi socchiusi.

const annuisce: Variante = {
  nome: "Annuisce",
  duration: 2.2,
  next: "idle",
  blinkIn: false,
  segue: 0.25,
  pose: (t, T, p) => {
    const pose = life(T, p) as PoseBot;
    const lato = hash(p.seed, 83) < 0.5 ? -1 : 1;
    const k = smoothstep(0.04, 0.26, t) * (1 - smoothstep(1.5, 1.8, t));
    // due cenni: il primo più deciso
    const cenno = 10 * campana(t, 0.22, 0.42) + 7 * campana(t, 0.72, 0.4);
    pose.pitch -= cenno;
    pose.y -= 0.012 * cenno / 10;
    pose.roll += lato * 4 * k;
    pose.gv += 0.015 * k;
    schiaccia(pose, 0.03 * campana(t, 0.24, 0.3) + 0.02 * campana(t, 0.74, 0.3));
    if (p.volto === "terminale") {
      if (t < 1.9) pose.lids = [0, 0];
      pose.segni = [{ tratti: [mix(PROMPT, LINEA, k)] }, { tratti: [mix(CURSORE, LINEA, k)] }];
    } else {
      // gli occhi si chiudono in - - dietro un battito, e si riaprono allo stesso modo
      const chiudi = Math.max(campana(t, 0.02, 0.2), campana(t, 1.55, 0.22));
      if (t < 1.9) pose.lids = [chiudi, chiudi];
      if (t > 0.12 && t < 1.66) pose.eyes = { l: chiuso(p.style, -p.style.gap), r: chiuso(p.style, p.style.gap) };
    }
    return pose;
  },
};

export const ANIMAZIONE: Animazione = {
  id: "fatto",
  nome: "Fatto",
  stati: {
    done: [saltoEV, contento, giravolta, annuisce],
  },
};
