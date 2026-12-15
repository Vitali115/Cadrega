import { afterEach, expect, it, vi } from "vitest";
import type { VoiceCallNote, VoiceConnection, VoiceRealtimeEvent } from "@cadrega/contracts";
import { FrontCall, type FrontSocket, type FrontSpeaker } from "./realtime";
import { IDLE_CHECK_MS, IDLE_END_MS, PAUSE_MS, TURN_GRACE_MS, WORK_DELAYS } from "./turns";

afterEach(() => vi.useRealTimers());
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function conversation() {
  vi.useFakeTimers();
  const connection: VoiceConnection = {
    callId: "call", conversationId: "chat", engine: "grok", sampleRate: 24_000, protocols: [], session: {}, url: "wss://fake.invalid",
  };
  const sent: { type: string; item?: { content?: { text: string }[] } }[] = [];
  const events: VoiceRealtimeEvent[] = [];
  let receive!: (note: VoiceCallNote) => void;
  let playing = "";
  const socket: FrontSocket = {
    readyState: 1, send: data => sent.push(JSON.parse(data)), close() {},
    onopen: null, onmessage: null, onclose: null, onerror: null,
  };
  const speaker: FrontSpeaker = {
    playing: () => !!playing,
    play: id => { playing = id; speaker.onStart?.(id, Date.now()); },
    finish() {},
    cut() {
      const itemId = playing;
      playing = "";
      return itemId ? { itemId, playedMs: 120 } : undefined;
    },
  };
  const heard = () => {
    const id = playing;
    playing = "";
    speaker.onEnd?.(id, Date.now(), true);
  };
  const end = vi.fn(), working = vi.fn(), closing = vi.fn();
  const call = new FrontCall(connection, {
    now: Date.now, socket: () => socket, speaker, onAutoEnd: end, onWorking: working, onClosing: closing,
    core: {
      send: async e => { events.push(e); return {}; },
      notes: listener => { receive = listener; return () => {}; },
    },
  });
  const emit = (type: string, fields: object = {}) => socket.onmessage?.({ data: JSON.stringify({ type, ...fields }) });
  const opening = call.start();
  emit("session.updated");
  await opening;
  let seq = 0;
  const note = (kind: VoiceCallNote["kind"], text: string, id = String(++seq), runId = "r") =>
    receive({ type: "voice.note", callId: "call", conversationId: "chat", id, kind, runId,
      text: "[Cadrega] " + text, speak: kind === "result" || kind === "question" || kind === "typed",
      questionId: kind === "question" || kind === "resolved" ? text : undefined });
  const audio = (item_id = String(++seq)) => {
    emit("response.audio.delta", { item_id, delta: "AAAA" });
    emit("response.audio_transcript.done", { item_id, transcript: "Ci sono." });
    emit("response.audio.done", { item_id });
  };
  const done = (status = "completed") => emit("response.done", { response: { status } });
  const reply = (hold = false) => {
    emit("response.created");
    audio();
    done();
    if (!hold) heard();
  };
  return {
    call, sent, events, emit, note, end, working, closing, heard, reply, audio, done,
    requests: () => sent.filter(m => m.type === "response.create").length,
    notes: () => sent.flatMap(m => m.item?.content?.map(c => c.text) ?? []),
    start: () => emit("input_audio_buffer.speech_started", { item_id: "u" }),
    stop: () => emit("input_audio_buffer.speech_stopped", { item_id: "u" }),
  };
}

it("waits for speech_stopped without requiring committed, coalesces progress, and orders distinct updates once", async () => {
  const f = await conversation();
  f.start();
  f.note("progress", "read");
  f.note("progress", "tests");
  f.note("result", "done", "result-1");
  f.note("result", "done", "result-1");
  f.note("question", "choice");
  await advance(90_000);
  expect(f.sent).toEqual([]);
  f.stop();
  await advance(TURN_GRACE_MS - 1);
  expect(f.requests()).toBe(0);
  await advance(1);
  expect(f.notes()).toEqual(["[Cadrega] done", "[Cadrega] choice"]);
  expect(f.requests()).toBe(1);
  f.reply();
  await advance(120_000);
  expect(f.requests()).toBe(1);
  f.note("resolved", "choice");
  await advance(IDLE_CHECK_MS);
  expect(f.requests()).toBe(2);
  f.call.stop();
});

it("respects the service's own reply in the grace window, then waits for actual playback drain", async () => {
  const f = await conversation();
  f.start();
  f.note("result", "first");
  f.stop();
  f.reply(true);
  await advance(30_000);
  expect(f.requests()).toBe(0);
  f.heard();
  expect(f.requests()).toBe(1);
  f.note("result", "second");
  expect(f.requests()).toBe(1);
  f.reply();
  expect(f.requests()).toBe(2);
  expect(f.notes()).toEqual(["[Cadrega] first", "[Cadrega] second"]);
  f.call.stop();
});

it("cuts and truncates, ignores late audio and retries a critical update after a barge-in", async () => {
  const f = await conversation();
  f.note("result", "found");
  f.emit("response.created");
  f.audio("answer");
  f.start();
  f.emit("response.audio.delta", { item_id: "late", delta: "AAAA" });
  f.done("cancelled");
  expect(f.sent.map(m => m.type)).toContain("response.cancel");
  expect(f.sent.map(m => m.type)).toContain("conversation.item.truncate");
  await f.call.settled();
  expect(f.events).toContainEqual(expect.objectContaining({ type: "said", interrupted: true, audible: false }));
  f.stop();
  await advance(TURN_GRACE_MS);
  expect(f.requests()).toBe(2);
  expect(f.notes()).toEqual(["[Cadrega] found", "[Cadrega] found"]);
  f.reply();
  f.start();
  f.stop();
  await advance(TURN_GRACE_MS);
  expect(f.requests()).toBe(2);
  f.call.stop();
});

