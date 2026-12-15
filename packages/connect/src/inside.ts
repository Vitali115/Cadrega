import type { Stats } from "node:fs";
import { lstat, mkdir, realpath, rename, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import { ownedByMe } from "../../shared/src/platform-fs";

/** One level of a path: no separator, not «.» or «..», no NUL. */
// On Windows a backslash and a drive's colon also leave a level (a tightening there only).
const level = (name: string) => name.length > 0 && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\0") && (process.platform !== "win32" || !/[\\:]/.test(name));
const mine = (stats: Stats) => ownedByMe(stats);
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

/**
 * The path `root/<parts…>`, its folders on the way checked as `removeInside` checks them (real
 * folders of this user's, never a link), without removing anything; the last part may be missing,
 * and must not be a link. Throws what `removeInside` would refuse. Used to check, before the first
 * thing is removed, everything that will be (GPT-6.2 Astra's R8).
 */
export async function checkInside(root: string, ...parts: string[]): Promise<string> {
  if (!parts.length || !parts.every(level)) throw new Error("Not a path inside the data folder");
  let at = await realpath(root);
  for (let index = 0; index < parts.length - 1; index++) {
    at = join(at, parts[index]!);
    let stats: Stats;
    try {
      stats = await lstat(at);
    } catch (error) {
      // Missing on the way: nothing further there exists, nothing to go through.
      if (missing(error)) return join(at, ...parts.slice(index + 1));
      throw error;
    }
    if (stats.isSymbolicLink() || !stats.isDirectory() || !mine(stats)) throw new Error(`${at} is not a folder of the data folder's own: nothing is removed through it`);
  }
  const target = join(at, parts.at(-1)!);
  try {
    if ((await lstat(target)).isSymbolicLink()) throw new Error(`${target} is a link: nothing is removed through it`);
  } catch (error) {
    if (!missing(error)) throw error;
  }
  return target;
}

/** `root/<from…>` moved to `root/<to…>` (one rename, on one disk), both checked as `checkInside` checks; the folder of `to` made (0700) if missing. */
export async function moveInside(root: string, from: string[], to: string[]): Promise<boolean> {
  const source = await checkInside(root, ...from);
  // Its folder checked before anything is made there, and again after.
  await checkInside(root, ...to);
  await mkdir(join(await realpath(root), ...to.slice(0, -1)), { recursive: true, mode: 0o700 });
  const target = await checkInside(root, ...to);
  try {
    await rename(source, target);
    return true;
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}

/**
 * The one recursive removal of the app's own files (GPT-6.2 Astra's A13): `root/<parts…>`, and
 * nothing outside `root`. The root is taken once as its real path; each folder on the way below it
 * is looked at without following a link (lstat) and must be a real folder of this user's, never a
 * link; the last part, if it is a link, is unlinked and never followed. Before removing, the
 * parent's real path is checked to be the path walked (no link put there meanwhile). Anything else
 * is refused and nothing is removed. Something missing on the way is nothing to remove.
 *
 * What it cannot do: Node has no `openat`, so a folder swapped for a link between the last check
 * and the removal by a process of this same user is not caught; such a process could remove the
 * files itself anyway.
 */
export async function removeInside(root: string, ...parts: string[]): Promise<void> {
  if (!parts.length || !parts.every(level)) throw new Error("Not a path inside the data folder");
  const base = await realpath(root);
  let at = base;
  for (const part of parts.slice(0, -1)) {
    at = join(at, part);
    let stats: Stats;
    try {
      stats = await lstat(at);
    } catch (error) {
      if (missing(error)) return;
      throw error;
    }
    if (stats.isSymbolicLink() || !stats.isDirectory() || !mine(stats)) throw new Error(`${at} is not a folder of the data folder's own: nothing is removed through it`);
  }
  const target = join(at, parts.at(-1)!);
  let stats: Stats;
  try {
    stats = await lstat(target);
  } catch (error) {
    if (missing(error)) return;
    throw error;
  }
  if (stats.isSymbolicLink()) return unlink(target);
  if ((await realpath(at)) !== at) throw new Error(`${at} changed while it was removed from: nothing is removed through it`);
  await rm(target, { recursive: true, force: true });
}
