import { Cell, mergeVoiceEntry, type Client } from "@cadrega/client";
import type {
  Conversation,
  Push,
  RealtimeEngine,
  VoiceCallPush,
  VoiceCallRecord,
  VoiceCallState,
  VoiceTranscriptEntry,
} from "@cadrega/contracts";
import { t } from "../i18n";
import { inOtherWindow, servesOtherComputer } from "../inWindow";
import { callError, callIsOver, clampSpeed, type CallErrorKind } from "./callFormat";
import type { FrontWord } from "./realtime";
import { voiceSession, type CallOptions, type CallPatch, type VoiceLanguage, type VoiceLevels, type VoiceSession } from "./session";
import { voiceSettings } from "./settings";

/**
 * The call of this window (Voce & Chiamate 3.5), as every piece that draws it reads it: the
 * floating pill, the Bot's panel, the composer. The pill is the call's one face: nothing
 * else in the window shows a call that is on (no panel tab, no notice in the island).
 *
 * One page of the window holds the call's transport (its microphone, its socket or WebRTC):
 * the host, which is the page that mounts the pill (the app's window on the web, the `call`
 * surface in the native shell). Every other page is a guest: it hears the core's news of the
 * call itself (`voice.call.*` pushes), hears from the host what only the host knows (mute,
 * the words still being said, the levels), and asks the host for what it wants done. They talk over a BroadcastChannel: pages of one window share an
 * origin, and nothing of this leaves the Mac.
 */
export type CallPhase = "idle" | "ringing" | "connecting" | "live" | "ending" | "failed";
export interface CallRing {
  callId: string;
  conversationId: string;
  botName: string;
  botColor?: string;
  reason?: string;
  /** Asked by the core's contract; a call here is voice alone, and is answered as one. */
  video?: boolean;
  at: number;
}
export interface CallFailure {
  kind: CallErrorKind;
  message: string;
}
/** A sentence still being said or transcribed here, before the core records it. */
export interface LiveEntry extends VoiceTranscriptEntry {
  done?: boolean;
}
export interface CallUiState {
  call: VoiceCallState | null;
  phase: CallPhase;
  /** The chat the call is on, known from the press (before the core answers). */
  conversationId: string | null;
  talker: "user" | "assistant" | null;
  muted: boolean;
  speakerMuted: boolean;
  /**
   * The person asked by voice to hang up (`end_call`): the voice says its short goodbye, and
   * the call ends when it has been heard.
   */
  closing: boolean;
  error: CallFailure | null;
  /** Something that did not stop the call (a voice the service refused, a frame not sent). */
  notice: string | null;
  engine: RealtimeEngine | null;
  voice: string;
  speed: number;
  language: VoiceLanguage;
  /** The call's sentences as the core recorded them. */
  entries: VoiceTranscriptEntry[];
  /** The sentences still on their way. */
  live: LiveEntry[];
  ringing: CallRing | null;
  /** The current turn is working, even after the initial tool response. */
  working: boolean;
  /** A change of voice or engine is on its way. */
  switching: boolean;
}
export const CALL_IDLE: CallUiState = {
  call: null,
  phase: "idle",
  conversationId: null,
  talker: null,
  muted: false,
  speakerMuted: false,
  closing: false,
  error: null,
  notice: null,
  engine: null,
  voice: "",
  speed: 1,
  language: "auto",
  entries: [],
  live: [],
  ringing: null,
  working: false,
  switching: false,
};

/** Whether the pill shows: a call on, one ringing, or one that failed and says why. Nothing puts it away. */
export function pillShows(state: Pick<CallUiState, "phase">) {
  return state.phase !== "idle";
}

