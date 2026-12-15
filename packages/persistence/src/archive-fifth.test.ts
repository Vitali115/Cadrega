import compaction from "./fixtures/compaction-events.json";
import deadline from "./fixtures/deadline.json";
import { LegacyArchive } from "./fixtures/legacy-archive";
// The fifth reading's reproducers (review-tests/coda-riga-fifth-head.test.ts), tracked with their
// decided outcomes, and the dedicated tests of inherited mechanism C2 (queue compaction).
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { Engine } from "../../core/src/engine";
import { startWithStorage } from "../../core/src/startup-read";
import { Storage } from "./client";
import { Database } from "./database";
import { InvalidStorageRow, physicalLabel } from "./decode";
import { fromStorageReply, storageReplyFailure } from "./errors";
// @ts-expect-error Plain JavaScript shared with the recorder.
import { durable, sameResult } from "../../../scripts/archive-oracle/trials.mjs";

type Build = { Database: typeof Database; Engine: typeof Engine; Storage: typeof Storage; worker: string };
const scratch = mkdtempSync(join(tmpdir(), "archive-fifth-"));
const marker = "PRIVATE_ARCHIVE_FIXTURE";
let current: Build;
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

beforeAll(async () => {
  const worker = join(scratch, "current-worker.cjs");
  await build({ entryPoints: ["packages/persistence/src/worker.ts"], outfile: worker, bundle: true, platform: "node", logLevel: "silent" });
  current = { Database, Engine, Storage, worker };
}, 120_000);

const sqlOf = (db: Database) => (db as unknown as { db: DatabaseSync }).db;
const chat = (id: string, extra: Record<string, unknown> = {}) => ({ id, cwd: "/fixture", title: "fixture", model: "fixture", provider: "demo", createdAt: 1, updatedAt: 1, state: "idle", runId: null, ...extra });
const path = (name: string) => join(scratch, name + ".sqlite");
function seed(file: string, configure: (sql: DatabaseSync) => void) {
  const db = new LegacyArchive(file);
  try { configure(db.db); } finally { db.close(); }
}
const putChat = (sql: DatabaseSync, id: string, extra: Record<string, unknown> = {}) =>
  sql.prepare("INSERT INTO conversations VALUES(?,?,1)").run(id, JSON.stringify(chat(id, extra)));
function check(file: string, ...flags: string[]) {
  return spawnSync(process.execPath, ["scripts/archive-check.mjs", "--all", "--full-copy", ...flags, file], { encoding: "utf8", timeout: 60_000, env: { ...process.env, TMPDIR: scratch } });
}
const records = (result: { stdout: string }) => result.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
/** A real start: the build's Storage client and worker, its Engine; every output captured. */
async function realStart(product: Build, file: string, options: Record<string, unknown> = {}) {
  const said: string[] = [];
  const spies = (["warn", "error", "log", "info"] as const).map(level => vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
    said.push(args.map(a => a instanceof Error ? `${a.message} ${String((a.cause as Error | undefined)?.message ?? "")} ${a.stack ?? ""}` : String(a)).join(" "));
  }));
  const store = new product.Storage(file, product.worker);
  const engine = new product.Engine(store as never, {}, { defaultCwd: scratch, ...options } as never) as Engine;
  let status = "completed", message = "";
  try {
    await startWithStorage(engine, store as Storage, file);
    if (engine.storageFailure) throw engine.storageFailure;
  } catch (error) {
    status = "threw";
    message = `${(error as Error).message} ${String(((error as Error).cause as Error | undefined)?.message ?? "")}`;
  } finally {
    await engine.close().catch(() => {});
    await store.close().catch(() => {});
    for (const spy of spies) spy.mockRestore();
  }
  return { status, message, said: said.join("\n") };
}

it("keeps a dropped stale admitted event's warning free of the turn's status in the real worker's own stderr", async () => {
  const file = path("stale-log");
  seed(file, sql => {
    putChat(sql, "chat");
    sql.prepare("INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,data) VALUES('turn','chat','run',?,1,1,?)")
      .run(marker, JSON.stringify({ id: "turn", conversationId: "chat", selection: { provider: "demo" }, status: "completed" }));
    sql.prepare("INSERT INTO event_ingress(event_id,data) VALUES('ingress',?)")
      .run(JSON.stringify({ type: "item.delta", conversationId: "chat", itemId: "item", context: { turnId: "turn", runId: "run" }, text: marker }));
  });
  const stderr = async (worker: string) => {
    const copy = join(scratch, "stale-" + Math.random().toString(36).slice(2) + ".sqlite");
    writeFileSync(copy, readFileSync(file));
    const thread = new Worker(worker, { workerData: { path: copy }, stderr: true });
    let log = "";
    thread.stderr!.setEncoding("utf8").on("data", chunk => { log += chunk; });
    try {
      thread.postMessage({ id: 3, method: "questions", args: [] });
      await once(thread, "message");
    } finally { await thread.terminate(); }
    return log;
  };
  const now = await stderr(current.worker);
  expect(now).toContain("Dropping an admitted event: its turn has ended (tabella event_ingress, riga \"1\")");
  expect(now).not.toContain(marker);
});

