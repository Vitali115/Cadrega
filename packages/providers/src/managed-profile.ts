import { lstat, realpath, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { ownedByMe } from "../../shared/src/platform-fs";

/** Only a direct, owned profile directory. Never follow a redirected root or profile. */
export async function removeManagedProfile(root: string, name: string) {
  const parent = resolve(root);
  const folder = join(parent, name);
  const invalid = new Error("La cartella del profilo non appartiene a Cadrega.");
  if (!/^[0-9a-f-]{36}$/.test(name) || dirname(folder) !== parent) throw invalid;
  const dir = await lstat(parent);
  if (!dir.isDirectory() || !ownedByMe(dir)) throw invalid;
  const entry = await lstat(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!entry) return;
  if (!entry.isDirectory() || !ownedByMe(entry) || await realpath(folder) !== join(await realpath(parent), name))
    throw invalid;
  await rm(folder, { recursive: true, force: true });
}