/** What is shown of the conversation: the recorded sentences and the ones on their way, in the order they began. */
export function shownEntries(state: Pick<CallUiState, "entries" | "live">): LiveEntry[] {
  if (!state.live.length) return state.entries;
  return [...state.entries, ...state.live.map((e) => ({ ...e, partial: true }))].sort((a, b) => a.at - b.at);
}
/** The live transcript after a word of the transport: a sentence grows, ends, or is taken back. */
export function mergeWord(live: LiveEntry[], word: FrontWord): LiveEntry[] {
  const id = `live:${word.itemId}`,
    prior = live.find((e) => e.id === id);
  if (word.state === "gone" || (!word.text && word.state === "done")) return prior ? live.filter((e) => e !== prior) : live;
  const entry: LiveEntry = {
    id,
    role: word.role,
    text: word.text,
    at: prior?.at ?? word.at,
    partial: true,
    ...(word.interrupted ? { interrupted: true } : {}),
    ...(word.state === "done" ? { done: true } : {}),
  };
  return prior ? live.map((e) => (e === prior ? entry : e)) : [...live, entry];
}
/** The core recorded a sentence: the one on its way that it is, the oldest finished of that speaker, leaves. */
export function settleLive(live: LiveEntry[], entry: VoiceTranscriptEntry): LiveEntry[] {
  if (entry.partial || entry.role === "system") return live;
  const match = live.find((e) => e.role === entry.role && e.done) ?? live.find((e) => e.role === entry.role && e.text.trim() === entry.text.trim());
  return match ? live.filter((e) => e !== match) : live;
}
/** Finished sentences the core never recorded (its answer lost) do not stay for ever. */
const STALE_MS = 20_000;
const fresh = (live: LiveEntry[], now: number) => (live.some((e) => e.done && now - e.at > STALE_MS) ? live.filter((e) => !e.done || now - e.at <= STALE_MS) : live);

const phaseOf = (status: VoiceCallState["status"]): CallPhase =>
  status === "ringing" ? "ringing" : status === "connecting" ? "connecting" : status === "live" ? "live" : status === "ending" ? "ending" : "idle";

/** The store after a piece of the core's news of a call. Pure: the host and its guests read it the same. */
export function applyCallPush(state: CallUiState, push: VoiceCallPush, now = Date.now()): CallUiState {
  switch (push.type) {
    case "voice.call.ring": {
      // A call already on keeps the window: the core refuses a second, and this is only its echo.
      if (state.call && state.call.id !== push.callId && !callIsOver(state.call.status)) return state;
      const { type: _type, ...ring } = push;
      return { ...state, ringing: ring, phase: state.phase === "idle" || state.phase === "failed" ? "ringing" : state.phase, conversationId: push.conversationId, error: null };
    }
    case "voice.call.transcript": {
      if (state.call?.id !== push.callId) return state;
      return { ...state, entries: mergeVoiceEntry(state.entries, push.entry), live: fresh(settleLive(state.live, push.entry), now) };
    }
    case "voice.call.state": {
      const call = push.call,
        mine = state.call?.id === call.id || state.ringing?.callId === call.id;
      // Another call's news while one is on here: not this window's.
      if (!mine && state.call && !callIsOver(state.call.status)) return state;
      // A summary written long after: only the call still shown hears it.
      if (!mine && callIsOver(call.status)) return state;
      if (callIsOver(call.status)) {
        const failed = call.status === "failed" && !!call.reason && state.phase !== "ending" && state.phase !== "idle";
        return {
          ...CALL_IDLE,
          call,
          entries: state.entries,
          conversationId: call.conversationId,
          engine: call.engine,
          voice: call.voice,
          speed: call.speed,
          language: call.language,
          phase: failed ? "failed" : "idle",
          error: failed ? { kind: "connection", message: call.reason! } : state.phase === "failed" ? state.error : null,
        };
      }
      const begun = state.call?.id !== call.id;
      return {
        ...state,
        call,
        conversationId: call.conversationId,
        // The host's own «ending» (the press on Riaggancia) is not undone by a late «live».
        phase: state.phase === "ending" && call.status !== "ringing" ? "ending" : phaseOf(call.status),
        engine: call.engine,
        voice: state.switching ? state.voice : call.voice,
        speed: state.switching ? state.speed : call.speed,
        language: state.switching ? state.language : call.language,
        ringing: call.status === "ringing" ? state.ringing : null,
        entries: begun ? [] : state.entries,
        live: begun ? [] : state.live,
        error: null,
      };
    }
  }
}

