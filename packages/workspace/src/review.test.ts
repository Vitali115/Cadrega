import { afterEach, expect, it } from "vitest";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { environment, git, snapshot } from "./git";
import {
  Review,
  cutAtHunk,
  MAX_BASES,
  MAX_UNTRACKED_FILE_BYTES,
  MAX_UNTRACKED_FILES,
  PATCH_CAP,
} from "./review";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((p) => rm(p, { recursive: true, force: true })),
  );
});
async function scratch(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  directories.push(root);
  return root;
}
async function repo(root?: string) {
  const cwd = join(root ?? (await scratch("cadrega-review-")), "repo");
  await mkdir(cwd, { recursive: true });
  await git(cwd, ["init", "-q", "-b", "main"]);
  await git(cwd, ["config", "user.name", "Test"]);
  await git(cwd, ["config", "user.email", "test@example.invalid"]);
  await writeFile(join(cwd, "file.txt"), "one\ntwo\nthree\n");
  await writeFile(join(cwd, "moved.txt"), "a\nb\nc\nd\ne\nf\ng\nh\n");
  await writeFile(join(cwd, "gone.txt"), "bye\n");
  await git(cwd, ["add", "."]);
  await git(cwd, ["commit", "-q", "-m", "initial"]);
  return cwd;
}
const paths = (files: { path: string }[]) => files.map((f) => f.path);

it("separates uncommitted, staged and unstaged changes, untracked files and renames included", async () => {
  const cwd = await repo();
  const review = new Review();
  await writeFile(join(cwd, "file.txt"), "one\nTWO\nthree\n");
  await git(cwd, ["add", "file.txt"]);
  await writeFile(join(cwd, "file.txt"), "one\nTWO\nthree\nfour\n");
  await rename(join(cwd, "moved.txt"), join(cwd, "renamed.txt"));
  await unlink(join(cwd, "gone.txt"));
  await writeFile(join(cwd, "new.txt"), "new\nlines\n");
  const indexBefore = await readFile(join(cwd, ".git/index"));
  const indexTime = (await stat(join(cwd, ".git/index"))).mtimeMs;

  const uncommitted = await review.summary({ kind: "uncommitted", cwd });
  expect(uncommitted.to).toBe("WORKTREE");
  expect(uncommitted.files).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ path: "file.txt", kind: "modify", additions: 2, deletions: 1 }),
      expect.objectContaining({ path: "gone.txt", kind: "delete", deletions: 1 }),
      expect.objectContaining({ path: "new.txt", kind: "create", additions: 2 }),
      expect.objectContaining({
        path: "renamed.txt",
        previousPath: "moved.txt",
        kind: "rename",
        additions: 0,
        deletions: 0,
      }),
    ]),
  );
  expect(uncommitted).toMatchObject({ additions: 4, deletions: 2, branch: "main" });
  // Working-tree blob ids are real ids, the ones Git would store.
  const file = uncommitted.files.find((f) => f.path === "file.txt")!;
  expect(file.newId).toBe(
    (await git(cwd, ["hash-object", "file.txt"])).trim(),
  );

  const staged = await review.summary({ kind: "staged", cwd });
  expect(staged.to).toBe("INDEX");
  expect(staged.files).toEqual([
    expect.objectContaining({ path: "file.txt", additions: 1, deletions: 1 }),
  ]);
  const unstaged = await review.summary({ kind: "unstaged", cwd });
  expect(unstaged.from).toBe("INDEX");
  expect(paths(unstaged.files).sort()).toEqual(
    ["file.txt", "gone.txt", "new.txt", "renamed.txt"].sort(),
  );
  expect(unstaged.files.find((f) => f.path === "file.txt")).toMatchObject({
    additions: 1,
    deletions: 0,
  });

  // The person's index is never written, not even its timestamp.
  expect(await readFile(join(cwd, ".git/index"))).toEqual(indexBefore);
  expect((await stat(join(cwd, ".git/index"))).mtimeMs).toBe(indexTime);
  expect(await git(cwd, ["status", "--porcelain"])).toContain("?? new.txt");

  // A rename's patch pairs both paths instead of showing a whole new file.
  const patch = await review.patch(
    { kind: "uncommitted", cwd },
    uncommitted.key,
    "renamed.txt",
    "moved.txt",
  );
  expect(patch.text).toContain("rename from moved.txt");
  expect(patch.text).toContain("rename to renamed.txt");
  expect(patch.text).not.toContain("+a\n");
  const added = await review.patch({ kind: "uncommitted", cwd }, uncommitted.key, "new.txt");
  expect(added.text).toContain("new file mode");
  expect(added.text).toContain("+lines");
  expect(added.newId).toBe(uncommitted.files.find((f) => f.path === "new.txt")!.newId);
});

