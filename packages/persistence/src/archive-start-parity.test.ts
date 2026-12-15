import bootResults from "./fixtures/boot-results.json";
import generatedStarts from "./fixtures/generated-starts.json";
import { LegacyArchive } from "./fixtures/legacy-archive";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
// @ts-expect-error The same generator runs in the standalone recorder.
import { makeInput,startTrial,countFamilies,marker } from "../../../scripts/archive-oracle/generated.mjs";
import { Storage } from "./client";
import { startWithStorage } from "../../core/src/startup-read";
import { Engine } from "../../core/src/engine";
import { Database } from "./database";
import { diagnosticJSON, InvalidStorageRow, unclonable } from "./decode";
import type { InventoryCursor } from "./inventory";
import { explainFailure } from "./explain-failure";
import { storageReplyFailure } from "./errors";

const scratch = mkdtempSync(join(tmpdir(), "coda-fourth-tests-"));
const raw = (db: Database) => (db as unknown as { db: import("node:sqlite").DatabaseSync }).db;
const clean = process.execPath;
const diskOnlyOptions = {defaultCwd:"/fixture"} as ConstructorParameters<typeof Engine>[2];
const chat = (id: string) => ({ id, cwd: "/fixture", title: "fixture", provider: "demo", model: "fixture", updatedAt: 1, state: "idle", runId: null, createdAt: 1 });
const currentWorker = join(scratch, "current-worker.cjs");
beforeAll(async () => {
  await build({ entryPoints: ["packages/persistence/src/worker.ts"], outfile: currentWorker, bundle: true, platform: "node", logLevel: "silent" });
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function mem<T>(Db: typeof Database, use: (db: Database) => T) {
  const db = new Db(":memory:");
  try { return use(db); } finally { db.close(); }
}

function outcome(use: () => unknown) {
  try { use(); return "completed"; }
  catch (error) { return (error as Error).message; }
}

function putChat(db: Database, data: unknown, id: string | Uint8Array | null = "chat") {
  raw(db).prepare("INSERT INTO conversations VALUES(?,?,1)").run(id, typeof data === "string" ? data : JSON.stringify(data));
}

function putEvent(db: Database, data: string) {
  raw(db).prepare("INSERT INTO events(conversation_id,data,event_id) VALUES('chat',?,'event')").run(data);
}

async function boot(Db: typeof Database, Product: typeof Engine, setup: (db: Database) => void) {
  const db = new Db(":memory:");
  const storage = Object.fromEntries(["inventoryPage","append","turns","session","questions","outbox","executions","forkOperation","locate"].map(method =>
    [method, async (...args: unknown[]) => (db as any)[method](...args)]));
  const engine = new Product(storage as never, {}, diskOnlyOptions);
  try {
    setup(db);
    db.replayIngress(false);
    db.recover();
    await engine.init();
    return { status: "completed", chats: [...engine.conversations] };
  } catch (error) {
    return { status: "threw", error: (error as Error).message };
  } finally { await engine.close(); db.close(); }
}

const bootNew = (setup: (db: Database) => void) => boot(Database, Engine, setup);

it("keeps SQLite's inventory failure when a conversation has a deeply nested unused field", async () => {
  const setup = (db: Database) => putChat(db, JSON.stringify(chat("chat")).slice(0,-1) +
    ',"unused":' + "[".repeat(12_000) + "0" + "]".repeat(12_000) + "}");
  expect((await bootNew(setup)).status).toBe("threw");
});

it("reads the first event's timestamp at the installed boundary when createdAt is explicit null", async () => {
  const setup = (db: Database) => {
    putChat(db, { ...chat("chat"), createdAt: null });
    putEvent(db, "{bad-event");
  };
  expect((await bootNew(setup)).status).toBe("threw");
});

it("keeps the installed JSON5 timestamp fallback for a conversation's first event", async () => {
  const setup = (db: Database) => {
    putChat(db, { ...chat("chat"), createdAt: undefined });
    putEvent(db, "{conversation:{updatedAt:23,},}");
  };
  const old = bootResults.json5Timestamp;
  expect(old).toMatchObject({ status: "completed", chats: [["chat", { createdAt: 23 }]] });
  expect(await bootNew(setup)).toEqual(old);
});

it("keeps SQLite first-key semantics for duplicate createdAt in the inventory lookup", async () => {
  const setup = (db: Database) => {
    putChat(db, JSON.stringify(chat("chat")).slice(0,-1) + ',"createdAt":null}');
    putEvent(db, "{bad-event");
  };
  expect((await bootNew(setup)).status).toBe("completed");
});

it("returns stored conversations and turns without display defaults, as the installed reads did", async () => {
  // An earlier D added a group budget, Bot labels and turn selection fields at the read.
  const setup = (db: Database) => {
    putChat(db, { ...chat("chat"), group: { members: [], provider: "demo" }, bot: { instructions: "synthetic" } });
    raw(db).prepare("INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,data) VALUES('turn','chat','run','completed',1,1,?)")
      .run(JSON.stringify({ id:"turn", conversationId:"chat", runId:"run", status:"completed", selection:{ provider:"demo" }, workspace:"/fixture", native:{} }));
  };
  const old = bootResults.storedConversation;
  expect(old.status).toBe("completed");
  expect(await bootNew(setup)).toEqual(old);
  const read = (Db: typeof Database) => mem(Db, db => { setup(db); return { page: db.inventoryPage(), turns: db.turns("chat") }; });
  const installed = bootResults.storedReads;
  expect(installed.turns[0]!.selection).toEqual({ provider: "demo" });
  expect(read(Database)).toEqual(installed);
});

it("reads physical INTEGER keys past 2^53 without a failure the installed reads did not have", async () => {
  // node:sqlite refuses to read such an INTEGER as a number. The installed reads never selected
  // the key; D reads it to name a row, so it must read it as a BigInt.
  const untyped = (db: Database) => raw(db).exec("DROP TABLE conversations; CREATE TABLE conversations(id PRIMARY KEY,data TEXT NOT NULL,updated_at INTEGER NOT NULL)");
  const big = 9007199254740993n;
  const setup = (db: Database) => {
    untyped(db);
    raw(db).prepare("INSERT INTO conversations VALUES(?,?,1)").run(big, JSON.stringify({ ...chat("big"), runId: "run" }));
  };
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
  try {
    const old = bootResults.wideKey;
    expect(old).toMatchObject({ status: "completed", chats: [["big", { state: "interrupted" }]] });
    expect(await bootNew(setup)).toEqual(old);
  } finally { clock.mockRestore(); }
  // SQLite's own failure in the inventory read, then D's diagnostic read passes the key to its function.
  const named = (db: Database) => {
    untyped(db);
    raw(db).prepare("INSERT INTO conversations VALUES(?,?,1)").run(big, JSON.stringify(chat("big")).slice(0, -1) + ',"unused":' + "[".repeat(1200) + "]".repeat(1200) + "}");
  };
  expect(await bootNew(named)).toMatchObject({ status: "threw", error: expect.stringContaining(`tabella conversations, riga "${big}"`) });
  expect(mem(Database, db => { untyped(db); raw(db).prepare("INSERT INTO conversations VALUES(?,'{',1)").run(big); return outcome(() => db.recover()); }))
    .toContain(`tabella conversations, riga "${big}"`);
});

it("walks REAL and INTEGER physical keys once, in SQL order, without rounding a REAL at a page boundary", () => {
  mem(Database, db => {
    const sql = raw(db);
    sql.exec("DROP TABLE conversations; CREATE TABLE conversations(id PRIMARY KEY,data TEXT NOT NULL,updated_at INTEGER NOT NULL)");
    const put = sql.prepare("INSERT INTO conversations VALUES(?,?,1)");
    sql.exec("BEGIN");
    for (let i = 1; i <= 250; i++) put.run(i % 2 ? i / 2 : BigInt(i / 2), JSON.stringify(chat("n" + i)));
    // Values a double rounding would merge or reorder, around the 256-row boundary.
    for (const [i, key] of ([-0, 0.1, 0.30000000000000004, 9007199254740993n, 9007199254740994, 1e300, Infinity, null] as const).entries())
      put.run(key, JSON.stringify(chat("edge" + i)));
    sql.exec("COMMIT");
    const expected = sql.prepare("SELECT json_extract(c.data,'$.id') AS payload FROM conversations c ORDER BY c.id,c.rowid").all().map(r => r.payload);
    const seen: string[] = [];
    let after: InventoryCursor | string | undefined;
    for (let pages = 0; pages < 10; pages++) {
      const page = db.inventoryPage({ after });
      seen.push(...page.conversations.map(c => c.id));
      if (page.nextKey === undefined) break;
      after = page.nextKey;
    }
    expect(seen).toEqual(expected);
    expect(seen).toHaveLength(258);
    expect(new InvalidStorageRow("conversations", 0.30000000000000004, "x").key).toBe("0.30000000000000004");
    expect(new InvalidStorageRow("conversations", -0, "x").key).toBe("-0");
  });
});

it("reads inventory pages through the primary-key index as the installed query did, never a sort of every row", () => {
  // A temporary sort would compute json_extract for every row, not the 256 returned: a malformed
  // row on a later page would then stop the first page.
  mem(Database, db => {
    const sql = raw(db), texts = new Set<string>();
    const prepare = sql.prepare.bind(sql);
    const spy = vi.spyOn(sql, "prepare").mockImplementation((text: string) => {
      if (text.includes("FROM conversations c")) texts.add(text);
      return prepare(text);
    });
    try {
      putChat(db, chat("null"), null);
      for (let i = 0; i < 300; i++) putChat(db, chat("c" + i), "c" + String(i).padStart(3, "0"));
      putChat(db, chat("blob"), Uint8Array.of(1));
      let after: InventoryCursor | string | undefined;
      for (;;) { const page = db.inventoryPage({ after }); if (page.nextKey === undefined) break; after = page.nextKey; }
      db.inventoryPage({ after: { value: null, text: false, rowid: "1" } });
      db.inventoryPage({ after: { value: Uint8Array.of(1), text: false, rowid: "1" } });
    } finally { spy.mockRestore(); }
    expect(texts.size).toBeGreaterThanOrEqual(4);
    for (const text of texts) {
      const plan = sql.prepare("EXPLAIN QUERY PLAN " + text).all().map(r => String(r.detail)).join(" | ");
      expect(plan, text).toMatch(/^(SCAN|SEARCH) c USING INDEX sqlite_autoindex_conversations_1/);
      expect(plan, text).not.toContain("TEMP B-TREE");
    }
  });
});

it("leaves a turn nested past structured-clone depth unanswered, by messageerror, in the worker client", async () => {
  // Inherited: the worker serializes the reply, the core's deserialization overflows and Node emits
  // `messageerror`, which neither client handles; the request waits for its 60 s deadline.
  const path = join(scratch, "clone-depth.sqlite");
  const db = new Database(path);
  try {
    putChat(db, chat("chat"));
    raw(db).prepare("INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,data) VALUES('turn','chat','run','completed',1,1,?)")
      .run(JSON.stringify({ id: "turn", conversationId: "chat", runId: "run", status: "completed", selection: { provider: "demo" } }).slice(0, -1) + ',"extra":' + "[".repeat(12_000) + "0" + "]".repeat(12_000) + "}");
  } finally { db.close(); }
  // The request deadline (60 s) is not a parameter of the client: the event itself is asserted.
  const transport = async (client: Storage) => {
    const worker = (client as unknown as { worker: import("node:worker_threads").Worker }).worker;
    const event = once(worker, "messageerror").then(([error]) => (error as Error).constructor.name + ": " + (error as Error).message);
    let settled = "pending";
    void client.turns("chat", undefined, 20).then(() => { settled = "answered"; }, () => { settled = "rejected"; });
    try {
      const said = await Promise.race([event, new Promise<string>(done => setTimeout(() => done("no event"), 10_000))]);
      await new Promise(done => setTimeout(done, 200));
      return [said, settled];
    } finally {
      await worker.terminate();
      await client.close().catch(() => {});
    }
  };
  const expected = ["RangeError: Maximum call stack size exceeded", "pending"];
  expect(await transport(new Storage(path, currentWorker))).toEqual(expected);
}, 20_000);

it("checker names the turn whose value cannot cross the worker as the read that stops the start, without waiting", () => {
  const path = join(scratch, "clone-depth-check.sqlite");
  const db = new Database(path);
  try {
    putChat(db, chat("chat"));
    raw(db).prepare("INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,data) VALUES('deep-turn','chat','run','completed',1,1,?)")
      .run(JSON.stringify({ id: "deep-turn", conversationId: "chat", runId: "run", status: "completed", selection: { provider: "demo" } }).slice(0, -1) + ',"extra":' + "[".repeat(12_000) + "0" + "]".repeat(12_000) + "}");
  } finally { db.close(); }
  const result = spawnSync(process.execPath, ["scripts/archive-check.mjs", "--all", "--full-copy", path], { encoding: "utf8", timeout: 180_000 });
  expect(result.status, result.stderr).toBe(1);
  const rows = result.stdout.trim().split("\n").map(line => JSON.parse(line));
  expect(rows.filter(r => r.effect === "stops the start")).toEqual([expect.objectContaining({ kind: "diagnosis", start: "stops", table: "turns", key: "deep-turn", reason: unclonable("data") })]);
  expect(result.stderr).toContain("Il prodotto attenderebbe circa 60 s");
}, 60_000);

it("walks mixed TEXT and BLOB physical inventory keys once, including a BLOB page boundary", () => {
  mem(Database, db => {
    const sql = raw(db);
    sql.exec("BEGIN");
    putChat(db, chat("text"), "text");
    for (let i = 1; i <= 256; i++) putChat(db, chat("blob-" + i), Uint8Array.of(i >>> 8, i & 255));
    sql.exec("COMMIT");
    const one = db.inventoryPage({});
    expect(one.conversations).toHaveLength(256);
    const two = db.inventoryPage({ after: one.nextKey });
    expect(two.conversations).toHaveLength(1);
    expect(two.conversations.map(c => c.id)).toEqual(["blob-256"]);
    expect(db.inventoryPage({ after: two.nextKey }).conversations).toEqual([]);
  });
});

it("preserves the installed copying set's String semantics for a physical BLOB owner", () => {
  function trial(Db: typeof Database) {
    return mem(Db, db => {
      const sql = raw(db);
      sql.prepare("INSERT INTO fork_operations VALUES('fork',?,?)").run(Uint8Array.of(65), '{"id":"fork","history":{"copied":0,"total":1}}');
      sql.prepare("INSERT INTO workspace_diffs VALUES('run','65','turn',?)").run('{"runId":"run","conversationId":"65","turnId":"turn","state":"live","revision":1}');
      db.recover();
      return JSON.parse(String(sql.prepare("SELECT data FROM workspace_diffs").get()?.data)).state;
    });
  }
  expect(trial(Database)).toBe("live");
});

it("replays and removes an admitted sequence zero as the installed worker does", () => {
  function trial(Db: typeof Database) {
    return mem(Db, db => {
      const sql = raw(db);
      sql.prepare("INSERT INTO event_ingress(sequence,event_id,data) VALUES(0,'zero',?)").run(JSON.stringify({ type:"conversation", conversation:chat("chat"), schemaVersion:2, occurredAt:1, eventId:"zero" }));
      db.replayIngress(false);
      return [sql.prepare("SELECT count(*) AS n FROM conversations").get()?.n, sql.prepare("SELECT count(*) AS n FROM event_ingress").get()?.n];
    });
  }
  expect(trial(Database)).toEqual([1, 0]);
});

it("parses the whole ingress page before acting on a decoded row, preserving the first failure", () => {
  function trial(Db: typeof Database) {
    return mem(Db, db => {
      const put = raw(db).prepare("INSERT INTO event_ingress(sequence,event_id,data) VALUES(?,?,?)");
      put.run(1, "first", "null");
      put.run(2, "second", "{");
      return outcome(() => db.replayIngress(false));
    });
  }
  expect(trial(Database)).toContain('riga "2"');
});

it("parses all active outbox rows before filtering for sending, preserving the first failure", () => {
  function trial(Db: typeof Database) {
    return mem(Db, db => {
      const put = raw(db).prepare("INSERT INTO outbox VALUES(?,'sending',?)");
      put.run("first", "null");
      put.run("second", "{");
      return outcome(() => db.recover());
    });
  }
  expect(trial(Database)).toContain('riga "second"');
});

function checkFixture(name: string, setup: (db: Database) => void) {
  const path = join(scratch, name + ".sqlite");
  const db = new Database(path);
  try { setup(db); } finally { db.close(); }
  return spawnSync(clean, ["scripts/archive-check.mjs", "--all", "--full-copy", path], { encoding: "utf8" });
}

it("checker detects an engine failure while resolving a stored interrupted turn's resume workspace", async () => {
  const setup = (db: Database) => {
    putChat(db, { ...chat("chat"), cwd: 7 });
    const sql = raw(db);
    sql.prepare("INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,session_binding_id,data) VALUES('turn','chat','run','interrupted',1,1,'binding',?)")
      .run(JSON.stringify({ id:"turn", conversationId:"chat", runId:"run", status:"interrupted", selection:{provider:"demo"}, workspace:"/fixture", providerInstanceId:"demo:default", sessionBindingId:"binding", native:{} }));
    sql.prepare("INSERT INTO session_bindings VALUES('binding','chat','demo','demo:default','/fixture',1,1,?)")
      .run(JSON.stringify({ bindingId:"binding", conversationId:"chat" }));
  };
  expect((await bootNew(setup)).status).toBe("threw");
  const result = checkFixture("resume-failure", setup);
  expect(result.status, result.stdout + result.stderr).toBe(1);
});

it("checker does not print a logical identifier copied from the contents of a conversation row", async () => {
  const secret = "zz_TOP_SECRET_CONVERSATION_TEXT";
  const setup = (db: Database) => putChat(db, chat(secret));
  expect((await bootNew(setup)).status).toBe("completed");
  const result = checkFixture("copied-address", setup);
  expect(result.status, result.stderr).toBe(1); // The checker deliberately flags copied addresses.
  expect(result.stdout).not.toContain(secret);
});

it("the explainer does not invoke traps or getters on a caught error", () => {
  let traps = 0;
  const error = new Proxy(Object.create(null), { getPrototypeOf() { traps++; return null; }, get() { traps++; return undefined; } });
  explainFailure("turns","turn","{}", "data", error);
  storageReplyFailure(error);
  expect(traps).toBe(0);
});

it("scalar and composite address formatting does not interpret a hostile key as its own output", () => {
  const hostile = 'stringa di 99 caratteri';
  const raw = new InvalidStorageRow("turns", hostile, "reason");
  const replayed = InvalidStorageRow.fromDetails(structuredClone(raw.details));
  expect(raw.key).not.toBe(hostile);
  expect(replayed.details).toEqual(raw.details);
  const composite = new InvalidStorageRow("item_versions", ['"],[\n', 2], "reason");
  expect(InvalidStorageRow.fromDetails(structuredClone(composite.details)).details).toEqual(composite.details);
  expect(() => diagnosticJSON({ unused: "x".repeat(100_000) })).not.toThrow();
  expect(diagnosticJSON({ id: 1 })).toEqual({ id: 1 });
});

it("removes the private checker clone after SIGINT", async () => {
  const root = mkdtempSync(join(scratch, "interrupt-"));
  const tmp = join(root, "tmp");
  mkdirSync(tmp);
  const file = join(root, "backup.sqlite");
  const db = new Database(file);
  raw(db).exec("BEGIN");
  for (let i = 0; i < 6_000; i++) putChat(db, chat("chat-" + i), "chat-" + i);
  raw(db).exec("COMMIT");
  db.close();
  const child = spawn(clean, ["scripts/archive-check.mjs", "--all", "--full-copy", file], {
    env: { ...process.env, TMPDIR: tmp }, stdio: ["ignore", "ignore", "pipe"],
  });
  const finished = once(child, "close");
  let signalled = false;
  try {
    child.stderr!.on("data", () => {
      if (!signalled && (() => { try { return readdirSync(join(tmp, "cadrega-archive-check")); } catch { return []; } })().some(name => name.startsWith("run-")))
        signalled = child.kill("SIGINT");
    });
    await finished;
    expect(signalled).toBe(true);
    expect(readdirSync(join(tmp, "cadrega-archive-check"))).toEqual([]);
  } finally {
    if (child.signalCode === null && child.exitCode === null) child.kill("SIGKILL");
    await finished;
  }
}, 20_000);

it("keeps the first duplicate timestamp in a committed event when hydrating createdAt", async () => {
  const setup = (db: Database) => {
    putChat(db, { ...chat("chat"), createdAt: undefined });
    putEvent(db, '{"conversation":{"updatedAt":11,"updatedAt":22}}');
  };
  const old = bootResults.duplicateTimestamp;
  expect(old).toMatchObject({ status: "completed", chats: [["chat", { createdAt: 11 }]] });
  expect(await bootNew(setup)).toEqual(old);
});

it("preserves overflowed numeric owners when the recovery draft is applied", async () => {
  const setup = (db: Database) => {
    putChat(db, '{"id":1e400,"cwd":"/fixture","updatedAt":1,"runId":"run"}');
    putChat(db, chat("zz"), "zz");
  };
  expect((await bootNew(setup)).status).toBe("completed");
});

it("never includes payload chat ids in startup warnings written by the real worker and Engine", async () => {
  const secret = "zz_synthetic_prompt_body\nsecond_log_line";
  const path = join(scratch, "optional-warning.sqlite");
  const db = new Database(path);
  try {
    putChat(db, chat(secret));
    raw(db).prepare("INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,data) VALUES('physical-turn',?,'run','completed',1,1,'{')").run(secret);
  } finally { db.close(); }
  const storage = new Storage(path, currentWorker);
  const engine = new Engine(storage, {}, diskOnlyOptions);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await startWithStorage(engine, storage, path);
    expect(engine.storageFailure).toBeUndefined();
    expect([...engine.startupWarnings]).toEqual([expect.stringContaining('riga "physical-turn"')]);
    expect(warn.mock.calls.map(call => String(call[0])).join()).not.toContain(secret);
  } finally { warn.mockRestore(); await engine.close(); await storage.close(); }
});

it("reports both malformed rows even when redaction renders identifiers alike", () => {
  const result = checkFixture("collision", db => {
    putChat(db, "{", "x one");
    putChat(db, "{", "x two");
  });
  expect(result.status, result.stderr).toBe(1);
  expect(result.stdout.trim().split("\n")).toHaveLength(2);
});

it("keeps durable Orchestra inbox recovery equivalent on writer-accepted records", async () => {
  async function trial(Db: typeof Database, Product: typeof Engine) {
    const db = new Db(":memory:");
    const parent = chat("parent"), child = {
      ...chat("child"),
      orchestra: { parent: parent.id, root: parent.id, key: "task", depth: 1, context: "prompt" },
      inbox: [{ id:"inbox", text:"synthetic", from:parent.id, at:2, hop:1 }],
    };
    db.append([{ type:"conversation", conversation:parent }, { type:"conversation", conversation:child }] as never);
    const storage = Object.fromEntries(["inventoryPage","append","turns","session","questions","outbox","executions","forkOperation","locate"].map(method =>
      [method, async (...args: unknown[]) => (db as any)[method](...args)]));
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const engine = new Product(storage as never, { demo: async () => gate }, {
      defaultCwd: "/fixture", history: () => ({ instruction:"", env:{}, revoke() {} }),
    });
    try {
      await engine.init();
      if (Db===Database) raw(db).prepare("VACUUM INTO ?").run(join(scratch,"downgrade.sqlite"));
      const live = engine.conversations.get(child.id)?.orchestra?.live;
      const entries = raw(db).prepare("SELECT data FROM events WHERE conversation_id='child' ORDER BY seq").all()
        .map(row => JSON.parse(String(row.data))).filter(event => event.conversation?.orchestra?.live);
      return { active: !!live, wroteLiveConversation: entries.length > 0, rank: entries.at(-1)?.conversation.orchestra.live.order };
    } finally { release(); await engine.close(); db.close(); }
  }
  expect(await trial(Database, Engine)).toEqual({ active: true, wroteLiveConversation: true, rank: 1 });
  const recovered = new Storage(join(scratch,"downgrade.sqlite"), currentWorker);
  const older = new Engine(recovered, {}, diskOnlyOptions);
  try {
    await older.init();
    expect(older.conversations.has("child")).toBe(true);
  } finally { await older.close(); await recovered.close(); }

});

it.each(process.env.ARCHIVE_CHECK_BENCH ? [[1000,0],[10000,0],[1000,500]] : [[1000,0]])(
"measures worker starts for %i started chats and %i interrupted turns", async (size,interrupted) => {
  const samples: number[] = [];
  for (let n = 0; n < 6; n++) {
    const path = join(scratch, "worker-"+size+"-"+interrupted+"-benchmark-"+n + ".sqlite");
    const db = new Database(path);
    try {
      raw(db).exec("BEGIN");
      putChat(db, chat("root"), "root");
      for (let i = 0; i < size!; i++) {
        const id = "task-" + String(i).padStart(4, "0");
        putChat(db, { ...chat(id), runId:i<interrupted!?"r"+i:null, orchestra: { parent:"root", root:"root", key:id, depth:1, context:"prompt" } }, id);
        if(i<interrupted!) raw(db).prepare("INSERT INTO turns(id,conversation_id,run_id,status,start_seq,data) VALUES(?,?,?,'running',1,?)").run("t"+i,id,"r"+i,JSON.stringify({id:"t"+i,conversationId:id,runId:"r"+i,selection:{provider:"demo"},native:{},workspace:"/fixture",startSeq:1,endSeq:null,sessionBindingId:null,status:"running"}));
      }
      raw(db).exec("COMMIT");
    } finally { db.close(); }
    const start = performance.now();
    const storage = new Storage(path, currentWorker);
    const engine = new Engine(storage, {}, diskOnlyOptions);
    try {
      await engine.init();
      samples.push(Math.round(performance.now() - start));
      expect(engine.conversations.size).toBe(size!+1);
    } finally { await engine.close(); await storage.close(); }
  }
  console.info("Worker startup milliseconds including worker construction",{size,interrupted,samples});
  // Kept where asked (the audit's cost table): one line a size.
  if (process.env.ARCHIVE_CHECK_BENCH_FILE) appendFileSync(process.env.ARCHIVE_CHECK_BENCH_FILE, JSON.stringify({ size, interrupted, samples }) + "\n");
}, 180_000);

it("does not skip NULL physical inventory keys using the same SQL order on the next page", () => {
  mem(Database, db => {
    for (let i = 0; i < 257; i++) putChat(db, chat("null-key-" + i), null);
    putChat(db, chat("after-null"), "after-null");
    const first = db.inventoryPage({});
    expect(first.conversations).toHaveLength(256);
    const next = db.inventoryPage({ after: first.nextKey });
    expect(next.conversations.map(c => c.id)).toEqual(["null-key-256", "after-null"]);
  });
});

it("advances across a text page boundary with NUL and SQLite NOCASE collation", () => {
  mem(Database, db => {
    const sql = raw(db);
    sql.exec("DROP TABLE conversations; CREATE TABLE conversations(id TEXT COLLATE NOCASE PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL)");
    for (let i = 0; i < 255; i++) {
      const id = "A" + String(i).padStart(4, "0");
      putChat(db, chat(id), id);
    }
    const nul = "b\0embedded";
    putChat(db, chat(nul), nul);
    putChat(db, chat("C"), "C");
    const first = db.inventoryPage({});
    expect(first.conversations.at(-1)?.id).toBe(nul);
    expect(db.inventoryPage({ after: first.nextKey }).conversations.map(c => c.id)).toEqual(["C"]);
  });
});

it("names the physical key when a primitive turn survives decoding but fails engine startup", async () => {
  const path = join(scratch, "primitive-turn.sqlite");
  const db = new Database(path);
  const setup = (archive: Database) => {
    putChat(archive, chat("chat"));
    raw(archive).exec("INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,data) VALUES('physical-turn','chat','run','completed',1,1,'42')");
  };
  try { setup(db); } finally { db.close(); }
  const storage = new Storage(path, currentWorker);
  const engine = new Engine(storage, {}, diskOnlyOptions);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await startWithStorage(engine, storage, path);
    expect(engine.storageFailure?.message).toContain('tabella turns, riga "physical-turn"');
    expect(engine.storageFailure?.cause).toMatchObject({ table: "turns", key: "physical-turn" });
  } finally { log.mockRestore(); try { await expect(engine.close()).rejects.toMatchObject({errors:[engine.storageFailure]}); } finally { await storage.close(); } }
});

