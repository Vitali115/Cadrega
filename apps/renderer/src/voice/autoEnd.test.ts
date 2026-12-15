/**
 * A call the person ends by voice («termina pure la chiamata», the core's `end_call`):
 * `voice.realtime` answers the tool's call with `autoEndAfterReply`, and this window hands
 * the tool's output to the voice, lets the short goodbye be said and HEARD to its end, relays
 * that last `said` to the core, and only then ends the call with `voice.call.end` on the same
 * call (realtime.ts `FrontCall`, session.ts). The goodbye never arriving, or the person
 * speaking over it, ends the call all the same; a goodbye that never finishes is bounded.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Cell, type Client } from "@cadrega/client";
import type { VoiceCallRecord, VoiceConnection, VoiceRealtimeEvent } from "@cadrega/contracts";

const fake = vi.hoisted(() => ({ openMic: vi.fn(), speakers: [] as any[] }));
vi.mock("./audio", () => ({
  audioContext: () => ({ close: async () => {}, resume: async () => {}, createAnalyser: () => ({}), createMediaStreamSource: () => ({ connect() {} }) }),
  openMicrophone: () => fake.openMic(),
  // A speaker that plays nothing by itself: the test says when an item was heard to its end.
  PcmSpeaker: class {
    analyser = {};
    muted = false;
    onStart?: (itemId: string, at: number) => void;
    onEnd?: (itemId: string, at: number, audible?: boolean) => void;
    queued: string[] = [];
    constructor() {
      fake.speakers.push(this);
    }
    play(itemId: string) {
      if (!this.queued.includes(itemId)) this.queued.push(itemId);
      this.onStart?.(itemId, 1000);
    }
    finish() {}
    cut() {
      return undefined;
    }
    playing() {
      return this.queued.length > 0;
    }
    heard(itemId: string) {
      this.queued = this.queued.filter((id) => id !== itemId);
      this.onEnd?.(itemId, 2000, true);
    }
    close() {}
  },
}));
import { VoiceSession } from "./session";
import { FAREWELL_MS, FrontCall, type FrontSocket, type FrontSpeaker } from "./realtime";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  fake.openMic.mockReset();
  fake.speakers.length = 0;
});
const tick = async (times = 6) => {
  for (let i = 0; i < times; i++) await Promise.resolve();
};

const connection: VoiceConnection = { conversationId: "bot-1", callId: "call-1", engine: "grok", url: "wss://fake.invalid", protocols: ["fake-secret"], session: { voice: "liora" }, sampleRate: 24000 };
const END = JSON.stringify({ ok: true, closing: true, say: "Say a brief 2-4 word goodbye. The call will hang up right after you finish speaking." });

class Socket implements FrontSocket {
  static all: Socket[] = [];
  readyState = 1;
  sent: any[] = [];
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
    if (data.type === "session.update") queueMicrotask(() => this.say({ type: "session.updated" }));
  }
  close() {
    this.readyState = 3;
    this.onclose?.({ code: 1000 });
  }
  types() {
    return this.sent.map((m) => m.type);
  }
}

/** A speaker the test plays by hand. */
function speaker() {
  let queued: string[] = [];
  const s: FrontSpeaker & { heard(itemId: string): void } = {
    play(itemId) {
      if (!queued.includes(itemId)) queued.push(itemId);
      s.onStart?.(itemId, 1000);
    },
    finish() {},
    cut: () => undefined,
    playing: () => queued.length > 0,
    heard(itemId) {
      queued = queued.filter((id) => id !== itemId);
      s.onEnd?.(itemId, 2000, true);
    },
  };
  return s;
}
/** A call opened against a fake service and a core that grants `end_call`. */
async function front(grant = true) {
  const events: VoiceRealtimeEvent[] = [];
  const log: string[] = [];
  const sp = speaker();
  let socket!: Socket;
  const call = new FrontCall(connection, {
    socket: () => (socket = new Socket()),
    speaker: sp,
    core: {
      send: async (event) => {
        events.push(event);
        log.push(`core:${event.type}`);
        if (event.type === "call" && event.name === "end_call") return grant ? { output: END, autoEndAfterReply: true as const } : { output: JSON.stringify({ ok: false }) };
        return {};
      },
      notes: () => () => {},
    },
    now: () => 5000,
    onClosing: () => log.push("closing"),
    onAutoEnd: () => log.push("autoEnd"),
  });
  await call.start();
  return { call, socket, sp, events, log };
}
/** The person asks to hang up, the voice calls the tool, the service closes that reply. */
async function askToEnd(f: Awaited<ReturnType<typeof front>>, status = "completed") {
  f.socket.say({ type: "response.created" });
  f.socket.say({ type: "response.function_call_arguments.done", call_id: "fc-1", name: "end_call", arguments: "{}" });
  f.socket.say({ type: "response.done", response: { status } });
  await tick();
}
/** The goodbye, generated: its audio, its words, the end of the reply. */
function goodbye(f: Awaited<ReturnType<typeof front>>) {
  f.socket.say({ type: "response.created" });
  f.socket.say({ type: "response.output_audio.delta", item_id: "bye", delta: "AAAA" });
  f.socket.say({ type: "response.output_audio_transcript.done", item_id: "bye", transcript: "Ciao Vitali, a dopo." });
  f.socket.say({ type: "response.output_audio.done", item_id: "bye" });
  f.socket.say({ type: "response.done", response: { status: "completed" } });
}

