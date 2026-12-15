/**
 * `compact-database PATH`: the chats' database brought to today's shape once, with Cadrega
 * closed (docs/events.md, «Il journal ripiegato»). Run by Electron as Node:
 *
 *   ELECTRON_RUN_AS_NODE=1 <Electron> dist/core/compact-database.mjs <data>/cadrega.sqlite
 *
 * 1. Folds the journal of every finished turn (fold.ts), in place, as the app does a slice at
 *    a time: it takes nothing but time, and the file stays one every version reads.
 * 2. Writes it again (`VACUUM INTO`, auto_vacuum=INCREMENTAL: from then on the app gives freed
 *    pages back as it frees them), checks the same rows in every table and a sound file, and
 *    puts it in its place: what the fold freed leaves the disk before a clone needs room.
 * 3. On a clone of that (APFS: no space until it diverges), relinks the forks made before
 *    version 15, which copied their source, so each reads its source through its cut
 *    (`relinkCopyForks`), and rebuilds every projection from the journal; then checks that
 *    every chat shows what it showed: each row's kind, title, status, reactions and parts, in
 *    order, ids aside (a relinked fork shows its source's rows under their own ids). Any
 *    difference, and the database stays as 2 left it.
 * 4. Writes the clone again the same way and puts it in place; the database before the relink
 *    stays beside it as `<name>.before-compact.sqlite` until the person deletes it.
 *
 * `--check` stops after the check in 3, leaving the database as 2 left it.
 */
