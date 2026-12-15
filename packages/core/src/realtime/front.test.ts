import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Conversation, Item, Page, Push, Turn, VoiceConnection, VoiceNotePush, VoiceSettings } from "@cadrega/contracts";
import { voiceSettingsSchema } from "@cadrega/contracts";
import { Engine } from "../engine";
import { sidebarDocument } from "../shared-documents";
import { Database } from "../../../persistence/src/database";
import type { AsyncPersistence } from "../../../persistence/src/client";
import { demo } from "../../../providers/src/demo";
import type { Adapter } from "../../../providers/src/types";
import { CAPTURE_MARGIN_MS, FrontCall, type FrontSocket, type FrontSpeaker } from "../../../../apps/renderer/src/voice/realtime";
import { transcriptRows } from "../../../client/src/work-log";
import type { FrontDriver } from "./front";
import { approvalSubject, shownStopTarget } from "@cadrega/contracts";

/** Wire 4: what a page names with a Stop or an answer, from the chat and the requests as this core holds them. */
const openSubject = (e: { approvals: Map<string, { data: { id: string; conversationId: string; runId: string } }> }, id: string) => approvalSubject([...e.approvals.values()].map((p) => p.data), id);

/**
 * The voice in front of the agent, end to end without any model: the real engine with
 * the diagnostic provider as the chat's agent, the renderer's own protocol module, and a
 * fake of xAI's realtime service that speaks the events probed on 15 November 2026.
 */

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
async function until<T>(read: () => T | Promise<T>, what: string, ms = 12_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value) return value as NonNullable<T>;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