describe("the transport (FrontCall)", () => {
  it("hands the tool's output to the voice, lets the goodbye play to its end, relays it, then asks for the end", async () => {
    const f = await front();
    await askToEnd(f);
    // The core granted it: the pill is told, the output goes back and one reply is asked for.
    expect(f.log).toContain("closing");
    expect(f.socket.sent.at(-2)).toEqual({ type: "conversation.item.create", item: { type: "function_call_output", call_id: "fc-1", output: END } });
    expect(f.socket.sent.at(-1)).toEqual({ type: "response.create" });
    goodbye(f);
    await tick();
    // The goodbye is generated but still being heard: the call is not ended under it.
    expect(f.log).not.toContain("autoEnd");
    expect(f.events.some((e) => e.type === "said")).toBe(false);
    f.sp.heard("bye");
    await tick();
    // Heard: the last `said` reaches the core first, then the end is asked, once.
    expect(f.events.find((e) => e.type === "said")).toMatchObject({ text: "Ciao Vitali, a dopo.", interrupted: false, audible: true });
    expect(f.log.indexOf("core:said")).toBeGreaterThan(-1);
    expect(f.log.indexOf("autoEnd")).toBeGreaterThan(f.log.indexOf("core:said"));
    expect(f.log.filter((l) => l === "autoEnd")).toHaveLength(1);
  });

  it("a tool the core refused changes nothing: the call goes on", async () => {
    const f = await front(false);
    await askToEnd(f);
    goodbye(f);
    f.sp.heard("bye");
    await tick();
    expect(f.log).not.toContain("closing");
    expect(f.log).not.toContain("autoEnd");
  });

  it("with no goodbye coming (the person spoke over the reply), the call ends as asked, at once", async () => {
    const f = await front();
    await askToEnd(f, "cancelled");
    await tick(12);
    expect(f.socket.types().filter((t) => t === "response.create")).toHaveLength(0);
    expect(f.log).toContain("autoEnd");
  });

  it("a goodbye that is never heard to its end is bounded: the call ends after five seconds", async () => {
    vi.useFakeTimers();
    const f = await front();
    await askToEnd(f);
    goodbye(f);
    await vi.advanceTimersByTimeAsync(FAREWELL_MS - 100);
    expect(f.log).not.toContain("autoEnd");
    await vi.advanceTimersByTimeAsync(200);
    expect(f.log.filter((l) => l === "autoEnd")).toHaveLength(1);
    // Under the six seconds after which the core ends the call itself.
    expect(FAREWELL_MS).toBeLessThan(6000);
  });

  it("a hang up pressed during the goodbye wins: the end is not asked a second time", async () => {
    const f = await front();
    await askToEnd(f);
    goodbye(f);
    f.call.stop();
    f.sp.heard("bye");
    await tick();
    expect(f.log).not.toContain("autoEnd");
  });
});

describe("the session: the same call is ended with `voice.call.end`", () => {
  const record = (patch: Partial<VoiceCallRecord> = {}): VoiceCallRecord => ({
    id: "call-1",
    conversationId: "bot-1",
    kind: "bot",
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
  it("«termina pure la chiamata»: closing is said, the goodbye heard, its `said` relayed, then `voice.call.end` for that call", async () => {
    Socket.all = [];
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
    vi.stubGlobal("WebSocket", Socket);
    const track = { stop: vi.fn(), enabled: true };
    fake.openMic.mockImplementation(async () => ({ stream: { getTracks: () => [track], getAudioTracks: () => [track] }, analyser: {}, close: () => track.stop() }));
    const commands: any[] = [];
    const client = {
      transport: { clientId: "window-1" },
      error: new Cell<string | null>(null),
      conversations: new Cell([{ id: "bot-1" }]),
      connected: new Cell(true),
      pushes: new Set<(push: any) => void>(),
      refresh: async () => {},
      request: async (cmd: any) => {
        commands.push(cmd);
        if (cmd.method === "voice.call.start") return { call: record(), connection };
        if (cmd.method === "voice.realtime" && cmd.event.type === "call") return { output: END, autoEndAfterReply: true };
        if (cmd.method === "voice.call.end") return record({ status: "ended" });
        return {};
      },
    } as unknown as Client;
    const session = new VoiceSession(client);
    const heard: string[] = [];
    session.hooks = { closing: () => heard.push("closing") };
    await session.startCall({ conversationId: "bot-1", mode: "bot" });
    const socket = Socket.all[0]!,
      sp = fake.speakers[0]!;
    const f = { socket, sp } as unknown as Awaited<ReturnType<typeof front>>;
    await askToEnd(f);
    expect(heard).toEqual(["closing"]);
    goodbye(f);
    await tick();
    expect(commands.map((c) => c.method)).not.toContain("voice.call.end");
    expect(session.state.get().phase).toBe("active");
    sp.heard("bye");
    await tick(12);
    const methods = commands.map((c) => (c.method === "voice.realtime" ? `realtime:${c.event.type}` : c.method));
    expect(methods.indexOf("realtime:said")).toBeGreaterThan(-1);
    expect(methods.indexOf("voice.call.end")).toBeGreaterThan(methods.indexOf("realtime:said"));
    expect(commands.filter((c) => c.method === "voice.call.end")).toEqual([{ method: "voice.call.end", callId: "call-1" }]);
    expect(session.state.get().phase).toBe("idle");
    expect(track.stop).toHaveBeenCalled();
  });
});
