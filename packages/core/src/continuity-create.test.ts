// Wire 4, the recoverable creation and the Outbox as the one owner of «not twice» (the stage 3
// design, «Il primo Invio e quello di recupero», and fixtures/continuity.json). Synthetic data
// only: an in-memory or temporary SQLite, a synthetic adapter. Chats, Outbox rows, turns and the
// adapter's calls are counted apart.
import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import type { Conversation, Event, ForkOperation, QueuedMessage } from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter } from "../../providers/src/types";
import { git } from "../../workspace/src/git";
import { WorkspaceService } from "../../workspace/src/service";

const fixture = JSON.parse(readFileSync(new URL("../../contracts/src/fixtures/continuity.json", import.meta.url), "utf8")) as {
  cases: Array<{ name: string; request: Record<string, unknown>; refusal?: string; answer?: Record<string, unknown> }>;
};
const named = (name: string) => fixture.cases.find((c) => c.name === name)!;

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});

const METHODS = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "workspaceDiff", "forkOperation", "forkPoint", "forkHistory", "launchIndexed"] as const;
type Hook = (events: Event[]) => Promise<void> | void;

async function folder() {
  const root = await mkdtemp(join(tmpdir(), "p5-create-"));
  const cwd = join(root, "project"), other = join(root, "other"), chats = join(root, "chats");
  await Promise.all([mkdir(cwd), mkdir(other), mkdir(chats)]);
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  return { root, cwd, other, chats };
}

/** A core on `db`, its adapter counting its calls; `beforeAppend` may hold or fail a write. */
async function core(db: Database, where: Awaited<ReturnType<typeof folder>>, beforeAppend?: Hook, adapter?: Adapter) {
  const calls = { n: 0 };
  const storage = Object.fromEntries(METHODS.map((method) => [method, async (...args: unknown[]) => {
    if (method === "append") await beforeAppend?.(args[0] as Event[]);
    return (db[method] as (...a: unknown[]) => unknown).apply(db, args);
  }])) as AsyncPersistence;
  const say: Adapter = adapter ?? (async (ctx) => {
    calls.n++;
    const out = new TurnEmitter(ctx);
    out.session(ctx.session?.nativeId ?? `native-${ctx.conversationId}`);
    out.nativeTurn({ turnId: ctx.turnId }, { kind: "codex-turn", id: ctx.turnId });
    out.start("answer", "assistant", "Synthetic answer", "a");
    out.complete("answer");
  });
  const service = new WorkspaceService((diff) => engine.workspaceUpdated(diff));
  const data = join(await realpath(where.root), "data");
  const worktrees = join(data, "worktrees");
  const engine = new Engine(storage, { codex: say }, {
    defaultCwd: where.cwd,
    chatsRoot: where.chats,
    workspaceService: service,
    remoteReserved: [{ path: data, except: [worktrees] }],
    forks: { root: worktrees, native: async () => `forked-${randomUUID()}` },
    history: () => ({ instruction: "", env: {}, revoke() {} }),
  });
  await engine.init();
  const close = async () => { await engine.close().catch(() => {}); await service.close(); };
  cleanup.push(close);
  return { engine, calls, close, worktrees };
}

const selection = { provider: "codex" as const, model: "gpt-6.2-sol", effort: "high", fast: false };
const launch = (cwd: string, launchId = randomUUID()) => ({ method: "conversation.create", launchId, cwd, provider: "codex", selection });
const chats = (db: Database) => db.list().length;
type Refused = { code?: string; current?: QueuedMessage };
const caught = (promise: Promise<unknown>) => promise.then(() => ({}) as Refused, (error: Refused) => error);
const refusal = (promise: Promise<unknown>) => promise.then(() => undefined, (error: { name?: string; code?: string }) => (error?.name === "SubjectRefusal" ? error.code : `other: ${String(error)}`));