it("holds an update until output_audio_buffer.stopped and discards a question already resolved", async () => {
  const f = await conversation();
  f.emit("output_audio_buffer.started");
  f.note("question", "permission");
  f.note("result", "final");
  f.note("resolved", "permission");
  await advance(60_000);
  expect(f.sent).toEqual([]);
  f.emit("output_audio_buffer.stopped");
  expect(f.requests()).toBe(1);
  expect(f.notes()).toEqual(["[Cadrega] final"]);
  f.call.stop();
});

it("reports only changed phases at 13, 25 and 45 seconds of quiet, capped at three for this run", async () => {
  const f = await conversation();
  f.note("work", "start");
  expect(f.working).toHaveBeenLastCalledWith(true);
  f.note("progress", "old");
  for (const [i, delay] of WORK_DELAYS.entries()) {
    f.note("progress", "step " + i);
    await advance(delay - 1);
    expect(f.requests()).toBe(i);
    await advance(1);
    expect(f.notes().at(-1)).toBe("[Cadrega] step " + i);
    f.reply(true);
    await advance(30_000);
    f.heard();
  }
  f.note("progress", "fourth");
  await advance(180_000);
  expect(f.requests()).toBe(3);
  f.note("result", "done");
  expect(f.working).toHaveBeenLastCalledWith(false);
  expect(f.requests()).toBe(4);
  f.reply();
  f.note("progress", "new", "unique", "r2");
  await advance(13_000);
  expect(f.requests()).toBe(5);
  f.reply();
  f.note("progress", "new", "another", "r2");
  await advance(100_000);
  expect(f.requests()).toBe(5);
  f.call.stop();
});

it("holds indefinitely without real progress or with a question, and cleans up its timers", async () => {
  const f = await conversation();
  f.note("work", "start");
  await advance(180_000);
  expect(f.requests()).toBe(0);
  f.note("progress", "tests");
  f.note("question", "choose");
  f.reply();
  await advance(180_000);
  expect(f.requests()).toBe(1);
  f.call.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it("checks once, then says goodbye once and relays the final audio before closing on idle", async () => {
  const f = await conversation();
  await advance(IDLE_CHECK_MS - 1);
  expect(f.requests()).toBe(0);
  await advance(1);
  expect(f.notes().at(-1)).toContain("Silence check");
  f.reply(true);
  await advance(40_000);
  expect(f.requests()).toBe(1);
  f.heard();
  await advance(IDLE_END_MS - 1);
  expect(f.requests()).toBe(1);
  await advance(1);
  expect(f.notes().at(-1)).toContain("Idle goodbye");
  f.reply(true);
  await advance(700);
  expect(f.end).not.toHaveBeenCalled();
  f.heard();
  await advance(20_000);
  expect(f.end).toHaveBeenCalledTimes(1);
  expect(f.requests()).toBe(2);
  expect(f.events.filter(e => e.type === "said")).toHaveLength(2);
  f.call.stop();
});

it("extends an explicit pause and abandons the idle farewell if the person returns", async () => {
  const f = await conversation();
  f.start();
  f.stop();
  f.emit("conversation.item.input_audio_transcription.completed", { item_id: "u", transcript: "Dammi un attimo" });
  f.reply();
  await advance(PAUSE_MS - 1);
  expect(f.requests()).toBe(0);
  await advance(1);
  f.reply();
  await advance(IDLE_END_MS);
  f.reply(true);
  f.start();
  expect(f.closing).toHaveBeenLastCalledWith(false);
  await advance(60_000);
  expect(f.end).not.toHaveBeenCalled();
  f.call.stop();
});

it("never spends leftover consent on an unsolicited check-in or a delayed note", async () => {
  const f = await conversation();
  await advance(IDLE_CHECK_MS);
  f.emit("response.created");
  f.emit("response.function_call_arguments.done", { call_id: "fake", name: "end_call", arguments: '{"callback":true}' });
  f.done();
  await advance(1);
  expect(f.events.some(e => e.type === "call")).toBe(false);
  expect(f.end).not.toHaveBeenCalled();
  f.call.stop();
});

it("defers a fresh result for local mic onset even before server VAD and never treats it as consent", async () => {
  const f = await conversation();
  f.call.sendAudio(new Int16Array(2048).fill(2100));
  f.note("result", "ready");
  await advance(300);
  expect(f.requests()).toBe(0);
  f.start();
  await advance(4_000);
  expect(f.requests()).toBe(0);
  f.stop();
  await advance(TURN_GRACE_MS);
  expect(f.requests()).toBe(1);
  expect(f.events.map(e => e.type)).toEqual(["open"]);
  f.call.stop();
});


it("does not let continuous background energy block a result indefinitely without speech detection", async () => {
  const f = await conversation();
  const noise = new Int16Array(2048).fill(2100);
  f.call.sendAudio(noise);
  f.note("result", "ready");
  for (let i = 0; i < 10; i++) {
    await advance(80);
    f.call.sendAudio(noise);
  }
  expect(f.requests()).toBe(1);
  expect(f.notes()).toEqual(["[Cadrega] ready"]);
  f.call.stop();
});
