// The seventh reading's reproducers (review-tests/coda-riga-seventh-head.test.ts), tracked with
// their decided outcomes and unchanged inputs, its two confirmations, and the checker's runtime
// option and unread Bot paths.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { afterAll, expect, it } from "vitest";
import { Database } from "./database";
import { relocateLegacyBot } from "../../core/src/bot-workspace";
import { caught, startError } from "./start-words";
import { fromStorageReply, storageReplyFailure } from "./errors";
import { valueDigest } from "./decode";

const root = mkdtempSync(join(tmpdir(), "coda-seventh-tests-"));
const marker = "PRIVATE_SEVENTH_FIXTURE";
const chat = (id: string, extra: Record<string, unknown> = {}) => ({ id, cwd: "/fixture", title: "fixture", createdAt: 1, updatedAt: 1, provider: "demo", model: "fixture", runId: null, state: "idle", ...extra });
const sqlOf = (db: Database) => (db as unknown as { db: DatabaseSync }).db;
const bot = { name: "Bot", label: "", description: "" };
afterAll(() => rmSync(root, { recursive: true, force: true }));
function archive(name: string, extra: Record<string, unknown>) {
  const path = join(root, name + ".sqlite");
  const db = new Database(path);
  try { sqlOf(db).prepare("INSERT INTO conversations VALUES(?,?,1)").run("bot", JSON.stringify(chat("bot", extra))); } finally { db.close(); }
  return path;
}
function check(path: string, ...flags: string[]) {
  return spawnSync(process.execPath, ["scripts/archive-check.mjs", "--all", "--full-copy", "--demo=0", ...flags, path], { env: { ...process.env, TMPDIR: root }, encoding: "utf8", timeout: 60_000 });
}
const output = (run: ReturnType<typeof check>) => String(run.stdout).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));

// --- 1. The Bot dry run proves by the link's target what the product does to the link itself. ---
// A legacy workspace that is a symbolic link to a folder holding the Bots folder. rename(2) moves
// the directory entry (the link): the installed build and D both complete and the link is in the
// Bots folder. The dry run takes realpath(source), finds the Bots folder inside it and reports
// EINVAL "stops the start", exit 1.
function linked(name: string) {
  const base = join(root, name), data = join(base, "data"), legacy = join(data, "bots"), shared = join(base, "shared"), bots = join(shared, "bots");
  mkdirSync(legacy, { recursive: true });
  mkdirSync(bots, { recursive: true });
  symlinkSync(shared, join(legacy, "bot"));
  return { data, legacy, bots, extra: { cwd: join(legacy, "bot"), bot } };
}
it("does not call impossible the move of a symlink workspace into the folder it points to", async () => {
  const b = linked("link-d"), c = linked("link-checker");
  await expect(relocateLegacyBot(chat("bot", b.extra) as never, b.legacy, b.bots)).resolves.toMatchObject({ cwd: join(b.bots, "bot") });
  expect(lstatSync(join(b.bots, "bot")).isSymbolicLink()).toBe(true);
  const result = check(archive("link-into-target", c.extra), "--data-dir=" + c.data, "--bots-dir=" + c.bots);
  const records = output(result);
  expect(records.filter(r => r.effect === "stops the start"), result.stdout + result.stderr).toEqual([]);
  // The move is one the product performs: not established without doing it, exit 2.
  expect(result.status, result.stdout + result.stderr).toBe(2);
  expect(records).toContainEqual(expect.objectContaining({ kind: "configuration", table: "conversations", key: "bot" }));
  expect(lstatSync(join(c.legacy, "bot")).isSymbolicLink()).toBe(true);
});

// The same confusion for the volume: the link's target is on another device (devfs here), the
// link itself is not. The product renames the link within one volume; the dry run says EXDEV.
it("does not call a symlink workspace another volume's because its target is", async () => {
  function scene(name: string) {
    const base = join(root, name), data = join(base, "data"), legacy = join(data, "bots"), bots = join(base, "bots");
    mkdirSync(legacy, { recursive: true });
    mkdirSync(bots, { recursive: true });
    symlinkSync("/dev", join(legacy, "bot"));
    return { data, legacy, bots, extra: { cwd: join(legacy, "bot"), bot } };
  }
  const b = scene("dev-d"), c = scene("dev-checker");
  await expect(relocateLegacyBot(chat("bot", b.extra) as never, b.legacy, b.bots)).resolves.toMatchObject({ cwd: join(b.bots, "bot") });
  expect(lstatSync(join(b.bots, "bot")).isSymbolicLink()).toBe(true);
  const result = check(archive("link-other-device", c.extra), "--data-dir=" + c.data, "--bots-dir=" + c.bots);
  expect(output(result).filter(r => r.effect === "stops the start"), result.stdout + result.stderr).toEqual([]);
  expect(result.status, result.stdout + result.stderr).toBe(2);
});

