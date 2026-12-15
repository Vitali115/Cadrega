import { own } from "../../shared/src/processes";
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, type Stats } from "node:fs";
import { lstat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { noModeBits, ownedByMe, posixPermissions, restrictToUser } from "../../shared/src/platform-fs";

/**
 * Connect's locks between processes for one paired Computer (docs/connect.md, «Dimentica»;
 * GPT-6.2 Astra's third reading, rules 3 and 4). Advisory locks of the system (flock: macOS takes
 * them at `open` with O_EXLOCK or O_SHLOCK, the Rust shell with `flock`, the same lock), let go
 * when the holder's descriptor closes, however its process ends. Two files per key, beside the
 * folder of Computers, each made once and NEVER removed: a lock file removed and made again is
 * another file, which a newcomer would lock at once while the old holder still holds the old one.
 *
 * - `<connect>/.locks/computers/<key>.lock`, the PUBLICATION lock, exclusive and waited for: held
 *   by whoever writes `<connect>/computers/<key>.json` (computer-file.ts `saveComputer`: a pairing,
 *   «Rinomina»), by «Dimentica» and its recovery (forget.ts), and by a contact recorded after a
 *   check (contacts.ts). The helper and the command line (`pair-accept`) are two processes.
 * - `<connect>/.locks/profiles/<key>.lock`, the USE lock of a window's folder `<data>/computers/<key>/`:
 *   held SHARED, for its whole life, by every process that uses that folder (the window's shell,
 *   apps/shell/src/computer_hold.rs, taken before it makes the folder; its helper,
 *   `holdComputerWindow`). «Dimentica» takes it EXCLUSIVE and never waits: a holder is a window
 *   still open, and a failure to take it is a refusal, never «free».
 *
 * Both are taken only on a file that is Connect's (rule 6, below).
 */

/** macOS's open(2) flags for a lock taken at open (sys/fcntl.h); Node does not name them. */
const SHARED_LOCK = 0x10;
const EXCLUSIVE_LOCK = 0x20;
/**
 * Windows (libuv's uv/win.h UV_FS_O_EXLOCK): the file opened with no sharing at all. Windows' share
 * modes are a lock taken at open, as macOS's O_EXLOCK is: an exclusive open fails while any other
 * handle is open (a shared holder), and every open fails while it is held; shared opens (Node's
 * default sharing) go together. A refusal is the system's sharing violation, EBUSY. Released when
 * the descriptor closes, however its process ends. The Rust shell's hold on Windows takes the same.
 */
export const WINDOWS_EXCLUSIVE_OPEN = 0x10000000;
const KEY = /^[A-Za-z0-9_-]{43}$/;

/** The flags of an open that locks, never waiting, never through a link at the last step. */
export function lockFlags(kind: "shared" | "exclusive", platform: NodeJS.Platform = process.platform) {
  if (platform === "linux") return constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  if (platform === "win32") return constants.O_RDONLY | (kind === "exclusive" ? WINDOWS_EXCLUSIVE_OPEN : 0);
  if (platform !== "darwin") throw new Error("Cadrega Connect: the locks of a Computer's files are macOS's (O_EXLOCK, O_SHLOCK): nothing is changed here");
  return constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW | (kind === "shared" ? SHARED_LOCK : EXCLUSIVE_LOCK);
}
const flags = (kind: "shared" | "exclusive") => lockFlags(kind);
/** A lock held by another: EAGAIN (flock, O_EXLOCK); on Windows the sharing violation, EBUSY. */
export function lockBusy(error: unknown, platform: NodeJS.Platform = process.platform) {
  const code = (error as NodeJS.ErrnoException)?.code ?? "";
  return ["EAGAIN", "EWOULDBLOCK"].includes(code) || (platform === "win32" && code === "EBUSY");
}
const busy = (error: unknown) => lockBusy(error);
const key = (pin: string) => {
  if (!KEY.test(pin)) throw new Error("Not a Connect fingerprint");
  return pin;
};
const euid = () => (typeof process.geteuid === "function" ? process.geteuid() : -1);

/** The use lock of the window's folder `<data>/computers/<key>/`. */
export const useLockFile = (data: string, pin: string) => join(data, "connect", ".locks", "profiles", `${key(pin)}.lock`);
/** The publication lock of `<key>.json` in a folder of Computers `computers` (`<connect>/computers` → `<connect>/.locks/computers/<key>.lock`). */
export const publicationLockFile = (computers: string, pin: string) => join(dirname(computers), ".locks", "computers", `${key(pin)}.lock`);

/** A window is open on that Computer: a process holds its folder's use lock. */
export class WindowOpen extends Error {}
/** A lock not taken because its file, or a folder on its way, is not Connect's (rule 6): a refusal, never «free» nor «may publish». */
export class LockRefused extends Error {}

/*
 * Rule 6 (docs/connect.md, «I lock di un Computer»; GPT-6.2 Astra's fourth reading, F7): a lock is
 * taken only on a file that is ours, by the same rule here and in the shell's hold
 * (apps/shell/src/computer_hold.rs):
 *   1. each folder from `<connect>` (the folder that holds `computers/` and `.locks/`) down to the
 *      lock's folder (`.locks`, then `computers` or `profiles`) is made 0700 if missing, then looked
 *      at without following a link (lstat): a real directory, owned by this user (effective uid),
 *      not writable by group or others;
 *   2. the lock file is opened with O_NOFOLLOW (a link refused), made 0600 if missing (O_EXCL: then
 *      it is set to exactly 0600 on its descriptor, whatever the umask);
 *   3. then fstat on the OPEN descriptor: a regular file, owned by this user, mode exactly 0600, one
 *      link.
 * Anything else refuses (`LockRefused`, or the system's error): the descriptor is closed, the lock
 * means nothing. A wrong mode is refused, never repaired: Connect makes these files 0600 and never
 * changes them, so another mode means something else made or changed it, and a descriptor opened
 * while it was open to others may still be held; the person removes it (with no window open on that
 * Computer) and Connect makes it again. Node has no openat: a folder swapped for a link between its
 * check and the open, by a process of this same user, is not caught (that process could take or
 * remove the lock itself anyway).
 */
function privateFolders(connect: string, folder: string): Stats {
  const below = relative(connect, folder);
  if (below.startsWith("..") || isAbsolute(below)) throw new LockRefused(`Cadrega Connect: ${folder} is not inside ${connect}`);
  // Windows: a folder made here is restricted to this user by its access list (best effort, not waited for).
  if (mkdirSync(connect, { recursive: true, mode: 0o700 }) !== undefined) void restrictToUser(connect, { folder: true });
  let at = connect;
  let last: Stats | undefined;
  for (const part of ["", ...(below ? below.split(sep) : [])]) {
    if (part) {
      at = join(at, part);
      try {
        mkdirSync(at, { mode: 0o700 });
        void restrictToUser(at, { folder: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    const stats = lstatSync(at);
    const why = stats.isSymbolicLink() ? "a link" : !stats.isDirectory() ? "not a directory" : !ownedByMe(stats, undefined, euid()) ? "another user's" : !noModeBits(stats, 0o022) ? "writable by group or others" : undefined;
    if (why) throw new LockRefused(`Cadrega Connect: ${at} is not a private folder of Connect's (${why}): no lock is taken there`);
    last = stats;
  }
  return last!;
}

/** The lock file `file` under `<connect>`, opened with the lock `kind` taken, never waiting, by rule 6. A holder: the system's EAGAIN, as it is. */
function openLock(connect: string, file: string, kind: "shared" | "exclusive"): number {
  privateFolders(connect, dirname(file));
  let fd: number;
  let made = false;
  try {
    fd = openSync(file, flags(kind) | constants.O_CREAT | constants.O_EXCL, 0o600);
    made = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    fd = openSync(file, flags(kind));
  }
  try {
    // Windows: no POSIX mode to set (its bits are the read-only attribute's), nor to read.
    if (made && posixPermissions()) fchmodSync(fd, 0o600);
    const stats = fstatSync(fd);
    if (!stats.isFile() || !ownedByMe(stats, undefined, euid()) || (posixPermissions() && (stats.mode & 0o7777) !== 0o600) || stats.nlink !== 1)
      throw new LockRefused(
        `Cadrega Connect: ${file} is not a lock of Connect's (a regular file, this user's, mode 0600, one link): nothing is taken on it; with no window open on that Computer, remove it and Cadrega makes it again`,
      );
    if (process.platform === "linux") {
      // fd 3 is a dup of our open file description. Linux keeps flock on that
      // description after the one-shot utility exits, until our last close.
      const lock = own("computer flock").spawnSync("/usr/bin/flock", [kind === "shared" ? "-s" : "-x", "-n", "-E", "42", "3"], {
        stdio: ["ignore", "ignore", "pipe", fd],
      });
      if (lock.status === 42) throw Object.assign(new Error("Computer lock is held"), { code: "EAGAIN" });
      if (lock.status !== 0 || lock.error) throw new LockRefused(`Cannot lock ${file} with /usr/bin/flock (util-linux): ${lock.error?.message || lock.stderr?.toString().trim() || lock.signal || `exit ${lock.status}`}`);
    }
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/** This module's way to make a hold: assigned once, inside the class (before it is used), and never exported. */
let issue: (pin: string, dev: number, ino: number) => PublicationHold;
/**
 * The publication lock of one key, held: given to what runs under it (`withPublicationLock`), and
 * asked for by every write of that key's files (`heldFor`), so that nothing writes them without it.
 * Made ONLY here, by the function that took the lock (its constructor is private; `issue` is this
 * module's own), and accepted only by identity among the holds this module issued and still holds
 * (`issued`), never by its fields (GPT-6.2 Astra's fifth reading, V6).
 */
export class PublicationHold {
  private constructor(
    readonly pin: string,
    /** The folder of Computers it was taken for, as the system names it (lstat: device, inode). */
    readonly dev: number,
    readonly ino: number,
  ) {}
  static {
    issue = (pin, dev, ino) => new PublicationHold(pin, dev, ino);
  }
}
/** The holds this module issued and that are still held, by identity. */
const issued = new WeakSet<PublicationHold>();

/** That `hold` is `pin`'s publication lock, issued here and still held, for the data folder `data` (its folder of Computers, the same directory): what a write of that key's files checks first. */
export async function heldFor(hold: PublicationHold, data: string, pin: string) {
  const computers = await lstat(join(data, "connect", "computers")).catch(() => undefined);
  if (!issued.has(hold) || hold.pin !== pin || !computers?.isDirectory() || computers.dev !== hold.dev || computers.ino !== hold.ino)
    throw new Error(`Cadrega Connect: ${pin}'s files are written only under its publication lock`);
}

/**
 * `work` under the publication lock of `pin` in the folder of Computers `computers`, waited for up
 * to `wait` ms; the lock is let go when `work` ends, however it ends. The folders are taken as
 * NAMED, never resolved first (GPT-6.2 Astra's fifth reading, V5): `<connect>`, the folder that
 * holds `computers`, then `computers` itself, then `.locks/computers`, each checked by rule 6 (made
 * 0700 if missing; a real directory, this user's, not writable by group or others), the walk itself
 * the check; a link anywhere on it refuses. Two processes that name the same folders lock the same
 * file, whatever links lie above `<connect>`.
 */
export async function withPublicationLock<T>(computers: string, pin: string, work: (hold: PublicationHold) => Promise<T>, wait = 30_000): Promise<T> {
  const connect = dirname(computers);
  const folder = privateFolders(connect, computers);
  const file = publicationLockFile(computers, pin);
  const until = Date.now() + wait;
  let fd: number;
  for (;;) {
    try {
      fd = openLock(connect, file, "exclusive");
      break;
    } catch (error) {
      if (!busy(error)) throw error;
      if (Date.now() >= until) throw new Error(`Cadrega Connect: another process is still saving or forgetting this Computer (${file}): nothing was changed`);
      await sleep(20);
    }
  }
  const hold = issue(pin, folder.dev, folder.ino);
  issued.add(hold);
  try {
    return await work(hold);
  } finally {
    issued.delete(hold);
    closeSync(fd);
  }
}

/**
 * The use lock of `<data>/computers/<pin>/`, exclusive, for «Dimentica» and its recovery: held
 * until `release`. A holder (a window on that Computer, its shell or its helper) → `WindowOpen`,
 * after trying for `patience` ms (none by default); any other failure is thrown as it is: the lock
 * not taken is never «free».
 */
export async function takeUseLock(data: string, pin: string, patience = 0): Promise<{ release(): Promise<void> }> {
  const file = useLockFile(data, pin);
  const until = Date.now() + patience;
  for (;;) {
    try {
      const fd = openLock(join(data, "connect"), file, "exclusive");
      let open = true;
      return {
        release: async () => {
          if (open) closeSync(fd);
          open = false;
        },
      };
    } catch (error) {
      if (!busy(error)) throw error;
      if (Date.now() >= until) throw new WindowOpen(`a process holds ${file}`);
      await sleep(20);
    }
  }
}

/** A folder as NAMED (lstat, never following a link): there and a real directory, not there, or a refusal (a link, or not a folder). */
function asNamed(path: string): boolean {
  let stats: Stats;
  try {
    stats = lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) throw new LockRefused(`${path} is not a folder of this data folder's own (a link, or not a folder)`);
  return true;
}

/**
 * A window on another Computer (its helper, apps/desktop/main.ts, as its shell does in
 * apps/shell/src/computer_hold.rs): its folder `profile` (`<data>/computers/<key>`, the helper's
 * userData) held through the use lock, SHARED, for as long as the descriptor returned stays open
 * (the process's life: it is never closed). Taken before anything touches that folder, then checked
 * under the hold: the pairing `pairing` is there and pins that key, and no «Dimentica» of that key
 * is open (`<data>/connect/computers/.staging/forget-<key>.json`). Anything else throws, and the
 * window does not start: an «Apri» that arrives after «Dimentica» stops here.
 */
/** The single window's helper profile inside a Computer's window folder (apps/shell/src/computer_hold.rs `IN_WINDOW_PROFILE`). */
export const IN_WINDOW_PROFILE = "in-window";

/**
 * The helper of another Computer inside this Mac's single window (P1a, R2 of the door's reading):
 * its userData `profile` is `<data>/computers/<key>/in-window`, a profile of its own, never the
 * window folder itself, which is the mirror window's («Apri») userData (two Electrons on one
 * userData: the second quits on the single-instance lock). The window folder is held as any
 * window's (`holdComputerWindow`, `folderId`), and under that hold the profile must be, as named,
 * the very folder `profileId` names, as the shell made it (computer_hold.rs `in_window_profile`).
 */
export function holdInWindowProfile(profile: string, pairing: string, folderId: string, profileId: string): number {
  if (basename(profile) !== IN_WINDOW_PROFILE)
    throw new Error(`the profile of this Computer's helper in the window (${profile}) is not <data>/computers/<key>/${IN_WINDOW_PROFILE}`);
  const fd = holdComputerWindow(dirname(profile), pairing, folderId);
  if (!sameFolder(profile, profileId)) {
    closeSync(fd);
    throw new Error(`the profile of this Computer's helper in the window (${profile}) is not the one its shell made (${profileId || "none said"})`);
  }
  return fd;
}

/**
 * Whether `folder` is, as named (never through a link), the very folder `id` names (`<device>:<inode>`,
 * as the window's shell's door holds it: apps/shell/src/computer_hold.rs `open_window`).
 */
export function sameFolder(folder: string, id: string): boolean {
  if (!/^\d+:\d+$/.test(id)) return false;
  try {
    const stats = lstatSync(folder, { bigint: true });
    return stats.isDirectory() && !stats.isSymbolicLink() && `${stats.dev}:${stats.ino}` === id;
  } catch {
    return false;
  }
}

/**
 * `folderId`: the window's folder as its shell's door holds it (device:inode); when given, the
 * folder must be that very one (`sameFolder`), checked under this hold.
 */
export function holdComputerWindow(profile: string, pairing: string, folderId?: string): number {
  const pin = basename(profile);
  if (!KEY.test(pin) || basename(dirname(profile)) !== "computers")
    throw new Error(`the folder of this window (${profile}) is not a Computer's (<data>/computers/<key>)`);
  const data = dirname(dirname(profile));
  // The two paths are one key's in one data folder, by the door's rule (apps/shell/src/core.rs
  // `window_in`), and every folder on their way is taken as named, never through a link (GPT-6.2
  // Astra's eighth reading); the window's folder may be missing yet (its shell makes it under its hold).
  if (pairing !== join(data, "connect", "computers", `${pin}.json`)) throw new Error(`the pairing ${pairing} is not this window's (<data>/connect/computers/${pin}.json)`);
  for (const folder of [data, join(data, "connect"), join(data, "connect", "computers")])
    if (!asNamed(folder)) throw new Error(`this Mac is not paired with ${pin} (no ${folder})`);
  if (asNamed(join(data, "computers"))) asNamed(profile);
  const file = useLockFile(data, pin);
  let fd: number;
  try {
    fd = openLock(join(data, "connect"), file, "shared");
  } catch (error) {
    if (busy(error)) throw new Error("this Computer is being forgotten here («Dimentica»)");
    throw error;
  }
  try {
    const mark = join(data, "connect", "computers", ".staging", `forget-${pin}.json`);
    let forgetting = true;
    try {
      lstatSync(mark);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      forgetting = false;
    }
    if (forgetting) throw new Error("a «Dimentica» of this Computer is open here: it ends at the next start of Cadrega");
    let said: unknown;
    try {
      if (!lstatSync(pairing).isFile()) throw new Error("a link, or not a file");
      said = (JSON.parse(readFileSync(pairing, "utf8")) as { pin?: unknown })?.pin;
    } catch (error) {
      throw new Error(`this Computer's pairing (${pairing}) cannot be read: ${(error as Error).message.split("\n")[0]}`);
    }
    if (said !== pin) throw new Error(`this Computer's pairing (${pairing}) is not the one of ${pin}`);
    if (folderId !== undefined && !sameFolder(profile, folderId))
      throw new Error(`this window's folder (${profile}) is not the one its shell holds (${folderId || "none said"})`);
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}
