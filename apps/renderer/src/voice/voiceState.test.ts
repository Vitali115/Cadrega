import { describe, expect, it } from "vitest";
import type { DictationEngines, VoiceEngineStatus } from "@cadrega/contracts";
import {
  CODEX_SIGN_IN,
  afterSendSay,
  cleanerState,
  cleanupSay,
  dictationEngineState,
  effortSay,
  lookSay,
  pillSay,
  timbreSay,
  voiceEngineState,
} from "./voiceState";
import { LEVEL_SAYS } from "./dictationExample";

const grok = (over: Partial<VoiceEngineStatus> = {}): VoiceEngineStatus => ({ engine: "grok", available: true, note: "xAI's realtime voice.", ...over });

describe("who talks", () => {
  it("Codex: ready with a ChatGPT login, otherwise the sign-in to do, as a warning", () => {
    expect(voiceEngineState("codex", undefined, false, true)).toMatchObject({ tone: "on", word: "Ready" });
    expect(voiceEngineState("codex", undefined, true, false)).toEqual({ tone: "off", word: "Not available", say: CODEX_SIGN_IN, warn: true });
  });
  it("another engine: checking until the core answers, then its note or its reason", () => {
    expect(voiceEngineState("grok", undefined, false, false)).toEqual({ tone: "pending", word: "Checking…" });
    expect(voiceEngineState("grok", grok(), true, false)).toEqual({ tone: "on", word: "Ready", say: "xAI's realtime voice." });
    expect(voiceEngineState("grok", grok({ available: false, reason: "Sign in to Grok." }), true, true)).toEqual({
      tone: "off",
      word: "Not available",
      say: "Sign in to Grok.",
      warn: true,
    });
    // Listed by nobody (Gemini without a driver's status): not available, said plainly.
    expect(voiceEngineState("gemini", undefined, true, true)).toMatchObject({ tone: "off", warn: true, say: "This voice is not available on this Mac." });
  });
});

describe("the sentences beside the controls", () => {
  it("timbres: Codex's nine, or how many the service lists", () => {
    expect(timbreSay("codex", 9)).toBe("The voice of new voice chats. Codex offers these nine.");
    expect(timbreSay("grok", 28)).toBe("28 voices from the service. It gives no preview: you hear them on the first call.");
    expect(timbreSay("grok", 0)).toBe("None: this engine lists no voices here.");
    expect(timbreSay("grok", null)).toBe("Reading the voices this engine lists…");
  });
  it("the orb's look: the voice's own, derived, or chosen", () => {
    expect(lookSay("Cove", { type: "mist", palette: "sky" }, false, true)).toBe("Cove's own look: Mist in Sky.");
    expect(lookSay("Nova", { type: "opal", palette: "pine" }, false, false)).toBe("Nova's own look, drawn from its name: Opal in Pine.");
    expect(lookSay("Eve", { type: "silk", palette: "rose" }, true, true)).toBe("Your choice for Eve. Its own look is Silk in Rose.");
  });
  it("Immediato, on, off, and put away during a call", () => {
    expect(effortSay(true, false)).toMatch(/^On\. /);
    expect(effortSay(false, true)).toBe("Off. It never offers to switch.");
    expect(effortSay(true, true)).toMatch(/Ho capito/);
  });
  it("the pill, on and off", () => {
    expect(pillSay(true)).toMatch(/^Over every window/);
    expect(pillSay(false)).toMatch(/^Off/);
  });
});

describe("dictation", () => {
  it("who transcribes: checking, ready with its note, or its reason", () => {
    expect(dictationEngineState(undefined)).toMatchObject({ tone: "pending" });
    expect(dictationEngineState({ engine: "codex", available: true })).toEqual({ tone: "on", word: "Ready", say: "With the sign-in you already have." });
    expect(dictationEngineState({ engine: "meta", available: false, reason: "Muse Code is not installed." })).toEqual({
      tone: "off",
      word: "Not available",
      say: "Muse Code is not installed.",
      warn: true,
    });
  });
  it("the cleanup says what its level deletes, or that it is off", () => {
    expect(cleanupSay(true, "strong")).toBe(LEVEL_SAYS.strong);
    expect(cleanupSay(false, "strong")).toMatch(/^Off: the text goes in as you said it/);
    expect(afterSendSay("review")).toMatch(/«Originale»/);
    expect(afterSendSay("send")).toMatch(/without you seeing it/);
  });
  it("who cleans: the chosen one, the fastest, or nobody", () => {
    const engines: DictationEngines = {
      engines: [],
      cleanup: [
        { engine: "claude", available: true, note: "One Claude Haiku turn." },
        { engine: "meta", available: false, reason: "Muse Code is not installed." },
      ],
      defaultCleanup: "claude",
    };
    expect(cleanerState(undefined, engines)).toEqual({ say: "The fastest you have access to: Claude Haiku. One Claude Haiku turn.", warn: false });
    expect(cleanerState("claude", engines)).toEqual({ say: "One Claude Haiku turn.", warn: false });
    expect(cleanerState("meta", engines)).toEqual({ say: "Muse Code is not installed.", warn: true });
    expect(cleanerState(undefined, { engines: [], cleanup: [] })).toMatchObject({ warn: true });
    expect(cleanerState(undefined, null)).toEqual({ say: "Checking who can clean the text…", warn: false });
  });
});
