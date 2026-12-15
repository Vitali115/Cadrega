import { Cell, encodeWav, VOICE_SAMPLE_RATE, type Client } from "@cadrega/client";
import { MAX_VOICE_SECONDS, type DictationCleanup, type DictationEngine } from "@cadrega/contracts";
import { t } from "../i18n";
// The audio-thread tap, as a file of the app: the page's policy runs scripts
// from 'self' only, so it must not be inlined as a data: URL.
import TAP from "./dictation-tap.js?url&no-inline";

/**
 * How long one dictation may run: a dictated brief fits, a microphone left on
 * by mistake does not record all afternoon.
 *
 * ChatGPT's endpoint takes ten minutes in one clip, but past about seven it
 * returns only the first few (measured 2026-10-30: 580 s gave the text of 220),
 * and one clip makes the wait grow with the recording. So the microphone is cut
 * into clips at the pauses and each one is transcribed while the person goes on
 * speaking: at the end only the last clip is still on its way.
 */
export const MAX_DICTATION_SECONDS = 30 * 60;
/** A clip ends at the first pause past this many seconds… */
const CLIP_SECONDS = 60;
/** …or, without one, at the quietest moment of its last ten seconds. */
const CLIP_MAX_SECONDS = Math.min(110, MAX_VOICE_SECONDS - 5);
/** A pause: this long below the clip's own quiet level. */
const PAUSE_SECONDS = 0.3;
/** A microphone that gives nothing above this gave no sound at all. */
const SILENT = 0.0015;
/** The waveform's memory: more bars than the widest composer shows. */
const LEVELS = 600;

export type DictationPhase =
  | "idle"
  | "starting"
  | "recording"
  | "transcribing"
  /** The transcript is there and a model is cleaning it (Settings › Voice › Dettatura). */
  | "cleaning"
  | "failed";
/** What the transcript does once it is there: wait in the composer, or go. */
export type DictationIntent = "insert" | "send";
export interface DictationState {
  phase: DictationPhase;
  /** performance.now() when the microphone opened. */
  startedAt: number;
  /** Seconds recorded, once the microphone is closed. */
  seconds: number;
  intent: DictationIntent;
  error?: string;
  /** The failure in two words, for a place too small for the sentence. */
  label?: string;
  /** Seconds of audio kept for a retry; 0 when there is nothing to send again. */
  kept: number;
  /** Seconds of the dictation whose text was just delivered; set on idle only. */
  done?: number;
  /** Who transcribes this dictation, as the composer expected it: its mark in the capsule. */
  engine?: DictationEngine;
  /** On a failure: the engine that failed, and how (the core's words for it). */
  failedEngine?: DictationEngine;
  failure?: string;
  /**
   * Set on idle after a cleanup ran or was meant to: what was said and what went
   * in, so the capsule can give back the words as said. Cleared by dismissReview.
   */
  review?: {
    raw: string;
    text: string;
    cleaned: boolean;
    reason?: string;
    /**
     * Where the field put `text` (its start; its length is the text's), as the
     * receiver said: «Originale» acts there only, and only while the text there
     * is still exactly the cleaned one. No string search, no other dictation.
     */
    at?: number;
  };
}
interface Clip {
  audio?: Uint8Array<ArrayBuffer>;
  seconds: number;
  text: string;
  status: "pending" | "sending" | "done" | "failed";
  error?: string;
  engine?: DictationEngine;
  failure?: string;
}
interface Capture {
  context: AudioContext;
  stream: MediaStream;
  nodes: AudioNode[];
  limit: number;
  /** Resolves once every block captured so far has reached take(). */
  flush: () => Promise<void>;
}

export interface DictationTarget {
  client: Client;
  cwd: string;
  accountId?: string;
  /** The engine Settings name, for the capsule's mark; the core decides who actually transcribes. */
  engine?: DictationEngine;
  /** Whether the text is cleaned before it goes in: only where the words as said can be given back. */
  cleanup?: boolean;
  /** Settings › Dictation: a changed text after Send is held for review (the default) or sent at once. */
  afterSend?: "review" | "send";
}
/** Delivers the text; returns where the field put it (its start), when it can tell. */
type Receiver = (text: string, intent: DictationIntent) => number | void;

