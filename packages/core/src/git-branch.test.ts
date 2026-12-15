import { afterEach, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkoutBranch, createChatWorktree, initRepository, listBranches, refusesRepository } from "./git-branch";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function repo() {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-branch-"));
  dirs.push(dir);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { stdio: "pipe" }).toString();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.test");
  git("config", "user.name", "T");
  await writeFile(join(dir, "a.txt"), "one\n");
  git("add", ".");
  git("commit", "-qm", "first");
  git("branch", "codex/other");
  return { dir, git };
}

it("lists the branches with the current one first, and null outside a repository", async () => {
  const { dir } = await repo();
  expect(await listBranches(dir)).toEqual({ current: "main", branches: ["main", "codex/other"] });
  const plain = await mkdtemp(join(tmpdir(), "cadrega-branch-plain-"));
  dirs.push(plain);
  expect(await listBranches(plain)).toBeNull();
});

it("switches to a branch and creates one, keeping the changes in the working tree", async () => {
  const { dir, git } = await repo();
  await writeFile(join(dir, "a.txt"), "one\nchanged\n");
  const switched = await checkoutBranch(dir, "codex/other", false);
  expect(switched.current).toBe("codex/other");
  expect(await readFile(join(dir, "a.txt"), "utf8")).toBe("one\nchanged\n");
  const created = await checkoutBranch(dir, "codex/nuovo", true);
  expect(created.current).toBe("codex/nuovo");
  expect(created.branches).toContain("codex/other");
  expect(git("rev-parse", "codex/nuovo")).toBe(git("rev-parse", "main"));
});

it("refuses bad names, missing branches, existing ones and work it would lose", async () => {
  const { dir, git } = await repo();
  await expect(checkoutBranch(dir, "codex/", true)).rejects.toThrow("non è un nome di ramo valido");
  await expect(checkoutBranch(dir, "-f", true)).rejects.toThrow("non è un nome di ramo valido");
  await expect(checkoutBranch(dir, "a..b", true)).rejects.toThrow("non è un nome di ramo valido");
  await expect(checkoutBranch(dir, "missing", false)).rejects.toThrow("non esiste");
  await expect(checkoutBranch(dir, "codex/other", true)).rejects.toThrow("esiste già");
  // A change that the other branch would overwrite: Git refuses and nothing moves.
  git("switch", "-q", "codex/other");
  await writeFile(join(dir, "a.txt"), "other\n");
  git("commit", "-qam", "other");
  git("switch", "-q", "main");
  await writeFile(join(dir, "a.txt"), "local\n");
  // The refusal names the file, not just Git's first line ending on a colon.
  await expect(checkoutBranch(dir, "codex/other", false)).rejects.toThrow(
    /(overwritten|sovrascritt)[^]*a\.txt/,
  );
  expect((await listBranches(dir))?.current).toBe("main");
  expect(await readFile(join(dir, "a.txt"), "utf8")).toBe("local\n");
});

it("counts modified and untracked status rows without counting staged changes twice", async () => {
  const { dir, git } = await repo();
  await writeFile(join(dir, "a.txt"), "staged");
  git("add", "a.txt");
  await writeFile(join(dir, "a.txt"), "modified");
  await writeFile(join(dir, "new.txt"), "new");
  expect(await listBranches(dir)).toMatchObject({ current: "main", dirtyFiles: 2 });
  await writeFile(join(dir, ".git", "index"), "broken");
  expect(await listBranches(dir)).toEqual({ current: "main", branches: ["main", "codex/other"] });
});

it("creates a branded clean checkout from HEAD in the same monorepo subfolder", async () => {
  const { dir, git } = await repo();
  const cwd = join(dir, "apps", "web");
  await mkdir(cwd, { recursive: true });
  await writeFile(join(cwd, "main.txt"), "committed");
  git("add", ".");
  git("commit", "-qm", "monorepo");
  await writeFile(join(cwd, "main.txt"), "pending");
  const worktreesRoot = join(await plainFolder(), "worktrees");
  const created = await createChatWorktree({ cwd, worktreesRoot, id: "12345678-extra", nameHint: "Fix Lögin Modal!" });
  expect(created.branch).toBe("cadrega/fix-login-modal");
  expect(created.worktree).toMatch(/\/worktrees\/cadrega-cadrega-branch-.*-fix-login-modal-12345678$/);
  expect(created.cwd).toBe(join(created.worktree, "apps", "web"));
  expect(created.projectCwd).toBe(await realpath(cwd));
  expect(await readFile(join(created.cwd, "main.txt"), "utf8")).toBe("committed");
  expect(await readFile(join(cwd, "main.txt"), "utf8")).toBe("pending");
  expect(git("branch", "--show-current").trim()).toBe("main");
});

it("starts from the requested local branch and suffixes existing Cadrega names", async () => {
  const { dir: cwd, git } = await repo();
  await writeFile(join(cwd, "a.txt"), "two");
  git("commit", "-qam", "second");
  git("branch", "cadrega/change");
  git("branch", "cadrega/change-2");
  const created = await createChatWorktree({ cwd, worktreesRoot: await plainFolder(), id: "abcdefgh", nameHint: "Change", baseBranch: "codex/other" });
  expect(created.branch).toBe("cadrega/change-3");
  expect(created.cwd).toBe(created.worktree);
  expect(await readFile(join(created.cwd, "a.txt"), "utf8")).toBe("one\n");
  expect(git("rev-parse", created.branch)).toBe(git("rev-parse", "codex/other"));
  expect(git("branch", "--show-current").trim()).toBe("main");
});

