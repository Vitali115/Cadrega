import { t } from "@cadrega/i18n";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  link,
  lstat,
  open,
  realpath,
  rename,
  unlink,
} from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { DirectoryListing, FileContent, FileList, FileWriteResult, RepoRemote } from "@cadrega/contracts";
import { MAX_EDITABLE_FILE_BYTES, MAX_READ_FILE_BYTES } from "../../contracts/src/file-limits";
import { git, gitRaw } from "./git";
import { excludeSpecs, readFolder, type FolderExclusion } from "../../shared/src/folder-scope";
import { readOnlyReason } from "../../shared/src/file-eligibility";
import { Lru } from "./lru";
import { checkRelative, treeOrder } from "./review";

/**
 * Paths listed for the File tab. Measured with @pierre/trees: 100,000 paths
 * scroll and search smoothly, 200,000 still open; past that the list is cut
 * and marked truncated (the tree stays usable, search covers what is listed).
 */
export const MAX_LISTED_PATHS = 200_000;
/** Children of one folder opened on demand (an ignored one, like node_modules). */
export const MAX_DIRECTORY_ENTRIES = 50_000;
/** Heavy folders a walk outside Git leaves closed, as Git leaves ignored ones. */
const CLOSED = new Set([".git", "node_modules", ".DS_Store"]);

export class FileConflictError extends Error {
  recoveryWarning?: string;
  readonly code = "conflict";
  constructor(readonly current: string | null) {
    super(
      current === null
        ? t("core.workspace.deletedAfterOpen")
        : t("core.workspace.changedAfterOpen"),
    );
  }
}

const within = (root: string, path: string) =>
  path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);

/** The real folder and the real parent of `path` inside it: symlinks are
 * resolved and must not lead out. The file itself need not exist. */
async function locate(cwd: string, path: string) {
  checkRelative(path);
  const root = await realpath(cwd);
  const lexical = join(root, path);
  if (!within(root, lexical) || lexical === root)
    throw new Error("The path is outside the chat's folder");
  const parent = await realpath(dirname(lexical));
  if (!within(root, parent))
    throw new Error("The path is outside the chat's folder");
  return { root, parent, target: join(parent, basename(lexical)) };
}

const version = (bytes: Buffer) =>
  "sha256:" + createHash("sha256").update(bytes).digest("hex");

function lineEnding(text: string): FileContent["eol"] {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/\n/g) ?? []).length - crlf;
  const cr = (text.match(/\r/g) ?? []).length - crlf;
  const kinds = [crlf && "crlf", lf && "lf", cr && "cr"].filter(Boolean);
  return kinds.length > 1 ? "mixed" : ((kinds[0] || "none") as FileContent["eol"]);
}

/**
 * The folder's files. `exclusions` (what the folder's rule leaves out under it, from the core:
 * docs/connect.md, «Ogni discendente») are left out of Git's walk and of ours, entry by entry.
 */
export async function listFiles(cwd: string, exclusions: readonly FolderExclusion[] = []): Promise<FileList> {
  const root = await realpath(cwd);
  // Nothing reserved: the call is the one it always was, every pathspec literal.
  const specs = excludeSpecs(exclusions);
  const scoped = specs.length ? { magicPathspecs: true } : {};
  const listed = await gitRaw(
    root,
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", ...(specs.length ? ["--", ...specs] : [])],
    { okCodes: [0, 128], ...scoped },
  );
  if (listed.code === 0) {
    // Ignored folders come back as "dir/", the tree's own folder format.
    const ignoredRaw = await gitRaw(
      root,
      ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", ...(specs.length ? ["--", ...specs] : [])],
      { okCodes: [0, 128], ...scoped },
    );
    const files = [...new Set(listed.stdout.toString("utf8").split("\0"))].filter(
      // A nested repository is listed as "dir/" among the others: keep it closed.
      Boolean,
    );
    const ignored = ignoredRaw.code
      ? []
      : ignoredRaw.stdout.toString("utf8").split("\0").filter(Boolean);
    const all = [...files, ...ignored];
    const truncated = all.length > MAX_LISTED_PATHS;
    return {
      root,
      files: [...(await treeOrder(truncated ? all.slice(0, MAX_LISTED_PATHS) : all))],
      ignored,
      git: true,
      ...(truncated ? { truncated } : {}),
    };
  }
  // Not a repository: a breadth-first walk, heavy folders left closed.
  const paths: string[] = [];
  let truncated = false;
  let level = [""];
  while (level.length && !truncated) {
    const next: string[] = [];
    for (const dir of level) {
      const entries = await readFolder({ cwd: root, exclusions }, dir).catch(() => []);
      // An empty folder has no file to imply it.
      if (dir && !entries.length) paths.push(dir);
      for (const entry of entries) {
        if (paths.length >= MAX_LISTED_PATHS) {
          truncated = true;
          break;
        }
        const path = dir + entry.name;
        if (entry.kind === "directory") {
          if (CLOSED.has(entry.name)) paths.push(path + "/");
          else next.push(path + "/");
        } else if (entry.kind === "file" || entry.kind === "link") paths.push(path);
      }
      if (truncated) break;
    }
    level = next;
  }
  return {
    root,
    files: [...(await treeOrder(paths))],
    ignored: paths.filter((p) => p.endsWith("/") && CLOSED.has(basename(p))),
    git: false,
    ...(truncated ? { truncated } : {}),
  };
}

