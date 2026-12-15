import { afterEach, expect, it, vi } from "vitest";
// The independent review of 15 November 2026 (GPT-6 Astra): each test proved a fault of
// ca10d108 and now holds its fix; the connection carries the call's own id since.
import { Cell, type Client } from "@cadrega/client";
import type { VoiceConnection } from "@cadrega/contracts";

const fake = vi.hoisted(() => ({ openMic: vi.fn(), sendPcm: undefined as undefined | ((pcm: Int16Array) => void) }));
vi.mock("./audio", () => ({
  audioContext: () => ({ close: async () => {}, resume: async () => {} }),
  openMicrophone: (...args: unknown[]) => { fake.sendPcm = args[2] as (pcm: Int16Array) => void; return fake.openMic(); },
  PcmSpeaker: class {
    analyser = {};
    play() {}
    finish() {}
    cut() { return undefined; }
    playing() { return false; }
    close() {}
  },
}));
import { VoiceSession } from "./session";
import { FrontCall, type FrontSocket } from "./realtime";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); fake.openMic.mockReset(); fake.sendPcm = undefined; });
const tick = () => new Promise<void>(r => setImmediate(r));
const connection: VoiceConnection = { conversationId: "chat", callId: "call-1", engine: "grok", url: "wss://fake.invalid", protocols: ["fake-secret"], session: {}, sampleRate: 24000 };

it("review: cancelling while microphone permission is pending must not start a call later", async () => {
  let releaseMic!: (value: unknown) => void;
  fake.openMic.mockImplementation(() => new Promise(r => { releaseMic = r; }));
  const track = { stop: vi.fn(), enabled: true };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const received: Array<{ type: string }> = [];
  class Socket implements FrontSocket {
    readyState = 1;
    onopen: FrontSocket["onopen"] = null;
    onmessage: FrontSocket["onmessage"] = null;
    onclose: FrontSocket["onclose"] = null;
    onerror: FrontSocket["onerror"] = null;
    constructor() { queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: "session.created" }) })); }
    send(raw: string) {
      const data = JSON.parse(raw); received.push(data);
      if (data.type === "session.update") queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: "session.updated" }) }));
    }
    close() { this.readyState = 3; this.onclose?.({ code: 1000 }); }
  }
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  vi.stubGlobal("WebSocket", Socket);
  const commands: Array<{ method: string }> = [];
  const client = {
    error: new Cell(""), conversations: new Cell([{ id: "chat", voice: "active" }]), pushes: new Set(),
    request: async (cmd: { method: string }) => {
      commands.push(cmd);
      if (cmd.method === "voice.settings.get") return { realtime: { engine: "grok" } };
      if (cmd.method === "voice.connect") return connection;
      return {};
    },
  } as unknown as Client;
  const session = new VoiceSession(client);
  const opening = session.start({ selection: { provider: "demo", model: "", effort: "", fast: false } });
  await tick();
  expect(session.state.get().phase).toBe("starting");
  await session.stop();
  expect(session.state.get().phase).toBe("idle");
  releaseMic({ stream, analyser: {}, close: () => track.stop() });
  try {
    await opening;
    fake.sendPcm?.(new Int16Array([1, 2]));
    expect.soft(session.state.get().phase, "The canceled call resurrects").toBe("idle");
    expect.soft(commands.some(c => c.method === "voice.connect"), "Core connection requested after cancellation").toBe(false);
    expect.soft(received.some(c => c.type === "input_audio_buffer.append"), "Canceled session still forwards microphone PCM").toBe(false);
    expect.soft(track.stop, "Late microphone is never stopped until another Stop").toHaveBeenCalled();
  } finally { await session.stop(); }
});

it("review: an opened transport that never configures must time out and release its call", async () => {
  vi.useFakeTimers();
  let socket!: FrontSocket;
  const call = new FrontCall(connection, {
    socket: () => socket = {
      readyState: 1, onopen: null, onmessage: null, onerror: null, onclose: null,
      send() {}, close() { socket.onclose?.({ code: 1000 }); },
    },
    speaker: { play() {}, finish() {}, cut() { return undefined; }, playing() { return false; } },
    core: { send: async () => ({}), notes: () => () => {} },
  });
  let ended = false;
  const opening = call.start().then(() => { ended = true; }, () => { ended = true; });
  try {
    socket.onopen?.({});
    await vi.advanceTimersByTimeAsync(120_000);
    expect(ended, "No connection/configuration timeout after two minutes").toBe(true);
  } finally { call.stop(); await opening; }
});
