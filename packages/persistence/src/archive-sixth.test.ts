// The sixth reading's reproducers (review-tests/coda-riga-sixth-head.test.ts), tracked with their
// decided outcomes, and the dedicated test of inherited mechanism C5 (a resumed turn's start time).
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";
// @ts-expect-error The byte-exact editor the differential reads (plain JavaScript).
import { editAt as editAtShared } from "../../../scripts/archive-oracle/edit-at.mjs";
import { afterAll, expect, it, vi } from "vitest";
import { Engine } from "../../core/src/engine";
import { Orchestra } from "../../core/src/orchestra";
import { relocateLegacyBot } from "../../core/src/bot-workspace";
import { startWithStorage } from "../../core/src/startup-read";
import { Database } from "./database";

const scratch = mkdtempSync(join(tmpdir(), "archive-sixth-"));
const marker = "PRIVATE_START_REFUSAL_FIXTURE";
afterAll(() => rmSync(scratch, { recursive: true, force: true }));


const chat = (id: string, extra: Record<string, unknown> = {}) => ({ id, cwd: "/fixture", title: "fixture", createdAt: 1, updatedAt: 1, provider: "demo", model: "fixture", runId: null, state: "idle", ...extra });
const sqlOf = (db: Database) => (db as unknown as { db: DatabaseSync }).db;
function file(name: string, seed: (db: DatabaseSync) => void) {
  const path = join(scratch, name + ".sqlite");
  const db = new Database(path);
  try { seed(sqlOf(db)); } finally { db.close(); }
  return path;
}
const put = (db: DatabaseSync, id: string, extra: Record<string, unknown> = {}) =>
  db.prepare("INSERT INTO conversations VALUES(?,?,1)").run(id, JSON.stringify(chat(id, extra)));
function check(path: string, ...flags: string[]) {
  return spawnSync(process.execPath, ["scripts/archive-check.mjs", "--all", "--full-copy", "--demo=0", ...flags, path], { env: { ...process.env, TMPDIR: scratch }, encoding: "utf8", timeout: 60_000 });
}
const output = (run: ReturnType<typeof check>) => String(run.stdout).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));

// P2.1: a move into its own descendant fails in both builds; the checker does not certify it.
it("does not certify a relocation that would rename a Bot directory into itself", async () => {
  const dataDir = join(scratch, "legacy-data"), legacy = join(dataDir, "bots"), source = join(legacy, "bot");
  const target = join(source, "nested");
  mkdirSync(target, { recursive: true });
  const extra = { cwd: source, bot: { name: "Bot", label: "", description: "" } };
  const archive = file("relocation-denied", db => put(db, "bot", extra));
  await expect(relocateLegacyBot(chat("bot", extra) as never, legacy, target)).rejects.toMatchObject({ code: "EINVAL" });
  const result = check(archive, "--data-dir=" + dataDir, "--bots-dir=" + target);
  expect(result.status, result.stdout + result.stderr).toBe(1);
  expect(output(result)).toContainEqual(expect.objectContaining({ effect: "stops the start", table: "conversations", key: "bot", reason: expect.stringContaining("EINVAL") }));
  expect(existsSync(source)).toBe(true);
  expect(existsSync(join(target, "bot"))).toBe(false);
});

// P2.1: a move the read-only checks cannot fault is still not proven: configuration, exit 2.
it("never certifies a Bot move it would have to perform", async () => {
  const dataDir = join(scratch, "movable-data"), legacy = join(dataDir, "bots"), source = join(legacy, "bot"), bots = join(scratch, "movable-bots");
  mkdirSync(source, { recursive: true });
  mkdirSync(bots);
  const archive = file("relocation-unproven", db => put(db, "bot", { cwd: source, bot: { name: "Bot", label: "", description: "" } }));
  const result = check(archive, "--data-dir=" + dataDir, "--bots-dir=" + bots);
  expect(result.status, result.stdout + result.stderr).toBe(2);
  expect(output(result)).toContainEqual(expect.objectContaining({ kind: "configuration", table: "conversations", key: "bot", effect: expect.stringContaining("not established without doing it") }));
  expect(existsSync(source)).toBe(true);
  expect(existsSync(join(bots, "bot"))).toBe(false);
});

