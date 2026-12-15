/*
 * Il registro: tutte le animazioni, stato per stato. Dove uno stato non avesse
 * varianti vale quello del motore che gli somiglia di più.
 */
import { STATES as MOTORE, type CubeState } from "../motore/states";
import { ANIMAZIONE as attende } from "./attende";
import { ANIMAZIONE as cerca } from "./cerca";
import { ANIMAZIONE as fatto } from "./fatto";
import { ANIMAZIONE as fermo } from "./fermo";
import { ANIMAZIONE as insieme } from "./insieme";
import { ANIMAZIONE as lavora } from "./lavora";
import { ANIMAZIONE as legge } from "./legge";
import { ANIMAZIONE as ragiona } from "./ragiona";
import { ANIMAZIONE as scrive } from "./scrive";
import { STATI_BOT, type Animazione, type StatoBot, type Variante } from "./tipi";

export const ANIMAZIONI: Animazione[] = [fermo, ragiona, scrive, legge, cerca, lavora, insieme, attende, fatto];

/** Lo stato del motore che fa le veci di uno stato senza varianti. */
const RISERVA: Record<StatoBot, CubeState> = {
  idle: "idle",
  waiting: "idle",
  streaming: "writing",
  thinking: "reasoning",
  orbit: "reasoning",
  running: "working",
  reading: "reading",
  coding: "pen",
  searching: "searching",
  progress: "reasoning",
  working: "working",
  sending: "idle",
  receiving: "idle",
  done: "done",
  failed: "idle",
};

const daMotore = (s: CubeState): Variante => {
  const def = MOTORE[s];
  return {
    nome: s,
    pose: def.pose,
    ...(def.duration ? { duration: def.duration, next: "idle" as const } : {}),
    blinkIn: def.blinkIn,
    ...(def.blend ? { blend: def.blend } : {}),
  };
};

/** Un nome qualsiasi portato su uno stato dei Bot (fermo se non lo è). */
export const statoDi = (nome: string): StatoBot => ((STATI_BOT as readonly string[]).includes(nome) ? (nome as StatoBot) : "idle");

/** Le varianti di ogni stato. */
export function variantiDi(stato: StatoBot): Variante[] {
  for (const a of ANIMAZIONI) {
    const v = a.stati[stato];
    if (v && v.length) return v;
  }
  return [daMotore(RISERVA[stato])];
}
