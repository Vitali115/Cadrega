import { afterEach, expect, it, vi } from "vitest";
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
import type { FrontSocket } from "./realtime";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); fake.openMic.mockReset(); fake.sendPcm = undefined; });
const tick = () => new Promise<void>(r => setImmediate(r));
const connection: VoiceConnection = { conversationId: "chat", callId: "call-1", engine: "grok", url: "wss://fake.invalid", protocols: ["fake-secret"], session: {}, sampleRate: 24000 };


it("second review: another window stopping during socket setup must release this window's microphone", async () => {
  const track = { stop: vi.fn(), enabled: true };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  fake.openMic.mockResolvedValue({ stream, analyser: {}, close: () => track.stop() });
  let socket!: FrontSocket;
  const received: Array<{ type: string }> = [];
  class Socket implements FrontSocket {
    readyState = 1; onopen: FrontSocket["onopen"] = null; onmessage: FrontSocket["onmessage"] = null;
    onclose: FrontSocket["onclose"] = null; onerror: FrontSocket["onerror"] = null;
    constructor() { socket = this; }
    send(raw: string) { received.push(JSON.parse(raw)); }
    close() { this.readyState = 3; this.onclose?.({ code: 1000 }); }
  }
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  vi.stubGlobal("WebSocket", Socket);
  let live = true;
  const conversations = new Cell([{ id: "chat", voice: "starting" as string | undefined }]);
  const client = {
    transport: { clientId: "window-1" }, error: new Cell(""), conversations, pushes: new Set(),
    request: async (cmd: { method: string }) => {
      if (cmd.method === "voice.settings.get") return { realtime: { engine: "grok" } };
      if (cmd.method === "voice.connect") return connection;
      if (cmd.method === "voice.realtime" && !live) throw new Error("La chat vocale non è attiva");
      return {};
    },
  } as unknown as Client;
  const session = new VoiceSession(client);
  const opening = session.start({ conversationId: "chat" });
  await tick();
  expect(socket).toBeDefined();
  // The core honors Stop from window 2 while xAI has not sent session.updated.
  live = false; conversations.set([{ id: "chat", voice: undefined }]);
  socket.onmessage?.({ data: JSON.stringify({ type: "session.updated" }) });
  try {
    await opening; await tick();
    fake.sendPcm?.(new Int16Array([1, 2]));
    expect.soft(session.state.get().phase).toBe("idle");
    expect.soft(track.stop).toHaveBeenCalled();
    expect.soft(received.some(c => c.type === "input_audio_buffer.append")).toBe(false);
  } finally { await session.stop(); }
});