it("makes one worktree per launch, replays after restart and admits the checkout for Git, review and files", async () => {
  const where = await folder();
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  await git(where.cwd, ["init", "-b", "main"]);
  await writeFile(join(where.cwd, "app.txt"), "hello");
  await git(where.cwd, ["add", "."]);
  await git(where.cwd, ["-c", "user.name=Test", "-c", "user.email=t@example.test", "commit", "-m", "first"]);
  const { engine, worktrees, close } = await core(db, where);
  const request = { ...launch(where.cwd), nameHint: "Fix Login", worktree: {} };
  const [chat, again] = (await Promise.all([engine.request(request), engine.request(request)])) as [Conversation, Conversation];
  expect(again.id).toBe(chat.id);
  expect(chat).toMatchObject({
    projectCwd: where.cwd,
    cwd: join(worktrees, `cadrega-project-fix-login-${chat.id.slice(0, 8)}`),
    launch: { subject: { cwd: where.cwd, nameHint: "Fix Login", worktree: { baseBranch: null } } },
  });
  expect(db.conversation(chat.id)?.projectCwd).toBe(where.cwd);
  expect(await refusal(engine.request({ ...request, worktree: { baseBranch: "main" } }))).toBe("conflict");
  expect(await refusal(engine.request({ ...request, worktree: undefined }))).toBe("conflict");
  expect(await refusal(engine.request({ ...request, nameHint: "Different" }))).toBe("conflict");
  await close();
  const next = await core(db, where);
  expect(await next.engine.request(request)).toMatchObject({ id: chat.id, cwd: chat.cwd });
  expect(await readdir(worktrees)).toHaveLength(1);
  const cwd = chat.cwd;
  for (const actor of ["local", "remote"] as const) {
    const read = (command: unknown) => next.engine.request(command, undefined, undefined, undefined, "user", actor);
    expect(await read({ method: "git.branches", cwd })).toMatchObject({ current: "cadrega/fix-login" });
    expect(await read({ method: "git.summary", cwd })).toMatchObject({ branch: "cadrega/fix-login", files: 0 });
    expect(await read({ method: "review.summary", scope: { kind: "uncommitted", cwd } })).toMatchObject({ files: [] });
    expect(await read({ method: "files.read", cwd, path: "app.txt" })).toMatchObject({ text: "hello" });
  }
  const ordinary = await next.engine.request({ ...launch(where.cwd), nameHint: "Ignored" }) as Conversation;
  expect(ordinary.launch!.subject.nameHint).toBe("");
  expect(ordinary.launch!.subject).not.toHaveProperty("worktree");
  expect(ordinary).not.toHaveProperty("projectCwd");
});

it("creates a fresh worktree without a launch and rejects projectless worktrees before making folders", async () => {
  const where = await folder();
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  const { engine, worktrees } = await core(db, where);
  for (const launchId of [undefined, randomUUID()]) {
    await expect(engine.request({ method: "conversation.create", provider: "codex", projectless: true, launchId, worktree: {} }))
      .rejects.toThrow("Un worktree richiede un progetto");
  }
  expect(await readdir(where.chats)).toEqual([]);
  expect(chats(db)).toBe(0);
  await git(where.cwd, ["init", "-b", "main"]);
  await git(where.cwd, ["-c", "user.name=Test", "-c", "user.email=t@example.test", "commit", "--allow-empty", "-m", "first"]);
  const local = { method: "conversation.create", provider: "codex", cwd: where.cwd, title: "Test Run", worktree: { baseBranch: "main" } };
  const first = await engine.request(local) as Conversation;
  const second = await engine.request(local) as Conversation;
  expect(first).toMatchObject({ projectCwd: where.cwd, cwd: join(worktrees, `cadrega-project-test-run-${first.id.slice(0, 8)}`) });
  expect(first.launch).toBeUndefined();
  expect(second.cwd).not.toBe(first.cwd);
  expect(await readdir(worktrees)).toHaveLength(2);
  expect(await engine.request({ method: "git.branches", cwd: second.cwd })).toMatchObject({ current: "cadrega/test-run-2" });
});