export interface StartOptions extends Omit<CallOptions, "onConversation"> {
  /** With no chat: the folder a new chat is made in; none: a chat without a project. */
  cwd?: string | null;
}

type Command =
  | { name: "start"; options: StartOptions }
  | { name: "retry"; engine?: RealtimeEngine }
  | { name: "hangup" | "toggleMute" | "toggleSpeaker" | "answer" | "decline" | "dismiss" }
  | { name: "update"; patch: CallPatch }
  | { name: "text"; text: string };
type Wire =
  | { t: "hello" }
  | { t: "state"; state: Partial<CallUiState> }
  | { t: "levels"; mic: number; out: number }
  | { t: "cmd"; id: string; command: Command }
  | { t: "ack"; id: string }
  | { t: "result"; id: string; error?: string };
export interface CallChannel {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  close(): void;
}
export const CALL_CHANNEL = "cadrega-call";
/** A guest that asked and heard no host within this holds the call itself, as the composer always did. */
const HOST_WAIT_MS = 1_200;
/** In the native shell, a dormant Call surface wakes on `call.wake` and announces itself over BroadcastChannel. */
const WAKE_WAIT_MS = 4_000;
const LEVELS_MS = 80;
const NOTICE_MS = 6_000;

/** Ask the native shell (if present) to wake the dormant window-wide Call surface (`/?surface=call`). */
function wakeNativeCallHost(): boolean {
  if (typeof window === "undefined") return false;
  const req = (window as { cadregaDesktop?: { shell?: { request?(body: unknown): Promise<unknown> } } }).cadregaDesktop?.shell?.request;
  if (typeof req !== "function") return false;
  void req({ action: "call.wake" }).catch(() => {});
  return true;
}

export interface CallStoreDeps {
  session?: VoiceSession;
  channel?: CallChannel | null;
  /** A chat brought in front (the one a call made). */
  select?(conversationId: string): void;
  now?(): number;
}

export class CallStore {
  readonly state = new Cell<CallUiState>(CALL_IDLE);
  readonly session: VoiceSession;
  /** Whether this page holds the call's transport. */
  host = false;
  /** Whether a page of this window draws the pill: this one, or one heard from. */
  hosted = false;
  private channel: CallChannel | null;
  private page = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : String(Math.random());
  private lastStart: StartOptions | null = null;
  private waiting = new Map<string, { command: Command; resolve(): void; reject(error: Error): void; acked: boolean; timer?: ReturnType<typeof setTimeout> }>();
  private remoteLevels: VoiceLevels = { mic: 0, out: 0 };
  private timers: Array<ReturnType<typeof setInterval>> = [];
  private noticeTimer?: ReturnType<typeof setTimeout>;
  private said = "";
  private select?: (conversationId: string) => void;
  private stops: Array<() => void> = [];

  constructor(
    private client: Client,
    private deps: CallStoreDeps = {},
  ) {
    this.session = deps.session ?? voiceSession(client);
    this.select = deps.select;
    this.channel =
      deps.channel !== undefined
        ? deps.channel
        : typeof window !== "undefined" && typeof BroadcastChannel !== "undefined"
          ? (new BroadcastChannel(CALL_CHANNEL) as unknown as CallChannel)
          : null;
    if (this.channel) this.channel.onmessage = (event) => this.heard(event.data as Wire);
    const onPush = (push: Push) => {
      if (push.type === "voice.call.state" || push.type === "voice.call.transcript" || push.type === "voice.call.ring") this.pushed(push);
    };
    client.pushes?.add(onPush);
    this.stops.push(() => void client.pushes?.delete(onPush));
    // A guest that opens during a call asks the host where things stand.
    this.post({ t: "hello" });
  }

