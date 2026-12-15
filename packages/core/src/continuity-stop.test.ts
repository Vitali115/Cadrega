// Wire 4, Stop and an approval with their subject (the stage 3 design, «Contratto 4»: `run.cancel`
// with its target, `approval.resolve` with its chat and run). The object is resolved right after the
// chat is found and before any effect; the cancellation gets the object it captured; nothing of
// another run, admission, turn or chat is touched. Synthetic adapters only.
import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { ONCE_OPTIONS, type Conversation, type QueuedMessage } from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter, type ResolvedAttachment } from "../../providers/src/types";

const fixture = JSON.parse(readFileSync(new URL("../../contracts/src/fixtures/continuity.json", import.meta.url), "utf8")) as {
  cases: Array<{ name: string; request: Record<string, unknown>; answer?: Record<string, unknown>; refusal?: string }>;
};
const answerOf = (name: string) => fixture.cases.find((c) => c.name === name)!.answer;
const refusalOf = (name: string) => fixture.cases.find((c) => c.name === name)!.refusal;
/** The code of a refusal, or what else the request did. */
const refusal = (promise: Promise<unknown>) => promise.then(() => "admitted", (error: { name?: string; code?: string }) => (error?.name === "SubjectRefusal" ? error.code : `other: ${String(error)}`));

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { vi.restoreAllMocks(); for (const close of cleanup.splice(0).reverse()) await close(); });
const root = process.cwd();
const METHODS = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation"] as const;
const selection = { provider: "codex" as const, model: "", effort: "", fast: false };
function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { open, wait };
}

async function core(adapter: Adapter, attachments?: (ids: string[]) => Promise<ResolvedAttachment[]>) {
  const db = new Database(":memory:");
  const storage = Object.fromEntries(METHODS.map((m) => [m, async (...a: unknown[]) => (db[m] as (...x: unknown[]) => unknown).apply(db, a)])) as AsyncPersistence;
  const engine = new Engine(storage, { codex: adapter }, { defaultCwd: root, history: () => ({ instruction: "", env: {}, revoke() {} }), ...(attachments ? { attachments } : {}) });
  await engine.init();
  cleanup.push(async () => { await engine.close().catch(() => {}); db.close(); });
  const chat = (await engine.request({ method: "conversation.create", cwd: root, provider: "codex" })) as Conversation;
  const other = (await engine.request({ method: "conversation.create", cwd: root, provider: "codex" })) as Conversation;
  const personStopped = vi.spyOn((engine as unknown as { orchestra: { personStopped(id: string): void } }).orchestra, "personStopped");
  return { engine, db, chat, other, personStopped };
}
/** An adapter that holds its turn until released or aborted, and says which it was. */
function holding() {
  const runs: Array<{ conversationId: string; aborted: boolean; release(): void }> = [];
  const adapter: Adapter = async (ctx) => {
    const g = gate();
    const entry = { conversationId: ctx.conversationId, aborted: false, release: g.open };
    runs.push(entry);
    ctx.signal.addEventListener("abort", () => { entry.aborted = true; g.open(); }, { once: true });
    await g.wait;
  };
  return { adapter, runs };
}
const stop = (e: Engine, conversationId: string, target: Record<string, unknown>) => e.request({ method: "run.cancel", conversationId, target });

it("a run: «arresto richiesto», then «già in arresto»; another run's id, or another chat's, is «non più in corso» and touches nothing", async () => {
  const { adapter, runs } = holding();
  const { engine, chat, other, personStopped } = await core(adapter);
  const a = (await engine.request({ method: "run.start", conversationId: chat.id, text: "A" })) as { runId: string };
  const b = (await engine.request({ method: "run.start", conversationId: other.id, text: "B" })) as { runId: string };
  await vi.waitFor(() => expect(runs).toHaveLength(2));
  // B's run named in A's chat: nothing.
  expect(await stop(engine, chat.id, { kind: "run", runId: b.runId })).toEqual(answerOf("stop.run_other_chat"));
  expect(runs.map((r) => r.aborted)).toEqual([false, false]);
  expect(personStopped).not.toHaveBeenCalled();
  expect(await stop(engine, chat.id, { kind: "run", runId: a.runId })).toEqual(answerOf("stop.run"));
  expect(await stop(engine, chat.id, { kind: "run", runId: a.runId })).toEqual(answerOf("stop.run_already"));
  expect(runs.map((r) => r.aborted)).toEqual([true, false]);
  expect(personStopped).toHaveBeenCalledTimes(1);
  await engine.runs.get(chat.id)?.done;
  expect(await stop(engine, chat.id, { kind: "run", runId: a.runId })).toEqual(answerOf("stop.run_gone"));
  runs[1]!.release();
});