it("gives the working tree a key that follows its content, even with equal line counts", async () => {
  const cwd = await repo();
  const review = new Review();
  await writeFile(join(cwd, "file.txt"), "one\nX\nthree\n");
  const first = await review.summary({ kind: "uncommitted", cwd });
  await writeFile(join(cwd, "file.txt"), "one\nY\nthree\n");
  const second = await review.summary({ kind: "uncommitted", cwd });
  expect(first.files[0]).toMatchObject({ additions: 1, deletions: 1 });
  expect(second.files[0]).toMatchObject({ additions: 1, deletions: 1 });
  expect(second.key).not.toBe(first.key);
  await writeFile(join(cwd, "file.txt"), "one\nX\nthree\n");
  expect((await review.summary({ kind: "uncommitted", cwd })).key).toBe(first.key);
});

it("compares a branch from its merge-base with the upstream, local work included", async () => {
  const root = await scratch("cadrega-branch-");
  const cwd = await repo(root);
  const remote = join(root, "remote.git");
  await git(root, ["init", "-q", "--bare", "-b", "main", remote]);
  await git(cwd, ["remote", "add", "origin", remote]);
  await git(cwd, ["push", "-q", "-u", "origin", "main"]);
  await git(cwd, ["remote", "set-head", "origin", "main"]);
  await git(cwd, ["switch", "-q", "-c", "feature"]);
  await writeFile(join(cwd, "feature.txt"), "committed\n");
  await git(cwd, ["add", "."]);
  await git(cwd, ["commit", "-q", "-m", "feature"]);
  await writeFile(join(cwd, "local.txt"), "not committed\n");
  const review = new Review();
  const bases = await review.bases(cwd);
  expect(bases).toMatchObject({
    branch: "feature",
    upstream: null,
    defaultBase: "origin/main",
  });
  expect(bases.local).toEqual(expect.arrayContaining(["main", "feature"]));
  expect(bases.remote).toEqual(["origin/main"]);
  const branch = await review.summary({ kind: "branch", cwd });
  expect(branch).toMatchObject({ base: "origin/main", to: "WORKTREE" });
  expect(paths(branch.files)).toEqual(["feature.txt", "local.txt"]);
  expect(branch.mergeBase).toBe((await git(cwd, ["rev-parse", "main"])).trim());
  await git(cwd, ["push", "-q", "-u", "origin", "feature"]);
  expect((await review.bases(cwd)).defaultBase).toBe("origin/feature");
  expect(paths((await review.summary({ kind: "branch", cwd })).files)).toEqual([
    "local.txt",
  ]);
  await expect(
    review.summary({ kind: "branch", cwd, base: "nowhere" }),
  ).rejects.toThrow("Base sconosciuta");
});