  private now() {
    return this.deps.now?.() ?? Date.now();
  }
  private set(patch: Partial<CallUiState>) {
    const next = { ...this.state.get(), ...patch };
    this.state.set(next);
    if (this.host) this.announce();
  }
  private post(message: Wire) {
    try {
      this.channel?.postMessage(message);
    } catch {
      // A closed channel (the page going): nothing to tell.
    }
  }
  /** The host says what it knows; twice the same is said once. */
  private announce(force = false) {
    if (!this.channel) return;
    const state = this.state.get();
    const text = JSON.stringify(state);
    if (!force && text === this.said) return;
    this.said = text;
    this.post({ t: "state", state });
  }

  /**
   * This page holds the call from now on: it mounts the pill. Its session tells the store
   * what the transport hears; the levels go out to the guests while a call is on. The answer
   * undoes it.
   */
  mount(options: { select?(conversationId: string): void } = {}) {
    this.host = true;
    this.hosted = true;
    if (options.select) this.select = options.select;
    this.session.hooks = {
      record: (record) => this.adopt(record),
      word: (word) => this.set({ live: fresh(mergeWord(this.state.get().live, word), this.now()) }),
      working: (working) => this.set({ working }),
      speaking: (speaking) => {
        if (speaking) this.set({ talker: "user" });
      },
      // «Termina pure la chiamata»: the goodbye is being said; the session ends the call after it.
      closing: (closing = true) => {
        if (this.state.get().phase === "live") this.set({ closing });
      },
      closed: (reason) => this.set({ phase: "failed", error: { kind: "connection", message: reason } }),
    };
    const offSession = this.session.state.subscribe(() => this.followSession());
    const levels = setInterval(() => this.tick(), LEVELS_MS);
    this.timers.push(levels);
    this.announce(true);
    return () => {
      this.host = false;
      this.session.hooks = {};
      offSession();
      clearInterval(levels);
      this.timers = this.timers.filter((t) => t !== levels);
    };
  }
  dispose() {
    for (const stop of this.stops) stop();
    for (const timer of this.timers) clearInterval(timer);
    clearTimeout(this.noticeTimer);
    this.channel?.close();
  }

  /** The levels the orb and the waveform draw: the transport's own here, the host's last word elsewhere. */
  levels(): VoiceLevels {
    return this.host ? this.session.levels() : this.remoteLevels;
  }
  /** Who is speaking, from the levels: the voice first (the microphone hears it too). */
  tick(levels: VoiceLevels = this.levels()) {
    const state = this.state.get();
    if (state.phase !== "live") {
      if (state.talker) this.set({ talker: null });
      return;
    }
    this.post({ t: "levels", mic: levels.mic, out: levels.out });
    const talker = levels.out > 0.06 ? "assistant" : levels.mic > 0.12 ? "user" : null;
    if (talker !== state.talker) this.set({ talker });
  }

  private pushed(push: VoiceCallPush) {
    const before = this.state.get(),
      next = applyCallPush(before, push, this.now());
    if (next === before) return;
    this.state.set(next);
    if (this.host) this.announce();
  }
  private adopt(record: VoiceCallRecord) {
    const { entries, ...call } = record;
    const state = this.state.get(),
      same = state.call?.id === record.id;
    this.set({
      call: { ...call, entryCount: entries.length },
      conversationId: record.conversationId,
      engine: record.engine,
      voice: record.voice,
      speed: record.speed,
      language: record.language,
      // What this page already heard of the same call stays; a record read anew is the whole of it.
      entries: same && state.entries.length >= entries.length ? state.entries : entries,
      ringing: null,
    });
  }
  private followSession() {
    const s = this.session.state.get(),
      state = this.state.get();
    const patch: Partial<CallUiState> = {};
    if (s.micMuted !== state.muted) patch.muted = s.micMuted;
    if (s.outMuted !== state.speakerMuted) patch.speakerMuted = s.outMuted;
    if (s.phase === "active" && state.phase === "connecting") patch.phase = "live";
    if (s.phase === "stopping" && (state.phase === "live" || state.phase === "connecting")) patch.phase = "ending";
    // The transport let go with no word from the core (a call the composer started the old way).
    if (s.phase === "idle" && (state.phase === "live" || state.phase === "ending") && !this.session.busy) {
      patch.phase = "idle";
      patch.live = [];
      patch.working = false;
      patch.talker = null;
      patch.closing = false;
    }
    if (Object.keys(patch).length) this.set(patch);
  }
  private note(message: string) {
    clearTimeout(this.noticeTimer);
    this.set({ notice: message });
    this.noticeTimer = setTimeout(() => this.set({ notice: null }), NOTICE_MS);
  }

