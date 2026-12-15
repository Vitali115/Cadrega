import { t } from "../i18n";
import { TurnTaking, type Cue } from "./turns";
import type { VoiceConnection, VoiceCallNote, VoiceRealtimeEvent, VoiceRealtimeResult } from "@cadrega/contracts";

/**
 * The renderer's side of a realtime conversation: the service's socket, opened with the
 * short-lived secret the core minted; the person's audio out and the voice's audio in;
 * what was heard, said and called, relayed to the core in order; the core's notes,
 * given to the voice when it is free to speak; barge-in.
 *
 * Nothing here touches the DOM: the socket, the speaker and the core are given, so a
 * test drives it in Node against a fake service (packages/core/src/realtime).
 */

export interface FrontSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

/**
 * The speaker: plays the voice's PCM item by item and says when each began and ended,
 * and whether it was audible the whole time (a muted speaker says false; one that cannot
 * be muted says nothing, and counts as audible).
 */
export interface FrontSpeaker {
  play(itemId: string, pcm: Int16Array): void;
  /** No more audio will come for this item: its end is the end of what is queued. */
  finish(itemId: string): void;
  /** Stops at once (the person spoke): the item that was playing and how much of it was heard. */
  cut(): { itemId: string; playedMs: number } | undefined;
  playing(): boolean;
  onStart?: (itemId: string, at: number) => void;
  onEnd?: (itemId: string, at: number, audible?: boolean) => void;
}

export interface FrontCore {
  /** voice.realtime: in order, one at a time. */
  send(event: VoiceRealtimeEvent): Promise<Pick<VoiceRealtimeResult, "output" | "autoEndAfterReply">>;
  /** The core's notes for this chat. */
  notes(listener: (note: VoiceCallNote) => void): () => void;
}

interface Said {
  text: string;
  startedAt?: number;
  endedAt?: number;
  transcribed: boolean;
  played: boolean;
  /** Played to its end at audible gain. */
  audible?: boolean;
}

type ServerEvent = { type: string; [key: string]: unknown };

/**
 * Words as they come, before the core records the finished sentence (Voce & Chiamate 3.5,
 * the live transcript): the person's while the service transcribes them, the voice's while
 * it generates them. `partial` grows; `done` is the whole sentence (the core's own entry
 * follows it, callStore.ts takes its place then); `gone` is a sentence never said.
 */
export interface FrontWord {
  itemId: string;
  role: "user" | "assistant";
  text: string;
  state: "partial" | "done" | "gone";
  interrupted?: boolean;
  at: number;
}

const OPEN = 1;
/**
 * The microphone's first sample was captured before its buffer went out: by the buffer's
 * own length, and by this much more for the input's latency. Placed earlier, a doubtful
 * speech start falls before a boundary, never after it.
 */
export const CAPTURE_MARGIN_MS = 50;
/** Open and configure, or say why not: a socket that never answers must not hold the microphone. */
const SETUP_MS = 10_000;
/** A change of the open session is confirmed, or said to have failed, within this. */
const UPDATE_MS = 5_000;
/**
 * How long the goodbye of a call the person asked to end may take, from the reply that says
 * it being asked: the call ends then, heard or not (the core ends it itself after six seconds).
 */
export const FAREWELL_MS = 5_000;

/** As in the core (front.ts): a speech start this close after the voice's last word may be its echo. */
const ECHO_AFTER_MS = 500;
/** How far back the voice's words are compared with what the microphone hears. */
const ECHO_WINDOW_MS = 30_000;
const norm = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
/**
 * Words that largely repeat something the voice said: the microphone may have heard the
 * speakers (front.ts `likeVoice`, the same rule). A likeness only ever blocks.
 */
function likeVoice(heard: string, said: string[]) {
  const words = (text: string) => norm(text).split(" ").filter((w) => w.length >= 4);
  const h = words(heard);
  if (h.length < 2) return false;
  return said.some((s) => {
    const v = new Set(words(s));
    return h.filter((w) => v.has(w)).length / h.length >= 0.6;
  });
}

