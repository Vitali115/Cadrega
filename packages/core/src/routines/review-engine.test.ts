import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { readStateOf, type Conversation, type ForkOperation } from "@cadrega/contracts";
import { Engine } from "../engine";
import type { BotsToolRunner } from "../bots-mcp";
import { Database } from "../../../persistence/src/database";
import type { AsyncPersistence } from "../../../persistence/src/client";
import { TurnEmitter, type Adapter } from "../../../providers/src/types";
import { WorkspaceService } from "../../../workspace/src/service";

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture() {
  const cwd = await mkdtemp(join(tmpdir(), "routine-engine-review-"));
  cleanup.push(() => rm(cwd, { recursive: true, force: true }));
  const db = new Database(join(cwd, "test.sqlite"));
  cleanup.push(() => db.close());
  const methods = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation", "forkPoint", "forkHistory"] as const;
  const storage = Object.fromEntries(methods.map((method) => [
    method, async (...args: unknown[]) => (db[method] as (...args: unknown[]) => unknown).apply(db, args),
  ])) as AsyncPersistence;
  async function start(adapter: Adapter = async () => {}, options: Partial<ConstructorParameters<typeof Engine>[2]> = {}, withForks = false) {
    const service = withForks ? new WorkspaceService((diff) => engine.workspaceUpdated(diff)) : undefined;
    const engine: Engine = new Engine(storage, { codex: adapter }, {
      defaultCwd: cwd,
      botsRoot: join(cwd, "bots"),
      history: () => ({ instruction: "", env: {}, revoke() {} }),
      ...(service ? { workspaceService: service, forks: { root: join(cwd, "fork"), native: async () => "native-child" } } : {}),
      ...options,
    });
    cleanup.push(async () => {
      await engine.close().catch(() => {});
      await service?.close();
    });
    await engine.init();
    return engine;
  }
  const chat = (engine: Engine) => engine.request({ method: "conversation.create", cwd, provider: "codex" }) as Promise<Conversation>;
  function create(engine: Engine, conversationId: string, instruction = "Review this workflow") {
    return engine.routines.create(conversationId, {
      name: "Test routine", instruction, triggers: [{ id: "five", kind: "every", minutes: 5 }],
    }, { kind: "person" });
  }
  async function run(engine: Engine, conversationId: string, routineId: string) {
    await engine.request({ method: "routine.action", conversationId, routineId, action: "run" });
    await engine.runs.get(conversationId)?.done;
    await engine.flush();
    return engine.routines.get(conversationId, routineId).runs!.at(-1)!;
  }
  return { db, storage, start, chat, create, run };
}

it("persists the cursor and its receipt together across Engine journal batches", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const clock = Date.parse("2026-11-30T08:00:00Z");
  vi.setSystemTime(clock);
  const h = await fixture();
  const first = await h.start();
  const chat = await h.chat(first);
  const routine = h.create(first, chat.id);
  // The event exceeds the Engine's batch boundary even though every definition is valid.
  for (let i = 0; i < 18; i++) {
    const extra = h.create(first, chat.id, "x".repeat(8_000));
    first.routines.setEnabled(chat.id, extra.id, false, { kind: "person" });
    await first.flush();
  }
  const due = clock + 300_000;
  let cursorDurable = false;
  const append = h.storage.append;
  h.storage.append = async (events) => {
    if (cursorDurable) throw new Error("test power loss after the batch");
    const saved = await append(events);
    cursorDurable = events.some((event) => event.type === "conversation" &&
      event.conversation.id === chat.id &&
      event.conversation.routines?.find((r) => r.id === routine.id)?.cursors?.five === new Date(due).toISOString());
    return saved;
  };
  vi.setSystemTime(due);
  first.routines.tick();
  await first.flush().catch(() => {});
  expect(cursorDurable).toBe(true);
  await first.close().catch(() => {});
  h.storage.append = append;
  const restarted = await h.start();
  await restarted.runs.get(chat.id)?.done;
  expect(restarted.routines.get(chat.id, routine.id).runs).toContainEqual(expect.objectContaining({ dueAt: due }));
});