it("keeps glob-looking names literal in summaries and patches", async () => {
  const cwd = await repo();
  await writeFile(join(cwd, "a[b].txt"), "bracket\n");
  await writeFile(join(cwd, "ab.txt"), "plain\n");
  await git(cwd, ["add", "."]);
  await git(cwd, ["commit", "-q", "-m", "names"]);
  await writeFile(join(cwd, "a[b].txt"), "bracket changed\n");
  await writeFile(join(cwd, "ab.txt"), "plain changed\n");
  await writeFile(join(cwd, "*.txt"), "star\n");
  const review = new Review();
  const summary = await review.summary({ kind: "uncommitted", cwd });
  const patch = await review.patch({ kind: "uncommitted", cwd }, summary.key, "a[b].txt");
  expect(patch.text).toContain("+bracket changed");
  expect(patch.text).not.toContain("plain");
  const star = await review.patch({ kind: "uncommitted", cwd }, summary.key, "*.txt");
  expect(star.text).toContain("+star");
  expect(star.text).not.toContain("bracket");
  await expect(
    review.patch({ kind: "uncommitted", cwd }, summary.key, "../outside.txt"),
  ).rejects.toThrow("outside");
});

it("works on an unborn branch", async () => {
  const cwd = join(await scratch("cadrega-unborn-review-"), "repo");
  await mkdir(cwd);
  await git(cwd, ["init", "-q", "-b", "main"]);
  const review = new Review();
  expect(await review.summary({ kind: "uncommitted", cwd })).toMatchObject({
    files: [],
    head: null,
    branch: "main",
  });
  await writeFile(join(cwd, "staged.txt"), "staged\n");
  await git(cwd, ["add", "."]);
  await writeFile(join(cwd, "loose.txt"), "loose\n");
  const all = await review.summary({ kind: "uncommitted", cwd });
  expect(paths(all.files)).toEqual(["loose.txt", "staged.txt"]);
  expect(paths((await review.summary({ kind: "staged", cwd })).files)).toEqual([
    "staged.txt",
  ]);
  expect(paths((await review.summary({ kind: "unstaged", cwd })).files)).toEqual([
    "loose.txt",
  ]);
  const contents = await review.contents({ kind: "uncommitted", cwd }, all.key, "staged.txt");
  expect(contents).toMatchObject({ old: "", new: "staged\n", binary: false });
  expect(contents.oldId).toBeUndefined();
  await expect(review.summary({ kind: "branch", cwd })).rejects.toThrow("commit");
  expect((await review.bases(cwd)).branch).toBe("main");
});

it("answers with paths relative to a subfolder cwd", async () => {
  const cwd = await repo();
  const sub = join(cwd, "pkg");
  await mkdir(sub);
  await writeFile(join(sub, "inner.txt"), "inner\n");
  await git(cwd, ["add", "."]);
  await git(cwd, ["commit", "-q", "-m", "pkg"]);
  await writeFile(join(sub, "inner.txt"), "inner changed\n");
  await writeFile(join(sub, "fresh.txt"), "fresh\n");
  await writeFile(join(cwd, "file.txt"), "outside the chat's folder\n");
  const review = new Review();
  const summary = await review.summary({ kind: "uncommitted", cwd: sub });
  expect(paths(summary.files)).toEqual(["fresh.txt", "inner.txt"]);
  expect(summary.root).toBe(await import("node:fs/promises").then((fs) => fs.realpath(sub)));
  const patch = await review.patch({ kind: "uncommitted", cwd: sub }, summary.key, "inner.txt");
  expect(patch.text).toContain("--- a/inner.txt");
  expect(patch.text).toContain("+inner changed");
  const contents = await review.contents({ kind: "uncommitted", cwd: sub }, summary.key, "inner.txt");
  expect(contents).toMatchObject({ old: "inner\n", new: "inner changed\n" });
  // The same folder through a stored pair of trees.
  const env = await environment(sub);
  const before = await snapshot(env, false, true);
  await writeFile(join(sub, "inner.txt"), "inner again\n");
  const after = await snapshot(env, false, true);
  const pair = {
    kind: "pair" as const,
    pair: { worktree: env.worktree, relativeCwd: env.relativeCwd, from: before.tree, to: after.tree },
  };
  const turn = await review.summary(pair);
  expect(turn.key).toBe(`${before.tree}:${after.tree}`);
  expect(paths(turn.files)).toEqual(["inner.txt"]);
  expect(await review.contents(pair, turn.key, "inner.txt")).toMatchObject({
    old: "inner changed\n",
    new: "inner again\n",
  });
});