export async function listDirectory(
  cwd: string,
  dir: string,
  exclusions: readonly FolderExclusion[] = [],
): Promise<DirectoryListing> {
  const clean = dir.replace(/\/+$/, "");
  const root = await realpath(cwd);
  const full = clean ? (await locate(cwd, clean)).target : root;
  const real = await realpath(full);
  if (!within(root, real)) throw new Error("The path is outside the chat's folder");
  // Read where the folder really is, under the same rule as every walk of the tree.
  const entries = await readFolder({ cwd: root, exclusions }, relative(root, real).split(sep).join("/"));
  const prefix = clean ? clean + "/" : "";
  const paths = entries
    .filter((e) => e.name !== ".git")
    .slice(0, MAX_DIRECTORY_ENTRIES)
    .map((e) => prefix + e.name + (e.kind === "directory" ? "/" : ""));
  return {
    dir: prefix,
    paths: [...(await treeOrder(paths))],
    ...(entries.length > MAX_DIRECTORY_ENTRIES ? { truncated: true } : {}),
  };
}

export async function readFileText(cwd: string, path: string): Promise<FileContent> {
  const { root, target } = await locate(cwd, path);
  const link = await lstat(target);
  // Reads follow a link that stays inside the folder; saves never go through one.
  const real = await realpath(target);
  if (!within(root, real)) throw new Error("The path is outside the chat's folder");
  const handle = await open(real, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("Not a file");
    const length = Math.min(info.size, MAX_READ_FILE_BYTES);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    const bytes = buffer.subarray(0, bytesRead);
    const truncated = info.size > bytesRead;
    const binary = bytes.subarray(0, 8000).includes(0);
    let text: string | null = null,
      encoding = true;
    if (!binary) {
      try {
        // ignoreBOM keeps a leading BOM as U+FEFF in the text, so a save
        // writes it back instead of silently dropping it.
        text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch {
        // Truncation can split a character; otherwise the file is not UTF-8.
        encoding = truncated;
        text = bytes.toString("utf8");
      }
    }
    const eol = text === null ? "none" : lineEnding(text);
    const readOnly: FileContent["readOnly"] = binary
      ? "binary"
      : truncated || info.size > MAX_EDITABLE_FILE_BYTES
        ? "large"
        : link.isSymbolicLink()
          ? "symlink"
          : !encoding
            ? "encoding"
            : eol === "mixed"
              ? "mixed-eol"
              : undefined;
    return {
      path,
      size: info.size,
      binary,
      text,
      truncated,
      version: truncated ? null : version(bytes),
      eol,
      ...(readOnly ? { readOnly } : {}),
    };
  } finally {
    await handle.close();
  }
}

/** Reads the whole current file without following a link, with the stat that
 * identifies it, to compare against what the save expects. */
async function current(target: string) {
  let handle;
  try {
    handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    if ((error as NodeJS.ErrnoException).code === "ELOOP")
      throw new Error("I collegamenti simbolici si aprono in sola lettura.");
    throw error;
  }
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile()) throw new Error("Not a file");
    if (before.size > BigInt(MAX_EDITABLE_FILE_BYTES))
      throw new Error(t("core.workspace.tooLarge"));
    const buffer = Buffer.alloc(Number(before.size));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const after = await handle.stat({ bigint: true });
    return { bytes: buffer.subarray(0, bytesRead), before, after };
  } finally {
    await handle.close();
  }
}

type Stat = import("node:fs").BigIntStats;
const same = (a: Stat, b: Stat) =>
  a.dev === b.dev &&
  a.ino === b.ino &&
  a.size === b.size &&
  a.mtimeNs === b.mtimeNs &&
  a.ctimeNs === b.ctimeNs;

/** Quit evidence for the original save location. The descriptor and the name
 * must still identify the very same editable, regular file after hashing. */
