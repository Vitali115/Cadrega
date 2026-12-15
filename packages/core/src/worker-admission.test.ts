import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { startWithStorage } from "./startup-read";
import { Database } from "../../persistence/src/database";
import { STORAGE } from "./orchestra.harness";
import { Storage, type AsyncPersistence } from "../../persistence/src/client";
import { WorkspaceWorker } from "../../workspace/src/client";
import { UsageScanner } from "./usage/scanner";
import { build } from "esbuild";
import { Worker } from "node:worker_threads";
import { fork } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import type { Conversation } from "@cadrega/contracts";
import { Client } from "@cadrega/client";
import { Engine } from "./engine";

const worker = (source: string) => new URL(`data:text/javascript,${encodeURIComponent(
  'import {parentPort,workerData} from "node:worker_threads";\n' + source,
)}`);
afterEach(() => { vi.useRealTimers(); });

it("keeps the workspace and usage workers' refusal contracts at 1024 and 64", async () => {
  const replies = worker('parentPort.on("message", m => parentPort.postMessage({id:m.id,result:[]}))');
  const workspace = new WorkspaceWorker(replies, tmpdir());
  const usage = new UsageScanner(replies, { ledgerPath: "unused" });
  try {
    const calls = [...Array.from({ length: 1024 }, () => workspace.listFiles(".")),
      ...Array.from({ length: 64 }, () => usage.spent([], []))];
    const overflow = [workspace.listFiles("."), usage.spent([], [])];
    expect(await Promise.allSettled(overflow)).toEqual([
      { status: "rejected", reason: new Error("Workspace queue is full") },
      { status: "rejected", reason: new Error("Usage queue is full") },
    ]);
    await Promise.all(calls);
  } finally { await Promise.all([workspace.close(), usage.close()]); }
});