it("keeps the installed falsy-identifier outbox lookup during replay: rejected, ingress pending", () => {
  function trial(Db: typeof Database) {
    const db = new Db(":memory:");
    try {
      const sql = sqlOf(db);
      sql.prepare("INSERT INTO outbox VALUES('old','queued',?)").run(JSON.stringify({ id: "old", conversationId: "chat", revision: 1, state: "queued" }));
      sql.prepare("INSERT INTO event_ingress(event_id,data) VALUES('ingress',?)")
        .run(JSON.stringify({ type: "outbox.updated", conversationId: "chat", message: { id: "", conversationId: "chat", revision: 1, state: "queued" } }));
      let error;
      try { db.replayIngress(false); } catch (caught) { error = (caught as Error).message; }
      return { error, ingress: sql.prepare("SELECT count(*) n FROM event_ingress").get()?.n };
    } finally { db.close(); }
  }
  expect(trial(Database)).toEqual({ error: expect.stringContaining("tabella event_ingress, riga \"1\""), ingress: 1 });
});

it("keeps the installed conversion of a column the installed read already selects", () => {
  function trial(Db: typeof Database) {
    const db = new Db(":memory:");
    try {
      const sql = sqlOf(db);
      sql.exec("DROP TABLE fork_operations; CREATE TABLE fork_operations(id TEXT PRIMARY KEY,conversation_id,data TEXT NOT NULL)");
      sql.prepare("INSERT INTO fork_operations VALUES('operation',?,?)").run(9007199254740993n, '{"history":{"copied":0,"total":1}}');
      try { db.recover(); return "completed"; } catch (error) { return (error as Error).message; }
    } finally { db.close(); }
  }
  expect(trial(Database)).toMatch(/represented as a JavaScript number/);
});

it("stops on a legacy Bot's numeric cwd under the product's options, and the checker says so", async () => {
  const file = path("malformed-bot");
  seed(file, sql => putChat(sql, "bot", { bot: { name: "Bot", label: "", description: "" }, cwd: 7 }));
  const options = { botsRoot: join(scratch, "bots"), legacyBotsRoot: join(scratch, "legacy-bots") };
  expect((await realStart(current, file, options)).status).toBe("threw");
  const result = check(file, "--demo=1");
  expect(result.status, result.stdout + result.stderr).toBe(1);
  expect(records(result)).toContainEqual(expect.objectContaining({ effect: "stops the start", table: "conversations", key: "bot" }));
});

it("names the row, not the cwd, when a Bot's workspace exists in both places, and nowhere prints the cwd", async () => {
  const file = path("bot-collision");
  const legacyBotsRoot = join(scratch, "legacy-" + marker), botsRoot = join(scratch, "target");
  mkdirSync(join(legacyBotsRoot, "bot"), { recursive: true });
  mkdirSync(join(botsRoot, "bot"), { recursive: true });
  seed(file, sql => putChat(sql, "bot", { bot: { name: "Bot", label: "", description: "" }, cwd: join(legacyBotsRoot, "bot") }));
  const options = { botsRoot, legacyBotsRoot };
  const now = await realStart(current, file, options);
  expect(now.status).toBe("threw");
  expect(now.message).toContain("tabella conversations, riga \"bot\": A Bot's workspace exists in both places");
  expect(now.message + now.said).not.toContain(marker);
});

it("keeps the Engine's start silent about a value Node's own error quotes (a cwd with the marker and a NUL byte)", async () => {
  // Condition 2 of the boundary design: the very value that makes the Engine's start throw carries
  // the marker, and Node's error message quotes it (ERR_INVALID_ARG_VALUE on a path with a NUL).
  const file = path("bot-nul");
  const legacyBotsRoot = join(scratch, "legacy-nul"), botsRoot = join(scratch, "target-nul");
  const id = "bot\u0000" + marker;
  seed(file, sql => sql.prepare("INSERT INTO conversations VALUES(?,?,1)").run("bot-row", JSON.stringify(chat(id, { bot: { name: "Bot", label: "", description: "" }, cwd: join(legacyBotsRoot, id) }))));
  const options = { botsRoot, legacyBotsRoot };
  const now = await realStart(current, file, options);
  expect(now.status).toBe("threw");
  expect(now.message).toContain("tabella conversations, riga \"bot-row\": A Bot's workspace could not be moved");
  expect(now.message + now.said).not.toContain(marker);
  const result = check(file, "--demo=1", "--data-dir=" + join(legacyBotsRoot, ".."), "--bots-dir=" + botsRoot);
  expect(result.stdout + result.stderr).not.toContain(marker);
});