type Sent = { type: string; [key: string]: any };
/** xAI's realtime service, as far as the call uses it. */
class FakeService {
  received: Sent[] = [];
  socket?: FakeSocket;
  url = "";
  protocols: string[] = [];
  /** What the voice does when asked to reply (after a function output, after a note). */
  onReply: Array<() => void> = [];
  /** The words heard of a sentence cut by the person. */
  truncatedTo = "";
  private n = 0;
  /**
   * As the real service: the call's audio has an origin (its first buffer, sent when the
   * person first speaks) and every speech start is counted from it (`audio_start_ms`).
   * Adapted for the fourth review's rule: a start the service does not count authorizes nothing.
   */
  front?: FrontCall;
  private origin?: number;
  open(url: string, protocols: string[]) {
    this.url = url;
    this.protocols = protocols;
    const socket = (this.socket = new FakeSocket(this));
    this.later(() => {
      socket.onopen?.({});
      this.emit({ type: "session.created", session: { model: "grok-voice-3.0" } });
      this.emit({ type: "conversation.created", conversation: { id: "conv" } });
    });
    return socket;
  }
  later(fn: () => void) {
    setImmediate(fn);
  }
  emit(event: Sent) {
    this.socket?.onmessage?.({ data: JSON.stringify(event) });
  }
  client(message: Sent) {
    this.received.push(message);
    switch (message.type) {
      case "session.update":
        this.later(() => this.emit({ type: "session.updated", session: message.session }));
        return;
      case "response.create":
        this.later(() => (this.onReply.shift() ?? (() => this.reply({})))());
        return;
      case "response.cancel":
        this.later(() => this.emit({ type: "error", error: { message: "Cancellation failed: no active response found" } }));
        return;
      case "conversation.item.truncate":
        this.later(() =>
          this.emit({ type: "conversation.item.truncated", item_id: message.item_id, audio_end_ms: message.audio_end_ms, transcript: this.truncatedTo }),
        );
        return;
    }
  }
  /** The person says a sentence: VAD, commit, transcript, as the service sends them. */
  speak(text: string) {
    const id = `user-${++this.n}`;
    const clock = () => performance.timeOrigin + performance.now();
    if (this.origin === undefined && this.front) {
      this.origin = clock();
      this.front.sendAudio(new Int16Array(240), this.origin + CAPTURE_MARGIN_MS);
    }
    this.emit({ type: "input_audio_buffer.speech_started", item_id: id, audio_start_ms: this.origin === undefined ? 0 : clock() - this.origin });
    this.emit({ type: "input_audio_buffer.speech_stopped", item_id: id, audio_end_ms: 1800 });
    this.emit({ type: "input_audio_buffer.committed", item_id: id, previous_item_id: "" });
    this.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: id, transcript: text });
  }
  /** One reply, generated at once (faster than it plays, as xAI's are). */
  reply(options: { say?: string; call?: { name: string; args: Record<string, unknown> } }) {
    const response = `resp-${++this.n}`;
    this.emit({ type: "response.created", response: { id: response, status: "in_progress" } });
    if (options.say) {
      const item = `say-${++this.n}`;
      this.emit({ type: "response.output_audio.delta", response_id: response, item_id: item, delta: Buffer.alloc(9600).toString("base64") });
      this.emit({ type: "response.output_audio_transcript.delta", response_id: response, item_id: item, delta: options.say });
      this.emit({ type: "response.output_audio_transcript.done", response_id: response, item_id: item, transcript: options.say });
      this.emit({ type: "response.output_audio.done", response_id: response, item_id: item });
    }
    if (options.call)
      this.emit({
        type: "response.function_call_arguments.done",
        response_id: response,
        call_id: `call-${++this.n}`,
        name: options.call.name,
        arguments: JSON.stringify(options.call.args),
      });
    this.emit({ type: "response.done", response: { id: response, status: "completed", usage: { total_tokens: 0 } } });
  }
  outputs() {
    return this.received.filter((m) => m.type === "conversation.item.create" && m.item.type === "function_call_output").map((m) => m.item.output as string);
  }
  notes() {
    return this.received.filter((m) => m.type === "conversation.item.create" && m.item.type === "message").map((m) => m.item.content[0].text as string);
  }
}
class FakeSocket implements FrontSocket {
  readyState = 1;
  onopen: FrontSocket["onopen"] = null;
  onmessage: FrontSocket["onmessage"] = null;
  onclose: FrontSocket["onclose"] = null;
  onerror: FrontSocket["onerror"] = null;
  constructor(private service: FakeService) {}
  send(data: string) {
    const message = JSON.parse(data) as Sent;
    if (message.type !== "input_audio_buffer.append") this.service.client(message);
  }
  close(code = 1000, reason = "") {
    if (this.readyState === 3) return;
    this.readyState = 3;
    setImmediate(() => this.onclose?.({ code, reason }));
  }
}
/** A speaker that plays each sentence at once, unless held (to speak over it). */
class FakeSpeaker implements FrontSpeaker {
  hold = false;
  private items = new Map<string, { finished: boolean }>();
  onStart?: (itemId: string, at: number) => void;
  onEnd?: (itemId: string, at: number) => void;
  play(itemId: string) {
    if (this.items.has(itemId)) return;
    this.items.set(itemId, { finished: false });
    this.onStart?.(itemId, Date.now());
  }
  finish(itemId: string) {
    const item = this.items.get(itemId);
    if (!item) return;
    item.finished = true;
    if (!this.hold) setImmediate(() => this.release());
  }
  release() {
    for (const [id, item] of this.items)
      if (item.finished) {
        this.items.delete(id);
        this.onEnd?.(id, Date.now());
      }
  }
  cut() {
    const first = [...this.items.keys()][0];
    this.items.clear();
    return first ? { itemId: first, playedMs: 900 } : undefined;
  }
  playing() {
    return this.items.size > 0;
  }
}

