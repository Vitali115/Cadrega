import { watch, type FSWatcher } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { readFolder } from "../../shared/src/folder-scope";
import { git } from "./git";

/** What one file-system notification touched, relative to the watched folder. */
export interface FolderEvent {
  /** Paths outside `.git` that changed (may be empty when unknown). */
  paths: string[];
  /** Git state: the branch moved or was switched, the index was written. */
  head: boolean;
  index: boolean;
  refs: boolean;
}
type Listener = (event: FolderEvent) => void;
interface Closable {
  close(): void;
}
interface Shared {
  watchers: Closable[];
  listeners: Set<Listener>;
}

/** `.git` noise is dropped except what changes the review: HEAD, the index
 * and refs (locks and objects are not state). */
export function classify(path: string): FolderEvent | null {
  const clean = path.split(sep).join("/");
  if (clean !== ".git" && !clean.startsWith(".git/"))
    return { paths: clean ? [clean] : [], head: false, index: false, refs: false };
  const inner = clean.slice(5);
  if (inner.endsWith(".lock")) return null;
  const head = inner === "HEAD",
    index = inner === "index",
    refs = inner === "packed-refs" || inner.startsWith("refs/");
  return head || index || refs ? { paths: [], head, index, refs } : null;
}

/**
 * One recursive watcher per folder, shared by the turn observer and by the
 * windows holding a lease on it (reference counted). Linked worktrees keep
 * HEAD and the index outside the folder: those are watched too.
 */
export class Watchers {
  private folders = new Map<string, Shared>();
  private starting = new Map<string, Promise<Shared>>();

  async acquire(folder: string, listener: Listener): Promise<() => void> {
    const shared = this.folders.get(folder) ?? (await this.start(folder));
    shared.listeners.add(listener);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      shared.listeners.delete(listener);
      if (shared.listeners.size || this.folders.get(folder) !== shared) return;
      this.folders.delete(folder);
      for (const watcher of shared.watchers) watcher.close();
    };
  }

  private start(folder: string) {
    let pending = this.starting.get(folder);
    if (!pending) {
      pending = this.open(folder).finally(() => this.starting.delete(folder));
      this.starting.set(folder, pending);
    }
    return pending;
  }

  private async open(folder: string): Promise<Shared> {
    const shared: Shared = { watchers: [], listeners: new Set() };
    const deliver = (event: FolderEvent | null) => {
      if (!event) return;
      for (const listener of shared.listeners) {
        try {
          listener(event);
        } catch {
          /* A listener's failure must not silence the others. */
        }
      }
    };
    const add = async (path: string, recursive: boolean, map: (file: string) => FolderEvent | null) => {
      const notify = (file: string) => deliver(map(file));
      if (recursive && process.platform === "linux") {
        const tree = new DirectoryTree(path, notify);
        shared.watchers.push(tree);
        await tree.ready;
        return;
      }
      try {
        const watcher = watch(path, { recursive }, (_type, file) => notify(String(file ?? "")));
        // A watcher that dies (folder removed) goes quiet; slow reconciliation covers it.
        watcher.on("error", () => watcher.close());
        shared.watchers.push(watcher);
      } catch {
        /* Unsupported or missing: other triggers (focus, turns) still refresh. */
      }
    };
    await add(folder, true, classify);
    const dirs = await git(folder, [
      "rev-parse",
      "--path-format=absolute",
      "--git-dir",
      "--git-common-dir",
    ]).catch(() => "");
    const [gitDir, commonDir] = dirs.trim().split("\n");
    const outside = async (path?: string) => {
      if (!path) return null;
      const real = await realpath(path).catch(() => null);
      return real && !(real + sep).startsWith(folder + sep) ? real : null;
    };
    const own = await outside(gitDir);
    if (own)
      await add(own, false, (file) => classify(join(".git", file)));
    const common = await outside(commonDir);
    if (common) {
      // The git dir's own watcher is not recursive: refs/heads/* needs its
      // own, also when git dir and common dir are one folder outside this
      // one (a submodule, --separate-git-dir). packed-refs sits in the common
      // dir, already watched when it is the git dir.
      if (common !== own)
        await add(common, false, (file) => (file === "packed-refs" ? classify(".git/packed-refs") : null));
      await add(join(common, "refs"), true, (file) => classify(join(".git/refs", file)));
    }
    this.folders.set(folder, shared);
    return shared;
  }

  close() {
    for (const shared of this.folders.values())
      for (const watcher of shared.watchers) watcher.close();
    this.folders.clear();
  }
}

