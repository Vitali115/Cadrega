import { lstat, mkdir, readdir } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

/**
 * The two stores under the core's data directory (artifacts and widgets). A canvas
 * can be edited on disk. Check the store itself and every component below it,
 * including the file, before using an entry. An alias above the store (like
 * macOS's /tmp) is fine. Never take a workspace or a request path as the root.
 */
export async function canvasEntry(root: string, path: string) {
  const local = relative(root, path);
  if (isAbsolute(local) || local === ".." || local.startsWith(".." + sep)) return null;
  let at = root;
  let info = await lstat(at).catch(() => null);
  if (!info?.isDirectory()) return null;
  if (!local) return info;
  for (const part of local.split(sep)) {
    if (!info.isDirectory()) return null;
    at = join(at, part);
    info = await lstat(at).catch(() => null);
    if (!info || info.isSymbolicLink()) return null;
  }
  return info;
}

/** One level only. A link named like a picture is never a cached picture. */
export async function canvasFiles(root: string, folder: string): Promise<string[]> {
  if (!(await canvasEntry(root, folder))?.isDirectory()) return [];
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
}

/** Create one directory at a time, checking its parent before and the result after. */
export async function ensureCanvasDirectory(root: string, folder: string) {
  const parent = dirname(folder);
  if (!(await canvasEntry(root, parent))?.isDirectory()) throw new Error("Invalid canvas parent");
  await mkdir(folder, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  if (!(await canvasEntry(root, folder))?.isDirectory()) throw new Error("Invalid canvas folder");
}
