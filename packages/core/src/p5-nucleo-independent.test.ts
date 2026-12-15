import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { mkdtemp, mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { backup, DatabaseSync } from "node:sqlite";
import { shownStopTarget, type Conversation, type Event, type QueuedMessage } from "@cadrega/contracts";
import { Engine } from "./engine";
import { chatMovedOn, composerStop, STOP_CHANGED, stopAnswerLine } from "../../../apps/renderer/src/stopSubject";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter, type ResolvedAttachment } from "../../providers/src/types";

type BeforeAppend = (batch: Event[]) => void | Promise<void>;
// Adapted (D2): a launch asks the storage whether its archive binds launches (`launchIndexed`).
const methods = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation", "launchIndexed"] as const;
const selection = { provider: "codex", model: "", effort: "", fast: false };
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});

function barrier() {
  let release!: () => void;
  const entered = new Promise<void>((resolve) => { release = resolve; });
  return { entered, release };
}

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), "p5-nucleo-independent-"));
  const cwd = join(root, "project");
  await mkdir(cwd);
  cleanup.push(() => rm(root, { force: true, recursive: true }));
  return { root, cwd, path: join(root, "archive.sqlite") };
}

function open(path = ":memory:") {
  const db = new Database(path);
  cleanup.push(async () => { db.close(); });
  return db;
}

async function newCore(db: Database, cwd: string, adapter: Adapter = async () => {}, beforeAppend?: BeforeAppend, attachments?: (ids: string[]) => Promise<ResolvedAttachment[]>, afterAppend?: BeforeAppend) {
  const storage = Object.fromEntries(methods.map((key) => [key, async (...args: unknown[]) => {
    if (key === "append") await beforeAppend?.(args[0] as Event[]);
    const result = (db[key] as (...args: unknown[]) => unknown).apply(db, args);
    if (key === "append") await afterAppend?.(args[0] as Event[]);
    return result;
  }])) as AsyncPersistence;
  const e = new Engine(storage, { codex: adapter }, {
    defaultCwd: cwd,
    attachments,
    history: () => ({ instruction: "", env: {}, revoke() {} }),
  });
  await e.init();
  cleanup.push(() => e.close().catch(() => {}));
  return e;
}

const launch = (cwd: string) => ({ method: "conversation.create", cwd, launchId: randomUUID(), provider: "codex", selection });
const first = (id: string, text: string) => ({ method: "queue.add", conversationId: id, id: randomUUID(), text, selection });
const send = (row: QueuedMessage) => ({ method: "queue.send", conversationId: row.conversationId, id: row.id, revision: row.revision, mode: "next_turn" });
const asChat = (e: Engine, cmd: object) => e.request(cmd) as Promise<Conversation>;
const asRow = (e: Engine, cmd: object) => e.request(cmd) as Promise<QueuedMessage>;
const userItems = (db: Database, id: string) => db.page(id).items.filter((item) => item.kind === "user");

it("RED first Return cannot recover as sent without its durable user item", async () => {
  const { cwd, path } = await workspace();
  const attempt = launch(cwd);
  const interrupted = open(path);
  let calls = 0, cut = false;
  const adapter: Adapter = async () => { calls++; };
  const beforeAppend: BeforeAppend = (batch) => {
    if (batch.some((event) => event.type === "item.start" && event.item.userInput?.delivery === "new_turn")) {
      cut = true;
      throw new Error("Synthetic power cut before the user item batch");
    }
  };
  const e = await newCore(interrupted, cwd, adapter, beforeAppend);
  const chat = await asChat(e, attempt);
  // 75,000 characters is a valid message. In UTF-8 its event will exceed the 128 kB batch threshold.
  const add = first(chat.id, "è".repeat(75_000));
  const queued = await asRow(e, add);
  await expect(asRow(e, send(queued))).rejects.toThrow("Synthetic power cut");
  expect(cut).toBe(true);
  expect(interrupted.outbox(queued.id)[0]?.state).toBe("sending");
  expect(userItems(interrupted, chat.id)).toHaveLength(0);
  expect(calls).toBe(0);

  const recovered = open(path);
  recovered.recover();
  recovered.recover();
  const r = await newCore(recovered, cwd, adapter);
  expect((await asChat(r, attempt)).id).toBe(chat.id);
  const found = await asRow(r, add);
  expect(recovered.list()).toHaveLength(1);
  expect(recovered.outbox(queued.id)).toHaveLength(1);
  expect(recovered.turns(chat.id).length).toBeLessThanOrEqual(1);
  expect(calls).toBe(0);
  // A receipt marked sent is only usable if the message exists where the person opens the chat.
  if (found.state === "sent") await asRow(r, send(found));
  if (found.state === "uncertain") {
    await expect(asRow(r, send(found))).rejects.toMatchObject({ code: "state" });
  } else {
    expect(found.state).toBe("sent");
    expect(userItems(recovered, chat.id)).toHaveLength(1);
  }
  expect(calls).toBe(0);
});

