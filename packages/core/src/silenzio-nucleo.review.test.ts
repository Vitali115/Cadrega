// GPT-6.2 Sol's reading of prestazioni/silenzio-nucleo at 31c0f032 (27 Nov 2026), review-tests/silenzio-nucleo.test.ts,
// copied next to the code as it was proved; only its import paths are rewritten for this folder.
import { afterEach, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Database } from "../../persistence/src/database";
import { ClaudeNormalizer } from "../../providers/src/claude-normalizer";
import { Client } from "../../client/src";
import { chat, cleanup, open, setup } from "./orchestra.harness";
import { CatalogHub } from "./catalog-stream";
import { Silence, SILENT_AFTER } from "./silence";
import { TurnEmitter } from "../../providers/src/types";
import type { Conversation, Push, Transport } from "../../contracts/src";
import { CATALOG_MAX_BYTES, catalogRow, catalogRowsBytes } from "../../contracts/src/catalog";

afterEach(() => vi.useRealTimers());

const record = (id: string, updatedAt = 1, overrides: Partial<Conversation> = {}) =>
  ({ id, title: id, cwd: "/desk", provider: "codex", model: "m", state: "running", runId: "r", updatedAt, ...overrides }) as Conversation;

function front(rows: Conversation[] = []) {
  let receive: (push: Push) => void = () => {};
  const client = new Client({
    request: async <T>() => ({ conversations: rows, approvals: [] }) as T,
    subscribe: (callback) => { receive = callback; return () => {}; },
  } satisfies Transport, () => {});
  client.conversations.set(rows);
  return {
    client,
    push: (push: Push) => { receive(push); client.drain(); },
  };
}

function directory(rows: Conversation[], silent: (id: string) => boolean) {
  const frames: any[] = [];
  const source = {
    conversations: new Map(rows.map((c) => [c.id, c])),
    approvals: () => [],
    arrangement: () => undefined,
    pulses: () => new Map(),
    silent,
  };
  const hub = new CatalogHub(source);
  const attach = () => hub.attach({
    send: (text) => frames.push(JSON.parse(text)),
    get backlog() { return 0; },
    beat() {},
    end() {},
    destroy() {},
  });
  attach();
  return { hub, frames, attach };
}

const push = (conversation: Conversation, seq = 5): Push => ({
  type: "events", events: [{ type: "conversation", conversation, seq }],
});

async function running() {
  const { engine, root, db, pushes } = await setup(async (c) => {
    emitter = new TurnEmitter(c);
    c.registerSteer?.(async () => ({ delivery: "provider" }));
    await new Promise<void>((done) => c.signal.addEventListener("abort", () => done(), { once: true }));
  });
  let emitter: TurnEmitter | undefined;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  const c = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: c.id, text: "go" });
  await vi.advanceTimersByTimeAsync(100);
  await engine.flush();
  expect(emitter).toBeDefined();
  return { engine, root, db, pushes, c, emitter: emitter! };
}

it("keeps a streaming run awake when the wall clock jumps forward just after a delta", async () => {
  const { c, emitter, engine, pushes } = await running();
  emitter.start("answer", "assistant", "Answer", "");
  await vi.advanceTimersByTimeAsync(SILENT_AFTER - 101);
  emitter.delta("answer", "first");
  const before = pushes.length;
  vi.setSystemTime(Date.now() + 60_000);
  await vi.advanceTimersByTimeAsync(1);
  expect(engine.runs.has(c.id)).toBe(true);
  const marks = pushes.slice(before).flatMap((p) => p.type === "events" ? p.events : [])
    .filter((event) => event.type === "conversation" && event.conversation.id === c.id && event.conversation.silent);
  expect(marks).toHaveLength(0);
});

it("delivers same-sequence transitions and keeps an in-flight bootstrap from undoing wake-up", async () => {
  const c = record("c");
  const { client, push: receive } = front([{ ...c, silent: true }]);
  try {
    receive(push({ ...c, silent: true }));
    expect(client.conversations.get()[0]?.silent).toBe(true);
    const stale = client.refresh();
    receive(push(c));
    await stale;
    expect(client.conversations.get()[0]?.silent).toBeUndefined();
  } finally { client.dispose(); }
});

