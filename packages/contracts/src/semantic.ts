import { z } from "zod";
export { HISTORY_NAME, HISTORY_VERSION } from "../../shared/src/history-version";

/**
 * Search by meaning, run on the person's machine: which engine, whether it is
 * indexing. Off until the person chooses an engine, since most need a download.
 */
export const semanticSettingsSchema = z.object({
  engine: z.string().max(64).nullable().default(null),
  paused: z.boolean().default(false),
});
export type SemanticSettings = z.infer<typeof semanticSettingsSchema>;

export * from "./semantic-engines";

/** The questions behind `measured.ranks`: written without the words of what they look for. */
export const BENCHMARK_QUESTIONS: readonly string[] = [
  "macchina virtuale nel cloud per far lavorare i bot",
  "perché l'app si chiudeva creando una biforcazione di una conversazione enorme",
  "grafici interattivi disegnati dentro la conversazione",
  "mettere da parte un messaggio per riprenderlo più tardi",
  "documenti tipo Notion aperti a fianco della conversazione",
  "parlare al computer e vedere il testo comparire in una capsula",
  "il piano più costoso di Anthropic ha il limite delle cinque ore?",
  "barra di input con effetto vetro scuro e angoli morbidi",
  "il figlio punta al padre invece di duplicare i dati",
  "inviare messaggi ai clienti sull'app di messaggistica di Meta",
  "chiamata vocale in tempo reale con il modello",
  "come ripartire dopo aver finito la quota dell'abbonamento",
  "nascondere le credenziali da quello che leggono gli agenti",
  "cambiare l'aspetto dell'app con colori e sfondi personalizzati",
  "azienda che noleggia attrezzature: importazione dei loro dati",
  "why did the app crash while forking a long conversation",
  "virtual machine in the cloud for the bots",
  "hide credentials from what the agents read",
];
/** Search by words alone, measured with the engines. */
export const WORDS_MEASURED = {
  found: 12,
  answers: 48,
  searchMs: 142,
  ranks: [9, 0, 1, 0, 3, 1, 1, 1, 7, 1, 1, 0, 0, 2, 7, 1, 0, 0],
} as const;
/**
 * How long a first index should take elsewhere, from what it took here: proportions
 * reasoned from single-core speed against the M5 Pro's efficiency cores, not measures.
 */
export function indexEstimate(seconds: number) {
  const minutes = (factor: number) => Math.max(1, Math.round((seconds * factor) / 60));
  return { m1: minutes(2.2), laptop: [minutes(1.3), minutes(2.5)] as const, old: minutes(4.5) };
}

export interface SemanticEngineStatus {
  id: string;
  /** Why it cannot run here; absent when it can. */
  unavailable?: string;
  installed: boolean;
  download?: { received: number; total: number };
  downloadError?: string;
  modelBytes: number;
  indexBytes: number;
  indexed: number;
  /** The last time it was tried on this person's own chats. */
  benchmark?: HistoryBenchmark;
}
/** Their own messages asked to the index: how many got back the answer they received. */
export interface HistoryBenchmark {
  at: number;
  asked: number;
  found: number;
  medianRank: number;
  /** One question, embedding and scoring. */
  medianMs: number;
}
export type SemanticPhase = "off" | "downloading" | "indexing" | "paused" | "ready" | "failed";
export interface SemanticStatus {
  engine: string | null;
  phase: SemanticPhase;
  /** Messages in the index, and how far through the history it has gone (0 to 1). */
  indexed: number;
  share: number;
  /** The last row of the history it has reached, by `ord`. */
  cursor?: number;
  /** Measured while indexing, per second. */
  pace?: number;
  /** The process doing the work: memory it holds now, in bytes. */
  memory?: number;
  error?: string;
  engines: SemanticEngineStatus[];
}
export interface HistorySearchChain {
  id: string;
  bound: number;
}
/** Where a ranked search may look. Without chains, every chat but those excluded. */
export interface HistorySearchScope {
  chains?: HistorySearchChain[][];
  exclude: string[];
  /** Only these kinds; `dialog` is the person's and the main agent's messages. */
  kinds?: string[];
  dialog?: boolean;
}
export interface HistorySearchHit {
  id: string;
  /** The chat that shows it to this reader. */
  chat: string;
  by: "words" | "meaning" | "both";
}

/** One box of the map of the chats: what it weighs, and without the copies old forks hold. */
export interface HistoryMapEntry {
  name: string;
  bytes: number;
  records: number;
  uniqueBytes: number;
  uniqueRecords: number;
  children?: HistoryMapEntry[];
}
export interface HistoryChatEntry {
  id: string;
  title: string;
  provider: string;
  project: string;
  /** A fork that copied its parent, from before forks shared it. */
  copied: boolean;
  bytes: number;
  records: number;
  tools: number;
  subagents: number;
  dialogue: number;
  thinking: number;
}
export interface HistoryMosaicChat {
  id: string;
  title: string;
  project: string;
  provider: string;
  /** Where each message is in the history, by `ord`: the first, then the distance from the one before. */
  steps: number[];
}
/** Measured in the background, from a read of every record (packages/semantic/src/measure.ts). */
export interface HistoryContents {
  at: number;
  seconds: number;
  chats: number;
  projects: number;
  forks: { copied: number; shared: number };
  records: number;
  bytes: number;
  copies: { bytes: number; records: number };
  /** What search by meaning reads: different messages long enough to mean something. */
  dialogue: { messages: number; bytes: number };
  made: HistoryMapEntry[];
  perChat: HistoryChatEntry[];
  /** Each chat's messages, as Vector would read them: what the mosaic draws. */
  mosaic: HistoryMosaicChat[];
  /** From the receipts every agent's read leaves. */
  reads: { total: number; searches: number; empty: number; opened: number; medianRank: number; providers: Record<string, number> };
}
export interface HistoryDisk {
  at: number;
  seconds: number;
  /** The database file with its write-ahead log. */
  file: number;
  groups: { name: string; parts: { name: string; bytes: number; note?: string }[] }[];
}
export interface HistoryMapState {
  contents: HistoryContents | null;
  disk: HistoryDisk | null;
  measuring: ("contents" | "disk")[];
}
export type HistoryLogEvent = { at: number } & (
  | { type: "search"; mode: "words" | "any" | "meaning" | "closest"; query: string; chat: string; provider: string; engine: string | null; hits: number; ms: number; fellBack?: boolean }
  | { type: "opened"; rank: number; by?: string; query: string; chat: string; provider: string }
  | { type: "refused"; chat: string; provider: string; reason: string }
  | { type: "index"; engine: string; messages: number; added: number; seconds: number; pace?: number; memory?: number }
  | { type: "download"; engine: string; bytes: number; seconds: number; error?: string }
  | { type: "engine"; from: string | null; to: string | null }
  | { type: "process"; event: "died" | "gave up"; detail: string }
  | { type: "benchmark"; engine: string; asked: number; found: number; medianRank: number; medianMs: number }
  | { type: "measure"; what: "contents" | "disk"; seconds: number }
);
/** The event as written, before it gets its time. */
export type HistoryLogEntry = HistoryLogEvent extends infer E ? (E extends { at: number } ? Omit<E, "at"> : never) : never;