it("two creates of one launch at once make one chat, with the model chosen applied once", async () => {
  const where = await folder();
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  const { engine } = await core(db, where);
  const request = launch(where.cwd);
  const [a, b] = (await Promise.all([engine.request(request), engine.request(request)])) as Conversation[];
  expect(a!.id).toBe(b!.id);
  expect(chats(db)).toBe(1);
  expect(a).toMatchObject({ model: "gpt-6.2-sol", effort: "high", fast: false, outcome: 0, seen: 0, launch: { id: request.launchId, subject: { cwd: where.cwd, selection: { model: "gpt-6.2-sol" } } } });
  // The record as the journal holds it carries the same launch.
  expect(db.conversation(a!.id)?.launch?.id).toBe(request.launchId);
});

it("a replay finds the chat as the person left it: renamed, on another model; reconfigured in nothing", async () => {
  const where = await folder();
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  const { engine } = await core(db, where);
  const request = launch(where.cwd);
  const first = (await engine.request(request)) as Conversation;
  await engine.request({ method: "conversation.rename", conversationId: first.id, title: "Renamed" });
  await engine.request({ method: "conversation.configure", conversationId: first.id, provider: "codex", model: "gpt-6.2-astra", effort: "low" });
  const again = (await engine.request(request)) as Conversation;
  expect(again).toMatchObject({ id: first.id, title: "Renamed", model: "gpt-6.2-astra", effort: "low" });
  expect(chats(db)).toBe(1);
});

it("the same launch with another folder, model or no project is a conflict, and makes nothing", async () => {
  const where = await folder();
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  const { engine } = await core(db, where);
  const request = launch(where.cwd);
  await engine.request(request);
  expect(await refusal(engine.request({ ...request, cwd: where.other }))).toBe(named("create.conflict_folder").refusal);
  expect(await refusal(engine.request({ ...request, selection: { ...selection, model: "gpt-6.2-astra" } }))).toBe(named("create.conflict_model").refusal);
  const { cwd: _cwd, ...projectless } = request;
  expect(await refusal(engine.request({ ...projectless, projectless: true, nameHint: "First message" }))).toBe(named("create.conflict_projectless").refusal);
  expect(chats(db)).toBe(1);
  expect(await readdir(where.chats)).toEqual([]);
});

it("a chat without a project: one folder, one chat, found again by its launch", async () => {
  const where = await folder();
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  const { engine } = await core(db, where);
  const request = { method: "conversation.create", launchId: randomUUID(), projectless: true, nameHint: "First message", provider: "codex", selection };
  const [a, b] = (await Promise.all([engine.request(request), engine.request(request)])) as Conversation[];
  expect(a!.id).toBe(b!.id);
  expect(a).toMatchObject({ projectless: true, launch: { subject: { cwd: null, nameHint: "First message" } } });
  expect(await readdir(where.chats)).toHaveLength(1);
  expect(chats(db)).toBe(1);
});

it("a create without a launch makes a chat every time, as before", async () => {
  const where = await folder();
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  const { engine } = await core(db, where);
  const local = { method: "conversation.create", cwd: where.cwd, provider: "codex" };
  const a = (await engine.request(local)) as Conversation, b = (await engine.request(local)) as Conversation;
  expect(a.id).not.toBe(b.id);
  expect(a.launch).toBeUndefined();
  expect(chats(db)).toBe(2);
});

it("the model chosen must be of the chat's provider and account", async () => {
  const where = await folder();
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  const { engine } = await core(db, where);
  await expect(engine.request({ ...launch(where.cwd), selection: { ...selection, provider: "claude" } })).rejects.toThrow("another provider");
  expect(chats(db)).toBe(0);
});