it("serves old and new contents for added, deleted and renamed files between trees", async () => {
  const cwd = await repo();
  const env = await environment(cwd);
  const before = await snapshot(env, false, true);
  await unlink(join(cwd, "gone.txt"));
  await writeFile(join(cwd, "added.txt"), "added\n");
  await rename(join(cwd, "moved.txt"), join(cwd, "moved-too.txt"));
  await writeFile(join(cwd, "bin.dat"), Buffer.from([0, 1, 2]));
  const after = await snapshot(env, false, true);
  const target = {
    kind: "pair" as const,
    pair: { worktree: env.worktree, relativeCwd: "", from: before.tree, to: after.tree },
  };
  const review = new Review();
  const summary = await review.summary(target);
  expect(await review.contents(target, summary.key, "gone.txt")).toMatchObject({
    old: "bye\n",
    new: "",
    binary: false,
  });
  const added = await review.contents(target, summary.key, "added.txt");
  expect(added).toMatchObject({ old: "", new: "added\n" });
  expect(added.newId).toBe(summary.files.find((f) => f.path === "added.txt")!.newId);
  expect(
    await review.contents(target, summary.key, "moved-too.txt", "moved.txt"),
  ).toMatchObject({ old: "a\nb\nc\nd\ne\nf\ng\nh\n", new: "a\nb\nc\nd\ne\nf\ng\nh\n" });
  expect(await review.contents(target, summary.key, "bin.dat")).toMatchObject({
    old: null,
    new: null,
    binary: true,
  });
  // Pairs of trees are immutable: the second answer comes from the cache.
  const again = await review.summary(target);
  expect(again.files).toBe(summary.files);
});

it("cuts a large patch only where a hunk begins", async () => {
  const hunk = (n: number) => `@@ -${n},1 +${n},1 @@\n-old ${n}\n+new ${n}\n`;
  const text = "diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n" + [1, 2, 3].map(hunk).join("");
  const buffer = Buffer.from(text);
  const cut = cutAtHunk(buffer, buffer.length - 5).toString();
  expect(cut).toBe(text.slice(0, text.lastIndexOf("@@ -3")));
  expect(cutAtHunk(buffer, buffer.length).toString()).toBe(text);
  // One enormous hunk: whole lines of it, with the header counts rewritten.
  const single =
    "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,4 +1,4 @@ fn\n-a\n+A\n b\n-c\n+C\n";
  expect(cutAtHunk(Buffer.from(single), single.indexOf("-c") + 1).toString()).toBe(
    "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@ fn\n-a\n+A\n b\n",
  );

  const cwd = await repo();
  const line = (i: number, tag: string) => `${tag} ${i} ${"x".repeat(120)}\n`;
  const count = 120_000;
  await writeFile(join(cwd, "big.txt"), Array.from({ length: count }, (_, i) => line(i, "old")).join(""));
  await git(cwd, ["add", "."]);
  await git(cwd, ["commit", "-q", "-m", "big"]);
  await writeFile(
    join(cwd, "big.txt"),
    Array.from({ length: count }, (_, i) => line(i, i % 16 ? "old" : "new")).join(""),
  );
  const review = new Review();
  const summary = await review.summary({ kind: "uncommitted", cwd });
  const patch = await review.patch({ kind: "uncommitted", cwd }, summary.key, "big.txt");
  expect(patch.truncated).toBe(true);
  expect(Buffer.byteLength(patch.text)).toBeLessThanOrEqual(PATCH_CAP);
  expect(patch.text.endsWith("\n")).toBe(true);
  // The kept text is exactly complete hunks: the next line would start one.
  const hunks = patch.text.split(/^@@ /m).slice(1);
  const last = hunks.at(-1)!;
  expect(last.split("\n").filter((l) => l.startsWith("+")).length).toBe(1);
  expect(patch.text.length).toBeGreaterThan(PATCH_CAP / 2);
});

