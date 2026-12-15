/**
 * The window's call (callStore.ts, Voce & Chiamate 3.5): how the core's news of a call
 * becomes what the pill draws, the live transcript (the words still on their way, then the
 * core's recorded sentence in their place), a Bot's ring answered or declined, a start said
 * from the press and a failure said with its kind, a call the person ends by voice (the
 * goodbye, then the end), that a call is voice alone (no camera, no linked side chat, no
 * panel to put the pill away in), and the host and its guests over the window's channel.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Cell, type Client } from "@cadrega/client";
import type { VoiceCallRecord, VoiceCallState, VoiceTranscriptEntry } from "@cadrega/contracts";
import { CALL_IDLE, CallStore, applyCallPush, mergeWord, settleLive, shownEntries, type CallChannel, type CallUiState } from "./callStore";
import { CallError } from "./callFormat";
import type { VoiceSession } from "./session";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const call = (patch: Partial<VoiceCallState> = {}): VoiceCallState => ({
  id: "call-1",
  conversationId: "chat-1",
  kind: "chat",
  direction: "outgoing",
  engine: "grok",
  voice: "liora",
  speed: 1,
  language: "auto",
  videoEnabled: false,
  startedAt: 1000,
  status: "connecting",
  summaryStatus: "none",
  entryCount: 0,
  ...patch,
});
const record = (patch: Partial<VoiceCallRecord> = {}): VoiceCallRecord => {
  const { entryCount: _count, ...rest } = call();
  return { ...rest, entries: [], ...patch };
};
const entry = (id: string, role: VoiceTranscriptEntry["role"], text: string, at: number, extra: Partial<VoiceTranscriptEntry> = {}): VoiceTranscriptEntry => ({ id, role, text, at, ...extra });

describe("the core's news of a call", () => {
  it("a call begins, goes live and ends: its phase follows, its sentences stay for the panel", () => {
    let s = applyCallPush(CALL_IDLE, { type: "voice.call.state", call: call() });
    expect(s).toMatchObject({ phase: "connecting", conversationId: "chat-1", engine: "grok", voice: "liora" });
    s = applyCallPush(s, { type: "voice.call.state", call: call({ status: "live" }) });
    expect(s.phase).toBe("live");
    s = applyCallPush(s, { type: "voice.call.transcript", callId: "call-1", conversationId: "chat-1", entry: entry("e1", "user", "Ciao", 1100) });
    s = applyCallPush(s, { type: "voice.call.state", call: call({ status: "ended", endedAt: 19_000, durationMs: 18_000, summaryStatus: "pending" }) });
    expect(s).toMatchObject({ phase: "idle", error: null, live: [] });
    expect(s.call?.status).toBe("ended");
    expect(s.entries.map((e) => e.text)).toEqual(["Ciao"]);
  });

  it("a partial sentence is replaced by its final, and a final is not undone by a late partial", () => {
    let s = applyCallPush(CALL_IDLE, { type: "voice.call.state", call: call({ status: "live" }) });
    const push = (e: VoiceTranscriptEntry) => (s = applyCallPush(s, { type: "voice.call.transcript", callId: "call-1", conversationId: "chat-1", entry: e }));
    push(entry("e1", "assistant", "Buon", 1200, { partial: true }));
    push(entry("e1", "assistant", "Buongiorno Vitali", 1200));
    push(entry("e1", "assistant", "Buongio", 1200, { partial: true }));
    expect(s.entries).toEqual([entry("e1", "assistant", "Buongiorno Vitali", 1200)]);
  });

  it("another call's sentence, or its state while one is on here, changes nothing", () => {
    const live = applyCallPush(CALL_IDLE, { type: "voice.call.state", call: call({ status: "live" }) });
    expect(applyCallPush(live, { type: "voice.call.transcript", callId: "other", conversationId: "chat-9", entry: entry("x", "user", "no", 1) })).toBe(live);
    expect(applyCallPush(live, { type: "voice.call.state", call: call({ id: "other", conversationId: "chat-9", status: "live" }) })).toBe(live);
    // A summary written later for a call this window is not showing.
    expect(applyCallPush(CALL_IDLE, { type: "voice.call.state", call: call({ id: "old", status: "ended", summaryStatus: "ready" }) })).toBe(CALL_IDLE);
  });

  it("a call the core ended as failed says why, unless this window hung up", () => {
    const live = applyCallPush(CALL_IDLE, { type: "voice.call.state", call: call({ status: "live" }) });
    const failed = applyCallPush(live, { type: "voice.call.state", call: call({ status: "failed", reason: "Connessione vocale non riuscita." }) });
    expect(failed).toMatchObject({ phase: "failed", error: { kind: "connection", message: "Connessione vocale non riuscita." } });
    const hungUp = applyCallPush({ ...live, phase: "ending" }, { type: "voice.call.state", call: call({ status: "failed", reason: "La finestra si è chiusa." }) });
    expect(hungUp).toMatchObject({ phase: "idle", error: null });
  });

  it("a Bot rings: its name, colour and reason show; missed, the ring leaves", () => {
    const ring = { type: "voice.call.ring" as const, callId: "ring-1", conversationId: "bot-1", botName: "Ada", botColor: "violet", reason: "Ho finito il report", video: true, at: 5000 };
    let s = applyCallPush(CALL_IDLE, { type: "voice.call.state", call: call({ id: "ring-1", conversationId: "bot-1", status: "ringing", direction: "incoming", kind: "bot" }) });
    s = applyCallPush(s, ring);
    expect(s).toMatchObject({ phase: "ringing", ringing: { botName: "Ada", botColor: "violet", reason: "Ho finito il report", video: true } });
    s = applyCallPush(s, { type: "voice.call.state", call: call({ id: "ring-1", conversationId: "bot-1", status: "missed", direction: "incoming", kind: "bot" }) });
    expect(s).toMatchObject({ phase: "idle", ringing: null });
    // A ring while a call is on here does not take the window.
    const live = applyCallPush(CALL_IDLE, { type: "voice.call.state", call: call({ status: "live" }) });
    expect(applyCallPush(live, ring)).toBe(live);
  });
});

describe("the live transcript", () => {
  it("words grow in place, end, and the core's sentence takes their place", () => {
    let live = mergeWord([], { itemId: "i1", role: "user", text: "Ehi", state: "partial", at: 10 });
    live = mergeWord(live, { itemId: "i1", role: "user", text: "Ehi Dam, come", state: "partial", at: 11 });
    expect(live).toEqual([{ id: "live:i1", role: "user", text: "Ehi Dam, come", at: 10, partial: true }]);
    live = mergeWord(live, { itemId: "i2", role: "assistant", text: "Tutto", state: "partial", at: 20 });
    live = mergeWord(live, { itemId: "i1", role: "user", text: "Ehi Dam, come andiamo?", state: "done", at: 12 });
    expect(live.find((e) => e.id === "live:i1")).toMatchObject({ done: true, at: 10 });
    // The core recorded the person's sentence: theirs leaves, the voice's partial stays.
    live = settleLive(live, entry("core-1", "user", "Ehi Dam, come andiamo?", 13));
    expect(live.map((e) => e.id)).toEqual(["live:i2"]);
    // A sentence never said (dropped before it played) is taken back.
    expect(mergeWord(live, { itemId: "i2", role: "assistant", text: "", state: "gone", at: 21 })).toEqual([]);
  });

  it("shows recorded and live sentences in the order they began, the live ones as partial", () => {
    const state: Pick<CallUiState, "entries" | "live"> = {
      entries: [entry("a", "user", "Uno", 10), entry("c", "assistant", "Tre", 30)],
      live: [{ id: "live:b", role: "assistant", text: "Due", at: 20, done: true }],
    };
    expect(shownEntries(state).map((e) => [e.text, !!e.partial])).toEqual([["Uno", false], ["Due", true], ["Tre", false]]);
    const none = { entries: state.entries, live: [] };
    expect(shownEntries(none)).toBe(state.entries);
  });

  it("a cut sentence is kept as cut", () => {
    const live = mergeWord([], { itemId: "i3", role: "assistant", text: "Stavo dicendo", state: "done", interrupted: true, at: 5 });
    expect(live[0]).toMatchObject({ interrupted: true, done: true });
  });
});

// ------------------------------------------------------------------ the store

function fakeSession(overrides: Partial<Record<"startCall" | "answerCall" | "updateCall", (...args: any[]) => Promise<any>>> = {}) {
  const state = new Cell({ phase: "idle" as string, conversationId: null as string | null, micMuted: false, outMuted: false });
  const session = {
    state,
    hooks: {} as VoiceSession["hooks"],
    get busy() {
      return state.get().phase !== "idle";
    },
    startCall: vi.fn(async (options: any) => {
      state.set({ ...state.get(), phase: "starting" });
      options.onConversation?.("chat-1");
      session.hooks.record?.(record({ status: "connecting" }));
      state.set({ ...state.get(), phase: "active", conversationId: "chat-1" });
      return record({ status: "live" });
    }),
    answerCall: vi.fn(async () => {
      state.set({ ...state.get(), phase: "active" });
      return record({ id: "ring-1", conversationId: "bot-1", status: "live", direction: "incoming", kind: "bot" });
    }),
    updateCall: vi.fn(async (patch: any) => record({ status: "live", ...patch })),
    stop: vi.fn(async () => state.set({ ...state.get(), phase: "idle" })),
    toggleMic: vi.fn(() => state.set({ ...state.get(), micMuted: !state.get().micMuted })),
    toggleOut: vi.fn(() => state.set({ ...state.get(), outMuted: !state.get().outMuted })),
    text: vi.fn(async () => {}),
    levels: () => ({ mic: 0, out: 0 }),
    ...overrides,
  };
  return session;
}
function fakeClient() {
  const requests: any[] = [];
  const client = {
    pushes: new Set<(push: any) => void>(),
    conversations: new Cell<any[]>([]),
    error: new Cell<string | null>(null),
    transport: {},
    request: vi.fn(async (cmd: any) => {
      requests.push(cmd);
      if (cmd.method === "conversation.create") return { id: "made-1" };
      return null;
    }),
  };
  return { client: client as unknown as Client, requests, push: (push: any) => client.pushes.forEach((fn) => fn(push)) };
}
/** A window's channel: what one page says, every other page hears. */
function hub() {
  const ends: CallChannel[] = [];
  return (): CallChannel => {
    const end: CallChannel = {
      onmessage: null,
      postMessage(message) {
        for (const other of ends) if (other !== end) other.onmessage?.({ data: structuredClone(message) });
      },
      close() {},
    };
    ends.push(end);
    return end;
  };
}
function host(options: { session?: ReturnType<typeof fakeSession>; channel?: CallChannel | null } = {}) {
  const c = fakeClient(),
    session = options.session ?? fakeSession();
  const store = new CallStore(c.client, { session: session as unknown as VoiceSession, channel: options.channel ?? null });
  const unmount = store.mount();
  return { ...c, session, store, unmount };
}

