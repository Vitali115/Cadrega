import { afterEach, expect, it, vi } from "vitest";
import {
  chmod,
  stat,
  mkdtemp,
  readFile,
  writeFile,
  rm,
  rename,
  mkdir,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { diffFiles, environment, git, restore, snapshot } from "./git";
import {
  WATCHER_FALLBACK_ACTIVE_MS,
  WATCHER_FALLBACK_UNWATCHED_MS,
  WorkspaceService,
} from "./service";
import { Watchers } from "./watch";
import type { WorkspaceDiff } from "@cadrega/contracts";
const directories: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(
    directories.splice(0).map((p) => rm(p, { recursive: true, force: true })),
  );
});
async function repo() {
  const root = await mkdtemp(join(tmpdir(), "cadrega-git-test-"));
  directories.push(root);
  const cwd = join(root, "repo");
  await mkdir(cwd);
  await git(cwd, ["init", "-b", "main"]);
  await git(cwd, ["config", "user.name", "Test"]);
  await git(cwd, ["config", "user.email", "test@example.invalid"]);
  await writeFile(join(cwd, "file.txt"), "original\n");
  await git(cwd, ["add", "."]);
  await git(cwd, ["commit", "-m", "initial"]);
  return { root, cwd };
}
it("returns a dirty file count alongside local branches and tolerates a failed status", async () => {
  const { cwd } = await repo();
  const service = new WorkspaceService();
  try {
    await writeFile(join(cwd, "file.txt"), "changed");
    await writeFile(join(cwd, "untracked.txt"), "new");
    expect(await service.branches(cwd)).toEqual({ current: "main", branches: ["main"], dirtyFiles: 2 });
    // The branch refs are still readable with an unreadable index.
    await writeFile(join(cwd, ".git", "index"), "broken");
    expect(await service.branches(cwd)).toEqual({ current: "main", branches: ["main"] });
  } finally {
    await service.close();
  }
});

