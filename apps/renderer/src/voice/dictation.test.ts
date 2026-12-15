import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Client } from "@cadrega/client";
import type { DictationCleanup } from "@cadrega/contracts";
import { DictationTake } from "./dictation";

// A 24 kHz microphone delivering 2048-sample blocks, as Chromium's processor does.
const RATE = 24_000,
  BLOCK = 2048;
let processor: { onaudioprocess?: (event: unknown) => void };
const track = { stop: vi.fn(), onended: null as null | (() => void) };
class FakeContext {
  sampleRate = RATE;
  destination = {};
  resume = async () => {};
  close = async () => {};
  createMediaStreamSource = () => node();
  createScriptProcessor = () => (processor = node());
  createGain = () => ({ ...node(), gain: { value: 1 } });
}
const node = () => ({ connect() {}, disconnect() {} }) as typeof processor & {
  connect(): void;
  disconnect(): void;
};
/** `seconds` of sound at a steady RMS `level`. */
function feed(seconds: number, level: number) {
  for (let i = 0; i < Math.round((seconds * RATE) / BLOCK); i++)
    processor.onaudioprocess?.({
      inputBuffer: { getChannelData: () => new Float32Array(BLOCK).fill(level) },
    });
}
const SPEECH = 0.1,
  PAUSE = 0.0005;
/** Seconds of a canonical 24 kHz 16-bit WAV clip. */
const length = (audio: Uint8Array) => (audio.length - 44) / 48_000;

const transcribe = vi.fn<(audio: Uint8Array, cwd?: string, accountId?: string, options?: { engine?: string; signal?: AbortSignal }) => Promise<{ text: string }>>();
const cleanDictation = vi.fn<(text: string, options?: { signal?: AbortSignal }) => Promise<DictationCleanup>>();
const prepareDictation = vi.fn(async () => {});
const client = { transport: { transcribe, cleanDictation, prepareDictation }, error: { set: vi.fn() } } as unknown as Client;
let take: DictationTake, received: [string, string][];
async function recording() {
  take = new DictationTake();
  received = [];
  take.attach((text, intent) => received.push([text, intent]));
  await take.start({ client, cwd: "/work" });
  expect(take.phase).toBe("recording");
}

beforeEach(() => {
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("AudioContext", FakeContext);
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: async () => ({
        getTracks: () => [track],
        getAudioTracks: () => [track],
      }),
    },
  });
  let n = 0;
  transcribe.mockImplementation(async () => ({ text: `clip${++n}` }));
});
afterEach(() => {
  take.cancel();
  vi.unstubAllGlobals();
  transcribe.mockReset();
  cleanDictation.mockReset();
  prepareDictation.mockClear();
});

it("cuts at the first pause past a minute and transcribes while recording", async () => {
  await recording();
  feed(61, SPEECH);
  expect(transcribe).not.toHaveBeenCalled();
  feed(0.5, PAUSE);
  // The clip left at the pause, with the microphone still open.
  expect(transcribe).toHaveBeenCalledOnce();
  expect(length(transcribe.mock.calls[0]![0])).toBeGreaterThan(61);
  expect(length(transcribe.mock.calls[0]![0])).toBeLessThan(61.5);
  expect(take.phase).toBe("recording");
  feed(20, SPEECH);
  take.finish("send");
  expect(take.phase).toBe("transcribing");
  await vi.waitFor(() => expect(received).toEqual([["clip1 clip2", "send"]]));
  expect(transcribe).toHaveBeenCalledTimes(2);
  expect(take.phase).toBe("idle");
  // Idle with its length, for the capsule that closes on the total.
  expect(take.state.get().done).toBeGreaterThanOrEqual(0);
});

it("without a pause, cuts at the quietest moment of the last ten seconds", async () => {
  await recording();
  feed(104, SPEECH);
  feed(0.1, 0.05); // a dip, louder than a pause
  feed(8, SPEECH);
  expect(transcribe).toHaveBeenCalledOnce();
  const first = length(transcribe.mock.calls[0]![0]);
  expect(first).toBeGreaterThan(104);
  expect(first).toBeLessThan(104.3);
  take.finish("insert");
  await vi.waitFor(() => expect(received).toEqual([["clip1 clip2", "insert"]]));
  // Nothing lost at the cut: the two clips are the whole recording.
  expect(first + length(transcribe.mock.calls[1]![0])).toBeCloseTo(112.1, 0);
});

