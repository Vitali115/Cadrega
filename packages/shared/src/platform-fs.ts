// What a private file or folder of Cadrega's must be, said once for every platform (Connect's
// identity, pairings, rooms, locks; the core's held copies and the link's socket folder).
//
// On macOS and Linux NOTHING changes: the owner is this process's uid and the permission bits are
// checked exactly as each reader always checked them (0600 for a file, nothing for group and others
// on a folder). The functions here are those very expressions, so a reader that calls them reads
// the same bits it read before.
//
// On Windows the POSIX bits are not the file's: Node makes them up from the read-only attribute
// (0o666 for a writable file, 0o444 for a read-only one, the same for folders), and every stat says
// uid 0. A check of `mode & 0o777 === 0o600` would refuse every private file Windows has. There the
// bits are not read; what still holds is everything else the readers check (a regular file, one link,
// exclusive creation, the size, the same file by device and number, the locks), and what is private
// is made private by the access list: `restrictToUser` (icacls) when a private folder or file is
// made, best effort, never a failure of what made it.
import { userInfo } from "node:os";
import { win32 } from "node:path";
import { own } from "./processes";
import { windowsAclArgs, windowsSystemTool } from "./windows-tools";

type Mode = { mode: number };
type Owned = { uid: number };

/** Whether the POSIX permission bits and owner of a stat are the file's own (not on Windows). */
export function posixPermissions(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== "win32";
}

/**
 * Whether `stats` is this user's. POSIX: its uid is this process's (with no uid to compare, true, as
 * every reader had it). Windows: true (every stat says uid 0; ownership is the access list's).
 */
export function ownedByMe(stats: Owned, platform: NodeJS.Platform = process.platform, uid: number | undefined = process.getuid?.()): boolean {
  if (!posixPermissions(platform)) return true;
  return uid === undefined || stats.uid === uid;
}

/** Whether none of `mask`'s bits is set (`mode & 0o077` for a private folder, `& 0o022` for a list). Windows: true. */
export function noModeBits(stats: Mode, mask: number, platform: NodeJS.Platform = process.platform): boolean {
  if (!posixPermissions(platform)) return true;
  return (stats.mode & mask) === 0;
}

/** Whether the permission bits under `mask` (0o777, or 0o7777 with the special bits) are exactly `expected`. Windows: true. */
export function modeExactly(stats: Mode, expected: number, mask = 0o777, platform: NodeJS.Platform = process.platform): boolean {
  if (!posixPermissions(platform)) return true;
  return (stats.mode & mask) === expected;
}

/** A private folder: a real folder of this user's nobody else may enter (POSIX: no group or other bit). */
export function privateFolderStats(stats: Mode & Owned & { isDirectory(): boolean }, platform: NodeJS.Platform = process.platform, uid: number | undefined = process.getuid?.()): boolean {
  return stats.isDirectory() && ownedByMe(stats, platform, uid) && noModeBits(stats, 0o077, platform);
}

/** A private file: a regular file of this user's, one link, 0600 (POSIX). */
export function privateFileStats(stats: Mode & Owned & { nlink: number; isFile(): boolean }, platform: NodeJS.Platform = process.platform, uid: number | undefined = process.getuid?.()): boolean {
  return stats.isFile() && stats.nlink === 1 && ownedByMe(stats, platform, uid) && modeExactly(stats, 0o600, 0o777, platform);
}

/** The bits as a reader's message writes them (`600`); Windows says what it has instead. */
export function modeWords(stats: Mode, platform: NodeJS.Platform = process.platform): string {
  return posixPermissions(platform) ? (stats.mode & 0o777).toString(8) : "Windows access list";
}

/** The account icacls grants: `DOMAIN\user` when Windows names the domain, else the user alone. */
export function windowsAccount(env: NodeJS.ProcessEnv = process.env, user: () => string = () => userInfo().username): string | undefined {
  let name: string | undefined;
  try {
    name = env.USERNAME || user();
  } catch {
    name = env.USERNAME;
  }
  if (!name) return undefined;
  const domain = env.USERDOMAIN;
  return domain && !name.includes("\\") ? `${domain}\\${name}` : name;
}

export interface RestrictOptions {
  /** A folder (what it holds inherits the rule) or a file. */
  folder: boolean;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Tests: what runs icacls, answering whether it did. */
  run?: (file: string, args: string[]) => Promise<boolean>;
}

/**
 * `path` made this user's alone, on Windows: icacls removes the inherited entries and grants this
 * user full control (inherited by what a folder holds). Elsewhere nothing (the mode at creation
 * does it, as always). Best effort: resolves whether it was done, never rejects, never throws.
 */
export async function restrictToUser(path: string, options: RestrictOptions): Promise<boolean> {
  const platform = options.platform ?? process.platform;
  if (posixPermissions(platform)) return false;
  const env = options.env ?? process.env;
  const account = windowsAccount(env);
  if (!account) return false;
  const file = windowsSystemTool("icacls.exe", env);
  const args = windowsAclArgs(win32.resolve(path), account, options.folder);
  if (options.run) return options.run(file, args).catch(() => false);
  return new Promise<boolean>((resolve) => {
    try {
      own("system acl").execFile(file, args, { windowsHide: true, timeout: 10_000 }, (error) => resolve(!error));
    } catch {
      resolve(false);
    }
  });
}