it("applies the key formatter before coercing a large physical BLOB on the SQLite failure path", () => {
  mem(Database, db => {
    const key = new Uint8Array(1_000_000).fill(65);
    const coerce = vi.spyOn(Uint8Array.prototype, "toString");
    try {
      expect(() => raw(db).prepare("SELECT cadrega_archive_field('turns',?,'data','{','$.inputQueueId')").get(key))
        .toThrow(InvalidStorageRow);
      expect(coerce).not.toHaveBeenCalled();
    } finally { coerce.mockRestore(); }
  });
});

it("restores the physical row the installed payload cursor skipped", async () => {
  const setup = (db: Database) => {
    for (let i = 0; i <= 256; i++) {
      const physical = "chat-" + String(i).padStart(3, "0");
      putChat(db, chat(i === 255 ? "zz-copied" : physical), physical);
    }
  };
  const next = await bootNew(setup);
  expect(next.status).toBe("completed");
  const expected = Array.from({ length: 257 }, (_, i) => i === 255 ? "zz-copied" : "chat-" + String(i).padStart(3, "0"));
  expect(next.chats!.map(([id]) => id)).toEqual(expected);

});

it("compares generated SQLite starts and checker verdicts with recorded outcomes", async () => {
  const count=Number(process.env.ARCHIVE_CHECK_DIFFERENTIAL_CASES ?? countFamilies*2);
  expect(generatedStarts.map(row => row.i)).toEqual(Array.from({ length: countFamilies * 2 }, (_, index) => index));
  const quiet=vi.spyOn(console,"warn").mockImplementation(()=>{});
  const tally={archives:0,completed:0,stopped:0,historicalCursor:0,checkers:0};
  try {
    for(let i=0;i<count;i++) {
      const input=makeInput(LegacyArchive,(0x51c3+i*19447)>>>0,i);
      try {
        const reference = generatedStarts[i];
        quiet.mockClear();
        const now = await startTrial(Database, Engine, input);
        expect(quiet.mock.calls.flat().join(" ")).not.toContain(marker);
        if (reference) {
          const expected = reference.physical ?? reference.old;
          expect([now.status, now.phase, now.recovered, now.after]).toEqual([
            expected.status, expected.phase, expected.recovered, expected.after,
          ]);
          if (reference.physical) tally.historicalCursor++;
        }
        if(input.bad) expect(now.diagnosis).toMatchObject({table:input.bad[0],key:input.bad[1]});
        expect(JSON.stringify(now.diagnosis ?? {})).not.toContain(marker);
        const result=spawnSync(process.execPath,["scripts/archive-check.mjs","--all","--full-copy",input.source],{encoding:"utf8"});
        expect(result.stdout+result.stderr).not.toContain(marker);
        const records=result.stdout.trim().split("\n").filter(Boolean).map(line=>JSON.parse(line));
        const stopped=records.some(row=>row.effect==="stops the start");
        expect(stopped,"real start of archive "+i).toBe(now.status==="threw");
        expect(result.status,"exit status of archive "+i+" "+result.stderr).toBe(records.some(row=>row.kind==="diagnosis")?1:0);
        if(input.index===11) expect(records).toContainEqual(expect.objectContaining({kind:"inventory-notice",key:"c256"}));
        tally.archives++;tally.checkers++; if(stopped)tally.stopped++;else tally.completed++;
      } finally {input.clean();}
    }
    console.info("Seeded startup differential",tally);
  } finally {quiet.mockRestore();}
},600_000);
