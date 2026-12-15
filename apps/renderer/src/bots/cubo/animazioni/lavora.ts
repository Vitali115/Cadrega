/*
 * Comando, strumento, compatta (running, working, progress). Il movimento viene
 * dal corpo; il terminale usa pochi segni (`_`, `▮`, `>>`, `- -`).
 *
 * - Comando (running) · «Esegue»: un solo piccolo impulso entrando (si china,
 *   si schiaccia appena, torna), poi testa dritta e ferma: concentrato, sguardo
 *   basso, solo il respiro e i battiti. Terminale: `> >`, una freccia per occhio.
 * - Strumento (working) · «Ribalta»: il ribaltamento sullo spigolo del motore e,
 *   dopo ogni giro, due secondi di appoggio col volto in vista. Terminale col
 *   cursore a blocco `▮` (occupato).
 * - Compatta (progress):
 *   · «Impacchetta»: prende fiato, si schiaccia, si stringe in un pacchetto
 *     dagli spigoli più vivi, lo tiene un momento e torna com'era con un piccolo
 *     rimbalzo. Terminale: `- -` mentre stringe.
 *   · «Piega»: si stringe di lato a fisarmonica in tre scatti (cambiano i
 *     mezzi lati, gli occhi restano grandi e si avvicinano), tiene il pacchetto
 *     e si riapre di colpo. Terminale: `>▮` dalla prima piega alla riapertura.
 */
import type { Animazione, PoseBot, PersonaBot, TrattoOcchio } from "./tipi";
import { both, life, scaled, STATES } from "../motore/states";
import { eyesFocus, eyesOpen } from "../motore/eyes";
import { clamp, damped, ease, lerp, noise, pulse, smoothstep, type Vec2 } from "../motore/math";

// ---------------------------------------------------------------------------
// I segni del terminale (unità di volti.ts: posizioni in altezze d'occhio, spessore in larghezze)

/** La freccia `>` (o `<` con dir -1) col vertice in (x, y), grande `s`. */
const freccia = (x: number, y: number, s: number, dir = 1): Vec2[] => [
  [x - 0.14 * s * dir, y + 0.25 * s],
  [x + 0.14 * s * dir, y],
  [x - 0.14 * s * dir, y - 0.25 * s],
];
/** Una riga orizzontale da x0 a x1, come tratto di tre punti. */
const riga = (x0: number, x1: number, y: number): Vec2[] => [[x0, y], [(x0 + x1) / 2, y], [x1, y]];
const PROMPT = (): TrattoOcchio => ({ pts: freccia(0, 0.05, 1.04), w: 0.78 });
const CURSORE = (x0 = -0.19, x1 = 0.19): TrattoOcchio => ({ pts: riga(x0, x1, -0.3), w: 0.78 });
const occhio = (tratti: TrattoOcchio[]) => ({ tratti });
const segni = (l: TrattoOcchio[], r: TrattoOcchio[]): PoseBot["segni"] => [occhio(l), occhio(r)];

/** Il cursore a blocco `▮` (occupato), alto e stretto, così resta un blocco anche con gli occhi concentrati. */
const BLOCCO = { rettangoli: [{ x: 0, y: 0.0, hw: 0.62, hh: 0.4, rx: 0.24 }] };
/** `-`: l'occhio chiuso del terminale. */
const CHIUSO = (): TrattoOcchio => ({ pts: riga(-0.22, 0.22, -0.02), w: 0.7 });

const corpo = (pose: PoseBot, squash: number) => {
  pose.sy -= squash;
  pose.sx += squash * 0.55;
};

// ---------------------------------------------------------------------------
// Comando · Esegue

