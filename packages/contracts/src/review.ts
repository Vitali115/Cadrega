import { z } from "zod";
import type { DiffFile } from "./workspace-diff";

/**
 * One source of diffs for every surface (Revisione, the turn card, the hover
 * preview, the live pill): each scope resolves to a `from → to` pair.
 * Paths in every answer are relative to the chat's folder (`cwd`), as the
 * provider and the File tab see them, even when that folder is a subfolder of
 * the repository.
 */
export const diffScopeSchema = z.discriminatedUnion("kind", [
  /** before.tree → after.tree, or the current tree while the turn is live. */
  z.object({
    kind: z.literal("turn"),
    conversationId: z.string(),
    runId: z.string(),
  }),
  /** Before the first turn with a diff → after (or current) of the last one. */
  z.object({ kind: z.literal("chat"), conversationId: z.string() }),
  /** HEAD → working tree, untracked files included. */
  z.object({ kind: z.literal("uncommitted"), cwd: z.string().min(1).max(4096) }),
  /** HEAD → index. */
  z.object({ kind: z.literal("staged"), cwd: z.string().min(1).max(4096) }),
  /** Index → working tree, untracked files included. */
  z.object({ kind: z.literal("unstaged"), cwd: z.string().min(1).max(4096) }),
  /** merge-base(base, HEAD) → working tree. Base: upstream, the remote's
   * default branch, then main/master. */
  z.object({
    kind: z.literal("branch"),
    cwd: z.string().min(1).max(4096),
    // A leading "-" would be read by Git as an option.
    base: z.string().min(1).max(256).regex(/^[^-]/).optional(),
  }),
]);
export type DiffScope = z.infer<typeof diffScopeSchema>;

/** A tree id, the index or the working tree. */
export type DiffSide = string;
/** What the engine hands the worker for turn and chat scopes. */
export interface DiffPair {
  worktree: string;
  /** The chat's folder inside the worktree ("" at its root). */
  relativeCwd: string;
  from: DiffSide;
  to: DiffSide;
}

export interface ReviewFile extends DiffFile {
  /** Full Git blob ids: the same content has the same id in every scope, so
   * the renderer highlights it once. Absent for a side that does not exist. */
  oldId?: string;
  newId?: string;
  oldMode?: string;
  newMode?: string;
  /** An unmerged path (a merge or rebase stopped on it). */
  conflicted?: boolean;
  /** An untracked file too large to count: listed, lines not counted. */
  large?: boolean;
}
export interface ReviewSummary {
  /** Content identity of this comparison: `from:to` for two trees, plus a hash
   * of the changes when a side is the index or the working tree. */
  key: string;
  /** Resolved sides: tree ids, "INDEX" or "WORKTREE". */
  from: string;
  to: string;
  /** The folder paths are relative to (the chat's folder). */
  root: string;
  worktree: string;
  /** In tree order (`prepareFileTreeInput`), so the tree and the diff agree. */
  files: ReviewFile[];
  additions: number;
  deletions: number;
  branch: string | null;
  head: string | null;
  /** Branch scope: the base asked for or chosen, and the merge-base commit. */
  base?: string;
  mergeBase?: string;
  /** Not every untracked file is listed (too many of them). */
  truncated?: boolean;
}
export interface ReviewFilePatch {
  path: string;
  text: string;
  /** Cut at a hunk boundary: the text ends with complete hunks. */
  truncated: boolean;
  oldId?: string;
  newId?: string;
  /** An unmerged path: the index has no single version of it, so the staged
   * side is empty and the working tree is compared with "ours". */
  conflicted?: boolean;
}
export interface ReviewContents {
  path: string;
  /** Null when the side is binary or absent (then the id is absent too). */
  old: string | null;
  new: string | null;
  oldId?: string;
  newId?: string;
  binary: boolean;
  truncated: boolean;
  /** A submodule: its sides are commits, not text (old/new are null). */
  submodule?: boolean;
  /** An unmerged path: the index side is null. */
  conflicted?: boolean;
}
export interface ReviewBases {
  branch: string | null;
  head: string | null;
  upstream: string | null;
  /** What the branch scope uses when no base is given. */
  defaultBase: string | null;
  /** Most recent first; the current branch and the default base always in. */
  local: string[];
  remote: string[];
  /** More branches exist than listed. */
  truncated?: boolean;
}

/** The remote of a chat's folder (`review.remote`); null when there is none. */
export interface RepoRemote {
  /** "github" when the remote is on github.com. */
  provider: "github" | "other";
  /** The remote's name: the upstream's, else origin. */
  remote: string;
  /** The repository's page on GitHub, e.g. https://github.com/owner/name. */
  webUrl: string | null;
  /** The branch a link uses: the upstream's, else the current one, else the commit. */
  branch: string | null;
}

export { MAX_EDITABLE_FILE_BYTES, MAX_READ_FILE_BYTES } from "./file-limits";

export interface DirectoryListing {
  dir: string;
  /** Relative to the chat's folder, folders ending in "/", in tree order. */
  paths: string[];
  truncated?: boolean;
}
export interface FileWriteResult {
  /** The guarded save succeeded, but no durable recovery copy was available while it ran. */
  recoveryWarning?: string;
  path: string;
  version: string;
  size: number;
}
/** The error a guarded save fails with when the file changed on disk. */
export interface FileConflict {
  code: "conflict";
  /** The version now on disk; null when the file was deleted. */
  current: string | null;
}

export type WorkspaceChangedPush = {
  type: "workspace.changed";
  cwd: string;
  /** Changed paths relative to cwd; absent when too many to list. */
  paths?: string[];
  head?: boolean;
  index?: boolean;
};

const cwd = z.string().min(1).max(4096);
const path = z.string().min(1).max(4096);
export const reviewCommands = [
  z.object({ method: z.literal("review.summary"), scope: diffScopeSchema }),
  z.object({
    method: z.literal("review.patch"),
    scope: diffScopeSchema,
    key: z.string().max(512),
    path,
    previousPath: path.optional(),
    context: z.number().int().min(0).max(10_000).optional(),
  }),
  z.object({
    method: z.literal("review.contents"),
    scope: diffScopeSchema,
    key: z.string().max(512),
    path,
    previousPath: path.optional(),
  }),
  z.object({ method: z.literal("review.bases"), cwd }),
  /** The folder's remote: host, page and branch (the File tab's «Apri in GitHub»). */
  z.object({ method: z.literal("review.remote"), cwd }),
  /** Children of a folder the list left closed (an ignored one). */
  z.object({ method: z.literal("files.listDir"), cwd, dir: z.string().max(4096) }),
  /** A file's page on GitHub (the folder's without a path), or null when the remote is elsewhere. */
  z.object({ method: z.literal("files.remoteUrl"), cwd, path: path.optional() }),
  /** Large texts travel through POST /files, which takes the same command. */
  z.object({
    method: z.literal("files.write"),
    cwd,
    path,
    text: z.string(),
    /** Null creates a file that must not exist yet. */
    expectedVersion: z.string().max(80).nullable(),
    /** Rewrites every line ending to this one before saving. */
    eol: z.enum(["lf", "crlf"]).optional(),
  }),
  /** Change notices for a folder while this window shows it. */
  z.object({
    method: z.literal("workspace.watch"),
    clientId: z.string().min(1).max(64),
    cwd,
    leaseId: z.string().uuid().optional(),
    revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  }),
  z.object({
    method: z.literal("workspace.unwatch"),
    clientId: z.string().min(1).max(64),
    cwd,
    leaseId: z.string().uuid().optional(),
    revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  }),
] as const;
