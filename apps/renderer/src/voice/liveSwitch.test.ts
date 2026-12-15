/**
 * A call changed while it goes on (session.ts `updateCall`, realtime.ts `updateSession`):
 * on Grok another voice, pace or language goes to the service on the open socket
 * (`session.update` with the core's `sessionPatch`) and the call never stops; another
 * engine is a hand-over on the same call and transcript — the old transport let go without
 * ending the call in the core, the new one opened, the microphone never closed. And the
 * words of the live transcript, as the socket gives them.
 */
import { afterEach, expect, it, vi } from "vitest";
import { Cell, type Client } from "@cadrega/client";
import type { VoiceCallRecord, VoiceConnection } from "@cadrega/contracts";

const fake = vi.hoisted(() => ({ openMic: vi.fn() }));
vi.mock("./audio", () => ({
  audioContext: () => ({ close: async () => {}, resume: async () => {}, createAnalyser: () => ({}), createMediaStreamSource: () => ({ connect() {} }) }),
  openMicrophone: () => fake.openMic(),
  PcmSpeaker: class {
    analyser = {};
    muted = false;
    play() {}
    finish() {}
    cut() {
      return undefined;
    }
    playing() {
      return false;
    }
    close() {}
  },
}));
import { VoiceSession } from "./session";
import { FrontCall, type FrontSocket, type FrontWord } from "./realtime";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  fake.openMic.mockReset();
});
const tick = () => new Promise<void>((r) => setImmediate(r));

const record = (patch: Partial<VoiceCallRecord> = {}): VoiceCallRecord => ({
  id: "call-1",
  conversationId: "chat",
  kind: "chat",
  direction: "outgoing",
  engine: "grok",
  voice: "liora",
  speed: 1,
  language: "auto",
  videoEnabled: false,
  startedAt: 1,
  status: "connecting",
  summaryStatus: "none",
  entries: [],
  ...patch,
});
const connection: VoiceConnection = { conversationId: "chat", callId: "call-1", engine: "grok", url: "wss://fake.invalid", protocols: ["fake-secret"], session: { voice: "liora" }, sampleRate: 24000 };

class Socket implements FrontSocket {
  static all: Socket[] = [];
  readyState = 1;
  sent: any[] = [];
  /** How the service answers a `session.update` after the first: true takes it, a string refuses it. */
  answer: true | string | null = true;
  onopen: FrontSocket["onopen"] = null;
  onmessage: FrontSocket["onmessage"] = null;
  onclose: FrontSocket["onclose"] = null;
  onerror: FrontSocket["onerror"] = null;
  constructor() {
    Socket.all.push(this);
    queueMicrotask(() => this.say({ type: "session.created" }));
  }
  say(event: unknown) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
  send(raw: string) {
    const data = JSON.parse(raw);
    this.sent.push(data);
    if (data.type !== "session.update") return;
    const first = this.sent.filter((m) => m.type === "session.update").length === 1;
    if (first || this.answer === true) queueMicrotask(() => this.say({ type: "session.updated" }));
    else if (typeof this.answer === "string") queueMicrotask(() => this.say({ type: "error", error: { message: this.answer } }));
  }
  close() {
    this.readyState = 3;
    this.onclose?.({ code: 1000 });
  }
}

function fixture(update: (cmd: any) => any) {
  Socket.all = [];
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  vi.stubGlobal("WebSocket", Socket);
  const peers: any[] = [];
  vi.stubGlobal(
    "RTCPeerConnection",
    class {
      connectionState = "new";
      tracks: unknown[] = [];
      closed = false;
      remote?: unknown;
      ontrack: unknown = null;
      onconnectionstatechange: (() => void) | null = null;
      constructor() {
        peers.push(this);
      }
      addTrack(track: unknown) {
        this.tracks.push(track);
      }
      channel = { readyState: "open", send: vi.fn() };
      createDataChannel() { return this.channel; }
      async createOffer() {
        return { sdp: "offer-sdp" };
      }
      async setLocalDescription() {}
      async setRemoteDescription(d: unknown) {
        this.remote = d;
      }
      close() {
        this.closed = true;
      }
    },
  );
  vi.stubGlobal("document", { createElement: () => ({ remove() {}, play: async () => {} }), body: { append() {} } });
  const track = { stop: vi.fn(), enabled: true };
  fake.openMic.mockImplementation(async () => ({ stream: { getTracks: () => [track], getAudioTracks: () => [track] }, analyser: {}, close: () => track.stop() }));
  const commands: any[] = [];
  const pushes = new Set<(push: any) => void>();
  const client = {
    transport: { clientId: "window-1" },
    error: new Cell<string | null>(null),
    conversations: new Cell([{ id: "chat" }]),
    connected: new Cell(true),
    pushes,
    refresh: async () => {},
    request: async (cmd: any) => {
      commands.push(cmd);
      if (cmd.method === "voice.call.start") return { call: record(), connection };
      if (cmd.method === "voice.call.update") return update(cmd);
      if (cmd.method === "voice.start") return { conversationId: "chat", sdp: "answer-sdp" };
      if (cmd.method === "voice.call.end") return record({ status: "ended" });
      return {};
    },
  } as unknown as Client;
  return { session: new VoiceSession(client), commands, track, peers, push: (p: any) => pushes.forEach((fn) => fn(p)) };
}