// --- 2. With --data-dir given, the checker stops looking for Bots that look legacy. ---
// The product compares paths as strings (resolve(cwd) against resolve(<data folder>/bots, id)).
// A --data-dir that names the same folder by another spelling (another case on a case-insensitive
// volume, an alias through a link) makes the child skip the relocation the product performs: both
// places exist, the installed build and D stop the start, the checker exits 0.
it("does not certify a legacy Bot the given --data-dir merely spells differently", async () => {
  const base = join(root, "spelled"), data = join(base, "Data"), legacy = join(data, "bots"), bots = join(base, "new-bots");
  mkdirSync(join(legacy, "bot"), { recursive: true });
  mkdirSync(join(bots, "bot"), { recursive: true });
  const other = join(base, "data");
  if (!existsSync(other)) return; // A case-sensitive volume: the other spelling is another folder.
  const extra = { cwd: join(legacy, "bot"), bot };
  await expect(relocateLegacyBot(chat("bot", extra) as never, legacy, bots)).rejects.toThrow(/both places/);
  const path = archive("spelled", extra);
  // The launcher's own spelling: the collision, the start stops.
  const exact = check(path, "--data-dir=" + data, "--bots-dir=" + bots);
  expect(exact.status, exact.stdout + exact.stderr).toBe(1);
  // Another spelling of that same folder: never a clean verdict.
  const spelled = check(path, "--data-dir=" + other, "--bots-dir=" + bots);
  expect(spelled.status, spelled.stdout + spelled.stderr).not.toBe(0);
});

// --- 3. Closed words by construction (decided: nothing is recognised from a text). ---
// A text that only begins like closed words is kept by nobody: not by caught(), not across the
// worker, whose reply carries a reason, its parameters and its address, and is rebuilt there.
it("does not keep as closed words a text that only begins like them", () => {
  const provider = `demo is not available: tabella conversations, riga "${marker}`;
  const thrown = new Error(`${provider} is not available`);
  expect(caught(thrown, "It could not start ({code})")).toBe("It could not start (Error)");
  expect(caught(new Error(`It is working (tabella a, riga "k") ${marker} (tabella a, riga "k")`), "It is working")).toBe("It is working");
  const replied = fromStorageReply(structuredClone(storageReplyFailure(thrown, "append")));
  expect(replied.message).toBe("Errore interno dell’archivio (append, Error)");
  // Words the list made cross the worker rebuilt from their reason, parameters and address.
  const made = startError("Unknown turn", { table: "turns", key: "physical-turn" });
  const wire = structuredClone(storageReplyFailure(made, "append"));
  expect(JSON.stringify(wire)).not.toContain("Unknown turn (tabella");
  expect(fromStorageReply(wire).message).toBe(made.message);
});

// --- 4. locate: a digest of the decoded value cannot tell two rows holding the same value apart. ---
// Kept as a statement of what the digest establishes (the row named holds the value that failed),
// not as a defect: this passes.
it("names, after the failing row is gone, only a row that holds the very same value", () => {
  const db = new Database(":memory:");
  try {
    const raw = sqlOf(db);
    raw.exec("INSERT INTO pending_questions VALUES('actual-failure','null'); INSERT INTO pending_questions VALUES('same-value','null'); INSERT INTO pending_questions VALUES('other-value','{}')");
    const snapshot = db.questions();
    raw.exec("DELETE FROM pending_questions WHERE id='actual-failure'");
    expect(db.locate("questions", [], 0, valueDigest(snapshot[0]))).toBe("same-value");
    raw.exec("DELETE FROM pending_questions WHERE id='same-value'");
    expect(db.locate("questions", [], 0, valueDigest(snapshot[0]))).toBeUndefined();
  } finally { db.close(); }
});