it("falls back to the short chat id after twenty occupied branch names", async () => {
  const { dir: cwd, git } = await repo();
  const head = git("rev-parse", "HEAD").trim();
  const refs = Array.from({ length: 20 }, (_, i) => `create refs/heads/cadrega/topic${i ? "-" + (i + 1) : ""} ${head}\n`);
  execFileSync("git", ["-C", cwd, "update-ref", "--stdin"], { input: refs.join("") });
  const result = await createChatWorktree({ cwd, worktreesRoot: await plainFolder(), id: "abcdef01-extra", nameHint: "Topic" });
  expect(result.branch).toBe("cadrega/topic-abcdef01");
});

it("allows callers to require a commit without changing UI orphan defaults", async () => {
  const cwd = await plainFolder();
  await initRepository(cwd);
  const options = { cwd, id: "98765432", worktreesRoot: join(await plainFolder(), "trees"), requireCommit: true };
  await expect(createChatWorktree(options)).rejects.toThrow("commit");
  await expect(stat(options.worktreesRoot)).rejects.toMatchObject({ code: "ENOENT" });
  const { dir, git } = await repo();
  const created = await createChatWorktree({ ...options, cwd: dir });
  expect(git("rev-parse", created.branch)).toBe(git("rev-parse", "HEAD"));
});

it("creates an orphan worktree even for an empty project subdirectory and an empty hint", async () => {
  const dir = await plainFolder();
  await initRepository(dir);
  const cwd = join(dir, "src");
  await mkdir(cwd);
  const created = await createChatWorktree({ cwd, worktreesRoot: await plainFolder(), id: "12345678-extra" });
  expect(created.branch).toBe("cadrega/worktree-12345678");
  expect(created.cwd).toBe(join(created.worktree, "src"));
  expect(await listBranches(created.cwd)).toMatchObject({ current: created.branch });
  const next = await createChatWorktree({ cwd, worktreesRoot: await plainFolder(), id: "abcdef01", nameHint: "Worktree 12345678" });
  expect(next.branch).toBe("cadrega/worktree-12345678-2");
});

it("rejects non-repositories, options, malformed and non-local branch names before creating a checkout", async () => {
  const worktreesRoot = join(await plainFolder(), "worktrees");
  const options = { cwd: await plainFolder(), worktreesRoot, id: "abcdefgh" };
  await expect(createChatWorktree(options)).rejects.toThrow("repository Git");
  const { dir: cwd } = await repo();
  for (const baseBranch of ["-f", "a..b", "HEAD~", "missing", "refs/heads/main"]) {
    await expect(createChatWorktree({ ...options, cwd, baseBranch })).rejects.toThrow(/non è un nome|non esiste/);
  }
  await expect(stat(worktreesRoot)).rejects.toMatchObject({ code: "ENOENT" });
});

async function plainFolder() {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-init-"));
  dirs.push(dir);
  return dir;
}

it("makes a repository in a folder that is in none, with its files untouched", async () => {
  const dir = await plainFolder();
  await writeFile(join(dir, "notes.txt"), "kept\n");
  const made = await initRepository(dir);
  expect(made.current).toMatch(/\S/);
  expect(made.branches).toEqual([made.current]);
  expect((await stat(join(dir, ".git"))).isDirectory()).toBe(true);
  expect(await readFile(join(dir, "notes.txt"), "utf8")).toBe("kept\n");
  // Nothing committed: the person's files stay untracked.
  expect(execFileSync("git", ["-C", dir, "status", "--porcelain"]).toString()).toBe("?? notes.txt\n");
});

it("refuses a folder already inside a repository, its own or one above, and changes nothing", async () => {
  const { dir, git } = await repo();
  const before = git("rev-parse", "--git-dir");
  await expect(initRepository(dir)).rejects.toThrow("già in un repository Git");
  await mkdir(join(dir, "sub"));
  await expect(initRepository(join(dir, "sub"))).rejects.toThrow("già in un repository Git");
  await expect(stat(join(dir, "sub", ".git"))).rejects.toThrow();
  expect(git("rev-parse", "--git-dir")).toBe(before);
});

it("refuses a folder that is not there, a file, and the places a repository must never take", async () => {
  const dir = await plainFolder();
  await expect(initRepository(join(dir, "missing"))).rejects.toThrow("non esiste");
  await writeFile(join(dir, "file.txt"), "x\n");
  await expect(initRepository(join(dir, "file.txt"))).rejects.toThrow("non esiste");
  // A home of its own: the home itself, its hidden folders (~/.ssh) and its Library.
  const home = join(dir, "home");
  for (const folder of [join(home, ".ssh"), join(home, "Library", "Mail"), join(home, "project")]) await mkdir(folder, { recursive: true });
  for (const folder of [home, join(home, ".ssh"), join(home, "Library", "Mail")]) {
    await expect(initRepository(folder, home), folder).rejects.toThrow("non si crea un repository");
    await expect(stat(join(folder, ".git"))).rejects.toThrow();
  }
  await expect(initRepository(join(home, "project"), home)).resolves.toMatchObject({ branches: [expect.any(String)] });
  for (const path of ["/", "/System/Library", "/usr/local/x", "/etc"]) expect(refusesRepository(path, "/Users/x"), path).toBe(true);
  for (const path of ["/Users/x/Documents/app", "/Volumes/Work/app"]) expect(refusesRepository(path, "/Users/x"), path).toBe(false);
});
