// Wire 4's launch index, made at every open (part D2): an archive of any age gets it at its next
// open; where it cannot be made the open goes on, says so in one line of closed words, and the
// archive binds no new launch (the journal's guard; the engine refuses first, in words:
// packages/core/src/continuity-create.test.ts). Synthetic archives only.
import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
import { Database, LAUNCH_ELSEWHERE, LAUNCH_HERE } from "./database";
import { launchOf } from "@cadrega/contracts";
import { Storage } from "./client";
import { REASONS } from "./start-words";

const folders: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
const scratch = () => {
  const folder = mkdtempSync(join(tmpdir(), "launch-index-"));
  folders.push(folder);
  return folder;
};
const raw = (db: Database) => (db as unknown as { db: DatabaseSync }).db;
const indexes = (db: Database) => Number(raw(db).prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='index' AND name='conversations_chat_launch'").get()!.n);
const LAUNCH = "11111111-1111-4111-8111-111111111111";
const subject = { cwd: "/w", nameHint: "", title: "t", provider: "demo", providerInstanceId: null, selection: null, permissions: null };
const chat = (id: string, launch?: string, title = "t") =>
  ({ id, title, cwd: "/w", provider: "demo", model: "", state: "idle", runId: null, updatedAt: 1, ...(launch ? { launch: { id: launch, chat: id, subject } } : {}) }) as never;
const LINE = "The launch index could not be made: this archive takes no new launch (SQLITE_CONSTRAINT)";

it("is made at every open: a new archive and one of before wire 4 get it, and a later open finds it", () => {
  const path = join(scratch(), "a.sqlite");
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const fresh = new Database(path);
  expect([indexes(fresh), fresh.launchIndexed()]).toEqual([1, true]);
  // An archive as a build before wire 4 left it: chats, no index.
  fresh.append([{ type: "conversation", conversation: chat("plain") }]);
  raw(fresh).exec("DROP INDEX conversations_chat_launch");
  fresh.close();
  for (let open = 0; open < 2; open++) {
    const again = new Database(path);
    try {
      expect([indexes(again), again.launchIndexed()]).toEqual([1, true]);
    } finally {
      again.close();
    }
  }
  expect(warned).not.toHaveBeenCalled();
});

it("where it cannot be made, the open goes on and says so in closed words; no new launch is bound, everything else is written", () => {
  const path = join(scratch(), "b.sqlite");
  const made = new Database(path);
  made.append([{ type: "conversation", conversation: chat("x", LAUNCH) }]);
  // Two chats of one launch (no build writes it; a hand-made or merged archive could hold it).
  raw(made).exec("DROP INDEX conversations_chat_launch");
  raw(made).prepare("INSERT INTO conversations VALUES(?,?,1)").run("y", JSON.stringify(chat("y", LAUNCH)));
  made.close();
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const db = new Database(path);
  try {
    expect(warned.mock.calls.map((call) => String(call[0]))).toEqual([LINE]);
    expect(REASONS).toContain("The launch index could not be made: this archive takes no new launch ({code})");
    expect([indexes(db), db.launchIndexed()]).toEqual([0, false]);
    // A new launch, in a batch with a chat without one: refused, the whole batch with it, in closed words.
    let refused: unknown;
    try {
      db.append([{ type: "conversation", conversation: chat("plain") }, { type: "conversation", conversation: chat("z", "22222222-2222-4222-8222-222222222222") }]);
    } catch (error) {
      refused = error;
    }
    expect([(refused as Error)?.constructor?.name, (refused as Error)?.message, (refused as { expectation?: string })?.expectation])
      .toEqual(["ProjectionViolation", "Launch identity needs the archive's launch index", "launch.id richiede l’indice dei lanci dell’archivio"]);
    expect(db.list().map((c) => c.id).sort()).toEqual(["x", "y"]);
    // The chats it holds are written again, launched or not; a chat without a launch is made; a
    // copy's dead launch (it names another chat) is no launch.
    db.append([
      { type: "conversation", conversation: chat("x", LAUNCH, "renamed") },
      { type: "conversation", conversation: chat("plain") },
      { type: "conversation", conversation: { ...(chat("copy") as object), launch: { id: "33333333-3333-4333-8333-333333333333", chat: "x", subject } } as never },
    ]);
    expect(db.list().map((c) => [c.id, c.title]).sort()).toEqual([["copy", "t"], ["plain", "t"], ["x", "renamed"], ["y", "t"]]);
    // Declared: the maintenance replay (never run at a start) writes every chat anew, so on such an
    // archive it stops at the first launched chat, in the same closed words, and changes nothing.
    expect(() => db.rebuild()).toThrow("Launch identity needs the archive's launch index");
    expect(db.list().map((c) => [c.id, c.title]).sort()).toEqual([["copy", "t"], ["plain", "t"], ["x", "renamed"], ["y", "t"]]);
  } finally {
    db.close();
  }
});

it("the storage's worker answers whether its archive binds launches", async () => {
  const folder = scratch();
  const entry = join(folder, "worker.cjs");
  await build({ entryPoints: ["packages/persistence/src/worker.ts"], outfile: entry, bundle: true, platform: "node", logLevel: "silent" });
  const storage = new Storage(join(folder, "c.sqlite"), entry);
  try {
    expect(await storage.launchIndexed()).toBe(true);
  } finally {
    await storage.close();
  }
});

it("the journal's reads of a launch are served by the index and the primary key, never a scan", () => {
  const db = new Database(":memory:");
  try {
    db.append([{ type: "conversation", conversation: chat("a", LAUNCH) }]);
    const plan = (sql: string, ...args: string[]) => (raw(db).prepare("EXPLAIN QUERY PLAN " + sql).all(...args) as Array<{ detail: string }>).map((r) => r.detail).join(" | ");
    expect(plan(LAUNCH_ELSEWHERE, LAUNCH, "b")).toBe("SEARCH conversations USING INDEX conversations_chat_launch (<expr>=?)");
    expect(plan(LAUNCH_HERE, "a", LAUNCH)).toBe("SEARCH conversations USING INDEX sqlite_autoindex_conversations_1 (id=?)");
  } finally {
    db.close();
  }
});

it("the index binds by the accessor's condition on the row that is the record's: on every row this core writes, the two agree", () => {
  const db = new Database(":memory:");
  try {
    const sql = raw(db);
    const put = sql.prepare("INSERT INTO conversations VALUES(?,?,1)");
    // Rows as no build writes them: a key that is not the record's id, a launch naming a number.
    put.run("k", JSON.stringify({ ...(chat("p") as object), launch: { id: "launch-k", chat: "k", subject } }));
    put.run("q", JSON.stringify({ ...(chat("p2") as object), launch: { id: "launch-p2", chat: "p2", subject } }));
    put.run("5", JSON.stringify({ ...(chat("5") as object), launch: { id: "launch-5", chat: 5, subject } }));
    db.append([{ type: "conversation", conversation: chat("a", LAUNCH) }, { type: "conversation", conversation: chat("copy") }]);
    const rows = sql.prepare("SELECT id,data FROM conversations ORDER BY id").all() as Array<{ id: string; data: string }>;
    const bound = new Set((sql.prepare("SELECT id FROM conversations INDEXED BY conversations_chat_launch WHERE " + LAUNCH_ELSEWHERE.slice(LAUNCH_ELSEWHERE.indexOf("WHERE ") + 6).replace(" AND json_extract(data,'$.launch.id')=? AND id<>? LIMIT 1", "")).all() as Array<{ id: string }>).map((r) => r.id));
    // The accessor and the index, row by row: one answer wherever the key is the record's id.
    const seen = rows.map((r) => [r.id, !!launchOf(JSON.parse(r.data)), bound.has(r.id)]);
    expect(seen).toEqual([["5", false, false], ["a", true, true], ["copy", false, false], ["k", false, false], ["q", true, false]]);
    // The row under another key is outside the index: the engine's write of that chat, under its
    // own id, is no second chat of its launch (as in the installed build, the two rows stand).
    db.append([{ type: "conversation", conversation: { ...(chat("p2") as object), launch: { id: "launch-p2", chat: "p2", subject } } as never }]);
    expect(db.list().map((c) => c.id).sort()).toContain("p2");
    // A launch named by no record of its own (the key "k" is not the record's id): free for a real chat.
    db.append([{ type: "conversation", conversation: chat("real", "launch-k") }]);
  } finally {
    db.close();
  }
});