it("sends a single catalog update when many deadlines coincide", () => {
  vi.useFakeTimers();
  const rows = Array.from({ length: 128 }, (_, i) => record("c-" + i, i));
  let silence: Silence;
  const { hub, frames } = directory(rows, (id) => silence?.is(id, "r") ?? false);
  silence = new Silence((id) => hub.push(push({ ...rows.find((c) => c.id === id)!, silent: true })));
  try {
    for (const c of rows) silence.opened(c.id, "r");
    vi.advanceTimersByTime(SILENT_AFTER);
    const deltas = frames.filter((f) => f.type === "catalog.rows");
    expect(deltas.flatMap((f) => f.upsert)).toHaveLength(rows.length);
    expect(deltas).toHaveLength(1);
  } finally { silence.close(); }
});

it("does not evict another Computer's chat when a more recent turn falls silent", () => {
  const deadline = record("recent", 2, { cwd: "/" + "é".repeat(1000) });
  const bulky = (i: number) => record("c-" + i, 1, { cwd: "/" + "é".repeat(1000) });
  const facts = { waiting: false, archived: false, pinned: false, hidden: false };
  const all = [deadline];
  const taken = (c: Conversation) => catalogRow(c, facts)!;
  const size = Buffer.byteLength(JSON.stringify(taken(bulky(1)))) + 1;
  const current = catalogRowsBytes(all.map(taken));
  const count = Math.floor((CATALOG_MAX_BYTES - current - 2000) / size);
  for (let i = 0; i < count; i++) all.push(bulky(i));
  while (catalogRowsBytes([...all, bulky(all.length)].map(taken)) < CATALOG_MAX_BYTES - 990) all.push(bulky(all.length));
  const last = record("tail", 0);
  const blank = catalogRowsBytes([...all, last].map(taken));
  const remainder = CATALOG_MAX_BYTES - blank;
  expect(remainder).toBeGreaterThan(0);
  expect(remainder).toBeLessThan(2030);
  last.cwd += "é".repeat(Math.floor(remainder / 2));
  all.push(last);
  const present = catalogRowsBytes(all.map(taken));
  expect(CATALOG_MAX_BYTES - present).toBeLessThan(2);
  let quiet = false;
  const { hub, frames } = directory(all, (id) => quiet && id === deadline.id);
  expect(frames[0].rows.at(-1).id).toBe(last.id);
  quiet = true;
  hub.push(push({ ...deadline, silent: true }));
  expect(frames.at(-1).upsert.find((r: any) => r.id === deadline.id)?.silent).toBe(true);
  expect(frames.at(-1).remove).toEqual([]);
});

it("keeps the SQLite archive and transcript byte-identical across a quiet mark", async () => {
  const { c, emitter, db, root, engine, pushes } = await running();
  emitter.start("answer", "assistant", "Answer", "First");
  await vi.advanceTimersByTimeAsync(40);
  await engine.flush();
  const raw = new DatabaseSync(join(root, "test.sqlite"), { readOnly: true });
  try {
    const dataVersion = () => raw.prepare("PRAGMA data_version").get();
    const before = dataVersion();
    const stored = db.conversation(c.id);
    const history = db.history(c.id, "stats");
    await vi.advanceTimersByTimeAsync(SILENT_AFTER);
    const snapshot = (await engine.request({ method: "bootstrap" })) as { conversations: Conversation[] };
    expect(snapshot.conversations.find((x) => x.id === c.id)?.silent).toBe(true);
    expect(dataVersion()).toEqual(before);
    expect(db.conversation(c.id)).toEqual(stored);
    expect(db.history(c.id, "stats")).toEqual(history);
    const afterMark = pushes.length;
    emitter.delta("answer", " again");
    expect(pushes.slice(afterMark).flatMap((p) => p.type === "events" ? p.events : []).map((e) => e.type)).toEqual(["conversation"]);
    expect(dataVersion()).toEqual(before);
    expect(db.conversation(c.id)).toEqual(stored);
    await engine.flush();
    expect(db.conversation(c.id)).not.toHaveProperty("silent");
  } finally { raw.close(); }
});

