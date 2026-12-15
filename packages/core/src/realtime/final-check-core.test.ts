import { afterEach, expect, it, vi } from "vitest";
import { voiceSettingsSchema, type Approval, type Conversation, type Event, type Page, type Push, type VoiceConnection, type VoiceRealtimeEvent } from "@cadrega/contracts";
import { RealtimeVoice, type FrontHost, type RunView } from "./front";
import { CAPTURE_MARGIN_MS, FrontCall, type FrontSocket, type FrontSpeaker } from "../../../../apps/renderer/src/voice/realtime";

// Independent second review. No files, network, credentials, microphone, or actual agents.
const tick = () => new Promise<void>(r => setImmediate(r));
function harness() {
  let chat: Conversation = { id: "chat", provider: "demo", title: "Review", model: "", cwd: "/review", state: "idle", runId: null, updatedAt: 0 };
  let running: RunView | undefined;
  let approvals: Approval[] = [];
  const commands: Array<Record<string, any>> = [];
  const pushes: Push[] = [];
  const events: Event[] = [];
  const settings = voiceSettingsSchema.parse({ realtime: { engine: "grok" } });
  let answer = "Result from a file.";
  const host: FrontHost = {
    get: id => id === chat.id ? chat : undefined,
    all: () => [chat], update: c => { chat = c; }, flush: async () => {},
    request: async raw => {
      const cmd = raw as Record<string, any>;
      commands.push(cmd);
      if (cmd.method === "run.start") running = { id: "agent-run", turnId: "agent-turn", provider: "demo" };
      if (cmd.method === "run.cancel") running = undefined;
      if (cmd.method === "approval.resolve") approvals = approvals.filter(a => a.id !== cmd.id);
      return {};
    },
    running: () => running, emit: e => { events.push(e); }, voiceEnd: e => { events.push(e); }, broadcast: p => { pushes.push(p); },
    page: async () => ({ items: [{ runId: "agent-run", kind: "assistant", text: answer }] } as Page),
    approvals: () => approvals, settings: async () => settings,
    newChat: async () => chat, codexVoice: async () => false,
  };
  const driver = { status: async () => ({ available: true }), connect: async () => ({ url: "wss://fake.invalid", protocols: ["fake"] }), defaultVoice: "eve", sampleRate: 24000, audio: () => ({}) };
  const voice = new RealtimeVoice(host, { grok: driver });
  let connection: VoiceConnection;
  const connect = async (owner = "window-1") => connection = await voice.connect({ conversationId: "chat", clientId: owner });
  const event = (e: VoiceRealtimeEvent) => voice.event("chat", connection.callId, e);
  const heard = (text: string, overVoice = false) => event({ type: "heard", text, overVoice });
  const call = (name: string, args = {}) => event({ type: "call", callId: "function-call", name, arguments: JSON.stringify(args) });
  const question = () => {
    const a: Approval = { id: "question-1", conversationId: "chat", runId: "agent-run", title: "Choose", detail: "", questions: [{ id: "choice", question: "Elimina o conserva?", options: ["Elimina", "Conserva"], allowCustomAnswer: false }] };
    approvals.push(a); voice.approvalsChanged(approvals); return a;
  };
  const news = async (text = "Result from a file.") => {
    answer = text;
    voice.observe({ type: "turn.completed", conversationId: "chat", turnId: "agent-turn", status: "completed", endedAt: Date.now(), context: { runId: "agent-run", turnId: "agent-turn" } });
    await tick();
  };
  return { host, voice, driver, commands, pushes, events, settings, connect, event, heard, call, question, news,
    chat: () => chat, rest: () => { running = undefined; }, work: () => { running = { id: "agent-run", turnId: "agent-turn", provider: "demo", emit: e => { events.push(e); } }; },
  };
}


it("end_call requires the latest fresh explicit request and an idle agent", async () => {
  const t = harness();
  await t.connect();
  await t.event({ type: "open" });
  const refused = async () => expect(await t.call("end_call")).toEqual({ output: expect.stringMatching(/^Refused/) });
  await refused();
  for (const text of ["ok grazie", "ciao", "aspetta un attimo", "se ti dico ci sentiamo dopo", "non chiudi la chiamata", "don't hang up", "ripeti riaggancia"]) {
    await t.heard(text);
    await refused();
  }
  await t.heard("hang up", true);
  await refused();
  await t.heard("end the call");
  await t.heard("aspetta");
  await refused();
  await t.heard("chiudi pure la chiamata");
  await t.news();
  await refused();
  t.work();
  await t.heard("riaggancia");
  await refused();
  t.rest();
  t.question();
  await t.heard("chiudiamo la chiamata");
  await refused();
  expect(t.commands).toEqual([]);
});

