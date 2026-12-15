import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type {
  DiffFile,
  Environment,
  FileList,
  GitBranches,
  GitSummary,
  WorkspaceChangedPush,
  WorkspaceCheckpoint,
  WorkspaceDiff,
} from "@cadrega/contracts";
import { diffFiles, environment, git, restore, snapshot } from "./git";
import { Review, type ReviewTarget } from "./review";
import {
  listDirectory,
  listFiles,
  readFileText,
  savedFileDigest,
  forgetRemotes,
  remoteUrl,
  repoRemote,
  writeFileText,
} from "./files";
import { Watchers, type FolderEvent } from "./watch";
import type { FolderExclusion } from "../../shared/src/folder-scope";

interface Tracking {
  summary: WorkspaceDiff;
  shared?: Shared;
  /** Conversations whose turns overlapped this one in the same worktree. */
  overlapped: Set<string>;
  ending: boolean;
}
/** One worktree observed for every turn running in it: a single watcher and
 * one file snapshot per change, compared against each turn's own baseline. */
interface Shared {
  environment: Environment;
  runs: Map<string, Tracking>;
  release?: () => void;
  closed?: boolean;
  debounce?: NodeJS.Timeout;
  deadline?: NodeJS.Timeout;
  fallback?: NodeJS.Timeout;
  computing?: Promise<void>;
  pending: boolean;
}
/** A folder some window is showing: its notices, debounced. */
interface Lease {
  count: number;
  release?: () => void;
  timer?: NodeJS.Timeout;
  deadline?: NodeJS.Timeout;
  paths: Set<string>;
  overflow: boolean;
  head: boolean;
  index: boolean;
}
/** Paths listed in one notice; past it the notice just says "changed". */
const MAX_NOTICE_PATHS = 500;
/** Periodic turn reconciliation: 10 s when the recursive watcher is active and healthy,
 * 1 s only while no watcher is active or watcher setup failed. */
export const WATCHER_FALLBACK_ACTIVE_MS = 10_000;
export const WATCHER_FALLBACK_UNWATCHED_MS = 1_000;
/** The folder a turn's diff is relative to: the chat's folder, as the
 * provider sees it, even inside a larger repository. */
