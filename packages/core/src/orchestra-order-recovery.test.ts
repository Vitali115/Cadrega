import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { orchestraSettingsSchema, type Conversation } from "@cadrega/contracts";
import { Orchestra } from "./orchestra";
import { accounts, cleanup, idle, open, say, THREE, until } from "./orchestra.harness";
import { Database } from "../../persistence/src/database";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "coda-ordine-review-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  return {
    root,
    chat: (title: string): Conversation => ({
      id: randomUUID(), title, cwd: root, provider: "demo", model: "", runId: null, state: "idle", updatedAt: 1,
    }),
  };
}

function stored(root: string, ...chats: Conversation[]) {
  const db = new Database(join(root, "test.sqlite"));
  try {
    db.append(chats.map(conversation => ({ type: "conversation", conversation })));
  } finally { db.close(); }
}

async function probing(pending: boolean, adapter: Parameters<typeof open>[1] = async c => say(c, "result", "Done")) {
  const { root, chat } = await fixture();
  const parent = chat("starter");
  const child: Conversation = {
    ...chat("child"), provider: "claude", providerInstanceId: "claude:lavoro",
    orchestra: {
      parent: parent.id, root: parent.id, depth: 1, key: "a", context: "prompt",
      ...(pending ? { pending: { text: "resume", at: 1 } } : {}),
    },
  };
  stored(root, parent, child);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const list = vi.fn(async () => { await gate; return THREE; });
  const opening = open(root, adapter, orchestraSettingsSchema.parse({ enabled: true }), {
    claudeAccounts: { ...accounts(THREE).claudeAccounts, list },
  });
  cleanup.push(async () => {
    release();
    const { engine, db } = await opening;
    await engine.close();
    db.close();
  });
  await until(() => list.mock.calls.length, "the account probe");
  return { opening, release, list, parent };
}

it("starts with idle children while accounts load, joining the probe for their RPC presence", async () => {
  const { opening, release, list, parent } = await probing(false);
  const { engine } = await opening;
  const seen = vi.fn();
  const result = engine.request({ method: "orchestra.chats", conversationId: parent.id }).then(seen);
  await new Promise(resolve => setImmediate(resolve));
  expect(seen).not.toHaveBeenCalled();
  release();
  await result;
  expect(seen).toHaveBeenCalledWith(expect.objectContaining({ chats: [expect.objectContaining({ account: "Lavoro" })] }));
  expect(list).toHaveBeenCalledTimes(1);
});

it("joins the startup probe for the first catalog call and refreshes on the next", async () => {
  const started = vi.fn(), listed = vi.fn();
  const { opening, release, list, parent } = await probing(false, async (c, tools) => {
    started();
    listed(await tools.call(c.conversationId, "orchestra_catalog"));
    listed(await tools.call(c.conversationId, "orchestra_catalog"));
    say(c, "result", "Done");
  });
  const { engine } = await opening;
  await engine.request({ method: "run.start", conversationId: parent.id, text: "catalog" });
  await until(() => started.mock.calls.length, "the tool call");
  await new Promise(resolve => setImmediate(resolve));
  expect(listed).not.toHaveBeenCalled();
  expect(list).toHaveBeenCalledOnce();
  release();
  await idle(engine);
  expect(listed).toHaveBeenCalledTimes(2);
  expect(list).toHaveBeenCalledTimes(2);
});

it("waits for the account probe before admitting queued work at restart", async () => {
  const { opening, release } = await probing(true);
  const ready = vi.fn();
  const result = opening.then(ready);
  await new Promise(resolve => setImmediate(resolve));
  expect(ready).not.toHaveBeenCalled();
  release();
  await result;
  expect(ready).toHaveBeenCalledOnce();
});

type Queue = {
  nextQueueOrder(): number;
  queueOf(chats: Conversation[]): Conversation[];
};
async function reopen(root: string, adapter: Parameters<typeof open>[1] = async () => {}) {
  const { engine, db } = await open(root, adapter, orchestraSettingsSchema.parse({ enabled: true, resume: true }));
  cleanup.push(async () => { await engine.close(); db.close(); });
  const queue = (engine as unknown as { orchestra: Queue }).orchestra;
  return { engine, queue };
}