it("an admission of a row at its sending revision; the Stop of the first admission never stops the second of the same row", async () => {
  // The row carries an attachment: its admission waits on the attachments, held here.
  const held = { gate: gate(), entered: gate(), hold: false };
  const calls: string[] = [];
  const attachments = async (ids: string[]) => {
    if (held.hold) { held.entered.open(); await held.gate.wait; }
    return ids.map((id) => ({ id, name: "a.txt", type: "text/plain", size: 1, path: `${root}/a.txt` }) as ResolvedAttachment);
  };
  const { engine, chat, db } = await core(async (ctx) => { calls.push(ctx.conversationId); new TurnEmitter(ctx).start("x", "assistant", "ok", "ok"); }, attachments);
  const id = crypto.randomUUID();
  const row = (await engine.request({ method: "queue.add", conversationId: chat.id, id, text: "Q", attachments: [crypto.randomUUID()], selection })) as QueuedMessage;
  held.hold = true;
  const first = engine.request({ method: "queue.send", conversationId: chat.id, id, revision: row.revision, mode: "next_turn" }) as Promise<QueuedMessage>;
  await held.entered.wait;
  expect(db.outbox(id)[0]).toMatchObject({ state: "sending", sendingRevision: 2 });
  expect(await stop(engine, chat.id, { kind: "admission", queueId: id, sendingRevision: 2 })).toEqual(answerOf("stop.admission"));
  expect(await stop(engine, chat.id, { kind: "admission", queueId: id, sendingRevision: 2 })).toEqual({ cancelled: true, stop: "already" });
  held.gate.open();
  const back = await first;
  expect(back).toMatchObject({ state: "queued", sendingRevision: 2 });
  expect(calls).toEqual([]);
  // The second admission of the same row, at its own sending revision, held as the first was.
  held.gate = gate();
  held.entered = gate();
  const second = engine.request({ method: "queue.send", conversationId: chat.id, id, revision: back.revision, mode: "next_turn" }) as Promise<QueuedMessage>;
  await held.entered.wait;
  expect(db.outbox(id)[0]).toMatchObject({ state: "sending", sendingRevision: 4 });
  // The first admission's Stop, arriving late: «non più in corso».
  expect(await stop(engine, chat.id, { kind: "admission", queueId: id, sendingRevision: 2 })).toEqual(answerOf("stop.admission_other_revision"));
  held.gate.open();
  expect(await second).toMatchObject({ state: "sent", sendingRevision: 4 });
  await engine.runs.get(chat.id)?.done;
  await engine.flush();
  expect(calls).toEqual([chat.id]);
  expect(db.turns(chat.id).map((t) => t.inputQueueId)).toEqual([id]);
});

it("an admission's Stop reaches the run that admission opened, and only it", async () => {
  const { adapter, runs } = holding();
  const { engine, chat } = await core(adapter);
  const id = crypto.randomUUID();
  const row = (await engine.request({ method: "queue.add", conversationId: chat.id, id, text: "Q", attachments: [], selection })) as QueuedMessage;
  const sent = (await engine.request({ method: "queue.send", conversationId: chat.id, id, revision: row.revision, mode: "next_turn" })) as QueuedMessage;
  await vi.waitFor(() => expect(runs).toHaveLength(1));
  expect(await stop(engine, chat.id, { kind: "admission", queueId: id, sendingRevision: sent.sendingRevision! + 2 })).toEqual({ cancelled: false, stop: "gone" });
  expect(runs[0]!.aborted).toBe(false);
  expect(await stop(engine, chat.id, { kind: "admission", queueId: id, sendingRevision: sent.sendingRevision! })).toEqual({ cancelled: true, stop: "requested" });
  expect(runs[0]!.aborted).toBe(true);
});