it("a collision between chats: the journal refuses a second chat of one launch; a copy that keeps another chat's launch commits", () => {
  const db = new Database(":memory:");
  try {
    const launchId = randomUUID();
    const subject = { cwd: "/w", nameHint: "", title: "t", provider: "codex", providerInstanceId: null, selection: null, permissions: null };
    const chat = (id: string, of = id): Conversation => ({ id, title: "t", cwd: "/w", provider: "codex", model: "", state: "idle", runId: null, updatedAt: 1, launch: { id: launchId, chat: of, subject } });
    db.append([{ type: "conversation", conversation: chat("a") }]);
    // The same chat written again keeps its launch.
    db.append([{ type: "conversation", conversation: { ...chat("a"), title: "renamed" } }]);
    expect(() => db.append([{ type: "conversation", conversation: chat("b") }])).toThrow("Launch identity already made another chat");
    expect(db.list().map((c) => c.id)).toEqual(["a"]);
    // A copy that keeps the launch of the chat it was made from (a fork of a build before wire 4,
    // any copy): a dead field, outside the constraint; it commits, beside another chat in its batch.
    db.append([{ type: "conversation", conversation: chat("copy", "a") }, { type: "conversation", conversation: { ...chat("beside"), launch: undefined } }]);
    expect(db.list().map((c) => c.id).sort()).toEqual(["a", "beside", "copy"]);
    // A rebuild of the journal makes the same.
    db.rebuild();
    expect(db.list().map((c) => c.id).sort()).toEqual(["a", "beside", "copy"]);
    expect(() => db.append([{ type: "conversation", conversation: chat("b") }])).toThrow("Launch identity");
  } finally {
    db.close();
  }
});

it("a failed commit leaves no chat; after the restart one create makes exactly one", async () => {
  const where = await folder();
  const path = join(where.root, "a.sqlite");
  const db = new Database(path);
  cleanup.push(async () => db.close());
  const request = launch(where.cwd);
  let fail = true;
  const first = await core(db, where, (events) => {
    if (fail && events.some((e) => e.type === "conversation" && e.conversation.launch)) throw new Error("synthetic disk failure");
  });
  await expect(first.engine.request(request)).rejects.toThrow("synthetic disk failure");
  await first.close();
  expect(chats(db)).toBe(0);
  fail = false;
  const second = await core(db, where);
  const made = (await second.engine.request(request)) as Conversation;
  expect(chats(db)).toBe(1);
  expect((await second.engine.request(request)) as Conversation).toMatchObject({ id: made.id });
});

it("two restarts: the launch finds the same chat, the first message the same row, and nothing more", async () => {
  const where = await folder();
  const db = new Database(join(where.root, "b.sqlite"));
  cleanup.push(async () => db.close());
  const request = launch(where.cwd);
  const rowId = randomUUID();
  const one = await core(db, where);
  const chat = (await one.engine.request(request)) as Conversation;
  const add = { method: "queue.add", conversationId: chat.id, id: rowId, text: "First message", attachments: [], selection };
  const row = (await one.engine.request(add)) as QueuedMessage;
  const sent = (await one.engine.request({ method: "queue.send", conversationId: chat.id, id: rowId, revision: row.revision, mode: "next_turn" })) as QueuedMessage;
  await one.engine.runs.get(chat.id)?.done;
  await one.engine.flush();
  await one.close();
  for (let restart = 0; restart < 2; restart++) {
    const again = await core(db, where);
    expect(((await again.engine.request(request)) as Conversation).id).toBe(chat.id);
    expect(await again.engine.request(add)).toMatchObject({ id: rowId, state: "sent", runId: sent.runId });
    expect(await again.engine.request({ method: "queue.send", conversationId: chat.id, id: rowId, revision: row.revision, mode: "next_turn" })).toMatchObject({ state: "sent", runId: sent.runId });
    expect(again.calls.n).toBe(0);
    await again.close();
  }
  expect(chats(db)).toBe(1);
  expect(db.outbox(rowId)).toHaveLength(1);
  expect(db.turns(chat.id).map((t) => t.inputQueueId)).toEqual([rowId]);
  expect(one.calls.n).toBe(1);
});