it("does not convert a durably completed routine to interrupted on restart", async () => {
  const h = await fixture();
  const first = await h.start();
  const chat = await h.chat(first);
  const routine = h.create(first, chat.id);
  await first.flush();
  const append = h.storage.append;
  let endDurable = false;
  h.storage.append = async (events) => {
    if (endDurable) throw new Error("test power loss after completed turn");
    const saved = await append(events);
    endDurable = events.some((event) => event.type === "turn.completed" && event.conversationId === chat.id);
    return saved;
  };
  const before = await h.run(first, chat.id, routine.id).catch(() => first.routines.get(chat.id, routine.id).runs!.at(-1)!);
  expect(endDurable).toBe(true);
  expect(h.db.turns(chat.id).find((turn) => turn.id === before.turnId)?.status).toBe("completed");
  await first.close().catch(() => {});
  h.storage.append = append;
  const restarted = await h.start();
  expect(restarted.routines.get(chat.id, routine.id).runs?.at(-1)?.state).toBe("delivered");
});

it("does not count a silent routine as unread in a normal chat", async () => {
  const h = await fixture();
  const engine: Engine = await h.start(async ({ conversationId, turnId }) => {
    engine.routines.finish(conversationId, turnId, "silent");
  });
  const chat = await h.chat(engine);
  const routine = h.create(engine, chat.id);
  const run = await h.run(engine, chat.id, routine.id);
  expect(run.state).toBe("silent");
  expect(readStateOf(h.db.conversation(chat.id)!)).toEqual(readStateOf(chat));
});

// Left out on purpose (30 Nov): a line outside a turn needs a turn of its own, which the engine forbids (continuity-ends.test.ts); the panel shows the pause.
it("forks a routine turn's history without cloning the live automation", async () => {
  const h = await fixture();
  const engine = await h.start(async (ctx) => {
    const emitter = new TurnEmitter(ctx);
    emitter.session("native-parent");
    emitter.nativeTurn({ turnId: ctx.turnId }, { kind: "codex-turn", id: ctx.turnId });
    emitter.start("answer", "assistant", "Answer", "Routine report");
    emitter.complete("answer");
  }, {}, true);
  const chat = await h.chat(engine);
  const routine = h.create(engine, chat.id);
  const run = await h.run(engine, chat.id, routine.id);
  const fork = await engine.request({
    method: "fork.create", conversationId: chat.id, turnId: run.turnId, mode: "current", requestId: randomUUID(),
  }) as ForkOperation;
  expect(fork.phase).toBe("ready");
  expect(h.db.page(fork.conversation.id).items.some((item) => item.routine?.event === "run")).toBe(true);
  expect(h.db.history(chat.id, "show")).toContainEqual(expect.objectContaining({ kind: "notice", title: "Routine «Test routine»" }));
  expect(engine.routines.list(fork.conversation.id)).toEqual([]);
});

function gate() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  return { ready, release };
}

it("gives a person who is already sending priority over a due routine", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const clock = Date.parse("2026-11-30T08:00:00Z");
  vi.setSystemTime(clock);
  const h = await fixture();
  const preparing = gate();
  const send = gate();
  const finish = gate();
  const engine = await h.start(async () => finish.ready, {
    attachments: async () => {
      preparing.release();
      await send.ready;
      return [];
    },
  });
  const chat = await h.chat(engine);
  h.create(engine, chat.id);
  const person = engine.request({ method: "run.start", conversationId: chat.id, text: "My message", attachments: [randomUUID()] }).catch((error) => error);
  try {
    await preparing.ready;
    vi.setSystemTime(clock + 300_000);
    engine.routines.tick();
    send.release();
    expect(await person).toMatchObject({ turnId: expect.any(String) });
    expect(h.db.page(chat.id).items[0]).toMatchObject({ kind: "user", text: "My message" });
  } finally {
    send.release();
    finish.release();
    await engine.runs.get(chat.id)?.done;
  }
});

it("keeps routines created while a person turn prepares its attachments", async () => {
  const h = await fixture();
  const preparing = gate();
  const send = gate();
  const engine = await h.start(undefined, {
    attachments: async () => {
      preparing.release();
      await send.ready;
      return [];
    },
  });
  const chat = await h.chat(engine);
  const started = engine.request({ method: "run.start", conversationId: chat.id, text: "My message", attachments: [randomUUID()] });
  await preparing.ready;
  const routine = h.create(engine, chat.id);
  send.release();
  await started;
  await engine.runs.get(chat.id)?.done;
  await engine.flush();
  expect(h.db.conversation(chat.id)?.routines?.map((item) => item.id)).toEqual([routine.id]);
});