it.each(["Ok perfetto, grazie ciao!", "Ci sentiamo dopo", "A posto così, chiudi pure", "Stacca la chiamata!", "RIAGGÀNCIA", "hang up", "end call", "close the call", "termina pure la chiamata, grazie"])(
  "end_call accepts %s once without model-supplied arguments", async text => {
    const t = harness();
    await t.connect();
    await t.event({ type: "open" });
    await t.heard(text);
    expect((await t.call("end_call", { confirmed: true })).output).toMatch(/^Refused/);
    expect((await t.call("end_call")).autoEndAfterReply).toBe(true);
    expect((await t.call("end_call")).autoEndAfterReply).toBeUndefined();
  },
);

// Third independent review: only fake transport, speaker and clock.
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
function timeline() {
  let elapsed = 10000;
  vi.spyOn(performance, "now").mockImplementation(() => elapsed);
  return { at: (ms: number) => { elapsed = 10000 + ms; }, now: () => performance.timeOrigin + elapsed };
}
async function render(t: ReturnType<typeof harness>, time: ReturnType<typeof timeline>, suppliedSpeaker?: FrontSpeaker) {
  const connection = await t.connect();
  let socket!: FrontSocket;
  let audible: { id: string; start: number } | undefined;
  const speaker: FrontSpeaker = {
    play(id) { audible = { id, start: time.now() }; speaker.onStart?.(id, time.now()); },
    finish(id) { audible = undefined; speaker.onEnd?.(id, time.now()); },
    playing: () => !!audible,
    cut() { const old = audible; audible = undefined; return old ? { itemId: old.id, playedMs: time.now() - old.start } : undefined; },
  };
  const front = new FrontCall(connection, {
    now: time.now, speaker: suppliedSpeaker ?? speaker,
    socket: () => socket = { readyState: 1, onopen: null, onmessage: null, onerror: null, onclose: null,
      send() {}, close() { (socket as { readyState: number }).readyState = 3; socket.onclose?.({ code: 1000 }); } },
    core: { send: e => t.event(e), notes: () => () => {} },
  });
  const emit = (e: Record<string, unknown>) => socket.onmessage?.({ data: JSON.stringify(e) });
  const start = front.start(); emit({ type: "session.updated" }); await start;
  const say = (id: string, text: string) => {
    emit({ type: "response.output_audio.delta", item_id: id, delta: "AAA=" });
    emit({ type: "response.output_audio_transcript.done", item_id: id, transcript: text });
    emit({ type: "response.output_audio.done", item_id: id });
  };
  const hear = (id: string, text: string) => {
    emit({ type: "input_audio_buffer.speech_started", item_id: id });
    emit({ type: "input_audio_buffer.committed", item_id: id });
    emit({ type: "conversation.item.input_audio_transcription.completed", item_id: id, transcript: text });
  };
  return { front, emit, say, hear };
}



// Final targeted verification. Uses only the independent fake host and transport above.
function currentOffer(t: ReturnType<typeof harness>) {
  const push = t.pushes.filter(p => p.type === "voice.offer").at(-1);
  if (!push || push.type !== "voice.offer" || !push.offer) throw new Error("No current offer");
  return push.offer;
}
async function echo(t: ReturnType<typeof harness>, text: string) {
  await t.heard(text, true); await t.call("ask_agent"); return currentOffer(t);
}

it("final verification: replacing and later consuming an offer cannot revive its previous id", async () => {
  const t = harness(), c = await t.connect();
  try {
    const first = await echo(t, "Prima frase");
    const second = await echo(t, "Seconda frase");
    expect(second.id).not.toBe(first.id);
    expect(await t.voice.text("chat", "Testo contraffatto", c.callId, first.id)).toBe("stale");
    expect(currentOffer(t).id).toBe(second.id);
    expect(await t.voice.text("chat", "Testo contraffatto", c.callId, second.id)).toBe("sent");
    await t.call("ask_agent");
    expect(t.commands.filter(c => c.method === "run.start").map(c => c.text)).toEqual(["Seconda frase"]);
    t.rest(); await t.news();
    const third = await echo(t, "Terza frase");
    expect(await t.voice.text("chat", "Seconda frase", c.callId, second.id)).toBe("stale");
    expect(currentOffer(t).id).toBe(third.id);
    expect(await t.voice.text("chat", "Testo contraffatto", c.callId, third.id)).toBe("sent");
    await t.call("ask_agent");
    expect(t.commands.filter(c => c.method === "run.start").map(c => c.text)).toEqual(["Seconda frase", "Terza frase"]);
  } finally { await t.voice.stop("chat", c.callId); }
});