/**
 * A recursive watcher for Linux, where inotify has no recursive mode and Node emulates one
 * (internal/fs/recursive_watch.js) by watching every file's inode and announcing only the paths
 * it has not seen before. A file replaced by a rename (Git's `main.lock` -> `refs/heads/main`,
 * `index.lock` -> `index`, an editor's atomic save) fires once on the old inode; that inode is
 * then unlinked, its watch dead, and the path, already known, is never watched again: every
 * later change of it is silent. Here every folder is watched instead: a folder's watch names
 * each entry created, written, moved in or removed, whatever its inode, and a folder that
 * appears (or is replaced) is watched in turn, its files announced. Symbolic links are not
 * followed, as Node's emulation does not.
 */
class DirectoryTree implements Closable {
  readonly ready: Promise<void>;
  /** Each watched folder, by path, with the watched folders directly inside it. */
  private folders = new Map<string, { watcher: FSWatcher; ino: number; children: Set<string> }>();
  private closed = false;

  constructor(
    private readonly root: string,
    private readonly notify: (file: string) => void,
  ) {
    this.ready = this.add(root, false);
  }

  /** Watches `path` and the folders under it, when it is a folder not watched yet (or replaced). */
  private async add(path: string, announce: boolean): Promise<void> {
    const info = await lstat(path).catch(() => null);
    if (this.closed) return;
    // A rename can replace an ancestor of an already watched folder with a link.
    const real = info?.isDirectory() ? await realpath(path).catch(() => null) : null;
    if (this.closed) return;
    const known = this.folders.get(path);
    if (!info?.isDirectory() || real !== path) {
      if (known) this.drop(path);
      return;
    }
    if (known?.ino === info.ino) return;
    if (known) this.drop(path);
    try {
      const watcher = watch(path, (type, name) => this.changed(path, type, name ? String(name) : ""));
      watcher.on("error", () => this.drop(path));
      this.folders.set(path, { watcher, ino: info.ino, children: new Set() });
      this.folders.get(dirname(path))?.children.add(path);
    } catch {
      /* Missing, unreadable or out of inotify watches: slow reconciliation covers this folder. */
      return;
    }
    // As with the native recursive watch, turns and local windows share this tree.
    // Engine.workspaceChanged applies every remote lease's exclusions before broadcast.
    const entries = await readFolder({ cwd: this.root, exclusions: [] }, relative(this.root, path)).catch(() => []);
    if (this.closed) return;
    await Promise.all(
      entries.map((entry) => {
        if (entry.kind === "directory") return this.add(entry.absolute, announce);
        if (announce) this.notify(entry.path);
        return undefined;
      }),
    );
  }

  private changed(folder: string, type: string, name: string) {
    const path = name ? join(folder, name) : folder;
    const report = () => {
      this.notify(relative(this.root, path));
      // Only a rename (created, moved in or out, removed) makes or unmakes a folder.
      if (type === "rename") void this.add(path, true);
    };
    if (name !== basename(folder)) return report();
    // libuv names the watched folder itself by its basename for the folder's own events: when
    // it is removed or moved away its parent's watch names it, so here it is only unwatched.
    const watched = this.folders.get(folder)?.ino;
    void lstat(folder).then(
      (info) => (info.ino === watched ? report() : this.add(folder, true)),
      () => this.add(folder, true),
    );
  }

  /** Stops watching `path` and every folder under it (only those: `rm -rf` of a large tree drops each). */
  private drop(path: string) {
    const known = this.folders.get(path);
    if (!known) return;
    this.folders.delete(path);
    this.folders.get(dirname(path))?.children.delete(path);
    known.watcher.close();
    for (const child of known.children) this.drop(child);
  }

  close() {
    this.closed = true;
    for (const { watcher } of this.folders.values()) watcher.close();
    this.folders.clear();
  }
}

/** Relative path of `path` inside `folder`, or null when it is outside. */
export function under(folder: string, path: string) {
  if (!folder) return path;
  const rel = relative(folder, path);
  return rel.startsWith("..") ? null : rel;
}
