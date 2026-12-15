// «Still what I hold» (docs/shell.md, "What Cadrega removes"): the Node side of the one rule the
// shell keeps in Rust (installation.rs `private::remove`, `destination`). A thing this process made
// is known by its identity (device and inode, taken when it was made), and every later use of its
// path, a write into it or its removal, first checks that the path still leads to that identity. If
// not, nothing is written or removed, and it is said once. Only node: imports, so the scripts
// (scripts/shell/*.mjs) load this file as it is.
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdtempSync, openSync, readSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** What this process made, by its path and its identity when it was made. */
export interface Held {
  readonly path: string;
  readonly dev: bigint;
  readonly ino: bigint;
}

/** What was just made at `path` by this process (exclusively), held by its identity: the entry itself, a link never followed. */
export function hold(path: string): Held {
  const seen = lstatSync(path, { bigint: true });
  return Object.freeze({ path, dev: seen.dev, ino: seen.ino });
}

/** Whether `held.path` still leads to what was made there (the entry itself, a link never followed). */
export function stillHeld(held: Held): boolean {
  try {
    const seen = lstatSync(held.path, { bigint: true });
    return seen.dev === held.dev && seen.ino === held.ino;
  } catch {
    return false;
  }
}

const said = new Set<string>();
function sayOnce(path: string, text: string) {
  if (said.has(path)) return;
  said.add(path);
  console.error(text);
}

/**
 * What this process made at `held.path`, removed with what is in it, only if the path still leads to
 * it; otherwise nothing is removed and it is said once (a path that leads nowhere any more is gone
 * already, and said nothing of). Whether it went.
 */
export function removeHeld(held: Held, what = "what Cadrega made there"): boolean {
  if (!stillHeld(held)) {
    let there = true;
    try {
      lstatSync(held.path);
    } catch {
      there = false;
    }
    if (there) sayOnce(held.path, `Cadrega: ${held.path} is no longer ${what}: nothing there is removed`);
    return false;
  }
  rmSync(held.path, { recursive: true, force: true });
  return true;
}

/** A folder's identity as the shell sends it with a picture's destination (installation.rs `destination`): `<device>:<inode>` of what the path leads to now, or none. */
export function folderIdentity(path: string): string | undefined {
  try {
    const seen = statSync(path, { bigint: true });
    return seen.isDirectory() ? `${seen.dev}:${seen.ino}` : undefined;
  } catch {
    return undefined;
  }
}

/** A held thing's identity as the shell and the ledger write it: `<device>:<inode>`. */
export const identityOf = (held: Held) => `${held.dev}:${held.ino}`;

/** The answers of a volume without hard links (exFAT, MS-DOS, many network shares), or of another volume. */
const NO_LINK = new Set(["ENOTSUP", "EOPNOTSUPP", "EPERM", "EXDEV", "EMLINK"]);

/** The bytes behind an open descriptor, from its start: their SHA-256 and their number. */
function digestOf(fd: number) {
  const hash = createHash("sha256");
  const piece = Buffer.alloc(1 << 20);
  let size = 0;
  for (let at = 0, read; (read = readSync(fd, piece, 0, piece.length, at)) > 0; at += read) {
    hash.update(piece.subarray(0, read));
    size += read;
  }
  return `${hash.digest("hex")}:${size}`;
}

/** An open descriptor's identity is the held one's. */
export function sameAs(fd: number, held: Held) {
  const seen = fstatSync(fd, { bigint: true });
  return seen.dev === held.dev && seen.ino === held.ino;
}

/** Keep directory operations rooted in the open directory even if its ordinary
 * pathname is replaced. Darwin's volume path names a vnode by device and inode.
 * Linux exposes the same open directory through procfs. */
export async function withHeldDirectory<T>(folder: Held, use: (entries: string) => Promise<T>, access: "held" | "private" = "held"): Promise<T> {
  if (process.platform === "win32") return withHeldPath(folder, use);
  const fd = openSync(folder.path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    if (!sameAs(fd, folder) || !stillHeld(folder)) throw new Error(`Directory identity changed: ${folder.path}`);
    if (access === "private") {
      const meta = fstatSync(fd);
      if (meta.uid !== process.getuid?.() || (meta.mode & 0o777) !== 0o700)
        throw Object.assign(new Error(`La cartella di recupero deve appartenere a questo utente e avere permessi 0700: ${folder.path}`), { code: "CADREGA_PRIVATE_DIRECTORY" });
    }
    const entries = process.platform === "darwin" ? `/.vol/${folder.dev}/${folder.ino}` : `/proc/self/fd/${fd}`;
    const seen = statSync(entries, { bigint: true });
    if (seen.dev !== folder.dev || seen.ino !== folder.ino) throw new Error(`Cannot hold directory: ${folder.path}`);
    const result = await use(entries);
    if (!stillHeld(folder)) throw new Error(`Directory identity changed: ${folder.path}`);
    return result;
  } finally { closeSync(fd); }
}

/**
 * Windows: Node opens no directory there and names no open one (no `/.vol`, no `/proc/self/fd`), so
 * the folder is used by its path, its identity (volume serial and file number) checked before and
 * after, a link refused. A swap between the check and a use, by a process of this same user, is not
 * caught there. Its privacy is its access list's, not POSIX bits (platform-fs.ts), so "private" asks
 * nothing more of it.
 */