it("a fork carries no launch: the launch still finds its own chat", async () => {
  const where = await folder();
  const db = new Database(join(where.root, "c.sqlite"));
  cleanup.push(async () => db.close());
  const { engine } = await core(db, where);
  const request = launch(where.cwd);
  const chat = (await engine.request(request)) as Conversation;
  const started = (await engine.request({ method: "run.start", conversationId: chat.id, text: "hello" })) as { turnId: string };
  await engine.runs.get(chat.id)?.done;
  await engine.flush();
  const op = (await engine.request({ method: "fork.create", conversationId: chat.id, turnId: started.turnId, mode: "current", requestId: randomUUID() })) as ForkOperation;
  const fork = engine.conversations.get(op.conversation.id)!;
  expect(fork.launch).toBeUndefined();
  expect(db.conversation(fork.id)?.launch).toBeUndefined();
  expect(((await engine.request(request)) as Conversation).id).toBe(chat.id);
});

// ── The Outbox ──────────────────────────────────────────────────────────────────────────────────

async function outboxCore() {
  const where = await folder();
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  const made = await core(db, where);
  const chat = (await made.engine.request({ method: "conversation.create", cwd: where.cwd, provider: "codex" })) as Conversation;
  const other = (await made.engine.request({ method: "conversation.create", cwd: where.cwd, provider: "codex" })) as Conversation;
  const settle = async () => { await made.engine.runs.get(chat.id)?.done; await made.engine.flush(); };
  return { ...made, db, chat, other, settle };
}

it("queue.add: the same id is the same row, terminal too; other content or another chat is a conflict", async () => {
  const { engine, db, chat, other, settle, calls } = await outboxCore();
  const id = randomUUID();
  const add = { method: "queue.add", conversationId: chat.id, id, text: "First message", attachments: [], selection };
  const [a, b] = (await Promise.all([engine.request(add), engine.request(add)])) as QueuedMessage[];
  expect(b).toEqual(a);
  await engine.request({ method: "queue.send", conversationId: chat.id, id, revision: a!.revision, mode: "next_turn" });
  await settle();
  expect(await engine.request(add)).toMatchObject({ id, state: "sent", sendingRevision: 2 });
  const conflict = await caught(engine.request({ ...add, text: "Changed" }));
  expect([conflict.code, conflict.current]).toEqual(["conflict", undefined]);
  expect(await refusal(engine.request({ ...add, conversationId: other.id }))).toBe("conflict");
  expect([db.outbox(id).length, db.turns(chat.id).length, db.turns(other.id).length, calls.n]).toEqual([1, 1, 0, 1]);
});

it("queue.send checks the row's chat before answering a row already sent, and never resends an uncertain one", async () => {
  const { engine, db, chat, other, settle, calls } = await outboxCore();
  const id = randomUUID();
  const row = (await engine.request({ method: "queue.add", conversationId: chat.id, id, text: "one", attachments: [], selection })) as QueuedMessage;
  const send = { method: "queue.send", conversationId: chat.id, id, revision: row.revision, mode: "next_turn" };
  // Two sends at once: one admission, the second answered with its outcome.
  const [x, y] = (await Promise.all([engine.request(send), engine.request(send)])) as QueuedMessage[];
  expect(y).toEqual(x);
  expect(x).toMatchObject({ state: "sent", revision: 3, sendingRevision: 2, delivery: "new_turn" });
  await settle();
  // Another chat named: refused, though the row is sent (checked before the fast answer).
  expect(await refusal(engine.request({ ...send, conversationId: other.id }))).toBe("wrong_chat");
  expect(await refusal(engine.request({ ...send, id: randomUUID() }))).toBe("wrong_chat");
  // A row a restart left unconfirmed: never sent again by a plain send.
  const lost = (await engine.request({ method: "queue.add", conversationId: chat.id, id: randomUUID(), text: "two", attachments: [], selection })) as QueuedMessage;
  db.append([{ type: "outbox.updated", conversationId: chat.id, message: { ...lost, state: "uncertain", revision: lost.revision + 1, sendingRevision: lost.revision + 1 } }]);
  const restarted = await core(db, await folder());
  const uncertain = await caught(restarted.engine.request({ ...send, id: lost.id, revision: lost.revision + 1 }));
  expect([uncertain.code, uncertain.current?.state]).toEqual(["state", "uncertain"]);
  expect([db.turns(chat.id).length, calls.n, restarted.calls.n]).toEqual([1, 1, 0]);
});

