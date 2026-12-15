/*
 * Scrive (streaming) e Modifica file (coding). Il movimento viene dal corpo e
 * dagli occhi; il terminale resta `>_`.
 *
 * Scrive · «Tre blocchi»: il Bot si scioglie in tre blocchi che saltano come i
 * puntini di chi scrive (lo stato `writing` del motore), uguale per tutti i volti.
 *
 * Modifica file · «Chino»: chino sul codice, colpi lenti e calmi: si solleva
 * appena, scende, si assesta. Ogni quattro colpi alza lo sguardo sul lavoro e
 * batte le ciglia. Terminale: `>` e il cursore a blocco `▮` (occupato) che a ogni
 * colpo si abbassa appena.
 *
 * Tutto è una funzione pura del tempo; i ritmi vengono dal seme del Bot.
 */
import type { Vec2 } from "../motore/math";
import { clamp, damped, ease, lerp, smoothstep } from "../motore/math";
import { STATES, both, follow, life, scaled } from "../motore/states";
import { eyesFocus } from "../motore/eyes";
import type { Animazione, PersonaBot, PoseBot, RettOcchio } from "./tipi";

// ---------------------------------------------------------------------------
// I segni del terminale (unità d'occhio come in volti.ts)

const W_TERMINALE = 0.78;
const PROMPT: Vec2[] = [[-0.15, 0.31], [0.15, 0.05], [-0.15, -0.21]];
const prompt = (dy = 0) => ({ pts: PROMPT.map(([x, y]) => [x, y + dy] as Vec2), w: W_TERMINALE });
/** Il cursore a blocco `▮`, appoggiato sulla riga del `_`: alto `h` (mezza altezza, in altezze d'occhio). */
const blocco = (h: number): RettOcchio => ({ x: 0, y: -0.38 + h, hw: 0.56, hh: h, rx: 0.22 });

// ---------------------------------------------------------------------------
// Modifica file · 0 «Chino»: colpi lenti e calmi, e ogni quattro uno sguardo sul lavoro.

function chino(t: number, T: number, p: PersonaBot): PoseBot {
  const pose: PoseBot = life(T, p);
  const P = 1.5 / p.tempo;
  const GROUP = 4;
  const REST = 1.6 / p.tempo;
  const G = GROUP * P + REST;
  const gt = t - Math.floor(t / G) * G;
  const inPausa = gt >= GROUP * P;
  const st = inPausa ? gt - (GROUP - 1) * P : gt - Math.floor(gt / P) * P;
  // il colpo: si solleva piano (0,6 s), scende morbido (0,16 s), si assesta
  const SU = 0.6 / p.tempo;
  const GIU = 0.16;
  let lift = 0;
  let squash = 0;
  let dopo = -1;
  if (st < SU) lift = ease.inOutSine(st / SU);
  else if (st < SU + GIU) lift = 1 - ease.inCubic((st - SU) / GIU);
  else {
    dopo = st - SU - GIU;
    squash = 0.05 * Math.exp(-dopo * 9) - damped(dopo, 0.015, 8, 18) * smoothstep(0.04, 0.08, dopo);
  }
  if (inPausa && st >= SU + GIU + 0.9) squash = 0;
  const colpo = dopo >= 0 ? Math.exp(-dopo * 7) : 0;
  pose.y += 0.04 * lift;
  pose.pitch += -9 + 4 * lift - 3 * colpo;
  pose.sy -= squash;
  pose.sx += squash * 0.55;

  // la pausa: alza lo sguardo sul lavoro, annuisce piano e batte le ciglia
  const pausa = inPausa ? Math.sin(Math.PI * clamp((gt - GROUP * P) / REST)) : 0;
  const guarda = ease.inOutSine(clamp(pausa * 1.4));
  pose.pitch += 6 * guarda;
  const fine = G - 0.35;
  pose.lids = both(pose, gt > fine - 0.24 && gt < fine ? Math.sin(Math.PI * ((gt - fine + 0.24) / 0.24)) : 0);
  pose.gv += lerp(-0.07, 0.01, guarda);
  pose.gu += 0.03 * Math.sin((Math.PI * 2 * t) / 9) * (1 - guarda);
  follow(pose, 0.3);

  if (p.volto === "terminale") {
    // `>` e il cursore a blocco: occupato, a ogni colpo si abbassa appena e torna
    const h = 0.3 - 0.06 * colpo + 0.02 * lift;
    pose.segni = [{ tratti: [prompt(-0.03 * colpo)] }, { rettangoli: [blocco(h)] }];
    return pose;
  }
  pose.eyes = scaled(eyesFocus(p.style), 1, (0.82 - 0.14 * colpo + 0.12 * guarda) / 0.78);
  return pose;
}

// ---------------------------------------------------------------------------

export const ANIMAZIONE: Animazione = {
  id: "scrive",
  nome: "Scrive e modifica file",
  stati: {
    streaming: [
      { nome: "Tre blocchi", blinkIn: true, segue: 0.2, pose: (t, T, p) => STATES.writing.pose(t, T, p) as PoseBot },
    ],
    coding: [{ nome: "Chino", blinkIn: true, segue: 0.12, pose: chino }],
  },
};