describe("CallStore", () => {
  it("says «connecting» from the press, before the core answers, then goes live", async () => {
    let release!: () => void;
    const session = fakeSession();
    session.startCall = vi.fn(async () => {
      await new Promise<void>((r) => (release = r));
      session.state.set({ ...session.state.get(), phase: "active" });
      return record({ status: "live" });
    });
    const h = host({ session });
    const started = h.store.start({ conversationId: "chat-1", mode: "inline" });
    expect(h.store.state.get()).toMatchObject({ phase: "connecting", conversationId: "chat-1", error: null });
    release();
    await started;
    expect(h.store.state.get().phase).toBe("live");
    expect(session.startCall).toHaveBeenCalledWith(expect.objectContaining({ conversationId: "chat-1", mode: "inline" }));
    h.unmount();
  });

  it("a failed start is said with its kind, and «Riprova» asks again as it was asked", async () => {
    const session = fakeSession();
    session.startCall = vi.fn(async () => {
      throw new CallError("microphone", "Il microfono non è consentito");
    });
    const h = host({ session });
    await expect(h.store.start({ conversationId: "chat-1", mode: "bot" })).rejects.toThrow(/microfono/);
    expect(h.store.state.get()).toMatchObject({ phase: "failed", error: { kind: "microphone", message: "Il microfono non è consentito" }, conversationId: "chat-1" });
    session.startCall = fakeSession().startCall;
    session.startCall = vi.fn(async () => {
      session.state.set({ ...session.state.get(), phase: "active" });
      return record({ status: "live" });
    });
    await h.store.retry("grok");
    expect(session.startCall).toHaveBeenCalledWith(expect.objectContaining({ conversationId: "chat-1", mode: "bot", engine: "grok" }));
    expect(h.store.state.get().phase).toBe("live");
    h.unmount();
  });

  it("with a folder and no chat, the chat is made first and comes in front", async () => {
    const h = host();
    const chosen: string[] = [];
    h.unmount();
    const off = h.store.mount({ select: (id) => chosen.push(id) });
    await h.store.start({ cwd: "/work/site", selection: { provider: "claude", model: "", effort: "", fast: false } as any });
    expect(h.requests[0]).toMatchObject({ method: "conversation.create", cwd: "/work/site", provider: "claude", title: "Chat vocale" });
    expect(chosen).toEqual(["made-1"]);
    expect(h.session.startCall).toHaveBeenCalledWith(expect.objectContaining({ conversationId: "made-1" }));
    off();
  });

  it("the transport's words, work and mute reach the state", async () => {
    const h = host();
    await h.store.start({ conversationId: "chat-1" });
    h.session.hooks.word?.({ itemId: "i1", role: "assistant", text: "Ciao", state: "partial", at: 50 });
    h.session.hooks.working?.(true);
    await h.store.toggleMute();
    expect(h.store.state.get()).toMatchObject({ working: true, muted: true });
    expect(shownEntries(h.store.state.get()).map((e) => e.text)).toEqual(["Ciao"]);
    // The core's sentence takes the live one's place.
    h.session.hooks.word?.({ itemId: "i1", role: "assistant", text: "Ciao Vitali", state: "done", at: 60 });
    h.push({ type: "voice.call.transcript", callId: "call-1", conversationId: "chat-1", entry: entry("core", "assistant", "Ciao Vitali", 61) });
    expect(h.store.state.get().live).toEqual([]);
    expect(h.store.state.get().entries.map((e) => e.id)).toEqual(["core"]);
    h.unmount();
  });

  it("a voice changed in the call shows at once and is put back when the service refuses it", async () => {
    const h = host();
    await h.store.start({ conversationId: "chat-1" });
    let fail!: (error: Error) => void;
    h.session.updateCall = vi.fn(() => new Promise((_, reject) => (fail = reject)));
    const changing = h.store.update({ voice: "ara", speed: 1.26 });
    expect(h.store.state.get()).toMatchObject({ voice: "ara", speed: 1.25, switching: true, phase: "live" });
    fail(new Error("La voce non ha confermato il cambio: riprova."));
    await expect(changing).rejects.toThrow();
    expect(h.store.state.get()).toMatchObject({ voice: "liora", speed: 1, switching: false, phase: "live", notice: "La voce non ha confermato il cambio: riprova." });
    // The core is told the choice that still speaks.
    expect(h.requests.at(-1)).toMatchObject({ method: "voice.call.update", callId: "call-1", voice: "liora", speed: 1 });
    h.unmount();
  });

  it("another engine in the call: the same call goes on, connecting while it is handed over", async () => {
    const h = host();
    await h.store.start({ conversationId: "chat-1" });
    let done!: (r: VoiceCallRecord) => void;
    h.session.updateCall = vi.fn(() => new Promise<VoiceCallRecord>((resolve) => (done = resolve)));
    const switching = h.store.update({ engine: "codex" });
    expect(h.store.state.get()).toMatchObject({ engine: "codex", phase: "connecting", switching: true });
    done(record({ status: "live", engine: "codex", voice: "cove" }));
    await switching;
    expect(h.store.state.get()).toMatchObject({ engine: "codex", voice: "cove", phase: "live", switching: false });
    expect(h.store.state.get().call?.id).toBe("call-1");
    h.unmount();
  });

  it("answers a Bot's ring on the call that rang, as a voice call even when it asked for video; declines it to the core", async () => {
    const h = host();
    const ring = { type: "voice.call.ring", callId: "ring-1", conversationId: "bot-1", botName: "Ada", video: true, at: 1 };
    h.push(ring);
    expect(h.store.state.get().phase).toBe("ringing");
    await h.store.answer();
    // The core is told the answer has no video: no camera opens here.
    expect(h.session.answerCall).toHaveBeenCalledWith("ring-1", "bot-1", false);
    expect(h.store.state.get()).toMatchObject({ phase: "live", ringing: null });
    h.unmount();

    const plain = host();
    plain.push({ ...ring, video: undefined });
    await plain.store.answer();
    expect(plain.session.answerCall).toHaveBeenCalledWith("ring-1", "bot-1", undefined);
    plain.unmount();

    const d = host();
    d.push(ring);
    await d.store.decline();
    expect(d.requests).toEqual([{ method: "voice.call.decline", callId: "ring-1" }]);
    expect(d.store.state.get().phase).toBe("idle");
    d.unmount();
  });

  it("keeps an ordinary chat callback answerable and retries without forcing Bot mode", async () => {
    const session = fakeSession({ answerCall: async () => { throw new CallError("connection", "Connessione caduta"); } });
    const h = host({ session });
    h.push({ type: "voice.call.state", call: call({ id: "again", status: "ringing", direction: "incoming", kind: "chat" }) });
    h.push({ type: "voice.call.ring", callId: "again", conversationId: "chat-1", botName: "Report", reason: "Ho finito", at: 1 });
    expect(h.store.state.get()).toMatchObject({ phase: "ringing", ringing: { reason: "Ho finito" } });
    await expect(h.store.answer()).rejects.toThrow("Connessione caduta");
    await h.store.retry("grok");
    const requested = vi.mocked(session.startCall).mock.calls[0]?.[0];
    expect(requested).toMatchObject({ conversationId: "chat-1", engine: "grok" });
    expect(requested).not.toHaveProperty("mode");
    h.unmount();
  });

  it("a call is voice alone, in the chat it is asked on: no camera, no linked side chat, whoever asks", async () => {
    const h = host();
    await h.store.start({ conversationId: "chat-1", mode: "linked", newLinked: true, video: true });
    const asked = vi.mocked(h.session.startCall).mock.calls[0]![0];
    expect(asked).toMatchObject({ conversationId: "chat-1" });
    for (const gone of ["mode", "newLinked", "video"]) expect(asked).not.toHaveProperty(gone);
    expect(h.session.updateCall).not.toHaveBeenCalled();
    expect(h.requests.some((r) => r.method === "voice.call.frame")).toBe(false);
    for (const gone of ["setVideo", "sendFrame", "dock", "panel"]) expect(h.store).not.toHaveProperty(gone);
    for (const gone of ["videoEnabled", "screenShareEnabled", "docked", "preview"]) expect(h.store.state.get()).not.toHaveProperty(gone);
    await h.store.hangup();
    h.unmount();

    // A Bot's call keeps its mode.
    const bot = host();
    await bot.store.start({ conversationId: "bot-1", mode: "bot" });
    expect(vi.mocked(bot.session.startCall).mock.calls[0]![0]).toMatchObject({ conversationId: "bot-1", mode: "bot" });
    bot.unmount();
  });

  it("«termina pure la chiamata»: the goodbye shows as closing, and the call's end clears it", async () => {
    const h = host();
    await h.store.start({ conversationId: "chat-1" });
    h.push({ type: "voice.call.state", call: call({ status: "live" }) });
    expect(h.store.state.get()).toMatchObject({ phase: "live", closing: false });
    // The transport heard `autoEndAfterReply`: the voice is saying goodbye.
    h.session.hooks.closing?.();
    expect(h.store.state.get()).toMatchObject({ phase: "live", closing: true });
    // The session ends the call once the goodbye was heard (session.ts): the store follows it out.
    h.session.state.set({ ...h.session.state.get(), phase: "stopping" });
    expect(h.store.state.get().phase).toBe("ending");
    h.push({ type: "voice.call.state", call: call({ status: "ended", endedAt: 20_000, durationMs: 19_000 }) });
    expect(h.store.state.get()).toMatchObject({ phase: "idle", closing: false, error: null });
    h.unmount();

    // Heard when no call is live (a late word): nothing closes.
    const idle = host();
    idle.session.hooks.closing?.();
    expect(idle.store.state.get().closing).toBe(false);
    idle.unmount();
  });

  it("a guest asks the host: the host holds the call, the guest sees it", async () => {
    const channel = hub();
    const h = host({ channel: channel() });
    const g = fakeClient();
    const guestSession = fakeSession();
    const guest = new CallStore(g.client, { session: guestSession as unknown as VoiceSession, channel: channel() });
    await guest.start({ conversationId: "chat-1", mode: "inline" });
    expect(h.session.startCall).toHaveBeenCalledWith(expect.objectContaining({ conversationId: "chat-1", mode: "inline" }));
    expect(guestSession.startCall).not.toHaveBeenCalled();
    expect(guest.state.get()).toMatchObject({ phase: "live", conversationId: "chat-1" });
    expect(guest.hosted).toBe(true);
    await guest.toggleMute();
    expect(guest.state.get().muted).toBe(true);
    // The host's goodbye reaches the guest too.
    h.session.hooks.closing?.();
    expect(guest.state.get().closing).toBe(true);
    h.unmount();
  });

  it("a guest with no host holds the call itself, and says what fails where it is", async () => {
    vi.useFakeTimers();
    const channel = hub();
    const g = fakeClient();
    const session = fakeSession();
    session.startCall = vi.fn(async () => {
      throw new Error("La voce non si è collegata");
    });
    const guest = new CallStore(g.client, { session: session as unknown as VoiceSession, channel: channel() });
    const asked = guest.start({ conversationId: "chat-1" });
    const outcome = expect(asked).rejects.toThrow(/collegata/);
    await vi.advanceTimersByTimeAsync(1300);
    await outcome;
    expect(guest.host).toBe(true);
    expect((g.client.error as Cell<string | null>).get()).toBe("La voce non si è collegata");
    guest.dispose();
  });

  it("wakes the native Call surface and re-delivers a Bot start to the host exactly once", async () => {
    vi.useFakeTimers();
    const request = vi.fn(async () => {});
    vi.stubGlobal("window", { cadregaDesktop: { shell: { request } } });
    const channel = hub();
    const g = fakeClient();
    const guestSession = fakeSession();
    const guest = new CallStore(g.client, { session: guestSession as unknown as VoiceSession, channel: channel() });
    const asked = guest.start({ conversationId: "bot-1", mode: "bot" });
    expect(request).toHaveBeenCalledWith({ action: "call.wake" });
    // The dormant surface mounts after the usual host timeout but within WAKE_WAIT_MS.
    await vi.advanceTimersByTimeAsync(1500);
    const h = host({ channel: channel() });
    await asked;
    expect(h.session.startCall).toHaveBeenCalledTimes(1);
    expect(h.session.startCall).toHaveBeenCalledWith(expect.objectContaining({ conversationId: "bot-1", mode: "bot" }));
    expect(guestSession.startCall).not.toHaveBeenCalled();
    expect(guest.host).toBe(false);
    expect(guest.hosted).toBe(true);
    h.unmount();
    guest.dispose();
  });
});