it("a recovered question from an earlier run can coexist with a new streaming turn", async () => {
  let ask!: () => void;
  const asked = new Promise<void>((resolve) => (ask = resolve));
  const first = await setup(async (c) => {
    new TurnEmitter(c).session("native-question-session");
    const pending = c.approve({
      title: "Choose", detail: "Native AskUserQuestion",
      questions: [{ id: "q", question: "Which files?", options: ["A", "B"], multiSelect: true }],
    });
    ask();
    await pending;
  });
  const c = await chat(first.engine, first.root, "claude");
  await first.engine.request({ method: "run.start", conversationId: c.id, text: "Ask me" });
  await asked;
  await first.engine.flush();
  expect(first.db.questions()).toHaveLength(1);

  const root = await mkdtemp(join(tmpdir(), "silence-restart-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const copy = new Database(join(root, "test.sqlite"));
  copy.append(first.db.journal(c.id));
  copy.close();
  let speaking!: () => void;
  const spoke = new Promise<void>((resolve) => (speaking = resolve));
  const second = await open(root, async (pc) => {
    const e = new TurnEmitter(pc);
    e.start("answer", "assistant", "Answer", "I am working");
    speaking();
    await new Promise<void>((done) => pc.signal.addEventListener("abort", () => done(), { once: true }));
  }, first.settings);
  cleanup.push(async () => { await second.engine.close(); second.db.close(); });
  const { engine } = second;
  const started = await engine.request({ method: "run.start", conversationId: c.id, text: "Do something else" }) as { runId: string };
  await spoke;
  await engine.flush();
  const b = await engine.request({ method: "bootstrap" }) as import("../../contracts/src").Bootstrap;
  expect(b.conversations.find((v) => v.id === c.id)).toMatchObject({ state: "running", runId: started.runId });
  expect(b.approvals.filter((a) => a.conversationId === c.id && a.runId !== started.runId)).toMatchObject([{ recovery: "new_turn" }]);
});

it("ignores an outbox draft, wakes for a steer, and stops and starts again without keeping the flag", async () => {
  const { c, engine, pushes, db } = await running();
  const flags = () => pushes.flatMap((p) => p.type === "events" ? p.events : [])
    .flatMap((e) => e.type === "conversation" && e.conversation.id === c.id ? [e.conversation] : []);
  await vi.advanceTimersByTimeAsync(SILENT_AFTER);
  expect(flags().at(-1)).toMatchObject({ silent: true });
  const id = crypto.randomUUID();
  const before = flags().length;
  const queued = await engine.request({
    method: "queue.add", id, conversationId: c.id, text: "Quick clarification",
    selection: { provider: "codex", model: "", effort: "", fast: false },
  }) as { revision: number };
  expect(flags()).toHaveLength(before);
  await engine.request({ method: "queue.send", conversationId: c.id, id, revision: queued.revision, mode: "steer" });
  expect(flags().at(-1)?.silent).toBeUndefined();
  const steered = db.page(c.id, undefined, 20).items.find((row) => row.title === "Steer");
  expect(steered).toMatchObject({ text: "Quick clarification", userInput: { queueId: id, delivery: "provider" } });
  await vi.advanceTimersByTimeAsync(SILENT_AFTER);
  const run = engine.runs.get(c.id)!;
  expect(flags().at(-1)).toMatchObject({ silent: true, runId: run.id });
  expect(await engine.request({ method: "run.cancel", conversationId: c.id, target: { kind: "run", runId: run.id } })).toMatchObject({ stop: "requested" });
  await run.done;
  expect(flags().at(-1)).toMatchObject({ runId: null, state: "interrupted" });
  expect(flags().at(-1)).not.toHaveProperty("silent");
  expect(db.conversation(c.id)).not.toHaveProperty("silent");
  const again = await engine.request({ method: "run.start", conversationId: c.id, text: "Start again" }) as { runId: string };
  expect(again.runId).not.toBe(run.id);
  expect(flags().at(-1)).toMatchObject({ runId: again.runId, state: "running" });
  expect(flags().at(-1)).not.toHaveProperty("silent");
});

it("clears the remaining silence timer after a real append rejection with an open run", async () => {
  const { c, engine, emitter, pushes, db, root } = await running();
  cleanup.pop();
  cleanup.push(async () => {
    await engine.close().catch(() => {});
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  const silence = (engine as unknown as { silence: Silence }).silence;
  expect(silence.armed).toBe(true);
  expect(silence.size).toBe(1);
  const append = vi.spyOn(engine.storage, "append").mockRejectedValueOnce(new Error("storage unavailable"));
  try {
    emitter.start("answer", "assistant", "Answer", "First");
    const runDone = engine.runs.get(c.id)!.done.catch(() => {});
    const error = await engine.flush().catch((reason: Error) => reason);
    expect(error).toMatchObject({ message: "storage unavailable" });
    await runDone;
    expect(silence.armed).toBe(false);
    expect(silence.size).toBe(0);
    expect(pushes).toContainEqual({ type: "reset", error: "storage unavailable" });
    const from = pushes.length;
    await vi.advanceTimersByTimeAsync(SILENT_AFTER * 2);
    expect(pushes.slice(from).flatMap((p) => p.type === "events" ? p.events : [])
      .some((e) => e.type === "conversation" && e.conversation.id === c.id)).toBe(false);
  } finally { append.mockRestore(); }
});

it("does not flicker silent when a streaming delta arrives one millisecond before the deadline", async () => {
  const { c, emitter, pushes } = await running();
  emitter.start("answer", "assistant", "Answer", "");
  await vi.advanceTimersByTimeAsync(SILENT_AFTER - 1);
  emitter.delta("answer", "first");
  await vi.advanceTimersByTimeAsync(1);
  expect(pushes.flatMap((p) => p.type === "events" ? p.events : [])
    .some((e) => e.type === "conversation" && e.conversation.id === c.id && e.conversation.silent)).toBe(false);
});

it("exports the live flag in a reconnect baseline and clears it in the next delta with the same row identity", () => {
  const c = record("c", 12, { outcome: 4, seen: 1 });
  let quiet = false;
  const { hub, frames, attach } = directory([c], () => quiet);
  quiet = true;
  hub.push(push({ ...c, silent: true }));
  expect(frames.at(-1)).toMatchObject({ type: "catalog.rows", upsert: [{ id: c.id, runId: "r", silent: true, outcome: 4, seen: 1 }], remove: [], total: 1 });
  attach();
  expect(frames.at(-1)).toMatchObject({ type: "catalog", rows: [{ id: c.id, silent: true }], total: 1 });
  quiet = false;
  hub.push(push(c));
  expect(frames.at(-1)).toMatchObject({ type: "catalog.rows", upsert: [{ id: c.id, runId: "r", outcome: 4, seen: 1 }], remove: [], total: 1 });
  expect(frames.at(-1).upsert[0]).not.toHaveProperty("silent");
  attach();
  expect(frames.at(-1).rows[0]).not.toHaveProperty("silent");
});

it("the single real silence timer does not keep Node alive", () => {
  const silence = new Silence(() => {});
  try {
    silence.opened("a", "r1");
    const timer = (silence as unknown as { timer: NodeJS.Timeout }).timer;
    for (let i = 0; i < 100; i++) silence.opened("c-" + i, "r");
    expect((silence as unknown as { timer: NodeJS.Timeout }).timer).toBe(timer);
    expect(timer.hasRef()).toBe(false);
  } finally { silence.close(); }
});

it("keeps normalized Claude heartbeat events in SQLite and wakes on a sub-agent lane's actual output", async () => {
  const { db, engine, emitter, c, pushes } = await running();
  const n = new ClaudeNormalizer(emitter);
  n.accept({ type: "assistant", uuid: "u1", message: { id: "m1", content: [{
    type: "tool_use", id: "toolu_agent", name: "Agent", input: { description: "Ricerca", prompt: "cerca" },
  }] } } as never);
  await engine.flush();
  await vi.advanceTimersByTimeAsync(SILENT_AFTER);
  const start = pushes.length;
  n.accept({
    type: "tool_progress", uuid: "p", tool_use_id: "toolu_agent-heartbeat-0", parent_tool_use_id: "toolu_agent",
    tool_name: "Agent", elapsed_time_seconds: 30, heartbeat: true,
  } as never);
  await engine.flush();
  const live = () => pushes.slice(start).flatMap((p) => p.type === "events" ? p.events : []);
  expect(live().some((e) => e.type === "conversation")).toBe(false);
  expect(live().find((e) => e.type === "item.update")).toMatchObject({ patch: { activity: { elapsedMs: 30_000 } } });
  const saved = db.journal(c.id);
  expect(saved.find((e) => e.type === "item.update" && e.patch.activity?.elapsedMs === 30_000)).toBeDefined();
  expect(saved.every((e) => !("beat" in e))).toBe(true);
  const beforeText = live().length;
  n.accept({
    type: "assistant", uuid: "u2", parent_tool_use_id: "toolu_agent",
    message: { id: "agent-message", content: [{ type: "text", text: "I found it" }] },
  } as never);
  await engine.flush();
  const output = live().slice(beforeText);
  expect(output[0]).toMatchObject({ type: "conversation", conversation: { id: c.id } });
  expect(output[0]).not.toHaveProperty("conversation.silent");
  const lane = output.find((e) => e.type === "item.start");
  expect(lane?.context?.scope).toBeTruthy();
  expect(lane?.context?.scope).not.toBe("root");
  expect(lane).toMatchObject({ item: { kind: "assistant" } });
});