it("isolates pre-dirty files, keeps HEAD/index, survives provider commit and restores staging in a worktree", async () => {
  const { root, cwd } = await repo();
  await writeFile(join(cwd, "file.txt"), "staged\n");
  await git(cwd, ["add", "."]);
  await writeFile(join(cwd, "file.txt"), "before\n");
  await writeFile(join(cwd, "existing.txt"), "user\n");
  const head = await git(cwd, ["rev-parse", "HEAD"]),
    index = await readFile(join(cwd, ".git/index"));
  const before = await snapshot(await environment(cwd), true);
  expect(await readFile(join(cwd, ".git/index"))).toEqual(index);
  expect(await git(cwd, ["rev-parse", "HEAD"])).toBe(head);
  await writeFile(join(cwd, "file.txt"), "after\n");
  await writeFile(join(cwd, "new.txt"), "new\n");
  const after = await snapshot(await environment(cwd), true);
  expect(await diffFiles(cwd, before.tree, after.tree)).toMatchObject([
    { path: "file.txt", additions: 1, deletions: 1 },
    { path: "new.txt", additions: 1, deletions: 0 },
  ]);
  await git(cwd, ["add", "."]);
  await git(cwd, ["commit", "-m", "provider commit"]);
  const committed = await snapshot(await environment(cwd), false);
  expect(await diffFiles(cwd, before.tree, committed.tree)).toHaveLength(2);
  const child = join(root, "child");
  await restore(after, child, "codex/fork-test", "test-operation");
  expect(await readFile(join(child, "file.txt"), "utf8")).toBe("after\n");
  expect(await git(child, ["show", ":file.txt"])).toBe("staged\n");
  expect(await git(child, ["rev-parse", "HEAD"])).toBe(head);
  await writeFile(join(child, "new.txt"), "child progress\n");
  await restore(after, child, "codex/fork-test", "test-operation");
  expect(await readFile(join(child, "new.txt"), "utf8")).toBe(
    "child progress\n",
  );
});
it("parses rename, Unicode, tabs/newlines, deletion and binary without losing unknown counts", async () => {
  const { cwd } = await repo();
  const before = await snapshot(await environment(cwd), true);
  // Windows NTFS forbids ASCII control characters (\n, \t) in filenames; exercise Unicode + space there.
  const renamed = process.platform === "win32" ? "rinominato è.txt" : "rinominato\nè\t.txt";
  await rename(join(cwd, "file.txt"), join(cwd, renamed));
  await writeFile(join(cwd, "binary.bin"), Buffer.from([0, 1, 2, 3]));
  const after = await snapshot(await environment(cwd), true),
    files = await diffFiles(cwd, before.tree, after.tree);
  expect(files).toContainEqual({
    path: "binary.bin",
    kind: "create",
    binary: true,
    additions: null,
    deletions: null,
  });
  expect(files).toContainEqual({
    path: renamed,
    previousPath: "file.txt",
    kind: "rename",
    binary: false,
    additions: 0,
    deletions: 0,
  });
  expect(await diffFiles(cwd, after.tree, before.tree)).toMatchObject([
    { kind: "delete" },
    { kind: "rename" },
  ]);
});
it("emits live zero on revert and finalizes after stop", async () => {
  const { cwd } = await repo();
  const updates: number[] = [];
  const service = new WorkspaceService((diff) => updates.push(diff.files));
  try {
    await service.begin(cwd, "chat", "run", "turn");
    await writeFile(join(cwd, "file.txt"), "changed\n");
    await expect.poll(() => updates.at(-1), { timeout: 6000 }).toBe(1);
    await writeFile(join(cwd, "file.txt"), "original\n");
    await expect.poll(() => updates.at(-1), { timeout: 6000 }).toBe(0);
    const final = await service.finish("run");
    expect(final).toMatchObject({ state: "complete", files: 0 });
    expect(final?.after).toBeDefined();
    expect(final?.sharedWith).toBeUndefined();
  } finally {
    await service.close();
  }
});
it("lets any number of turns write to one worktree, each against its own baseline", async () => {
  const { cwd } = await repo();
  const latest = new Map<string, WorkspaceDiff>();
  const service = new WorkspaceService((diff) => latest.set(diff.runId, diff));
  try {
    await service.begin(cwd, "a", "run-a", "turn-a");
    await writeFile(join(cwd, "a.txt"), "from a\n");
    await expect.poll(() => latest.get("run-a")?.files, { timeout: 6000 }).toBe(1);
    // B starts after A's edit: that file is part of B's baseline, not its diff.
    const b = await service.begin(cwd, "b", "run-b", "turn-b");
    expect(b).toMatchObject({ state: "live", sharedWith: ["a"] });
    await service.begin(cwd, "c", "run-c", "turn-c");
    await writeFile(join(cwd, "b.txt"), "from b\n");
    await expect.poll(() => latest.get("run-b")?.files, { timeout: 6000 }).toBe(1);
    await expect.poll(() => latest.get("run-a")?.files, { timeout: 6000 }).toBe(2);
    const finalB = await service.finish("run-b");
    expect(finalB).toMatchObject({ state: "complete", files: 1, sharedWith: ["a", "c"] });
    // A keeps observing after B is gone: one watcher per worktree, not per turn.
    await writeFile(join(cwd, "a2.txt"), "more from a\n");
    await expect.poll(() => latest.get("run-a")?.files, { timeout: 6000 }).toBe(3);
    const finalA = await service.finish("run-a");
    expect(finalA).toMatchObject({ state: "complete", files: 3 });
    expect(new Set(finalA?.sharedWith)).toEqual(new Set(["b", "c"]));
    expect(await service.finish("run-c")).toMatchObject({ state: "complete", files: 2 });
  } finally {
    await service.close();
  }
});
it("reports Git filters explicitly and does not offer an inexact historical restore", async () => {
  const { cwd, root } = await repo();
  await writeFile(join(cwd, ".gitattributes"), "*.txt filter=custom\n");
  await expect(snapshot(await environment(cwd), true)).rejects.toThrow(
    "filters",
  );
  expect(await readFile(join(cwd, "file.txt"), "utf8")).toBe("original\n");
  expect(await stat(join(root, "unsafe")).catch(() => null)).toBeNull();
});
it("recovers an already restored worktree after a lost ready acknowledgement without overwriting edits", async () => {
  const { cwd, root } = await repo();
  const cp = await snapshot(await environment(cwd), true),
    child = join(root, "child");
  await restore(cp, child, "codex/crash", "crash");
  const marker = join(
    cp.environment.commonDirectory,
    "cadrega-forks/crash.json.ready",
  );
  await rm(marker);
  await expect(restore(cp, child, "codex/crash", "crash")).resolves.toBe(child);
  await rm(marker);
  await writeFile(join(child, "user.txt"), "do not overwrite\n");
  await expect(restore(cp, child, "codex/crash", "crash")).rejects.toThrow(
    "preserved",
  );
  expect(await readFile(join(child, "user.txt"), "utf8")).toBe(
    "do not overwrite\n",
  );
});