// --- 5. The statement trace sees prepare/exec and a statement's get/all/run/iterate, nothing else. ---
// node:sqlite on Node 24.18 also runs SQL through createTagStore() (and has aggregate, createSession,
// applyChangeset, serialize/deserialize, setAuthorizer, loadExtension). In a scratch copy, a read
// added to `Database.recover` through the tag store ran on every start (212 times over the 150 fixed
// seeds, real workers included) and the differential passed: decision 1 is not checked for it.
it("records a statement run through the connection's tag store", async () => {
  // @ts-expect-error Plain JavaScript seam.
  const { startTrace, stopTrace } = await import("../../../scripts/archive-oracle/trace.mjs");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE t(x)");
    startTrace();
    const sql = (db as unknown as { createTagStore(): { get(strings: TemplateStringsArray, ...values: unknown[]): unknown } }).createTagStore();
    sql.get`SELECT count(*) AS n FROM t WHERE x >= ${0}`;
    const trace = stopTrace() as { sql: string }[];
    expect(trace.map(entry => entry.sql).join("\n")).toContain("SELECT count(*) AS n FROM t");
  } finally { db.close(); }
});

// --- 6. The durable comparison masks a stored reason wherever it stands, not where the start made it. ---
// `withoutAdmitted` replaces every string at scores[*].tasks[*].error and orchestraForked.chats[*].error.
// A start that rewrites a reason the installed build had stored (in a scratch copy: skipped tasks'
// stored errors turned into closed words, 50 rewrites over the 150 fixed seeds) leaves both hashes
// equal, and the new words pass `spoken`: the differential passed. The source's own reason, unchanged
// by the reference start, has to be compared as stored.
it("shows a rewrite of a reason that was already stored before the start", async () => {
  const ts = (await import("typescript")).default;
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("packages/persistence/src/archive-differential.test.ts", "utf8");
  const extract = src.slice(src.indexOf("function admittedOff"), src.indexOf("// Never reused across starts"));
  // The differential's byte-exact editor is a module it shares with wire 4's mask: handed in.
  // @ts-expect-error The shared editor (plain JavaScript).
  const { editAt: editAtShared } = await import("../../../scripts/archive-oracle/edit-at.mjs");
  const withoutAdmitted = new Function("editAtShared", ts.transpile(extract + "\nreturn withoutAdmitted;", { target: ts.ScriptTarget.ES2022 }))(editAtShared) as (tables: unknown) => unknown;
  const row = (error: string) => ({ conversations: [{ id: "c", data: JSON.stringify({ id: "c", scores: [{ id: "s", tasks: [{ id: "t", state: "skipped", error }] }] }) }], events: [], event_ingress: [] });
  expect(withoutAdmitted(row("stored by the installed build, long before this start"))).not.toEqual(withoutAdmitted(row("A task it needs did not complete")));
});

