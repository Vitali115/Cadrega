import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as branches from "./git-branch";
import {
  bindOrchestraWorktree, prepareOrchestraWorktree, preflightOrchestraWorktree,
  reconcileOrchestraWorktrees, verifyOrchestraWorktree, type OrchestraWorktreeManifest,
} from "./orchestra-worktree";

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "core.hooksPath=/dev/null", ...args], { stdio: "pipe" }).toString().trimEnd();

async function fixture(empty = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "cadrega orch ")));
  roots.push(root);
  const repo = join(root, "parent repo");
  const worktreesRoot = join(root, "my worktrees");
  await mkdir(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "worker@example.test");
  git(repo, "config", "user.name", "Worker");
  if (!empty) {
    await mkdir(join(repo, "app one"));
    await writeFile(join(repo, "app one", "tracked"), "committed");
    await writeFile(join(repo, ".gitignore"), "private\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "base");
  }
  const id = randomUUID();
  const options = { cwd: repo, id, worktreesRoot, parentId: "parent", key: "Café · review" };
  const path = join(worktreesRoot, ".cadrega-orchestra", id + ".json");
  const record = async (): Promise<OrchestraWorktreeManifest> => JSON.parse(await readFile(path, "utf8"));
  const worktree = join(worktreesRoot, "cadrega-orch-" + id);
  const branch = "cadrega/orch-cafe-review-" + id.replaceAll("-", "").slice(0, 12);
  return { root, repo, options, worktreesRoot, path, record, worktree, branch };
}

it("starts from committed HEAD with a pristine index and cwd, ignoring all four classes of local changes", async () => {
  const { repo, options, record, worktree, branch } = await fixture();
  const cwd = join(repo, "app one");
  await writeFile(join(cwd, "tracked"), "staged");
  git(repo, "add", ".");
  await writeFile(join(cwd, "tracked"), "unstaged");
  for (const name of ["private", "untracked"]) await writeFile(join(cwd, name), "do not copy");
  const status = () => git(repo, "status", "--porcelain", "--ignored");
  const before = status();
  const created = await prepareOrchestraWorktree({ ...options, cwd });
  expect(created).toMatchObject({ cwd: join(worktree, "app one"), branch, projectCwd: cwd, worktree, baseOid: git(repo, "rev-parse", "HEAD") });
  expect(git(created.cwd, "rev-parse", "HEAD")).toBe(created.baseOid);
  expect(git(created.cwd, "status", "--porcelain", "--ignored")).toBe("");
  expect(await readFile(join(created.cwd, "tracked"), "utf8")).toBe("committed");
  for (const name of ["private", "untracked"]) await expect(lstat(join(created.cwd, name))).rejects.toMatchObject({ code: "ENOENT" });
  expect(status()).toBe(before);
  expect(git(repo, "show", ":app one/tracked")).toBe("staged");
  expect(await readFile(join(cwd, "tracked"), "utf8")).toBe("unstaged");
  expect(await record()).toMatchObject({ ...created, state: "created" });
  expect(git(repo, "branch", "--show-current")).toBe("main");
});

it("resolves a coordinator that is itself a detached worktree, re-creates a missing folder and pins the first actual base", async () => {
  const { root, repo, options } = await fixture();
  const detached = join(root, "detached checkout");
  git(repo, "worktree", "add", "-q", "--detach", detached, "HEAD");
  const cwd = join(detached, "not committed", "nested");
  await mkdir(cwd, { recursive: true });
  const first = await preflightOrchestraWorktree({ ...options, cwd });
  await writeFile(join(detached, "later"), "admitted");
  git(detached, "add", "later");
  git(detached, "commit", "-qm", "before first admission");
  const created = await prepareOrchestraWorktree({ ...options, cwd });
  expect(created.baseOid).not.toBe(first.head);
  expect(created.baseOid).toBe(git(detached, "rev-parse", "HEAD"));
  expect(created.cwd).toBe(join(created.worktree, "not committed", "nested"));
  expect((await lstat(created.cwd)).isDirectory()).toBe(true);
  git(detached, "commit", "--allow-empty", "-qm", "later");
  expect(await prepareOrchestraWorktree({ ...options, cwd, expectedHead: created.baseOid })).toEqual(created);
  await expect(prepareOrchestraWorktree({ ...options, cwd, expectedHead: first.head })).rejects.toThrow();
  expect(git(detached, "branch", "--show-current")).toBe("");
});