function base64(bytes: Uint8Array) {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
function pcmOf(data: string): Int16Array {
  if (typeof Buffer !== "undefined") {
    const b = Buffer.from(data, "base64");
    return new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.byteLength & ~1)));
  }
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length & ~1);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Int16Array(bytes.buffer);
}

export class FrontCall {
  private socket?: FrontSocket;
  private opened = false;
  private closing = false;
  /** The core hears things in the order they happened, one at a time. */
  private chain: Promise<unknown> = Promise.resolve();
  private said = new Map<string, Said>();
  /** A reply is being generated (response.created → response.done). */
  private responding = false;
  private turns: TurnTaking;
  private buffered = false;
  private interrupted = false;
  private acknowledged = false;
  private automatic = false;
  private idleFarewell = false;
  private speakingItem?: string;
  /** The current reply's function calls, answered by the core. */
  private calls: Array<Promise<{ callId: string; output: string; started?: boolean }>> = [];
  private answering = 0;
  /** The person's items already transcribed: a second transcript of one is not a new sentence. */
  private transcribed = new Set<string>();
  /** Sentences cut or never begun: what still comes of them is not played or said. */
  private gone = new Set<string>();
  /** Each item of the person: when its speech began, and whether the voice was audible then. */
  private speech = new Map<string, { at?: number; overVoice: boolean }>();
  /** The voice's latest words, to tell an echo from the person. */
  private voiceWords: Array<{ text: string; at: number }> = [];
  /** When the voice was last heard (the end of its last sentence, or a cut). */
  private voiceEnded = 0;
  /** When the microphone's first PCM went out: the service's `audio_start_ms` counts from it. */
  private micSince = 0;
  private unsubscribe?: () => void;
  /** The person's words while the service still transcribes them, by item. */
  private hearing = new Map<string, string>();
  /**
   * The person asked by voice to hang up and the core granted it (`end_call`, the result's
   * `autoEndAfterReply`): `armed` until the tool's output goes back to the voice, `goodbye`
   * while the voice generates its short goodbye, `said` once that reply is whole and only its
   * audio is still to be heard, `done` once this window was told to end the call.
   */
  private farewell: "armed" | "goodbye" | "said" | "done" | null = null;
  private farewellTimer?: ReturnType<typeof setTimeout>;
  /** A `session.update` sent during the call, waiting for the service's word (`updateSession`). */
  private updating?: { resolve(): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> };
  /** Times for the evidence: end of speech, first audio of each reply. */
  readonly marks: Array<{ at: number; what: string; detail?: string }> = [];

  constructor(
    private connection: VoiceConnection,
    private deps: {
      socket(url: string, protocols: string[]): FrontSocket;
      core: FrontCore;
      speaker: FrontSpeaker;
      now?: () => number;
      /** The service closed the call, or it failed: the session ends. */
      onClosed?: (reason?: string) => void;
      /** The live transcript's words (FrontWord). */
      onWord?: (word: FrontWord) => void;
      /** A request is starting or its chat turn is still active. */
      onWorking?: (working: boolean) => void;
      /** The person began speaking (true), or their sentence is whole (false). */
      onSpeaking?: (speaking: boolean) => void;
      /** The person asked to hang up and may: the voice says goodbye, then `onAutoEnd`. */
      onClosing?: (closing?: boolean) => void;
      /** The goodbye was heard to its end (or never came): the call is to be ended now, with `voice.call.end`. */
      onAutoEnd?: () => void;
    },
  ) {
    this.turns = new TurnTaking({
      now: () => this.now(),
      busy: () => this.responding || !!this.answering || !!this.calls.length || !!this.farewell,
      playing: () => this.buffered || deps.speaker.playing(),
      speak: (notes, cue) => this.speak(notes, cue),
      working: busy => deps.onWorking?.(busy),
      cancelIdleEnd: () => {
        if (!this.idleFarewell) return;
        this.idleFarewell = false;
        this.farewell = null;
        clearTimeout(this.farewellTimer);
        deps.onClosing?.(false);
      },
    });
    deps.speaker.onStart = (itemId, at) => {
      const s = this.said.get(itemId);
      if (s && s.startedAt === undefined) s.startedAt = at;
    };
    deps.speaker.onEnd = (itemId, at, audible) => {
      this.voiceEnded = Math.max(this.voiceEnded, at);
      const s = this.said.get(itemId);
      if (!s) return;
      s.endedAt = at;
      s.played = true;
      s.audible = audible !== false;
      this.settleSaid(itemId);
      this.turns.settled();
    };
  }