/** The failure in two words, by the core's kind of failure. */
function failureLabel(failure?: string): string {
  switch (failure) {
    case "signedOut":
      return t("voice.dictation.failure.signedOut");
    case "expired":
      return t("voice.dictation.failure.expired");
    case "unavailable":
      return t("voice.dictation.failure.unavailable");
    case "timeout":
      return t("voice.dictation.failure.timeout");
    case "network":
      return t("voice.dictation.failure.network");
    case "rejected":
      return t("voice.dictation.failure.rejected");
    default:
      return t("voice.dictation.error.notTranscribedShort");
  }
}

const IDLE: DictationState = {
  phase: "idle",
  startedAt: 0,
  seconds: 0,
  intent: "insert",
  kept: 0,
};
const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Why the microphone did not open, in terms of what to do about it. */
function describe(error: unknown): [message: string, label: string] {
  const { name, message } = error instanceof Error ? error : new Error();
  if (name === "NotAllowedError" || name === "PermissionDeniedError")
    return [t("voice.dictation.error.micDenied"), t("voice.dictation.error.micDeniedShort")];
  if (name === "NotFoundError" || name === "DevicesNotFoundError")
    return [t("voice.dictation.error.micNotFound"), t("voice.dictation.error.micNotFoundShort")];
  if (name === "NotReadableError" || name === "TrackStartError")
    return [t("voice.dictation.error.micBusy"), t("voice.dictation.error.micBusyShort")];
  return [message || t("voice.dictation.error.micFailed"), t("voice.dictation.error.micUnavailableShort")];
}

/**
 * One dictation, from the microphone to the text: it records, cuts the audio
 * into clips and has the core transcribe them in order. Nothing is ever sent by
 * it; the receiver decides what the text does. A failed clip keeps its audio
 * until a retry, a dismissal, or the next recording, which sends it again first.
 */
export class DictationTake {
  readonly state = new Cell<DictationState>(IDLE);
  /** 0–1 per captured block, oldest first: the waveform draws these. */
  readonly levels: number[] = [];
  /** performance.now() of the newest level, and the seconds each one covers. */
  levelAt = 0;
  levelStep = 0.085;
  /** Where a transcript goes when no composer is attached any more. */
  orphan?: (text: string) => void;
  private receivers: Receiver[] = [];
  private leaving = 0;
  private target?: DictationTarget;
  private capture: Capture | null = null;
  private clips: Clip[] = [];
  private chunks: Float32Array[] = [];
  private loudness: number[] = [];
  private samples = 0;
  private rate = VOICE_SAMPLE_RATE;
  private peak = 0;
  private sending = false;
  private retried = false;
  /** An engine the person chose for a retry («Riprova con ChatGPT»): this dictation only. */
  private forced?: DictationEngine;
  /** Aborts what is on its way to the core when the dictation is cancelled. */
  private requests = new AbortController();
  /** The text waiting on its cleanup, for a skip. */
  private pending?: { text: string; intent: DictationIntent };
  // Every start and cancel takes a new number: a slower step that finds another
  // one has been superseded and drops what it brings.
  private epoch = 0;
  constructor(private onIdle?: () => void) {}

  get phase() {
    return this.state.get().phase;
  }
  /** Recording, or about to, or its text still on the way. */
  get busy() {
    const phase = this.phase;
    return (
      phase === "starting" || phase === "recording" || phase === "transcribing" || phase === "cleaning"
    );
  }
  /** The last attached receiver gets the text: the composer that asked last. */
  attach(receiver: Receiver) {
    clearTimeout(this.leaving);
    this.receivers = [...this.receivers.filter((r) => r !== receiver), receiver];
    return () => {
      this.receivers = this.receivers.filter((r) => r !== receiver);
    };
  }
  /**
   * The last composer went away: unless another one of the same chat takes over
   * at once (the docked one becoming the floating one), the recording ends and
   * its text goes to the orphan.
   */
  leave(orphan?: (text: string) => void) {
    this.orphan = orphan;
    clearTimeout(this.leaving);
    this.leaving = window.setTimeout(() => {
      if (!this.attached) this.finish("insert");
    }, 600);
  }
  get attached() {
    return this.receivers.length > 0;
  }