// P2.1: the decision whether --data-dir matters is taken on the product's normalized paths.
it("recognizes a legacy Bot cwd after normalization before declaring a configuration-independent verdict", async () => {
  const data = join(scratch, "normalized-data"), legacy = join(data, "bots"), bots = join(scratch, "normalized-bots");
  mkdirSync(join(legacy, "bot"), { recursive: true });
  mkdirSync(join(bots, "bot"), { recursive: true });
  const extra = { cwd: join(legacy, "bot") + "/.", bot: { name: "Bot", label: "", description: "" } };
  const archive = file("normalized-cwd", db => put(db, "bot", extra));
  const result = check(archive, "--bots-dir=" + bots);
  expect(result.status, result.stdout + result.stderr).toBe(2);
  expect(output(result)).toContainEqual(expect.objectContaining({ kind: "configuration", effect: expect.stringContaining("--data-dir") }));
  // With the data folder, the collision itself: the start stops.
  const told = check(archive, "--data-dir=" + data, "--bots-dir=" + bots);
  expect(told.status, told.stdout + told.stderr).toBe(1);
  expect(output(told)).toContainEqual(expect.objectContaining({ effect: "stops the start", reason: expect.stringContaining("both places") }));
});

// P2.2: the cleanup is its own invocation; with an archive, refused, and the archive behind a link kept.
it("refuses to delete the resolved backup target when the original argument is a symlink", () => {
  const parent = join(scratch, "cadrega-archive-check");
  mkdirSync(parent, { mode: 0o700, recursive: true });
  const room = mkdtempSync(join(parent, "run-"));
  const real = join(room, "original.sqlite");
  new Database(real).close();
  const s = lstatSync(room, { bigint: true });
  writeFileSync(join(room, ".cadrega-archive-check-v1"), JSON.stringify({ version: 1, dev: String(s.dev), ino: String(s.ino), pid: 2147483647, scanner: 2147483647 }), { mode: 0o600 });
  const link = join(scratch, "original-link.sqlite");
  symlinkSync(real, link);
  expect(check(link, "--remove-abandoned").status).toBe(2);
  expect(existsSync(real)).toBe(true);
  // A check of the link alone is refused too: it leads into the checker's folder.
  expect(check(link).status).toBe(2);
  expect(existsSync(real)).toBe(true);
});

// P1: a stored provider never becomes a refusal; it is its validated label or a fixed word.
it("does not expose a stored provider value as a pending-admission failure notice", async () => {
  const db = new Database(":memory:");
  const raw = sqlOf(db);
  put(raw, "parent");
  put(raw, "child", { provider: marker, orchestra: { parent: "parent", root: "parent", key: "task", depth: 1, context: "prompt", pending: { text: "ready", at: 1 } } });
  const storage = { ...Object.fromEntries(["inventoryPage", "turns", "session", "executions", "questions", "outbox", "append"].map(method => [method, async (...args: unknown[]) => (db as any)[method](...args)])), onFailure() {} };
  const engine = new Engine(storage as never, {}, { defaultCwd: scratch } as never);
  try {
    await startWithStorage(engine, storage as never, "fixture.sqlite");
    const orchestra = engine.orchestra as unknown as { queueNote: (c: unknown) => { note: string } };
    const note = orchestra.queueNote(engine.conversations.get("child"));
    expect(note.note).toBe("It could not start yet: an unknown provider is not available. Cadrega tries again by itself.");
  } finally { await engine.close(); db.close(); }
});

// P3: the durable comparison is by exact bytes outside the admitted paths.
it("does not hide a duplicate-key change outside the three admitted rank paths", () => {
  const src = readFileSync("packages/persistence/src/archive-differential.test.ts", "utf8");
  const extract = src.slice(src.indexOf("function admittedOff"), src.indexOf("// Never reused across starts"));
  // The differential's byte-exact editor is a module it shares with wire 4's mask: handed in.
  const withoutAdmitted = new Function("editAtShared", ts.transpile(extract + "\nreturn withoutAdmitted;", { target: ts.ScriptTarget.ES2022 }))(editAtShared) as (tables: unknown) => unknown;
  const before = { events: [{ data: '{"type":"item.delta","text":"first","text":"last"}' }] };
  const after = { events: [{ data: '{"type":"item.delta","text":"last"}' }] };
  expect(withoutAdmitted(before)).not.toEqual(withoutAdmitted(after));
});

