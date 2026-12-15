/**
 * The start of the core with many started chats. The persistence queue is bounded
 * (packages/persistence/src/client.ts, 128 requests): a start that asked the storage for
 * every started chat at once filled it as soon as there were more chats than it holds.
 * Every read after that was refused, and so was the first write, which stops the core.
 * The owner, 19 November 2026, with 131 started chats: "Cadrega has to quit" at every
 * opening.
 */
import { expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { orchestraSettingsSchema, type Conversation } from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { WorkerRequests } from "../../shared/src/worker-requests";
import { TurnEmitter, type Adapter, type ProviderContext } from "../../providers/src/types";
import {
  cleanup,
  open,
  chat,
  until,
  idle,
  children,
  texts,
  fakeMcp,
  PACE,
  STORAGE,
  type Fake,
} from "./orchestra.harness";

/**
 * The storage as the core has it: each request goes to a worker over a bounded queue and
 * is answered later, never in the same tick, and one past the bound waits.
 */
function bounded(db: Database, limit: number, observed?: (method: string, active: number, id: unknown) => void): AsyncPersistence {
  let active = 0;
  const requests: WorkerRequests = new WorkerRequests({
    name: "Persistence",
    atCapacity: "wait",
    limit,
    timeoutMs: 60_000,
    send: ({ id, method, args }) =>
      void setImmediate(() => {
        try {
          requests.settle(id as number, (db as any)[method as string](...(args as unknown[])));
        } catch (error) {
          requests.settle(id as number, undefined, error as Error);
        }
      }),
    timedOut() {},
  });
  return Object.fromEntries(
    STORAGE.map((method) => [method, (...args: unknown[]) => {
      active++;
      observed?.(method, active, args[0]);
      return requests.call({ method, args }).finally(() => { active--; });
    }]),
  ) as AsyncPersistence;
}

it("recovers the oldest interrupted started chat beyond the recent 1,000 in an inventory of 2,500", async () => {
  const LIMIT = 8;
  const DONE = LIMIT + 4;
  const root = await mkdtemp(join(tmpdir(), "cadrega-orchestra-"));
  const settings = orchestraSettingsSchema.parse({ enabled: true, parallel: 16 });
  let hang = true;
  const seen: ProviderContext[] = [];
  const adapter = async (c: ProviderContext, o: Fake) => {
    seen.push(c);
    const e = new TurnEmitter(c);
    if (c.text === "delega") {
      for (let i = 0; i < DONE; i++)
        await o.call(c.conversationId, "orchestra_start", {
          key: `fatta-${i}`,
          title: `Fatta ${i}`,
          prompt: "compito breve",
        });
      await o.call(c.conversationId, "orchestra_start", {
        key: "lunga",
        title: "Lunga",
        prompt: "compito lungo",
      });
    } else if (c.text.includes("compito lungo") || c.text.includes("Cadrega was restarted")) {
      // A native session, so the turn can be taken up again.
      c.emit({
        type: "session",
        conversationId: c.conversationId,
        provider: c.provider,
        nativeId: "native-lunga",
        watermark: 0,
      });
      if (hang)
        await new Promise((_, reject) =>
          c.signal.addEventListener("abort", () => reject(new Error("closed"))),
        );
      e.start("r", "assistant", "Answer", "finito dopo il riavvio");
      e.complete("r");
    } else {
      e.start("r", "assistant", "Answer", "Fatto.");
      e.complete("r");
    }
  };
  const first = await open(root, adapter, settings);
  const parent = await chat(first.engine, root);
  await first.engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  // Every short chat has ended and only the long one still works, alone.
  const long = await until(() => {
    const all = children(first.engine, parent.id);
    const live = all.filter((c) => c.orchestra!.live);
    return all.length === DONE + 1 && live.length === 1 && first.engine.runs.size === 1
      ? live[0]
      : undefined;
  }, "the long chat to work alone");
  // The app quits in the middle of its turn.
  await first.engine.close();
  first.db.close();
  hang = false;

  const db = new Database(join(root, "test.sqlite"));
  db.recover();
  const oldest = { ...db.conversation(long.id)!, updatedAt: 1 };
  db.append([{ type: "conversation", conversation: oldest }]);
  const filler = Array.from({ length: 2500 - (DONE + 2) }, (_, i) => ({
    ...parent, id: randomUUID(), title: String(i), updatedAt: parent.updatedAt,
    runId: null, state: "idle" as const,
  }));
  db.append(filler.map(conversation => ({ type: "conversation", conversation })));
  expect(db.list()).toHaveLength(1000);
  expect(db.list().some(c => c.id === long.id)).toBe(false);
  let peakRss = 0;
  const storage = bounded(db, LIMIT, method => {
    if (method === "inventoryPage") peakRss = Math.max(peakRss, process.memoryUsage.rss());
  });
  const orchestra = fakeMcp();
  const run: Adapter = (c) => adapter(c, orchestra);
  const engine = new Engine(storage, { codex: run, claude: run, demo: run }, {
    defaultCwd: root,
    orchestraMcp: orchestra.mcp,
    orchestraPace: PACE,
    orchestraSettings: {
      get: async () => settings,
      save: async (value) => void Object.assign(settings, value),
    },
    history: () => ({ instruction: "", env: {}, revoke() {} }),
  });
  cleanup.push(async () => {
    await engine.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  const rss = process.memoryUsage.rss();
  const start = performance.now();
  await engine.init();
  const high = Math.max(peakRss, process.memoryUsage.rss());
  console.info(`Inventory of 2,500: ${Math.round(performance.now() - start)} ms, RSS ${rss} to sampled peak ${high} bytes`);
  expect(engine.conversations.size).toBe(2500);
  const recent = await engine.request({ method: "bootstrap" }) as { conversations: Conversation[] };
  expect(recent.conversations.map(c => c.id)).toEqual(db.list().map(c => c.id));
  await until(
    () => texts(seen, long.id).length === 2,
    "the cut chat to go on after the restart",
  );
  await idle(engine);
  expect(texts(seen, long.id)[1]).toContain("Cadrega was restarted while you were working");
  expect(engine.conversations.get(long.id)!.orchestra).toMatchObject({
    report: { status: "completed" },
    resumed: [expect.any(Number)],
  });
});

it("paces a thousand cold presence reads and dirty execution pushes while writes keep their order", async () => {
  const root = await mkdtemp(join(tmpdir(), "cadrega-1000-"));
  const settings = orchestraSettingsSchema.parse({ enabled: true });
  const seed = await open(root, async () => {}, settings);
  const parent = await chat(seed.engine, root);
  await seed.engine.close();
  // A started chat with 999 children, all counted at startup.
  const older = randomUUID();
  seed.db.append([{ type: "conversation", conversation: { ...parent, orchestra: {
    parent: older, root: older, depth: 1, key: "parent", context: "prompt",
  } } }]);
  const chats: Conversation[] = Array.from({ length: 999 }, (_, n) => ({
    ...parent, id: randomUUID(), orchestra: { parent: parent.id, root: older, depth: 2, key: String(n), context: "prompt" },
  }));
  seed.db.append(chats.map(conversation => ({ type: "conversation", conversation })));
  seed.db.close();

  const db = new Database(join(root, "test.sqlite"));
  let peak = 0;
  const counted = new Set<unknown>();
  const storage = bounded(db, 8, (method, active, id) => {
    peak = Math.max(active, peak);
    if (method === "executions") counted.add(id);
  });
  const engine = new Engine(storage, {}, { defaultCwd: root, history: () => ({ instruction: "", env: {}, revoke() {} }) });
  cleanup.push(async () => {
    try { await engine.close(); } finally { db.close(); await rm(root, { recursive: true, force: true }); }
  });
  const start = performance.now();
  await engine.init();
  console.info(`Engine.init with 1,000 synthetic started chats: ${Math.round(performance.now() - start)} ms`);
  expect(counted.size).toBe(1000);
  expect(peak).toBeLessThanOrEqual(3);

  // Cold counts, as for chats first shown since they were created. Exercise the panel's real request.
  const internals = engine as unknown as { orchestra: { counts: Map<string, unknown> }; summaryDirty: Set<string> };
  internals.orchestra.counts.clear();
  counted.clear();
  peak = 0;
  await engine.request({ method: "orchestra.chats", conversationId: parent.id });
  await until(() => chats.every(c => internals.orchestra.counts.has(c.id)), "all cold counts", 10000);
  expect(peak).toBeLessThanOrEqual(3); // recount, push, and its independent caller
  expect(chats.every(c => counted.has(c.id))).toBe(true);

  const pushed = new Set<string>();
  engine.listeners.add(push => { if (push.type === "executions") pushed.add(push.conversationId); });
  for (const c of chats) internals.summaryDirty.add(c.id);
  await chat(engine, root); // its committed event schedules the dirty summaries
  await engine.flush();
  await until(() => chats.every(c => pushed.has(c.id)), "every dirty summary pushed", 10000);
  expect(peak).toBeLessThanOrEqual(4);

  // Independent readers can still fill the transport. Interleave writes with that backlog.
  const reads = Array.from({ length: 64 }, () => storage.turns(parent.id));
  const writes = Array.from({ length: 40 }, (_, i) => storage.append([{
    type: "conversation", conversation: { ...parent, title: String(i) },
  }]));
  await Promise.all(reads);
  const seqs = (await Promise.all(writes)).map(([event]) => event!.seq);
  expect(new Set(seqs).size).toBe(writes.length);
  expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  expect((await storage.list()).find(c => c.id === parent.id)?.title).toBe("39");
  await chat(engine, root);
});

it.each(["missing", "rejected"])("a fork whose startup lookup has no authoritative phase (%s) is gated", async (lookup) => {
  const cwd = tmpdir();
  const chat: Conversation = {
    id: crypto.randomUUID(), title: "fixture fork", cwd, provider: "demo", model: "", runId: null,
    state: "idle", updatedAt: 0, forkOperationId: crypto.randomUUID(),
  };
  const db = new Database(":memory:");
  db.append([{ type: "conversation", conversation: chat }]);
  const storage = { ...bounded(db, 8), forkOperation: async () => {
      if (lookup === "rejected") throw new Error("fixture fork lookup rejected");
      return null;
    },
  } as unknown as AsyncPersistence;
  const engine = new Engine(storage, {}, { defaultCwd: cwd, history: () => ({ instruction: "", env: {}, revoke() {} }) });
  try {
    await engine.init();
    const host = (engine as unknown as { orchestraHost(): { forkReady(id: string): boolean } }).orchestraHost();
    expect(host.forkReady(chat.id)).toBe(false);
  } finally {
    await engine.close();
    db.close();
  }
});