it("RED replay of a completed launch finds its chat after the original folder was renamed", async () => {
  const { cwd, root } = await workspace();
  const db = open();
  const engine = await newCore(db, cwd);
  const attempt = launch(cwd);
  const created = await asChat(engine, attempt);
  await rename(cwd, join(root, "renamed-in-finder"));
  try {
    await expect(asChat(engine, attempt)).resolves.toMatchObject({ id: created.id });
  } finally {
    expect(db.list()).toHaveLength(1);
    expect(db.outbox()).toHaveLength(0);
  }
});

it("RED a new Bot author with the same words and timestamp lights the group again", async () => {
  const { cwd } = await workspace();
  const db = open();
  const engines = await newCore(db, cwd);
  const group = await asChat(engines, { method: "conversation.create", cwd, provider: "codex" });
  const e = engines as unknown as {
    update(c: Conversation): void;
    publish(id: string, post: { author: string; text: string; hop: number }): Promise<unknown>;
  };
  // Only the group's journal and preview matter. Delivering to other members is deliberately disabled.
  e.update({ ...group, group: { createdBy: "botA", members: [], budget: 1 } });
  vi.spyOn(Date, "now").mockReturnValue(4200);
  await e.publish(group.id, { author: "botA", text: "Sì", hop: 1 });
  await engines.flush();
  expect(db.conversation(group.id)?.outcome).toBe(1);
  await e.publish(group.id, { author: "botB", text: "Sì", hop: 1 });
  await engines.flush();
  // Only the first post was observed, from its own previously published frame.
  await engines.request({ method: "conversation.read", conversationId: group.id, through: 1 });
  expect(db.turns(group.id)).toHaveLength(2);
  expect(db.conversation(group.id)?.preview?.author).toBe("botB");
  expect(db.conversation(group.id)).toMatchObject({ outcome: 2, seen: 1 });
});


it("RED durable completion survives a restart with its unread outcome", async () => {
  const { cwd, path } = await workspace();
  const db = open(path);
  const e = await newCore(db, cwd, async () => {}, (batch) => {
    // A completed turn by itself is observable on the durable side of this cut.
    if (batch.some((event) => event.type === "conversation" && event.conversation.outcome === 1) &&
        !batch.some((event) => event.type === "turn.completed")) {
      throw new Error("Synthetic power cut before committing the outcome");
    }
  });
  const c = await asChat(e, launch(cwd));
  // Stored, ended Orchestra score with 16 substantial task prompts, all within the count limit.
  (e as unknown as { update(c: Conversation): void }).update({
    ...c,
    scores: [{
      id: "score", title: "Earlier work", onFailure: "continue", tell: "end", createdAt: 1, endedAt: 2,
      tasks: Array.from({ length: 16 }, (_, i) => ({
        id: `task-${i}`, title: "Earlier task", prompt: "é".repeat(4_500), needs: [], state: "skipped",
      })),
    }],
  });
  await e.flush();
  await e.request({ method: "run.start", conversationId: c.id, text: "finish" });
  await e.runs.get(c.id)?.done;
  const recovered = open(path);
  recovered.recover();
  recovered.recover();
  expect(recovered.turns(c.id)[0]?.status).toBe("completed");
  expect(recovered.conversation(c.id)).toMatchObject({ outcome: 1, seen: 0 });
});