it("bounds the untracked side: too many files are cut, too large ones are not counted", async () => {
  const cwd = await repo();
  await mkdir(join(cwd, "deps"));
  await Promise.all(
    Array.from({ length: MAX_UNTRACKED_FILES + 10 }, (_, i) =>
      writeFile(join(cwd, "deps", `f${String(i).padStart(5, "0")}.js`), `${i}\n`),
    ),
  );
  await writeFile(join(cwd, "0-huge.log"), "x\n".repeat(MAX_UNTRACKED_FILE_BYTES));
  const review = new Review();
  const started = performance.now();
  const summary = await review.summary({ kind: "uncommitted", cwd });
  const ms = performance.now() - started;
  expect(summary.truncated).toBe(true);
  expect(summary.files.length).toBe(MAX_UNTRACKED_FILES);
  expect(summary.files.find((f) => f.path === "0-huge.log")).toMatchObject({
    kind: "create",
    large: true,
    additions: null,
  });
  // Recorded for choosing the bounds (see MAX_UNTRACKED_FILES).
  console.info(`untracked summary: ${MAX_UNTRACKED_FILES + 11} files, ${ms.toFixed(0)} ms`);
  // The large file's key follows its size and time.
  const again = await review.summary({ kind: "uncommitted", cwd });
  expect(again.key).toBe(summary.key);
  await writeFile(join(cwd, "0-huge.log"), "y\n".repeat(MAX_UNTRACKED_FILE_BYTES + 1));
  expect((await review.summary({ kind: "uncommitted", cwd })).key).not.toBe(summary.key);
  // Its patch is still served on demand.
  const patch = await review.patch({ kind: "uncommitted", cwd }, summary.key, "0-huge.log");
  expect(patch.text).toContain("+y");
});

it("shares a summary among overlapping polls", async () => {
  const cwd = await repo();
  const review = new Review();
  await writeFile(join(cwd, "file.txt"), "changed\n");
  const [a, b] = [
    review.summary({ kind: "uncommitted", cwd }),
    review.summary({ kind: "uncommitted", cwd }),
  ];
  expect(a).toBe(b);
  await a;
});

it("gives one file's patch only, when a folder replaced it", async () => {
  const cwd = await repo();
  await unlink(join(cwd, "gone.txt"));
  await mkdir(join(cwd, "gone.txt"));
  await writeFile(join(cwd, "gone.txt", "a"), "a\n");
  await writeFile(join(cwd, "gone.txt", "b"), "b\n");
  const review = new Review();
  const summary = await review.summary({ kind: "uncommitted", cwd });
  expect(paths(summary.files)).toEqual(
    expect.arrayContaining(["gone.txt", "gone.txt/a", "gone.txt/b"]),
  );
  const patch = await review.patch({ kind: "uncommitted", cwd }, summary.key, "gone.txt");
  expect(patch.text.match(/^diff --git /gm)).toHaveLength(1);
  expect(patch.text).toContain("deleted file mode");
  const child = await review.patch({ kind: "uncommitted", cwd }, summary.key, "gone.txt/a");
  expect(child.text.match(/^diff --git /gm)).toHaveLength(1);
  expect(child.text).toContain("+a");
});

it("never runs the person's hooks", async () => {
  const cwd = await repo();
  const log = join(cwd, "..", "hooks.log");
  await writeFile(
    join(cwd, ".git/hooks/post-index-change"),
    `#!/bin/sh\necho "$GIT_INDEX_FILE" >> "${log}"\n`,
  );
  await chmod(join(cwd, ".git/hooks/post-index-change"), 0o755);
  await writeFile(join(cwd, "new.txt"), "new\n");
  const review = new Review();
  const summary = await review.summary({ kind: "uncommitted", cwd });
  await review.patch({ kind: "uncommitted", cwd }, summary.key, "new.txt");
  await snapshot(await environment(cwd), false, true);
  await expect(stat(log)).rejects.toThrow();
});

