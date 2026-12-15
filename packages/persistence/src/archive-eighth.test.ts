// The eighth reading's reproducers (review-tests/coda-riga-eighth-head.test.ts), tracked with their
// decided outcomes (one superseded assertion dropped, said where), and its three confirmations.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { afterAll, expect, it } from "vitest";
import { Database } from "./database";
import { relocateLegacyBot } from "../../core/src/bot-workspace";
import { caught, closedError } from "./start-words";
import { fromStorageReply } from "./errors";

const root = mkdtempSync(join(tmpdir(), "coda-eighth-tests-"));
const marker = "PRIVATE_EIGHTH_FIXTURE";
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
  return spawnSync(process.execPath, ["scripts/archive-check.mjs", "--all", "--full-copy", ...flags, path], { env: { ...process.env, TMPDIR: root }, encoding: "utf8", timeout: 90_000 });
}
const output = (run: ReturnType<typeof check>) => String(run.stdout).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));

// --- 1. Spelling, where the workspace itself is not there. ---
// `byIdentity` falls back, when neither path exists, to the parents' real paths compared as strings.
// `fs.realpathSync` does not give a folder its stored case, so an alias by case of the data folder
// makes the two parents differ and the comparison says "another folder": no record. The product,
// given the launcher's spelling, takes the relocation: the Bots folder is created first, and here it
// cannot be (a file stands there), so the installed build and D both stop the start. Exit 0.
it("does not certify a legacy Bot whose folder is gone when --data-dir merely spells the folder differently", async () => {
  const base = join(root, "gone"), data = join(base, "Data"), legacy = join(data, "bots"), blocked = join(base, "bots-is-a-file");
  mkdirSync(legacy, { recursive: true });
  writeFileSync(blocked, "not a folder");
  const other = join(base, "data");
  if (!existsSync(other)) return; // A case-sensitive volume: the other spelling is another folder.
  const extra = { cwd: join(legacy, "bot"), bot };
  await expect(relocateLegacyBot(chat("bot", extra) as never, legacy, blocked)).rejects.toThrow();
  await expect(relocateLegacyBot(chat("bot", extra) as never, legacy, blocked)).rejects.toThrow(/could not be moved/);
  const path = archive("gone", [["bot", extra]]);
  const exact = check(path, "--demo=0", "--data-dir=" + data, "--bots-dir=" + blocked);
  expect(exact.status, exact.stdout + exact.stderr).toBe(1);
  const spelled = check(path, "--demo=0", "--data-dir=" + other, "--bots-dir=" + blocked);
  expect(spelled.status, spelled.stdout + spelled.stderr).not.toBe(0);
});

// --- 2. "It always scans for Bots that look legacy, whether or not --data-dir is given." ---
// With --data-dir given, a Bot is compared only against that folder. A Bot whose workspace is
// `<some other folder>/bots/<id>` (what the scan without --data-dir calls a candidate) passes
// unseen when the folder given is not the launcher's (a second instance's data folder, the project
// folder without `.cadrega`). With the launcher's folder both builds stop; here the exit is 0.
it("still reports a Bot that looks legacy under another folder than the one given", async () => {
  const base = join(root, "elsewhere"), data = join(base, "live", ".cadrega"), legacy = join(data, "bots"), bots = join(base, "new-bots"), wrong = join(base, "dev", ".cadrega");
  mkdirSync(join(legacy, "bot"), { recursive: true });
  mkdirSync(join(bots, "bot"), { recursive: true });
  mkdirSync(join(wrong, "bots"), { recursive: true });
  const extra = { cwd: join(legacy, "bot"), bot };
  await expect(relocateLegacyBot(chat("bot", extra) as never, legacy, bots)).rejects.toThrow(/both/);
  const path = archive("elsewhere", [["bot", extra]]);
  expect(check(path, "--demo=0", "--data-dir=" + data, "--bots-dir=" + bots).status).toBe(1);
  // Without --data-dir the same Bot is a candidate, exit 2 (this holds).
  expect(check(path, "--demo=0", "--bots-dir=" + bots).status).toBe(2);
  // Superseded (decided at the eighth reading): with another data folder given, the product's own
  // comparison says this Bot is not a legacy one, so exit 0 is the true verdict for that folder;
  // the receipt names the folder the verdict was decided with.
  const other = check(path, "--demo=0", "--data-dir=" + wrong, "--bots-dir=" + bots);
  expect(other.stderr).toContain(`Cartella dei dati della prova: ${wrong} (--data-dir)`);
});