it("queue.edit and queue.remove: another chat's row, or none, before any effect or idempotent success", async () => {
  const { engine, db, chat, other } = await outboxCore();
  const id = randomUUID();
  const row = (await engine.request({ method: "queue.add", conversationId: chat.id, id, text: "one", attachments: [], selection })) as QueuedMessage;
  const edit = { method: "queue.edit", conversationId: chat.id, id, revision: row.revision, text: "Edited", attachments: [], selection };
  expect(await refusal(engine.request({ ...edit, conversationId: other.id }))).toBe("wrong_chat");
  const edited = (await engine.request(edit)) as QueuedMessage;
  expect(edited).toMatchObject({ text: "Edited", revision: 2 });
  const stale = await caught(engine.request({ ...edit, text: "Again" }));
  expect([stale.code, stale.current?.text, stale.current?.revision]).toEqual(["revision", "Edited", 2]);
  const remove = { method: "queue.remove", conversationId: chat.id, id, revision: 1 };
  expect(await refusal(engine.request({ ...remove, conversationId: other.id }))).toBe("wrong_chat");
  expect(await engine.request(remove)).toMatchObject({ state: "removed", revision: 3 });
  // Twice is once, for its own chat only.
  expect(await engine.request(remove)).toMatchObject({ state: "removed", revision: 3 });
  expect(await refusal(engine.request({ ...remove, conversationId: other.id }))).toBe("wrong_chat");
  // A removed row stays removed: a send says so.
  const send = await caught(engine.request({ method: "queue.send", conversationId: chat.id, id, revision: 3, mode: "next_turn" }));
  expect([send.code, send.current?.state]).toEqual(["state", "removed"]);
  expect(db.turns(chat.id)).toHaveLength(0);
});

it("a row sent while another turn runs stays queued with its reason, never steered", async () => {
  let open!: () => void;
  const held = new Promise<void>((resolve) => { open = resolve; });
  const where = await folder();
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  let calls = 0;
  const { engine } = await core(db, where, undefined, async (ctx) => {
    calls++;
    await Promise.race([held, new Promise<void>((resolve) => ctx.signal.addEventListener("abort", () => resolve(), { once: true }))]);
  });
  const chat = (await engine.request({ method: "conversation.create", cwd: where.cwd, provider: "codex" })) as Conversation;
  await engine.request({ method: "run.start", conversationId: chat.id, text: "busy" });
  const id = randomUUID();
  const row = (await engine.request({ method: "queue.add", conversationId: chat.id, id, text: "later", attachments: [], selection })) as QueuedMessage;
  const busy = (await engine.request({ method: "queue.send", conversationId: chat.id, id, revision: row.revision, mode: "next_turn" })) as QueuedMessage;
  expect(busy).toMatchObject({ state: "queued", revision: 3, sendingRevision: 2, error: named("queue.send.busy").answer!.error });
  open();
  await engine.runs.get(chat.id)?.done;
  await engine.flush();
  expect([db.turns(chat.id).length, calls]).toEqual([1, 1]);
});

it("a replay is answered from what is stored before the world is read; a new creation still needs its folder", async () => {
  const where = await folder();
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  const { engine } = await core(db, where);
  // A new launch for a folder that is not there: refused, nothing made.
  await expect(engine.request(launch(join(where.root, "nowhere")))).rejects.toThrow("existing absolute workspace");
  expect(chats(db)).toBe(0);
  // A chat without a project, its folder gone after it was made: the replay finds the chat.
  const projectless = { method: "conversation.create", launchId: randomUUID(), projectless: true, nameHint: "Primo", provider: "codex", selection };
  const made = (await engine.request(projectless)) as Conversation;
  await rm(made.cwd, { recursive: true, force: true });
  expect(((await engine.request(projectless)) as Conversation).id).toBe(made.id);
  // The project's folder renamed: the replay finds its chat; another subject is still a conflict.
  const request = launch(where.cwd);
  const chat = (await engine.request(request)) as Conversation;
  await rename(where.cwd, join(where.root, "renamed"));
  expect(((await engine.request(request)) as Conversation).id).toBe(chat.id);
  expect(await refusal(engine.request({ ...request, cwd: where.other }))).toBe("conflict");
  expect(chats(db)).toBe(2);
});