it("retries a failed clip once by itself, then keeps its audio for the person", async () => {
  transcribe.mockRejectedValue(new Error("Transcription failed with status 502."));
  await recording();
  feed(12, SPEECH);
  take.finish("send");
  await vi.waitFor(() => expect(take.phase).toBe("failed"));
  expect(transcribe).toHaveBeenCalledTimes(2);
  const state = take.state.get();
  expect(state.error).toBe("Transcription failed with status 502.");
  expect(state.label).toBe("Non trascritta");
  expect(state.kept).toBeCloseTo(12, 0);
  transcribe.mockResolvedValue({ text: "eccolo" });
  take.retry();
  await vi.waitFor(() => expect(received).toEqual([["eccolo", "send"]]));
  expect(take.phase).toBe("idle");
});

it("sends a kept failure again with the next recording, in order", async () => {
  transcribe.mockRejectedValue(new Error("offline"));
  await recording();
  feed(5, SPEECH);
  take.finish("insert");
  await vi.waitFor(() => expect(take.phase).toBe("failed"));
  transcribe.mockReset();
  transcribe
    .mockResolvedValueOnce({ text: "prima" })
    .mockResolvedValueOnce({ text: "dopo" });
  await take.start({ client, cwd: "/work" });
  feed(3, SPEECH);
  take.finish("insert");
  await vi.waitFor(() => expect(received).toEqual([["prima dopo", "insert"]]));
});

it("says the microphone gave no sound, without asking ChatGPT", async () => {
  await recording();
  feed(5, 0);
  take.finish("insert");
  await vi.waitFor(() => expect(take.phase).toBe("failed"));
  expect(take.state.get().error).toMatch(/nessun suono/);
  expect(take.state.get().label).toBe("Nessun suono");
  expect(take.state.get().kept).toBe(0);
  expect(transcribe).not.toHaveBeenCalled();
});

it("says there were no words when ChatGPT heard none", async () => {
  transcribe.mockResolvedValue({ text: "" });
  await recording();
  feed(4, SPEECH);
  take.finish("insert");
  await vi.waitFor(() => expect(take.phase).toBe("failed"));
  expect(take.state.get().error).toBe("Non ho sentito parole nella registrazione.");
  expect(take.state.get().label).toBe("Nessuna parola");
  expect(take.state.get().kept).toBe(0);
});

