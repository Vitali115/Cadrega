// The tenth reading's reproducers (review-tests/coda-riga-tenth-head.test.ts), tracked with their
// inputs unchanged, and its two confirmations.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { afterAll, expect, it } from "vitest";
import { Database } from "./database";
import { relocateLegacyBot } from "../../core/src/bot-workspace";
const root = mkdtempSync(join(tmpdir(), "coda-tenth-tests-"));
const chat = (id: string, extra: Record<string, unknown> = {}) => ({ id, cwd: "/fixture", title: "fixture", createdAt: 1, updatedAt: 1, provider: "demo", model: "fixture", runId: null, state: "idle", ...extra });
const sqlOf = (db: Database) => (db as unknown as { db: DatabaseSync }).db;
const bot = { name: "Bot", label: "", description: "" };
afterAll(() => rmSync(root, { recursive: true, force: true }));
function archive(name: string, rows: [string, Record<string, unknown>][]) {
  const path = join(root, name + ".sqlite");
  const db = new Database(path);
  try { for (const [id, extra] of rows) sqlOf(db).prepare("INSERT INTO conversations VALUES(?,?,1)").run(id, JSON.stringify(chat(id, extra))); } finally { db.close(); }
  return path;
}
function check(path: string, ...flags: string[]) {
  return spawnSync(process.execPath, ["scripts/archive-check.mjs", "--all", "--full-copy", "--demo=1", ...flags, path], { env: { ...process.env, TMPDIR: root }, encoding: "utf8", timeout: 120_000 });
}
const output = (run: ReturnType<typeof check>) => String(run.stdout).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));

// --- 1. A doubt where no spelling of the data folder could make the product move the Bot. ---
// The product moves a Bot only when its stored workspace is, as a string, `<data folder>/bots/<id>`:
// the tail `/bots/<id>` has to be there exactly, whatever the data folder is. A stored workspace
// whose last name differs from the id in case alone is not that for any data folder; the product
// never moves it, with the launcher's spelling or any other. The whole paths are compared by
// identity, find the same entry on a volume that ignores case, and the checker says the outcome
// depends on how the data folder is spelled: exit 2, and advice (pass the launcher's value) that
// cannot settle it. The comparison by identity belongs to the two data folders, once the tail is
// there exactly.
it("does not doubt a Bot that no spelling of the data folder would make the product move", async () => {
  const base = join(root, "tail"), data = join(base, ".cadrega"), legacy = join(data, "bots"), bots = join(base, "bots");
  mkdirSync(join(legacy, "bot"), { recursive: true });
  mkdirSync(bots, { recursive: true });
  if (!existsSync(join(legacy, "BOT"))) return; // A case-sensitive volume: another entry, no doubt arises.
  const extra = { cwd: join(legacy, "BOT"), bot };
  // The product, with the launcher's own value: not a legacy Bot, nothing moved, nothing thrown.
  const stored = chat("bot", extra);
  await expect(relocateLegacyBot(stored as never, legacy, bots)).resolves.toBe(stored);
  expect(existsSync(join(bots, "bot"))).toBe(false);
  const result = check(archive("tail", [["bot", extra]]), "--data-dir=" + data, "--bots-dir=" + bots);
  expect(output(result).filter(r => r.kind === "configuration"), result.stderr).toEqual([]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
});

// --- 2. Confirmations. ---
// Where the disk does not answer, the strings' verdict stands: a stored workspace below a file, one
// with a NUL byte, one whose name is too long. And three hundred Bots in their Bots folder, each
// told to the checker as a pair to compare, still end in exit 0 with no record.
it("CONFIRMED: no doubt where the disk does not answer, and none for many Bots that are not legacy", () => {
  const base = join(root, "unanswered"), data = join(base, ".cadrega"), bots = join(base, "bots");
  mkdirSync(join(data, "bots"), { recursive: true });
  mkdirSync(bots, { recursive: true });
  writeFileSync(join(base, "a-file"), "not a folder");
  const rows: [string, Record<string, unknown>][] = [
    ["below-a-file", { cwd: join(base, "a-file", "bots", "below-a-file"), bot }],
    ["nul", { cwd: join(base, "with\u0000nul", "bots", "nul"), bot }],
    ["long", { cwd: join(base, "n".repeat(300), "bots", "long"), bot }],
  ];
  for (let i = 0; i < 300; i++) rows.push(["bot-" + i, { cwd: join(bots, "bot-" + i), bot }]);
  mkdirSync(join(bots, "bot-0"));
  const result = check(archive("unanswered", rows), "--data-dir=" + data, "--bots-dir=" + bots);
  expect(output(result).filter(r => r.kind === "configuration"), result.stderr).toEqual([]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
  // The pairs are the checker's own business: no stored path is printed.
  expect(result.stdout + result.stderr).not.toContain("a-file");
});
// The same Bots without --data-dir: only those the product could move under some data folder.
it("CONFIRMED: without --data-dir only a Bot some data folder would make the product move is a record", () => {
  const base = join(root, "nodata");
  const rows: [string, Record<string, unknown>][] = [
    ["candidate", { cwd: join(base, "anything", "bots", "candidate"), bot }],
    ["elsewhere", { cwd: join(base, "workspaces", "elsewhere"), bot }],
    ["other-tail", { cwd: join(base, "anything", "bots", "OTHER-TAIL"), bot }],
  ];
  const result = check(archive("nodata", rows));
  expect(result.status, result.stdout + result.stderr).toBe(2);
  expect(output(result).filter(r => r.kind === "configuration").map(r => r.key)).toEqual(["candidate"]);
  expect(result.stderr).toContain("segnaposto");
});

// --- 3. "A disk that does not answer leaves the strings' verdict" also where the strings differ only in case. ---
// The stored workspace and `<data folder>/bots/<id>` under the folder given differ in the case of
// one name, below a folder nobody may enter. With the launcher's spelling the product takes the
// relocation and stops (it cannot read the workspace either); the checker, given that spelling,
// exits 2 (not read). Given the other spelling, the disk does not answer, the strings say "another path", and
// the exit is 0: a clean verdict that depends on the spelling. Where the disk does not answer and
// the two paths are equal once case and Unicode form are set aside, that is "not established".
it("does not take the strings' verdict from a silent disk when the strings differ only in case", async () => {
  const { chmodSync } = await import("node:fs");
  const base = join(root, "silent"), locked = join(base, "locked"), data = join(locked, "Data"), bots = join(base, "bots");
  mkdirSync(join(data, "bots", "bot"), { recursive: true });
  mkdirSync(bots, { recursive: true });
  const extra = { cwd: join(data, "bots", "bot"), bot };
  const path = archive("silent", [["bot", extra]]);
  chmodSync(locked, 0o000);
  try {
    if (process.getuid?.() === 0) return; // root reads everything: the disk answers.
    await expect(relocateLegacyBot(chat("bot", extra) as never, join(data, "bots"), bots)).rejects.toThrow(/could not be moved/);
    const exact = check(path, "--data-dir=" + data, "--bots-dir=" + bots);
    // (2 here, not 1: the child's own sandbox cannot be given a folder nobody may enter, and says "not read".)
    expect(exact.status, exact.stdout + exact.stderr).toBe(2);
    const spelled = check(path, "--data-dir=" + join(locked, "data"), "--bots-dir=" + bots);
    expect(spelled.status, spelled.stdout + spelled.stderr).not.toBe(0);
  } finally { chmodSync(locked, 0o700); }
});