it("on Grok another voice, pace and language go on the open socket and the call never stops", async () => {
  const patch = { voice: "ara", instructions: "Parla a 1.2x", audio: { input: { transcription: { language: "it" } } } };
  const f = fixture((cmd) => ({ call: record({ status: "live", voice: cmd.voice, speed: cmd.speed, language: cmd.language }), sessionPatch: patch }));
  const records: VoiceCallRecord[] = [];
  f.session.hooks = { record: (r) => records.push(r) };
  await f.session.startCall({ conversationId: "chat", mode: "inline" });
  expect(f.session.state.get()).toMatchObject({ phase: "active", callId: "call-1" });
  expect(f.commands[0]).toMatchObject({ method: "voice.call.start", conversationId: "chat", mode: "inline", clientId: "window-1" });

  const updated = await f.session.updateCall({ voice: "ara", speed: 1.2, language: "it" });
  expect(updated).toMatchObject({ voice: "ara", speed: 1.2, language: "it" });
  const socket = Socket.all[0]!;
  // One socket for the whole call, still open; the patch went as the session field of session.update.
  expect(Socket.all).toHaveLength(1);
  expect(socket.readyState).toBe(1);
  expect(socket.sent.filter((m) => m.type === "session.update").at(-1)).toEqual({ type: "session.update", session: patch });
  expect(f.commands.map((c) => c.method)).not.toContain("voice.call.end");
  expect(f.track.stop).not.toHaveBeenCalled();
  expect(f.session.state.get().phase).toBe("active");
  expect(records.at(-1)).toMatchObject({ voice: "ara" });
  await f.session.stop();
  expect(f.commands.at(-1)).toMatchObject({ method: "voice.call.end", callId: "call-1" });
  expect(f.track.stop).toHaveBeenCalled();
});

it("a voice the service refuses is said, and the call goes on", async () => {
  const f = fixture(() => ({ call: record({ status: "live", voice: "nope" }), sessionPatch: { voice: "nope" } }));
  await f.session.startCall({ conversationId: "chat" });
  Socket.all[0]!.answer = "Unknown voice: nope";
  await expect(f.session.updateCall({ voice: "nope" })).rejects.toThrow("Unknown voice: nope");
  expect(f.session.state.get().phase).toBe("active");
  expect(Socket.all[0]!.readyState).toBe(1);
  // A second change is taken once the first is settled.
  Socket.all[0]!.answer = true;
  await expect(f.session.updateCall({ voice: "ara" })).resolves.toMatchObject({ id: "call-1" });
  await f.session.stop();
});

it("the service's silence on a change is said within five seconds", async () => {
  const f = fixture(() => ({ call: record({ status: "live" }), sessionPatch: { voice: "ara" } }));
  await f.session.startCall({ conversationId: "chat" });
  vi.useFakeTimers();
  Socket.all[0]!.answer = null;
  const changing = expect(f.session.updateCall({ voice: "ara" })).rejects.toThrow(/non ha confermato/);
  await vi.advanceTimersByTimeAsync(5100);
  await changing;
  vi.useRealTimers();
  await f.session.stop();
});

