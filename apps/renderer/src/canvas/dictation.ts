import type { Client } from "@cadrega/client";
import { t } from "../i18n";
import { DictationTake } from "../voice/dictation";

export type DictationState = "idle" | "starting" | "recording" | "transcribing";

/**
 * The chat's dictation for the canvas, without React (voice/dictation.ts does
 * the work): the first toggle records the microphone, the next one has the core
 * transcribe it through the Codex session and hands the text to `onText`.
 * Nothing is ever sent; a failure is reported and its audio let go.
 */
export function createDictation(
  client: Client,
  cwd: string,
  handlers: {
    onText: (text: string) => void;
    onState: (state: DictationState) => void;
    onError: (message: string) => void;
  },
) {
  const take = new DictationTake();
  let state: DictationState = "idle";
  take.attach((text) => handlers.onText(text));
  const unsubscribe = take.state.subscribe(() => {
    const { phase, error } = take.state.get();
    if (phase === "failed") {
      take.dismiss();
      handlers.onError(error ?? t("canvas.dictation.failed"));
      return;
    }
    // The canvas never asks for a cleanup; were one to run, it reads as transcribing.
    const shown = phase === "cleaning" ? "transcribing" : phase;
    if (shown === state) return;
    state = shown;
    handlers.onState(shown);
  });
  return {
    get state() {
      return state;
    },
    /** Starts, or finishes and transcribes; ignored while either is under way. */
    toggle() {
      if (state === "idle") void take.start({ client, cwd });
      // A double click must not end the recording it has just started.
      else if (
        state === "recording" &&
        performance.now() - take.state.get().startedAt > 250
      )
        take.finish("insert");
    },
    dispose() {
      unsubscribe();
      take.cancel();
    },
  };
}
export type Dictation = ReturnType<typeof createDictation>;
