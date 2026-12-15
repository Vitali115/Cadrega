// The local sockets between Cadrega's own processes (the core and the desktop helper, the core and
// Connect's link and broker): a Unix domain socket by its path on macOS and Linux, exactly as always,
// and on Windows a named pipe whose name is made from that same path. Both ends name the socket by
// the path they were given (an argument, CADREGA_DESKTOP_LINK) and pass it through `localSocket`, so
// both reach the same pipe; nobody else's code changes. A pipe is not a file: nothing to chmod,
// nothing to remove, nothing to find there before binding (Windows refuses a second first instance
// of a name, as a bind refuses a path that is taken). The path's folder is still made and checked
// where it was: it is what makes the name unpredictable (mkdtemp) and this user's.
import { createHash } from "node:crypto";
import { win32 } from "node:path";

/** Every pipe name begins so. */
export const PIPE_PREFIX = "\\\\.\\pipe\\";

/** Whether `path` already names a Windows pipe (`\\.\pipe\…` or `\\?\pipe\…`). */
export function isPipeName(path: string): boolean {
  return /^\\\\[.?]\\pipe\\/i.test(path);
}

/**
 * The pipe a path stands for on Windows: `\\.\pipe\cadrega-<32 hex>`, the first 128 bits of SHA-256
 * of the path made absolute and lower-cased (Windows' paths are case-insensitive). A path that is
 * already a pipe's name is kept. The Rust shell, if it names the link by a path, makes the same.
 */
export function pipeNameFor(path: string): string {
  if (isPipeName(path)) return path;
  const normal = win32.resolve(path).toLowerCase();
  return `${PIPE_PREFIX}cadrega-${createHash("sha256").update(normal, "utf8").digest("hex").slice(0, 32)}`;
}

/** Where to listen or connect for the socket at `path`: the path itself off Windows, its pipe on Windows. */
export function localSocket(path: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? pipeNameFor(path) : path;
}

/** Whether the socket at `path` is a file on this platform (to chmod, to look for, to remove): not on Windows. */
export function socketIsFile(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== "win32";
}