  private set(change: Partial<DictationState>) {
    this.state.set({ ...this.state.get(), ...change });
  }
  private release() {
    const current = this.capture;
    this.capture = null;
    if (!current) return;
    clearTimeout(current.limit);
    current.context.onstatechange = null;
    for (const node of current.nodes) node.disconnect();
    for (const track of current.stream.getTracks()) {
      track.onended = null;
      track.stop();
    }
    void current.context.close().catch(() => {});
  }
  private kept() {
    return this.clips.reduce(
      (sum, clip) => sum + (clip.audio ? clip.seconds : 0),
      0,
    );
  }
  /** Back to nothing: no microphone, no clips, nobody waiting. */
  private reset(next: DictationState = IDLE) {
    this.epoch++;
    this.requests.abort();
    this.requests = new AbortController();
    this.forced = undefined;
    this.pending = undefined;
    this.release();
    this.clips = [];
    this.chunks = [];
    this.loudness = [];
    this.samples = 0;
    this.peak = 0;
    this.retried = false;
    this.sending = false;
    this.state.set(next);
    this.onIdle?.();
  }

  async start(target: DictationTarget) {
    if (this.busy) return;
    const id = ++this.epoch;
    this.target = target;
    this.levels.length = 0;
    this.peak = 0;
    this.retried = false;
    this.set({
      phase: "starting",
      startedAt: performance.now(),
      seconds: 0,
      intent: "insert",
      error: undefined,
      label: undefined,
      kept: 0,
      done: undefined,
      engine: target.engine,
      failedEngine: undefined,
      failure: undefined,
      // A new dictation makes the previous one's choice final: «Originale» goes.
      review: undefined,
    });
    let stream: MediaStream | undefined, context: AudioContext | undefined;
    try {
      if (!navigator.mediaDevices?.getUserMedia)
        throw new Error(t("voice.dictation.error.recordingUnavailable"));
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          sampleRate: { ideal: VOICE_SAMPLE_RATE },
        },
      });
      // A 24 kHz context lets Chromium resample with a proper filter;
      // encodeWav interpolates only when the device refuses that rate.
      try {
        context = new AudioContext({
          latencyHint: "interactive",
          sampleRate: VOICE_SAMPLE_RATE,
        });
      } catch {
        context = new AudioContext({ latencyHint: "interactive" });
      }
      await context.resume();
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      void context?.close().catch(() => {});
      if (id !== this.epoch) return;
      this.fail(...describe(error));
      return;
    }
    if (id !== this.epoch) {
      stream.getTracks().forEach((track) => track.stop());
      void context.close().catch(() => {});
      return;
    }
    const size = context.sampleRate > VOICE_SAMPLE_RATE * 1.5 ? 4096 : 2048,
      source = context.createMediaStreamSource(stream),
      // The tap only runs when connected to the output: keep it silent.
      mute = context.createGain(),
      sink = (chunk: Float32Array) => {
        if (id === this.epoch && this.capture) this.take(chunk);
      };
    mute.gain.value = 0;
    this.rate = context.sampleRate;
    this.levelStep = size / context.sampleRate;
    let tap: AudioNode,
      flush: Capture["flush"] = async () => {};
    try {
      await context.audioWorklet.addModule(TAP);
      const worklet = new AudioWorkletNode(context, "dictation-tap", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        channelCountMode: "explicit",
        processorOptions: { size },
      });
      let flushed: (() => void) | undefined;
      worklet.port.onmessage = (event: MessageEvent<Float32Array | string>) => {
        if (event.data === "flushed") flushed?.();
        else if (typeof event.data !== "string") sink(event.data);
      };
      flush = () =>
        new Promise((resolve) => {
          flushed = resolve;
          worklet.port.postMessage("flush");
          // A closed context never answers: what arrived is what there is.
          setTimeout(resolve, 2000);
        });
      tap = worklet;
    } catch {
      // Without worklets, the main thread's processor: a window too busy for
      // it loses audio, so it is only the fallback.
      const processor = context.createScriptProcessor(size, 1, 1);
      processor.onaudioprocess = (event) =>
        sink(event.inputBuffer.getChannelData(0).slice());
      tap = processor;
    }
    if (id !== this.epoch) {
      stream.getTracks().forEach((track) => track.stop());
      void context.close().catch(() => {});
      return;
    }
    source.connect(tap);
    tap.connect(mute);
    mute.connect(context.destination);
    // macOS may suspend the context (sleep, another app taking the device):
    // a recording asks for it back rather than going on in silence.
    context.onstatechange = () => {
      if (id === this.epoch && this.capture && context.state !== "running" && context.state !== "closed")
        void context.resume().catch(() => {});
    };
    // A microphone unplugged mid-sentence ends the dictation, keeping what was said.
    for (const track of stream.getAudioTracks())
      track.onended = () => this.finish("insert");
    this.capture = {
      context,
      stream,
      nodes: [source, tap, mute],
      flush,
      limit: window.setTimeout(
        () => this.finish("insert"),
        MAX_DICTATION_SECONDS * 1000,
      ),
    };
    this.set({ phase: "recording", startedAt: performance.now() });
    // A cleaner that needs a process readies it while the person speaks.
    if (target.cleanup) void target.client.transport.prepareDictation?.().catch(() => {});
    // What failed last time goes again while this one is recorded.
    for (const clip of this.clips)
      if (clip.status === "failed") clip.status = "pending";
    void this.pump();
  }

  /** One block from the microphone: the waveform's next bar, and maybe a cut. */
  private take(chunk: Float32Array) {
    let sum = 0;
    for (const sample of chunk) sum += sample * sample;
    const rms = Math.sqrt(sum / chunk.length);
    this.chunks.push(chunk);
    this.loudness.push(rms);
    this.samples += chunk.length;
    this.peak = Math.max(this.peak, rms);
    // Speech sits around 0.02–0.25 RMS: a square root spreads it over the bar.
    this.levels.push(Math.min(1, Math.sqrt(rms) * 2.2));
    if (this.levels.length > LEVELS) this.levels.shift();
    this.levelAt = performance.now();
    const seconds = this.samples / this.rate;
    if (seconds < CLIP_SECONDS) return;
    const recent = Math.max(2, Math.ceil((PAUSE_SECONDS * this.rate) / chunk.length)),
      sorted = [...this.loudness].sort((a, b) => a - b),
      // Twice the clip's quiet moments, never as loud as speech: someone who
      // never stops is cut at the quietest moment, not anywhere.
      quiet = Math.min(
        0.02,
        Math.max(SILENT * 2, sorted[Math.floor(sorted.length * 0.15)]! * 2),
      );
    if (this.loudness.slice(-recent).every((level) => level <= quiet)) {
      this.cut(this.chunks.length);
      return;
    }
    if (seconds < CLIP_MAX_SECONDS) return;
    const from = Math.max(
      1,
      this.loudness.length - Math.ceil((10 * this.rate) / chunk.length),
    );
    let at = from;
    for (let i = from; i < this.loudness.length; i++)
      if (this.loudness[i]! < this.loudness[at]!) at = i;
    this.cut(at + 1);
  }
  /** The first `count` blocks become a clip on its way to the core. */
  private cut(count: number) {
    const chunks = this.chunks.splice(0, count),
      loudness = this.loudness.splice(0, count),
      samples = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    this.samples -= samples;
    if (!samples) return;
    const audio = encodeWav(chunks, this.rate);
    if (!audio.length) return;
    // A clip without a sound in it has no words to ask for.
    const silent = Math.max(...loudness) < SILENT;
    this.clips.push(
      silent
        ? { seconds: samples / this.rate, text: "", status: "done" }
        : { audio, seconds: samples / this.rate, text: "", status: "pending" },
    );
    void this.pump();
  }
  /** Sends the waiting clips one at a time, in order, then sees where it stands. */
  private async pump() {
    if (this.sending) return;
    this.sending = true;
    const id = this.epoch;
    try {
      for (;;) {
        const clip = this.clips.find((c) => c.status === "pending");
        if (!clip || id !== this.epoch) break;
        clip.status = "sending";
        try {
          const { client, cwd, accountId } = this.target!;
          if (!client.transport.transcribe)
            throw new Error(t("voice.dictation.error.windowUnavailable"));
          const { text } = await client.transport.transcribe(
            clip.audio!,
            cwd,
            accountId,
            { ...(this.forced ? { engine: this.forced } : {}), signal: this.requests.signal },
          );
          if (id !== this.epoch) return;
          clip.text = text.trim();
          clip.status = "done";
          clip.audio = undefined;
        } catch (error) {
          if (id !== this.epoch) return;
          clip.status = "failed";
          clip.error = message(error);
          const { engine, failure } = error as { engine?: DictationEngine; failure?: string };
          clip.engine = engine;
          clip.failure = failure;
        }
      }
    } finally {
      if (id === this.epoch) this.sending = false;
    }
    if (id === this.epoch) this.settle();
  }
  /** Once the microphone is closed and nothing is on its way: text or failure. */
  private settle() {
    if (this.phase !== "transcribing" || this.sending || this.capture) return;
    if (this.clips.some((c) => c.status === "pending")) return;
    const failed = this.clips.filter((c) => c.status === "failed");
    if (failed.length) {
      // A dropped connection fails one clip, not the dictation: once more, quietly.
      if (!this.retried) {
        this.retried = true;
        for (const clip of failed) clip.status = "pending";
        void this.pump();
        return;
      }
      const first = failed[0]!;
      this.fail(first.error ?? t("voice.dictation.error.transcribeFailed"), failureLabel(first.failure), {
        failedEngine: first.engine,
        failure: first.failure,
      });
      return;
    }
    const text = this.clips
      .map((c) => c.text)
      .filter(Boolean)
      .join(" ");
    if (!text) {
      const silent = this.peak < SILENT;
      this.clips = [];
      this.fail(
        silent ? t("voice.dictation.error.noSound") : t("voice.dictation.error.noWords"),
        silent ? t("voice.dictation.error.noSoundShort") : t("voice.dictation.error.noWordsShort"),
      );
      return;
    }
    const { intent } = this.state.get();
    const { client, cleanup } = this.target ?? {};
    if (!cleanup || !client?.transport.cleanDictation) {
      this.deliver(text, intent);
      return;
    }
    // The words are there: a model now writes them as they were meant. The
    // microphone is closed and every clip is in; only the cleanup is on its way.
    const id = this.epoch;
    this.pending = { text, intent };
    this.clips = [];
    this.set({ phase: "cleaning" });
    void client.transport
      .cleanDictation(text, { signal: this.requests.signal })
      .catch((error): DictationCleanup => ({ text, raw: text, cleaned: false, kept: "failed", reason: t("voice.dictation.error.cleanupFailed", { error: message(error) }) }))
      .then((result) => {
        if (id !== this.epoch || this.phase !== "cleaning") return;
        // The intent now: Send pressed during «Sistemo il testo…» sends it. But a
        // text with words removed is never sent unseen: it lands in the composer
        // with «Originale», and the person sends it (decided 15 November 2026).
        const now = this.pending?.intent ?? intent;
        // Unless the person chose to send it directly (Settings › Dictation).
        const held = result.cleaned && result.removed !== false && this.target?.afterSend !== "send";
        this.deliver(result.text || text, held ? "insert" : now, {
          raw: result.raw || text,
          text: result.text || text,
          cleaned: result.cleaned,
          ...(result.reason && result.kept !== "off" ? { reason: result.reason } : {}),
        });
      });
  }
  /** The text goes to the composer that asked last, or to the orphan. */
  private deliver(text: string, intent: DictationIntent, review?: DictationState["review"]) {
    const { seconds } = this.state.get();
    const receiver = this.receivers.at(-1),
      orphan = this.orphan;
    // Idle with how long it was, in one step: the strip closes on that total.
    // A cleanup leaves its review for the capsule: the way back to the words as said,
    // for this dictation only. It is published only once the field has said where
    // the text went: published before, a render inside the field's own update saw
    // it without its range and let it go.
    const shown = review && (review.cleaned || review.reason) ? review : undefined;
    this.reset({ ...IDLE, ...(shown ? {} : { done: seconds }) });
    // Idle first: the receiver may send at once, and nothing is pending any more.
    if (receiver) {
      const at = receiver(text, intent);
      if (shown && typeof at === "number" && this.phase === "idle" && !this.state.get().review) this.set({ review: { ...shown, at } });
    } else orphan?.(text);
  }
  private fail(error: string, label: string, extra: Partial<DictationState> = {}) {
    this.release();
    this.chunks = [];
    this.loudness = [];
    this.samples = 0;
    this.set({ phase: "failed", error, label, kept: this.kept(), ...extra });
  }

  /**
   * Closes the microphone and has the rest transcribed; `send` lets the text go
   * once it is there. Also the way to change a pending dictation's mind.
   */
  finish(intent: DictationIntent) {
    const phase = this.phase;
    if (phase === "starting") {
      this.cancel();
      return;
    }
    if (phase === "transcribing" || phase === "cleaning") {
      this.set({ intent });
      if (this.pending) this.pending.intent = intent;
      return;
    }
    if (phase !== "recording" || !this.capture) return;
    const capture = this.capture,
      id = this.epoch;
    this.set({
      phase: "transcribing",
      intent,
      seconds: (performance.now() - this.state.get().startedAt) / 1000,
    });
    // The microphone goes off now; what it already gave is still on its way.
    clearTimeout(capture.limit);
    for (const track of capture.stream.getTracks()) {
      track.onended = null;
      track.stop();
    }
    void capture.flush().then(() => {
      if (id !== this.epoch || this.capture !== capture) return;
      this.release();
      this.cut(this.chunks.length);
      this.settle();
    });
  }
  /**
   * Sends again what failed; with an engine, through that one for the rest of
   * this dictation (the capsule's «Riprova con ChatGPT», the person's choice).
   */
  retry(engine?: DictationEngine) {
    if (this.phase !== "failed" || !this.kept()) return;
    if (engine) this.forced = engine;
    for (const clip of this.clips)
      if (clip.status === "failed") clip.status = "pending";
    this.retried = true;
    this.set({
      phase: "transcribing",
      error: undefined,
      label: undefined,
      kept: 0,
      failedEngine: undefined,
      failure: undefined,
      ...(engine ? { engine } : {}),
    });
    void this.pump();
  }
  /** The cleanup is taking too long for the person: the words go in as said, now. */
  skipCleanup() {
    if (this.phase !== "cleaning" || !this.pending) return;
    const { text, intent } = this.pending;
    this.deliver(text, intent, { raw: text, text, cleaned: false, reason: t("voice.dictation.error.cleanupSkipped") });
  }
  /** The review is over: the cleaned text stays, or the person moved on. */
  dismissReview() {
    if (this.phase === "idle" && this.state.get().review) this.set({ review: undefined, done: undefined });
  }
  /** Lets a failure go, with the audio it kept. */
  dismiss() {
    if (this.phase === "failed") this.reset();
  }
  /** Drops the recording, its clips and whatever is still on its way. */
  cancel() {
    this.reset();
  }
}

const takes = new Map<string, DictationTake>();
/**
 * The dictation of one composer, by its key: it outlives the composer, so a
 * recording finished by leaving the chat, or a failure to retry, is there when
 * the chat opens again.
 */
export function dictationTake(key: string) {
  let take = takes.get(key);
  if (!take) {
    const created = new DictationTake(() => {
      if (!created.attached && takes.get(key) === created) takes.delete(key);
    });
    take = created;
    takes.set(key, take);
  }
  return take;
}
/** A composer back on a take that was forgotten meanwhile: it is the key's again. */
export function adoptDictationTake(key: string, take: DictationTake) {
  if (!takes.has(key)) takes.set(key, take);
}
/** Forgets a key's take once nothing holds it and it holds nothing. */
export function releaseDictationTake(key: string, take: DictationTake) {
  if (!take.attached && take.phase === "idle" && takes.get(key) === take)
    takes.delete(key);
}
