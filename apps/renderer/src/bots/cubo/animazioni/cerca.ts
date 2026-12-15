/*
 * Cerca (searching): il Bot cerca nel codice o sul web. Tutto viene dal corpo e
 * dagli occhi.
 *
 * «Esplora»: lo sguardo va da un posto all'altro, la testa segue; a ogni posto
 * una pausa con gli occhi appena stretti, a fuoco. Dopo qualche posto, il piccolo
 * «trovato»: gli occhi si aprono e un saltello leggero.
 *
 * Terminale: `>_`, il cursore lampeggia piano mentre cerca e resta acceso fermo
 * sul trovato.
 */
import type { Animazione, PoseBot, PersonaBot, TrattoOcchio } from "./tipi";
import { life, scaled } from "../motore/states";
import { eyesOpen } from "../motore/eyes";
import { clamp, damped, ease, hash, lerp, smoothstep, type Vec2 } from "../motore/math";

// il volto del terminale (volti.ts), con il cursore acceso o spento
const PROMPT: TrattoOcchio = { pts: [[-0.15, 0.31], [0.15, 0.05], [-0.15, -0.21]], w: 0.78 };
const CURSORE: TrattoOcchio = { pts: [[-0.19, -0.3], [0, -0.3], [0.19, -0.3]], w: 0.78 };
/** Il cursore lampeggia piano mentre cerca e resta acceso sul trovato. */
function term(pose: PoseBot, t: number, found: number) {
  const acceso = found > 0.01 || t % 1.2 < 0.75;
  pose.segni = [{ tratti: [PROMPT] }, acceso ? { tratti: [CURSORE] } : {}];
}

/** Il trovato: gli occhi si aprono, un saltello leggero e l'atterraggio morbido. */
function trovato(pose: PoseBot, p: PersonaBot, f: number, dur: number) {
  const open = ease.outBack(clamp(f / 0.25)) * (1 - smoothstep(dur - 0.35, dur, f));
  const hop = Math.sin(Math.PI * clamp((f - 0.08) / 0.42));
  pose.eyes = scaled(eyesOpen(p.style, 1.1), 1 + 0.1 * open);
  pose.lids = [Math.min(pose.lids[0], 0.05), Math.min(pose.lids[1], 0.05)];
  pose.y += 0.045 * hop;
  pose.sy += 0.03 * hop + damped(f - 0.5, -0.025, 7, 16);
  pose.sx -= 0.015 * hop;
  pose.pitch += 3 * open;
  return open;
}

// ---------------------------------------------------------------------------
// Esplora: posti, pause, trovato

const POSTI = 4;
const MOVE = 0.5;
const FOUND = 1.4;

const posto = (i: number, seed: number): Vec2 => {
  const lato = i % 2 === 0 ? 1 : -1;
  return [lato * (0.06 + 0.08 * hash(i, seed + 81)), -0.03 + 0.1 * hash(i, seed + 82)];
};

function esplora(t: number, T: number, p: PersonaBot): PoseBot {
  const pose: PoseBot = life(T, p);
  const HOLD = 1.0 / p.tempo;
  const step = MOVE + HOLD;
  const cycle = POSTI * step + FOUND;
  const c = Math.floor(t / cycle);
  const lt = t - c * cycle;
  const base = c * POSTI;
  let g: Vec2;
  let found = 0;
  let focus = 0;
  if (lt < POSTI * step) {
    const i = Math.floor(lt / step);
    const st = lt - i * step;
    const k = ease.inOutCubic(clamp(st / MOVE));
    const a = posto(base + i - 1, p.seed);
    const b = posto(base + i, p.seed);
    g = [lerp(a[0], b[0], k), lerp(a[1], b[1], k)];
    focus = smoothstep(MOVE, MOVE + 0.3, st) * (1 - smoothstep(step - 0.2, step, st));
  } else {
    g = posto(base + POSTI - 1, p.seed);
    found = trovato(pose, p, lt - POSTI * step, FOUND);
  }
  pose.gu += g[0];
  pose.gv += g[1];
  if (found === 0) {
    pose.eyes = eyesOpen(p.style, 1 - 0.1 * focus);
    pose.lids = [Math.max(pose.lids[0], 0.14 * focus), Math.max(pose.lids[1], 0.14 * focus)];
  }
  pose.yaw += pose.gu * 85;
  pose.pitch += pose.gv * 60;
  pose.roll += -pose.gu * 8;
  if (p.volto === "terminale") term(pose, t, found);
  return pose;
}

export const ANIMAZIONE: Animazione = {
  id: "cerca",
  nome: "Cerca",
  stati: {
    searching: [
      { nome: "Esplora", blinkIn: true, segue: 0.15, pose: esplora },
    ],
  },
};