// P3: only identities the harness minted are renamed.
it("does not rename stored text merely because it resembles the synthetic mint namespace", () => {
  const src = readFileSync("packages/persistence/src/archive-differential.test.ts", "utf8");
  const extract = src.slice(src.indexOf("function canonical("), src.indexOf("function durable("));
  const canonical = new Function(ts.transpile(extract + "\nreturn canonical;", { target: ts.ScriptTarget.ES2022 }))() as (items: string[]) => string[];
  expect(canonical(["stored 00000000-0000-4000-9000-999999999999"])).toEqual(["stored 00000000-0000-4000-9000-999999999999"]);
});

// C5: a resumed turn whose archived start time is missing, beside a held one. Decided:
// D keeps the base's value (the held time, 123); the installed build takes the clock (1000).
it("keeps the held start time for a resumed cut turn", () => {
  function trial(Product: typeof Orchestra, cutValue: unknown) {
    const link = { parent: "parent", root: "parent", key: "child", depth: 1, held: { startedAt: 123 } };
    const child = chat("child", { orchestra: link });
    let state: any;
    const unit = Object.assign(Object.create(Product.prototype), {
      cut: new Map([["child", cutValue]]),
      cutBy: new Map([["child", "starter"]]),
      resuming: new Set(["child"]), opening: new Set(), lastTurn: new Map(), active: new Map(), steps: new Map(),
      get: () => undefined, link: (_chat: unknown, patch: unknown) => { state = patch; },
      present: () => {}, watch: () => {}, timeLimit: () => {}, nextQueueOrder: () => 7,
    });
    unit.turnStarted(child, { id: "new-run", turnId: "new-turn" }, "session");
    return state.live;
  }
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  try {
    const live = { startedAt: null, by: "starter" };
    const now = trial(Orchestra, live);
    expect(now.startedAt).toBe(123);
    // An explicit archived start time takes precedence.
    expect(trial(Orchestra, { startedAt: 5, by: "starter" }).startedAt).toBe(5);
  } finally { clock.mockRestore(); }
});

// P3: the installed inventory is simulated after the worker's replay and recovery, with the
// installed projection: a staged update that repairs a copied last-page id is replayed first.
it("takes the installed inventory snapshot after the worker has replayed admission", () => {
  const archive = file("ingress-before-inventory", db => {
    const id = (n: number) => "c" + String(n).padStart(3, "0");
    for (let i = 0; i <= 256; i++) put(db, id(i), i === 255 ? { id: "zz-forward" } : {});
    const add = db.prepare("INSERT INTO event_ingress (event_id,data) VALUES(?,?)");
    for (let i = 0; i < 600; i++) add.run("pad-" + i, JSON.stringify({ type: "conversation", conversation: chat("c000") }));
    add.run("repair", JSON.stringify({ type: "conversation", conversation: chat("c255") }));
  });
  const reference = new Database(":memory:");
  const initial = new DatabaseSync(archive, { readOnly: true });
  try {
    for (const t of ["conversations", "event_ingress"])
      for (const row of initial.prepare("SELECT * FROM " + t + " ORDER BY rowid").all())
        sqlOf(reference as unknown as Database).prepare("INSERT INTO " + t + " VALUES(?,?,?)").run(...(Object.values(row) as never[]));
    reference.replayIngress();
    expect(reference.inventoryPage({}).conversations.at(-1)?.id).toBe("c255");
    expect(reference.inventoryPage({ after: reference.inventoryPage({}).nextKey }).conversations.map(c => c.id)).toEqual(["c256"]);
  } finally { initial.close(); reference.close(); }
  const verdict = check(archive);
  expect(verdict.status, verdict.stderr).toBe(1); // an independent copied-address finding
  expect(output(verdict).filter(r => r.kind === "inventory-notice")).toEqual([]);
});

// P3: the omitted rows are streamed apart from the capped receipt, which carries their count.
it("streams an inventory omission report larger than the child receipt limit", () => {
  const archive = file("large-notice", db => {
    for (let i = 0; i < 900; i++) put(db, "c" + String(i).padStart(4, "0"), i === 255 ? { id: "zz-forward" } : {});
  });
  const verdict = check(archive);
  expect(verdict.status, verdict.stderr).toBe(1);
  expect(output(verdict).filter(r => r.kind === "inventory-notice")).toHaveLength(644);
  expect(verdict.stderr).toContain("Conversazioni non visitate dall’inventario installato: 644.");
});