function esegue(t: number, T: number, p: PersonaBot): PoseBot {
  const pose: PoseBot = life(T, p);
  // un solo impulso all'ingresso: si china e si schiaccia appena, poi torna morbido
  const colpo = pulse(t, 0.2, 0.11);
  const torna = t > 0.32 ? damped(t - 0.32, 0.014, 7, 15) : 0;
  corpo(pose, 0.04 * colpo - torna);
  // poi testa dritta e ferma: niente deriva della testa, solo respiro, battiti e micro-sguardi
  pose.yaw = 0;
  pose.pitch = -5 - 3 * colpo;
  pose.roll = p.tilt;
  pose.y -= 0.006 * colpo;
  pose.gv += -0.045;
  pose.eyes = eyesFocus(p.style);
  if (p.volto === "terminale") {
    // > >: una freccia per occhio, che spingono appena con l'impulso
    const dx = 0.06 * colpo;
    pose.segni = segni([{ pts: freccia(dx, 0.05, 1.04), w: 0.78 }], [{ pts: freccia(dx, 0.05, 1.04), w: 0.78 }]);
  }
  return pose;
}

// ---------------------------------------------------------------------------
// Strumento · Ribalta (il motore), Terminale occupato

function ribalta(t: number, T: number, p: PersonaBot): PoseBot {
  // un giro del motore (1,22 s), poi due secondi d'appoggio col volto in vista
  const GIRO = 1.2 / p.tempo;
  const P = GIRO + 2 / p.tempo;
  const ph = t - Math.floor(t / P) * P;
  const pose: PoseBot = STATES.working.pose(Math.min(ph, GIRO), T, p);
  pose.decor = pose.decor.filter((d) => d.kind !== "chip");
  if (p.volto === "terminale") pose.segni = [occhio([PROMPT()]), BLOCCO];
  return pose;
}

// ---------------------------------------------------------------------------
// Strumento · Martella

// ---------------------------------------------------------------------------
// Compatta · Impacchetta

function impacchetta(t: number, T: number, p: PersonaBot): PoseBot {
  const pose: PoseBot = life(T, p);
  const C = 4.2 / p.tempo;
  const c = t - Math.floor(t / C) * C;
  // fasi: fiato, schiaccia, stringi, tiene, riapri, riposo
  const A = 0.45;
  const B = 1.05;
  const D = 1.55;
  const E = 2.25;
  const F = 2.75;
  const fiato = smoothstep(0, A, c) * (1 - smoothstep(A, A + 0.12, c));
  const giu = ease.inOutCubic(clamp((c - A) / (B - A)));
  const stretto = ease.inOutCubic(clamp((c - B) / (D - B)));
  const apri = c < E ? 0 : ease.outBack(clamp((c - E) / (F - E)));
  const dentro = 1 - apri;
  // forma: alto e largo prima (si schiaccia), poi stretto in un pacchetto
  const sy = lerp(lerp(1, 0.64, giu), 0.74, stretto);
  const sx = lerp(lerp(1, 1.16, giu), 0.76, stretto);
  pose.sy = lerp(pose.sy, sy, dentro) + 0.035 * fiato;
  pose.sx = lerp(pose.sx, sx, dentro) - 0.01 * fiato;
  pose.hz = lerp(1, 0.8, stretto * dentro);
  pose.rk = lerp(1, 0.55, stretto * dentro);
  const atterra = c >= F ? damped(c - F, 0.05, 8, 17) : 0;
  corpo(pose, atterra);
  // sforzo: occhi stretti mentre schiaccia, socchiusi nel pacchetto
  const sforzo = smoothstep(A, A + 0.25, c) * (1 - smoothstep(E - 0.05, E + 0.25, c));
  const strizza = smoothstep(A, A + 0.2, c) * (1 - smoothstep(B - 0.1, B + 0.15, c));
  pose.lids = both(pose, Math.max(0.85 * strizza, 0.3 * sforzo));
  pose.eyes = scaled(eyesOpen(p.style, 1 + 0.12 * fiato), 1, 1 - 0.1 * sforzo);
  pose.gv += -0.02 * sforzo;

  if (p.volto === "terminale") {
    // >_ diventa - - mentre stringe: lo scambio avviene a occhi stretti
    const chiuso = c > A + 0.15 && c < E + 0.08;
    pose.segni = chiuso ? segni([CHIUSO()], [CHIUSO()]) : segni([PROMPT()], [CURSORE()]);
    if (c > E - 0.08 && c < E + 0.16) pose.lids = both(pose, 1 - Math.abs(c - E - 0.04) / 0.12);
  }
  return pose;
}