// --- 7. --remove-abandoned, attacked: these pass (kept as what was confirmed). ---
it("removes an abandoned clone without following what is inside it or beside it", async () => {
  const { chmodSync, mkdirSync: mk, readdirSync, writeFileSync, lstatSync: ls } = await import("node:fs");
  const tmp = join(root, "cleanup-tmp"), parent = join(tmp, "cadrega-archive-check");
  mk(parent, { recursive: true, mode: 0o700 });
  chmodSync(parent, 0o700);
  const dead = Number(spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout);
  const outside = join(root, "cleanup-outside");
  mk(outside);
  writeFileSync(join(outside, "kept.sqlite"), "the owner's file");
  const room = (name: string, mode = 0o700) => {
    const dir = join(parent, name);
    mk(dir, { mode: 0o700 });
    const seen = ls(dir, { bigint: true });
    writeFileSync(join(dir, ".cadrega-archive-check-v1"), JSON.stringify({ version: 1, dev: String(seen.dev), ino: String(seen.ino), pid: dead, scanner: dead }), { mode: 0o600 });
    chmodSync(dir, mode);
    return dir;
  };
  const abandoned = room("run-abandoned");
  symlinkSync(outside, join(abandoned, "escape"));
  room("run-open-to-others", 0o755);
  const run = (...args: string[]) => spawnSync(process.execPath, ["scripts/archive-check.mjs", ...args], { env: { ...process.env, TMPDIR: tmp }, encoding: "utf8", timeout: 60_000 });
  // Said twice, or with a value: refused, nothing removed.
  for (const args of [["--remove-abandoned", "--remove-abandoned"], ["--remove-abandoned=1"], ["--remove-abandoned", "--demo=1"]]) {
    expect(run(...args).status, args.join(" ")).toBe(2);
    expect(readdirSync(parent).sort()).toEqual(["run-abandoned", "run-open-to-others"]);
  }
  const asked = run("--remove-abandoned");
  expect(asked.status, asked.stderr).toBe(0);
  // The marked private room went; the link inside it was not followed; a room not 0700 stays.
  expect(readdirSync(parent).sort()).toEqual(["run-open-to-others"]);
  expect(existsSync(join(outside, "kept.sqlite"))).toBe(true);
  // The checker's folder replaced by a link: refused, the link's target untouched.
  const tmp2 = join(root, "cleanup-tmp-linked"), target = join(root, "cleanup-target");
  mk(tmp2);
  mk(target, { mode: 0o700 });
  const victim = join(target, "run-victim");
  mk(victim, { mode: 0o700 });
  const seen = ls(victim, { bigint: true });
  writeFileSync(join(victim, ".cadrega-archive-check-v1"), JSON.stringify({ version: 1, dev: String(seen.dev), ino: String(seen.ino), pid: dead, scanner: dead }), { mode: 0o600 });
  symlinkSync(target, join(tmp2, "cadrega-archive-check"));
  const linked = spawnSync(process.execPath, ["scripts/archive-check.mjs", "--remove-abandoned"], { env: { ...process.env, TMPDIR: tmp2 }, encoding: "utf8", timeout: 60_000 });
  expect(linked.status, linked.stderr).toBe(2);
  expect(existsSync(victim)).toBe(true);
});

// The checker's real start on a runtime the owner names: here the standalone Node itself; a binary
// that cannot run Node's permission model (here one that only fails) stops the check, exit 2.
it("runs the real start on the runtime given with --runtime, and refuses one it cannot sandbox", () => {
  const path = archive("runtime", { cwd: "/fixture" });
  const named = check(path, "--runtime=" + process.execPath);
  expect(named.status, named.stdout + named.stderr).toBe(0);
  expect(named.stderr).toContain(`Runtime della prova di avvio: ${process.execPath} (Node ${process.version}, ${process.arch}, V8 ${process.versions.v8}).`);
  expect(named.stderr).toContain(`Prova di avvio con Node ${process.version} (${process.arch}, V8 ${process.versions.v8})`);
  // A binary that is neither node nor an Electron bundle is refused before it is run (the shield's
  // reviewer); a recognised one that cannot sandbox is covered by archive-runtime.test.ts.
  const refused = check(path, "--runtime=/usr/bin/false");
  expect(refused.status).toBe(2);
  expect(refused.stderr).toContain("--runtime accetta soltanto");
  expect(check(path, "--runtime=relative/node").status).toBe(2);
});

// A Bot whose id leads outside the folders the checker may read: said as not read, never as a
// failed move (the sandbox's refusal proves nothing about the product).
it("says a Bot path outside the folders given as not read", () => {
  const base = join(root, "escape"), data = join(base, "data"), legacy = join(data, "bots"), bots = join(base, "new-bots");
  mkdirSync(legacy, { recursive: true });
  mkdirSync(bots, { recursive: true });
  mkdirSync(join(data, "outside"), { recursive: true });
  const path = join(root, "escape.sqlite");
  const db = new Database(path);
  try { sqlOf(db).prepare("INSERT INTO conversations VALUES(?,?,1)").run("../outside", JSON.stringify(chat("../outside", { cwd: join(data, "outside"), bot }))); } finally { db.close(); }
  const result = check(path, "--data-dir=" + data, "--bots-dir=" + bots);
  expect(result.status, result.stdout + result.stderr).toBe(2);
  expect(output(result).filter(r => r.effect === "stops the start")).toEqual([]);
  expect(output(result)).toContainEqual(expect.objectContaining({ kind: "configuration", effect: expect.stringContaining("could not be read") }));
});