it("residual work: the turn's own when provable, «non disponibile» when the session holds more, «non più in corso» when it ended", async () => {
  const runtime = { key: "", live: 1, liveTasks() { return this.live; }, stopTask: async () => {}, close: vi.fn(async () => {}), onContinuation: undefined as (() => void) | undefined, onExit: undefined as ((e?: Error) => void) | undefined };
  const { engine, chat, personStopped } = await core(async (ctx) => {
    new TurnEmitter(ctx).start("x", "assistant", "ok", "ok");
    ctx.keepRuntime?.(runtime as never);
  });
  const started = (await engine.request({ method: "run.start", conversationId: chat.id, text: "spawn" })) as { turnId: string };
  await engine.runs.get(chat.id)?.done;
  await engine.flush();
  const shown = engine.conversations.get(chat.id)!;
  expect(shown.backgroundTurnId).toBe(started.turnId);
  const kept = (engine as unknown as { runtimes: Map<string, { turnId?: string; taken?: boolean }> }).runtimes.get(chat.id)!;
  // Another turn's id: nothing.
  expect(await stop(engine, chat.id, { kind: "background", turnId: crypto.randomUUID() })).toEqual({ cancelled: false, stop: "gone" });
  // The session holding work of two turns, or taken by a turn: only a whole stop would reach it.
  kept.turnId = undefined;
  expect(await stop(engine, chat.id, { kind: "background", turnId: started.turnId })).toEqual(answerOf("stop.background_mixed"));
  kept.turnId = started.turnId;
  kept.taken = true;
  expect(await stop(engine, chat.id, { kind: "background", turnId: started.turnId })).toEqual(answerOf("stop.background_mixed"));
  kept.taken = false;
  expect(runtime.close).not.toHaveBeenCalled();
  expect(personStopped).not.toHaveBeenCalled();
  expect(await stop(engine, chat.id, { kind: "background", turnId: started.turnId })).toEqual(answerOf("stop.background"));
  expect(runtime.close).toHaveBeenCalledTimes(1);
  await engine.flush();
  expect(engine.conversations.get(chat.id)!.backgroundTurnId).toBeUndefined();
  expect(await stop(engine, chat.id, { kind: "background", turnId: started.turnId })).toEqual(answerOf("stop.background_gone"));
});

it("approval.resolve: chat and run compared before anything is decided; option, gone", async () => {
  const ready = gate();
  let answered: unknown;
  const { engine, chat, other } = await core(async (ctx) => {
    const pending = ctx.approve({ title: "Read", detail: "/etc/hosts", options: [...ONCE_OPTIONS] });
    ready.open();
    answered = await pending;
  });
  const { runId } = (await engine.request({ method: "run.start", conversationId: chat.id, text: "go" })) as { runId: string };
  await ready.wait;
  const id = [...engine.approvals.keys()][0]!;
  const ask = (extra: Record<string, unknown>) => engine.request({ method: "approval.resolve", conversationId: chat.id, runId, id, allow: true, optionId: "once", ...extra });
  const code = (p: Promise<unknown>) => p.then(() => "answered", (e: { code?: string }) => e.code ?? String(e));
  expect(await code(ask({ conversationId: other.id }))).toBe(refusalOf("approval.wrong_chat"));
  expect(await code(ask({ runId: crypto.randomUUID() }))).toBe(refusalOf("approval.wrong_run"));
  expect(await code(ask({ optionId: "forever" }))).toBe(refusalOf("approval.option"));
  // None of those touched the request: it is still open, and not being resolved.
  expect((engine.approvals.get(id) as { resolving?: boolean }).resolving).toBeFalsy();
  expect(answered).toBeUndefined();
  expect(await ask({})).toMatchObject(answerOf("approval.ok")!);
  expect(await code(ask({ allow: false, optionId: undefined }))).toBe(refusalOf("approval.gone"));
  await engine.runs.get(chat.id)?.done;
  expect(answered).toMatchObject({ allow: true });
});

