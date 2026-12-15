import { afterEach, expect, it, vi } from "vitest";
import { Cell, type Client } from "@cadrega/client";
import type { VoiceConnection } from "@cadrega/contracts";

const fake = vi.hoisted(() => ({ openMic: vi.fn(), speakerError: false, sendPcm: undefined as undefined | ((pcm: Int16Array) => void) }));
vi.mock("./audio", () => ({
  audioContext: () => ({ close: async () => {}, resume: async () => {} }),
  openMicrophone: (...args: unknown[]) => { fake.sendPcm = args[2] as (pcm: Int16Array) => void; return fake.openMic(); },
  PcmSpeaker: class {
    analyser = {};
    constructor() { if (fake.speakerError) throw new Error("audio graph failed"); }
    play() {}
    finish() {}
    cut() { return undefined; }
    playing() { return false; }
    close() {}
  },
}));
import { VoiceSession } from "./session";
import type { FrontSocket } from "./realtime";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); fake.openMic.mockReset(); fake.speakerError = false; fake.sendPcm = undefined; });
const tick = () => new Promise<void>(r => setImmediate(r));
const connection: VoiceConnection = { conversationId: "chat", callId: "call-1", engine: "grok", url: "wss://fake.invalid", protocols: ["fake-secret"], session: {}, sampleRate: 24000 };



function deferred<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
function fixture() {
  const sockets: FrontSocket[] = [];
  class Socket implements FrontSocket {
    readyState = 1; onopen: FrontSocket["onopen"] = null; onmessage: FrontSocket["onmessage"] = null;
    onclose: FrontSocket["onclose"] = null; onerror: FrontSocket["onerror"] = null;
    constructor() { sockets.push(this); }
    send() {}
    close() { this.readyState = 3; /* the network close event arrives later */ }
  }
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  vi.stubGlobal("WebSocket", Socket);
  const microphones: Array<{ stop: ReturnType<typeof vi.fn> }> = [];
  fake.openMic.mockImplementation(async () => {
    const track = { stop: vi.fn(), enabled: true }; microphones.push(track);
    return { stream: { getTracks: () => [track], getAudioTracks: () => [track] }, analyser: {}, close: () => track.stop() };
  });
  const conversations = new Cell([{ id: "chat", voice: undefined as string | undefined }]);
  const commands: any[] = []; let n = 0;
  let holdStop: ReturnType<typeof deferred<void>> | undefined;
  const client = {
    transport: { clientId: "window-1" }, error: new Cell(""), conversations, pushes: new Set(),
    request: async (cmd: any) => {
      commands.push(cmd);
      if (cmd.method === "voice.settings.get") return { realtime: { engine: "grok" } };
      if (cmd.method === "voice.connect") {
        conversations.set([{ id: "chat", voice: "starting" }]);
        return { ...connection, callId: `call-${++n}` };
      }
      if (cmd.method === "voice.realtime" && cmd.event.type === "open") conversations.set([{ id: "chat", voice: "active" }]);
      if (cmd.method === "voice.stop") {
        if (!cmd.callId || cmd.callId === `call-${n}`) conversations.set([{ id: "chat", voice: undefined }]);
        if (holdStop) await holdStop.promise;
      }
      return {};
    },
  } as unknown as Client;
  const session = new VoiceSession(client);
  const open = async () => {
    const opening = session.start({ conversationId: "chat" }); await tick();
    sockets.at(-1)?.onmessage?.({ data: JSON.stringify({ type: "session.updated" }) });
    await opening;
  };
  return { session, commands, microphones, open, conversations, sockets, hold: () => holdStop = deferred<void>() };
}


// Fourth review: WebSocket close completion can lag the core's call-ended push.
it("fourth review: the previous opening failure must not remove the new call's close watcher", async () => {
  const t = fixture();
  const first = t.session.start({ conversationId: "chat" }); await tick();
  const oldSocket = t.sockets[0]!;
  // Another window stops call 1 while it is still configuring; local cleanup begins
  // closing the socket, but its network onclose event has not arrived yet.
  t.conversations.set([{ id: "chat", voice: undefined }]);
  expect(t.session.state.get().phase).toBe("idle");
  await t.open();
  expect(t.session.state.get().phase).toBe("active");
  oldSocket.onclose?.({ code: 1000 });
  await first;
  // Call 1's failed opening has now executed its catch. Call 2 is stopped remotely.
  t.conversations.set([{ id: "chat", voice: undefined }]);
  try {
    expect.soft(t.session.state.get().phase).toBe("idle");
    expect.soft(t.microphones[1]!.stop).toHaveBeenCalled();
  } finally { await t.session.stop(); }
});
