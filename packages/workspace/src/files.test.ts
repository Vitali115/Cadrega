import { afterEach, expect, it, vi } from "vitest";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { git } from "./git";
import {
  FileConflictError,
  forgetRemotes,
  githubRepo,
  listDirectory,
  listFiles,
  readFileText,
  remoteUrl,
  repoRemote,
  writeFileText,
} from "./files";
import { WorkspaceService } from "./service";
import type { WorkspaceChangedPush } from "@cadrega/contracts";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((p) => rm(p, { recursive: true, force: true })),
  );
});
async function folder(prefix = "cadrega-files-") {
  const root = await mkdtemp(join(tmpdir(), prefix));
  directories.push(root);
  return root;
}
async function repo() {
  const root = await folder();
  const cwd = join(root, "repo");
  await mkdir(join(cwd, "src"), { recursive: true });
  await git(cwd, ["init", "-q", "-b", "main"]);
  await writeFile(join(cwd, ".gitignore"), "node_modules/\n*.log\n");
  await writeFile(join(cwd, "a.txt"), "one\ntwo\n");
  await writeFile(join(cwd, "src", "b.ts"), "export const b = 1;\n");
  await git(cwd, ["add", "."]);
  await git(cwd, ["-c", "user.name=T", "-c", "user.email=t@t", "commit", "-q", "-m", "first"]);
  await mkdir(join(cwd, "node_modules", "pkg"), { recursive: true });
  await writeFile(join(cwd, "node_modules", "pkg", "index.js"), "x\n");
  await writeFile(join(cwd, "debug.log"), "log\n");
  await writeFile(join(cwd, "untracked.md"), "# new\n");
  return { root, cwd };
}
const sha = (text: string) =>
  "sha256:" + createHash("sha256").update(text).digest("hex");

it("lists tracked, untracked and ignored entries in tree order, ignored folders closed", async () => {
  const { cwd } = await repo();
  const list = await listFiles(cwd);
  expect(list.git).toBe(true);
  expect(list.files).toEqual([
    "node_modules/",
    "src/b.ts",
    ".gitignore",
    "a.txt",
    "debug.log",
    "untracked.md",
  ]);
  expect(list.ignored?.sort()).toEqual(["debug.log", "node_modules/"]);
  expect(await listDirectory(cwd, "node_modules/")).toEqual({
    dir: "node_modules/",
    paths: ["node_modules/pkg/"],
  });
  expect((await listFiles(join(cwd, "src"))).files).toEqual(["b.ts"]);
  await expect(listDirectory(cwd, "../")).rejects.toThrow("outside");
});

it("walks a folder outside Git, heavy folders left closed", async () => {
  const root = await folder();
  await mkdir(join(root, "node_modules", "x"), { recursive: true });
  await mkdir(join(root, "empty"));
  await mkdir(join(root, "docs"));
  await writeFile(join(root, "docs", "readme.md"), "hi\n");
  await writeFile(join(root, "top.txt"), "top\n");
  const list = await listFiles(root);
  expect(list).toMatchObject({ git: false });
  expect(list.files).toEqual(["docs/readme.md", "empty/", "node_modules/", "top.txt"]);
  expect(list.ignored).toEqual(["node_modules/"]);
});

