import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { DictationEngines } from "@cadrega/contracts";
import { LEVEL_SAYS } from "./dictationExample";
import { afterSendSay, cleanerState, cleanupSay, dictationEngineState, effortSay, pillSay, voiceEngineState } from "./voiceState";
import { LEVEL_SAID, SAID_IT, afterSendSaid, cleanerSaid, cleanupSaid, effortSaid, pillSaid, said } from "./voiceWords";

// Settings › Voce reads in Italian what voiceState.ts and the core say in English. A sentence is
// found by the sentence itself: one that is reworded where it is said would silently be shown in
// English again. So every sentence the page knows must still be said, word for word, by a source.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const SOURCES = ["./voiceState.ts", "../../../../packages/core/src/realtime/engines.ts", "../../../../packages/core/src/dictation/service.ts", "../../../../packages/core/src/dictation/cleaners.ts"].map(read).join("\n");

describe("the page's Italian for what is said in English", () => {
  it("knows only sentences a source still says, word for word", () => {
    const gone = Object.keys(SAID_IT).filter((sentence) => !SOURCES.includes(`"${sentence}"`));
    expect(gone).toEqual([]);
  });

  it("knows every sentence the dictation's core says of an engine or a cleaner", () => {
    // Each `note:` and `reason:` written as one string in the two files: none is left in English.
    const told = [read("../../../../packages/core/src/dictation/service.ts"), read("../../../../packages/core/src/dictation/cleaners.ts")]
      .flatMap((code) => [...code.matchAll(/(?:note|reason):\s*(?:[^"\n]*\?\s*)?"([^"\n]+)"/g), ...code.matchAll(/^\s*[?:]\s*"([^"\n]+)"[,;]?\s*$/gm)])
      .map(([, sentence]) => sentence!);
    expect(told.length).toBeGreaterThanOrEqual(18);
    // What the core already says in Italian (a dictation refused for a setting it does not know).
    const italian = (sentence: string) => /^Motore di dettatura sconosciuto /.test(sentence);
    expect(told.filter((sentence) => !(sentence in SAID_IT) && !italian(sentence))).toEqual([]);
  });

  it("says every state of voiceState.ts, and shows what it does not know as it comes", () => {
    const states = [
      voiceEngineState("codex", undefined, true, true),
      voiceEngineState("codex", undefined, true, false),
      voiceEngineState("grok", undefined, false, true),
      voiceEngineState("grok", { engine: "grok", available: true }, true, true),
      voiceEngineState("gemini", { engine: "gemini", available: false }, true, true),
      dictationEngineState(undefined),
      dictationEngineState({ engine: "codex", available: true }),
      dictationEngineState({ engine: "meta", available: false }),
    ];
    for (const state of states) {
      expect(said(state.word), state.word).not.toBe(state.word);
      if (state.say) expect(said(state.say), state.say).not.toBe(state.say);
    }
    expect(said("Ready")).toBe("Pronto");
    expect(said("A reason the core thought of yesterday.")).toBe("A reason the core thought of yesterday.");
    expect(said(undefined)).toBeUndefined();
    expect(said("")).toBeUndefined();
  });

  it("has an Italian sentence wherever voiceState.ts has an English one", () => {
    for (const level of Object.keys(LEVEL_SAYS) as (keyof typeof LEVEL_SAYS)[]) expect(LEVEL_SAID[level]).toMatch(/^Toglie /);
    expect(cleanupSay(false, "light")).toMatch(/^Off/);
    expect(cleanupSaid(false)).toBe("Spenta: il testo entra come l'hai detto.");
    expect(cleanupSaid(true)).toMatch(/^Toglie /);
    expect(afterSendSay("review")).toMatch(/«Originale»/);
    expect(afterSendSaid("review")).toMatch(/«Originale»/);
    expect(afterSendSaid("send")).toMatch(/senza che tu lo veda/);
    expect(effortSay(false, false)).toMatch(/^Off/);
    expect(effortSaid(false, false)).toMatch(/^Spento/);
    expect(effortSaid(true, true)).toMatch(/Ho capito/);
    expect(effortSaid(true, false)).toMatch(/Immediato/);
    expect(pillSay(false)).toMatch(/^Off/);
    expect(pillSaid(false)).toMatch(/^Spenta/);
    expect(pillSaid(true)).toMatch(/^Avvia /);
  });

  it("says who cleans as voiceState.ts does: the same case, the same warning", () => {
    const engines: DictationEngines = {
      engines: [],
      cleanup: [
        { engine: "claude", available: true, note: "One Claude Haiku turn with no tools, on your Claude subscription: within your plan's limits. About 3–5 seconds." },
        { engine: "grok", available: false, reason: "Grok is not signed in: run «grok login»." },
        { engine: "codex", available: true },
      ],
      defaultCleanup: "claude",
    };
    const none: DictationEngines = { engines: [], cleanup: [] };
    for (const [provider, list] of [
      [undefined, engines],
      ["claude", engines],
      ["grok", engines],
      ["codex", engines],
      ["nobody", engines],
      [undefined, none],
      [undefined, null],
    ] as const)
      expect(cleanerSaid(provider, list).warn, `${provider}`).toBe(cleanerState(provider, list).warn);
    expect(cleanerSaid(undefined, engines).say).toBe("Il più veloce a cui hai accesso: Claude Haiku. Un turno di Claude Haiku senza strumenti, sul tuo abbonamento Claude: nei limiti del tuo piano. Circa 3–5 secondi.");
    expect(cleanerSaid("grok", engines)).toEqual({ say: "Grok non ha un accesso: esegui «grok login».", warn: true });
    expect(cleanerSaid("codex", engines)).toEqual({ say: "", warn: false });
    expect(cleanerSaid(undefined, none).say).toMatch(/^Nessun modello/);
    expect(cleanerSaid(undefined, null).say).toBe("Controllo chi può pulire il testo…");
  });
});