  /** Wall time with its fraction of a millisecond, as the core's (front.ts `clock`). */
  private now() {
    return this.deps.now?.() ?? performance.timeOrigin + performance.now();
  }
  private mark(what: string, detail?: string) {
    this.marks.push({ at: this.now(), what, ...(detail ? { detail } : {}) });
  }

  /** Opens the socket and configures the session; resolves once the service took it. */
  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = (this.socket = this.deps.socket(this.connection.url, this.connection.protocols));
      let configured = false;
      let opening = false;
      const timer = setTimeout(() => {
        if (this.opened) return;
        reject(new Error(t("voice.error.setupTimeout")));
        this.closing = true;
        socket.close(1000, "setup timeout");
      }, SETUP_MS);
      socket.onmessage = (message) => {
        if (this.closing) return;
        let event: ServerEvent;
        try {
          event = JSON.parse(String(message.data)) as ServerEvent;
        } catch {
          return;
        }
        if (!configured && (event.type === "session.created" || event.type === "conversation.created")) {
          configured = true;
          this.send({ type: "session.update", session: this.connection.session });
          return;
        }
        if (!this.opened && !opening && event.type === "session.updated") {
          clearTimeout(timer);
          // The core says the call is still this window's (another window may have stopped
          // it meanwhile): only then the microphone goes out and the voice may speak.
          opening = true;
          // Subscribe before open: a result can arrive during the core round trip.
          for (const note of this.connection.notes ?? [])
            this.turns.receive({ type: "voice.note", conversationId: this.connection.conversationId, callId: this.connection.callId, ...note });
          this.unsubscribe = this.deps.core.notes(note => {
            if (note.callId === this.connection.callId && note.conversationId === this.connection.conversationId)
              this.turns.receive(note);
          });
          void this.relay({ type: "open" }).then(
            () => {
              if (this.closing) return reject(new Error(t("voice.error.closedWhileStarting")));
              this.opened = true;
              this.turns.start();
              resolve();
            },
            (error: Error) => {
              reject(error);
              this.closing = true;
              socket.close(1000, "refused");
            },
          );
          return;
        }
        if (!this.opened && event.type === "error") {
          clearTimeout(timer);
          reject(new Error(this.errorText(event)));
          socket.close();
          return;
        }
        this.handle(event);
      };
      socket.onclose = (event) => {
        clearTimeout(timer);
        const reason = this.closing ? undefined : event.reason || (event.code && event.code !== 1000 ? t("voice.error.closedWithCode", { code: event.code }) : undefined);
        if (!this.opened) reject(new Error(reason ?? t("voice.error.connectFailed")));
        this.closed(reason);
      };
      socket.onerror = () => {
        if (this.opened) return;
        clearTimeout(timer);
        reject(new Error(t("voice.error.connectFailed")));
      };
    });
  }

  /**
   * The microphone's PCM, as it comes. `capturedAt`: when its first sample was captured,
   * if the microphone knows; otherwise its own length before now, and a margin more.
   */
  sendAudio(pcm: Int16Array, capturedAt?: number) {
    if (!this.opened || this.closing) return;
    this.turns.mic(pcm);
    this.micSince ||= (capturedAt ?? this.now() - (pcm.length / this.connection.sampleRate) * 1000) - CAPTURE_MARGIN_MS;
    this.send({ type: "input_audio_buffer.append", audio: base64(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)) });
  }

  /** Ends the call from here: what is still being said is said up to now. */
  stop() {
    if (this.closing) return;
    this.closing = true;
    this.turns.stop();
    clearTimeout(this.farewellTimer);
    const cut = this.deps.speaker.cut();
    if (cut) this.cutSaid(cut.itemId, cut.playedMs, false);
    this.unsubscribe?.();
    this.socket?.close(1000, "stop");
  }

  /**
   * Changes the open session without ending the call (another voice, pace or language): the
   * service's `session.update`, with what the core says the session should now be
   * (`voice.call.update`'s `sessionPatch`). Resolves when the service took it; an error of
   * the service, or no word within five seconds, rejects and the call goes on as it was.
   */
  updateSession(patch: Record<string, unknown>): Promise<void> {
    if (!this.opened || this.closing || this.socket?.readyState !== OPEN) return Promise.reject(new Error(t("voice.error.notActive")));
    this.settleUpdate(new Error(t("voice.error.updateSuperseded")));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.settleUpdate(new Error(t("voice.error.updateTimeout"))), UPDATE_MS);
      this.updating = { resolve, reject, timer };
      this.send({ type: "session.update", session: patch });
    });
  }
  private settleUpdate(error?: Error) {
    const u = this.updating;
    if (!u) return;
    this.updating = undefined;
    clearTimeout(u.timer);
    if (error) u.reject(error);
    else u.resolve();
  }
  private word(itemId: string, role: FrontWord["role"], text: string, state: FrontWord["state"], interrupted?: boolean) {
    if (!itemId) return;
    this.deps.onWord?.({ itemId, role, text, state, ...(interrupted ? { interrupted } : {}), at: Math.round(this.now()) });
  }

  /** Waits for what was relayed to reach the core (tests, and the end of a call). */
  settled() {
    return this.chain.then(() => {});
  }

  // ------------------------------------------------------------------ events

  private handle(event: ServerEvent) {
    switch (event.type) {
      case "input_audio_buffer.speech_started": {
        this.speakingItem = String(event.item_id ?? "");
        this.turns.speech(true);
        this.automatic = false;
        this.deps.onSpeaking?.(true);
        this.mark("speech.started");
        // When the person began, from the service's own count of the audio it got (the
        // event comes ~0.3 s after the words): heard while the voice was audible, or just
        // after it, it may be the voice through the speakers, and never counts as consent.
        // Without that count, or before the audio's origin is known, the start is unknown:
        // never guessed from the event's arrival (it could answer a question asked later).
        if (event.item_id) {
          const counted = typeof event.audio_start_ms === "number" && this.micSince ? this.micSince + event.audio_start_ms : undefined;
          const at = counted === undefined ? undefined : Math.min(counted, this.now());
          this.speech.set(String(event.item_id), { at, overVoice: at === undefined || this.deps.speaker.playing() || at - this.voiceEnded < ECHO_AFTER_MS });
        }
        // Barge-in: the voice stops at once and keeps only what was heard.
        const cut = this.deps.speaker.cut();
        if (cut) this.cutSaid(cut.itemId, cut.playedMs, true);
        for (const [id, s] of this.said) if (!s.played && s.startedAt === undefined) this.dropSaid(id);
        if (this.responding) {
          this.interrupted = true;
          this.send({ type: "response.cancel" });
        }
        if (this.buffered) {
          this.buffered = false;
          this.send({ type: "output_audio_buffer.clear" });
        }
        return;
      }
      case "input_audio_buffer.speech_stopped":
      case "input_audio_buffer.committed":
        if (!this.turns.userSpeaking || (this.speakingItem && event.item_id && event.item_id !== this.speakingItem)) return;
        this.mark("speech.stopped");
        this.turns.speech(false);
        this.deps.onSpeaking?.(false);
        return;
      case "output_audio_buffer.started":
        this.buffered = true;
        return;
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        this.buffered = false;
        this.heardFarewell();
        this.turns.settled();
        return;
      case "session.updated":
        this.settleUpdate();
        return;
      case "conversation.item.input_audio_transcription.delta": {
        const itemId = String(event.item_id ?? "");
        if (!itemId || this.transcribed.has(itemId) || typeof event.delta !== "string") return;
        const text = (this.hearing.get(itemId) ?? "") + event.delta;
        this.hearing.set(itemId, text);
        this.word(itemId, "user", text, "partial");
        return;
      }
      case "conversation.item.input_audio_transcription.completed": {
        const text = typeof event.transcript === "string" ? event.transcript.trim() : "";
        const itemId = String(event.item_id ?? "");
        // One sentence per item: a second transcript of the same audio is not new words.
        if (itemId && this.transcribed.has(itemId)) return;
        if (itemId) this.transcribed.add(itemId);
        this.hearing.delete(itemId);
        this.word(itemId, "user", text, text ? "done" : "gone");
        const speech = this.speech.get(itemId);
        this.speech.delete(itemId);
        // Without a speech start seen, or with one the service did not count, when it began
        // is unknown: it goes in the chat (and may be offered to send), never authorizes.
        const startedAt = speech?.at;
        const recent = this.voiceWords.filter((w) => w.at >= (startedAt ?? this.now()) - ECHO_WINDOW_MS).map((w) => w.text);
        const overVoice = !speech || speech.overVoice || likeVoice(text, recent);
        this.mark("heard", text);
        if (text) this.turns.transcript(text);
        if (text) void this.relay({ type: "heard", text, overVoice, ...(startedAt !== undefined ? { startedAt } : {}) }).catch(() => {});
        return;
      }
      case "response.created":
        this.responding = true;
        this.acknowledged = false;
        this.turns.created();
        this.interrupted = this.turns.userSpeaking;
        if (this.interrupted) this.send({ type: "response.cancel" });
        this.calls = [];
        return;
      case "response.output_audio.delta":
      case "response.audio.delta": {
        const itemId = String(event.item_id ?? "");
        if (typeof event.delta !== "string" || !itemId || this.gone.has(itemId)) return;
        if (this.interrupted || this.turns.userSpeaking) return this.dropSaid(itemId);
        this.acknowledged = true;
        this.saidOf(itemId);
        if (!this.marks.some((m) => m.what === `audio:${itemId}`)) this.mark(`audio:${itemId}`);
        this.deps.speaker.play(itemId, pcmOf(event.delta));
        return;
      }
      case "response.output_audio_transcript.delta":
      case "response.audio_transcript.delta": {
        if (this.gone.has(String(event.item_id ?? ""))) return;
        const s = this.saidOf(String(event.item_id ?? ""));
        if (!s.transcribed && typeof event.delta === "string") {
          s.text += event.delta;
          this.word(String(event.item_id ?? ""), "assistant", s.text, "partial");
        }
        return;
      }
      case "response.output_audio_transcript.done":
      case "response.audio_transcript.done": {
        const itemId = String(event.item_id ?? "");
        if (this.gone.has(itemId)) return;
        const s = this.saidOf(itemId);
        if (typeof event.transcript === "string") s.text = event.transcript;
        s.transcribed = true;
        this.voiceWords = [...this.voiceWords, { text: s.text, at: this.now() }].slice(-12);
        this.mark("said.text", s.text);
        this.word(itemId, "assistant", s.text.trim(), s.text.trim() ? "done" : "gone");
        this.settleSaid(itemId);
        return;
      }
      case "response.output_audio.done":
      case "response.audio.done":
        this.deps.speaker.finish(String(event.item_id ?? ""));
        return;
      case "response.function_call_arguments.done": {
        const callId = String(event.call_id ?? ""),
          name = String(event.name ?? ""),
          args = typeof event.arguments === "string" ? event.arguments : "{}";
        this.mark("call", name);
        // A delayed note or silent timer can never spend a prior utterance,
        // even if the model interprets quoted text as a command.
        if (this.automatic || this.interrupted) {
          this.calls.push(Promise.resolve({ callId, output: "Refused: the person has not answered yet. No actions from internal notes." }));
          return;
        }
        const starting = name === "ask_agent" && !this.turns.workBusy;
        if (starting) this.deps.onWorking?.(true);
        this.calls.push(
          this.relay({ type: "call", callId, name, arguments: args }).then(
            (r) => {
              // «Termina pure la chiamata», granted: the output tells the voice to say goodbye.
              if (r.autoEndAfterReply && !this.farewell) {
                this.farewell = "armed";
                this.deps.onClosing?.();
              }
              return { callId, output: r.output ?? "Done.", started: starting && this.turns.workBusy };
            },
            (error: Error) => ({ callId, output: `Error: ${error.message}` }),
          ),
        );
        return;
      }
      case "response.done": {
        this.responding = false;
        const calls = this.calls;
        this.calls = [];
        const status = (event.response as { status?: string } | undefined)?.status;
        const cancelled = this.interrupted || status === "cancelled";
        const acknowledged = this.acknowledged;
        this.interrupted = false;
        if (calls.length) {
          // Every output first, then one reply that reads them (as xAI's docs ask).
          this.answering++;
          void Promise.all(calls).then((outputs) => {
            this.answering--;
            if (!this.answering && !this.turns.workBusy) this.deps.onWorking?.(false);
            for (const { callId, output } of outputs)
              this.send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: callId, output } });
            // A reply cut by the person is answered by their next turn, not now.
            // A spoken acknowledgement and a successful start in one reply
            // already covered the wait. Do not ask for a second filler.
            const acknowledgedStart = acknowledged && outputs.length === 1 && outputs[0]?.started;
            const reply = !cancelled && !this.turns.userSpeaking && !this.automatic && !acknowledgedStart;
            if (this.farewell === "armed") {
              // The reply just asked for is the goodbye; with none coming, the call ends as asked.
              if (!reply) return this.endFarewell();
              this.sayGoodbye();
              return;
            }
            this.turns.settled(reply, cancelled);
          });
        } else {
          if (status === "completed") void this.relay({ type: "replied" }).catch(() => {});
          // The goodbye is whole (or was cut): what is left of it is its audio.
          if (this.farewell === "goodbye") {
            this.farewell = "said";
            this.heardFarewell();
          }
          this.turns.settled(false, cancelled);
        }
        return;
      }
      case "conversation.item.truncated":
        // The service's own record is cut; the chat already has the sentence, as cut.
        return;
      case "error":
        // A cancel with nothing to cancel is expected: the reply is generated faster than it plays.
        if (/no active response/i.test(this.errorText(event))) {
          if (this.interrupted && this.responding) this.handle({ type: "response.done", response: { status: "cancelled" } });
          return;
        }
        this.mark("error", this.errorText(event));
        // A change of the session the service refused: the call goes on as it was.
        this.settleUpdate(new Error(this.errorText(event)));
        return;
    }
  }

  private errorText(event: ServerEvent) {
    const error = event.error as { message?: string } | undefined;
    return error?.message ?? t("voice.error.generic");
  }

  private saidOf(itemId: string) {
    let s = this.said.get(itemId);
    if (!s) this.said.set(itemId, (s = { text: "", transcribed: false, played: false }));
    return s;
  }

  /**
   * Cut while it played (the person spoke over it, or the call ended). The service is told
   * how much was played, so its own record is cut there. The chat keeps the sentence as it
   * was generated, marked as cut, and at once: there is no waiting for the words heard,
   * and a cut sentence is never what the person heard whole, so it never goes to the agent.
   */
  private cutSaid(itemId: string, playedMs: number, truncate: boolean) {
    const s = this.saidOf(itemId);
    this.said.delete(itemId);
    this.gone.add(itemId);
    this.voiceEnded = Math.max(this.voiceEnded, this.now());
    const heard = playedMs > 0 && !!s.text.trim();
    this.word(itemId, "assistant", s.text.trim(), heard ? "done" : "gone", heard || undefined);
    if (playedMs <= 0) return;
    const endedAt = Math.round(this.now());
    const startedAt = Math.round(Math.min(s.startedAt ?? endedAt - playedMs, endedAt));
    if (truncate) this.send({ type: "conversation.item.truncate", item_id: itemId, content_index: 0, audio_end_ms: Math.round(playedMs) });
    const text = s.text.trim();
    if (text) void this.relay({ type: "said", text, startedAt, endedAt, interrupted: true, audible: false }).catch(() => {});
    this.heardFarewell();
  }

  private dropSaid(itemId: string) {
    this.said.delete(itemId);
    this.gone.add(itemId);
    this.word(itemId, "assistant", "", "gone");
    this.heardFarewell();
  }

  /** The goodbye is over once nothing of it is left to play: then the call ends. */
  private heardFarewell() {
    if (this.farewell !== "said" || this.said.size || this.turns.assistantSpeaking) return;
    this.endFarewell();
  }
  /** Once: what was said last reaches the core first (`said`), then this window ends the call. */
  private endFarewell() {
    if (this.farewell === "done" || this.closing) return;
    this.farewell = "done";
    clearTimeout(this.farewellTimer);
    void this.settled().then(() => {
      if (!this.closing && this.farewell === "done") this.deps.onAutoEnd?.();
    });
  }

  /** A sentence goes to the core once its words and its end are both known. */
  private settleSaid(itemId: string) {
    const s = this.said.get(itemId);
    if (!s || !s.transcribed || !s.played) return;
    this.said.delete(itemId);
    const endedAt = Math.round(s.endedAt ?? this.now());
    const startedAt = Math.round(Math.min(s.startedAt ?? endedAt, endedAt));
    const text = s.text.trim();
    if (text) void this.relay({ type: "said", text, startedAt, endedAt, interrupted: false, audible: s.audible !== false }).catch(() => {});
    this.heardFarewell();
  }

  private sayGoodbye() {
    this.farewell = "goodbye";
    this.farewellTimer = setTimeout(() => this.endFarewell(), FAREWELL_MS);
    this.send({ type: "response.create" });
  }

  private speak(notes: VoiceCallNote[], cue?: Cue) {
    // Grok reads these as prefixed user items. A system item was ignored in
    // service tests, and per-response instructions closed the socket.
    const texts = notes.map(note => note.text);
    if (cue === "check") texts.push("[Cadrega] Silence check. Briefly ask if they're still there and would like to continue.");
    if (cue === "goodbye") texts.push("[Cadrega] Idle goodbye. Say only a short warm goodbye.");
    for (const text of texts)
      this.send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
    this.automatic = !!texts.length && !notes.some(n => n.kind === "typed");
    if (cue === "goodbye") {
      this.idleFarewell = true;
      this.deps.onClosing?.();
      return this.sayGoodbye();
    }
    if (texts.length && !cue && !notes.some(n => n.speak)) return;
    if (texts.length) this.mark(cue ?? "note", texts.join(" | "));
    this.send({ type: "response.create" });
  }

  private relay(event: VoiceRealtimeEvent | (() => Promise<VoiceRealtimeEvent | null>)): Promise<Pick<VoiceRealtimeResult, "output" | "autoEndAfterReply">> {
    const next = this.chain.then(async () => {
      const value = typeof event === "function" ? await event() : event;
      return value ? this.deps.core.send(value) : {};
    });
    this.chain = next.catch(() => {});
    return next;
  }

  private send(message: Record<string, unknown>) {
    if (this.socket?.readyState === OPEN) this.socket.send(JSON.stringify(message));
  }

  private closed(reason?: string) {
    clearTimeout(this.farewellTimer);
    this.turns.stop();
    this.unsubscribe?.();
    this.settleUpdate(new Error(reason ?? t("voice.error.closed")));
    if (this.answering) this.deps.onWorking?.(false);
    if (this.opened) {
      this.opened = false;
      if (!this.closing) void this.relay({ type: "closed", ...(reason ? { reason: reason.slice(0, 400) } : {}) }).catch(() => {});
    }
    this.deps.onClosed?.(reason);
  }
}