it("a copy by this build that keeps the launch is not found as that launch: the launch still answers its own chat", async () => {
  const where = await folder();
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  const first = await core(db, where);
  const request = launch(where.cwd);
  const chat = (await first.engine.request(request)) as Conversation;
  // A copy made by hand, keeping the field (as a copy site that forgot to drop it would).
  const copy = { ...first.engine.conversations.get(chat.id)!, id: randomUUID(), title: "copy" };
  (first.engine as unknown as { update(c: Conversation): void }).update(copy);
  await first.engine.flush();
  expect(((await first.engine.request(request)) as Conversation).id).toBe(chat.id);
  await first.close();
  // After a restart too: the copy's dead field names another chat.
  const again = await core(db, where);
  expect(((await again.engine.request(request)) as Conversation).id).toBe(chat.id);
  expect(chats(db)).toBe(2);
});

it("an archive whose launch index could not be made opens; a create without a launch works, a new launch is refused in words before anything is written, and turns go on", async () => {
  const where = await folder();
  const path = join(where.root, "no-index.sqlite");
  // Two chats made by their launches; then, by hand (no build writes it), the second holds the
  // first's launch and the index is gone: it cannot be made again at any open.
  const first = new Database(path);
  const one = await core(first, where);
  const a = (await one.engine.request(launch(where.cwd))) as Conversation;
  const b = (await one.engine.request(launch(where.cwd))) as Conversation;
  await one.close();
  const sql = (first as unknown as { db: import("node:sqlite").DatabaseSync }).db;
  sql.exec("DROP INDEX conversations_chat_launch");
  sql.prepare("UPDATE conversations SET data=json_set(data,'$.launch.id',?) WHERE id=?").run(a.launch!.id, b.id);
  first.close();

  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const db = new Database(path);
  cleanup.push(async () => db.close());
  expect(warned.mock.calls.map((call) => String(call[0]))).toContain("The launch index could not be made: this archive takes no new launch (SQLITE_CONSTRAINT)");
  expect(db.launchIndexed()).toBe(false);
  const { engine, calls } = await core(db, where);

  // A create without a launch: as ever.
  const local = (await engine.request({ method: "conversation.create", cwd: where.cwd, provider: "codex" })) as Conversation;
  expect(chats(db)).toBe(3);
  // A new launch, in a folder or without a project: refused in words, with the code of the
  // fixture's case; no record, no folder.
  const folders = await readdir(where.chats);
  const refused = await caught(engine.request(launch(where.cwd)));
  expect([refused.code, (refused as { message?: string }).message]).toEqual(["state", expect.stringContaining("indice dei lanci")]);
  expect(await refusal(engine.request({ method: "conversation.create", launchId: randomUUID(), projectless: true, nameHint: "x", provider: "codex", selection }))).toBe("state");
  expect(await refusal(engine.request({ ...named("create.launch_index_missing").request, cwd: where.cwd }))).toBe(named("create.launch_index_missing").refusal);
  expect([chats(db), await readdir(where.chats)]).toEqual([3, folders]);

  // Turns go on, on a launched chat (its record written again through the journal) and on the local one.
  for (const chat of [a, local]) {
    const add = { method: "queue.add", conversationId: chat.id, id: randomUUID(), text: "A message", attachments: [], selection };
    const row = (await engine.request(add)) as QueuedMessage;
    await engine.request({ method: "queue.send", conversationId: chat.id, id: row.id, revision: row.revision, mode: "next_turn" });
    await engine.runs.get(chat.id)?.done;
    await engine.flush();
    expect(db.turns(chat.id).map((t) => t.status), chat.id).toEqual(["completed"]);
    expect(db.conversation(chat.id), chat.id).toMatchObject({ outcome: 1, seen: 0 });
  }
  expect(calls.n).toBe(2);
  expect(db.conversation(a.id)?.launch).toMatchObject({ id: a.launch!.id, chat: a.id });
});
