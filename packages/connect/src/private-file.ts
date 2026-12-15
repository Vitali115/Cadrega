import type { Stats } from "node:fs";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { modeExactly, noModeBits, ownedByMe, restrictToUser } from "../../shared/src/platform-fs";

/**
 * Small private files of Connect's own that are not the identity, the trust list or a pairing: a
 * window's road state (meter.ts), a Computer's last catalogue of private addresses (direct-cache.ts),
 * the host's direct port (direct-listen.ts). One reader and one writer, with the rules of the
 * identity's files: a regular file of this user's, one link, 0600, in a folder of this user's that
 * nobody else may enter (0700); read through no link, written whole or not at all.
 */
// The POSIX owner and bits as they always were; on Windows the access list is the folder's (platform-fs.ts).
const mine = (stats: Stats) => ownedByMe(stats);

/** `dir` made if missing (0700; on Windows this user's alone by its access list), then checked: a real folder of this user's, nobody else's to enter. */
export async function privateFolder(dir: string) {
  const made = await mkdir(dir, { recursive: true, mode: 0o700 });
  if (made !== undefined) await restrictToUser(dir, { folder: true });
  const stats = await lstat(dir);
  if (!stats.isDirectory() || !mine(stats) || !noModeBits(stats, 0o077)) throw new Error(`Cadrega Connect: ${dir} is not a private folder of this user's (0700): nothing is written there`);
}

/**
 * `bytes` written as `dir/name`, whole: to a file of its own made exclusively (0600) beside it,
 * synced, checked (a regular file, one link, this user's, the size written), then renamed over the
 * name. A failure leaves the file that was there as it was.
 */
export async function writePrivate(dir: string, name: string, bytes: Buffer) {
  if (!name || name !== basename(name) || name.startsWith(".")) throw new Error("Not a private file's name");
  await privateFolder(dir);
  const staged = join(dir, `.${name}.${randomBytes(8).toString("hex")}.tmp`);
  const handle = await open(staged, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  let done = false;
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    const written = await handle.stat();
    await handle.close();
    const there = await lstat(staged);
    if (!there.isFile() || there.nlink !== 1 || !mine(there) || !modeExactly(there, 0o600) || there.size !== bytes.length || there.ino !== written.ino)
      throw new Error(`Cadrega Connect: ${staged} is not as it was written`);
    await rename(staged, join(dir, name));
    done = true;
  } finally {
    if (!done) {
      await handle.close().catch(() => {});
      await unlink(staged).catch(() => {});
    }
  }
}

/**
 * `path` read whole, or nothing when it is missing: only a regular file of this user's, one link,
 * 0600, at most `max` bytes, in a folder of this user's (0700), opened without following a link.
 * Anything else throws.
 */
export async function readPrivate(path: string, max: number): Promise<Buffer | undefined> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.nlink !== 1 || !mine(stats) || !modeExactly(stats, 0o600) || stats.size > max)
      throw new Error(`Cadrega Connect: ${path} is not a private file of this user's (0600, at most ${max} bytes)`);
    const folder = await lstat(dirname(path));
    if (!folder.isDirectory() || !mine(folder) || !noModeBits(folder, 0o077)) throw new Error(`Cadrega Connect: ${dirname(path)} is not a private folder of this user's`);
    const bytes = await handle.readFile();
    if (bytes.length > max) throw new Error(`Cadrega Connect: ${path} grew past ${max} bytes`);
    return bytes;
  } finally {
    await handle.close();
  }
}

/** `path` removed if it is there; a link is unlinked, never followed. */
export async function removePrivate(path: string) {
  await unlink(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}