it.skipIf(process.platform === "win32")("recognizes executable mode changes without invented added or removed lines", async () => {
  const { cwd } = await repo();
  const before = await snapshot(await environment(cwd), true);
  await chmod(join(cwd, "file.txt"), 0o755);
  const after = await snapshot(await environment(cwd), true);
  expect(await diffFiles(cwd, before.tree, after.tree)).toEqual([
    {
      path: "file.txt",
      kind: "mode",
      binary: false,
      additions: 0,
      deletions: 0,
    },
  ]);
});

it("tracks an unborn repository live and restores an orphan worktree without creating a user commit", async () => {
  const root = await mkdtemp(join(tmpdir(), "cadrega-unborn-test-"));
  directories.push(root);
  const cwd = join(root, "repo");
  await mkdir(cwd);
  await git(cwd, ["init", "-b", "main"]);
  await writeFile(join(cwd, "file.txt"), "staged before turn\n");
  await git(cwd, ["add", "."]);
  await writeFile(join(cwd, "file.txt"), "unstaged before turn\n");
  const index = await readFile(join(cwd, ".git/index"));
  const updates: number[] = [];
  const service = new WorkspaceService((diff) => updates.push(diff.files));
  try {
    const before = await service.begin(cwd, "chat", "run", "turn");
    expect(before).toMatchObject({
      state: "live",
      environment: { head: null, branch: "main" },
    });
    await writeFile(join(cwd, "file.txt"), "at cut\n");
    await writeFile(join(cwd, "added.txt"), "new\n");
    await expect.poll(() => updates.at(-1), { timeout: 6000 }).toBe(2);
    const final = (await service.finish("run"))!;
    expect(final).toMatchObject({
      state: "complete",
      files: 2,
      additions: 2,
      deletions: 1,
      after: { head: null, forkable: true },
    });
    expect(await readFile(join(cwd, ".git/index"))).toEqual(index);
    expect((await environment(cwd)).head).toBeNull();
    expect(
      (
        await git(cwd, ["for-each-ref", "--format=%(refname)", "refs/heads"])
      ).trim(),
    ).toBe("");
    const child = join(root, "child");
    await restore(final.after!, child, "codex/unborn", "unborn");
    expect(await readFile(join(child, "file.txt"), "utf8")).toBe("at cut\n");
    expect(await git(child, ["show", ":file.txt"])).toBe(
      "staged before turn\n",
    );
    expect((await environment(child)).head).toBeNull();
    expect((await environment(child)).branch).toBe("codex/unborn");
    expect((await environment(cwd)).head).toBeNull();
    await rm(
      join(
        final.after!.environment.commonDirectory,
        "cadrega-forks/unborn.json.ready",
      ),
    );
    await restore(final.after!, child, "codex/unborn", "unborn");
    await writeFile(join(child, "added.txt"), "child progress\n");
    await restore(final.after!, child, "codex/unborn", "unborn");
    expect(await readFile(join(child, "added.txt"), "utf8")).toBe(
      "child progress\n",
    );
    expect(await readFile(join(cwd, "added.txt"), "utf8")).toBe("new\n");
  } finally {
    await service.close();
  }
});