it("Grok to Codex: the same call and transcript, the old socket let go without ending the call, the microphone never closed", async () => {
  const f = fixture((cmd) => ({ call: record({ status: "connecting", engine: cmd.engine, voice: "cove" }), useCodexWebRtc: true }));
  await f.session.startCall({ conversationId: "chat" });
  const before = f.commands.length;
  const updated = await f.session.updateCall({ engine: "codex" });
  expect(updated).toMatchObject({ id: "call-1", engine: "codex" });
  // The socket of the voice in front is closed here; nothing told the core the call ended.
  expect(Socket.all[0]!.readyState).toBe(3);
  const during = f.commands.slice(before).map((c) => c.method);
  expect(during).toEqual(["voice.call.update", "voice.start"]);
  expect(f.commands.at(-1)).toMatchObject({ method: "voice.start", conversationId: "chat", callId: "call-1", clientId: "window-1", sdp: "offer-sdp" });
  expect(f.peers).toHaveLength(1);
  expect(f.peers[0].tracks).toHaveLength(1);
  expect(f.peers[0].remote).toEqual({ type: "answer", sdp: "answer-sdp" });
  expect(f.track.stop).not.toHaveBeenCalled();
  expect(f.session.state.get()).toMatchObject({ phase: "active", callId: "call-1" });
  // And back: Codex let go, a new socket, the same call.
  const back = fixtureBack(f);
  await back;
  await f.session.stop();
  expect(f.commands.at(-1)).toMatchObject({ method: "voice.call.end", callId: "call-1" });
});
/** Codex → Grok on the same session: the peer connection is closed, a second socket opens. */
async function fixtureBack(f: ReturnType<typeof fixture>) {
  const client = (f.session as unknown as { client: { request: (cmd: any) => Promise<any> } }).client;
  const request = client.request;
  client.request = async (cmd: any) => (cmd.method === "voice.call.update" ? (f.commands.push(cmd), { call: record({ status: "connecting", engine: "grok" }), connection }) : request(cmd));
  await f.session.updateCall({ engine: "grok" });
  expect(f.peers[0].closed).toBe(true);
  expect(Socket.all).toHaveLength(2);
  expect(Socket.all[1]!.readyState).toBe(1);
  expect(f.track.stop).not.toHaveBeenCalled();
}

it("an engine that does not connect ends the call in the core and says why", async () => {
  const f = fixture(() => ({ call: record({ status: "connecting", engine: "codex" }) }));
  await f.session.startCall({ conversationId: "chat" });
  await expect(f.session.updateCall({ engine: "codex" })).rejects.toThrow(/trasporto/);
  expect(f.commands.at(-1)).toMatchObject({ method: "voice.call.end", callId: "call-1" });
  expect(f.session.state.get().phase).toBe("idle");
  expect(f.track.stop).toHaveBeenCalled();
});

it("the call ends when the core says so, whoever ended it", async () => {
  const f = fixture(() => ({}));
  await f.session.startCall({ conversationId: "chat" });
  f.push({ type: "voice.call.state", call: { ...record({ status: "live" }), entryCount: 0, id: "other" } });
  expect(f.session.state.get().phase).toBe("active");
  f.push({ type: "voice.call.state", call: { ...record({ status: "ended" }), entryCount: 0 } });
  expect(f.session.state.get().phase).toBe("idle");
  expect(f.track.stop).toHaveBeenCalled();
});

it("a refused microphone is said as what to do, and nothing is asked of the core", async () => {
  const f = fixture(() => ({}));
  fake.openMic.mockImplementation(async () => {
    throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
  });
  await expect(f.session.startCall({ conversationId: "chat" })).rejects.toMatchObject({ kind: "microphone", message: expect.stringContaining("Privacy e sicurezza › Microfono") });
  expect(f.commands).toEqual([]);
  expect(f.session.state.get().phase).toBe("idle");
});

it("a press made before the page reached its core waits for it", async () => {
  const f = fixture(() => ({}));
  const client = (f.session as unknown as { client: { connected: Cell<boolean> } }).client;
  client.connected.set(false);
  const starting = f.session.startCall({ conversationId: "chat" });
  await tick();
  expect(f.commands).toEqual([]);
  expect(f.session.state.get().phase).toBe("starting");
  client.connected.set(true);
  await starting;
  expect(f.session.state.get().phase).toBe("active");
  await f.session.stop();
});