it("does not launch the waiting routine of a Bot in the bin", async () => {
  const h = await fixture();
  const finish = gate();
  const engine = await h.start(async () => finish.ready, { maxRuns: 1 });
  const other = await h.chat(engine);
  const bot = await engine.request({
    method: "bot.create", profile: { name: "Deleted Bot" }, selection: { provider: "codex" },
  }) as Conversation;
  const routine = h.create(engine, bot.id);
  await engine.request({ method: "run.start", conversationId: other.id, text: "Hold the execution slot" });
  try {
    await engine.request({ method: "routine.action", conversationId: bot.id, routineId: routine.id, action: "run" });
    expect(engine.routines.get(bot.id, routine.id).runs?.at(-1)?.state).toBe("waiting");
    await engine.request({ method: "bot.delete", conversationId: bot.id });
  } finally {
    finish.release();
    await engine.runs.get(other.id)?.done;
  }
  engine.routines.tick();
  expect(h.db.turns(bot.id)).toEqual([]);
});

it("drains the Bot inbox ahead of a routine queued during a person turn", async () => {
  const h = await fixture();
  const entered = gate();
  const release = gate();
  let call!: BotsToolRunner;
  let receiver!: Conversation;
  let delivery: unknown;
  const prompts: Array<{ chat: string; text: string }> = [];
  const engine = await h.start(async (ctx) => {
    prompts.push({ chat: ctx.conversationId, text: ctx.text });
    if (ctx.text === "Wait") {
      entered.release();
      await release.ready;
    } else if (ctx.text === "Send") {
      delivery = await call({ conversationId: ctx.conversationId }, "bots_send", { to: [receiver.id], text: "Inbox message" });
    }
  }, {
    botsMcp: {
      issue: ({ conversationId }) => ({ access: { url: "http://127.0.0.1:1/mcp", token: conversationId }, revoke() {} }),
      bind: (runner) => { call = runner; },
    },
  });
  const createBot = (name: string) => engine.request({
    method: "bot.create", profile: { name }, selection: { provider: "codex" },
  }) as Promise<Conversation>;
  const sender = await createBot("Sender");
  receiver = await createBot("Receiver");
  const routine = h.create(engine, receiver.id);
  await engine.request({ method: "run.start", conversationId: receiver.id, text: "Wait" });
  try {
    await entered.ready;
    await engine.request({ method: "routine.action", conversationId: receiver.id, routineId: routine.id, action: "run" });
    await engine.request({ method: "run.start", conversationId: sender.id, text: "Send" });
    await engine.runs.get(sender.id)?.done;
    expect(delivery).toMatchObject({ sent: [{ delivery: "queued" }] });
  } finally {
    release.release();
  }
  await vi.waitFor(() => expect(engine.routines.get(receiver.id, routine.id).runs?.at(-1)?.state).toBe("delivered"));
  expect(prompts.filter((prompt) => prompt.chat === receiver.id).map((prompt) => prompt.text)).toEqual([
    "Wait", expect.stringContaining("Inbox message"), expect.stringContaining("[Routine"),
  ]);
});

// Left out on purpose (30 Nov): a run has no question of the person to make a chapter of, and chapters are an archive read tracked line by line (docs/archive-read-sites.md).
it("recovers a chat-turn trigger after its source end was committed before a crash", async () => {
  const h = await fixture();
  const first = await h.start();
  const source = await h.chat(first);
  const target = await h.chat(first);
  const routine = first.routines.create(target.id, {
    name: "After source", instruction: "Summarize", triggers: [{ id: "after", kind: "chat-turn", conversationId: source.id }],
  }, { kind: "person" });
  await first.flush();
  const append = h.storage.append;
  let sourceEndDurable = false;
  h.storage.append = async (events) => {
    if (sourceEndDurable) throw new Error("test power loss after source turn end");
    const saved = await append(events);
    sourceEndDurable = events.some((event) => event.type === "turn.completed" && event.conversationId === source.id);
    return saved;
  };
  await first.request({ method: "run.start", conversationId: source.id, text: "Source message" });
  await first.runs.get(source.id)?.done;
  await first.flush().catch(() => {});
  expect(sourceEndDurable).toBe(true);
  await first.close().catch(() => {});
  h.storage.append = append;
  const restarted = await h.start();
  const sourceTurnId = h.db.turns(source.id).at(-1)?.id;
  expect(restarted.routines.get(target.id, routine.id).runs).toContainEqual(expect.objectContaining({
    trigger: expect.objectContaining({ kind: "chat-turn", slot: sourceTurnId }),
  }));
});
