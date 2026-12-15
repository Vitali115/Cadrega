import { KEEPER } from "./keeper-program";
import { hold, removeHeld, type Held } from "../../shared/src/held";
import { own, withNodeRuntimeEnv } from "../../shared/src/processes";
import type { ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

/**
 * A core holds its data folder for as long as it lives, and says where it runs
 * (docs/connect.md, "A core that outlives the window").
 *
 * The hold is an exclusive SQLite lock on `.locks/core.lock`: a lock of the system (fcntl), let
 * go when its process ends however it ends. It is held by a keeper, a small process of the core's
 * that does nothing else: an fcntl lock is let go when ANY descriptor of its process on that file
 * closes, and the core reads files it is asked to (attachments, a chat's folder) which could be
 * this one, or a link to it. In the keeper nothing else opens anything. The keeper goes when its
 * stdin closes, which the system does when the core ends, however it ends; a keeper that goes
 * while the core lives takes the folder with it, and the core goes too (`onLost`).
 *
 * A second core on the same folder waits a while for it (the one before may be closing), then
 * goes before it writes anything. This is the one place that keeps two cores off one folder; the
 * shell's own `shell.lock` keeps two windows off it, and a shell asks the system which process
 * holds this lock (the keeper, named in core.json) to know which core is the folder's.
 */
export class DataFolderTaken extends Error {
  constructor(readonly dataDir: string) {
    super(`Another Cadrega core holds ${dataDir}`);
  }
}

/** Where the lock is, for a shell that asks the system who holds it (apps/shell/src/core.rs). */
export const lockPath = (dataDir: string) => join(dataDir, ".locks", "core.lock");

/** The keeper: takes the lock (trying every 250 ms until its wait is over), says so, holds it until stdin closes. */


let keeper: ChildProcess | undefined;
let releasing = false;

/** The keeper's pid: the process the system names as the lock's holder. */
export const lockHolder = () => keeper?.pid;

/**
 * When a process started, as the system says: with its pid, the identity of one process (a pid
 * alone may be another process's by now). Linux: /proc/<pid>/stat; macOS: ps.
 */
export function processStart(pid: number): string | undefined {
  if (!Number.isInteger(pid) || pid < 2) return undefined;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  } catch {}
  try {
    return own("system ps").execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** The core that holds the folder, by its pid and start: `.locks/holder.json`, written once the lock is taken. */
const holderPath = (dataDir: string) => join(dataDir, ".locks", "holder.json");

/**
 * The earlier holder of THIS folder, if it still runs: the same pid and the same start, and this
 * folder (a copy of a folder carries its holder record, which names the original).
 */
function earlierHolderAlive(dataDir: string) {
  let said: { pid?: unknown; start?: unknown; dataDir?: unknown };
  try {
    said = JSON.parse(readFileSync(holderPath(dataDir), "utf8"));
  } catch {
    return false;
  }
  if (typeof said.pid !== "number" || said.pid === process.pid || typeof said.start !== "string") return false;
  if (said.dataDir !== realpathSync(dataDir)) return false;
  return processStart(said.pid) === said.start;
}

function startKeeper(dataDir: string, wait: number) {
  // Electron's binary runs as Node only with ELECTRON_RUN_AS_NODE; a standalone Node is not given it.
  const child = own("resident keeper").spawn(process.execPath, ["-e", KEEPER, lockPath(dataDir), String(wait)], {
    env: withNodeRuntimeEnv({ ...process.env }),
    stdio: ["pipe", "pipe", "ignore"],
  });
  const said = new Promise<string>((resolve) => {
    const lines = createInterface({ input: child.stdout! });
    lines.once("line", (line) => {
      lines.close();
      resolve(line);
    });
    child.once("exit", () => resolve("gone"));
    child.once("error", () => resolve("gone"));
  });
  return { child, said };
}

/**
 * Takes the folder. Two facts must agree, and are checked together after the lock is held: the
 * lock is this core's keeper's, and no earlier core still runs (a core whose keeper died is still
 * alive, maybe suspended, and could write; the lock alone would let a second core in beside it).
 * Only then is this core named the holder.
 */
export async function holdDataFolder(dataDir: string, wait = 15_000, onLost: () => void = () => {}) {
  if (keeper) return;
  mkdirSync(join(dataDir, ".locks"), { recursive: true, mode: 0o700 });
  const until = Date.now() + wait;
  for (;;) {
    const { child, said } = startKeeper(dataDir, Math.max(0, until - Date.now()));
    const answer = await said;
    if (answer === "taken") throw new DataFolderTaken(dataDir);
    if (answer !== "held") {
      child.kill();
      throw new Error(`The data folder's lock could not be taken (${answer})`);
    }
    if (earlierHolderAlive(dataDir)) {
      // Its keeper is gone but it is not: this lock is let go of again, and the wait goes on.
      const gone = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.stdin?.end();
      await gone;
      if (Date.now() >= until) throw new DataFolderTaken(dataDir);
      await new Promise((resolve) => setTimeout(resolve, 250));
      continue;
    }
    const temporary = `${holderPath(dataDir)}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify({ pid: process.pid, start: processStart(process.pid) ?? "", dataDir: realpathSync(dataDir) }), { mode: 0o600 });
    renameSync(temporary, holderPath(dataDir));
    heldHolder = hold(holderPath(dataDir));
    keeper = child;
    child.once("exit", () => {
      keeper = undefined;
      if (!releasing) onLost();
    });
    // The keeper must not keep a process alive that is done (a test, a core closing).
    child.unref();
    (child.stdin as unknown as { unref?: () => void }).unref?.();
    (child.stdout as unknown as { unref?: () => void }).unref?.();
    return;
  }
}

/**
 * This core's own folder for working files with the person's content (dictation's clean-up runs its
 * tools there): `<data>/run/core/<random>`, made exclusively (docs/shell.md, "What Cadrega
 * removes"), once this core holds the folder. It goes when this core ends. Nothing else there is
 * touched: what a killed core left stays, inside the data folder (a place is no proof of who made
 * what is in it; Sol's eighth reading).
 */
export function coreRunFolder(dataDir: string): string {
  const space = join(dataDir, "run", "core");
  for (const folder of [join(dataDir, "run"), space]) {
    try {
      mkdirSync(folder, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (!lstatSync(folder).isDirectory()) throw new Error(`${folder} is not a folder (a link or a file): it is left as it is`);
  }
  const own = join(space, randomBytes(8).toString("hex"));
  mkdirSync(own, { mode: 0o700 });
  // Removed at exit only if its path still leads to the folder made here (packages/shared/src/held.ts):
  // a data folder moved aside and a copy restored at its path keeps its copy (Sol's ninth reading).
  const made = hold(own);
  process.once("exit", () => void removeHeld(made, "the working folder this core made"));
  return own;
}

/** Lets go of the folder: no longer named its holder, then the keeper's stdin closes and it goes. */
export async function releaseDataFolder(dataDir?: string) {
  const held = keeper;
  if (!held) return;
  releasing = true;
  // Only the record this process wrote, still at its path (packages/shared/src/held.ts), and still naming it.
  if (dataDir)
    try {
      if ((JSON.parse(readFileSync(holderPath(dataDir), "utf8")) as { pid?: number }).pid === process.pid && heldHolder?.path === holderPath(dataDir)) removeHeld(heldHolder, "the holder record this core wrote");
    } catch {}
  const gone = new Promise<void>((resolve) => held.once("exit", () => resolve()));
  held.stdin?.end();
  await gone;
  releasing = false;
}

/**
 * `core.json`: where the core that holds the folder listens, its token and its desktop link.
 * Read by a shell that attaches to a core already running and by the Connect host beside it.
 * It is a hint, never the proof: the lock is. A reader checks the process is alive and that the
 * core answers with this token before trusting it (a core killed with -9 leaves it behind).
 */
export const CORE_RECORD = "core.json";

export interface CoreRecord {
  name?: string;
  pid: number;
  /** The process that holds the folder's lock for this core (its keeper). */
  lockHolder: number;
  /** The folder's real path: a record copied with a folder names another folder. */
  dataDir: string;
  url: string;
  token: string;
  link: { path: string; token: string } | null;
  /** Which build runs: said to a remote window, never compared (the wire's version is: `wire`). */
  build: string;
  /** The same, readable by a person: the app's version and when this build was made (`releaseOf`). */
  release?: string;
  /** The version of the wire it speaks (packages/contracts/src/wire.ts). */
  wire?: number;
  startedAt: number;
  /** It outlives the window that started it (CADREGA_CORE_RESIDENT=1). */
  resident: boolean;
}

/** The records this process wrote last, held by their identity (packages/shared/src/held.ts). */
let heldHolder: Held | undefined;
let heldRecord: Held | undefined;

export function writeCoreRecord(dataDir: string, record: CoreRecord) {
  const path = join(dataDir, CORE_RECORD);
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(temporary, JSON.stringify(record), { mode: 0o600, flag: "wx" });
  renameSync(temporary, path);
  heldRecord = hold(path);
}

export function readCoreRecord(dataDir: string): CoreRecord | undefined {
  try {
    const record = JSON.parse(readFileSync(join(dataDir, CORE_RECORD), "utf8")) as Partial<CoreRecord>;
    if (typeof record.pid !== "number" || typeof record.url !== "string" || typeof record.token !== "string") return undefined;
    return record as CoreRecord;
  } catch {
    return undefined;
  }
}

/** Removes the record at the end, only if it is still this process's. */
export function clearCoreRecord(dataDir: string, pid = process.pid) {
  // Only the record this process wrote, still at its path, and still naming the process asked.
  if (readCoreRecord(dataDir)?.pid === pid && heldRecord?.path === join(dataDir, CORE_RECORD)) removeHeld(heldRecord, "the record this core wrote");
}

/**
 * The build as a person reads it: the app's version (the package.json two folders above the
 * bundle) and the day and time the bundle was made, e.g. «0.1.0 · 18/11/2026 14:32».
 */
export function releaseOf(bundle: string) {
  let version = "?";
  try {
    const read = JSON.parse(readFileSync(join(bundle, "..", "..", "..", "package.json"), "utf8")) as { version?: unknown };
    if (typeof read.version === "string" && /^[0-9A-Za-z.+-]{1,40}$/.test(read.version)) version = read.version;
  } catch {}
  try {
    const made = statSync(bundle).mtime;
    const two = (n: number) => String(n).padStart(2, "0");
    return `${version} · ${two(made.getDate())}/${two(made.getMonth() + 1)}/${made.getFullYear()} ${two(made.getHours())}:${two(made.getMinutes())}`;
  } catch {
    return version;
  }
}

/** The build: the bundle's own bytes, so two copies of the same build agree and any change differs. */
export function buildOf(bundle: string) {
  try {
    return createHash("sha256").update(readFileSync(bundle)).digest("hex").slice(0, 16);
  } catch {
    return "dev";
  }
}