// P3: a row is named only when the row at that position still holds the value the caller failed on.
it("does not report the wrong physical question after its ordinal moves between worker calls", async () => {
  const { valueDigest } = await import("./decode");
  const db = new Database(":memory:");
  try {
    const raw = sqlOf(db);
    raw.exec("INSERT INTO pending_questions VALUES('actual-failure','null'); INSERT INTO pending_questions VALUES('other-row','{}')");
    const snapshot = db.questions();
    expect(snapshot[0]).toBeNull();
    // Unchanged: named.
    expect(db.locate("questions", [], 0, valueDigest(snapshot[0]))).toBe("actual-failure");
    raw.exec("DELETE FROM pending_questions WHERE id='actual-failure'");
    // Gone: the row now at that position holds another value; without a digest, nothing either.
    expect(db.locate("questions", [], 0, valueDigest(snapshot[0]))).toBeUndefined();
    expect(db.locate("questions", [], 0)).toBeUndefined();
  } finally { db.close(); }
});

// P3: the trace records how far a cursor was taken, preparations, failure boundaries, functions.
it("records how many rows an iterate caller consumes, preparations, failures and SQL functions", async () => {
  // @ts-expect-error Plain JavaScript seam.
  const { startTrace, stopTrace } = await import("../../../scripts/archive-oracle/trace.mjs");
  const db = new DatabaseSync(":memory:");
  try {
    const stmt = db.prepare("SELECT 1 UNION ALL SELECT 2");
    startTrace();
    for (const _ of stmt.iterate()) break;
    const first = stopTrace();
    startTrace();
    Array.from(stmt.iterate());
    const second = stopTrace();
    expect(first).toEqual([expect.objectContaining({ method: "iterate", steps: 1, done: false })]);
    expect(second).toEqual([expect.objectContaining({ method: "iterate", steps: 2, done: true })]);
    startTrace();
    db.prepare("SELECT 5");
    expect(() => db.prepare("SELECT FROM nowhere")).toThrow();
    expect(() => db.prepare("SELECT json_extract('{', '$.a')").get()).toThrow();
    db.function("probe", { deterministic: true }, () => 1);
    const trace = stopTrace();
    expect(trace).toContainEqual(expect.objectContaining({ method: "prepare", sql: "SELECT 5" }));
    expect(trace).toContainEqual(expect.objectContaining({ method: "prepare", sql: "SELECT FROM nowhere", failed: expect.any(String) }));
    expect(trace).toContainEqual(expect.objectContaining({ method: "get", failed: expect.stringMatching(/^SQLITE_|^ERR_/) }));
    expect(trace).toContainEqual(expect.objectContaining({ method: "function", sql: "probe", options: { deterministic: true } }));
  } finally { db.close(); }
});

// P3: the on-demand fork error names the provider of the chain by its validated label, through
// the worker's reply too; an unknown provider is a fixed word.
it("preserves the known provider name in an on-demand missing checkpoint diagnosis", async () => {
  const { fromStorageReply, storageReplyFailure, InternalStorageError } = await import("./errors");
  function trial(Db: typeof Database, provider = "claude") {
    const db = new Db(":memory:");
    try {
      const raw = sqlOf(db);
      put(raw, "chat");
      const add = raw.prepare("INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,data) VALUES(?,'chat',?,'completed',?,?,?)");
      add.run("older", "older-run", 1, 2, JSON.stringify({ id: "older", runId: "older-run", conversationId: "chat", status: "completed", endSeq: 2, selection: { provider }, providerInstanceId: provider + ":default", native: {} }));
      add.run("newer", "newer-run", 3, 4, JSON.stringify({ id: "newer", runId: "newer-run", conversationId: "chat", status: "completed", endSeq: 4, selection: { provider: "codex" }, providerInstanceId: "codex:default", native: { sessionId: "session" }, checkpoint: { kind: "codex-turn" } }));
      try { db.forkPoint("chat", "newer", "chat" as never); } catch (error) { return error; }
    } finally { db.close(); }
  }
  const now = trial(Database) as Error;
  expect(now.message).toBe("Missing native checkpoint for claude");
  const replied = fromStorageReply(structuredClone(storageReplyFailure(now, "forkPoint")));
  expect(replied).toBeInstanceOf(InternalStorageError);
  expect(replied.message).toBe("Missing native checkpoint for claude");
  expect((replied as InstanceType<typeof InternalStorageError>).reasonCode).toBe("cadrega.missing-native-checkpoint-for");
  expect((trial(Database, marker) as Error).message).toBe("Missing native checkpoint for an unknown provider");
});