  // ------------------------------------------------------------------ guests

  private heard(message: Wire) {
    if (!message || typeof message !== "object") return;
    switch (message.t) {
      case "hello":
        if (this.host) this.announce(true);
        return;
      case "state": {
        if (this.host) return;
        this.hosted = true;
        this.state.set({ ...this.state.get(), ...message.state });
        // A dormant Call surface that just woke up missed commands sent before it opened: re-deliver them now.
        for (const [id, w] of this.waiting) {
          if (!w.acked) this.post({ t: "cmd", id, command: w.command });
        }
        return;
      }
      case "levels":
        if (!this.host) this.remoteLevels = { mic: message.mic, out: message.out };
        return;
      case "ack": {
        const w = this.waiting.get(message.id);
        if (w) {
          w.acked = true;
          clearTimeout(w.timer);
        }
        return;
      }
      case "result": {
        const w = this.waiting.get(message.id);
        if (!w) return;
        this.waiting.delete(message.id);
        clearTimeout(w.timer);
        if (message.error) w.reject(new Error(message.error));
        else w.resolve();
        return;
      }
      case "cmd":
        if (!this.host) return;
        this.post({ t: "ack", id: message.id });
        void this.run(message.command).then(
          () => this.post({ t: "result", id: message.id }),
          (error) => this.post({ t: "result", id: message.id, error: String(error instanceof Error ? error.message : error) }),
        );
        return;
    }
  }
  /** Done here by the host; asked of the host by a guest, which holds the call itself if no host answers. */
  private send(command: Command): Promise<void> {
    if (this.host || !this.channel) return this.run(command);
    const id = `${this.page}:${Math.random().toString(36).slice(2)}`;
    const woke = !this.hosted && (command.name === "start" || command.name === "answer") && wakeNativeCallHost();
    return new Promise<void>((resolve, reject) => {
      const entry = { command, resolve, reject, acked: false, timer: undefined as ReturnType<typeof setTimeout> | undefined };
      entry.timer = setTimeout(() => {
        if (entry.acked) return;
        this.waiting.delete(id);
        // No page holds calls in this window: this one does, as the composer always did, and
        // says here what fails (no pill shows it). A page of another Computer cannot: its
        // core is not this Mac's.
        const said = (error: unknown) => {
          this.client.error?.set(callError(error).message);
          reject(error);
        };
        if (servesOtherComputer() || inOtherWindow()) return said(new Error(t("voice.error.startFromThisMac")));
        if (command.name === "start" || command.name === "answer") this.mount();
        this.run(command).then(resolve, said);
      }, woke ? WAKE_WAIT_MS : HOST_WAIT_MS);
      this.waiting.set(id, entry);
      this.post({ t: "cmd", id, command });
    });
  }
  private async run(command: Command): Promise<void> {
    switch (command.name) {
      case "start":
        return this.doStart(command.options);
      case "retry":
        return this.lastStart ? this.doStart({ ...this.lastStart, ...(command.engine ? { engine: command.engine, voice: undefined } : {}) }) : undefined;
      case "hangup":
        return this.doHangup();
      case "toggleMute":
        return this.session.toggleMic();
      case "toggleSpeaker":
        return this.session.toggleOut();
      case "answer":
        return this.doAnswer();
      case "decline":
        return this.doDecline();
      case "dismiss":
        if (this.state.get().phase === "failed") this.set({ ...CALL_IDLE });
        else this.set({ error: null, notice: null });
        return;
      case "update":
        return this.doUpdate(command.patch);
      case "text":
        return this.session.text(command.text);
    }
  }

  // ----------------------------------------------------------------- actions