it("hashes working-tree contents as read now, and odd names as they are", async () => {
  const cwd = await repo();
  await writeFile(join(cwd, "file.txt"), "a\nb\n");
  await writeFile(join(cwd, "a"), "plain a\n");
  await writeFile(join(cwd, '"a"'), "quoted a\n");
  const review = new Review();
  const target = { kind: "uncommitted" as const, cwd };
  const summary = await review.summary(target);
  for (const name of ["a", '"a"'])
    expect(summary.files.find((f) => f.path === name)!.newId).toBe(
      (await git(cwd, ["hash-object", "--", name])).trim(),
    );
  await writeFile(join(cwd, "file.txt"), "a\nCHANGED\n");
  const contents = await review.contents(target, summary.key, "file.txt");
  const patch = await review.patch(target, summary.key, "file.txt");
  const actual = (await git(cwd, ["hash-object", "file.txt"])).trim();
  expect(contents).toMatchObject({ new: "a\nCHANGED\n", newId: actual });
  expect(patch.newId).toBe(actual);
});

it("follows retargeted links and moved submodules, and does not read a submodule as text", async () => {
  const cwd = await repo();
  await symlink("file.txt", join(cwd, "link"));
  const sub = join(cwd, "mod");
  await mkdir(sub);
  await git(sub, ["init", "-q", "-b", "main"]);
  const commit = (dir: string, message: string) =>
    git(dir, ["-c", "user.name=T", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", message]);
  await commit(sub, "one");
  await git(cwd, ["add", "link", "mod"]);
  await git(cwd, ["-c", "user.name=T", "-c", "user.email=t@t", "commit", "-q", "-m", "link and module"]);
  await unlink(join(cwd, "link"));
  await symlink("moved.txt", join(cwd, "link"));
  await commit(sub, "two");
  const review = new Review();
  const target = { kind: "uncommitted" as const, cwd };
  const first = await review.summary(target);
  expect(first.files.find((f) => f.path === "mod")!.newId).toBe(
    (await git(sub, ["rev-parse", "HEAD"])).trim(),
  );
  await unlink(join(cwd, "link"));
  await symlink("gone.txt", join(cwd, "link"));
  const second = await review.summary(target);
  expect(second.key).not.toBe(first.key);
  expect(second.files.find((f) => f.path === "link")!.newId).toBe(
    (await git(cwd, ["hash-object", "--stdin"], { input: "gone.txt" })).trim(),
  );
  await commit(sub, "three");
  const third = await review.summary(target);
  expect(third.key).not.toBe(second.key);
  const module = await review.contents(target, third.key, "mod");
  expect(module).toMatchObject({ old: null, new: null, submodule: true, binary: false });
  expect(module.newId).toBe((await git(sub, ["rev-parse", "HEAD"])).trim());
});

it("marks unmerged paths and never returns Git's notice or a combined diff as a patch", async () => {
  const cwd = await repo();
  const commit = (message: string) =>
    git(cwd, ["-c", "user.name=T", "-c", "user.email=t@t", "commit", "-q", "-am", message]);
  await git(cwd, ["switch", "-q", "-c", "other"]);
  await writeFile(join(cwd, "file.txt"), "ours side\n");
  await commit("other");
  await git(cwd, ["switch", "-q", "main"]);
  await writeFile(join(cwd, "file.txt"), "their side\n");
  await commit("main");
  await git(cwd, ["merge", "-q", "other"], { okCodes: [0, 1] });
  const review = new Review();
  for (const kind of ["staged", "unstaged", "uncommitted"] as const) {
    const target = { kind, cwd };
    const summary = await review.summary(target);
    expect(summary.files.find((f) => f.path === "file.txt")).toMatchObject({ conflicted: true });
    const patch = await review.patch(target, summary.key, "file.txt");
    expect(patch.conflicted).toBe(true);
    expect(patch.text).not.toContain("Unmerged path");
    expect(patch.text).not.toContain("diff --cc");
    if (kind === "staged") {
      expect(patch.text).toBe("");
      const contents = await review.contents(target, summary.key, "file.txt");
      expect(contents).toMatchObject({ new: null, conflicted: true });
    } else expect(patch.text).toContain("+<<<<<<<");
  }
});

it("offers a bounded list of bases that keeps the current branch and the default", async () => {
  const cwd = await repo();
  const head = (await git(cwd, ["rev-parse", "HEAD"])).trim();
  await git(cwd, ["update-ref", "--stdin"], {
    input: Array.from(
      { length: MAX_BASES + 20 },
      (_, i) => `create refs/heads/b${String(i).padStart(4, "0")} ${head}\n`,
    ).join(""),
  });
  await git(cwd, ["switch", "-q", "b0219"]);
  const bases = await new Review().bases(cwd);
  expect(bases.truncated).toBe(true);
  expect(bases.local.length).toBeLessThanOrEqual(MAX_BASES + 2);
  expect(bases.local).toContain("b0219");
  expect(bases.defaultBase).toBe("main");
  expect(bases.local).toContain("main");
});

it("countsOnly skips worktree blob hashing and conflict/key caches while preserving totals, untracked, exclusions and deduplication", async () => {
  const cwd = await repo();
  await writeFile(join(cwd, "file.txt"), "one\nTWO\nthree\nfour\n");
  await writeFile(join(cwd, "new.txt"), "alpha\nbeta\n");
  await mkdir(join(cwd, "secret"));
  await writeFile(join(cwd, "secret/ignored.txt"), "hidden\n");
  const review = new Review();
  const exclusions = [{ path: "secret", except: [] }];
  const target = { kind: "uncommitted" as const, cwd };

  // Overlapping countsOnly polls deduplicate to one computation.
  const [c1, c2] = [
    review.summary(target, exclusions, { countsOnly: true }),
    review.summary(target, exclusions, { countsOnly: true }),
  ];
  expect(c1).toBe(c2);
  const counts = await c1;
  expect(counts.key).toBe("");
  expect(counts.branch).toBe("main");
  expect(counts.files.map((f) => f.path).sort()).toEqual(["file.txt", "new.txt"]);
  expect(counts.additions).toBe(4);
  expect(counts.deletions).toBe(1);
  // Worktree blob hashing was skipped for modified/untracked files.
  expect(counts.files.find((f) => f.path === "file.txt")?.newId).toBeUndefined();
  expect(counts.files.find((f) => f.path === "new.txt")?.newId).toBeUndefined();

  // A full summary running concurrently satisfies an overlapping countsOnly call,
  // while a full summary never receives a partial countsOnly result.
  const fullPromise = review.summary(target, exclusions);
  const reusedCounts = review.summary(target, exclusions, { countsOnly: true });
  expect(reusedCounts).toBe(fullPromise);
  const full = await fullPromise;
  expect(full.key).not.toBe("");
  expect(full.additions).toBe(counts.additions);
  expect(full.deletions).toBe(counts.deletions);
  expect(full.files.length).toBe(counts.files.length);
  expect(full.files.find((f) => f.path === "file.txt")?.newId).toBeTruthy();

  // Conversely, a full summary started while countsOnly is in-flight runs its own full pass.
  const countsFirst = review.summary(target, exclusions, { countsOnly: true });
  const fullSecond = review.summary(target, exclusions);
  expect(fullSecond).not.toBe(countsFirst);
  const [countsDone, fullDone] = await Promise.all([countsFirst, fullSecond]);
  expect(countsDone.key).toBe("");
  expect(fullDone.key).toBe(full.key);
});