it("stops where the base stops when a scores container is malformed before a malformed question (C1)", async () => {
  const file = path("scores-first");
  seed(file, sql => {
    putChat(sql, "chat", { scores: {} });
    sql.exec("INSERT INTO pending_questions VALUES('question','{')");
  });
  const now = await realStart(current, file);
  expect(now).toMatchObject({ status: "threw", message: expect.stringContaining("tabella conversations, riga \"chat\"") });
});

it("names the physical key when a deep session binding stops the checker's real start", () => {
  const file = path("deep-binding");
  seed(file, sql => {
    putChat(sql, "chat");
    sql.prepare("INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,session_binding_id,data) VALUES('turn','chat','run','completed',1,1,'binding',?)").run(JSON.stringify({
      id: "turn", conversationId: "chat", selection: { provider: "demo" }, workspace: "/fixture", providerInstanceId: "demo:default", status: "completed", sessionBindingId: "binding",
    }));
    sql.prepare("INSERT INTO session_bindings VALUES('binding','chat','demo','demo:default','/fixture',1,1,?)").run('{"bindingId":"binding","conversationId":"chat","unused":' + "[".repeat(12_000) + "0" + "]".repeat(12_000) + "}");
  });
  const result = check(file, "--demo=1");
  expect(result.status, result.stdout + result.stderr).toBe(1);
  expect(records(result)).toContainEqual(expect.objectContaining({ effect: "stops the start", table: "session_bindings", key: "binding" }));
});

it("withholds a verdict that depends on Demo when Demo is not given, and follows the given one", async () => {
  const file = path("demo-dependent");
  seed(file, sql => putChat(sql, "chat", { inbox: "text in an invalid inbox container" }));
  expect((await realStart(current, file)).status).toBe("completed");
  const unknown = check(file);
  expect(unknown.status, unknown.stderr).toBe(2);
  expect(records(unknown).some(r => r.effect === "stops the start")).toBe(false);
  expect(records(unknown)).toContainEqual(expect.objectContaining({ kind: "configuration" }));
  expect(records(check(file, "--demo=0")).some(r => r.effect === "stops the start")).toBe(false);
  expect(records(check(file, "--demo=1")).some(r => r.effect === "stops the start")).toBe(true);
});

it("does not claim a loop when a new installed cursor ends on a row seen inside an earlier page", async () => {
  const file = path("interior-cursor");
  seed(file, sql => {
    const id = (i: number) => "chat" + String(i).padStart(3, "0");
    sql.exec("BEGIN");
    for (let i = 0; i < 700; i++) putChat(sql, id(i), { id: i === 255 ? id(400) : i === 656 ? id(130) : id(i) });
    sql.exec("COMMIT");
  });
  expect((await realStart(current, file)).status).toBe("completed");
  expect(records(check(file, "--demo=1")).filter(r => r.kind === "inventory-notice")).toEqual([]);
});

it("keeps the backup named on the command line even inside a directory with an abandoned checker's marker", () => {
  const room = mkdtempSync(join(scratch, "cadrega-archive-check-"));
  const file = join(room, "named-backup.sqlite");
  seed(file, sql => putChat(sql, "chat"));
  for (const extra of [[], ["--remove-abandoned"]]) {
    check(file, ...extra);
    expect(existsSync(file)).toBe(true);
  }
});