  /** Starts a call: «Mi collego…» shows from the press, and whatever fails is said with a way out. */
  start(options: StartOptions = {}, here?: { onConversation?(id: string): void }) {
    // Held by this page, the chat the call makes is told to whoever pressed (the composer adopts it).
    if (here && (this.host || !this.channel)) return this.doStart(options, here);
    return this.send({ name: "start", options });
  }
  /** Again, as it was asked; or with another engine. */
  retry(engine?: RealtimeEngine) {
    return this.send({ name: "retry", ...(engine ? { engine } : {}) });
  }
  hangup() {
    return this.send({ name: "hangup" });
  }
  toggleMute() {
    return this.send({ name: "toggleMute" });
  }
  toggleSpeaker() {
    return this.send({ name: "toggleSpeaker" });
  }
  answer() {
    return this.send({ name: "answer" });
  }
  decline() {
    return this.send({ name: "decline" });
  }
  dismiss() {
    return this.send({ name: "dismiss" });
  }
  /** Another voice, pace, language or engine, while the call goes on. */
  update(patch: CallPatch) {
    return this.send({ name: "update", patch: patch.speed !== undefined ? { ...patch, speed: clampSpeed(patch.speed) } : patch });
  }
  text(text: string) {
    return this.send({ name: "text", text });
  }