it("«Ferma le chat avviate» (orchestra.stopStarted): what the named chat started, never another chat's, never the chat itself; the turn drawn, refused once the chat has moved on", async () => {
  const db = new Database(":memory:");
  const base = { title: "Work", cwd: root, provider: "codex", model: "", state: "idle", runId: null, updatedAt: 1 };
  db.append([
    { type: "conversation", conversation: { ...base, id: "a" } as Conversation },
    { type: "conversation", conversation: { ...base, id: "a-child", orchestra: { parent: "a", root: "a", depth: 1, key: "k1", context: "prompt" } } as unknown as Conversation },
    { type: "conversation", conversation: { ...base, id: "b" } as Conversation },
    { type: "conversation", conversation: { ...base, id: "b-child", orchestra: { parent: "b", root: "b", depth: 1, key: "k2", context: "prompt" } } as unknown as Conversation },
  ]);
  const storage = Object.fromEntries(METHODS.map((m) => [m, async (...a: unknown[]) => (db[m] as (...x: unknown[]) => unknown).apply(db, a)])) as AsyncPersistence;
  const { adapter, runs } = holding();
  const engine = new Engine(storage, { codex: adapter }, { defaultCwd: root, history: () => ({ instruction: "", env: {}, revoke() {} }) });
  await engine.init();
  cleanup.push(async () => { for (const r of runs) r.release(); await engine.close().catch(() => {}); db.close(); });
  const pushed: Conversation[] = [];
  engine.listeners.add((push) => { if (push.type === "events") for (const e of push.events) if (e.type === "conversation" && e.conversation.id === "a") pushed.push(e.conversation); });
  const drawn = async () => ((await engine.request({ method: "bootstrap" })) as { conversations: Conversation[] }).conversations.find((c) => c.id === "a")!;
  // A chat without a turn publishes none, and a press on it is refused.
  expect(await drawn()).not.toHaveProperty("lastTurnId");
  // «a» runs a turn of its own, which ends: its last turn, as every window is told it.
  await engine.request({ method: "run.start", conversationId: "a", text: "first" });
  await vi.waitFor(() => expect(runs).toHaveLength(1));
  runs[0]!.release();
  await vi.waitFor(() => expect(engine.runs.has("a")).toBe(false));
  await engine.flush();
  const turn = db.turns("a").at(-1)!.id;
  expect([(await drawn()).lastTurnId, pushed.at(-1)?.lastTurnId]).toEqual([turn, turn]);
  // Published, never stored: the journal's record and the record held here have none.
  expect([db.conversation("a"), engine.conversations.get("a")]).toEqual([expect.not.objectContaining({ lastTurnId: expect.anything() }), expect.not.objectContaining({ lastTurnId: expect.anything() })]);
  for (const id of ["a-child", "b-child"]) await engine.request({ method: "run.start", conversationId: id, text: "work" });
  await vi.waitFor(() => expect(runs).toHaveLength(3));
  // A starter that another agent started itself: its own nature never makes it part of the stop.
  engine.conversations.set("a", { ...engine.conversations.get("a")!, orchestra: { parent: "b", root: "b", depth: 1, key: "k0", context: "prompt" } } as unknown as Conversation);
  const marked = vi.spyOn((engine as unknown as { orchestra: { personStopped(id: string): void } }).orchestra, "personStopped");
  // A press drawn on another turn (the chat moved on since): refused, nothing stopped, nothing marked.
  expect(await refusal(engine.request({ method: "orchestra.stopStarted", conversationId: "a", turnId: "a-turn-of-before" }))).toBe(refusalOf("stopStarted.newer_turn"));
  expect([marked.mock.calls.length, runs.filter((r) => r.aborted).length]).toEqual([0, 0]);
  const answer = (await engine.request({ method: "orchestra.stopStarted", conversationId: "a", turnId: turn })) as { stopped: string[] };
  expect(answer.stopped).toEqual(["a-child"]);
  // The base's press marked the chat whose Stop the person pressed: so does this one.
  expect(marked.mock.calls.map(([id]) => id)).toEqual(["a"]);
  await vi.waitFor(() => expect(runs.find((r) => r.conversationId === "a-child")!.aborted).toBe(true));
  // Another chat's started chat: untouched.
  expect(runs.filter((r) => r.conversationId === "b-child").map((r) => r.aborted)).toEqual([false]);
  // The chat at work again: a press drawn while it was idle, or naming its new turn, is refused.
  await engine.request({ method: "run.start", conversationId: "a", text: "again" });
  await vi.waitFor(() => expect(runs).toHaveLength(4));
  const now = db.turns("a").at(-1)!.id;
  for (const turnId of [turn, now]) expect(await refusal(engine.request({ method: "orchestra.stopStarted", conversationId: "a", turnId }))).toBe(refusalOf("stopStarted.active_run"));
  expect([marked.mock.calls.length, runs[3]!.aborted]).toEqual([1, false]);
});