export async function savedFileDigest(cwd: string, path: string): Promise<string | null> {
  checkRelative(path);
  const root = resolve(cwd);
  const target = join(root, path);
  if (await realpath(cwd) !== root || !within(root, target) || root === target || await realpath(dirname(target)) !== dirname(target)) return null;
  const file = await current(target);
  if (!file || !same(file.before, file.after) || BigInt(file.bytes.length) !== file.before.size) return null;
  const text = new TextDecoder("utf-8", {fatal:true, ignoreBOM:true}).decode(file.bytes);
  if (readOnlyReason({
    binary: file.bytes.subarray(0, 8000).includes(0),
    truncated: false,
    eol: lineEnding(text),
    size: file.bytes.length,
  })) return null;
  const digest = version(file.bytes);
  if (await realpath(dirname(target)) !== dirname(target) || !same(file.before, await lstat(target, {bigint:true}))) return null;
  return digest;
}

/** Saves in flight per real target. Two saves from this process (two
 * windows, an autosave and a manual save) would otherwise both pass the last
 * check before either renames, and one would be lost without a conflict. */
const saving = new Map<string, Promise<unknown>>();
function serialized<T>(target: string, run: () => Promise<T>): Promise<T> {
  const previous = saving.get(target) ?? Promise.resolve();
  const next = previous.then(run, run);
  const settled = next.then(
    () => {},
    () => {},
  );
  saving.set(target, settled);
  void settled.then(() => {
    if (saving.get(target) === settled) saving.delete(target);
  });
  return next;
}

export function fileTextForDisk(text: string, eol?: "lf" | "crlf") {
  const content = eol === "lf"
      ? text.replace(/\r\n?/g, "\n")
      : eol === "crlf"
        ? text.replace(/\r\n?/g, "\n").replace(/\n/g, "\r\n")
        : text;
  if (Buffer.byteLength(content) > MAX_EDITABLE_FILE_BYTES)
    throw new Error(t("core.workspace.tooLarge"));
  return content;
}

/**
 * Saves `text` only if the file still holds `expectedVersion` (null: only if
 * it does not exist yet). The new bytes go to a temporary file in the same
 * folder, opened exclusively without following links and with the original
 * mode, flushed to disk, then renamed over the target after checking again
 * that neither the folder nor the file moved: a reader never sees half a file
 * and an agent's concurrent write is never overwritten silently. A new file
 * is linked into place instead, which fails if anything appeared meanwhile.
 */
export async function writeFileText(
  cwd: string,
  path: string,
  text: string,
  expectedVersion: string | null,
  eol?: "lf" | "crlf",
): Promise<FileWriteResult> {
  const content = fileTextForDisk(text, eol);
  const bytes = Buffer.from(content, "utf8");
  const { root, parent, target } = await locate(cwd, path);
  return serialized(target, async () => {
    const existing = await current(target);
    const check = (found: typeof existing) => {
      const actual = found ? version(found.bytes) : null;
      if (actual !== expectedVersion || (found && !same(found.before, found.after)))
        throw new FileConflictError(actual);
    };
    check(existing);
    const temporary = join(parent, `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`);
    const mode = existing ? Number(existing.before.mode & 0o7777n) : 0o644;
    const handle = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      mode,
    );
    let placed = false;
    const inode = (await handle.stat({ bigint: true })).ino;
    try {
      try {
        // The creation mode is filtered by the umask; the original must survive.
        await handle.chmod(mode);
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      if ((await realpath(parent)) !== parent || !within(root, parent))
        throw new Error(t("core.workspace.folderChanged"));
      const left = await lstat(temporary, { bigint: true });
      if (left.ino !== inode) throw new Error(t("core.workspace.tempReplaced"));
      // Last look right before the rename: an agent may have written meanwhile.
      const latest = await current(target);
      check(latest);
      if (existing && latest && !same(existing.before, latest.before))
        throw new FileConflictError(version(latest.bytes));
      if (expectedVersion === null && (await linkNew(temporary, target))) {
        // link() refuses an existing target, so even a file created by
        // another process after the last look is never replaced.
        placed = true;
        await unlink(temporary).catch(() => {});
      } else {
        await rename(temporary, target);
        placed = true;
      }
      const folder = await open(parent, constants.O_RDONLY).catch(() => null);
      await folder?.sync().catch(() => {});
      await folder?.close();
    } finally {
      if (!placed) {
        const left = await lstat(temporary, { bigint: true }).catch(() => null);
        if (left?.ino === inode) await unlink(temporary).catch(() => {});
      }
    }
    return { path, version: version(bytes), size: bytes.length };
  });
}

/** Links a new file into place. False when the file system has no hard
 * links (some network and FAT volumes): the caller renames instead. */
async function linkNew(temporary: string, target: string) {
  try {
    await link(temporary, target);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") {
      const found = await current(target).catch(() => null);
      throw new FileConflictError(found ? version(found.bytes) : null);
    }
    if (code === "EPERM" || code === "ENOTSUP" || code === "EOPNOTSUPP" || code === "ENOSYS")
      return false;
    throw error;
  }
}