  private async doStart(options: StartOptions, here?: { onConversation?(id: string): void }) {
    const state = this.state.get();
    if (state.phase !== "idle" && state.phase !== "failed") throw new Error(t("voice.error.alreadyActive"));
    this.lastStart = options;
    // A call is voice alone, in the chat it is asked on: no camera, no linked side chat (the
    // core chooses `inline` on a chat and `bot` on a Bot when no mode is named).
    const { cwd, video: _video, newLinked: _newLinked, mode, ...asked } = options;
    const call = { ...asked, ...(mode && mode !== "linked" ? { mode } : {}) };
    this.set({
      ...CALL_IDLE,
      phase: "connecting",
      conversationId: options.conversationId ?? null,
      engine: options.engine ?? null,
      voice: options.voice ?? "",
    });
    try {
      let conversationId = options.conversationId;
      if (!conversationId && cwd) {
        // A new chat in a folder: made first, then called (Composer.tsx `startVoice`).
        const made = await this.client.request<Conversation>({
          method: "conversation.create",
          cwd,
          provider: options.selection?.provider ?? "codex",
          ...(options.selection?.providerInstanceId ? { providerInstanceId: options.selection.providerInstanceId } : {}),
          title: t("voice.chatTitle"),
        });
        conversationId = made.id;
        if (here?.onConversation) here.onConversation(made.id);
        else this.select?.(made.id);
        this.set({ conversationId });
      }
      const record = await this.session.startCall({
        ...call,
        ...(conversationId ? { conversationId } : {}),
        // A chat the core made for the call comes in front.
        onConversation: (id) => {
          if (!conversationId) {
            if (here?.onConversation) here.onConversation(id);
            else this.select?.(id);
          }
          this.set({ conversationId: id });
        },
      });
      // A Stop cancelled it meanwhile: nothing to say.
      if (!record) {
        if (this.state.get().phase === "connecting") this.set({ ...CALL_IDLE });
        return;
      }
      if (this.session.state.get().phase === "active" && this.state.get().phase === "connecting") this.set({ phase: "live" });
    } catch (error) {
      this.set({ ...CALL_IDLE, phase: "failed", conversationId: this.state.get().conversationId, engine: this.state.get().engine, error: callError(error) });
      throw error;
    }
  }
  private async doHangup() {
    const state = this.state.get();
    if (state.phase === "idle") return;
    if (state.phase === "failed") return this.set({ ...CALL_IDLE });
    if (state.phase === "ringing") return this.doDecline();
    this.set({ phase: "ending" });
    if (this.session.busy) await this.session.stop();
    // A call held by another window of the app: the core ends it.
    else if (state.call) await this.client.request({ method: "voice.call.end", callId: state.call.id }).catch((e) => this.client.error.set(String(e)));
    if (this.state.get().phase === "ending") this.set({ ...CALL_IDLE, call: this.state.get().call, entries: this.state.get().entries });
  }
  private async doAnswer() {
    const ring = this.state.get().ringing;
    if (!ring) return;
    this.lastStart = { conversationId: ring.conversationId };
    this.set({ phase: "connecting", ringing: null, conversationId: ring.conversationId, error: null });
    try {
      // Answered as a voice call, whatever the ring asked: no camera opens here.
      const record = await this.session.answerCall(ring.callId, ring.conversationId, ring.video ? false : undefined);
      if (!record) return;
      if (this.session.state.get().phase === "active" && this.state.get().phase === "connecting") this.set({ phase: "live" });
    } catch (error) {
      this.set({ ...CALL_IDLE, phase: "failed", conversationId: ring.conversationId, error: callError(error) });
      throw error;
    }
  }
  private async doDecline() {
    const ring = this.state.get().ringing;
    if (!ring) return;
    this.set({ ...CALL_IDLE });
    await this.client.request({ method: "voice.call.decline", callId: ring.callId }).catch((e) => this.client.error.set(String(e)));
  }
  private async doUpdate(patch: CallPatch) {
    const before = this.state.get();
    if (before.phase !== "live" || !before.call) throw new Error(t("voice.error.notActive"));
    if (before.switching) throw new Error(t("voice.error.waitSwitch"));
    const engine = patch.engine && patch.engine !== before.engine ? patch.engine : undefined;
    // Shown at once: the mixer's check moves with the press.
    this.set({
      switching: true,
      ...(engine ? { engine, phase: "connecting" as const, live: [] } : {}),
      ...(patch.voice !== undefined ? { voice: patch.voice } : {}),
      ...(patch.speed !== undefined ? { speed: patch.speed } : {}),
      ...(patch.language !== undefined ? { language: patch.language } : {}),
    });
    try {
      const record = await this.session.updateCall(patch);
      this.set({ switching: false, phase: this.session.state.get().phase === "active" ? "live" : this.state.get().phase });
      this.adopt(record);
      void this.remember(record, !!engine);
    } catch (error) {
      const failure = callError(error);
      // The session let the call go (an engine that did not connect): the pill says why.
      if (!this.session.busy) {
        this.set({ ...CALL_IDLE, phase: "failed", conversationId: before.conversationId, engine: engine ?? before.engine, error: failure });
      } else {
        this.set({ switching: false, phase: "live", engine: before.engine, voice: before.voice, speed: before.speed, language: before.language });
        // The core already keeps the new choice: put back what the service still speaks with.
        if (!engine)
          void this.client
            .request({ method: "voice.call.update", callId: before.call.id, voice: before.voice, speed: before.speed, language: before.language })
            .catch(() => {});
        this.note(failure.message);
      }
      throw error;
    }
  }
  /** The choice outlives the call: a Bot keeps it as its own voice, a chat as Settings › Voce's. */
  private async remember(record: VoiceCallRecord, engineChanged: boolean) {
    try {
      const chat = this.client.conversations.get().find((c) => c.id === record.conversationId);
      if (record.remoteComputerPin) return;
      if (chat?.bot && !chat.group) {
        await this.client.request({
          method: "bot.update",
          conversationId: chat.id,
          patch: { voice: { ...chat.bot.voice, engine: record.engine, voice: record.voice, speed: record.speed, language: record.language } },
        } as never);
        return;
      }
      if (engineChanged) return;
      const store = voiceSettings(this.client);
      await store.load();
      const settings = store.state.get();
      await store.save({
        realtime: {
          ...settings.realtime,
          speed: record.speed,
          language: record.language,
          voices: { ...settings.realtime.voices, [record.engine]: record.voice },
        },
        ...(record.engine === "codex" ? { voice: record.voice as typeof settings.voice } : {}),
      });
    } catch {
      // The call goes on with it; the next one starts as Settings says.
    }
  }
}

const stores = new WeakMap<Client, CallStore>();
/** The window's call, for this page. */
export function callStore(client: Client) {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new CallStore(client)));
  return store;
}
