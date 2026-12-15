import { person } from "../../shared/src/processes";
import type { GitBranches } from "@cadrega/contracts";
import { t } from "@cadrega/i18n";
import { chatFolderName } from "./chat-workspace";
import { lstat, mkdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

/** Fixed arguments, no shell: the folder and the branch name are the only input. */
function git(cwd: string, args: string[], options: { unattended?: boolean; timeout?: number } = {}) {
  return new Promise<{ ok: boolean; stdout: string; stderr: string }>((done) =>
    person.execFile(
      "git",
      ["-C", cwd, ...(options.unattended ? ["-c", "core.hooksPath=/dev/null"] : []), ...args],
      // The person's git, in the person's project: their environment (processes.ts `person`).
      {
        timeout: options.timeout ?? 15_000,
        maxBuffer: 1_000_000,
        ...(options.unattended ? { env: {
          GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0",
          GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_COMMON_DIR: undefined, GIT_INDEX_FILE: undefined,
        } } : {}),
      },
      (error, stdout, stderr) =>
        done({ ok: !error, stdout: String(stdout), stderr: String(stderr) }),
    ),
  );
}

/** The branches of the repository at cwd, the current one first; null outside one. */
export async function listBranches(cwd: string): Promise<GitBranches | null> {
  const shown = await git(cwd, ["branch", "--show-current"]);
  if (!shown.ok) return null;
  const current = shown.stdout.trim();
  const [listed, status] = await Promise.all([
    git(cwd, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads"]),
    git(cwd, ["status", "--porcelain", "--untracked-files=normal"], { unattended: true, timeout: 1_500 }).catch(() => null),
  ]);
  const dirtyFiles = status?.ok ? status.stdout.split("\n").filter(Boolean).length : 0;
  const branches = listed.stdout.split("\n").filter(Boolean).slice(0, 200);
  return {
    current: current || "HEAD",
    ...(dirtyFiles ? { dirtyFiles } : {}),
    branches: [
      ...(current ? [current] : []),
      ...branches.filter((name) => name !== current),
    ],
  };
}

/**
 * Git's own words without its "fatal:" or "error:": the first line, the files
 * it lists under it (a refused switch names what would be overwritten), and
 * its advice. Without the files the message would end on a colon.
 */
const reason = (stderr: string, fallback: string) => {
  const [first, ...rest] = stderr
    .split("\n")
    .filter((line) => line.trim() && line.trim() !== "Aborting");
  if (!first) return fallback;
  const files = rest.filter((line) => /^\s/.test(line)).map((line) => line.trim()),
    listed =
      files.length > 5 ? [...files.slice(0, 5), `e altri ${files.length - 5}`] : files,
    advice = rest
      .find((line) => !/^\s/.test(line))
      ?.replace(/^(fatal|error|hint):\s*/, "")
      .trim();
  const head = first.replace(/^(fatal|error):\s*/, "").trim();
  return [listed.length ? `${head} ${listed.join(", ")}.` : head, advice]
    .filter(Boolean)
    .join(" ");
};

/**
 * The branch menu of a new chat: switch to a local branch, or create one from
 * where the repository is and switch to it. Never forced: Git keeps the changes
 * in the working tree, or refuses when switching would overwrite them.
 */
export async function checkoutBranch(
  cwd: string,
  branch: string,
  create: boolean,
): Promise<GitBranches> {
  const name = branch.trim();
  const valid =
    !name.startsWith("-") &&
    (await git(cwd, ["check-ref-format", "--branch", name])).ok;
  if (!valid) throw new Error(t("core.git.invalidBranch", { name }));
  const exists = (
    await git(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${name}`])
  ).ok;
  if (create && exists) throw new Error(t("core.git.branchExists", { name }));
  if (!create && !exists) throw new Error(t("core.git.branchMissing", { name }));
  const switched = await git(
    cwd,
    create ? ["switch", "-c", name] : ["switch", "--no-guess", name],
  );
  if (!switched.ok)
    throw new Error(
      reason(switched.stderr, create ? t("core.git.didNotCreateBranch") : t("core.git.didNotSwitch")),
    );
  const branches = await listBranches(cwd);
  if (!branches) throw new Error(t("core.git.notARepository"));
  return branches;
}

/** Internal argv-only Git runner shared by creation and recovery. Keep NUL-delimited output intact. */
export async function worktreeGit(cwd: string, ...args: string[]) {
  const result = await git(cwd, args, { unattended: true });
  if (!result.ok) throw new Error(reason(result.stderr, t("core.git.worktreeIncomplete")));
  return result.stdout;
}

export async function worktreeSource(cwd: string) {
  const projectCwd = await realpath(cwd);
  const root = await git(projectCwd, ["rev-parse", "--show-toplevel"], { unattended: true });
  if (!root.ok) throw new Error(t("core.git.chooseRepository"));
  const top = await realpath(root.stdout.replace(/\r?\n$/, ""));
  const relativeCwd = relative(top, projectCwd);
  if (relativeCwd === ".." || relativeCwd.startsWith(".." + sep) || isAbsolute(relativeCwd))
    throw new Error(t("core.git.outsideRepository"));
  return { top, projectCwd, relativeCwd };
}

export async function worktreeCommit(top: string, pinned?: string) {
  if (pinned !== undefined && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(pinned))
    throw new Error(t("core.git.invalidOid"));
  const ref = (pinned ?? "HEAD") + "^{commit}";
  const head = await git(top, ["rev-parse", "--verify", ref], { unattended: true });
  const oid = head.stdout.trim();
  if (!head.ok || !oid || (pinned && oid !== pinned)) throw new Error(t("core.git.commitUnavailable"));
  return oid;
}

/** Never follow a symlink from a different branch outside the new checkout. */
export async function worktreeSubfolder(worktree: string, relativeCwd: string, create: boolean) {
  if (isAbsolute(relativeCwd) || relativeCwd.split(sep).includes(".."))
    throw new Error(t("core.git.outsideWorktree"));
  let cwd = worktree;
  for (const part of ["", ...relativeCwd.split(sep).filter(Boolean)]) {
    cwd = join(cwd, part);
    const entry = await lstat(cwd).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT" || !part || !create) throw error;
    });
    if (!entry) await mkdir(cwd);
    else if (!entry.isDirectory()) throw new Error(t("core.git.notADirectory"));
  }
  return cwd;
}

interface ChatWorktree {
  cwd: string;
  worktree: string;
  branch: string;
  projectCwd: string;
}

/** A new chat gets a clean checkout. Never switch or copy changes from the source. */
export async function createChatWorktree(options: {
  cwd: string;
  worktreesRoot: string;
  baseBranch?: string;
  nameHint?: string;
  id: string;
  requireCommit?: boolean;
  /** Internal only. The owner journals the exclusive reservation and compensates a failed checkout. */
  operation?: {
    branch: string;
    baseOid: string;
    beforeAdd: (place: ChatWorktree) => Promise<void>;
    afterAdd: (place: ChatWorktree) => Promise<void>;
    compensate: () => Promise<void>;
  };
}): Promise<ChatWorktree> {
  const { worktreesRoot, baseBranch, nameHint, id, operation } = options;
  const { top, projectCwd, relativeCwd } = await worktreeSource(options.cwd);
  const run = (...args: string[]) => git(top, args, { unattended: true });
  const exists = async (name: string) => (await run("show-ref", "--verify", "--quiet", `refs/heads/${name}`)).ok;

  let start: string | undefined;
  if (operation || options.requireCommit) {
    if (baseBranch !== undefined) throw new Error(t("core.git.noBaseBranch"));
    start = await worktreeCommit(top, operation?.baseOid);
  } else if (baseBranch !== undefined) {
    if (baseBranch.startsWith("-") || baseBranch.includes("\0") || !(await run("check-ref-format", "--branch", baseBranch)).ok)
      throw new Error(t("core.git.invalidBranch", { name: baseBranch }));
    if (!(await exists(baseBranch))) throw new Error(t("core.git.branchMissing", { name: baseBranch }));
    start = `refs/heads/${baseBranch}`;
  } else {
    const head = await run("rev-parse", "--verify", "--quiet", "HEAD");
    if (head.ok) start = head.stdout.trim();
    else if (!(await run("symbolic-ref", "--quiet", "HEAD")).ok)
      throw new Error(t("core.git.couldNotReadHead"));
  }

  let branch: string;
  let worktree: string;
  if (operation) {
    branch = operation.branch;
    if (!/^[a-f0-9-]{36}$/.test(id) || !branch.startsWith("cadrega/orch-") ||
        !(await run("check-ref-format", "--branch", branch)).ok)
      throw new Error(t("core.git.invalidIdentity"));
    worktree = join(worktreesRoot, "cadrega-orch-" + id);
  } else {
    const shortId = id.slice(0, 8);
    const hint = chatFolderName(nameHint ?? "").slice(0, 48).replace(/-+$/, "");
    const slug = !hint || hint === "nuova-chat" ? `worktree-${shortId}` : hint;
    const base = `cadrega/${slug}`;
    // Before the first commit an orphan branch is checked out but has no ref yet.
    const occupied = start ? undefined : new Set((await run("worktree", "list", "--porcelain", "-z")).stdout.split("\0"));
    branch = `${base}-${shortId}`;
    for (let n = 1; n <= 20; n++) {
      const candidate = n === 1 ? base : `${base}-${n}`;
      if (occupied?.has(`branch refs/heads/${candidate}`) || await exists(candidate)) continue;
      branch = candidate;
      break;
    }
    const repoSlug = chatFolderName(basename(top)).slice(0, 28) || "repo";
    worktree = join(worktreesRoot, `cadrega-${repoSlug}-${slug.slice(0, 32)}-${shortId}`);
  }
  const place = { cwd: join(worktree, relativeCwd), worktree, branch, projectCwd };
  await mkdir(worktreesRoot, { recursive: true });
  await operation?.beforeAdd(place);
  const added = await run("worktree", "add", ...(start ? [] : ["--orphan"]), "-b", branch, worktree, ...(start ? [start] : []));
  if (!added.ok) throw new Error(reason(added.stderr, t("core.git.didNotCreateWorktree")));
  try {
    await worktreeSubfolder(worktree, relativeCwd, true);
    await operation?.afterAdd(place);
    return place;
  } catch (error) {
    await operation?.compensate();
    throw error;
  }
}

/** Where a repository is never made: the disk's top, the home folder itself, the system's folders, Library, and hidden folders (~/.ssh, a data folder). */
const SYSTEM_TOPS = ["/System", "/Library", "/Applications", "/usr", "/bin", "/sbin", "/etc", "/dev", "/cores", "/opt/homebrew"];
export function refusesRepository(real: string, home = homedir()) {
  if (real === sep || real === resolve(home)) return true;
  if (SYSTEM_TOPS.some((top) => real === top || real.startsWith(top + sep))) return true;
  const fromHome = relative(home, real);
  if (fromHome && !fromHome.startsWith("..") && !isAbsolute(fromHome) && fromHome.split(sep)[0] === "Library") return true;
  return real.split(sep).some((segment) => segment.startsWith("."));
}

/**
 * «Inizializza Git» for a folder that is not a repository: `git init` there, with the person's own
 * defaults (initial branch, templates). Refused when the folder is missing, is one where a repository
 * would swallow too much or reach what is private (`refusesRepository`), or is already inside a
 * repository: nothing is ever made inside another one or over it.
 */
export async function initRepository(cwd: string, home = homedir()): Promise<GitBranches> {
  const real = await realpath(resolve(cwd)).catch(() => undefined);
  if (!real || !(await stat(real).catch(() => undefined))?.isDirectory()) throw new Error(t("core.git.folderMissing"));
  if (refusesRepository(real, await realpath(home).catch(() => resolve(home)))) throw new Error(t("core.git.refusedHere"));
  const inside = await git(real, ["rev-parse", "--git-dir"]);
  if (inside.ok) throw new Error(t("core.git.alreadyRepository"));
  // Any other refusal (a repository of another user, Git missing) is not "no repository here".
  if (!/not a git repository/i.test(inside.stderr)) throw new Error(reason(inside.stderr, t("core.git.couldNotReadFolder")));
  const made = await git(real, ["init", "--quiet"]);
  if (!made.ok) throw new Error(reason(made.stderr, t("core.git.didNotCreateRepository")));
  const branches = await listBranches(real);
  if (!branches) throw new Error(t("core.git.didNotCreateRepository"));
  return branches;
}
