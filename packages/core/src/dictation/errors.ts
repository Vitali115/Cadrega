import type { DictationEngine } from "@cadrega/contracts";

/**
 * Why an engine did not transcribe, so the capsule can say it and offer what
 * helps: `signedOut` and `expired` send the person to sign in, `unavailable`
 * says what is missing, `cancelled` is no failure at all.
 */
export type DictationFailure = "signedOut" | "expired" | "unavailable" | "rejected" | "timeout" | "network" | "failed" | "cancelled";

/** A failure of one engine, in plain Italian. Never carries a token or the audio. */
export class DictationError extends Error {
  constructor(
    message: string,
    /** Undefined when no engine could even be told (settings that cannot be read). */
    readonly engine: DictationEngine | undefined,
    readonly failure: DictationFailure = "failed",
  ) {
    super(message);
  }
}

/** Engine names as the person reads them in the capsule and in Settings. */
export const ENGINE_NAMES: Record<DictationEngine, string> = {
  codex: "ChatGPT",
  claude: "Claude",
  grok: "Grok",
  meta: "Meta",
  gemini: "Gemini",
};

/** An abort that came from the person (a cancel), told apart from a timeout. */
export function cancelled(signal: AbortSignal | undefined, engine: DictationEngine) {
  if (!signal?.aborted) return undefined;
  const reason = signal.reason as Error | undefined;
  return reason?.name === "TimeoutError"
    ? new DictationError(`${ENGINE_NAMES[engine]} non ha risposto in tempo.`, engine, "timeout")
    : new DictationError("Dettatura annullata.", engine, "cancelled");
}