const folderOf = (env: Environment) => join(env.worktree, env.relativeCwd);
export class WorkspaceService {
  private tracking = new Map<string, Tracking>();
  private environments = new Map<string, Shared>();
  private leases = new Map<string, Lease>();
  readonly review = new Review();
  readonly watchers = new Watchers();
  constructor(
    private publish: (diff: WorkspaceDiff) => void = () => {},
    private changed: (change: WorkspaceChangedPush) => void = () => {},
    /**
     * Folders whose changes are never a window's news: the core's own data folder, when it sits
     * inside a repository a window shows (the owner's: Cadrega-3/.cadrega). Its archive, caches
     * and usage files change every second while chats work, and each notice made an open panel
     * read git again (26 Nov 2026).
     */
    private quiet: readonly string[] = [],
  ) {}
  async begin(
    cwd: string,
    conversationId: string,
    runId: string,
    turnId: string,
  ): Promise<WorkspaceDiff> {
    const summary: WorkspaceDiff = {
      conversationId,
      runId,
      turnId,
      revision: 0,
      state: "live",
      attribution: "workspace-observed",
      files: 0,
      additions: 0,
      deletions: 0,
      binaryFiles: 0,
      updatedAt: Date.now(),
    };
    let env;
    try {
      env = await environment(cwd);
    } catch (error) {
      return {
        ...summary,
        state: "unavailable",
        error: "Git checkpoints unavailable: " + String(error),
      };
    }
    // Any number of turns may write to one worktree, as in T3 Code and
    // Synara: each keeps its own baseline and is told who else was there.
    const tracking: Tracking = {
      summary: { ...summary, environment: env },
      overlapped: new Set(),
      ending: false,
    };
    this.tracking.set(runId, tracking);
    try {
      tracking.summary.before = await snapshot(env, true);
      tracking.summary.currentTree = tracking.summary.before.tree;
    } catch (error) {
      tracking.summary = {
        ...tracking.summary,
        state: "unavailable",
        error: String(error),
      };
      return tracking.summary;
    }
    if (tracking.ending) return tracking.summary;
    const shared = this.join(env, runId, tracking);
    for (const other of shared.runs.values()) {
      if (other === tracking || other.summary.conversationId === conversationId)
        continue;
      other.overlapped.add(conversationId);
      tracking.overlapped.add(other.summary.conversationId);
      other.summary = { ...other.summary, sharedWith: [...other.overlapped] };
    }
    if (tracking.overlapped.size)
      tracking.summary = {
        ...tracking.summary,
        sharedWith: [...tracking.overlapped],
      };
    return tracking.summary;
  }
  private join(env: Environment, runId: string, tracking: Tracking) {
    let shared = this.environments.get(env.id);
    if (!shared) {
      const created: Shared = { environment: env, runs: new Map(), pending: false };
      shared = created;
      this.environments.set(env.id, created);
      // The same watcher serves the windows showing this worktree.
      void this.watchers
        .acquire(env.worktree, (event) => {
          if (event.head || event.index || event.refs) return;
          this.schedule(created);
        })
        .then((release) => {
          if (created.closed) {
            release();
            return;
          }
          created.release = release;
          // Watcher is active and healthy: back off periodic reconciliation from 1 s to 10 s
          // so long Orchestra runs do not run `git add -A` + `write-tree` every second.
          clearInterval(created.fallback);
          created.fallback = setInterval(() => this.schedule(created), WATCHER_FALLBACK_ACTIVE_MS);
          // Reconcile once for any edits written before the watcher finished attaching.
          this.schedule(created);
        })
        .catch(() => {
          /* Periodic reconciliation at 1 s covers failed or unsupported watchers. */
        });
      // Keep 1 s reconciliation only while the watcher is not active / failed.
      created.fallback = setInterval(() => this.schedule(created), WATCHER_FALLBACK_UNWATCHED_MS);
    }
    shared.runs.set(runId, tracking);
    tracking.shared = shared;
    return shared;
  }
  private leave(runId: string, t: Tracking) {
    const shared = t.shared;
    if (!shared) return;
    shared.runs.delete(runId);
    t.shared = undefined;
    if (shared.runs.size) return;
    shared.closed = true;
    shared.release?.();
    clearInterval(shared.fallback);
    clearTimeout(shared.debounce);
    clearTimeout(shared.deadline);
    if (this.environments.get(shared.environment.id) === shared)
      this.environments.delete(shared.environment.id);
  }
  private schedule(s: Shared) {
    if (!s.runs.size) return;
    s.pending = true;
    if (s.debounce) clearTimeout(s.debounce);
    s.debounce = setTimeout(() => void this.pump(s), 200);
    s.deadline ??= setTimeout(() => void this.pump(s), 1000);
  }
  private async pump(s: Shared): Promise<void> {
    if (s.debounce) clearTimeout(s.debounce);
    if (s.deadline) clearTimeout(s.deadline);
    s.debounce = s.deadline = undefined;
    if (s.computing || !s.pending || !s.runs.size) return;
    s.pending = false;
    s.computing = this.observe(s);
    await s.computing;
    s.computing = undefined;
    if (s.pending) this.schedule(s);
  }
  /** One transient snapshot of the worktree, diffed against every live baseline. */
  private async observe(s: Shared) {
    const runs = [...s.runs.values()].filter((t) => !t.ending);
    if (!runs.length) return;
    let tree: string;
    try {
      tree = (await snapshot(s.environment, false, true)).tree;
    } catch (error) {
      for (const t of runs) this.fail(t, error);
      return;
    }
    await Promise.all(
      runs.map(async (t) => {
        if (tree === t.summary.currentTree && t.summary.state === "live") return;
        try {
          const files = await diffFiles(
            folderOf(t.summary.before!.environment),
            t.summary.before!.tree,
            tree,
          );
          if (t.ending) return;
          t.summary = this.measured(t, files, tree, "live");
          this.publish(t.summary);
        } catch (error) {
          this.fail(t, error);
        }
      }),
    );
  }
  private fail(t: Tracking, error: unknown) {
    if (t.ending) return;
    t.summary = {
      ...t.summary,
      revision: t.summary.revision + 1,
      state: "incomplete",
      error: String(error),
      updatedAt: Date.now(),
    };
    this.publish(t.summary);
  }
  private measured(
    t: Tracking,
    files: DiffFile[],
    tree: string,
    state: "live" | "complete",
  ): WorkspaceDiff {
    return {
      ...t.summary,
      error: undefined,
      revision: t.summary.revision + 1,
      state,
      currentTree: tree,
      files: files.length,
      additions: files.reduce((n, f) => n + (f.additions ?? 0), 0),
      deletions: files.reduce((n, f) => n + (f.deletions ?? 0), 0),
      binaryFiles: files.filter((f) => f.binary).length,
      kinds: {
        create: files.filter((f) => f.kind === "create").length,
        modify: files.filter((f) => f.kind === "modify").length,
        delete: files.filter((f) => f.kind === "delete").length,
        rename: files.filter((f) => f.kind === "rename").length,
        mode: files.filter((f) => f.kind === "mode").length,
      },
      ...(t.overlapped.size ? { sharedWith: [...t.overlapped] } : {}),
      updatedAt: Date.now(),
    };
  }
  async finish(runId: string): Promise<WorkspaceDiff | null> {
    const t = this.tracking.get(runId);
    if (!t) return null;
    t.ending = true;
    try {
      const before = t.summary.before;
      if (!before) return t.summary;
      await t.shared?.computing;
      t.summary = {
        ...t.summary,
        state: "reconciling",
        revision: t.summary.revision + 1,
      };
      this.publish(t.summary);
      const after = await snapshot(before.environment, true);
      const files = await diffFiles(
        folderOf(before.environment),
        before.tree,
        after.tree,
      );
      t.summary = { ...this.measured(t, files, after.tree, "complete"), after };
      this.publish(t.summary);
    } catch (error) {
      t.summary = {
        ...t.summary,
        state: "incomplete",
        revision: t.summary.revision + 1,
        error: String(error),
        updatedAt: Date.now(),
      };
      this.publish(t.summary);
    } finally {
      this.tracking.delete(runId);
      this.leave(runId, t);
    }
    return t.summary;
  }
  summary(target: ReviewTarget, exclusions: readonly FolderExclusion[] = []) {
    return this.review.summary(target, exclusions);
  }
  reviewPatch(
    target: ReviewTarget,
    key: string,
    path: string,
    previousPath?: string,
    context?: number,
  ) {
    return this.review.patch(target, key, path, previousPath, context);
  }
  contents(target: ReviewTarget, key: string, path: string, previousPath?: string) {
    return this.review.contents(target, key, path, previousPath);
  }
  bases(cwd: string) {
    return this.review.bases(cwd);
  }
  /** The activity panel's branch row: the uncommitted summary's totals, and where the branch stands against its upstream. */
  async gitSummary(cwd: string, exclusions: readonly FolderExclusion[] = []): Promise<GitSummary | null> {
    const summary = await this.review
      .summary({ kind: "uncommitted", cwd }, exclusions, { countsOnly: true })
      .catch(() => null);
    if (!summary) return null;
    const tracking = summary.branch ? await upstreamOf(cwd, summary.branch) : null;
    return {
      branch: summary.branch ?? summary.head?.slice(0, 7) ?? "HEAD",
      additions: summary.additions,
      deletions: summary.deletions,
      files: summary.files.length,
      ...(tracking ?? {}),
    };
  }
  async branches(cwd: string): Promise<GitBranches | null> {
    const [bases, status] = await Promise.all([
      this.review.bases(cwd).catch(() => null),
      git(cwd, ["status", "--porcelain", "--untracked-files=normal"], { timeout: 1_500, maxBuffer: 1_000_000 }).catch(() => ""),
    ]);
    if (!bases) return null;
    const dirtyFiles = status.split("\n").filter(Boolean).length;
    return {
      current: bases.branch ?? "HEAD",
      ...(dirtyFiles ? { dirtyFiles } : {}),
      branches: [
        ...(bases.branch ? [bases.branch] : []),
        ...bases.local.filter((name) => name !== bases.branch),
      ],
    };
  }
  listFiles(cwd: string, exclusions: readonly FolderExclusion[] = []): Promise<FileList> {
    return listFiles(cwd, exclusions);
  }
  listDirectory(cwd: string, dir: string, exclusions: readonly FolderExclusion[] = []) {
    return listDirectory(cwd, dir, exclusions);
  }
  readFile(cwd: string, path: string) {
    return readFileText(cwd, path);
  }
  // A replacement helper can still replay an in-flight request for the same ticket.
  // Keep only the coordinates during the 15-second decision/teardown window.
  private digestAttempts = new Map<string, Set<string>>();
  async savedFileDigest(cwd:string, path:string, checkKey:string) {
    let checked = this.digestAttempts.get(checkKey);
    if (!checked) {
      this.digestAttempts.set(checkKey, checked = new Set());
      setTimeout(() => this.digestAttempts.delete(checkKey), 15_250).unref();
    }
    const key = JSON.stringify([cwd,path]);
    if (checked.has(key)) return null;
    checked.add(key);
    return savedFileDigest(cwd,path);
  }
  repoRemote(cwd: string) {
    return repoRemote(cwd);
  }
  remoteUrl(cwd: string, path?: string) {
    return remoteUrl(cwd, path);
  }
  writeFile(
    cwd: string,
    path: string,
    text: string,
    expectedVersion: string | null,
    eol?: "lf" | "crlf",
  ) {
    return writeFileText(cwd, path, text, expectedVersion, eol);
  }
  /** Starts (or joins) the notices for a folder a window shows. */
  async watch(cwd: string) {
    const existing = this.leases.get(cwd);
    if (existing) {
      existing.count++;
      return;
    }
    const lease: Lease = {
      count: 1,
      paths: new Set(),
      overflow: false,
      head: false,
      index: false,
    };
    this.leases.set(cwd, lease);
    let release: () => void;
    try {
      const real = await realpath(cwd);
      // Outside Git the folder itself is watched.
      const top = await git(real, ["rev-parse", "--show-toplevel"])
        .then((out) => realpath(out.trim()))
        .catch(() => real);
      const prefix = relative(top, real);
      // The quiet folders inside the watched one, as the watcher's paths name them; none for a
      // folder opened inside one on purpose (a Bot's, a chat's, the data folder itself): there
      // every change is the window's news (an independent reading, 26 Nov 2026).
      const quietReal = (await Promise.all(this.quiet.map((q) => realpath(q).catch(() => null)))).filter((q): q is string => !!q);
      const opened = quietReal.some((q) => real === q || real.startsWith(q + sep));
      const quiet = opened
        ? []
        : quietReal.flatMap((q) => {
            const rel = relative(top, q);
            return rel && !rel.startsWith("..") && !isAbsolute(rel) ? [rel.split(sep).join("/")] : [];
          });
      release = await this.watchers.acquire(top, (event) =>
        this.collect(cwd, lease, prefix, event, quiet),
      );
    } catch (error) {
      if (this.leases.get(cwd) === lease) this.leases.delete(cwd);
      throw error;
    }
    if (this.leases.get(cwd) === lease) lease.release = release;
    else release();
  }
  unwatch(cwd: string) {
    const lease = this.leases.get(cwd);
    if (!lease || --lease.count > 0) return;
    this.leases.delete(cwd);
    lease.release?.();
    clearTimeout(lease.timer);
    clearTimeout(lease.deadline);
  }
  private collect(cwd: string, lease: Lease, prefix: string, event: FolderEvent, quiet: readonly string[] = []) {
    if (quiet.length && event.paths.length) {
      const paths = event.paths.filter((p) => !quiet.some((q) => p === q || p.startsWith(q + "/")));
      if (!paths.length && !event.head && !event.index && !event.refs) return;
      event = { ...event, paths };
    }
    let relevant = event.head || event.index || event.refs;
    for (const path of event.paths) {
      const inside = !prefix
        ? path
        : path === prefix
          ? ""
          : path.startsWith(prefix + "/")
            ? path.slice(prefix.length + 1)
            : null;
      if (inside === null) continue;
      relevant = true;
      if (!inside) continue;
      if (lease.paths.size < MAX_NOTICE_PATHS) lease.paths.add(inside);
      else lease.overflow = true;
    }
    if (!event.paths.length && !event.head && !event.index && !event.refs)
      relevant = lease.overflow = true;
    if (!relevant) return;
    if (event.head || event.refs) forgetRemotes();
    lease.head ||= event.head || event.refs;
    lease.index ||= event.index;
    const flush = () => {
      clearTimeout(lease.timer);
      clearTimeout(lease.deadline);
      lease.timer = lease.deadline = undefined;
      if (this.leases.get(cwd) !== lease) return;
      const change: WorkspaceChangedPush = {
        type: "workspace.changed",
        cwd,
        ...(lease.overflow || !lease.paths.size ? {} : { paths: [...lease.paths] }),
        ...(lease.head ? { head: true } : {}),
        ...(lease.index ? { index: true } : {}),
      };
      lease.paths = new Set();
      lease.overflow = lease.head = lease.index = false;
      this.changed(change);
    };
    // Trailing 150 ms, but a steady stream still reports every second.
    clearTimeout(lease.timer);
    lease.timer = setTimeout(flush, 150);
    lease.deadline ??= setTimeout(flush, 1000);
  }
  restore(
    checkpoint: WorkspaceCheckpoint,
    destination: string,
    branch: string,
    operationId: string,
  ) {
    return restore(checkpoint, destination, branch, operationId);
  }
  async close() {
    await Promise.all([...this.tracking.keys()].map((id) => this.finish(id)));
    for (const cwd of [...this.leases.keys()]) {
      const lease = this.leases.get(cwd)!;
      lease.count = 1;
      this.unwatch(cwd);
    }
    this.watchers.close();
  }
}

/**
 * A branch's upstream and the commits on each side, from the refs as they are: one `for-each-ref`, no
 * fetch, no look at the working tree. Null when it tracks none, its upstream is gone, or Git says no.
 */
export async function upstreamOf(
  cwd: string,
  branch: string,
): Promise<{ upstream: string; ahead: number; behind: number } | null> {
  const out = await git(cwd, [
    "for-each-ref",
    "--count=1",
    "--format=%(upstream:short)%00%(upstream:track,nobracket)",
    `refs/heads/${branch}`,
  ]).catch(() => "");
  const [upstream = "", track = ""] = out.replace(/\n$/, "").split("\0");
  if (!upstream || track === "gone") return null;
  const count = (word: string) => Number(new RegExp(`\\b${word} (\\d+)`).exec(track)?.[1] ?? 0);
  return { upstream, ahead: count("ahead"), behind: count("behind") };
}
