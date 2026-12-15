import { constants, existsSync, renameSync, writeFileSync } from "node:fs";
import { open as openFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { computerName, NAME_RULE, shownName } from "../../contracts/src/computers";
import { UnsafePermissions, assertPrivate, canonicalFingerprint, privateDir } from "./identity";
import { noModeBits, ownedByMe } from "../../shared/src/platform-fs";

/** A computer the host lets in: the fingerprint of its identity, and the name it was given. */
export interface TrustedDevice {
  fingerprint: string;
  name: string;
  addedAt: number;
}

/**
 * The host's trust list, in SQLite (docs/connect.md, «Fiducia»). Every change is a transaction
 * on the list as it is at that moment (BEGIN IMMEDIATE: one writer at a time, with a lock the
 * system holds and lets go of when its holder dies, never by age), and it raises the list's
 * revision. No writer ever writes back a list it read earlier: a removal cannot be undone by a
 * writer that was slow, suspended or asleep. A caller that decided on a list it showed can make
 * its change conditional on that list's revision (`ifRevision`): if anything changed since, the
 * change is refused.
 */
export const TRUST_FILE = "connect-trust.sqlite";
/** The JSON list of earlier versions, taken in once. */
const OLD_FILE = "connect-trust.json";
const WRITE_WAIT = 5_000;
const READ_WAIT = 2_000;

export class StaleTrust extends Error {
  constructor() {
    super("The Connect trust list changed since it was read: nothing was changed");
  }
}

const unreadable = () => new Error("The Connect trust list is not readable");

async function checked(dir: string) {
  await assertPrivate(dir, 0o022, "the Connect trust list's folder");
  await assertPrivate(join(dir, TRUST_FILE), 0o022, "the Connect trust list");
}

function open(dir: string, wait: number) {
  try {
    const db = new DatabaseSync(join(dir, TRUST_FILE));
    db.exec(`PRAGMA busy_timeout = ${wait}; PRAGMA journal_mode = DELETE;`);
    return db;
  } catch {
    throw unreadable();
  }
}

/**
 * The host's trust list; none yet is an empty one. A list it cannot read, or one others could
 * have written, throws: the host then lets no one in.
 */
export async function readTrust(dir: string): Promise<TrustedDevice[]> {
  return (await readTrustAt(dir)).devices;
}

/**
 * The list and its revision, as one fact: read in one transaction (a snapshot no writer commits
 * into), after the JSON list of earlier versions has been taken in.
 */
export async function readTrustAt(dir: string): Promise<{ devices: TrustedDevice[]; revision: number }> {
  await migrate(dir);
  if (!existsSync(join(dir, TRUST_FILE))) return { devices: [], revision: 0 };
  await checked(dir);
  const db = open(dir, READ_WAIT);
  try {
    db.exec("BEGIN");
    try {
      if (!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'devices'").get()) return { devices: [], revision: 0 };
      const rows = db.prepare("SELECT fingerprint, name, added_at AS addedAt FROM devices ORDER BY rowid").all() as unknown as TrustedDevice[];
      const revision = Number((db.prepare("SELECT value FROM meta WHERE key = 'revision'").get() as { value?: number } | undefined)?.value ?? 0);
      return {
        revision,
        devices: rows.map((row) => {
          const fingerprint = canonicalFingerprint(row.fingerprint);
          if (!fingerprint || typeof row.addedAt !== "number") throw unreadable();
          // Read by the one rule (contracts/src/computers.ts): a name written before it, or by hand,
          // is shown on one line, never with a direction mark (GPT-6.2 Astra's eighth reading).
          return { fingerprint, name: shownName(row.name), addedAt: row.addedAt };
        }),
      };
    } finally {
      db.exec("COMMIT");
    }
  } catch (error) {
    if (error instanceof Error && /not readable/.test(error.message)) throw error;
    throw unreadable();
  } finally {
    db.close();
  }
}

/** The database file, made empty and the owner's alone before SQLite opens it: its journal takes the same rights. */
async function prepared(dir: string) {
  await privateDir(dir);
  const path = join(dir, TRUST_FILE);
  if (!existsSync(path)) {
    try {
      writeFileSync(path, "", { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  await checked(dir);
}

function schema(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS devices (fingerprint TEXT PRIMARY KEY, name TEXT NOT NULL, added_at INTEGER NOT NULL);
           CREATE TABLE IF NOT EXISTS seen (fingerprint TEXT PRIMARY KEY, at INTEGER NOT NULL);
           CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
           CREATE TABLE IF NOT EXISTS screen (fingerprint TEXT PRIMARY KEY, at INTEGER NOT NULL);
           INSERT OR IGNORE INTO meta (key, value) VALUES ('revision', 0);`);
}

/**
 * The JSON list of earlier versions, taken in once, before anything reads or changes the list:
 * its peers and a marker committed together in one transaction, the JSON renamed only after the
 * commit. A crash between the two leaves the JSON, which the marker keeps from being taken in
 * again (it would bring back a computer removed since).
 */
async function migrate(dir: string) {
  const old = join(dir, OLD_FILE);
  if (!existsSync(old)) return;
  const list = await oldList(dir, old);
  if (list === undefined) return;
  await prepared(dir);
  const db = open(dir, WRITE_WAIT);
  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      schema(db);
      if (!db.prepare("SELECT value FROM meta WHERE key = 'imported'").get()) {
        const insert = db.prepare("INSERT OR IGNORE INTO devices (fingerprint, name, added_at) VALUES (?, ?, ?)");
        for (const entry of Array.isArray(list) ? (list as Array<Partial<TrustedDevice>>) : []) {
          const fingerprint = canonicalFingerprint(entry?.fingerprint);
          if (fingerprint && typeof entry.name === "string") insert.run(fingerprint, entry.name, typeof entry.addedAt === "number" ? entry.addedAt : Date.now());
        }
        db.prepare("INSERT INTO meta (key, value) VALUES ('imported', 1)").run();
        db.prepare("UPDATE meta SET value = value + 1 WHERE key = 'revision'").run();
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }
  try {
    renameSync(old, `${old}.imported`);
  } catch {}
}

/**
 * The JSON list of earlier versions, if it is the owner's alone as the list itself must be: a
 * list another user could have written would become, once taken in, the list that lets computers
 * in. The checks and the read are on one open file (not a link), so what is read is what was
 * checked. A list that fails them is not taken in, and the host lets no one in until it is fixed
 * or removed (UnsafePermissions says which file and why). Unreadable JSON is left where it is.
 */
async function oldList(dir: string, old: string): Promise<unknown> {
  await assertPrivate(dir, 0o022, "the Connect trust list's folder");
  let file;
  try {
    file = await openFile(old, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new UnsafePermissions(`Cadrega Connect: the old Connect trust list ${old} could not be opened as a file (${(error as NodeJS.ErrnoException).code}), so it is not taken in`);
  }
  try {
    const stats = await file.stat();
    if (!stats.isFile()) throw new UnsafePermissions(`Cadrega Connect: the old Connect trust list ${old} is not a file, so it is not taken in`);
    if (!ownedByMe(stats))
      throw new UnsafePermissions(`Cadrega Connect: the old Connect trust list ${old} is not yours, so it is not taken in (wrong permissions)`);
    if (!noModeBits(stats, 0o022))
      throw new UnsafePermissions(`Cadrega Connect: the old Connect trust list ${old} has permissions ${(stats.mode & 0o777).toString(8)}, so it is not taken in: chmod ${(stats.mode & 0o755).toString(8)} it or remove it`);
    try {
      return JSON.parse(await file.readFile("utf8"));
    } catch {
      return undefined;
    }
  } finally {
    await file.close();
  }
}

export async function findTrusted(dir: string, fingerprint: string) {
  const canonical = canonicalFingerprint(fingerprint);
  if (!canonical) return undefined;
  return (await readTrust(dir)).find((device) => device.fingerprint === canonical);
}

export async function trustRevision(dir: string) {
  return (await readTrustAt(dir)).revision;
}

/**
 * The list's write lock held around `work`: SQLite's BEGIN IMMEDIATE on the list's own database, one
 * writer at a time, let go by the system if its holder dies. Also what the room's file is changed
 * under (room.ts, `underTrustLock`), so that a pairing's step «the room now, the trust, the ticket»
 * (pairing.ts) is wholly before or wholly after a rotation or a forgetting.
 */
async function locked<T>(dir: string, work: (db: DatabaseSync) => T): Promise<T> {
  await migrate(dir);
  await prepared(dir);
  const db = open(dir, WRITE_WAIT);
  try {
    try {
      db.exec("BEGIN IMMEDIATE");
    } catch (error) {
      throw /busy|locked/i.test(String((error as Error).message)) ? new Error("The Connect trust list is being changed by another process") : unreadable();
    }
    try {
      schema(db);
      const result = work(db);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }
}

/** One change, as one transaction on the list as it is now; the revision goes up by one. */
function change<T>(dir: string, ifRevision: number | undefined, work: (db: DatabaseSync) => { result: T; changed: boolean }): Promise<T> {
  return locked(dir, (db) => {
    const revision = Number((db.prepare("SELECT value FROM meta WHERE key = 'revision'").get() as { value: number }).value);
    if (ifRevision !== undefined && ifRevision !== revision) throw new StaleTrust();
    // Seed from older lists before a first change can delete the previous epoch.
    db.exec(`INSERT INTO meta (key, value)
             SELECT 'last_added_at', COALESCE((SELECT MAX(added_at) FROM devices), 0)
             WHERE NOT EXISTS (SELECT 1 FROM meta WHERE key = 'last_added_at')`);
    const { result, changed } = work(db);
    if (changed) db.prepare("UPDATE meta SET value = value + 1 WHERE key = 'revision'").run();
    return result;
  });
}

/**
 * Something else of this Computer's Connect folder done under the list's write lock, with the list
 * untouched: the room's file replaced or removed (room.ts). `work` is synchronous: nothing waits
 * while the lock is held.
 */
export function underTrustLock<T>(dir: string, work: () => T): Promise<T> {
  return locked(dir, () => work());
}

/** Given up before the list was written: the list is as it was. */
export class NotWritten extends Error {}

declare const DEADLINE: unique symbol;
/** A deadline on the monotonic clock, made only by `deadlineIn`: a wall-clock number cannot be one. */
export interface Deadline {
  readonly at: number;
  readonly [DEADLINE]: true;
}
const deadlines = new WeakSet<Deadline>();
/**
 * The one way to a deadline: `ms` from now, on the monotonic clock (`performance.now()`). A
 * duration that is not a finite number above zero is refused: `Infinity` would make a deadline
 * that never passes.
 */
export function deadlineIn(ms: number): Deadline {
  if (!Number.isFinite(ms) || !(ms > 0)) throw new RangeError("A deadline is a finite number of milliseconds above zero");
  const deadline = Object.freeze({ at: performance.now() + ms }) as Deadline;
  deadlines.add(deadline);
  return deadline;
}

/**
 * Adds a computer, or renames one already there, whatever the spelling of its fingerprint (adding
 * it twice is adding it once).
 *
 * `until`, and `unless` (a pairing the person left: its cancel): compared here and only here,
 * inside the transaction once it holds the list's lock, and again after `alongside`, just before
 * the write: the wait for that lock blocks this thread (SQLite's busy wait), so no timer or
 * signal could say the deadline passed meanwhile; this comparison does. Past it, or anything but a
 * `deadlineIn` deadline, nothing is written.
 *
 * `alongside`: read inside the same transaction, after the deadline and before the write, and its
 * value returned; its throw leaves the list as it was. A pairing reads the room there (pairing.ts),
 * so the ticket it makes is of the room as it is when the trust is written.
 */
export async function trustDevice<T = undefined>(dir: string, fingerprint: string, name: string, options: { ifRevision?: number; until?: Deadline; unless?: AbortSignal; alongside?: () => T } = {}): Promise<T> {
  const canonical = canonicalFingerprint(fingerprint);
  if (!canonical) throw new Error("Not a Connect fingerprint");
  const valid = computerName(name);
  if (!valid) throw new Error(`A computer's name needs to be ${NAME_RULE}: the trust list is as it was`);
  return change(dir, options.ifRevision, (db) => {
    // In time, and not given up by the person (`unless`, GPT-6.2 Astra's A9): one look, here alone.
    const inTime = () => (options.until === undefined || (deadlines.has(options.until) && performance.now() < options.until.at)) && !options.unless?.aborted;
    if (!inTime()) throw new NotWritten("Too late: the trust list is as it was");
    const result = options.alongside ? options.alongside() : (undefined as T);
    // `alongside` reads synchronously and may take long: the deadline is compared again after it,
    // just before the write, so that the key is never written past it.
    if (!inTime()) throw new NotWritten("Too late: the trust list is as it was");
    // A computer named again goes to the end, as one added now; a pairing made again starts with
    // the screen off (its consent is of the pairing it was given to).
    // addedAt is also the pairing epoch. Never reuse it across a fast forget/re-pair
    // (even in the same millisecond, in another process, or after a clock adjustment).
    const last = db.prepare("SELECT value FROM meta WHERE key = 'last_added_at'").get();
    const addedAt = Math.max(Date.now(), Number(last?.value ?? 0) + 1);
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('last_added_at', ?)").run(addedAt);
    db.prepare("DELETE FROM devices WHERE fingerprint = ?").run(canonical);
    db.prepare("DELETE FROM screen WHERE fingerprint = ?").run(canonical);
    db.prepare("INSERT INTO devices (fingerprint, name, added_at) VALUES (?, ?, ?)").run(canonical, valid, addedAt);
    return { result, changed: true };
  });
}

/**
 * When a computer of the list last came in (the host, at each session it admits): beside the list,
 * never part of it, so its revision does not move. Gone with the computer when it is removed.
 */
export async function markSeen(dir: string, fingerprint: string, at = Date.now()) {
  const canonical = canonicalFingerprint(fingerprint);
  if (!canonical) return;
  await locked(dir, (db) => void db.prepare("INSERT OR REPLACE INTO seen (fingerprint, at) SELECT fingerprint, ? FROM devices WHERE fingerprint = ?").run(at, canonical));
}

/** When each computer of the list last came in, by its fingerprint; none for one never seen. */
export async function readSeen(dir: string): Promise<Record<string, number>> {
  if (!existsSync(join(dir, TRUST_FILE))) return {};
  await checked(dir);
  const db = open(dir, READ_WAIT);
  try {
    if (!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'seen'").get()) return {};
    const rows = db.prepare("SELECT fingerprint, at FROM seen").all() as Array<{ fingerprint: string; at: number }>;
    return Object.fromEntries(rows.filter((r) => canonicalFingerprint(r.fingerprint) && typeof r.at === "number").map((r) => [r.fingerprint, r.at]));
  } catch {
    throw unreadable();
  } finally {
    db.close();
  }
}

/** Renames a computer of the list, and nothing else (its place and when it was added stay). Says whether it was there. */
export async function renameDevice(dir: string, fingerprint: string, name: string) {
  const canonical = canonicalFingerprint(fingerprint);
  if (!canonical) throw new Error("Not a Connect fingerprint");
  const valid = computerName(name);
  if (!valid) throw new Error(`A computer's name needs to be ${NAME_RULE}: the trust list is as it was`);
  return change(dir, undefined, (db) => {
    const renamed = Number(db.prepare("UPDATE devices SET name = ? WHERE fingerprint = ?").run(valid, canonical).changes) > 0;
    return { result: renamed, changed: renamed };
  });
}

/** Removes a computer: its sessions are cut and its next connection refused. Says whether it was there. */
export async function forgetDevice(dir: string, fingerprint: string, options: { ifRevision?: number } = {}) {
  const canonical = canonicalFingerprint(fingerprint);
  if (!canonical) throw new Error("Not a Connect fingerprint");
  return change(dir, options.ifRevision, (db) => {
    db.prepare("DELETE FROM seen WHERE fingerprint = ?").run(canonical);
    db.prepare("DELETE FROM screen WHERE fingerprint = ?").run(canonical);
    const removed = Number(db.prepare("DELETE FROM devices WHERE fingerprint = ?").run(canonical).changes) > 0;
    return { result: removed, changed: removed };
  });
}

/**
 * «<nome> può controllare lo schermo» (docs/connect.md, «Lo schermo di un Computer»): the consent,
 * decided on THIS Computer, for one computer of its list, bound to its fingerprint. Off by default:
 * a computer added, or paired again, has none. Beside the list, never part of it (its revision does
 * not move, as for `seen`), in the same database: the host, which watches the list's file, reads it
 * when a screen stream opens and again after every wait, and cuts a viewing whose consent went.
 * «Rimuovi» (`forgetDevice`) takes it away in the same transaction. Turned on only for a computer
 * that is in the list now (one removed meanwhile gets nothing). Says whether that computer is in
 * the list.
 */
export async function allowScreen(dir: string, fingerprint: string, on: boolean, at = Date.now()) {
  const canonical = canonicalFingerprint(fingerprint);
  if (!canonical) throw new Error("Not a Connect fingerprint");
  return locked(dir, (db) => {
    const listed = !!db.prepare("SELECT 1 FROM devices WHERE fingerprint = ?").get(canonical);
    if (on) db.prepare("INSERT OR REPLACE INTO screen (fingerprint, at) SELECT fingerprint, ? FROM devices WHERE fingerprint = ?").run(at, canonical);
    else db.prepare("DELETE FROM screen WHERE fingerprint = ?").run(canonical);
    return listed;
  });
}

/**
 * The fingerprints that may control this Computer's screen now: those in the list AND with the
 * consent, read together in one transaction (a fact of one moment: S5). None when the list does not
 * exist yet; a list that cannot be used throws, and then no one may.
 */
export async function readScreen(dir: string): Promise<Set<string>> {
  if (!existsSync(join(dir, TRUST_FILE))) return new Set();
  await checked(dir);
  const db = open(dir, READ_WAIT);
  try {
    db.exec("BEGIN");
    try {
      if (!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'screen'").get()) return new Set();
      const rows = db.prepare("SELECT screen.fingerprint AS fingerprint FROM screen JOIN devices ON devices.fingerprint = screen.fingerprint").all() as Array<{ fingerprint: string }>;
      return new Set(rows.map((row) => canonicalFingerprint(row.fingerprint)).filter((f): f is string => !!f));
    } finally {
      db.exec("COMMIT");
    }
  } catch {
    throw unreadable();
  } finally {
    db.close();
  }
}

/** Whether that computer may control this Computer's screen now (`readScreen`); a list that cannot be used says no. */
export async function screenAllowed(dir: string, fingerprint: string) {
  const canonical = canonicalFingerprint(fingerprint);
  if (!canonical) return false;
  return (await readScreen(dir).catch(() => new Set<string>())).has(canonical);
}