it("reads text with its version and line endings, and says why a file is read-only", async () => {
  const { cwd } = await repo();
  expect(await readFileText(cwd, "a.txt")).toEqual({
    path: "a.txt",
    size: 8,
    binary: false,
    text: "one\ntwo\n",
    truncated: false,
    version: sha("one\ntwo\n"),
    eol: "lf",
  });
  await writeFile(join(cwd, "crlf.txt"), "a\r\nb\r\n");
  expect(await readFileText(cwd, "crlf.txt")).toMatchObject({ eol: "crlf" });
  await writeFile(join(cwd, "mixed.txt"), "a\r\nb\n");
  expect(await readFileText(cwd, "mixed.txt")).toMatchObject({
    eol: "mixed",
    readOnly: "mixed-eol",
  });
  await writeFile(join(cwd, "bin.dat"), Buffer.from([1, 0, 2]));
  expect(await readFileText(cwd, "bin.dat")).toMatchObject({
    binary: true,
    text: null,
    readOnly: "binary",
  });
  await writeFile(join(cwd, "latin.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
  expect(await readFileText(cwd, "latin.txt")).toMatchObject({ readOnly: "encoding" });
  await symlink("a.txt", join(cwd, "link.txt"));
  expect(await readFileText(cwd, "link.txt")).toMatchObject({
    text: "one\ntwo\n",
    readOnly: "symlink",
  });
  const outside = await folder();
  await writeFile(join(outside, "secret.txt"), "secret\n");
  await symlink(join(outside, "secret.txt"), join(cwd, "escape.txt"));
  await expect(readFileText(cwd, "escape.txt")).rejects.toThrow("outside");
  await symlink(outside, join(cwd, "escape-dir"));
  await expect(readFileText(cwd, "escape-dir/secret.txt")).rejects.toThrow("outside");
  await expect(readFileText(cwd, "../repo/a.txt")).rejects.toThrow("outside");
});

it("saves atomically only over the expected version, keeping the mode", async () => {
  const { cwd } = await repo();
  const path = join(cwd, "src", "b.ts");
  await chmod(path, 0o755);
  const read = await readFileText(cwd, "src/b.ts");
  const saved = await writeFileText(cwd, "src/b.ts", "export const b = 2;\n", read.version);
  expect(saved).toEqual({
    path: "src/b.ts",
    version: sha("export const b = 2;\n"),
    size: 20,
  });
  expect(await readFile(path, "utf8")).toBe("export const b = 2;\n");
  expect((await stat(path)).mode & 0o777).toBe(0o755);
  // An agent wrote meanwhile: the stale save is refused with what is on disk.
  await writeFile(path, "export const b = 3;\n");
  const conflict = await writeFileText(cwd, "src/b.ts", "mine\n", saved.version).catch(
    (error: unknown) => error,
  );
  expect(conflict).toBeInstanceOf(FileConflictError);
  expect(conflict).toMatchObject({ code: "conflict", current: sha("export const b = 3;\n") });
  expect(await readFile(path, "utf8")).toBe("export const b = 3;\n");
  // No temporary file is left behind, on success or refusal.
  expect((await readdir(join(cwd, "src"))).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  // Line endings are rewritten only when asked.
  const crlf = await writeFileText(cwd, "src/b.ts", "x\ny\n", sha("export const b = 3;\n"), "crlf");
  expect(await readFile(path, "utf8")).toBe("x\r\ny\r\n");
  // Creating requires absence; a deleted file is a conflict with no version.
  await expect(writeFileText(cwd, "src/b.ts", "new\n", null)).rejects.toMatchObject({
    current: crlf.version,
  });
  expect((await writeFileText(cwd, "src/c.ts", "c\n", null)).version).toBe(sha("c\n"));
  await rm(join(cwd, "src", "c.ts"));
  await expect(writeFileText(cwd, "src/c.ts", "c2\n", sha("c\n"))).rejects.toMatchObject({
    code: "conflict",
    current: null,
  });
});

it("never writes through a symbolic link or outside the folder", async () => {
  const { cwd } = await repo();
  const outside = await folder();
  await writeFile(join(outside, "target.txt"), "keep\n");
  await symlink(join(outside, "target.txt"), join(cwd, "link.txt"));
  await expect(
    writeFileText(cwd, "link.txt", "overwrite\n", sha("keep\n")),
  ).rejects.toThrow("sola lettura");
  await symlink(outside, join(cwd, "out"));
  await expect(
    writeFileText(cwd, "out/target.txt", "overwrite\n", sha("keep\n")),
  ).rejects.toThrow("outside");
  await expect(writeFileText(cwd, "../escape.txt", "x\n", null)).rejects.toThrow("outside");
  expect(await readFile(join(outside, "target.txt"), "utf8")).toBe("keep\n");
});

it("delivers debounced change notices while a lease is held, and stops after", async () => {
  const { cwd } = await repo();
  const changes: WorkspaceChangedPush[] = [];
  const service = new WorkspaceService(undefined, (change) => changes.push(change));
  try {
    await service.watch(join(cwd, "src"));
    await service.watch(join(cwd, "src"));
    await writeFile(join(cwd, "src", "b.ts"), "changed\n");
    await writeFile(join(cwd, "a.txt"), "outside src\n");
    await vi.waitFor(() => expect(changes.length).toBeGreaterThan(0), { timeout: 4000 });
    expect(changes[0]).toMatchObject({ type: "workspace.changed", cwd: join(cwd, "src") });
    expect(changes.flatMap((c) => c.paths ?? [])).toContain("b.ts");
    expect(changes.flatMap((c) => c.paths ?? [])).not.toContain("a.txt");
    // Staging moves the index: the notice says so.
    changes.length = 0;
    await git(cwd, ["add", "src/b.ts"]);
    await vi.waitFor(() => expect(changes.some((c) => c.index)).toBe(true), { timeout: 4000 });
    // One of two holders leaves: notices continue; the last one: they stop.
    service.unwatch(join(cwd, "src"));
    changes.length = 0;
    await writeFile(join(cwd, "src", "b.ts"), "again\n");
    await vi.waitFor(() => expect(changes.length).toBeGreaterThan(0), { timeout: 4000 });
    service.unwatch(join(cwd, "src"));
    await new Promise((resolve) => setTimeout(resolve, 300));
    changes.length = 0;
    await writeFile(join(cwd, "src", "b.ts"), "silent\n");
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(changes).toEqual([]);
  } finally {
    await service.close();
  }
});

it("never loses one of two saves that expect the same version", async () => {
  const { cwd } = await repo();
  for (let trial = 0; trial < 40; trial++) {
    const text = `base ${trial}\n`;
    await writeFile(join(cwd, "a.txt"), text);
    const results = await Promise.allSettled([
      writeFileText(cwd, "a.txt", "from A\n", sha(text)),
      writeFileText(cwd, "a.txt", "from B\n", sha(text)),
    ]);
    const saved = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter(
      (r) => r.status === "rejected" && r.reason instanceof FileConflictError,
    );
    expect(saved).toHaveLength(1);
    expect(refused).toHaveLength(1);
    const kept = await readFile(join(cwd, "a.txt"), "utf8");
    expect((refused[0] as PromiseRejectedResult).reason.current).toBe(sha(kept));
  }
  // Two creations: one file, one conflict.
  const created = await Promise.allSettled([
    writeFileText(cwd, "new.txt", "first\n", null),
    writeFileText(cwd, "new.txt", "second\n", null),
  ]);
  expect(created.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(
    (await readdir(cwd)).filter((name) => name.endsWith(".tmp")),
  ).toEqual([]);
});

it("keeps a UTF-8 byte order mark through a read and a save", async () => {
  const { cwd } = await repo();
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("hello\n")]);
  await writeFile(join(cwd, "bom.txt"), bytes);
  const read = await readFileText(cwd, "bom.txt");
  expect(read.text).toBe("﻿hello\n");
  expect(read.readOnly).toBeUndefined();
  await writeFileText(cwd, "bom.txt", read.text + "world\n", read.version);
  const saved = await readFile(join(cwd, "bom.txt"));
  expect([...saved.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(saved.subarray(3).toString()).toBe("hello\nworld\n");
});

it("reports branch moves of a repository whose git dir is outside the folder", async () => {
  const root = await folder();
  const cwd = join(root, "work");
  await git(root, ["init", "-q", "-b", "main", "--separate-git-dir", join(root, "git"), cwd]);
  await writeFile(join(cwd, "a.txt"), "a\n");
  await git(cwd, ["add", "."]);
  await git(cwd, ["-c", "user.name=T", "-c", "user.email=t@t", "commit", "-q", "-m", "one"]);
  const changes: WorkspaceChangedPush[] = [];
  const service = new WorkspaceService(undefined, (change) => changes.push(change));
  try {
    await service.watch(cwd);
    await git(cwd, ["-c", "user.name=T", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "two"]);
    await vi.waitFor(() => expect(changes.some((c) => c.head)).toBe(true), { timeout: 4000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    changes.length = 0;
    await git(cwd, ["update-ref", "refs/heads/main", "HEAD~1"]);
    await vi.waitFor(() => expect(changes.some((c) => c.head)).toBe(true), { timeout: 4000 });
  } finally {
    await service.close();
  }
});

it("reports every branch move, index write and replacing save, not only the first", async () => {
  // Linux: Node's recursive watch follows each file's inode, and Git (like an editor's atomic
  // save) replaces refs/heads/main, the index and a saved file by renaming a new one over them.
  const { cwd } = await repo();
  const changes: WorkspaceChangedPush[] = [];
  const service = new WorkspaceService(undefined, (change) => changes.push(change));
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    changes.length = 0;
  };
  const paths = () => changes.flatMap((c) => c.paths ?? []);
  try {
    await service.watch(cwd);
    for (const message of ["two", "three"]) {
      await settle();
      await git(cwd, ["-c", "user.name=T", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", message]);
      await vi.waitFor(() => expect(changes.some((c) => c.head)).toBe(true), { timeout: 4000 });
    }
    for (const text of ["x\n", "y\n"]) {
      await settle();
      await writeFile(join(cwd, "a.txt"), text);
      await git(cwd, ["add", "a.txt"]);
      await vi.waitFor(() => expect(changes.some((c) => c.index)).toBe(true), { timeout: 4000 });
    }
    for (const text of ["one\n", "two\n"]) {
      await settle();
      await writeFile(join(cwd, "src", "b.ts.tmp"), text);
      await rename(join(cwd, "src", "b.ts.tmp"), join(cwd, "src", "b.ts"));
      await vi.waitFor(() => expect(paths()).toContain("src/b.ts"), { timeout: 4000 });
    }
    // A folder made after the watch began is watched too.
    await mkdir(join(cwd, "late", "deep"), { recursive: true });
    await settle();
    await writeFile(join(cwd, "late", "deep", "c.ts"), "c\n");
    await vi.waitFor(() => expect(paths()).toContain("late/deep/c.ts"), { timeout: 4000 });
  } finally {
    await service.close();
  }
});

it("finds a file's page on GitHub from the upstream, or origin and the branch", async () => {
  expect(githubRepo("git@github.com:o/r.git")).toBe("o/r");
  expect(githubRepo("https://token@github.com/o/r")).toBe("o/r");
  expect(githubRepo("ssh://git@github.com/o/r.git")).toBe("o/r");
  expect(githubRepo("https://gitlab.com/o/r")).toBeNull();
  const { cwd } = await repo();
  // No remote: nothing to open.
  expect(await remoteUrl(cwd, "a.txt")).toBeNull();
  expect(await repoRemote(cwd)).toBeNull();
  await git(cwd, ["remote", "add", "origin", "git@github.com:acme/app.git"]);
  // Remembered for a few seconds, until the watcher sees HEAD or a ref move.
  expect(await repoRemote(cwd)).toBeNull();
  forgetRemotes();
  expect(await repoRemote(cwd)).toEqual({
    provider: "github",
    remote: "origin",
    webUrl: "https://github.com/acme/app",
    branch: "main",
  });
  expect(await remoteUrl(cwd, "src/b.ts")).toBe("https://github.com/acme/app/blob/main/src/b.ts");
  expect(await remoteUrl(cwd)).toBe("https://github.com/acme/app/tree/main");
  expect(await remoteUrl(cwd, "src")).toBe("https://github.com/acme/app/tree/main/src");
  await expect(remoteUrl(cwd, "../x")).rejects.toThrow();
  // Outside a repository: null, not an error.
  expect(await remoteUrl(await folder())).toBeNull();
  expect(await repoRemote(await folder())).toBeNull();
  // Another host: known, but no page to open.
  await git(cwd, ["remote", "set-url", "origin", "https://gitlab.com/acme/app.git"]);
  forgetRemotes();
  expect(await repoRemote(cwd)).toMatchObject({ provider: "other", webUrl: null, branch: "main" });
  expect(await remoteUrl(cwd, "src/b.ts")).toBeNull();
});

it("tells no window of the core's own data folder inside the repository it shows", async () => {
  // The owner's setup: the data folder is Cadrega-3/.cadrega, inside the repository he works in.
  // Its archive's WAL, the helper's caches and the usage files change every second while chats
  // work; each was a notice, and an open activity panel read git again for each (every 4 s).
  const { cwd } = await repo();
  const data = join(cwd, ".cadrega");
  await mkdir(data, { recursive: true });
  const changes: WorkspaceChangedPush[] = [];
  const service = new WorkspaceService(undefined, (change) => changes.push(change), [data]);
  try {
    await service.watch(cwd);
    await writeFile(join(data, "cadrega.sqlite-wal"), "a write of the archive\n");
    await new Promise((resolve) => setTimeout(resolve, 300));
    // The folder's own news still arrive, after the data folder's write (FSEvents keeps order).
    await writeFile(join(cwd, "src", "b.ts"), "changed\n");
    await vi.waitFor(() => expect(changes.flatMap((c) => c.paths ?? [])).toContain("src/b.ts"), { timeout: 8000 });
    expect(changes.flatMap((c) => c.paths ?? []).filter((p) => p.startsWith(".cadrega"))).toEqual([]);
    expect(changes.every((c) => c.paths)).toBe(true);
  } finally {
    await service.close();
  }
});