it("ranks a budget-paused turn recovered at restart before a later admission even after the clock moves back", async () => {
  const { root, chat } = await fixture();
  const budget = vi.spyOn(Orchestra.prototype as unknown as { overTree(id: string): boolean }, "overTree").mockReturnValue(true);
  cleanup.push(async () => { budget.mockRestore(); });
  const parent = chat("starter");
  const link = { parent: parent.id, root: parent.id, depth: 1, key: "recover", context: "prompt" as const };
  const startedAt = Date.now() + 60_000;
  const interrupted: Conversation = {
    ...chat("interrupted"),
    orchestra: { ...link, live: { runId: randomUUID(), turnId: randomUUID(), startedAt, by: "starter" } },
  };
  const later: Conversation = { ...chat("later"), orchestra: { ...link, key: "new" } };
  stored(root, parent, interrupted, later);
  const sent = vi.fn();
  const { engine, queue } = await reopen(root, async (context, tools) => {
    if (context.text === "send later request")
      sent(await tools.call(context.conversationId, "orchestra_send", { to: "new", text: "later request" }));
    say(context, "result", "Done");
  });
  const recovered = engine.conversations.get(interrupted.id)!;
  expect(recovered.orchestra?.pending?.resume?.startedAt).toBe(startedAt);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "send later request" });
  await idle(engine);
  expect(sent).toHaveBeenCalledTimes(1);
  const newlyQueued = engine.conversations.get(later.id)!;
  expect(newlyQueued.orchestra?.pending?.text).toBe("later request");
  expect(queue.queueOf([recovered, newlyQueued]).map(c => c.title)).toEqual(["interrupted", "later"]);
});

it("preserves mixed modern and legacy queued priorities on one restart", async () => {
  const { root, chat } = await fixture();
  const budget = vi.spyOn(Orchestra.prototype as unknown as { overTree(id: string): boolean }, "overTree").mockReturnValue(true);
  cleanup.push(async () => { budget.mockRestore(); });
  const parent = chat("starter");
  const link = { parent: parent.id, root: parent.id, depth: 1, context: "prompt" as const };
  const high = Date.now() + 60_000;
  const legacy: Conversation = { ...chat("legacy"), orchestra: { ...link, key: "legacy", pending: { text: "legacy", at: high } } };
  const modern: Conversation = { ...chat("modern"), orchestra: { ...link, key: "modern", pending: { text: "modern", at: high + 100, order: high - 1 } } };
  stored(root, parent, legacy, modern);
  const { engine, queue } = await reopen(root);
  expect(queue.queueOf([engine.conversations.get(legacy.id)!, engine.conversations.get(modern.id)!]).map(c => c.title)).toEqual(["modern", "legacy"]);
  expect(queue.nextQueueOrder()).toBeGreaterThan(high);
});

it("does not reuse an ordering key after reopening a safe-integer ceiling", async () => {
  const { root, chat } = await fixture();
  const parent = chat("starter");
  parent.scores = [{
    id: "old", title: "Old", onFailure: "continue", tell: "end", tasks: [],
    endedAt: 10, createdAt: 1, order: Number.MAX_SAFE_INTEGER,
  }];
  parent.scores.unshift({ ...parent.scores[0]!, id: "earlier", order: Number.MAX_SAFE_INTEGER - 1 });
  stored(root, parent);
  const { engine, queue } = await reopen(root);
  const [first, second] = engine.conversations.get(parent.id)!.scores!;
  expect(first!.order).toBeLessThan(second!.order!);
  expect(second!.order).toBeLessThan(Number.MAX_SAFE_INTEGER - 1);
  const earlier = queue.nextQueueOrder();
  expect(queue.nextQueueOrder()).toBeGreaterThan(earlier);
});

it("restores the inventory order before a persisted Bot inbox opens a turn", async () => {
  const { root, chat } = await fixture();
  const budget = vi.spyOn(Orchestra.prototype as unknown as { overTree(id: string): boolean }, "overTree").mockReturnValue(true);
  cleanup.push(async () => { budget.mockRestore(); });
  const starter = chat("starter"), receiver = chat("inbox"), older = chat("older");
  const link = { parent: starter.id, root: starter.id, depth: 1, context: "prompt" as const };
  const rank = Date.now();
  older.orchestra = { ...link, key: "older", pending: { text: "earlier task", at: rank, order: rank } };
  receiver.orchestra = { ...link, key: "receiver" };
  receiver.inbox = [{ id: randomUUID(), from: starter.id, text: "startup inbox", hop: 1, at: rank + 1 }];
  stored(root, starter, older, receiver);

  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  try {
    const { engine } = await reopen(root, async context => {
      if (context.conversationId === receiver.id) await gate;
      say(context, "done", "Done");
    });
    const live = engine.conversations.get(receiver.id)!.orchestra!.live;
    expect(live?.order).toBeGreaterThan(engine.conversations.get(older.id)!.orchestra!.pending!.order!);
  } finally { release(); }
});