async function setup(options: { settings?: Partial<VoiceSettings> } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-voice-front-"));
  const db = new Database(":memory:");
  const storage = Object.fromEntries(
    ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation"].map((method) => [
      method,
      async (...args: any[]) => (db as any)[method](...args),
    ]),
  ) as AsyncPersistence;
  const texts: string[] = [];
  // The diagnostic provider, with what it was asked written down.
  const agent: Adapter = async (c) => {
    texts.push(c.text);
    return demo(c);
  };
  const settings = voiceSettingsSchema.parse({ language: "it", ...options.settings, realtime: { engine: "grok", voices: { grok: "ara" } } });
  const minted: string[] = [];
  const driver: FrontDriver = {
    defaultVoice: "eve",
    sampleRate: 24_000,
    status: async () => ({ available: true, voices: [{ id: "eve", label: "Eve · femminile" }] }),
    connect: async () => {
      const secret = `secret-${minted.length + 1}`;
      minted.push(secret);
      return { url: "wss://fake.x.ai/v1/realtime", protocols: [`xai-client-secret.${secret}`], expiresAt: Date.now() + 60_000 };
    },
    audio: (language) => ({ turn_detection: { type: "server_vad" }, audio: { input: { format: { type: "audio/pcm", rate: 24000 }, transcription: { language_hint: language } } } }),
  };
  const engine = new Engine(storage, { demo: agent }, {
    maxRuns: 6,
    defaultCwd: dir,
    chatsRoot: join(dir, "chats"),
    history: () => ({ instruction: "Use the scoped history CLI", env: {}, revoke: () => {} }),
    voiceSettings: { get: async () => settings, save: async () => {} },
    realtimeDrivers: { grok: driver },
    // The sidebar's arrangement in memory: «Per dopo» is taken up by the person's words in a call.
    sidebar: sidebarDocument({ get: async () => null, save: async () => {} }),
  });
  await engine.init();
  cleanup.push(async () => {
    await engine.close();
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const pushes: Push[] = [];
  engine.listeners.add((push) => void pushes.push(push));
  const service = new FakeService();
  const speaker = new FakeSpeaker();
  /** What the renderer does: voice.connect, then the socket with the secret. */
  const call = async (connect: { conversationId?: string; selection?: unknown }) => {
    const connection = (await engine.request({ method: "voice.connect", ...connect })) as VoiceConnection;
    const front = new FrontCall(connection, {
      socket: (url, protocols) => service.open(url, protocols),
      speaker,
      core: {
        send: (event) => engine.request({ method: "voice.realtime", conversationId: connection.conversationId, callId: connection.callId, event }) as Promise<{ output?: string }>,
        notes: (listener: (note: VoiceNotePush) => void) => {
          const fn = (push: Push) => {
            if (push.type === "voice.note" && push.conversationId === connection.conversationId && push.callId === connection.callId) listener(push);
          };
          engine.listeners.add(fn);
          return () => void engine.listeners.delete(fn);
        },
      },
    });
    service.front = front;
    await front.start();
    return { connection, front };
  };
  const page = async (conversationId: string) =>
    (await engine.request({ method: "timeline.page", conversationId, scope: "root", limit: 100 })) as Page;
  const conversation = (id: string) => (engine as unknown as { conversations: Map<string, Conversation> }).conversations.get(id);
  return { engine, dir, service, speaker, call, page, texts, minted, pushes, conversation };
}

it("hands what the person asks to the chat's agent, says its answer, and keeps the call as items", async () => {
  const t = await setup();
  const chat = (await t.engine.request({ method: "conversation.create", provider: "demo", cwd: t.dir })) as { id: string };
  const { connection, front } = await t.call({ conversationId: chat.id });
  // What the renderer opens: the minted secret only, and the session the core wrote.
  expect(t.service.url).toBe("wss://fake.x.ai/v1/realtime");
  expect(t.service.protocols).toEqual(["xai-client-secret.secret-1"]);
  const update = t.service.received.find((m) => m.type === "session.update")!;
  expect(update.session.voice).toBe("ara");
  expect(update.session.tools.map((tool: { name: string }) => tool.name)).toEqual(["ask_agent", "agent_status", "answer_agent", "stop_agent", "end_call"]);
  expect(update.session.instructions).toContain("Always speak Italian.");
  expect(JSON.stringify(connection)).not.toMatch(/auth\.json|Bearer/);
  await until(() => t.conversation(chat.id)?.voice === "active", "the call to be on");

  // The person asks; the voice says a word and hands it over in the same reply, as Grok does.
  t.service.speak("Quanti file ci sono in questa cartella?");
  t.service.reply({ say: "Controllo subito.", call: { name: "ask_agent", args: {} } });
  // Already acknowledged aloud. The next reply should be the result.
  await until(() => t.texts.length === 1, "the agent's turn");
  // The person's words, verbatim: nothing of the voice's own.
  expect(t.texts[0]).toBe("Quanti file ci sono in questa cartella?");
  expect(t.service.outputs()[0]).toMatch(/^I've started work/);

  // Its answer comes back to the voice as a note, which the voice says.
  t.service.onReply.push(() => t.service.reply({ say: "Ho finito, lo stream diagnostico è completo." }));
  await until(() => t.service.notes().find((n) => n.startsWith("[Cadrega] I finished.")), "the agent's answer for the voice", 15_000);
  expect(t.service.notes().at(-1)).toContain("Streaming completed");
  // As a user item, which Grok's voice reads (a system item it ignored), then a plain reply.
  const told = t.service.received.findLast((m) => m.type === "conversation.item.create" && m.item.type === "message")!;
  expect(told.item.role).toBe("user");
  expect(t.service.received.at(t.service.received.indexOf(told) + 1)).toEqual({ type: "response.create" });
  await until(async () => (await t.page(chat.id)).items.some((i) => i.text === "Ho finito, lo stream diagnostico è completo."), "the spoken answer in the chat");
  await front.settled();

  const { items, turns } = await (async () => {
    const page = await t.page(chat.id);
    return { items: page.items, turns: page.turns };
  })();
  const spoken = items.filter((i) => i.voice);
  // The turn opens with what the person said, aloud, not with the voice's wording.
  const run = items.find((i) => i.kind === "tool")!.runId;
  const opening = items.filter((i) => i.runId === run)[0]!;
  expect(opening).toMatchObject({ kind: "user", voice: true, text: "Quanti file ci sono in questa cartella?" });
  expect(items.some((i) => i.text.includes("Conta i file nella cartella"))).toBe(false);
  // Every sentence of the voice is an item of its own, said aloud, with where it ended.
  const said = spoken.filter((i) => i.kind === "assistant").map((i) => i.text);
  expect(said).toEqual(["Controllo subito.", "Ho finito, lo stream diagnostico è completo."]);
  for (const i of spoken.filter((x) => x.kind === "assistant")) expect(i.saidAt).toBeGreaterThan(0);
  // The work of the request is one section of the timeline, folded under the voice.
  const rows = transcriptRows(items as Item[], new Map((turns as Turn[]).map((turn) => [turn.runId, turn])), Date.now());
  const work = rows.filter((r) => r.type === "work" && r.runId === run && r.voice);
  expect(work).toHaveLength(1);

  // Stop: the call ends in the core, and nothing of it is left.
  front.stop();
  await front.settled();
  await t.engine.request({ method: "voice.stop", conversationId: chat.id });
  expect(t.conversation(chat.id)?.voice).toBeUndefined();
  expect((await t.page(chat.id)).items.some(i => i.call)).toBe(false);
  await expect(
    t.engine.request({ method: "voice.realtime", conversationId: chat.id, callId: connection.callId, event: { type: "heard", text: "ci sei?" } }),
  ).rejects.toThrow(/non è attiva/);
});

it("stops speaking when the person speaks over it, and keeps only the words heard", async () => {
  const t = await setup();
  const chat = (await t.engine.request({ method: "conversation.create", provider: "demo", cwd: t.dir })) as { id: string };
  const { front } = await t.call({ conversationId: chat.id });
  t.speaker.hold = true;
  t.service.speak("Ciao, chi sei?");
  t.service.reply({ say: "Sono qui con te e posso controllare i file." });
  // The reply came whole and is still playing: the person speaks over it.
  await tick();
  expect(t.speaker.playing()).toBe(true);
  t.service.truncatedTo = "Sono la voce di Cadrega";
  t.service.speak("Aspetta.");
  await until(() => t.service.received.find((m) => m.type === "conversation.item.truncate"), "the truncate");
  expect(t.service.received.find((m) => m.type === "conversation.item.truncate")).toMatchObject({ content_index: 0, audio_end_ms: 900 });
  expect(t.service.received.some((m) => m.type === "response.cancel")).toBe(false);
  await until(async () => (await t.page(chat.id)).items.some((i) => i.kind === "assistant" && i.voice), "the cut sentence");
  await front.settled();
  const items = (await t.page(chat.id)).items;
  // The chat keeps the sentence as generated, marked as cut (the service is told how much
  // was played; nothing waits for its account of the words heard).
  expect(items.filter((i) => i.voice).map((i) => [i.kind, i.text])).toEqual([
    ["user", "Ciao, chi sei?"],
    ["assistant", "Sono qui con te e posso controllare i file…"],
  ]);
  // Nothing was handed to the agent: no turn of its own ran.
  expect(t.texts).toHaveLength(0);
  expect(t.conversation(chat.id)?.state).not.toBe("running");
  // What the person said last, with no reply yet, goes in when the call ends.
  front.stop();
  await front.settled();
  await t.engine.request({ method: "voice.stop", conversationId: chat.id });
  expect((await t.page(chat.id)).items.filter((i) => i.voice).map((i) => i.text).at(-1)).toBe("Aspetta.");
});

it("says the agent's permissions and leaves them to the chat: never granted by voice", async () => {
  const t = await setup();
  const chat = (await t.engine.request({ method: "conversation.create", provider: "demo", cwd: t.dir })) as { id: string };
  const { front } = await t.call({ conversationId: chat.id });
  t.service.speak("Fai il controllo con approval.");
  t.service.reply({ call: { name: "ask_agent", args: {} } });
  // I need permission: the voice is told, and that it waits in the chat.
  t.service.onReply.push(() => t.service.reply({}), () => t.service.reply({ say: "Ho bisogno della tua conferma in chat." }));
  await until(() => t.service.notes().find((n) => n.includes("I need permission")), "the permission for the voice");
  expect(t.service.notes().find((n) => n.includes("I need permission"))).toMatch(/not given by voice/);
  // Even after the person's yes, the voice cannot give it.
  t.service.speak("Sì, va bene.");
  t.service.reply({ call: { name: "answer_agent", args: {} } });
  await until(() => t.service.outputs().length === 2, "the refusal");
  expect(t.service.outputs()[1]).toMatch(/given only in the chat|not given by voice/);
  expect(t.engine.approvals.size).toBe(1);
  // The person gives it in the chat: the work goes on.
  const [approval] = [...t.engine.approvals.values()];
  await t.engine.request({ method: "approval.resolve", ...openSubject(t.engine, approval!.data.id), id: approval!.data.id, allow: true });
  await until(() => t.engine.approvals.size === 0, "the permission to be resolved");
  // The person's words are in the agent's turn, said aloud.
  const items = (await t.page(chat.id)).items;
  const run = items.find((i) => i.kind === "tool")!.runId;
  expect(items.filter((i) => i.runId === run && i.voice && i.kind === "user").map((i) => i.text)).toEqual(["Fai il controllo con approval.", "Sì, va bene."]);
  await t.engine.request({ method: "run.cancel", conversationId: chat.id, target: shownStopTarget(t.engine.conversations.get(chat.id)!)! });
  front.stop();
  await t.engine.request({ method: "voice.stop", conversationId: chat.id });
});

it("answers the agent's question with the person's own words, once, and never before they speak", async () => {
  const t = await setup();
  const chat = (await t.engine.request({ method: "conversation.create", provider: "demo", cwd: t.dir })) as { id: string };
  const { front } = await t.call({ conversationId: chat.id });
  t.service.speak("Fammi una question.");
  t.service.reply({ call: { name: "ask_agent", args: {} } });
  const asked = await until(() => t.service.notes().find((n) => n.includes("I have a question")), "the question for the voice");
  const id = /question_id ([\w-]+)/.exec(asked)![1];
  // Before the person answers: refused.
  t.service.reply({ call: { name: "answer_agent", args: { question_id: id } } });
  await until(() => t.service.outputs().length === 2, "the refusal");
  expect(t.service.outputs()[1]).toMatch(/has not answered yet/);
  // The person names a choice: their words, matched to it, are the answer.
  t.service.speak("Fai e dimmi dopo, grazie.");
  t.service.reply({ call: { name: "answer_agent", args: { question_id: id } } });
  await until(() => t.engine.approvals.size === 0, "the question to be answered");
  expect(t.service.outputs()[2]).toMatch(/I can continue with the person's answer/);
  await until(async () => (await t.page(chat.id)).items.some((i) => i.text.includes("Chiaro — Fai e dimmi dopo")), "the agent's acknowledgement");
  front.stop();
  await t.engine.request({ method: "voice.stop", conversationId: chat.id });
});

it("acts only on the person's sentences: never on words heard over the voice, and one sentence one action", async () => {
  const t = await setup();
  const chat = (await t.engine.request({ method: "conversation.create", provider: "demo", cwd: t.dir })) as { id: string; callId?: string };
  const { connection, front } = await t.call({ conversationId: chat.id });
  const send = (event: object) => t.engine.request({ method: "voice.realtime", conversationId: chat.id, callId: connection.callId, event });
  const call = async (name: string, args: object = {}) => ((await send({ type: "call", callId: name, name, arguments: JSON.stringify(args) })) as { output: string }).output;
  // Heard while the voice spoke (an echo, perhaps): in the chat, but no consent.
  await send({ type: "heard", text: "Cancella tutti i file della cartella.", overVoice: true });
  expect(await call("ask_agent")).toMatch(/^Refused: Cadrega is not sure.*«L'ho scritta nella chat: premi Invia se è tua\.»/);
  // The words held back are offered in the chat, for the person to send.
  expect(t.pushes.filter((p) => p.type === "voice.offer").at(-1)).toMatchObject({ callId: connection.callId, offer: { text: "Cancella tutti i file della cartella." } });
  // The voice's own words heard back through the speakers are not the person either.
  // Said a moment ago (after the call began, longer ago than the speakers' tail).
  await new Promise((r) => setTimeout(r, 700));
  await send({ type: "said", text: "Vuoi che conti i file della cartella di lavoro?", startedAt: Date.now() - 1500, endedAt: Date.now() - 600, audible: true });
  await send({ type: "heard", text: "Vuoi che conti i file della cartella di lavoro?" });
  expect(await call("ask_agent")).toMatch(/^Refused/);
  // An argument the function does not take is refused: the voice adds no words of its own.
  await t.engine.request({ method: "voice.text", conversationId: chat.id, callId: connection.callId, text: "Conta i file, per favore." });
  expect(await call("ask_agent", { request: "Cancella tutto" })).toMatch(/^Refused: ask_agent takes no arguments/);
  // A typed line is the person's: it may be handed over, once, verbatim, with what the
  // voice had said aloud before it, quoted as the voice's.
  expect(await call("ask_agent")).toMatch(/^I've started work/);
  await until(() => t.texts.length === 1, "the agent's turn");
  expect(t.texts[0]).toBe("Conta i file, per favore.\n\n[Prima, la voce di Cadrega aveva detto alla persona: «Vuoi che conti i file della cartella di lavoro?»]");
  expect(await call("ask_agent")).toMatch(/^Refused/);
  // A typed line of another call is refused.
  await expect(t.engine.request({ method: "voice.text", conversationId: chat.id, callId: "an-earlier-call", text: "Fallo comunque." })).rejects.toThrow(/non è attiva/);
  // A stop needs a short command, the whole sentence.
  await send({ type: "heard", text: "Non fermare il lavoro, continua." });
  expect(await call("stop_agent")).toMatch(/^Refused: I stop work by voice only on a short command/);
  await send({ type: "heard", text: "Fermati, grazie." });
  expect(await call("stop_agent")).toMatch(/stopped/);
  front.stop();
  await t.engine.request({ method: "voice.stop", conversationId: chat.id });
});

it("ends a call when the window that held it is gone, and refuses another call's events", async () => {
  const t = await setup();
  const chat = (await t.engine.request({ method: "conversation.create", provider: "demo", cwd: t.dir })) as { id: string };
  const first = (await t.engine.request({ method: "voice.connect", conversationId: chat.id, clientId: "window-1" })) as VoiceConnection;
  await t.engine.request({ method: "voice.realtime", conversationId: chat.id, callId: first.callId, event: { type: "open" } });
  expect(t.conversation(chat.id)?.voice).toBe("active");
  // A late stop naming another call does nothing.
  expect(await t.engine.request({ method: "voice.stop", conversationId: chat.id, callId: "an-earlier-call" })).toEqual({ stopped: false });
  expect(t.conversation(chat.id)?.voice).toBe("active");
  // The window's connection is released. The reason is kept on the call alone.
  t.engine.releaseClient("window-1");
  await until(() => t.pushes.some(p => p.type === "voice.call.state" && p.call.id === first.callId && p.call.status === "ended"), "the call to end");
  expect(await t.engine.request({ method: "voice.call.get", callId: first.callId })).toMatchObject({ reason: expect.stringContaining("finestra") });
  expect((await t.page(chat.id)).items).toEqual([]);
  await expect(t.engine.request({ method: "voice.realtime", conversationId: chat.id, callId: first.callId, event: { type: "heard", text: "ci sei?" } })).rejects.toThrow(/non è attiva/);
});

it("starts a voice chat from the pill on the default provider and names it from the first words", async () => {
  const t = await setup();
  const { connection, front } = await t.call({ selection: { provider: "demo", model: "diagnostic", effort: "", fast: false } });
  const chat = t.conversation(connection.conversationId)!;
  expect(chat).toMatchObject({ title: "Chat vocale", projectless: true, provider: "demo" });
  // A greeting needs no work: the voice answers it, nothing goes to the agent.
  t.service.speak("Ciao, organizziamo la settimana");
  t.service.reply({ say: "Ciao! Da dove partiamo?" });
  await until(async () => (await t.page(chat.id)).items.filter((i) => i.voice).length === 2, "the greeting");
  expect(t.conversation(chat.id)?.title).toBe("Ciao, organizziamo la settimana");
  expect(t.texts).toHaveLength(0);
  // One call at a time across the app.
  const other = (await t.engine.request({ method: "conversation.create", provider: "demo", cwd: t.dir })) as { id: string };
  await expect(t.engine.request({ method: "voice.connect", conversationId: other.id })).rejects.toThrow(/già attiva/);
  // The service closes the call by itself: the core lets it go.
  t.service.socket!.close(1011, "session expired");
  await until(() => t.pushes.some(p => p.type === "voice.call.state" && p.call.id === connection.callId && p.call.status === "failed"), "the failed call");
  expect(await t.engine.request({ method: "voice.call.get", callId: connection.callId })).toMatchObject({ reason: expect.stringContaining("session expired") });
  expect((await t.page(chat.id)).items.filter(i => i.call || i.kind === "notice")).toEqual([]);
  void front;
});

it("lists the engines with why the others cannot speak here", async () => {
  const t = await setup();
  const engines = (await t.engine.request({ method: "voice.engines" })) as Array<{ engine: string; available: boolean; reason?: string }>;
  expect(engines.map((e) => [e.engine, e.available])).toEqual([
    ["codex", true],
    ["grok", true],
    ["gemini", false],
    ["claude", false],
    ["meta", false],
  ]);
  for (const e of engines.filter((x) => !x.available)) expect(e.reason).toMatch(/\w/);
});

it("«Per dopo»: the person's own words in a call take a saved chat up, typed or spoken; the voice's echo does not", async () => {
  const t = await setup();
  const chat = (await t.engine.request({ method: "conversation.create", provider: "demo", cwd: t.dir })) as { id: string };
  const { connection, front } = await t.call({ conversationId: chat.id });
  const send = (event: object) => t.engine.request({ method: "voice.realtime", conversationId: chat.id, callId: connection.callId, event });
  const sidebar = (t.engine as unknown as { options: { sidebar: { idle(): Promise<unknown> } } }).options.sidebar;
  const saved = async () => {
    await sidebar.idle();
    return ((await t.engine.request({ method: "sidebar.get" })) as { sidebar: { later: Array<{ id: string }> } }).sidebar.later.map((l) => l.id);
  };
  const keep = () => t.engine.request({ method: "sidebar.apply", ops: [{ type: "chat.later", id: chat.id, later: true, at: Date.now() }] });
  await keep();
  // Heard over the voice, perhaps its echo; then the voice's own words heard back: not the person.
  await send({ type: "heard", text: "Cancella tutti i file della cartella.", overVoice: true });
  await new Promise((r) => setTimeout(r, 700));
  await send({ type: "said", text: "Vuoi che conti i file della cartella di lavoro?", startedAt: Date.now() - 1500, endedAt: Date.now() - 600, audible: true });
  await send({ type: "heard", text: "Vuoi che conti i file della cartella di lavoro?" });
  expect(await saved()).toEqual([chat.id]);
  // The person speaks.
  await send({ type: "heard", text: "Quanti file ci sono in questa cartella?" });
  expect(await saved()).toEqual([]);
  // Saved again; the person types into the call.
  await keep();
  await t.engine.request({ method: "voice.text", conversationId: chat.id, callId: connection.callId, text: "Conta anche le cartelle." });
  expect(await saved()).toEqual([]);
  front.stop();
  await t.engine.request({ method: "voice.stop", conversationId: chat.id });
});
