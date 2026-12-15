import type { DictationCleanupLevel, DictationEngine, VoiceEngineStatus } from "./voice-engines";

/**
 * What the dictation's own routes answer (the core's /voice/transcribe and
 * /voice/clean, and the command `dictation.engines`). Kept apart from
 * voice-engines.ts, which the voice mode shares.
 */

/** One clip transcribed: its words, and who heard them. */
export interface DictationTranscript {
  text: string;
  engine: DictationEngine;
}

/** Why an engine did not transcribe; `cancelled` is the person's own stop. */
export type DictationFailureKind = "signedOut" | "expired" | "unavailable" | "rejected" | "timeout" | "network" | "failed" | "cancelled";

/** A transcription that failed, as the capsule reads it. */
export interface DictationFailureInfo {
  error: string;
  engine?: DictationEngine;
  failure?: DictationFailureKind;
}

/** The cleanup's answer: the text to put in the composer, and what happened to it. */
export interface DictationCleanup {
  /** What goes in the composer: the cleaned text, or what was said when it was refused. */
  text: string;
  /** What was said, word for word, for the way back. */
  raw: string;
  cleaned: boolean;
  /**
   * The cleanup changed the text beyond case and sentence punctuation (words
   * deleted, or anything else). Such a text is never sent unseen: it lands in the
   * composer with «Originale», even when the dictation was ended with Send.
   */
  removed?: boolean;
  /**
   * Why the raw text went in: off, too long, a reply that was not the dictation
   * rewritten, past the time allowed, or the cleaner failed. Said in the capsule.
   */
  kept?: "off" | "empty" | "tooLong" | "refused" | "timeout" | "failed" | "unavailable";
  /** The failure in plain Italian, when there was one. */
  reason?: string;
  /** Who cleaned (a provider), with which model, at which level, how long it took. */
  provider?: string;
  model?: string;
  level?: DictationCleanupLevel;
  ms?: number;
  /** What the rewrite used, as its provider reported it (tokens; dollars when it says). */
  usage?: { inputTokens?: number; outputTokens?: number; costUsd?: number };
}

/** `dictation.engines`: who can transcribe here, and who can clean. */
export interface DictationEngines {
  engines: VoiceEngineStatus[];
  /** The cleanup's providers, fastest first; `models` lists what each can use. */
  cleanup: VoiceEngineStatus[];
  /** The provider the cleanup uses when Settings names none: the fastest available. */
  defaultCleanup?: string;
}

/** What a transcription request may say beyond the clip. */
export interface DictationRequestOptions {
  /** Forces an engine for this clip (the capsule's «Riprova con ChatGPT»); otherwise Settings decide. */
  engine?: DictationEngine;
  /** A cancel: the engine stops (its CLI is killed, its socket closed). */
  signal?: AbortSignal;
}
