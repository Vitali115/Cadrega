import { createHash } from "node:crypto";
import {
  copyFile,
  lstat,
  mkdtemp,
  open,
  readdir,
  readlink,
  realpath,
  rm,
  stat,
  utimes,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import type {
  DiffPair,
  DiffScope,
  ReviewBases,
  ReviewContents,
  ReviewFile,
  ReviewFilePatch,
  ReviewSummary,
} from "@cadrega/contracts";
import {
  cQuote,
  DIFF_ARGS,
  excludeChildrenSpec,
  git,
  gitRaw,
  literalSpec,
  parseDiff,
} from "./git";
import { excludeSpecs, type FolderExclusion } from "../../shared/src/folder-scope";
import { Lru } from "./lru";

/** What the worker compares: a pair the engine resolved from stored turn
 * diffs, or a scope of a folder that only Git can resolve. */
export type ReviewTarget =
  | { kind: "pair"; pair: DiffPair }
  | Exclude<DiffScope, { kind: "turn" } | { kind: "chat" }>;

/**
 * Per-file patch cap. Measured on 2026-09-27 (M-series, git 2.50): Git's time
 * follows the diff work, not the output size (a file changed every 4 lines:
 * 1 MB of patch in 270 ms, 3.9 MB in 300 ms, 15.6 MB in 365 ms), and 4 MB
 * crosses the worker and JSON in about 8 ms. What grows with size is the
 * renderer's parse (about 15 ms per 0.5 MB), so 4 MB keeps one file near a
 * tenth of a second. Past it the patch ends at a hunk boundary, marked
 * truncated, and the view can load the contents instead.
 */
export const PATCH_CAP = 4 * 1024 * 1024;
/** Old/new contents for "show unchanged lines" and editing inside a diff. */
export const CONTENTS_CAP = 8 * 1024 * 1024;
/**
 * Bounds on the untracked side of working-tree summaries, which Git must read
 * whole to count lines (tracked files it compares by stat). Without them an
 * unignored node_modules (30,000 files) plus four 100 MB logs made every
 * summary take 13 s. Measured on 2026-09-27 (M-series, git 2.50), intent-to-
 * add + numstat + hashing grows faster than linearly with the count: 2,000
 * small files 270 ms, 5,000 820 ms, 10,000 2.1 s, 30,000 12 s; text costs
 * about 5 ms per MB. The activity panel polls every 4 s, so a summary stays
 * near a third of a second: past the count the list is cut (truncated), past
 * a size the file is listed without counts (large), its patch still on demand.
 */
export const MAX_UNTRACKED_FILES = 2000;
export const MAX_UNTRACKED_FILE_BYTES = 1024 * 1024;
export const MAX_UNTRACKED_BYTES = 32 * 1024 * 1024;
/** Branches offered as bases, per kind (most recent first). */
export const MAX_BASES = 200;

const TREE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const KEY =
  /^([0-9a-f]{40}(?:[0-9a-f]{24})?|INDEX):([0-9a-f]{40}(?:[0-9a-f]{24})?|INDEX|WORKTREE)(?:#[0-9a-f]{24})?$/;
const isTree = (side: string) => TREE.test(side);

interface Repo {
  /** Real path of the folder paths are relative to. */
  cwd: string;
  worktree: string;
  relativeCwd: string;
  indexFile: string;
  /** "sha1" or "sha256": ids computed here must match Git's. */
  objectFormat: string;
}
/** Untracked files a working-tree summary left out of Git's counting. */
interface Untracked {
  large: { path: string; size: number; mtimeMs: number }[];
  truncated: boolean;
}
interface Side {
  id?: string;
  binary: boolean;
  truncated: boolean;
  text: string | null;
  submodule?: boolean;
  conflicted?: boolean;
}
interface Resolved {
  repo: Repo;
  from: string;
  to: string;
  branch: string | null;
  head: string | null;
  base?: string;
  mergeBase?: string;
}

/** A relative path as Git prints it, never one that climbs out. */
export function checkRelative(path: string) {
  if (
    !path ||
    path.includes("\0") ||
    isAbsolute(path) ||
    path.split(/[\\/]/).some((segment) => segment === "..")
  )
    throw new Error("The path is outside the chat's folder");
  return path;
}

export class Review {
  private repos = new Lru<string, Repo>(256);
  private emptyTrees = new Map<string, string>();
  /** Tree pairs never change: their summaries are valid until evicted. */
  private summaries = new Lru<string, ReviewSummary>(
    64 * 1024 * 1024,
    (s) => 512 + s.files.length * 256,
  );
  /** The last summaries by key: blob ids for patches and contents. */
  private byKey = new Lru<string, Map<string, ReviewFile>>(64);
  private patches = new Lru<string, ReviewFilePatch>(
    96 * 1024 * 1024,
    (p) => p.text.length + 256,
  );
  /** Polls that overlap share the summary being computed. */
  private inflight = new Map<string, Promise<ReviewSummary>>();
  /** Lightweight counts-only polls (git.summary) deduplicate separately so they never satisfy a full summary. */
  private inflightCounts = new Map<string, Promise<ReviewSummary>>();
  /** Timings of the last operations, for measuring limits. */
  readonly timings: { op: string; ms: number; files?: number; bytes?: number }[] = [];

  private time(op: string, started: number, extra: { files?: number; bytes?: number } = {}) {
    this.timings.push({ op, ms: performance.now() - started, ...extra });
    if (this.timings.length > 200) this.timings.splice(0, 100);
  }

  async repo(cwd: string): Promise<Repo> {
    const cached = this.repos.get(cwd);
    if (cached) return cached;
    const [top, index, objectFormat] = (
      await git(cwd, [
        "rev-parse",
        "--path-format=absolute",
        "--show-toplevel",
        "--git-path",
        "index",
        "--show-object-format",
      ])
    )
      .trim()
      .split("\n");
    if (!top || !index) throw new Error("Not a Git working tree");
    const worktree = await realpath(top);
    const real = await realpath(cwd);
    const repo = {
      cwd: real,
      worktree,
      relativeCwd: relative(worktree, real),
      indexFile: index,
      objectFormat: objectFormat || "sha1",
    };
    this.repos.set(cwd, repo);
    return repo;
  }

  private async pairRepo(pair: DiffPair): Promise<Repo> {
    const relativeCwd = pair.relativeCwd && checkRelative(pair.relativeCwd);
    return this.repo(join(pair.worktree, relativeCwd));
  }

  private async state(repo: Repo) {
    const [branch, head] = await Promise.all([
      gitRaw(repo.worktree, ["symbolic-ref", "--quiet", "--short", "HEAD"], {
        okCodes: [0, 1, 128],
      }),
      gitRaw(
        repo.worktree,
        ["show", "-s", "--no-show-signature", "--format=%H %T", "HEAD", "--"],
        { okCodes: [0, 128] },
      ),
    ]);
    const [commit, tree] = head.code
      ? []
      : head.stdout.toString("utf8").trim().split(" ");
    return {
      branch: branch.code ? null : branch.stdout.toString("utf8").trim() || null,
      head: commit ?? null,
      headTree: tree ?? null,
    };
  }

  private async emptyTree(repo: Repo) {
    let id = this.emptyTrees.get(repo.worktree);
    if (!id) {
      id = (
        await git(repo.worktree, ["hash-object", "-t", "tree", "--stdin"], {
          input: "",
        })
      ).trim();
      this.emptyTrees.set(repo.worktree, id);
    }
    return id;
  }

  private async targetRepo(target: ReviewTarget) {
    return target.kind === "pair"
      ? this.pairRepo(target.pair)
      : this.repo(target.cwd);
  }

  async resolve(target: ReviewTarget): Promise<Resolved> {
    const repo = await this.targetRepo(target);
    const state = await this.state(repo);
    const base = { repo, branch: state.branch, head: state.head };
    const headTree = state.headTree ?? (await this.emptyTree(repo));
    switch (target.kind) {
      case "pair": {
        for (const side of [target.pair.from, target.pair.to])
          if (!isTree(side) && side !== "INDEX" && side !== "WORKTREE")
            throw new Error("Invalid diff side");
        return { ...base, from: target.pair.from, to: target.pair.to };
      }
      case "uncommitted":
        return { ...base, from: headTree, to: "WORKTREE" };
      case "staged":
        return { ...base, from: headTree, to: "INDEX" };
      case "unstaged":
        return { ...base, from: "INDEX", to: "WORKTREE" };
      case "branch": {
        if (!state.head) throw new Error("Il ramo non ha ancora commit.");
        const chosen = target.base ?? (await this.bases(target.cwd)).defaultBase;
        if (!chosen) throw new Error("Nessuna base per il confronto del ramo.");
        const commit = await gitRaw(
          repo.worktree,
          ["rev-parse", "--verify", "--quiet", "--end-of-options", `${chosen}^{commit}`],
          { okCodes: [0, 1, 128] },
        );
        if (commit.code) throw new Error(`Base sconosciuta: ${chosen}`);
        const mergeBase = await gitRaw(
          repo.worktree,
          ["merge-base", commit.stdout.toString("utf8").trim(), state.head],
          { okCodes: [0, 1] },
        );
        if (mergeBase.code)
          throw new Error(`Nessun antenato comune con ${chosen}.`);
        const mb = mergeBase.stdout.toString("utf8").trim();
        const tree = (
          await git(repo.worktree, ["rev-parse", "--verify", `${mb}^{tree}`])
        ).trim();
        return { ...base, from: tree, to: "WORKTREE", base: chosen, mergeBase: mb };
      }
    }
  }

  /**
   * Runs `run` with GIT_INDEX_FILE pointing at a copy of the real index in
   * which untracked files are added with --intent-to-add: Git then counts
   * their lines and pairs renames without us reading them, and the person's
   * index is never written. `specs` (magic pathspecs) limits it to one file;
   * without them the untracked side is bounded (see MAX_UNTRACKED_FILES).
   */
  private async worktreeIndex<T>(
    repo: Repo,
    specs: string[] | null,
    run: (env: NodeJS.ProcessEnv, untracked: Untracked) => Promise<T>,
    /** What the folder's rule leaves out (`excludeSpecs`): no untracked file there is added. */
    exclude: readonly string[] = [],
  ): Promise<T> {
    const folder = await mkdtemp(join(tmpdir(), "cadrega-review-"));
    const index = join(folder, "index");
    const env = { GIT_INDEX_FILE: index };
    try {
      const original = await stat(repo.indexFile).catch(() => null);
      if (original) {
        await copyFile(repo.indexFile, index);
        // Git's racy-clean check compares entry times with the index's own
        // mtime: the copy must keep it, or same-second edits look clean.
        await utimes(index, original.atime, original.mtime);
        if (await this.splitIndex(repo))
          await git(
            repo.cwd,
            ["-c", "core.splitIndex=false", "update-index", "--no-split-index"],
            { env },
          );
      }
      const listed = (
        await git(
          repo.cwd,
          ["ls-files", "-z", "--others", "--exclude-standard", "--", ...(specs ?? []), ...exclude],
          { env, magicPathspecs: true },
        )
      )
        .split("\0")
        // A nested repository is listed as "dir/": it has no lines to count.
        .filter((path) => path && !path.endsWith("/"));
      const untracked: Untracked = { large: [], truncated: false };
      let added = listed;
      if (!specs) {
        untracked.truncated = listed.length > MAX_UNTRACKED_FILES;
        const candidates = listed.slice(0, MAX_UNTRACKED_FILES);
        const infos = await statAll(repo.cwd, candidates);
        let budget = MAX_UNTRACKED_BYTES;
        added = [];
        candidates.forEach((path, i) => {
          const info = infos[i];
          if (!info) return; // Removed meanwhile.
          if (info.isFile() && (info.size > MAX_UNTRACKED_FILE_BYTES || info.size > budget))
            untracked.large.push({ path, size: info.size, mtimeMs: info.mtimeMs });
          else {
            added.push(path);
            budget -= info.size;
          }
        });
      }
      if (added.length)
        await git(
          repo.cwd,
          [
            "-c",
            "core.splitIndex=false",
            "add",
            "--intent-to-add",
            "--pathspec-from-file=-",
            "--pathspec-file-nul",
          ],
          { env, input: added.join("\0") },
        );
      return await run(env, untracked);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }

  private async splitIndex(repo: Repo) {
    const names = await readdir(dirname(repo.indexFile)).catch(() => []);
    return names.some((name) => name.startsWith("sharedindex."));
  }

  private sides(from: string, to: string) {
    if (isTree(from) && isTree(to)) return [from, to];
    if (isTree(from) && to === "INDEX") return ["--cached", from];
    if (isTree(from) && to === "WORKTREE") return [from];
    if (from === "INDEX" && to === "WORKTREE") return [];
    throw new Error(`Unsupported comparison ${from} → ${to}`);
  }

  /** `exclusions`: what the folder's rule leaves out under it (docs/connect.md, «Ogni
   * discendente»), left out of Git's walk; nothing reserved, the comparison is the one it was.
   * With `countsOnly: true` (used by `git.summary`), skips worktree blob hashing, unmerged
   * conflict lookups, tree sorting, and key/patch caches when only branch + file count +
   * line totals are needed. */
  summary(
    target: ReviewTarget,
    exclusions: readonly FolderExclusion[] = [],
    options: { countsOnly?: boolean } = {},
  ): Promise<ReviewSummary> {
    const countsOnly = !!options.countsOnly;
    const id = JSON.stringify([target, exclusions]);
    // An in-flight full summary already computes everything countsOnly needs.
    const fullRunning = this.inflight.get(id);
    if (fullRunning) return fullRunning;
    if (countsOnly) {
      const running = this.inflightCounts.get(id);
      if (running) return running;
      const next = this.computeSummary(target, excludeSpecs(exclusions), true).finally(() => {
        if (this.inflightCounts.get(id) === next) this.inflightCounts.delete(id);
      });
      this.inflightCounts.set(id, next);
      return next;
    }
    const next = this.computeSummary(target, excludeSpecs(exclusions), false).finally(() => {
      if (this.inflight.get(id) === next) this.inflight.delete(id);
    });
    this.inflight.set(id, next);
    return next;
  }

  private async computeSummary(
    target: ReviewTarget,
    exclude: string[] = [],
    countsOnly = false,
  ): Promise<ReviewSummary> {
    const started = performance.now();
    const r = await this.resolve(target);
    const { repo } = r;
    const immutable = isTree(r.from) && isTree(r.to);
    const cacheKey = [repo.worktree, repo.relativeCwd, r.from, r.to, ...exclude].join("\0");
    const describe = (summary: ReviewSummary): ReviewSummary => ({
      ...summary,
      branch: r.branch,
      head: r.head,
      ...(r.base ? { base: r.base, mergeBase: r.mergeBase } : {}),
    });
    const cached = immutable ? this.summaries.get(cacheKey) : undefined;
    if (cached) return describe(cached);
    const args = [
      "diff",
      ...DIFF_ARGS,
      "--raw",
      "--numstat",
      "-z",
      ...this.sides(r.from, r.to),
      "--",
      ...exclude,
    ];
    // With nothing reserved every pathspec stays literal, as it always was.
    const scoped = exclude.length ? { magicPathspecs: true } : {};
    let untracked: Untracked = { large: [], truncated: false };
    const files =
      r.to === "WORKTREE"
        ? await this.worktreeIndex(repo, null, async (env, left) => {
            untracked = left;
            const files = parseDiff(await git(repo.cwd, args, { env, ...scoped }));
            if (!countsOnly) await this.fillWorktreeIds(repo, files, env);
            return files;
          }, exclude)
        : parseDiff(await git(repo.cwd, args, scoped));
    for (const { path } of untracked.large)
      files.push({
        path,
        kind: "create",
        binary: false,
        additions: null,
        deletions: null,
        newMode: "100644",
        large: true,
      });
    if (!countsOnly) {
      if (!immutable) await this.markConflicts(repo, files);
      await sortTreeOrder(files);
    }
    const key = countsOnly
      ? ""
      : immutable
        ? `${r.from}:${r.to}`
        : `${r.from}:${r.to}#${createHash("sha256")
            .update(JSON.stringify(files))
            // Large files have no id: their size and time stand for content.
            .update(JSON.stringify(untracked.large))
            .digest("hex")
            .slice(0, 24)}`;
    const summary: ReviewSummary = {
      key,
      from: r.from,
      to: r.to,
      root: repo.cwd,
      worktree: repo.worktree,
      files,
      additions: files.reduce((n, f) => n + (f.additions ?? 0), 0),
      deletions: files.reduce((n, f) => n + (f.deletions ?? 0), 0),
      branch: r.branch,
      head: r.head,
      ...(untracked.truncated ? { truncated: true } : {}),
    };
    if (!countsOnly) {
      if (immutable) this.summaries.set(cacheKey, summary);
      // A comparison with a part left out never replaces the whole one kept under the same key.
      const known = repo.worktree + "\0" + repo.relativeCwd + "\0" + key;
      if (!exclude.length || !this.byKey.get(known)) this.byKey.set(known, new Map(files.map((f) => [f.path, f])));
    }
    this.time(countsOnly ? "summary:counts" : "summary", started, { files: files.length });
    return describe(summary);
  }

  /** Unmerged paths: Git's diff shows them as plain changes (or not at all). */
  private async markConflicts(repo: Repo, files: ReviewFile[]) {
    const out = await gitRaw(repo.cwd, ["ls-files", "--unmerged", "-z"], {
      okCodes: [0, 128],
    });
    if (out.code || !out.stdout.length) return;
    const unmerged = new Set(
      out.stdout
        .toString("utf8")
        .split("\0")
        .map((entry) => entry.slice(entry.indexOf("\t") + 1))
        .filter(Boolean),
    );
    for (const file of files) if (unmerged.has(file.path)) file.conflicted = true;
  }

  /** Git leaves a zero id for working-tree content it did not hash; the key
   * and the renderer's highlight cache need the real one, so that a changed
   * file, a retargeted link or a moved submodule changes the key. */
  private async fillWorktreeIds(
    repo: Repo,
    files: ReviewFile[],
    env: NodeJS.ProcessEnv,
  ) {
    const missing = files.filter((f) => !f.newId && f.kind !== "delete");
    const regular = missing.filter(
      (f) => f.newMode !== "120000" && f.newMode !== "160000",
    );
    await Promise.all(
      missing.map(async (file) => {
        const full = join(repo.cwd, file.path);
        if (file.newMode === "120000") {
          const target = await readlink(full).catch(() => null);
          if (target !== null) file.newId = blobId(repo, Buffer.from(target));
        } else if (file.newMode === "160000") {
          // An uninitialized submodule is an empty folder: Git there would
          // answer for the enclosing repository.
          if (!(await lstat(join(full, ".git")).catch(() => null))) return;
          const head = await gitRaw(full, ["rev-parse", "--verify", "--quiet", "HEAD"], {
            okCodes: [0, 1, 128],
          }).catch(() => null);
          const id = head?.code ? "" : head?.stdout.toString("utf8").trim();
          if (id && TREE.test(id)) file.newId = id;
        }
      }),
    );
    if (!regular.length) return;
    const ids = (
      await git(repo.cwd, ["hash-object", "--stdin-paths"], {
        env,
        // Quoted, since Git unquotes lines starting with '"' and a name may
        // hold a newline or end with a carriage return.
        input: regular.map((f) => cQuote(f.path)).join("\n") + "\n",
        okCodes: [0, 128],
      })
    )
      .trim()
      .split("\n");
    // A file removed meanwhile makes hash-object stop early: ids stay missing.
    if (ids.length !== regular.length) return;
    regular.forEach((file, i) => {
      if (TREE.test(ids[i]!)) file.newId = ids[i];
    });
  }

  private sidesFromKey(key: string) {
    const match = KEY.exec(key);
    return match ? { from: match[1]!, to: match[2]! } : null;
  }

  async patch(
    target: ReviewTarget,
    key: string,
    path: string,
    previousPath?: string,
    context = 3,
  ): Promise<ReviewFilePatch> {
    const started = performance.now();
    checkRelative(path);
    if (previousPath) checkRelative(previousPath);
    const repo = await this.targetRepo(target);
    const sides = this.sidesFromKey(key) ?? (await this.resolve(target));
    const known = this.byKey
      .get(repo.worktree + "\0" + repo.relativeCwd + "\0" + key)
      ?.get(path);
    const immutable = isTree(sides.from) && isTree(sides.to);
    const cacheKey = immutable
      ? [repo.worktree, repo.relativeCwd, sides.from, sides.to, path, previousPath ?? "", context].join("\0")
      : known && (known.oldId || known.newId)
        ? [repo.worktree, repo.relativeCwd, "ids", known.oldId ?? "-", known.newId ?? "-", path, previousPath ?? "", context].join("\0")
        : null;
    const cached = cacheKey ? this.patches.get(cacheKey) : undefined;
    if (cached) return cached;
    // Both paths of a rename, and nothing under them: a literal pathspec
    // also matches a folder that replaced the file (or the file it replaced).
    const specs = [...(previousPath ? [previousPath] : []), path].flatMap((p) => [
      literalSpec(p),
      excludeChildrenSpec(p),
    ]);
    const args = [
      "diff",
      ...DIFF_ARGS,
      "--full-index",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      `-U${context}`,
      // An unmerged path compared with the index is a combined diff (diff
      // --cc) no patch reader expects: compare it with "ours" instead.
      ...(sides.from === "INDEX" && sides.to === "WORKTREE" ? ["--ours"] : []),
      ...this.sides(sides.from, sides.to),
      "--",
      ...specs,
    ];
    const options = { truncateAt: PATCH_CAP + 1, magicPathspecs: true };
    const output =
      sides.to === "WORKTREE"
        ? await this.worktreeIndex(repo, specs, (env) =>
            gitRaw(repo.cwd, args, { ...options, env }),
          )
        : await gitRaw(repo.cwd, args, options);
    const { patch: stdout, unmerged } = withoutUnmergedNotices(output.stdout);
    const truncated = output.truncated || stdout.length > PATCH_CAP;
    const text = (truncated ? cutAtHunk(stdout, PATCH_CAP) : stdout).toString("utf8");
    const ids = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/m.exec(text);
    const oldId = ids && !/^0+$/.test(ids[1]!) ? ids[1] : undefined;
    const newId = ids && !/^0+$/.test(ids[2]!) ? ids[2] : undefined;
    const conflicted = unmerged || !!known?.conflicted;
    const result: ReviewFilePatch = {
      path,
      text,
      truncated,
      ...(oldId ? { oldId } : {}),
      ...(newId ? { newId } : {}),
      ...(conflicted ? { conflicted } : {}),
    };
    // A live side is cached only when it is the content the summary saw.
    if (
      cacheKey &&
      (immutable ||
        (ids && (known?.oldId ?? undefined) === oldId && (known?.newId ?? undefined) === newId))
    )
      this.patches.set(cacheKey, result);
    this.time("patch", started, { bytes: output.stdout.length });
    return result;
  }

  async contents(
    target: ReviewTarget,
    key: string,
    path: string,
    previousPath?: string,
  ): Promise<ReviewContents> {
    checkRelative(path);
    if (previousPath) checkRelative(previousPath);
    const repo = await this.targetRepo(target);
    const sides = this.sidesFromKey(key) ?? (await this.resolve(target));
    const known = this.byKey
      .get(repo.worktree + "\0" + repo.relativeCwd + "\0" + key)
      ?.get(path);
    const oldPath = previousPath ?? known?.previousPath ?? path;
    const [before, after] = await Promise.all([
      this.side(repo, sides.from, oldPath, known?.oldId),
      this.side(repo, sides.to, path, known?.newId),
    ]);
    const submodule = !!(before?.submodule || after?.submodule);
    const conflicted = !!(before?.conflicted || after?.conflicted || known?.conflicted);
    const binary = !submodule && !!(before?.binary || after?.binary);
    // Absent sides read as empty text (a created or deleted file); a side
    // that is not text (binary, a submodule's commit, an unmerged index) is null.
    const text = (side: Side | null) =>
      !side ? (binary || submodule ? null : "") : binary ? null : side.text;
    return {
      path,
      old: text(before),
      new: text(after),
      ...(before?.id ? { oldId: before.id } : {}),
      ...(after?.id ? { newId: after.id } : {}),
      binary,
      truncated: !!(before?.truncated || after?.truncated),
      ...(submodule ? { submodule } : {}),
      ...(conflicted ? { conflicted } : {}),
    };
  }

  /** One side of a file: a blob of a tree or of the index, or the bytes on disk. */
  private async side(
    repo: Repo,
    side: string,
    path: string,
    knownId?: string,
  ): Promise<Side | null> {
    if (side === "WORKTREE") {
      const full = join(repo.cwd, path);
      const parent = await realpath(dirname(full)).catch(() => null);
      if (!parent || !inside(repo.worktree, parent)) return null;
      const target = join(parent, basename(full));
      const info = await lstat(target).catch(() => null);
      if (!info) return null;
      // Git stores a symbolic link as the text of its target. The id is
      // always of what was read now: the summary's may be older.
      if (info.isSymbolicLink()) {
        const bytes = Buffer.from(await readlink(target));
        return { ...decode(bytes, false), id: blobId(repo, bytes) };
      }
      if (info.isDirectory()) {
        if (!(await lstat(join(target, ".git")).catch(() => null))) return null;
        const head = await gitRaw(target, ["rev-parse", "--verify", "--quiet", "HEAD"], {
          okCodes: [0, 1, 128],
        });
        const id = head.code ? undefined : head.stdout.toString("utf8").trim();
        return { id, binary: false, truncated: false, text: null, submodule: true };
      }
      if (!info.isFile()) return null;
      const handle = await open(target, "r");
      let bytes: Buffer, truncated: boolean;
      try {
        const length = Math.min(info.size, CONTENTS_CAP);
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, 0);
        bytes = buffer.subarray(0, bytesRead);
        truncated = info.size > CONTENTS_CAP;
      } finally {
        await handle.close();
      }
      // Hashed as Git would store these bytes at this path (filters apply);
      // a cut text has no id, it is not the file.
      const id = truncated
        ? undefined
        : (
            await git(repo.cwd, ["hash-object", "--stdin", `--path=${path}`], {
              input: bytes,
              okCodes: [0, 128],
            }).catch(() => "")
          ).trim();
      return { ...decode(bytes, truncated), ...(id && TREE.test(id) ? { id } : {}) };
    }
    const spec = side === "INDEX" ? `:0:./${path}` : `${side}:./${path}`;
    let id = knownId;
    if (!id) {
      const parsed = await gitRaw(
        repo.cwd,
        ["rev-parse", "--verify", "--quiet", "--end-of-options", spec],
        { okCodes: [0, 1, 128] },
      );
      if (parsed.code) {
        if (side !== "INDEX") return null;
        // Stage 0 is missing for an unmerged path, which is not an absence.
        const stages = await git(
          repo.cwd,
          ["ls-files", "--unmerged", "-z", "--", literalSpec(path)],
          { magicPathspecs: true, okCodes: [0, 128] },
        ).catch(() => "");
        return stages
          ? { binary: false, truncated: false, text: null, conflicted: true }
          : null;
      }
      id = parsed.stdout.toString("utf8").trim();
    }
    const blob = await gitRaw(repo.cwd, ["cat-file", "blob", id], {
      truncateAt: CONTENTS_CAP + 1,
      okCodes: [0, 128],
    });
    if (blob.code === 128) {
      // A gitlink resolves to a commit, which is not a blob.
      const type = await git(repo.cwd, ["cat-file", "-t", id], { okCodes: [0, 128] })
        .then((t) => t.trim())
        .catch(() => "");
      return type === "commit" || !type
        ? { id, binary: false, truncated: false, text: null, submodule: true }
        : null;
    }
    const truncated = blob.truncated || blob.stdout.length > CONTENTS_CAP;
    return {
      ...decode(truncated ? blob.stdout.subarray(0, CONTENTS_CAP) : blob.stdout, truncated),
      id,
    };
  }

  async bases(cwd: string): Promise<ReviewBases> {
    const repo = await this.repo(cwd);
    const [state, refs, upstream] = await Promise.all([
      this.state(repo),
      git(repo.worktree, [
        "for-each-ref",
        "--sort=-committerdate",
        "--format=%(refname)%00%(symref)",
        "refs/heads",
        "refs/remotes",
      ]),
      gitRaw(
        repo.worktree,
        ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"],
        { okCodes: [0, 128] },
      ),
    ]);
    const local: string[] = [],
      remote: string[] = [],
      remoteHeads = new Map<string, string>();
    for (const line of refs.split("\n")) {
      if (!line) continue;
      const [ref = "", symref = ""] = line.split("\0");
      if (ref.startsWith("refs/heads/")) local.push(ref.slice(11));
      else if (ref.startsWith("refs/remotes/")) {
        const name = ref.slice(13);
        if (name.endsWith("/HEAD")) {
          if (symref.startsWith("refs/remotes/"))
            remoteHeads.set(name.slice(0, -5), symref.slice(13));
        } else remote.push(name);
      }
    }
    const up = upstream.code ? null : upstream.stdout.toString("utf8").trim() || null;
    const remoteHead =
      remoteHeads.get("origin") ?? [...remoteHeads.values()][0] ?? null;
    const fallback =
      ["main", "master"].find((name) => local.includes(name) && name !== state.branch) ??
      ["origin/main", "origin/master"].find((name) => remote.includes(name)) ??
      ["main", "master"].find((name) => local.includes(name)) ??
      null;
    const defaultBase = up ?? remoteHead ?? fallback;
    // Most recent first, cut, with the current branch and the default base
    // kept wherever they fall: thousands of remote branches are common.
    const bounded = (names: string[], keep: (string | null)[]) => {
      if (names.length <= MAX_BASES) return names;
      const head = names.slice(0, MAX_BASES);
      for (const name of keep)
        if (name && names.includes(name) && !head.includes(name)) head.push(name);
      return head;
    };
    const truncated = local.length > MAX_BASES || remote.length > MAX_BASES;
    return {
      branch: state.branch,
      head: state.head,
      upstream: up,
      defaultBase,
      local: bounded(local, [state.branch, defaultBase]),
      remote: bounded(remote, [defaultBase]),
      ...(truncated ? { truncated } : {}),
    };
  }
}

function inside(root: string, path: string) {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

function decode(bytes: Buffer, truncated: boolean): Side {
  const binary = bytes.subarray(0, 8000).includes(0);
  return { binary, truncated, text: binary ? null : bytes.toString("utf8") };
}

/** The id Git gives these bytes as a blob (no filters: links, not files). */
function blobId(repo: Repo, bytes: Buffer) {
  return createHash(repo.objectFormat === "sha256" ? "sha256" : "sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

async function statAll(cwd: string, paths: string[]) {
  const infos: (import("node:fs").Stats | null)[] = [];
  for (let i = 0; i < paths.length; i += 64)
    infos.push(
      ...(await Promise.all(
        paths.slice(i, i + 64).map((p) => lstat(join(cwd, p)).catch(() => null)),
      )),
    );
  return infos;
}

/** Git prints "* Unmerged path X" instead of (or before) a conflicted file's
 * patch; it is not patch text. Content lines never start with "* ". */
function withoutUnmergedNotices(output: Buffer) {
  const notice = "* Unmerged path ";
  if (
    output.subarray(0, notice.length).toString("utf8") !== notice &&
    !output.includes("\n" + notice)
  )
    return { patch: output, unmerged: false };
  const lines = output.toString("utf8").split("\n");
  const kept = lines.filter((line) => !line.startsWith(notice));
  return { patch: Buffer.from(kept.join("\n")), unmerged: true };
}

/**
 * The largest prefix that ends where a hunk (or a file) begins. When not even
 * the first hunk fits (one enormous hunk), it keeps whole lines of it and
 * rewrites its header counts, so the text is still a valid patch.
 */
export function cutAtHunk(output: Buffer, cap: number): Buffer {
  if (output.length <= cap) return output;
  const window = output.subarray(0, cap + 1);
  const first = window.indexOf("\n@@ ");
  const at = Math.max(window.lastIndexOf("\n@@ "), window.lastIndexOf("\ndiff --git "));
  if (at > first) return output.subarray(0, at + 1);
  if (first < 0) return output.subarray(0, window.lastIndexOf("\n") + 1);
  const headerEnd = window.indexOf("\n", first + 1);
  const end = window.lastIndexOf("\n");
  if (headerEnd < 0 || end <= headerEnd) return output.subarray(0, first + 1);
  const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(
    window.subarray(first + 1, headerEnd).toString("utf8"),
  );
  if (!header) return output.subarray(0, first + 1);
  const body = window.subarray(headerEnd + 1, end + 1);
  let removed = 0,
    added = 0;
  for (const line of body.toString("utf8").split("\n")) {
    if (line.startsWith("-")) removed++;
    else if (line.startsWith("+")) added++;
    else if (line.startsWith(" ")) (removed++, added++);
  }
  return Buffer.concat([
    output.subarray(0, first + 1),
    Buffer.from(`@@ -${header[1]},${removed} +${header[2]},${added} @@${header[3]}\n`),
    body,
  ]);
}

let prepare: Promise<(paths: string[]) => { paths: readonly string[] }> | undefined;
/** The order of the File and Revisione trees (folders first, natural), so a
 * flat list and the tree never disagree. */
export async function treeOrder(paths: string[]): Promise<readonly string[]> {
  prepare ??= import("@pierre/trees").then(
    (trees) => (list: string[]) => trees.prepareFileTreeInput(list),
  );
  return (await prepare)(paths).paths;
}
async function sortTreeOrder(files: ReviewFile[]) {
  if (files.length < 2) return;
  const order = new Map((await treeOrder(files.map((f) => f.path))).map((p, i) => [p, i]));
  files.sort((a, b) => (order.get(a.path) ?? 0) - (order.get(b.path) ?? 0));
}