// ---------------------------------------------------------------------------
// Compatta · Piega

function piega(t: number, T: number, p: PersonaBot): PoseBot {
  const pose: PoseBot = life(T, p);
  const C = 4.2 / p.tempo;
  const c = t - Math.floor(t / C) * C;
  const PIEGHE = [0.3, 0.85, 1.4];
  const FOLD = 0.2;
  const APRI = 2.55;
  let fatte = 0;
  let step = 0;
  for (const at of PIEGHE) {
    const k = ease.inOutCubic(clamp((c - at) / FOLD));
    step += k;
    if (c >= at + FOLD) fatte++;
  }
  const apri = c < APRI ? 0 : ease.outBack(clamp((c - APRI) / 0.42));
  const lv = (step * (1 - apri)) / 3;
  // a fisarmonica, di lato: cambiano i mezzi lati (gli occhi restano grandi), si alza appena e gli spigoli si fanno vivi
  pose.hx = lerp(1, 0.62, lv);
  pose.hz = lerp(1, 0.86, lv);
  pose.hy = lerp(1, 1.07, lv);
  pose.y += (pose.hy - 1) * p.half[1];
  pose.rk = lerp(1, 0.6, lv);
  // ogni piega dà un colpetto da un lato e dall'altro, come il mantice
  PIEGHE.forEach((at, i) => {
    const k = clamp((c - at) / FOLD);
    if (k > 0 && c < APRI) pose.roll += (i % 2 ? 3 : -3) * Math.sin(Math.PI * k);
  });
  // lo scatto alla fine di ogni piega, e quello della riapertura
  let click = 0;
  for (const at of PIEGHE) click += damped(c - at - FOLD, 0.03, 10, 22);
  click += c >= APRI + 0.42 ? damped(c - APRI - 0.42, 0.06, 8, 17) : 0;
  corpo(pose, click);
  pose.y += 0.08 * Math.sin(Math.PI * clamp((c - APRI) / 0.42)) * (c >= APRI ? 1 : 0);
  // il pacchetto aspetta tranquillo, con un piccolo spostamento
  if (c > PIEGHE[2]! + FOLD && c < APRI) pose.x += 0.02 * noise(c * 3, p.seed + 81);
  pose.lids = both(pose, 0.4 * lv);
  // gli occhi si avvicinano con la faccia che si stringe
  const vicini = lerp(1, 0.74, lv);
  const base = eyesFocus(p.style);
  const stringi = (e: typeof base.l) => ({ ...e, pts: e.pts.map(([u, v]) => [u * vicini, v]) as typeof e.pts });
  pose.eyes = { l: stringi(base.l), r: stringi(base.r) };
  const largo = c >= APRI ? Math.sin(Math.PI * clamp((c - APRI) / 0.6)) : 0;
  if (largo > 0) pose.eyes = scaled(pose.eyes, 1 + 0.14 * largo);

  if (p.volto === "terminale") {
    // occupato dalla prima piega alla riapertura; si torna al cursore a metà del rimbalzo
    const occupato = fatte > 0 && c < APRI + 0.12;
    pose.segni = occupato ? [occhio([PROMPT()]), BLOCCO] : segni([PROMPT()], [CURSORE()]);
  }
  return pose;
}

export const ANIMAZIONE: Animazione = {
  id: "lavora",
  nome: "Lavora, comando, compatta",
  stati: {
    running: [
      { nome: "Esegue", blinkIn: true, segue: 0.15, pose: esegue },
    ],
    working: [
      { nome: "Ribalta", blinkIn: false, segue: 0.2, pose: ribalta },
    ],
    progress: [
      { nome: "Impacchetta", blinkIn: true, blend: 0.4, segue: 0.1, pose: impacchetta },
      { nome: "Piega", blinkIn: true, blend: 0.4, segue: 0.1, pose: piega },
    ],
  },
};
