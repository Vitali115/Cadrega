import { lstat, readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { githubRepository } from "@cadrega/contracts";
import type { FolderIdentity } from "./projects-projector";

/**
 * Delivery 2: a project folder's Git IDENTITY (the owner: «identità del repository Git via
 * origin/upstream, evitando di fondere un fork col suo upstream»): `origin` and `upstream` as
 * normalised repository keys (projects.ts `githubRepository`: GitHub only; another host, or a URL it
 * refuses, gives null, never a guess), and the current branch. Only the keys leave the Computer:
 * the URLs, private or not, stay here.
 *
 * Read from the checkout's own files, never by running Git: no fetch, no write, no lock, no process,
 * nothing that can prompt. The checkout is found by looking for `.git` in the folder and then in each
 * folder above it, one name at a time (never a listing), stopping at the first one found, at the
 * home folder and at the volume's root: a `.git` AT the home folder (a home kept in Git) or above it
 * is no checkout of a project, and the folder has no identity. A worktree's `.git` file names its own
 * folder (`gitdir:`), whose `commondir` leads to the repository's shared config. `include`d config
 * files are not followed (the keys of `[remote "origin"]` and `[remote "upstream"]` as the config
 * itself says them).
 */
export interface Identity extends FolderIdentity {
  /** The checkout's top folder. */
  top: string;
  /** The config's and HEAD's modification times: an identity read again only when they moved. */
  stamp: string;
}

const MAX_FILE = 256 * 1024;

async function small(path: string) {
  const info = await stat(path);
  if (!info.isFile() || info.size > MAX_FILE) throw new Error("not a small file");
  return { text: await readFile(path, "utf8"), mtime: info.mtimeMs };
}

/** The `.git` of the checkout `cwd` is in, and its top, or null (none below the home folder). */
async function findGit(cwd: string, home: string): Promise<{ top: string; git: string } | null> {
  const stop = resolve(home);
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    // The home folder and what is above it are no project's checkout.
    if (dir === stop || stop.startsWith(dir === sep ? sep : dir + sep)) return null;
    const entry = join(dir, ".git");
    const info = await lstat(entry).catch(() => undefined);
    if (info?.isDirectory()) return { top: dir, git: entry };
    if (info?.isFile()) {
      const pointer = /^gitdir:\s*(.+?)\s*$/m.exec((await small(entry).catch(() => undefined))?.text ?? "")?.[1];
      if (!pointer) return null;
      return { top: dir, git: isAbsolute(pointer) ? pointer : resolve(dir, pointer) };
    }
    if (dirname(dir) === dir) return null;
  }
}

/** The values of `[remote "<name>"] url` in a Git config text, by remote name (the last one said wins). */
export function remoteUrls(config: string): Map<string, string> {
  const urls = new Map<string, string>();
  let remote: string | undefined;
  for (const raw of config.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const section = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/.exec(line);
    if (section) {
      remote = section[1]!.toLowerCase() === "remote" && section[2] !== undefined ? section[2].replace(/\\(.)/g, "$1") : undefined;
      continue;
    }
    if (remote === undefined) continue;
    const pair = /^([A-Za-z][A-Za-z0-9-]*)\s*=\s*(.*)$/.exec(line);
    if (!pair || pair[1]!.toLowerCase() !== "url") continue;
    let value = pair[2]!;
    if (value.startsWith('"')) value = /^"((?:[^"\\]|\\.)*)"/.exec(value)?.[1]?.replace(/\\(.)/g, "$1") ?? "";
    else value = value.replace(/\s[#;].*$/, "").trim();
    urls.set(remote, value);
  }
  return urls;
}

/** A folder's identity as its checkout's files say it now, or null (no checkout below the home folder, or none readable). */
export async function readIdentity(cwd: string, home: string): Promise<Identity | null> {
  try {
    const found = await findGit(cwd, home);
    if (!found) return null;
    const head = await small(join(found.git, "HEAD"));
    const commondir = await small(join(found.git, "commondir")).then((f) => f.text.trim(), () => undefined);
    const common = commondir ? (isAbsolute(commondir) ? commondir : resolve(found.git, commondir)) : found.git;
    const config = await small(join(common, "config"));
    const urls = remoteUrls(config.text);
    const key = (name: string) => {
      const url = urls.get(name);
      return url ? (githubRepository(url)?.key ?? null) : null;
    };
    const branch = /^ref:\s*refs\/heads\/(.+?)\s*$/m.exec(head.text)?.[1] ?? null;
    return { top: found.top, origin: key("origin"), upstream: key("upstream"), branch: branch && branch.length <= 256 ? branch : null, stamp: `${config.mtime}:${head.mtime}` };
  } catch {
    return null;
  }
}
