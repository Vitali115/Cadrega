/*
 * Ragiona (thinking): il Bot ragiona, pianifica, fissa obiettivi. Si vede anche
 * per minuti: un loop calmo, fatto solo di corpo e di occhi.
 *
 * «Assorto»: lo sguardo sale da una parte e si perde, la testa si inclina lenta
 * con lui, il respiro rallenta; ogni tanto una pausa: torna al centro, appena
 * più basso, con le palpebre a metà.
 *
 * Terminale: il `>` resta fermo, il cursore `_` acceso fisso, che si spegne per un
 * momento lento a ogni cambio di pensiero.
 */
import type { Animazione, PersonaBot, PoseBot, TrattoOcchio } from "./tipi";
import { both, follow, life, scaled } from "../motore/states";
import { eyesOpen } from "../motore/eyes";
import { clamp, ease, hash, lastEvent, lerp, noise, schedule } from "../motore/math";

const TAU = Math.PI * 2;

/** Il > del terminale, come in volti.ts (unità dell'altezza dell'occhio). */
const PROMPT: TrattoOcchio = { pts: [[-0.15, 0.31], [0.15, 0.05], [-0.15, -0.21]], w: 0.78 };

/** I calendari dei pensieri, uno per Bot: costruirli costa, si tengono. */
const calendari = new Map<string, ReturnType<typeof schedule>>();
const calendario = (seed: number, min: number, max: number) => {
  const key = `${seed}:${min}:${max}`;
  let s = calendari.get(key);
  if (!s) calendari.set(key, (s = schedule(seed, min, max, 900)));
  return s;
};

/** Il pensiero in corso: indice, secondi da quando è cominciato, e quanto è arrivato il passaggio dal precedente. */
function pensieroIn(t: number, p: PersonaBot, salt: number) {
  const cal = calendario(p.seed + salt, 4.2 / p.tempo, 7.5 / p.tempo);
  const ev = lastEvent(cal, t);
  const i = ev ? ev.index : -1;
  const da = ev ? t - ev.at : t + 10;
  const k = ev ? ease.inOutSine(clamp(da / 1.1)) : 1;
  return { i, da, k, nuovo: !!ev };
}

/** Un battito lento, più lungo di quelli di sempre. */
const battitoLento = (d: number) => (d < 0 || d > 0.62 ? 0 : d < 0.18 ? ease.inOutSine(d / 0.18) : d < 0.3 ? 1 : 1 - ease.inOutSine((d - 0.3) / 0.32));

/** Un respiro più lento e un poco più ampio di quello di fondo. */
function respiroLento(pose: PoseBot, t: number) {
  const b = Math.sin((TAU * t) / 5.6);
  pose.y += 0.01 * b;
  pose.sy += 0.012 * b;
  pose.sx -= 0.006 * b;
}

/** Terminale: > fermo, cursore acceso fisso; si spegne per un momento quando cambia pensiero. */
function cursore(pose: PoseBot, p: PersonaBot, nuovo: boolean, da: number) {
  if (p.volto !== "terminale") return;
  const spento = nuovo && da > 0.15 && da < 1.05;
  pose.segni = [{ tratti: [PROMPT] }, spento ? {} : { tratti: [{ pts: [[-0.19, -0.3], [0, -0.3], [0.19, -0.3]], w: 0.78 }] }];
}

// ---------------------------------------------------------------------------
// Assorto

interface Meta {
  gu: number;
  gv: number;
  roll: number;
  /** Una pausa: al centro, appena giù, palpebre a metà. */
  pausa: number;
}

function meta(i: number, seed: number): Meta {
  if (i < 0) return { gu: -0.08, gv: 0.1, roll: -1, pausa: 0 };
  const pausa = i > 0 && hash(i, seed + 73) < 0.22 ? 1 : 0;
  if (pausa) return { gu: 0.01, gv: -0.02, roll: 0, pausa };
  // cambia lato quasi sempre, così lo sguardo vaga di qua e di là
  const lato = (i % 2 === 0 ? -1 : 1) * (hash(i, seed + 72) < 0.2 ? -1 : 1);
  return { gu: lato * (0.08 + 0.05 * hash(i, seed + 74)), gv: 0.09 + 0.04 * hash(i, seed + 75), roll: lato, pausa };
}

function assorto(t: number, T: number, p: PersonaBot): PoseBot {
  const pose: PoseBot = life(T, p);
  const { i, da, k, nuovo } = pensieroIn(t, p, 701);
  const a = meta(i - 1, p.seed);
  const b = meta(i, p.seed);
  const pausa = lerp(a.pausa, b.pausa, k);

  // lo sguardo arriva piano e poi deriva appena, come chi guarda nel vuoto
  pose.gu += lerp(a.gu, b.gu, k) + 0.012 * noise(t * 0.3, p.seed + 76);
  pose.gv += lerp(a.gv, b.gv, k) + 0.01 * noise(t * 0.26, p.seed + 77);
  pose.eyes = scaled(eyesOpen(p.style), 0.96, lerp(0.92, 0.8, pausa));
  follow(pose, 0.75);
  pose.roll += lerp(a.roll, b.roll, k) * 6;
  respiroLento(pose, t);
  pose.lids = both(pose, 0.28 * pausa);
  // un battito lento copre i cambi di pensiero
  if (nuovo) pose.lids = both(pose, battitoLento(da - 0.2));
  cursore(pose, p, nuovo, da);
  return pose;
}

export const ANIMAZIONE: Animazione = {
  id: "ragiona",
  nome: "Ragiona",
  stati: {
    thinking: [
      { nome: "Assorto", blinkIn: true, segue: 0.12, blend: 0.5, pose: assorto },
    ],
  },
};