// C2: compaction of exhausted queue ranks. It adds whole conversation events and shifts
// every later sequence number, so the seeded run cannot admit it by path: these tests cover it.
async function compacted(product: Build, name: string) {
  const file = path(name);
  seed(file, sql => putChat(sql, "chat", { scores: [{ id: "score", title: "ended score", tasks: [], endedAt: 8, createdAt: Number.MAX_SAFE_INTEGER - 1, onFailure: "continue", tell: "end" }] }));
  expect((await realStart(product, file)).status).toBe("completed");
  const sql = new DatabaseSync(file, { readOnly: true });
  try {
    return {
      file,
      order: JSON.parse(String(sql.prepare("SELECT data FROM conversations WHERE id='chat'").get()?.data)).scores[0].order,
      events: sql.prepare("SELECT data FROM events ORDER BY seq").all().map(row => JSON.parse(String(row.data))),
    };
  } finally { sql.close(); }
}
it("compacts an exhausted rank and writes the expected conversation events", async () => {
  const now = await compacted(current, "compaction");
  expect(now.order).toBe(0);
  const strip = (event: any) => JSON.stringify({ ...event, eventId: undefined, occurredAt: undefined, conversation: event.conversation && { ...event.conversation, updatedAt: undefined, scores: event.conversation.scores?.map((s: any) => ({ ...s, order: undefined })) } });
  expect(now.events.map(event => JSON.parse(strip(event)))).toEqual(compaction.events);
  const extra = now.events.slice(compaction.priorCount);
  expect(extra.length).toBeGreaterThan(0);
  const stored = chat("chat", { scores: [{ id: "score", title: "ended score", tasks: [], endedAt: 8, createdAt: Number.MAX_SAFE_INTEGER - 1, onFailure: "continue", tell: "end" }] });
  // (canSteer: the Engine's own runtime field, written with every snapshot it makes.)
  const rankless = (c: any) => JSON.stringify({ ...c, updatedAt: undefined, canSteer: undefined, scores: c.scores?.map((s: any) => ({ ...s, order: undefined })) });
  for (const event of extra) {
    expect(event.type).toBe("conversation");
    expect(rankless(event.conversation)).toBe(rankless(stored));
  }
});
it("C2 way back: restarts an archive after compacting its ranks", async () => {
  const { file } = await compacted(current, "c2-way-back");
  expect((await realStart(current, file)).status).toBe("completed");
});

// The inherited transport defect at its real deadline (60 s, not a parameter of the client): both
// builds wait it out and fold the same journal meanwhile. Opt-in for its minute.
it.skipIf(!process.env.ARCHIVE_CHECK_FULL_DEADLINE)("waits the full request deadline and folds the journal as recorded", async () => {
  async function trial(product: Build, name: string) {
    const file = path(name);
    seed(file, sql => {
      putChat(sql, "chat");
      const turn = JSON.stringify({ id: "deep-turn", conversationId: "chat", runId: "run", status: "completed", selection: { provider: "demo" } }).slice(0, -1) + ',"unused":' + "[".repeat(12_000) + "0" + "]".repeat(12_000) + "}";
      sql.prepare("INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,data) VALUES('deep-turn','chat','run','completed',1,4,?)").run(turn);
      const put = sql.prepare("INSERT INTO events(conversation_id,event_id,data) VALUES('chat',?,?)");
      put.run("start", JSON.stringify({ type: "item.start", item: { id: "item" } }));
      for (const [index, text] of ["one", "two", "three"].entries())
        put.run("part-" + index, JSON.stringify({ type: "item.part", itemId: "item", part: { id: "part" }, schemaVersion: 2, operation: "append", baseRevision: index, revision: index + 1, text }));
    });
    const started = performance.now();
    const outcome = await realStart(product, file);
    expect(performance.now() - started).toBeGreaterThanOrEqual(59_900);
    const sql = new DatabaseSync(file, { readOnly: true });
    try { return { status: outcome.status, folds: sql.prepare("SELECT * FROM journal_folds ORDER BY turn_id").all(), events: sql.prepare("SELECT seq,event_id,data FROM events ORDER BY seq").all() }; }
    finally { sql.close(); }
  }
  expect(await trial(current, "deadline")).toEqual(deadline);
}, 90_000);

it("does not take an oracle numeric tag for a stored record, nor collapse duplicate JSON keys in durable bytes", () => {
  expect(sameResult(Infinity, { oracleNumber: "Infinity" })).toBe(false);
  expect(sameResult(-0, 0)).toBe(false);
  const snapshot = (raw: string) => {
    const db = new Database(":memory:");
    try {
      sqlOf(db).prepare("INSERT INTO conversations VALUES('chat',?,1)").run(raw);
      return durable(sqlOf(db));
    } finally { db.close(); }
  };
  expect(snapshot('{"id":"chat","createdAt":1,"createdAt":2}')).not.toEqual(snapshot('{"id":"chat","createdAt":2}'));
});

it("keeps a positive-exponent REAL key through the worker's failure reply, and runs no proxy trap on a key", () => {
  const initial = new InvalidStorageRow("conversations", 1e300, "reason");
  const roundTrip = fromStorageReply(structuredClone(storageReplyFailure(initial))) as InvalidStorageRow;
  expect(roundTrip.key).toBe("1e+300");
  let trapped = false;
  const key = new Proxy({}, { getPrototypeOf() { trapped = true; return null; } });
  expect(physicalLabel("conversations", key)).toBe("oggetto");
  expect(trapped).toBe(false);
});