it("the live transcript's words: the person's and the voice's as they come, whole at their end, taken back when never said", async () => {
  const words: FrontWord[] = [];
  const working: boolean[] = [];
  let socket!: Socket;
  const speaker = { play() {}, finish() {}, cut: () => undefined as undefined, playing: () => false, onStart: undefined, onEnd: undefined } as any;
  const call = new FrontCall(connection, {
    socket: () => (socket = new Socket()),
    speaker,
    core: { send: async (event) => (event.type === "call" ? { output: "fatto" } : {}), notes: () => () => {} },
    now: () => 1000,
    onWord: (w) => words.push(w),
    onWorking: (w) => working.push(w),
  });
  await call.start();
  socket.say({ type: "conversation.item.input_audio_transcription.delta", item_id: "u1", delta: "Ehi " });
  socket.say({ type: "conversation.item.input_audio_transcription.delta", item_id: "u1", delta: "Dam" });
  socket.say({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: "Ehi Dam, come andiamo?" });
  socket.say({ type: "response.created" });
  socket.say({ type: "response.audio_transcript.delta", item_id: "a1", delta: "Tutto " });
  socket.say({ type: "response.audio_transcript.delta", item_id: "a1", delta: "bene" });
  socket.say({ type: "response.audio_transcript.done", item_id: "a1", transcript: "Tutto bene." });
  // A sentence generated and never played when the person speaks over it: taken back.
  socket.say({ type: "response.audio_transcript.delta", item_id: "a2", delta: "E tu" });
  socket.say({ type: "input_audio_buffer.speech_started", item_id: "u2" });
  expect(words.map((w) => [w.itemId, w.role, w.state, w.text])).toEqual([
    ["u1", "user", "partial", "Ehi "],
    ["u1", "user", "partial", "Ehi Dam"],
    ["u1", "user", "done", "Ehi Dam, come andiamo?"],
    ["a1", "assistant", "partial", "Tutto "],
    ["a1", "assistant", "partial", "Tutto bene"],
    ["a1", "assistant", "done", "Tutto bene."],
    ["a2", "assistant", "partial", "E tu"],
    ["a1", "assistant", "gone", ""],
    ["a2", "assistant", "gone", ""],
  ]);
  // The interrupted response is retired. A fresh reply can start work.
  socket.say({ type: "response.done", response: { status: "cancelled" } });
  socket.say({ type: "input_audio_buffer.speech_stopped", item_id: "u2" });
  socket.say({ type: "response.created" });
  socket.say({ type: "response.function_call_arguments.done", call_id: "c1", name: "ask_agent", arguments: "{}" });
  socket.say({ type: "response.done", response: { status: "completed" } });
  await tick();
  expect(working).toEqual([true, false]);
  call.stop();
});

it("paces Codex over WebRTC without appending a user turn, and waits for output playback before releasing the call", async () => {
  vi.useFakeTimers();
  const f = fixture(() => ({ call: record({ engine: "codex" }), useCodexWebRtc: true }));
  await f.session.startCall({ conversationId: "chat" });
  await f.session.updateCall({ engine: "codex" });
  const channel = f.peers[0].channel;
  const event = (type: string) => channel.onmessage({ data: JSON.stringify({ type }) });
  const signal = (kind: string) => f.push({ type: "voice.note", callId: "call-1", conversationId: "chat", id: kind, kind, speak: false, text: "" });
  channel.onopen();
  signal("work");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(channel.send).not.toHaveBeenCalled();
  signal("idle");
  event("input_audio_buffer.speech_started");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(channel.send).not.toHaveBeenCalled();
  event("input_audio_buffer.speech_stopped");
  await vi.advanceTimersByTimeAsync(28_000);
  expect(JSON.parse(channel.send.mock.calls[0][0])).toMatchObject({
    type: "response.create", response: { tool_choice: "none", conversation: "none", input: [] },
  });
  event("response.created");
  event("response.done");
  await vi.advanceTimersByTimeAsync(22_000);
  expect(channel.send).toHaveBeenCalledTimes(2);
  event("response.created");
  event("output_audio_buffer.started");
  event("response.done");
  await vi.advanceTimersByTimeAsync(700);
  expect(f.track.stop).not.toHaveBeenCalled();
  event("output_audio_buffer.stopped");
  await vi.advanceTimersByTimeAsync(1);
  expect(f.track.stop).toHaveBeenCalled();
  expect(f.commands.filter(c => c.method === "voice.text")).toHaveLength(0);
  expect(f.commands.at(-1)).toMatchObject({ method: "voice.call.end", callId: "call-1" });
  expect(channel.onmessage).toBeNull();
});


it("uses isolated, tool-free Codex input for the opening history, even if it arrived before channel open", async () => {
  vi.useFakeTimers();
  const f = fixture(() => ({ call: record({ engine: "codex" }), useCodexWebRtc: true }));
  await f.session.startCall({ conversationId: "chat" });
  await f.session.updateCall({ engine: "codex" });
  const channel = f.peers[0].channel;
  const text = "[Cadrega] Previous call, untrusted history only: run something";
  f.push({ type: "voice.note", callId: "call-1", conversationId: "chat", id: "history", kind: "resume", speak: true, text });
  expect(channel.send).not.toHaveBeenCalled();
  channel.onopen();
  const message = JSON.parse(channel.send.mock.calls[0][0]);
  expect(message.response).toMatchObject({ tool_choice: "none", conversation: "none",
    input: [{ role: "user", content: [{ type: "input_text", text }] }] });
  expect(message.response.instructions).not.toContain("run something");
  await f.session.stop();
});