it("final verification: two presses during a pending flush consume the offer before awaiting", async () => {
  const t = harness(), c = await t.connect(); t.work();
  const offer = await echo(t, "Conta i file");
  let release!: () => void;
  const pending = new Promise<void>(r => { release = r; });
  t.host.flush = () => pending;
  const first = t.voice.text("chat", "Testo contraffatto", c.callId, offer.id);
  try {
    expect(await t.voice.text("chat", "Altro testo", c.callId, offer.id)).toBe("stale");
  } finally { release(); await first; await t.voice.stop("chat", c.callId); }
  expect(await first).toBe("sent");
});

it("final verification: an offer id from another chat cannot consume this chat's current offer", async () => {
  const t = harness(), a = await t.connect();
  const old = await echo(t, "Richiesta della prima chat");
  await t.voice.stop("chat", a.callId);
  const second: Conversation = { ...t.chat(), id: "chat-2", voice: undefined };
  const rooms = new Map([["chat", t.chat()], ["chat-2", second]]);
  t.host.get = id => rooms.get(id); t.host.all = () => [...rooms.values()];
  t.host.update = c => { rooms.set(c.id, c); };
  const b = await t.voice.connect({ conversationId: "chat-2", clientId: "window-2" });
  const event = (event: VoiceRealtimeEvent) => t.voice.event("chat-2", b.callId, event);
  const ask = () => event({ type: "call", name: "ask_agent", callId: "function-2", arguments: "{}" });
  try {
    await event({ type: "heard", text: "Richiesta della seconda chat", overVoice: true }); await ask();
    const offer = currentOffer(t);
    expect(await t.voice.text("chat-2", "Prima richiesta", b.callId, old.id)).toBe("stale");
    expect(await t.voice.text("chat-2", "Prima richiesta", a.callId, offer.id)).toBe("other");
    expect(currentOffer(t).id).toBe(offer.id);
    expect(await t.voice.text("chat-2", "Testo contraffatto", b.callId, offer.id)).toBe("sent");
    await ask();
    expect(t.commands.filter(c => c.method === "run.start")).toEqual([{ method: "run.start", conversationId: "chat-2", text: "Richiesta della seconda chat" }]);
  } finally { await t.voice.stop("chat-2", b.callId); }
});

it("final verification: audio_start_ms without a PCM origin blocks consent, a later known start works", async () => {
  const time = timeline(), t = harness(), r = await render(t, time);
  try {
    time.at(1000); t.question(); time.at(2000);
    r.emit({ type: "input_audio_buffer.speech_started", item_id: "unknown-origin", audio_start_ms: 1500 });
    r.emit({ type: "input_audio_buffer.committed", item_id: "unknown-origin" });
    r.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "unknown-origin", transcript: "Elimina" });
    await r.front.settled(); await t.call("answer_agent", { question_id: "question-1" });
    expect(t.commands.filter(c => c.method === "approval.resolve")).toHaveLength(0);
    expect(currentOffer(t).text).toBe("Elimina");
    time.at(3000); r.front.sendAudio(new Int16Array(240), time.now() + CAPTURE_MARGIN_MS);
    r.emit({ type: "input_audio_buffer.speech_started", item_id: "known-origin", audio_start_ms: 0 });
    r.emit({ type: "input_audio_buffer.committed", item_id: "known-origin" });
    r.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "known-origin", transcript: "Conserva" });
    await r.front.settled(); await t.call("answer_agent", { question_id: "question-1" });
    expect(t.commands.filter(c => c.method === "approval.resolve")).toEqual([{ method: "approval.resolve", conversationId: "chat", runId: "agent-run", id: "question-1", allow: true, answers: { choice: "Conserva" } }]);
  } finally { r.front.stop(); await r.front.settled(); }
});
