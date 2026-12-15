import type { DictationCleanup, DictationSettings, VoiceEngineStatus } from "@cadrega/contracts";
import { CLEANUP_MAX_CHARS, acceptCleanedDictation, cleanupInput, cleanupInstructions, dictationLanguage, removedWords } from "./prompts";

/** What one rewrite used, for the place the app counts usage. */
export interface CleanupUsage {
  inputTokens?: number;
  outputTokens?: number;
  /** What the provider says it cost, in dollars, when it says. */
  costUsd?: number;
}

/**
 * A model the person is signed in to, able to rewrite a dictation in one turn
 * with no tools. It never opens a chat or a turn of Cadrega's: each one talks
 * to its provider directly (an HTTP call, the Agent SDK, an app-server, a CLI).
 */
export interface Cleaner {
  /** A provider id: grok, claude, codex, meta. */
  provider: string;
  status(): Promise<VoiceEngineStatus>;
  clean(request: {
    system: string;
    input: string;
    model?: string;
    /** Only this account's models (a provider instance id), where the cleaner has accounts: a chat's title (titles.ts). */
    account?: string;
    maxTokens: number;
    signal: AbortSignal;
  }): Promise<{ output: string; model: string; usage?: CleanupUsage }>;
  /** Spawns what it needs while the person still speaks, so the rewrite starts at once. */
  prepare?(request: { system: string; model?: string }): Promise<void> | void;
  close?(): void;
  /** Ends what it started and resolves once every process of it has exited (titles, at the core's close). */
  drain?(): Promise<void>;
}

/**
 * Past this the raw text goes in and the capsule says so: the person never
 * waits on a cleanup. The target is about 1.5 s after the transcript for half a
 * minute of speech, which only Grok's fast model meets (about 1 s); Claude Haiku
 * and Codex's smallest model take 3–5 s (measured 15 November 2026), and the
 * person who chose one of them can still skip the wait from the capsule.
 */
export const CLEANUP_TIMEOUT_MS = 8_000;

/** Called with each rewrite's usage, where the app counts it (set by the core). */
export type UsageSink = (entry: { provider: string; model: string; usage: CleanupUsage }) => void;

/**
 * Cleans one dictation as Settings say. It never throws: off, too long, a
 * refused reply, a failure or the time running out all give the raw text back,
 * with the reason for the capsule to tell.
 */
export async function cleanDictation(
  raw: string,
  /** What the core needs of the cleanup settings; afterSend is the composer's. */
  settings: Omit<DictationSettings["cleanup"], "afterSend">,
  cleaners: Cleaner[],
  signal?: AbortSignal,
  sink?: UsageSink,
  timeoutMs = CLEANUP_TIMEOUT_MS,
  /** The language Settings name ("auto": told from the words themselves). */
  language = "auto",
): Promise<DictationCleanup> {
  const text = raw.trim();
  const kept = (why: NonNullable<DictationCleanup["kept"]>, reason?: string, extra: Partial<DictationCleanup> = {}): DictationCleanup => ({
    text,
    raw: text,
    cleaned: false,
    kept: why,
    ...(reason ? { reason } : {}),
    level: settings.level,
    ...extra,
  });
  if (!settings.enabled) return kept("off");
  if (!text) return kept("empty");
  if (text.length > CLEANUP_MAX_CHARS) return kept("tooLong", "La dettatura è troppo lunga per essere sistemata: resta come l'hai detta.");
  // One deadline from the moment the cleanup is asked, racing everything: the
  // check of who can clean, a cleaner that is still starting, its answer. Past
  // it the raw text goes in, and whatever comes later is dropped.
  const started = performance.now();
  const ms = () => Math.round(performance.now() - started);
  const stop = new AbortController();
  const until = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  let cleaner: Cleaner | undefined;
  const work = (async (): Promise<DictationCleanup> => {
    if (settings.provider) {
      cleaner = cleaners.find((c) => c.provider === settings.provider);
      const status = await cleaner?.status().catch(() => null);
      if (!cleaner || !status?.available)
        return kept("unavailable", status?.reason ?? "Chi doveva sistemare il testo non è disponibile: resta come l'hai detto.", { provider: settings.provider });
    } else {
      for (const candidate of cleaners)
        if ((await candidate.status().catch(() => null))?.available) {
          cleaner = candidate;
          break;
        }
      if (!cleaner) return kept("unavailable", "Nessun modello a cui hai accesso può sistemare il testo: resta come l'hai detto.");
    }
    const chosen = cleaner;
    if (until.aborted) return kept("failed", "Annullata.", { provider: chosen.provider, ms: ms() });
    try {
      const { output, model, usage } = await chosen.clean({
        system: cleanupInstructions(settings.level),
        input: cleanupInput(text, language !== "auto" ? language : dictationLanguage(text)),
        model: settings.provider === chosen.provider ? settings.model : undefined,
        maxTokens: Math.min(8_000, Math.ceil(text.length / 2) + 200),
        signal: until,
      });
      if (usage) sink?.({ provider: chosen.provider, model, usage });
      const used = usage ? { usage } : {};
      const cleaned = acceptCleanedDictation(text, output, settings.level);
      if (cleaned === null)
        return kept("refused", "La risposta non era il testo sistemato: resta come l'hai detto.", { provider: chosen.provider, model, ms: ms(), ...used });
      return { text: cleaned, raw: text, cleaned: true, removed: removedWords(text, cleaned), provider: chosen.provider, model, level: settings.level, ms: ms(), ...used };
    } catch (error) {
      // Our own sentence: a cleaner's error can carry its provider's words.
      return kept("failed", until.aborted ? "Annullata." : "Pulizia non riuscita: testo come detto.", { provider: chosen.provider, ms: ms() });
    }
  })();
  let timer: NodeJS.Timeout | undefined,
    onCancel: (() => void) | undefined;
  const late = new Promise<"timeout" | "cancelled">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), Math.round(timeoutMs));
    onCancel = () => resolve("cancelled");
    signal?.addEventListener("abort", onCancel, { once: true });
    if (signal?.aborted) resolve("cancelled");
  });
  try {
    const outcome = await Promise.race([work, late]);
    if (typeof outcome !== "string") return outcome;
    stop.abort(outcome === "timeout" ? new DOMException("Il tempo è scaduto.", "TimeoutError") : undefined);
    return outcome === "timeout"
      ? kept("timeout", `Il testo non era pronto dopo ${Math.round(timeoutMs / 1000)} secondi: resta come l'hai detto.`, { ...(cleaner ? { provider: cleaner.provider } : {}), ms: ms() })
      : kept("failed", "Annullata.", { ...(cleaner ? { provider: cleaner.provider } : {}), ms: ms() });
  } finally {
    clearTimeout(timer);
    if (onCancel) signal?.removeEventListener("abort", onCancel);
  }
}