function childrenClick(conversation: Conversation, request: (cmd: object) => Promise<unknown>) {
  const source = readFileSync("apps/renderer/src/Composer.tsx", "utf8");
  // Wire 4 (stage 3, point 7): the round button's Stop calls `stopShown` with the subject drawn
  // (stopSubject.ts `composerStop`) and the run shown; both taken from the page's own code.
  const start = source.indexOf("  function stopShown(");
  const end = source.indexOf("\n  /**\n   * A Return in a page of another Computer", start);
  expect(start).toBeGreaterThan(0);
  expect(source.indexOf("? () => stopShown(stopSubject, conversation!.runId ?? null)")).toBeGreaterThan(0);
  const body = source.slice(start, end);
  const handler = ts.transpileModule(`${body}\nfunction click() { stopShown(stopSubject, conversation.runId ?? null); }`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function("conversation", "stopSubject", "shownStopTarget", "client", "setStopAsked", "chatMovedOn", "STOP_CHANGED", "redrawStop", "undelivered", "otherComputer", "stopAnswerLine", `${handler}; click();`)(
    conversation, composerStop(conversation, { stoppingChats: true }), shownStopTarget, { request, error: { set() {} } }, () => {}, chatMovedOn, STOP_CHANGED, () => {}, () => undefined, () => "Studio", stopAnswerLine,
  );
}

// Adapted (D): the press names the starter's last turn as drawn (`lastTurnId`), and the core refuses
// it once the starter has moved on: the stale press now stops nothing at all (it stopped the child
// and not the starter's new run before D).
it("RED Ferma le chat avviate does not stop the new run of the starter drawn idle", async () => {
  const { cwd } = await workspace();
  const db = open();
  const base = { title: "Work", cwd, provider: "codex", model: "", state: "idle", runId: null, updatedAt: 1 };
  db.append([
    { type: "conversation", conversation: { ...base, id: "root" } as Conversation },
    { type: "conversation", conversation: { ...base, id: "starter", orchestra: { parent: "root", root: "root", depth: 1, key: "starter", context: "prompt" } } as Conversation },
    { type: "conversation", conversation: { ...base, id: "child", orchestra: { parent: "starter", root: "root", depth: 2, key: "child", context: "prompt" } } as Conversation },
  ]);
  const started = { starter: barrier(), child: barrier() };
  const release = barrier();
  const aborted: string[] = [];
  // Adapted (D): the starter's first turn ends at once, so the page draws it idle with a last turn.
  let earlier = true;
  const e = await newCore(db, cwd, async (ctx) => {
    if (ctx.conversationId === "starter" && earlier) { earlier = false; return; }
    const id = ctx.conversationId as keyof typeof started;
    ctx.signal.addEventListener("abort", () => { aborted.push(id); }, { once: true });
    started[id].release();
    await release.entered;
  });
  try {
    await e.request({ method: "run.start", conversationId: "starter", text: "earlier work" });
    await vi.waitFor(() => expect(e.runs.has("starter")).toBe(false));
    await e.flush();
    await e.request({ method: "run.start", conversationId: "child", text: "existing work" });
    await started.child.entered;
    // Adapted (D): drawn from the record as the page is told it (bootstrap), with its last turn.
    const drawn = ((await e.request({ method: "bootstrap" })) as { conversations: Conversation[] }).conversations.find((c) => c.id === "starter")!;
    expect(drawn.runId).toBeNull();
    expect(drawn.lastTurnId).toBeTypeOf("string");
    let command: object | undefined;
    childrenClick(drawn, async (cmd) => { command = cmd; });
    // Adapted (rule 3, then D): the button's explicit children-only form, naming the turn drawn.
    expect(command).toMatchObject({ method: "orchestra.stopStarted", conversationId: "starter", turnId: drawn.lastTurnId });
    // Before the click's RPC arrives, another window sends to the starter.
    await e.request({ method: "run.start", conversationId: "starter", text: "new work" });
    await started.starter.entered;
    // Adapted (D): refused, as the chat moved on; nothing is stopped.
    const outcome = await e.request(command!).then(() => "admitted", (error: { code?: string }) => error?.code);
    expect(outcome).toBe("state");
    release.release();
    expect(aborted).toEqual([]);
  } finally {
    release.release();
  }
});

it("recovery Returns in queued, live sending and sent converge on one chat, row, turn and call", async () => {
  const { cwd } = await workspace();
  const db = open();
  const write = barrier(), commit = barrier();
  let calls = 0;
  const e = await newCore(db, cwd, async () => { calls++; }, async (batch) => {
    if (batch.some((event) => event.type === "turn.started")) {
      write.release();
      await commit.entered;
    }
  });
  const attempt = launch(cwd);
  const [chat, replay] = await Promise.all([asChat(e, attempt), asChat(e, attempt)]);
  expect(replay.id).toBe(chat.id);
  const add = first(chat.id, "short message");
  const queued = await asRow(e, add);
  expect((await asRow(e, add)).state).toBe("queued");
  const sending = asRow(e, send(queued));
  let again: Promise<QueuedMessage> | undefined;
  try {
    await write.entered;
    const found = await asRow(e, add);
    expect(found.state).toBe("sending");
    again = asRow(e, send(found));
    expect([db.list().length, db.outbox(queued.id).length, db.turns(chat.id).length, calls]).toEqual([1, 1, 0, 0]);
  } finally {
    commit.release();
  }
  const [sent, second] = await Promise.all([sending, again!]);
  expect(second).toEqual(sent);
  await e.runs.get(chat.id)?.done;
  expect((await asRow(e, add)).state).toBe("sent");
  expect(await asRow(e, send(queued))).toEqual(sent);
  expect([db.list().length, db.outbox(queued.id).length, db.turns(chat.id).length, userItems(db, chat.id).length, calls]).toEqual([1, 1, 1, 1, 1]);
});

it("a cut before admission recovers uncertain twice without sending again", async () => {
  const { cwd, path } = await workspace();
  const db = open(path);
  const attempt = launch(cwd);
  let calls = 0;
  const adapter: Adapter = async () => { calls++; };
  const e = await newCore(db, cwd, adapter, (batch) => {
    if (batch.some((event) => event.type === "turn.started")) throw new Error("Cut before admission");
  });
  const chat = await asChat(e, attempt);
  const add = first(chat.id, "first words");
  const queued = await asRow(e, add);
  await expect(asRow(e, send(queued))).rejects.toThrow("Cut before admission");
  expect(db.outbox(queued.id)[0]?.state).toBe("sending");
  const recovered = open(path);
  recovered.recover();
  recovered.recover();
  const r = await newCore(recovered, cwd, adapter);
  expect((await asChat(r, attempt)).id).toBe(chat.id);
  const found = await asRow(r, add);
  expect(found.state).toBe("uncertain");
  await expect(asRow(r, send(found))).rejects.toMatchObject({ code: "state" });
  expect([recovered.list().length, recovered.outbox(queued.id).length, recovered.turns(chat.id).length, userItems(recovered, chat.id).length, calls]).toEqual([1, 1, 0, 0, 0]);
});

it("failed and stopped outcomes change the read pair once, at the same wall clock", async () => {
  const { cwd } = await workspace();
  const db = open();
  const inStop = barrier(), endStop = barrier();
  let attempts = 0;
  const e = await newCore(db, cwd, async (ctx) => {
    if (++attempts === 1) throw new Error("synthetic adapter failure");
    ctx.signal.addEventListener("abort", endStop.release, { once: true });
    inStop.release();
    await endStop.entered;
  });
  vi.spyOn(Date, "now").mockReturnValue(4200);
  const chat = await asChat(e, launch(cwd));
  const start = { method: "run.start", conversationId: chat.id, text: "two outcomes" };
  await e.request(start);
  await e.runs.get(chat.id)?.done;
  expect(db.conversation(chat.id)).toMatchObject({ outcome: 1, seen: 0 });
  await e.request({ method: "conversation.read", conversationId: chat.id, through: 1 });
  try {
    const run = await e.request(start) as { runId: string };
    await inStop.entered;
    expect(await e.request({ method: "run.cancel", conversationId: chat.id, target: { kind: "run", runId: run.runId } })).toMatchObject({ stop: "requested" });
    await e.runs.get(chat.id)?.done;
    expect(db.turns(chat.id).map((t) => t.status)).toEqual(["failed", "interrupted"]);
    expect(db.conversation(chat.id)).toMatchObject({ outcome: 2, seen: 1 });
  } finally {
    endStop.release();
  }
});


it("RED a recovered answer waiting for its file cannot open a turn after the successor finished", async () => {
  const { cwd, path, root } = await workspace();
  const runningDb = open(path);
  const savedQuestion = barrier();
  const old = await newCore(runningDb, cwd, async (ctx) => {
    new TurnEmitter(ctx).session("synthetic-native");
    const waiting = ctx.approve({ title: "A", detail: "Pick one", questions: [{ id: "q", question: "Color?", options: ["Blue", "Red"] }] });
    savedQuestion.release();
    await waiting;
  });
  const chat = await asChat(old, launch(cwd));
  const a = await old.request({ method: "run.start", conversationId: chat.id, text: "A" }) as { runId: string; turnId: string };
  await savedQuestion.entered;
  await old.flush();
  expect(runningDb.questions()[0]?.turnId).toBe(a.turnId);
  const snapshot = join(root, "power-cut.sqlite");
  const source = new DatabaseSync(path);
  try { await backup(source, snapshot); } finally { source.close(); }
  await old.close();
  const db = open(snapshot);
  db.recover();
  expect(db.questions()[0]?.turnId).toBe(a.turnId);

  const validating = barrier(), ready = barrier();
  let loads = 0, adapterCalls = 0;
  const e = await newCore(db, cwd, async (ctx) => {
    adapterCalls++;
    new TurnEmitter(ctx).session("synthetic-native");
  }, undefined, async (ids) => {
    if (++loads === 2) { validating.release(); await ready.entered; }
    return ids.map((id) => ({ id, name: "answer.txt", path: join(cwd, "answer.txt"), size: 1, type: "text/plain" }));
  });
  const [p] = db.questions();
  const reply = e.request({ method: "approval.resolve", conversationId: chat.id, runId: a.runId, id: p!.approval.id, allow: true, answers: { q: "Blue" }, attachments: [randomUUID()] })
    .then(() => "resolved", () => "refused");
  try {
    // First load is approval preparation. Second load is inside the recovery run.start,
    // after it already compared the last durable turn to A.
    await validating.entered;
    await e.request({ method: "run.start", conversationId: chat.id, text: "B" });
    await e.runs.get(chat.id)?.done;
    expect(db.turns(chat.id)).toHaveLength(2);
    expect(adapterCalls).toBe(1);
  } finally {
    ready.release();
  }
  const outcome = await reply;
  await e.runs.get(chat.id)?.done;
  expect({ outcome, adapterCalls, turns: db.turns(chat.id).length }).toEqual({ outcome: "refused", adapterCalls: 1, turns: 2 });
});


it("a cut after the complete admission keeps the user item and never repeats the model call", async () => {
  const { cwd, path } = await workspace();
  const db = open(path);
  const attempt = launch(cwd);
  let calls = 0;
  const adapter: Adapter = async () => { calls++; };
  const e = await newCore(db, cwd, adapter, undefined, undefined, (batch) => {
    if (batch.some((event) => event.type === "item.start" && event.item.userInput?.delivery === "new_turn"))
      throw new Error("Cut after durable admission");
  });
  const chat = await asChat(e, attempt);
  const add = first(chat.id, "first message");
  const queued = await asRow(e, add);
  await expect(asRow(e, send(queued))).rejects.toThrow("Cut after durable admission");
  expect(db.outbox(queued.id)[0]?.state).toBe("sending");
  const recovered = open(path);
  recovered.recover();
  const r = await newCore(recovered, cwd, adapter);
  expect((await asChat(r, attempt)).id).toBe(chat.id);
  const found = await asRow(r, add);
  expect(found.state).toBe("sent");
  expect(await asRow(r, send(found))).toEqual(found);
  expect([recovered.list().length, recovered.outbox(queued.id).length, recovered.turns(chat.id).length, userItems(recovered, chat.id).length, calls]).toEqual([1, 1, 1, 1, 0]);
});