// --- 3. The receiver of a worker's reply rebuilds words from parts it does not check. ---
// `where.table` is checked by the sender (`made`), not by the receiver: `words` prints it as given
// when its own check fails. A row diagnosis crosses as text altogether (`table` and `problem`),
// and `caught` keeps a row diagnosis's message as it is.
it("checks on the receiver's side the table a reply's address names", () => {
  const internal = fromStorageReply({ kind: "internal", retryable: false, reason: "Unknown turn", where: { table: `turns, riga "${marker}`, label: "k" } } as never);
  expect(internal.message).not.toContain(marker);
  const conflict = fromStorageReply({ kind: "conflict", code: "conflict", current: null, reason: "Conflitto con lo stato salvato", where: { table: marker, label: "k" } } as never);
  expect(conflict.message).not.toContain(marker);
});
it("does not rebuild a row diagnosis from a reply's free text", () => {
  const row = fromStorageReply({ kind: "row", table: "conversations", key: "k", problem: `campo cwd: ${marker}` } as never);
  expect(caught(row, "It could not start ({code})")).not.toContain(marker);
  const tabled = fromStorageReply({ kind: "row", table: marker, key: "k", problem: "campo cwd mancante o non valido" } as never);
  expect(tabled.message).not.toContain(marker);
});
// `made` marks an error as the list's without making its words: the message it had stays.
it("makes the words of what it marks as closed", () => {
  // Decided form: no marker is exported; closedError makes the words and sets them as the message.
  const error = closedError(() => new Error(marker), "It is working");
  expect(error.message).toBe("It is working");
  expect(caught(error, "It could not start ({code})")).toBe("It is working");
});

