import { person } from "../../shared/src/processes";
import { createHash, randomUUID } from "node:crypto";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import type {
  DiffFile,
  Environment,
  ReviewFile,
  WorkspaceCheckpoint,
} from "@cadrega/contracts";

export interface GitOptions {
  input?: string | Buffer;
  env?: NodeJS.ProcessEnv;
  /** Bytes of stdout before the command fails (default 256 MB: metadata of
   * very large repositories still fits, a runaway output does not). */
  maxBuffer?: number;
  /** Bytes of stdout to keep: the process is stopped there and the result is
   * marked truncated instead of failing. */
  truncateAt?: number;
  timeout?: number;
  /** Exit codes that still carry a valid answer (diff --no-index exits 1). */
  okCodes?: number[];
  /** Pathspec magic allowed: every pathspec of the call must then carry its
   * own `:(literal)` (see `literalSpec`), since the global switch is off. */
  magicPathspecs?: boolean;
}
export interface GitOutput {
  stdout: Buffer;
  code: number;
  truncated: boolean;
}
export class GitError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
    readonly stderr: string,
  ) {
    super(message);
  }
}
/**
 * The only way this package runs Git. Pathspecs are always literal (a file
 * named `a[b].txt` never matches `ab.txt`), paths come back unquoted, no
 * optional lock is taken on the index (agents may be committing at the same
 * moment), and there is no shell: arguments are passed as they are. The
 * person's hooks never run: every command here only observes, and writing a
 * temporary index would otherwise fire post-index-change on each poll.
 */
export function gitRaw(
  cwd: string,
  args: string[],
  options: GitOptions = {},
): Promise<GitOutput> {
  if (process.env.CADREGA_CHECK_CORE === "1") {
    return Promise.reject(new GitError("Git subprocesses are unavailable in shielded checks", null, ""));
  }
  const limit = options.truncateAt ?? options.maxBuffer ?? 256 * 1024 * 1024;
  return new Promise((done, fail) => {
    const child = person.spawn(
      "git",
      [
        ...(options.magicPathspecs ? [] : ["--literal-pathspecs"]),
        "-c",
        "core.quotepath=false",
        "-c",
        "core.hooksPath=/dev/null",
        "-C",
        cwd,
        ...args,
      ],
      {
        env: {
          GIT_OPTIONAL_LOCKS: "0",
          GIT_TERMINAL_PROMPT: "0",
          ...options.env,
        },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    const chunks: Buffer[] = [];
    let size = 0,
      truncated = false,
      overflow = false,
      timedOut = false,
      stderr = "";
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, options.timeout ?? 60_000);
    child.stdout.on("data", (chunk: Buffer) => {
      if (truncated || overflow) return;
      if (size + chunk.length > limit) {
        if (options.truncateAt === undefined) overflow = true;
        else {
          chunks.push(chunk.subarray(0, limit - size));
          size = limit;
          truncated = true;
        }
        child.kill("SIGKILL");
        return;
      }
      chunks.push(chunk);
      size += chunk.length;
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 65_536) stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const stdout = Buffer.concat(chunks);
      if (truncated) return done({ stdout, code: code ?? -1, truncated });
      const command = `git ${args[0] ?? ""}`;
      if (timedOut)
        return fail(new GitError(`${command} timed out`, code, stderr));
      if (overflow)
        return fail(
          new GitError(`${command} output exceeds ${limit} bytes`, code, stderr),
        );
      if (code !== null && (options.okCodes ?? [0]).includes(code))
        return done({ stdout, code, truncated: false });
      fail(
        new GitError(
          stderr.trim() || `${command} exited with code ${code}`,
          code,
          stderr,
        ),
      );
    });
    // A command that exits before reading its input must not crash the worker.
    child.stdin.on("error", () => {});
    child.stdin.end(options.input);
  });
}
/** A pathspec matching exactly `path` (with `magicPathspecs`). */
export const literalSpec = (path: string) => `:(literal)${path}`;
/** Leaves out what lies under `path` when it is (or was) a folder: a literal
 * pathspec still matches as a directory prefix. */
export const excludeChildrenSpec = (path: string) => `:(exclude,literal)${path}/`;
/**
 * C-style quoting as Git reads it back from `--stdin-paths` and similar
 * inputs, where a line starting with a double quote is unquoted.
 */