it("drops a transcript that arrives after a cancel", async () => {
  let answer!: (value: { text: string }) => void;
  transcribe.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
  await recording();
  feed(4, SPEECH);
  take.finish("send");
  await vi.waitFor(() => expect(transcribe).toHaveBeenCalled());
  take.cancel();
  answer({ text: "tardi" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(received).toEqual([]);
  expect(take.phase).toBe("idle");
  expect(track.stop).toHaveBeenCalled();
});

it("ends the recording when the microphone goes away, keeping what was said", async () => {
  await recording();
  feed(3, SPEECH);
  track.onended?.();
  await vi.waitFor(() => expect(received).toEqual([["clip1", "insert"]]));
});

/* ------------------------------------------------------------- engines and cleanup */

async function cleaning(target: { engine?: "codex" | "claude" | "grok"; cleanup?: boolean } = {}) {
  take = new DictationTake();
  received = [];
  take.attach((text, intent) => received.push([text, intent]));
  await take.start({ client, cwd: "/work", cleanup: true, ...target });
}

it("cleans the joined transcript and leaves its review, with the words as said", async () => {
  transcribe.mockResolvedValue({ text: "ehm apri package.json cioè lancia i test" });
  let answer!: (value: DictationCleanup) => void;
  cleanDictation.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
  await cleaning({ engine: "claude" });
  // The cleaner readies itself while the person speaks.
  expect(prepareDictation).toHaveBeenCalledOnce();
  expect(take.state.get().engine).toBe("claude");
  feed(4, SPEECH);
  take.finish("insert");
  await vi.waitFor(() => expect(take.phase).toBe("cleaning"));
  expect(cleanDictation.mock.calls[0]![0]).toBe("ehm apri package.json cioè lancia i test");
  answer({ text: "Apri package.json e lancia i test.", raw: "ehm apri package.json cioè lancia i test", cleaned: true, provider: "grok" });
  await vi.waitFor(() => expect(received).toEqual([["Apri package.json e lancia i test.", "insert"]]));
  expect(take.state.get().review).toMatchObject({ raw: "ehm apri package.json cioè lancia i test", text: "Apri package.json e lancia i test.", cleaned: true });
  take.dismissReview();
  expect(take.state.get().review).toBeUndefined();
});

it("puts the words in as said when the cleanup is skipped, refused or fails, and says why", async () => {
  transcribe.mockResolvedValue({ text: "detto così" });
  cleanDictation.mockImplementation(() => new Promise(() => {}));
  await cleaning();
  feed(3, SPEECH);
  take.finish("send");
  await vi.waitFor(() => expect(take.phase).toBe("cleaning"));
  take.skipCleanup();
  expect(received).toEqual([["detto così", "send"]]);
  expect(take.state.get().review).toMatchObject({ cleaned: false, reason: expect.stringMatching(/com'è/) });
  cleanDictation.mockResolvedValue({ text: "detto così", raw: "detto così", cleaned: false, kept: "timeout", reason: "Il testo non era pronto dopo 8 secondi: resta come l'hai detto." });
  await cleaning();
  feed(3, SPEECH);
  take.finish("insert");
  await vi.waitFor(() => expect(received).toEqual([["detto così", "insert"]]));
  expect(take.state.get().review?.reason).toMatch(/non era pronto/);
  cleanDictation.mockRejectedValue(new Error("HTTP 500"));
  await cleaning();
  feed(3, SPEECH);
  take.finish("insert");
  await vi.waitFor(() => expect(received).toEqual([["detto così", "insert"]]));
  expect(take.state.get().review?.reason).toMatch(/HTTP 500/);
});

it("never cleans where the words as said cannot be given back, and leaves no review when off", async () => {
  transcribe.mockResolvedValue({ text: "grezzo" });
  await cleaning({ cleanup: false });
  expect(prepareDictation).not.toHaveBeenCalled();
  feed(3, SPEECH);
  take.finish("insert");
  await vi.waitFor(() => expect(received).toEqual([["grezzo", "insert"]]));
  expect(cleanDictation).not.toHaveBeenCalled();
  expect(take.state.get().review).toBeUndefined();
  cleanDictation.mockResolvedValue({ text: "grezzo", raw: "grezzo", cleaned: false, kept: "off" });
  await cleaning();
  feed(3, SPEECH);
  take.finish("insert");
  await vi.waitFor(() => expect(received).toEqual([["grezzo", "insert"]]));
  expect(take.state.get().review).toBeUndefined();
});

it("names the engine that failed, and retries with ChatGPT only when asked", async () => {
  transcribe.mockRejectedValue(Object.assign(new Error("Grok non ha un accesso: esegui «grok login»."), { engine: "grok", failure: "signedOut" }));
  await cleaning({ engine: "grok", cleanup: false });
  feed(5, SPEECH);
  take.finish("insert");
  await vi.waitFor(() => expect(take.phase).toBe("failed"));
  expect(take.state.get()).toMatchObject({ failedEngine: "grok", failure: "signedOut", label: "Accesso mancante" });
  // Nothing went to ChatGPT by itself: every call so far asked for no engine.
  expect(transcribe.mock.calls.every((call) => call[3]?.engine === undefined)).toBe(true);
  transcribe.mockResolvedValue({ text: "con ChatGPT" });
  take.retry("codex");
  expect(take.state.get().engine).toBe("codex");
  await vi.waitFor(() => expect(received).toEqual([["con ChatGPT", "insert"]]));
  expect(transcribe.mock.calls.at(-1)![3]?.engine).toBe("codex");
});

it("aborts what is on its way to the core when the person cancels", async () => {
  let signal: AbortSignal | undefined;
  transcribe.mockImplementation((_a, _c, _i, options) => ((signal = options?.signal), new Promise(() => {})));
  await cleaning({ cleanup: false });
  feed(3, SPEECH);
  take.finish("insert");
  await vi.waitFor(() => expect(signal).toBeDefined());
  expect(signal!.aborted).toBe(false);
  take.cancel();
  expect(signal!.aborted).toBe(true);
});