it("drains accepted writes to SQLite at quit and reopens 1,000 started chats", async () => {
  const dir = await mkdtemp(join(tmpdir(), "worker-drain-"));
  const path = join(dir, "test.sqlite");
  const entry = join(dir, "worker.cjs");
  let storage: Storage | undefined;
  try {
    await build({ entryPoints: ["packages/persistence/src/worker.ts"], outfile: entry, bundle: true, platform: "node" });
    storage = new Storage(path, entry);
    const parent = randomUUID();
    const chats: Conversation[] = Array.from({ length: 1000 }, (_, i) => ({
      id: randomUUID(), title: String(i), cwd: dir, provider: "demo", model: "", runId: null, state: "idle", updatedAt: i,
      orchestra: { parent, root: parent, depth: 1, key: String(i), context: "prompt" },
    }));
    const sends = vi.spyOn(Worker.prototype, "postMessage");
    const writes = chats.map(conversation => storage!.append([{ type: "conversation", conversation }]));
    expect(sends).toHaveBeenCalledTimes(128);
    sends.mockRestore();
    const drainStarted = performance.now();
    const closing = storage.close();
    await expect(storage.append([])).rejects.toThrow("closing");
    const saved = await Promise.all(writes);
    await closing;
    console.info("SQLite close with 1,000 pending writes (ms)", Math.round(performance.now() - drainStarted));
    expect(saved.map(([event]) => event!.seq)).toEqual(chats.map((_, i) => i + 1));

    storage = new Storage(path, entry);
    const engine = new Engine(storage, {}, { defaultCwd: dir, history: () => ({ instruction: "", env: {}, revoke() {} }) });
    storage.onFailure(error => engine.storageFailed(error));
    try {
      const start = performance.now();
      await engine.init();
      console.info(`Real worker Engine.init with 1,000 started chats: ${Math.round(performance.now() - start)} ms`);
      expect([...engine.conversations.keys()].sort()).toEqual(chats.map(c => c.id).sort());
      await engine.request({ method: "conversation.create", provider: "demo", cwd: dir, title: "After restart" });
      await engine.flush();
    } finally { await engine.close(); }
    const cleanStarted = performance.now();
    await storage.close();
    console.info("Clean SQLite close (ms)", Math.round(performance.now() - cleanStarted));
    storage = undefined;
  } finally {
    vi.restoreAllMocks();
    await storage?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it("a silent storage read notifies the engine once and every accepted write settles", async () => {
  vi.useFakeTimers();
  const storage = new Storage("unused", worker('parentPort.on("message", () => {})'));
  const engine = new Engine(storage, {}, { defaultCwd: "/tmp", history: () => ({ instruction: "", env: {}, revoke() {} }) });
  storage.onFailure(error => engine.storageFailed(error));
  const notice = vi.fn();
  engine.listeners.add(notice);
  const client = new Client({
    request: async command => { throw new Error(`Unexpected refresh: ${command.method}`); },
    subscribe: listener => {
      engine.listeners.add(listener);
      return () => { engine.listeners.delete(listener); };
    },
  });
  const startup = engine.init();
  await vi.advanceTimersByTimeAsync(0); // boot has posted its list read
  const calls = Promise.allSettled([startup, ...Array.from({ length: 140 }, () => storage.append([]))]);
  try {
    await vi.advanceTimersByTimeAsync(60_000);
    const results = await calls;
    expect(results.every(r => r.status === "rejected" && r.reason === (results[0] as PromiseRejectedResult).reason)).toBe(true);
    expect(storage.unconfirmedWrites).toBe(127); // the other posted request was the startup read
    expect(storage.unsentWrites).toBe(13);
    expect(notice).toHaveBeenCalledTimes(1);
    expect(client.error.get()).toContain("L'archivio non risponde");
    expect(engine.sharedState()).toEqual([{ type: "reset", error: client.error.get() }]);
    expect(engine.storageFailure).toBe((results[0] as PromiseRejectedResult).reason);
    expect(notice).toHaveBeenCalledWith({ type: "reset", error: expect.stringContaining("archivio non risponde") });
    await expect(engine.request({ method: "accounts.list" })).rejects.toThrow("archivio non risponde");
  } finally { await storage.close().catch(() => {}); }
});

for (const optional of ["execution summary", "starter's last turn"] as const) {
  it(`startup still opens a chat when an optional ${optional} read is rejected`, async () => {
    const parent = randomUUID();
    const child = randomUUID();
    const dir = tmpdir();
    const failure = new Error("fixture: secondary query rejected, worker still answers");
    const chat = (id: string): Conversation => ({
      id, title: id, cwd: dir, provider: "demo", model: "", runId: null, state: "idle", updatedAt: 0,
      ...(id === child ? { orchestra: { parent, root: parent, depth: 1, key: "fixture", context: "prompt" } } : {}),
    });
    const db = new Database(":memory:");
    db.append([parent, child].map(id => ({ type: "conversation", conversation: chat(id) })));
    const storage = Object.fromEntries(STORAGE.map(method => [method, async (...args: unknown[]) => {
      if (method === "turns" && args[2] === 1 && optional === "starter's last turn") throw failure;
      if (method === "executions" && optional === "execution summary") throw failure;
      return (db as any)[method](...args);
    }])) as AsyncPersistence;
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const engine = new Engine(storage, {}, { defaultCwd: dir, history: () => ({ instruction: "", env: {}, revoke() {} }) });
    try {
      await expect(engine.init()).resolves.toBeUndefined();
      expect(engine.conversations.has(child)).toBe(true);
      expect(engine.storageFailure).toBeUndefined();
      // The chat is named by its physical key (here equal to its id); the caught value is not logged.
      expect(warning).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(optional === "execution summary" ? child : parent));
      expect(String(warning.mock.calls[0]![0])).not.toContain(failure.message);
    } finally {
      warning.mockRestore();
      try { await engine.close(); } finally { db.close(); }
    }
  });
}

it("replays a committed ingress after the owning process dies before projection or acknowledgement", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cut-storage-close-"));
  const path = join(dir, "test.sqlite");
  const admission = join(dir, "admission.cjs");
  const workerEntry = join(dir, "worker.cjs");
  let child: ReturnType<typeof fork> | undefined, storage: Storage | undefined;
  try {
    await build({
      entryPoints: ["packages/persistence/src/worker.ts"],
      outfile: workerEntry,
      bundle: true,
      platform: "node",
    });
    // Only the barrier is synthetic. The product worker handles both appends and its
    // caller is draining the real request queue when the owning process is killed.
    const paused = join(dir, "paused-worker.cjs");
    const bundle = (contents: string, outfile: string) =>
      build({
        stdin: { contents, resolveDir: process.cwd() },
        outfile,
        bundle: true,
        platform: "node",
      });
    await bundle(
      `
      const { Database } = require("./packages/persistence/src/database");
      const replay = Database.prototype.replayIngress;
      Database.prototype.replayIngress = function () {
        if (this.db.prepare("SELECT 1 FROM event_ingress LIMIT 1").get()) {
          require("node:fs").writeSync(1, "admitted\\n");
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
        }
        return replay.call(this);
      };
      require("./packages/persistence/src/worker");
    `,
      paused,
    );
    await bundle(
      `
      const { Storage } = require("./packages/persistence/src/client");
      const storage = new Storage(process.argv[2], process.argv[3]);
      for (const id of ["durable", "never-admitted"]) {
        storage.append([{type:"conversation", conversation:{id, cwd:"/fixture", title:"Saved", provider:"demo", updatedAt:1}}]);
      }
      storage.close();
    `,
      admission,
    );
    child = fork(admission, [path, paused], {
      stdio: ["ignore", "pipe", "ignore", "ipc"],
      execArgv: [],
    });
    const exited = once(child, "exit");
    const [checkpoint] = await Promise.race([
      once(child.stdout!, "data", { signal: AbortSignal.timeout(5000) }),
      exited.then(() => ["unexpected early exit"]),
    ]);
    expect(String(checkpoint).trim()).toBe("admitted");
    child.kill("SIGKILL");
    await exited;
    storage = new Storage(path, workerEntry);
    expect((await storage.conversation("durable"))?.title).toBe("Saved");
    expect(await storage.conversation("never-admitted")).toBeNull();
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
    await storage?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it.each([
  ["conversations", "INSERT INTO conversations VALUES(?, ?, 1)", "{", "JSON non valido"],
  ["outbox", "INSERT INTO outbox VALUES(?, 'queued', ?)", "null", "oggetto JSON"],
  ["pending_questions", "INSERT INTO pending_questions VALUES(?, ?)", '{}', "approval.id"],
])("names the invalid %s row in the log and in a late window without opening the engine", async (table, insert, data, problem) => {
  const dir = await mkdtemp(join(tmpdir(), "bad-startup-record-"));
  const path = join(dir, "cadrega.sqlite"), entry = join(dir, "worker.cjs"), id = randomUUID();
  let storage: Storage | undefined, engine: Engine | undefined;
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    new Database(path).close();
    const fixture = new DatabaseSync(path);
    fixture.prepare(insert!).run(id, data!);
    fixture.close();
    await build({ entryPoints: ["packages/persistence/src/worker.ts"], outfile: entry, bundle: true, platform: "node" });
    storage = new Storage(path, entry);
    engine = new Engine(storage, {}, { defaultCwd: dir, history: () => ({ instruction: "", env: {}, revoke() {} }) });
    const output = await open(join(dir, "core.log"), "a", 0o600);
    try { await startWithStorage(engine, storage, path, join(dir, "core.log"), output.fd); }
    finally { await output.close(); }
    const notice = engine.storageFailure!.message;
    for (const part of ["Cadrega non può aprire l'archivio", table, id, problem, path, join(dir, "core.log")])
      expect(notice).toContain(part);
    // The log carries the fixed words and the row's diagnosis, not the error object.
    expect(log.mock.calls.flat().map(String)).toContainEqual(expect.stringMatching(new RegExp(`^Storage unavailable during startup: tabella ${table}, riga "${id}": `)));
    expect(engine.sharedState()).toEqual([{ type: "reset", error: notice }]);
    await expect(engine.request({ method: "bootstrap" })).rejects.toThrow(notice);
  } finally {
    await engine?.close().catch(() => {});
    await storage?.close().catch(() => {});
    log.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});
