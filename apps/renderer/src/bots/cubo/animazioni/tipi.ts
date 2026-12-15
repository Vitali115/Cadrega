/*
 * I tipi comuni delle animazioni del Bot Cubo. Ogni file di questa cartella ne
 * esporta una `Animazione`; il registro (registro.ts) le mette insieme e il
 * motore dei Bot (../motoreBot.ts) le suona.
 */
import type { Vec2 } from "../motore/math";
import type { Persona, Pose } from "../motore/states";
import type { VoltoId } from "../volti";

/**
 * Gli stati dei Bot di Cadrega 3, come li decide apps/renderer/src/bots/botState.ts:
 *
 * - idle       fermo, nessun turno
 * - waiting    aspetta la persona (un'approvazione, una domanda)
 * - streaming  scrive il testo della risposta
 * - thinking   ragiona (anche piano e obiettivi)
 * - orbit      lavora con altri agenti (sotto-agenti, Orchestra)
 * - running    esegue un comando
 * - reading    legge un file o un'immagine
 * - coding     modifica un file
 * - searching  cerca (nel codice o sul web)
 * - progress   compatta il contesto
 * - working    uno strumento qualsiasi (MCP e altri)
 * - sending    ha appena mandato un messaggio a un altro Bot (momento di 1,6 s)
 * - receiving  ha appena ricevuto un messaggio da un altro Bot (1,2 s)
 * - done       turno finito bene (si vede 8 s, poi fermo)
 * - failed     turno finito male (8 s, poi fermo)
 */
export type StatoBot =
  | "idle"
  | "waiting"
  | "streaming"
  | "thinking"
  | "orbit"
  | "running"
  | "reading"
  | "coding"
  | "searching"
  | "progress"
  | "working"
  | "sending"
  | "receiving"
  | "done"
  | "failed";

export const STATI_BOT: StatoBot[] = ["idle", "waiting", "streaming", "thinking", "orbit", "running", "reading", "coding", "searching", "progress", "working", "sending", "receiving", "done", "failed"];

export const NOMI_STATI: Record<StatoBot, string> = {
  idle: "Fermo",
  waiting: "Ti aspetta",
  streaming: "Scrive",
  thinking: "Ragiona",
  orbit: "Agenti",
  running: "Comando",
  reading: "Legge",
  coding: "Modifica file",
  searching: "Cerca",
  progress: "Compatta",
  working: "Strumento",
  sending: "Manda",
  receiving: "Riceve",
  done: "Fatto",
  failed: "Errore",
};

/** Il carattere del Bot: quello del motore più il volto, così un'animazione può fare cose diverse per Terminale. */
export interface PersonaBot extends Persona {
  volto: VoltoId;
}

/** Un tratto di un segno: punti in unità dell'altezza dell'occhio, spessore in unità della sua larghezza (come in volti.ts). */
export interface TrattoOcchio {
  pts: Vec2[];
  w: number;
}
/** Un rettangolo dell'occhio (come in volti.ts): centro e mezza altezza in altezze d'occhio, mezza larghezza in larghezze, raggio come quota di hw. */
export interface RettOcchio {
  x: number;
  y: number;
  hw: number;
  hh: number;
  rx: number;
  cornice?: number;
}

/**
 * La posa di Cadrega: quella del motore più `segni`, per questo fotogramma i
 * segni degli occhi al posto di quelli del volto (per esempio il cursore del
 * terminale che lampeggia). Ogni occhio: tratti OPPURE rettangoli. La GPU ne
 * disegna al massimo un tratto di 3 punti + 2 segmenti, oppure 2 rettangoli.
 */
export type PoseBot = Pose & {
  segni?: [{ tratti?: TrattoOcchio[]; rettangoli?: RettOcchio[] }, { tratti?: TrattoOcchio[]; rettangoli?: RettOcchio[] }];
};

/** Una variante di uno stato: una funzione pura del tempo, come gli stati del motore. */
export interface Variante {
  /** Un nome breve, per riconoscere la variante. */
  nome: string;
  /** `t` dall'ingresso nello stato, `T` assoluto; `p` il carattere del Bot (con il volto). */
  pose: (t: number, T: number, p: PersonaBot) => PoseBot;
  /** Gli stati a tempo tornano da soli a `next` dopo `duration` secondi. */
  duration?: number;
  next?: StatoBot;
  /** Entrando, un battito di ciglia copre il cambio (non dove gli occhi fanno altro). */
  blinkIn: boolean;
  /** Durata della fusione entrando (0,32 s se manca). */
  blend?: number;
  /** Quanto lo sguardo segue il cursore in questo stato, da 0 a 1 (0,4 se manca). */
  segue?: number;
}

/** Quello che esporta il file di un'animazione. */
export interface Animazione {
  id: string;
  nome: string;
  /** Per ogni stato che cura, le sue varianti: il motore ne sceglie una a ogni ingresso (a rotazione). */
  stati: Partial<Record<StatoBot, Variante[]>>;
}