async function withHeldPath<T>(folder: Held, use: (entries: string) => Promise<T>): Promise<T> {
  const check = () => {
    const seen = lstatSync(folder.path, { bigint: true });
    if (!seen.isDirectory() || seen.isSymbolicLink() || seen.dev !== folder.dev || seen.ino !== folder.ino) throw new Error(`Directory identity changed: ${folder.path}`);
  };
  check();
  const result = await use(folder.path);
  check();
  return result;
}

/**
 * The second no-replace way, for a volume without hard links: the name created exclusively (`wx`:
 * fails if anything, a link included, is there), the source's bytes copied into it through a
 * descriptor checked to be `made`, flushed, read back through the name and compared. The copy is
 * known by its open descriptor until it is verified (an MS-DOS volume numbers a file by its first
 * cluster, so an empty file's number changes when its first bytes are written). A copy that fails
 * or does not hold the same bytes is removed (it is ours, made exclusively a moment ago, and still
 * what the descriptor leads to) and nothing is published; the source is never touched here.
 */
function copyExclusive(made: Held, to: string): Held {
  const from = openSync(made.path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!sameAs(from, made)) throw new Error(`${made.path} is no longer what this process wrote: nothing is published`);
    const into = openSync(to, "wx", Number(fstatSync(from).mode & 0o777));
    const ours = (): Held => {
      const seen = fstatSync(into, { bigint: true });
      return Object.freeze({ path: to, dev: seen.dev, ino: seen.ino });
    };
    try {
      const piece = Buffer.alloc(1 << 20);
      for (let at = 0, read; (read = readSync(from, piece, 0, piece.length, at)) > 0; at += read) {
        for (let written = 0; written < read; ) written += writeSync(into, piece, written, read - written, at + written);
      }
      fsyncSync(into);
      const copied = ours();
      const back = openSync(to, constants.O_RDONLY | constants.O_NOFOLLOW);
      let same: boolean;
      try {
        same = sameAs(back, copied) && digestOf(back) === digestOf(from);
      } finally {
        closeSync(back);
      }
      if (!same) throw new Error(`${to} does not hold the bytes it was copied from: nothing is published`);
      return copied;
    } catch (error) {
      removeHeld(ours(), "the copy this process was making");
      throw error;
    } finally {
      closeSync(into);
    }
  } finally {
    closeSync(from);
  }
}

/**
 * Publication never clobbers (Sol's tenth and eleventh readings): `made` (a file this process just
 * wrote, under a name of its own) is put at `to` by a primitive that FAILS if the name is taken: a
 * hard link; or, where the volume has none (exFAT, MS-DOS, a network share), an exclusive copy,
 * verified before the source goes. Then its own temporary name goes by the rule. A name taken throws
 * EEXIST and leaves the taker alone; any other failure leaves `made` where it is. What was
 * published, held.
 */
export function publishExclusive(made: Held, to: string): Held {
  if (!stillHeld(made)) throw new Error(`${made.path} is no longer what this process wrote: nothing is published`);
  let published: Held;
  try {
    linkSync(made.path, to);
    published = hold(to);
    if (published.dev !== made.dev || published.ino !== made.ino) throw new Error(`${to} is not what was published there`);
  } catch (error) {
    if (!NO_LINK.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
    published = copyExclusive(made, to);
  }
  if (stillHeld(made)) unlinkSync(made.path);
  return published;
}

/**
 * The same, at a name this process published before (`previous`, a still refreshed in place): the
 * old one goes only if it is still that very file. Whatever is at the name is first moved into a
 * folder made exclusively for it beside the name (a rename into a new empty folder replaces
 * nothing; never a name derived from the clock). If it is not `previous`, it is put back by the
 * no-clobber rule and nothing is published; if it is, the new one is put at the name by the
 * no-clobber rule and the old one goes, then its folder. A file of anyone else's is never destroyed:
 * at worst it is said where it was left.
 */
export function republish(made: Held, to: string, previous: Held | undefined): Held {
  try {
    return publishExclusive(made, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !previous || !stillHeld(previous)) throw error;
  }
  const room = hold(mkdtempSync(join(dirname(to), ".cadrega-aside-")));
  const leave = () => {
    if (stillHeld(room)) rmdirSync(room.path);
  };
  const aside = join(room.path, basename(to));
  try {
    renameSync(to, aside);
  } catch (error) {
    leave();
    throw error;
  }
  const moved = hold(aside);
  if (moved.dev !== previous!.dev || moved.ino !== previous!.ino) {
    try {
      publishExclusive(moved, to);
      leave();
    } catch {
      console.error(`Cadrega: a file at ${to} was set aside at ${aside} and could not be put back: it is left there`);
    }
    throw Object.assign(new Error(`${to} is no longer what this process published there: nothing is published`), { code: "EEXIST" });
  }
  let published: Held;
  try {
    published = publishExclusive(made, to);
  } catch (error) {
    // The new one could not go to the name: the old one goes back, by the same rule.
    try {
      publishExclusive(moved, to);
      leave();
    } catch {
      console.error(`Cadrega: the picture at ${to} was set aside at ${aside} and could not be put back: it is left there`);
    }
    throw error;
  }
  if (removeHeld(moved, "the picture this process published before, set aside")) leave();
  return published;
}