it("rejects empty, non-Git, bare, projectless, missing root and invalid identities before creating anything", async () => {
  const { root, options, worktreesRoot } = await fixture(true);
  const bare = join(root, "bare");
  git(root, "init", "--bare", "-q", bare);
  await expect(prepareOrchestraWorktree(options)).rejects.toThrow("commit");
  for (const cwd of [root, bare]) await expect(prepareOrchestraWorktree({ ...options, cwd })).rejects.toThrow("repository Git");
  await expect(prepareOrchestraWorktree({ ...options, projectless: true })).rejects.toThrow("progetto");
  await expect(prepareOrchestraWorktree({ ...options, worktreesRoot: "" })).rejects.toThrow("disponibile");
  await expect(prepareOrchestraWorktree({ ...options, id: "../other" })).rejects.toThrow();
  await expect(lstat(worktreesRoot)).rejects.toMatchObject({ code: "ENOENT" });
});

it("never follows an existing path, a linked checkout or a committed symlink in the cwd, and compensates an unbound failure", async () => {
  const { root, repo, worktree, options, worktreesRoot, branch, path } = await fixture();
  await symlink(repo, worktreesRoot);
  await expect(prepareOrchestraWorktree(options)).rejects.toThrow();
  await unlink(worktreesRoot);
  await mkdir(worktreesRoot);
  await symlink(repo, worktree);
  await expect(prepareOrchestraWorktree(options)).rejects.toThrow();
  expect((await lstat(worktree)).isSymbolicLink()).toBe(true);
  await unlink(worktree);
  const outside = join(root, "outside");
  await mkdir(outside);
  const component = join(repo, "unsafe");
  await symlink(outside, component);
  git(repo, "add", "unsafe");
  git(repo, "commit", "-qm", "symlink");
  await unlink(component);
  const cwd = join(component, "absent");
  await mkdir(cwd, { recursive: true });
  await expect(prepareOrchestraWorktree({ ...options, cwd })).rejects.toThrow("directory");
  for (const p of [join(outside, "absent"), worktree, path]) await expect(lstat(p)).rejects.toMatchObject({ code: "ENOENT" });
  expect(git(repo, "branch", "--list", branch)).toBe("");
});

it("serializes concurrent retries, rejects a different identity and never overwrites a colliding ref", async () => {
  const { repo, options, branch } = await fixture();
  git(repo, "branch", branch);
  const [a, b] = await Promise.all([prepareOrchestraWorktree(options), prepareOrchestraWorktree(options)]);
  expect(a).toEqual(b);
  expect(a.branch).toBe(branch + "-1");
  await expect(prepareOrchestraWorktree({ ...options, parentId: "another" })).rejects.toThrow();
  await expect(prepareOrchestraWorktree({ ...options, key: "another" })).rejects.toThrow();
  await reconcileOrchestraWorktrees(options.worktreesRoot, () => "unused");
  expect(git(repo, "rev-parse", branch)).toBe(a.baseOid);
  expect(git(repo, "branch", "--list", a.branch)).toBe("");
  const input = Array.from({ length: 20 }, (_, i) => "create refs/heads/" + branch + "-" + (i + 1) + " " + a.baseOid + "\n").join("");
  execFileSync("git", ["-C", repo, "update-ref", "--stdin"], { input });
  await expect(prepareOrchestraWorktree(options)).rejects.toThrow("Nessun nome");
});

it("recovers a crash with a prepared manifest immediately before worktree add, without touching unrelated worktrees", async () => {
  const { options, worktree, worktreesRoot, record, repo, branch } = await fixture();
  const initial = git(repo, "worktree", "list", "--porcelain");
  vi.spyOn(branches, "createChatWorktree").mockImplementationOnce(async input => {
    await input.operation!.beforeAdd({ cwd: worktree, worktree, projectCwd: repo, branch });
    throw new Error("crash");
  });
  await expect(prepareOrchestraWorktree(options)).rejects.toThrow("crash");
  expect((await record()).state).toBe("prepared");
  expect(await reconcileOrchestraWorktrees(worktreesRoot, () => "unused")).toEqual([{ id: options.id, state: "removed" }]);
  expect(git(repo, "worktree", "list", "--porcelain")).toBe(initial);
  await expect(lstat(worktree)).rejects.toMatchObject({ code: "ENOENT" });
});

it("recognizes a registered checkout after add before created and cleans a verified unused checkout before DB commit", async () => {
  const { options, worktreesRoot, repo, record, path } = await fixture();
  const created = await prepareOrchestraWorktree(options);
  await writeFile(path, JSON.stringify({ ...await record(), state: "prepared" }));
  expect(await prepareOrchestraWorktree(options)).toEqual(created);
  expect((await record()).state).toBe("created");
  expect(await reconcileOrchestraWorktrees(worktreesRoot, () => "unused", options.id)).toEqual([{ id: options.id, state: "removed" }]);
  expect(git(repo, "branch", "--list", created.branch)).toBe("");
  expect(await reconcileOrchestraWorktrees(worktreesRoot, () => "unused")).toEqual([]);
});