import { own } from "../../shared/src/processes";
import { createHash } from "node:crypto";
import { copyFileSync, constants, existsSync, renameSync, rmSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { inventory } from "./inventory";
import { Database } from "./database";

const path = process.argv[2];
const checkOnly = process.argv.includes("--check");
if (!path || !existsSync(path)) {
  console.error("Usage: compact-database <path to cadrega.sqlite> [--check], with Cadrega closed");
  process.exit(1);
}
const gb = (bytes: number) => `${(bytes / 1e9).toFixed(2)} GB`;
const stem = path.replace(/\.sqlite$/, "");
const work = stem + ".work.sqlite",
  next = stem + ".compact.sqlite",
  kept = stem + ".before-compact.sqlite";
for (const file of [work, next, kept]) if (existsSync(file)) throw new Error(`${file} is in the way: move or delete it first`);
const seconds = (since: number) => `${((performance.now() - since) / 1000).toFixed(0)} s`;

// Cadrega open on it would be writing as this rewrites. A lock does not say it is not: in WAL
// mode an idle connection holds none. Whoever has the file open does (lsof, Mac and Linux).
if (process.platform !== "win32") {
  const linux = process.platform === "linux";
  const files = linux ? [path, path + "-wal"].filter(existsSync) : [path, path + "-wal"];
  const lsof = linux ? "/usr/bin/lsof" : process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof";
  const holders = own("system copy").spawnSync(lsof, linux ? ["-w", "-t", ...files] : ["-t", ...files], { encoding: "utf8" });
  if (linux && (holders.error || holders.signal || (holders.status !== 0 && holders.status !== 1) || holders.stderr?.trim()))
    throw new Error("Cannot check the database for other writers with /usr/bin/lsof; compaction stopped");
  const pids = holders.stdout?.split(/\s+/).filter(Boolean) ?? [];
  if (pids.length) {
    console.error(`The database is open (processes ${pids.join(", ")}): close Cadrega first`);
    process.exit(1);
  }
}

const before = statSync(path).size;
console.log(`${path}: ${gb(before)}`);

// 1. The fold, in place.
let started = performance.now();
const db = new Database(path);
let removed = 0,
  turns = 0;
for (;;) {
  const r = db.foldJournal(2000, 5000);
  removed += r.removed;
  turns += r.turns;
  if (!r.more) break;
  process.stdout.write(`\rfolding: ${turns} turns, ${removed} events removed`);
}
console.log(`\rfolded ${turns} turns, ${removed} events removed in ${seconds(started)}`);

/**
 * What a person sees of each chat, ids aside, as a fingerprint: the whole history twice over
 * does not fit in the heap (V8's 4 GB under Electron), one chat at a time does.
 */
const seen = async (database: Database) => {
  const chats = new Map<string, string>();
  for await (const conversation of inventory(database)) {
    const hash = createHash("sha256");
    for (const i of database.page(conversation.id, Number.MAX_SAFE_INTEGER, 1_000_000).items)
      hash.update(JSON.stringify([i.kind, i.title, i.status, i.reactions ?? null, (i.parts ?? []).map((p) => [p.kind, p.format, p.text])]) + "\n");
    chats.set(conversation.id, hash.digest("hex"));
  }
  return chats;
};
db.close();
const counts = (connection: DatabaseSync) =>
  Object.fromEntries(
    connection
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'item_search_%' AND name<>'sqlite_sequence'")
      .all()
      .map((row) => [String(row.name), Number(connection.prepare(`SELECT count(*) AS n FROM "${String(row.name)}"`).get()!.n)]),
  );
const clone = (from: string, to: string) => {
  if (process.platform === "darwin") own("system copy").execFileSync("/bin/cp", ["-c", from, to]);
  else copyFileSync(from, to, constants.COPYFILE_FICLONE);
};
const fail = (message: string): never => {
  for (const file of [work, work + "-wal", work + "-shm", next]) rmSync(file, { force: true });
  console.error(message);
  process.exit(1);
};
/** `from` written again into `next` with auto_vacuum=INCREMENTAL, checked: the same rows, a sound file. */
const rewrite = (from: string) => {
  const since = performance.now();
  const source = new DatabaseSync(from);
  source.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const rows = counts(source);
  source.exec("PRAGMA auto_vacuum=INCREMENTAL");
  source.exec(`VACUUM INTO '${next.replaceAll("'", "''")}'`);
  source.close();
  const check = new DatabaseSync(next);
  const after = counts(check);
  const mode = Number(check.prepare("PRAGMA auto_vacuum").get()!.auto_vacuum);
  const quick = String(Object.values(check.prepare("PRAGMA quick_check").get()!)[0]);
  check.close();
  const changed = Object.keys(rows).filter((table) => rows[table] !== after[table]);
  if (changed.length || mode !== 2 || quick !== "ok") fail(`The new file is not ${from} (tables ${changed.join(", ") || "none"}, auto_vacuum ${mode}, quick_check ${quick}): nothing replaced`);
  console.log(`written again in ${seconds(since)}: ${gb(statSync(next).size)}`);
};

// 2. The folded database written again first: what the fold freed leaves the disk before a
// clone needs room. The same rows, so it takes the folded file's place.
rewrite(path);
for (const suffix of ["-wal", "-shm"]) rmSync(path + suffix, { force: true });
renameSync(next, path);
console.log(`${path}: ${gb(before)} -> ${gb(statSync(path).size)}, folded and written again`);

// 3. What every chat shows now.
started = performance.now();
const folded = new Database(path);
const shown = await seen(folded);
folded.close();
console.log(`read what ${shown.size} chats show in ${seconds(started)}`);

// 4. Relink and rebuild, on a clone; every chat must show what it showed.
clone(path, work);
started = performance.now();
const scratch = new Database(work);
const relinked = scratch.relinkCopyForks();
console.log(`relinked ${relinked.relinked.length} old forks (${relinked.relinked.reduce((a, r) => a + r.removed, 0)} copied events gone, ${relinked.relinked.reduce((a, r) => a + r.remapped, 0)} own events renamed), left ${relinked.left.length}: ${relinked.left.map((l) => `${l.id} (${l.why})`).join("; ") || "none"}`);
scratch.rebuild();
console.log(`rebuilt in ${seconds(started)}`);
started = performance.now();
const now = await seen(scratch);
scratch.close();
const differ = [...shown].filter(([id, rows]) => now.get(id) !== rows).map(([id]) => id);
const gone = [...shown.keys()].filter((id) => !now.has(id));
if (differ.length || gone.length || now.size !== shown.size)
  fail(`${differ.length} chats show something else after the relink (${differ.slice(0, 5).join(", ")}), ${gone.length} are gone: the database stays folded and compact, not relinked`);
console.log(`every chat shows what it showed (${now.size}), checked in ${seconds(started)}`);
if (checkOnly) fail("--check: the clone is deleted; the database is folded and compact, not relinked");

// 5. The relinked clone written again and put in place; the folded one stays beside it.
rewrite(work);
for (const file of [work, work + "-wal", work + "-shm"]) rmSync(file, { force: true });
for (const suffix of ["-wal", "-shm"]) rmSync(path + suffix, { force: true });
renameSync(path, kept);
renameSync(next, path);
console.log(`${path}: ${gb(before)} -> ${gb(statSync(path).size)}. The folded one before the relink is ${kept}: delete it once Cadrega opens as it should.`);