export function cQuote(path: string) {
  let out = '"';
  for (const char of path) {
    const code = char.charCodeAt(0);
    if (char === '"' || char === "\\") out += "\\" + char;
    else if (code < 0x20 || code === 0x7f)
      out += "\\" + code.toString(8).padStart(3, "0");
    else out += char;
  }
  return out + '"';
}
export async function git(
  cwd: string,
  args: string[],
  options: GitOptions = {},
): Promise<string> {
  return (await gitRaw(cwd, args, options)).stdout.toString("utf8");
}
/** An unborn branch is valid Git state, not an unavailable workspace. */
async function readHead(cwd: string): Promise<string | null> {
  try {
    return (await git(cwd, ["rev-parse", "--verify", "HEAD"])).trim();
  } catch (error) {
    const ref = (
      await git(cwd, ["symbolic-ref", "--quiet", "HEAD"]).catch(() => "")
    ).trim();
    if (
      ref &&
      !(await git(cwd, ["for-each-ref", "--format=%(refname)", ref]))
        .trim()
        .split("\n")
        .includes(ref)
    )
      return null;
    throw error;
  }
}
export async function environment(cwd: string): Promise<Environment> {
  const worktree = await realpath(
    (await git(cwd, ["rev-parse", "--show-toplevel"])).trim(),
  );
  const commonDirectory = await realpath(
    (
      await git(worktree, [
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
      ])
    ).trim(),
  );
  const head = await readHead(worktree);
  const branch =
    (await git(worktree, ["branch", "--show-current"])).trim() || null;
  return {
    id: createHash("sha256")
      .update(commonDirectory + "\0" + worktree)
      .digest("hex")
      .slice(0, 32),
    repository: commonDirectory,
    commonDirectory,
    worktree,
    relativeCwd: relative(worktree, await realpath(cwd)),
    head,
    branch,
  };
}
const objectEnvironment = {
  GIT_AUTHOR_NAME: "Cadrega checkpoint",
  GIT_AUTHOR_EMAIL: "checkpoint@cadrega.local",
  GIT_COMMITTER_NAME: "Cadrega checkpoint",
  GIT_COMMITTER_EMAIL: "checkpoint@cadrega.local",
};
export async function snapshot(
  env: Environment,
  durable: boolean,
  filesOnly = false,
): Promise<WorkspaceCheckpoint> {
  const temporary = await mkdtemp(join(tmpdir(), "cadrega-index-"));
  const index = join(temporary, "index");
  try {
    const current = filesOnly
      ? {
          ...env,
          head: await readHead(env.worktree),
        }
      : await environment(join(env.worktree, env.relativeCwd));
    const variables = { GIT_INDEX_FILE: index };
    const paths = [
      ...new Set(
        (
          await git(env.worktree, [
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
          ])
        )
          .split("\0")
          .filter(Boolean),
      ),
    ];
    if (paths.length > 50_000)
      throw new Error(
        "Checkpoint limit: more than 50,000 files. Use a smaller worktree.",
      );
    let totalBytes = 0;
    for (let offset = 0; offset < paths.length; offset += 64) {
      const sizes = await Promise.all(
        paths.slice(offset, offset + 64).map(async (path) => {
          try {
            return (await lstat(join(env.worktree, path))).size;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
            throw error;
          }
        }),
      );
      if (sizes.some((size) => size > 128 * 1024 * 1024))
        throw new Error("Checkpoint limit: a file exceeds 128 MB.");
      totalBytes += sizes.reduce((sum, size) => sum + size, 0);
      if (totalBytes > 1024 * 1024 * 1024)
        throw new Error("Checkpoint limit: workspace content exceeds 1 GB.");
    }
    let transforms = false;
    if (paths.length) {
      const attributes = (
        await git(
          env.worktree,
          [
            "check-attr",
            "-z",
            "--stdin",
            "filter",
            "text",
            "eol",
            "working-tree-encoding",
            "ident",
          ],
          { input: paths.join("\0") + "\0" },
        )
      ).split("\0");
      for (let i = 0; i + 2 < attributes.length; i += 3) {
        if (["unspecified", "unset"].includes(attributes[i + 2]!)) continue;
        if (attributes[i + 1] === "filter")
          throw new Error(
            "Git clean/smudge filters (including LFS) are not supported by this checkpoint backend.",
          );
        transforms = true;
      }
    }
    // Fresh index deliberately avoids same-size/same-mtime racy-clean entries.
    await git(
      env.worktree,
      ["read-tree", current.head ?? "--empty"],
      { env: variables },
    );
    await git(env.worktree, ["add", "-A", "--", "."], { env: variables });
    const tree = (
      await git(env.worktree, ["write-tree"], { env: variables })
    ).trim();
    if (filesOnly)
      return {
        id: randomUUID(),
        environment: current,
        tree,
        indexTree: tree,
        head: current.head,
        capturedAt: Date.now(),
        forkable: false,
        limitations: [
          "Transient file observation; not a restorable checkpoint.",
        ],
      };
    const realIndex = (
      await git(env.worktree, [
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "index",
      ])
    ).trim();
    await rm(index, { force: true });
    try {
      await copyFile(realIndex, index);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await git(
        env.worktree,
        ["read-tree", current.head ?? "--empty"],
        { env: variables },
      );
    }
    const indexTree = (
      await git(env.worktree, ["write-tree"], { env: variables })
    ).trim();
    const entries = await git(env.worktree, ["ls-tree", "-r", tree]);
    const limitations = [
      "Ignored files are excluded; changes are observed in the workspace, not attributed to an author.",
    ];
    let forkable = true;
    if (entries.split("\n").some((line) => line.startsWith("160000"))) {
      forkable = false;
      limitations.push("Submodule contents are not checkpointed.");
    }
    const sparse = await git(env.worktree, [
      "config",
      "--get",
      "core.sparseCheckout",
    ]).catch(() => "");
    if (sparse.trim() === "true") {
      forkable = false;
      limitations.push("Sparse worktrees cannot be restored by this backend.");
    }
    const autocrlf = await git(env.worktree, [
      "config",
      "--get",
      "core.autocrlf",
    ]).catch(() => "");
    if (transforms || ["true", "input"].includes(autocrlf.trim())) {
      forkable = false;
      limitations.push(
        "Git text/encoding conversion needs a byte-preserving restoration backend.",
      );
    }
    if ((await readHead(env.worktree)) !== current.head)
      throw new Error(
        "HEAD changed while capturing the checkpoint; retry required.",
      );
    const checkpoint: WorkspaceCheckpoint = {
      id: randomUUID(),
      environment: current,
      tree,
      indexTree,
      head: current.head,
      capturedAt: Date.now(),
      forkable,
      limitations,
    };
    if (durable) {
      // Hidden refs retain objects across gc. HEAD and the user's index never move.
      for (const [name, value] of [
        ["files", tree],
        ["index", indexTree],
      ]) {
        const commit = (
          await git(
            env.worktree,
            [
              "commit-tree",
              value!,
              ...(current.head ? ["-p", current.head] : []),
              "-m",
              "Cadrega workspace checkpoint",
            ],
            { env: objectEnvironment },
          )
        ).trim();
        await git(env.worktree, [
          "update-ref",
          `refs/cadrega/checkpoints/${checkpoint.id}/${name}`,
          commit,
        ]);
      }
    }
    return checkpoint;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
/** Arguments every comparison shares: no external diff or textconv (their
 * output is not a patch we can parse), renames paired, full blob ids. */
export const DIFF_ARGS = [
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--find-renames",
  "--no-abbrev",
  "--relative",
];
const ZERO = /^0+$/;
/**
 * The one parser of `git diff --raw --numstat -z`: raw records give kind,
 * modes and blob ids, numstat records give line counts (null for binary).
 * Paths are taken verbatim from NUL-separated fields, so tabs, newlines and
 * non-ASCII names survive.
 */
export function parseDiff(output: string): ReviewFile[] {
  const tokens = output.split("\0");
  const files = new Map<string, ReviewFile>();
  const counts = new Map<string, { a: string; d: string }>();
  for (let i = 0; i < tokens.length; i++) {
    const record = tokens[i]!;
    if (!record) continue;
    if (record.startsWith(":")) {
      const [oldMode, newMode, oldId, newId, status = ""] = record
        .slice(1)
        .split(" ");
      const letter = status[0];
      let previousPath: string | undefined;
      if (letter === "R" || letter === "C") previousPath = tokens[++i];
      const path = tokens[++i];
      if (path === undefined) throw new Error("Invalid Git raw output");
      const kind: DiffFile["kind"] =
        letter === "A"
          ? "create"
          : letter === "D"
            ? "delete"
            : letter === "R"
              ? "rename"
              : letter === "T" || (letter === "M" && oldMode !== newMode)
                ? "mode"
                : letter === "C"
                  ? "create"
                  : "modify";
      files.set(path, {
        path,
        ...(previousPath !== undefined && letter === "R" ? { previousPath } : {}),
        kind,
        binary: false,
        additions: 0,
        deletions: 0,
        ...(oldId && !ZERO.test(oldId) ? { oldId } : {}),
        ...(newId && !ZERO.test(newId) ? { newId } : {}),
        ...(oldMode && !ZERO.test(oldMode) ? { oldMode } : {}),
        ...(newMode && !ZERO.test(newMode) ? { newMode } : {}),
      });
      continue;
    }
    const first = record.indexOf("\t"),
      second = record.indexOf("\t", first + 1);
    if (first < 0 || second < 0) throw new Error("Invalid Git numstat output");
    let path = record.slice(second + 1);
    // A rename: empty path field, then the old and the new path.
    if (!path) {
      i++;
      path = tokens[++i]!;
    }
    counts.set(path, { a: record.slice(0, first), d: record.slice(first + 1, second) });
  }
  for (const [path, { a, d }] of counts) {
    const file = files.get(path);
    if (!file) continue;
    file.binary = a === "-" || d === "-";
    file.additions = a === "-" ? null : Number(a);
    file.deletions = d === "-" ? null : Number(d);
  }
  return [...files.values()];
}
/** The public shape of a changed file, without blob ids and modes. */
export function plainFile({
  oldId,
  newId,
  oldMode,
  newMode,
  conflicted,
  large,
  ...file
}: ReviewFile): DiffFile {
  return file;
}
export async function diffFiles(
  cwd: string,
  before: string,
  after: string,
): Promise<DiffFile[]> {
  return parseDiff(
    await git(cwd, ["diff", ...DIFF_ARGS, "--raw", "--numstat", "-z", before, after, "--"]),
  ).map(plainFile);
}
export async function restore(
  checkpoint: WorkspaceCheckpoint,
  destination: string,
  branch: string,
  operationId: string,
) {
  if (!checkpoint.forkable) throw new Error(checkpoint.limitations.join(" "));
  const root = checkpoint.environment.worktree;
  const marker = join(
    checkpoint.environment.commonDirectory,
    "cadrega-forks",
    operationId + ".json",
  );
  await mkdir(dirname(marker), { recursive: true });
  const expected = JSON.stringify({
    destination,
    branch,
    checkpoint: checkpoint.id,
  });
  const previous = await readFile(marker, "utf8").catch(() => null);
  if (previous && previous !== expected)
    throw new Error("Fork operation identity conflict");
  if (await stat(destination).catch(() => null)) {
    if (!previous)
      throw new Error(
        "Fork destination already exists and is not owned by this operation",
      );
    const done = await readFile(marker + ".ready", "utf8").catch(() => null);
    if (done === expected)
      return join(destination, checkpoint.environment.relativeCwd);
    const present = await snapshot(await environment(destination), false);
    if (
      present.head === checkpoint.head &&
      present.tree === checkpoint.tree &&
      present.indexTree === checkpoint.indexTree &&
      present.environment.branch === branch
    ) {
      await writeFile(marker + ".ready", expected, { mode: 0o600 });
      return join(destination, checkpoint.environment.relativeCwd);
    }
    // A partial restore is ambiguous: preserve edits rather than replaying over them.
    throw new Error(
      "Fork restoration was interrupted. Destination preserved for inspection: " +
        destination,
    );
  }
  await writeFile(marker, expected, { mode: 0o600 });
  await mkdir(dirname(destination), { recursive: true });
  await git(root, [
    "-c",
    "core.hooksPath=/dev/null",
    "worktree",
    "add",
    ...(checkpoint.head === null ? ["--orphan"] : []),
    "-b",
    branch,
    destination,
    ...(checkpoint.head ? [checkpoint.head] : []),
  ]);
  await git(destination, ["read-tree", "--reset", "-u", checkpoint.tree]);
  await git(destination, ["read-tree", checkpoint.indexTree]);
  await mkdir(resolve(destination, checkpoint.environment.relativeCwd), {
    recursive: true,
  });
  await writeFile(marker + ".ready", expected, { mode: 0o600 });
  return join(destination, checkpoint.environment.relativeCwd);
}