// --- 4. Confirmations: the documented line reaches exit 0 where there is nothing to move. ---
it("CONFIRMED: exits 0 on the documented command's shape with Bots already in the Bots folder", () => {
  const base = join(root, "clean"), data = join(base, ".cadrega"), bots = join(base, "bots");
  mkdirSync(join(bots, "here"), { recursive: true });
  mkdirSync(data, { recursive: true });
  const rows: [string, Record<string, unknown>][] = [
    ["here", { cwd: join(bots, "here"), bot }],          // its workspace exists
    ["missing", { cwd: join(bots, "missing"), bot }],    // its workspace is gone
    ["plain", { cwd: "/fixture" }],                      // not a Bot
  ];
  const path = archive("clean", rows);
  // The data folder without a legacy `bots`, then with an empty one: nothing to move either way.
  const first = check(path, "--demo=1", "--data-dir=" + data, "--bots-dir=" + bots);
  expect(first.status, first.stdout + first.stderr).toBe(0);
  expect(output(first).filter(r => r.kind === "configuration")).toEqual([]);
  mkdirSync(join(data, "bots"));
  const second = check(path, "--demo=1", "--data-dir=" + data, "--bots-dir=" + bots);
  expect(second.status, second.stdout + second.stderr).toBe(0);
  // A trailing slash on the folder given changes nothing.
  expect(check(path, "--demo=1", "--data-dir=" + data + "/", "--bots-dir=" + bots).status).toBe(0);
});
// The Bots folder left to the product's default, as in the documented line: the checker only
// reads names under the default folder (nothing is created); no record, exit 0.
it("CONFIRMED: exits 0 with the Bots folder left to the product's default and no legacy Bot", () => {
  const base = join(root, "default-root"), data = join(base, ".cadrega");
  mkdirSync(data, { recursive: true });
  const path = archive("default-root", [["plain", { cwd: "/fixture" }]]);
  const result = check(path, "--demo=1", "--data-dir=" + data);
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
// A folder that cannot be listed between the data folder and a Bot does not turn into a clean verdict.
it("CONFIRMED: a legacy Bot named exactly as the launcher names it is never exit 0", () => {
  const base = join(root, "exact"), data = join(base, ".cadrega"), legacy = join(data, "bots"), bots = join(base, "bots");
  mkdirSync(join(legacy, "bot"), { recursive: true });
  mkdirSync(bots, { recursive: true });
  const path = archive("exact", [["bot", { cwd: join(legacy, "bot"), bot }]]);
  expect(check(path, "--demo=1", "--data-dir=" + data, "--bots-dir=" + bots).status).toBe(2);
  chmodSync(bots, 0o500);
  try { expect(check(path, "--demo=1", "--data-dir=" + data, "--bots-dir=" + bots).status).toBe(1); }
  finally { chmodSync(bots, 0o700); }
});

// --- 5. The receipt does not say which folders the verdict was decided with. ---
// Decided on the wrong-folder case: it is enough that the checker states, in plain words, the data
// folder and the Bots folder it decided with (the default included), so a wrong one is seen.
it("states on its receipt the data folder and the Bots folder it decided with", () => {
  const base = join(root, "stated"), data = join(base, ".cadrega"), bots = join(base, "bots");
  mkdirSync(data, { recursive: true });
  mkdirSync(bots);
  const path = archive("stated", [["plain", { cwd: "/fixture" }]]);
  const result = check(path, "--demo=1", "--data-dir=" + data, "--bots-dir=" + bots);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toContain(data);
  expect(result.stderr).toContain(bots);
});

// --- 6. The differential's journal folding has nothing to fold. ---
// `foldEvents` folds only runs of `item.part` appends of finished turns. The generator of the
// differential writes none, so "each build folds the whole journal" compares rows no fold touched:
// in a scratch copy a fold that skips runs of two ran 0 times in the differential, which passed
// (the fold's own unit tests caught it). The fixed seeds must hold something a fold removes.
it("gives the differential's fold comparison something to fold", async () => {
  // @ts-expect-error Plain JavaScript, the differential's own generator.
  const { mixedArchive } = await import("../../../scripts/archive-oracle/mixed.mjs");
  let removed = 0, parts = 0;
  for (let i = 0; i < 150; i++) {
    const input = mixedArchive(Database, (0x5eed + i * 7919) >>> 0);
    try {
      const sql = new DatabaseSync(input.source, { readOnly: true });
      try { parts += Number(sql.prepare("SELECT count(*) AS n FROM events WHERE data LIKE '{\"type\":\"item.part\"%'").get()?.n ?? 0); } finally { sql.close(); }
      const db = new Database(input.source, () => {});
      try {
        try { db.replayIngress(false); db.recover(); } catch { /* an archive whose start stops is not folded by the differential either */ continue; }
        for (let round = 0; round < 1000; round++) {
          try { const step = db.foldJournal(1e9, 1000); removed += step.removed; if (!step.more) break; } catch { break; }
        }
      } finally { db.close(); }
    } finally { input.clean(); }
  }
  expect({ parts, removed }).toEqual({ parts: expect.any(Number), removed: expect.any(Number) });
  expect(removed, `item.part events in the 150 fixed archives: ${parts}`).toBeGreaterThan(0);
}, 300_000);

// --- 7. The statement trace still does not see how a connection is opened. ---
// In a scratch copy the archive's connection opened with `{ timeout: 5000,
// enableDoubleQuotedStringLiterals: true }` and the differential, the source rule and the archive
// suites passed. The options change what a start does when another process holds the archive and
// what SQL the connection accepts.
it("records the options a connection is opened with", async () => {
  // @ts-expect-error Plain JavaScript seam.
  const { startTrace, stopTrace } = await import("../../../scripts/archive-oracle/trace.mjs");
  startTrace();
  // Through the module object, as the bundled builds and every worker reach node:sqlite (a static
  // named import under vitest keeps the original class: there the source rule stands for it).
  const { DatabaseSync: Opened } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const db = new Opened(":memory:", { timeout: 5000 });
  const trace = stopTrace() as { method: string; options?: Record<string, unknown>; args?: unknown[] }[];
  db.close();
  expect(JSON.stringify(trace)).toContain("5000");
});