// ── The file on GitHub (the File tab's «Apri in GitHub») ────────────────────

/** "git@github.com:o/r.git", "https://github.com/o/r", "ssh://git@github.com/o/r" → "o/r". */
export function githubRepo(remote: string): string | null {
  const match =
    /^(?:git@github\.com:|(?:ssh:\/\/)?git@github\.com\/|https?:\/\/(?:[^@/]+@)?github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(
      remote.trim(),
    );
  return match ? `${match[1]}/${match[2]}` : null;
}

/** Folders whose remote was asked recently: a File tab asks on every mount. */
const REMOTE_CACHE_ENTRIES = 64;
/** A checkout or a new remote shows up after this. */
const REMOTE_TTL_MS = 10_000;
/** Each Git call of the lookup; a slow repository gets no «Apri in GitHub», not a hang. */
const REMOTE_GIT_TIMEOUT_MS = 4000;

interface RemoteInfo {
  /** The repository's top folder (realpath). */
  top: string;
  remote: string;
  /** "owner/name" when the remote is on GitHub. */
  repo: string | null;
  /** What GitHub has: the upstream's branch, else the current one, else the commit. */
  ref: string | null;
}
const remoteCache = new Lru<string, { at: number; info: Promise<RemoteInfo | null> }>(REMOTE_CACHE_ENTRIES);

/**
 * The remote of the repository holding `folder` (a realpath), shared by the
 * calls of the next few seconds: the upstream's remote and branch when there
 * is one, else origin and the current branch, or the commit when detached.
 * Null when the folder is not a repository or has no such remote.
 */
function remoteInfo(folder: string): Promise<RemoteInfo | null> {
  const cached = remoteCache.get(folder);
  if (cached && performance.now() - cached.at < REMOTE_TTL_MS) return cached.info;
  const info = lookUpRemote(folder);
  remoteCache.set(folder, { at: performance.now(), info });
  // A failure is not remembered: the next ask tries again.
  info.catch(() => remoteCache.delete(folder));
  return info;
}
/** A checkout or a fetch the watcher saw: the next ask reads Git again. */
export function forgetRemotes() {
  remoteCache.clear();
}
async function lookUpRemote(folder: string): Promise<RemoteInfo | null> {
  const run = async (args: string[]) => (await git(folder, args, { timeout: REMOTE_GIT_TIMEOUT_MS })).trim();
  const top = await run(["rev-parse", "--show-toplevel"]).catch(() => "");
  if (!top) return null;
  const upstream = await run(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).catch(() => "");
  const remotes = (await run(["remote"]).catch(() => "")).split("\n").filter(Boolean);
  const named = remotes.find((name) => upstream.startsWith(name + "/"));
  let remote = "origin",
    ref: string;
  if (named) {
    remote = named;
    ref = upstream.slice(named.length + 1);
  } else {
    if (!remotes.includes(remote)) return null;
    ref = await run(["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "HEAD");
    if (ref === "HEAD") ref = await run(["rev-parse", "HEAD"]).catch(() => "");
  }
  const url = await run(["remote", "get-url", remote]).catch(() => "");
  if (!url) return null;
  return { top: await realpath(top), remote, repo: githubRepo(url), ref: ref || null };
}

/**
 * The remote of the chat's folder for the File tab (`review.remote`): which
 * host, the repository's page on GitHub and the branch a link would use.
 * Here rather than in Electron so it runs through the one hardened Git
 * wrapper, off the core's thread (design §1), and is cached for a few seconds.
 */
export async function repoRemote(cwd: string): Promise<RepoRemote | null> {
  const info = await remoteInfo(await realpath(cwd));
  if (!info) return null;
  return {
    provider: info.repo ? "github" : "other",
    remote: info.remote,
    webUrl: info.repo ? `https://github.com/${info.repo}` : null,
    branch: info.ref,
  };
}

/**
 * The page of a file of the folder on GitHub (of the folder itself without a
 * path), from the remote of the repository that holds it (a submodule's own).
 * Null when the folder is not a repository or its remote is not on GitHub.
 */
export async function remoteUrl(cwd: string, path?: string): Promise<string | null> {
  const root = await realpath(cwd);
  let target = root;
  if (path) {
    const located = await locate(cwd, path);
    target = await realpath(located.target);
    if (!within(root, target)) throw new Error("The path is outside the chat's folder");
  }
  const folder = (await lstat(target)).isDirectory() ? target : dirname(target);
  const info = await remoteInfo(folder);
  if (!info?.repo || !info.ref) return null;
  const inside = relative(info.top, target)
    .split(sep)
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");
  const branch = info.ref.split("/").map(encodeURIComponent).join("/");
  const kind = target === folder ? "tree" : "blob";
  return `https://github.com/${info.repo}/${kind}/${branch}${inside ? `/${inside}` : ""}`;
}