it("captures an empty unborn repo without creating its index and follows the first real commit", async () => {
  const root = await mkdtemp(join(tmpdir(), "cadrega-empty-test-"));
  directories.push(root);
  await git(root, ["init", "-b", "main"]);
  const before = await snapshot(await environment(root), true);
  expect(before.head).toBeNull();
  expect(await stat(join(root, ".git/index")).catch(() => null)).toBeNull();
  await writeFile(join(root, "first.txt"), "first\n");
  await git(root, ["add", "."]);
  await git(root, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@invalid.example",
    "commit",
    "-m",
    "first user commit",
  ]);
  const after = await snapshot(await environment(root), true);
  expect(after.head).not.toBeNull();
  expect(await diffFiles(root, before.tree, after.tree)).toMatchObject([
    { path: "first.txt", additions: 1, deletions: 0 },
  ]);
});

it("backs off periodic snapshot reconciliation to 10 s when the watcher is active, and keeps 1 s when watcher setup fails", async () => {
  const { cwd } = await repo();

  // Active watcher -> 10 s periodic reconciliation.
  const activeRelease = vi.fn();
  const acquireOk = vi
    .spyOn(Watchers.prototype, "acquire")
    .mockResolvedValue(activeRelease);
  const activeService = new WorkspaceService();
  const activeSchedule = vi.spyOn(activeService as unknown as { schedule: () => void }, "schedule");
  try {
    await activeService.begin(cwd, "chat-ok", "run-ok", "turn-ok");
    // Flush watcher acquire microtask so the 10 s interval replaces the 1 s interval.
    await Promise.resolve();
    await Promise.resolve();
    expect(acquireOk).toHaveBeenCalledTimes(1);

    vi.useFakeTimers();
    await activeService.finish("run-ok");
    expect(activeRelease).toHaveBeenCalledTimes(1);
    activeSchedule.mockClear();
  } finally {
    vi.useRealTimers();
    await activeService.close();
  }

  // Test the actual interval cadence with fake timers already active before join().
  const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
  const serviceHealthy = new WorkspaceService();
  try {
    await serviceHealthy.begin(cwd, "chat-h", "run-h", "turn-h");
    await Promise.resolve();
    await Promise.resolve();
    const intervals = setIntervalSpy.mock.calls.map(([, ms]) => ms);
    expect(intervals).toContain(WATCHER_FALLBACK_UNWATCHED_MS);
    expect(intervals).toContain(WATCHER_FALLBACK_ACTIVE_MS);
    expect(WATCHER_FALLBACK_ACTIVE_MS).toBe(10_000);
    expect(WATCHER_FALLBACK_UNWATCHED_MS).toBe(1_000);
  } finally {
    await serviceHealthy.close();
  }

  // Failed watcher -> stays on 1 s reconciliation (never switches to 10 s).
  setIntervalSpy.mockClear();
  acquireOk.mockRejectedValueOnce(new Error("watcher unavailable"));
  const serviceFailed = new WorkspaceService();
  try {
    await serviceFailed.begin(cwd, "chat-f", "run-f", "turn-f");
    await Promise.resolve();
    await Promise.resolve();
    const intervals = setIntervalSpy.mock.calls.map(([, ms]) => ms);
    expect(intervals).toEqual([WATCHER_FALLBACK_UNWATCHED_MS]);
  } finally {
    await serviceFailed.close();
  }

  // gitSummary uses the lightweight countsOnly path and matches uncommitted counts.
  await writeFile(join(cwd, "file.txt"), "original\nline2\n");
  const summaryService = new WorkspaceService();
  const summarySpy = vi.spyOn(summaryService.review, "summary");
  const gitSum = await summaryService.gitSummary(cwd);
  expect(summarySpy).toHaveBeenCalledWith(
    { kind: "uncommitted", cwd },
    [],
    { countsOnly: true },
  );
  expect(gitSum).toMatchObject({
    branch: "main",
    files: 1,
    additions: 1,
    deletions: 0,
  });
});