it("confirms successful binding explicitly, keeps clean bound work and rejects a different nested checkout", async () => {
  const { options, repo, worktreesRoot, record } = await fixture();
  const created = await prepareOrchestraWorktree({ ...options, cwd: join(repo, "app one") });
  await bindOrchestraWorktree(worktreesRoot, options.id, created.operationId);
  expect((await record()).state).toBe("bound");
  expect((await reconcileOrchestraWorktrees(worktreesRoot, () => "unused"))[0]?.state).toBe("bound");
  git(created.cwd, "init", "-q");
  await expect(verifyOrchestraWorktree(created)).rejects.toThrow();
  expect((await lstat(created.cwd)).isDirectory()).toBe(true);
});

it("recovers the flushed DB binding before admission, protects later commits and refuses to recreate a missing cwd", async () => {
  const { options, worktreesRoot, record } = await fixture();
  const opts = { ...options, cwd: join(options.cwd, "app one") };
  const created = await prepareOrchestraWorktree(opts);
  await expect(bindOrchestraWorktree(worktreesRoot, options.id, randomUUID())).rejects.toThrow();
  const persisted = new Map<string, typeof created>([[options.id, created]]);
  expect(await reconcileOrchestraWorktrees(worktreesRoot, m =>
    persisted.get(m.id)?.operationId === m.operationId ? "bound" : "unused")).toEqual([{ id: options.id, state: "bound" }]);
  expect((await record()).state).toBe("bound");
  await bindOrchestraWorktree(worktreesRoot, options.id, created.operationId);
  git(created.cwd, "commit", "--allow-empty", "-qm", "child work");
  await verifyOrchestraWorktree(created);
  expect(await prepareOrchestraWorktree(opts)).toEqual(created);
  expect((await reconcileOrchestraWorktrees(worktreesRoot, () => "unused"))[0]?.state).toBe("bound");
  await rename(created.cwd, created.cwd + "-moved");
  await expect(verifyOrchestraWorktree(created)).rejects.toThrow();
  await expect(prepareOrchestraWorktree(opts)).rejects.toThrow();
  await expect(lstat(created.cwd)).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["ignored", "untracked", "empty-dir", "staged", "unstaged", "committed", "switched", "assumed", "locked"])(
  "preserves %s work even when no chat was associated", async kind => {
    const { options, worktreesRoot, repo } = await fixture();
    const { cwd, branch } = await prepareOrchestraWorktree(options);
    if (kind === "committed") git(cwd, "commit", "--allow-empty", "-qm", "new");
    else if (kind === "switched") git(cwd, "switch", "-qc", "different");
    else if (kind === "locked") git(repo, "worktree", "lock", cwd);
    else if (kind === "empty-dir") await mkdir(join(cwd, "app one", "untracked"));
    else if (kind === "ignored" || kind === "untracked") await writeFile(join(cwd, kind === "ignored" ? "private" : "other"), "mine");
    else {
      if (kind === "assumed") git(cwd, "update-index", "--assume-unchanged", "app one/tracked");
      await writeFile(join(cwd, "app one", "tracked"), "changed");
      if (kind === "staged") git(cwd, "add", ".");
    }
    expect((await reconcileOrchestraWorktrees(worktreesRoot, () => "unused"))[0]?.state).toBe("preserved");
    expect((await lstat(cwd)).isDirectory()).toBe(true);
    expect(git(repo, "branch", "--list", branch)).toContain(branch);
  },
);

it("rechecks the filesystem after the final usage lookup and keeps an ignored file added during recovery", async () => {
  const { options, worktreesRoot } = await fixture();
  const created = await prepareOrchestraWorktree(options);
  let reads = 0;
  const result = await reconcileOrchestraWorktrees(worktreesRoot, async () => {
    if (++reads === 2) await writeFile(join(created.cwd, "private"), "important");
    return "unused" as const;
  });
  expect(result[0]?.state).toBe("preserved");
  expect(await readFile(join(created.cwd, "private"), "utf8")).toBe("important");
});

it("preserves uncertain usage, a late durable claim and a replaced directory even with matching branch/HEAD", async () => {
  const { options, worktreesRoot, worktree, record } = await fixture();
  const created = await prepareOrchestraWorktree(options);
  for (const usage of ["unknown", "in-use"] as const)
    expect((await reconcileOrchestraWorktrees(worktreesRoot, () => usage))[0]?.state).toBe("preserved");
  let reads = 0;
  expect((await reconcileOrchestraWorktrees(worktreesRoot, () => ++reads === 1 ? "unused" : "bound"))[0]?.state).toBe("preserved");
  expect((await record()).state).toBe("bound");
  await rename(worktree, worktree + "-original");
  await mkdir(worktree);
  await writeFile(join(worktree, "mine"), "keep");
  expect((await reconcileOrchestraWorktrees(worktreesRoot, () => "unused"))[0]?.state).toBe("preserved");
  await expect(verifyOrchestraWorktree(created)).rejects.toThrow();
  expect(await readFile(join(worktree, "mine"), "utf8")).toBe("keep");
});
