import { afterEach, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  currentPullRequest,
  parsePullRequestUrl,
  pullRequestVisual,
  type ChatPullRequest,
  type Conversation,
  type PullRequest,
  type PullRequestMap,
  type Push,
} from "@cadrega/contracts";
import {
  branchHead,
  branchPullRequest,
  checksOf,
  currentBranch,
  decodePullRequestList,
  matchesHead,
  pickLatest,
  processRunner,
  repositoryOfRemote,
  rollupChecks,
  type Runner,
} from "./github";
import { PullRequestService } from "./service";
import { GitHubError } from "./github";
import { runPullRequestTool, servePullRequestsMcp, PULL_REQUESTS_INSTRUCTION } from "./mcp";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { demo } from "../../../providers/src/demo";
import { Engine } from "../engine";
import { Database } from "../../../persistence/src/database";
import type { AsyncPersistence } from "../../../persistence/src/client";
import { WorkspaceService } from "../../../workspace/src/service";
import { git } from "../../../workspace/src/git";
import { TurnEmitter, type Adapter } from "../../../providers/src/types";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
async function temp(name: string) {
  const root = await mkdtemp(join(tmpdir(), `cadrega-pr-${name}-`));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  return root;
}

const raw = (over: Record<string, unknown> = {}) => ({
  number: 2,
  title: "feat: integra Meta Code via SDK Node in chat e Bot",
  url: "https://github.com/example-owner/Cadrega-3/pull/2",
  baseRefName: "codex/meta-code-base",
  headRefName: "codex/meta-code",
  state: "MERGED",
  isDraft: false,
  mergedAt: "2026-09-28T00:08:42Z",
  closedAt: "2026-09-28T00:08:42Z",
  createdAt: "2026-09-27T20:00:00Z",
  updatedAt: "2026-09-28T00:08:42Z",
  additions: 3094,
  deletions: 27,
  changedFiles: 41,
  author: { login: "example-owner" },
  isCrossRepository: false,
  headRepository: { name: "Cadrega-3", nameWithOwner: "example-owner/Cadrega-3" },
  headRepositoryOwner: { login: "example-owner" },
  ...over,
});
const pr = (over: Partial<PullRequest> = {}): PullRequest => ({
  url: "https://github.com/o/r/pull/1",
  host: "github.com",
  repository: "o/r",
  number: 1,
  title: "One",
  state: "open",
  isDraft: false,
  headBranch: "feature",
  baseBranch: "main",
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  author: null,
  createdAt: 1,
  updatedAt: 1,
  mergedAt: null,
  closedAt: null,
  syncedAt: 1,
  ...over,
});

// ── Decoding and choosing (T3 Code's gitHubPullRequests.ts, GitManager.ts) ──

it("decodes gh's list one entry at a time, a merge date meaning merged", () => {
  const list = decodePullRequestList(
    JSON.stringify([
      raw(),
      { number: "x" },
      raw({ number: 3, url: "https://github.com/example-owner/Cadrega-3/pull/3", state: "OPEN", mergedAt: null, isDraft: true }),
      // gh before 2.47: headRepository has no nameWithOwner.
      raw({ number: 4, url: "https://github.com/example-owner/Cadrega-3/pull/4", state: "CLOSED", mergedAt: "", headRepository: { name: "Cadrega-3" } }),
    ]),
    99,
  );
  expect(list.map((p) => [p.number, p.state, p.isDraft])).toEqual([
    [2, "merged", false],
    [3, "open", true],
    [4, "closed", false],
  ]);
  expect(list[0]).toMatchObject({
    repository: "example-owner/Cadrega-3",
    additions: 3094,
    deletions: 27,
    author: "example-owner",
    mergedAt: Date.parse("2026-09-28T00:08:42Z"),
    syncedAt: 99,
    headOwner: "example-owner",
  });
  expect(list[2]!.headRepository).toBe("example-owner/Cadrega-3");
});

it("matches a branch's head and prefers the open pull request", () => {
  const [merged, open, fork] = decodePullRequestList(
    JSON.stringify([
      raw({ updatedAt: "2026-09-28T10:00:00Z" }),
      raw({ number: 5, url: "https://github.com/example-owner/Cadrega-3/pull/5", state: "OPEN", mergedAt: null, updatedAt: "2026-09-27T10:00:00Z" }),
      raw({
        number: 6,
        url: "https://github.com/example-owner/Cadrega-3/pull/6",
        state: "OPEN",
        mergedAt: null,
        isCrossRepository: true,
        headRepository: { name: "Cadrega-3", nameWithOwner: "someone/Cadrega-3" },
        headRepositoryOwner: { login: "someone" },
      }),
    ]),
  );
  const head = {
    localBranch: "codex/meta-code",
    headBranch: "codex/meta-code",
    remoteName: "origin",
    headRepository: "example-owner/Cadrega-3",
    headOwner: "example-owner",
    isCrossRepository: false,
  };
  expect(matchesHead(merged!, head)).toBe(true);
  // A fork's pull request from a branch of the same name is not this branch's.
  expect(matchesHead(fork!, head)).toBe(false);
  expect(matchesHead(fork!, { ...head, headRepository: null, headOwner: null })).toBe(false);
  expect(matchesHead(fork!, { ...head, headRepository: "someone/Cadrega-3", headOwner: "someone", isCrossRepository: true })).toBe(true);
  // Updated earlier, still the one: an open pull request comes first.
  expect(pickLatest([merged!, open!])?.number).toBe(5);
  expect(pickLatest([merged!])?.number).toBe(2);
  expect(pickLatest([])).toBeNull();
});

it("reads remotes, addresses and checks as T3 Code does", () => {
  expect(repositoryOfRemote("git@github.com:o/r.git")).toBe("o/r");
  expect(repositoryOfRemote("https://github.com/o/r")).toBe("o/r");
  expect(repositoryOfRemote("https://x-access-token:abc@github.com/o/r.git")).toBe("o/r");
  expect(repositoryOfRemote("ssh://git@github.example.com:22/o/r.git")).toBe("o/r");
  expect(repositoryOfRemote("/local/path")).toBeNull();
  expect(parsePullRequestUrl("https://github.com/o/r/pull/12/files?x=1")).toEqual({
    host: "github.com",
    repository: "o/r",
    number: 12,
    url: "https://github.com/o/r/pull/12",
  });
  expect(parsePullRequestUrl("https://gitlab.com/o/r/pull/12")).toBeNull();
  expect(parsePullRequestUrl("https://github.com/o/r/issues/12")).toBeNull();
  // A re-run replaces its first run; the failure outranks what is still running.
  const checks = checksOf([
    { name: "test", workflowName: "CI", status: "COMPLETED", conclusion: "FAILURE", completedAt: "2026-09-28T10:00:00Z" },
    { name: "test", workflowName: "CI", status: "COMPLETED", conclusion: "SUCCESS", completedAt: "2026-09-28T11:00:00Z" },
    { name: "lint", workflowName: "CI", status: "IN_PROGRESS" },
    { context: "vercel", state: "SUCCESS" },
  ]);
  expect(checks.map((c) => [c.name, c.status])).toEqual([
    ["test", "success"],
    ["lint", "pending"],
    ["vercel", "success"],
  ]);
  expect(rollupChecks(checks)).toBe("pending");
  expect(rollupChecks([...checks, { name: "e2e", status: "failure", url: null }])).toBe("failing");
  expect(rollupChecks([])).toBeNull();
});

it("gives the glyph Codex's states and the sidebar Codex's pick", () => {
  expect(pullRequestVisual(pr({ state: "merged" }))).toBe("merged");
  expect(pullRequestVisual(pr({ isDraft: true }))).toBe("draft");
  expect(pullRequestVisual(pr())).toBe("open");
  expect(pullRequestVisual(pr({ checks: "passing", mergeable: "mergeable", mergeState: "CLEAN" }))).toBe("ready");
  expect(pullRequestVisual(pr({ checks: "passing", mergeable: "mergeable", mergeState: "BLOCKED" }))).toBe("successful");
  expect(pullRequestVisual(pr({ checks: "pending", mergeable: "unknown" }))).toBe("in_progress");
  expect(pullRequestVisual(pr({ checks: null, mergeable: "conflicting" }))).toBe("failing");
  const item = (p: PullRequest): ChatPullRequest => ({ source: "branch", pullRequest: p });
  const merged = item(pr({ url: "u/1", state: "merged", updatedAt: 30 })),
    draft = item(pr({ url: "u/2", isDraft: true, updatedAt: 20 })),
    open = item(pr({ url: "u/3", updatedAt: 10 }));
  expect(currentPullRequest([merged, draft, open])).toBe(open);
  expect(currentPullRequest([merged, draft])).toBe(draft);
  expect(currentPullRequest([merged])).toBe(merged);
  expect(currentPullRequest([])).toBeNull();
});

// ── A branch's pull request, in a real repository with gh stood in for ───

async function repository() {
  const root = await temp("repo");
  const origin = join(root, "origin.git"),
    cwd = join(root, "work");
  await git(root, ["init", "-q", "--bare", "-b", "main", origin]);
  await mkdir(cwd);
  await git(cwd, ["init", "-q", "-b", "main"]);
  await git(cwd, ["config", "user.name", "Test"]);
  await git(cwd, ["config", "user.email", "test@invalid.example"]);
  await writeFile(join(cwd, "a.txt"), "a\n");
  await git(cwd, ["add", "."]);
  await git(cwd, ["commit", "-q", "-m", "initial"]);
  await git(cwd, ["remote", "add", "origin", origin]);
  // gh reads the owner from the URL; the local bare repository stands behind it.
  await git(cwd, ["config", "remote.origin.pushurl", origin]);
  await git(cwd, ["push", "-q", "-u", "origin", "main"]);
  await git(cwd, ["remote", "set-head", "origin", "main"]);
  await git(cwd, ["config", "remote.origin.url", "https://github.com/o/r.git"]);
  return { root, cwd, origin };
}
function fakeGh(answer: (args: string[]) => unknown) {
  const calls: string[][] = [];
  const real = processRunner();
  const runner: Runner = {
    git: real.git,
    async gh(_cwd, args) {
      calls.push(args);
      return JSON.stringify(answer(args));
    },
  };
  return { runner, calls };
}

it("looks a published branch up under its upstream's name, and skips a local one", async () => {
  const { cwd, origin } = await repository();
  await git(cwd, ["switch", "-q", "-c", "feature"]);
  await git(cwd, ["push", "-q", "-u", origin, "feature:feature"]);
  // `push -u <path>` records the path as the remote; name it origin again.
  await git(cwd, ["config", "branch.feature.remote", "origin"]);
  await git(cwd, ["update-ref", "refs/remotes/origin/feature", "HEAD"]);
  const found = raw({ number: 7, url: "https://github.com/o/r/pull/7", headRefName: "feature", baseRefName: "main", state: "OPEN", mergedAt: null, headRepository: { name: "r", nameWithOwner: "o/r" }, headRepositoryOwner: { login: "o" } });
  const { runner, calls } = fakeGh(() => [found]);
  expect(await branchHead(runner, cwd, "feature")).toMatchObject({
    lookup: true,
    defaultBranch: "main",
    head: { headBranch: "feature", remoteName: "origin", headRepository: "o/r", isCrossRepository: false },
  });
  expect(await branchPullRequest(runner, cwd, "feature")).toMatchObject({ number: 7, state: "open", repository: "o/r" });
  expect(calls[0]).toEqual(expect.arrayContaining(["pr", "list", "--head", "feature", "--state", "all"]));
  // Never pushed: nothing to ask GitHub.
  await git(cwd, ["switch", "-q", "-c", "local-only"]);
  calls.length = 0;
  expect(await branchHead(runner, cwd, "local-only")).toEqual({ lookup: false, reason: "unpublished" });
  expect(await branchPullRequest(runner, cwd, "local-only")).toBeNull();
  expect(calls).toEqual([]);
  // A branch cut from origin/main tracks its base: not its head, so no lookup.
  await git(cwd, ["switch", "-q", "-c", "from-main", "--track", "origin/main"]);
  expect(await branchHead(runner, cwd, "from-main")).toEqual({ lookup: false, reason: "unpublished" });
  expect(await currentBranch(runner, cwd)).toEqual({ worktree: expect.stringMatching(/work$/), branch: "from-main" });
});

it("shows no merged pull request on the default branch, an open one yes", async () => {
  const { cwd } = await repository();
  const merged = raw({ number: 8, url: "https://github.com/o/r/pull/8", headRefName: "main", baseRefName: "release", headRepository: { name: "r", nameWithOwner: "o/r" }, headRepositoryOwner: { login: "o" } });
  expect(await branchPullRequest(fakeGh(() => [merged]).runner, cwd, "main")).toBeNull();
  const open = { ...merged, state: "OPEN", mergedAt: null };
  expect(await branchPullRequest(fakeGh(() => [open]).runner, cwd, "main")).toMatchObject({ number: 8, state: "open" });
});

// ── The service: grouping, persistence, removal, failures ───────────────────

function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}
async function service(dataDir: string, options: Partial<ConstructorParameters<typeof PullRequestService>[0]> = {}) {
  const pushes: PullRequestMap[] = [];
  const s = new PullRequestService({
    dataDir,
    lookup: async () => null,
    exists: async () => true,
    startDelay: 0,
    ...options,
  });
  s.listeners.add((push) => pushes.push(push.conversations));
  await s.start();
  cleanup.push(() => s.close());
  return { s, pushes };
}
const wait = (ms = 20) => new Promise((done) => setTimeout(done, ms));

it("reads each branch once for every chat on it, and pushes the chats' lists", async () => {
  const dataDir = await temp("service");
  const lookups: string[] = [];
  const { s, pushes } = await service(dataDir, {
    history: async () => [
      { conversationId: "a", worktree: "/w", branch: "feature", at: 1 },
      { conversationId: "b", worktree: "/w", branch: "feature", at: 2 },
      { conversationId: "c", worktree: "/w", branch: "main", at: 3 },
    ],
    lookup: async (_cwd, branch) => {
      lookups.push(branch);
      return branch === "feature" ? pr({ headBranch: "feature" }) : null;
    },
  });
  await wait();
  await s.idle();
  expect(lookups.sort()).toEqual(["feature", "main"]);
  expect(Object.keys(s.snapshot()).sort()).toEqual(["a", "b"]);
  expect(s.snapshot().a).toEqual([{ source: "branch", branch: "feature", pullRequest: expect.objectContaining({ number: 1 }) }]);
  expect(pushes.at(-1)).toEqual(s.snapshot());
});

it("keeps a removed pull request away, across a restart, and the last known one on failure", async () => {
  const dataDir = await temp("service");
  const time = clock();
  let fail = false;
  const first = await service(dataDir, {
    now: time.now,
    history: async () => [{ conversationId: "a", worktree: "/w", branch: "feature", at: 1 }],
    lookup: async () => {
      if (fail) throw new Error("rate limited");
      return pr();
    },
  });
  await wait();
  await first.s.idle();
  expect(first.s.snapshot().a).toHaveLength(1);
  // A failed read keeps what was known, and waits before asking again.
  fail = true;
  time.advance(2 * 60_000);
  first.s.refresh("a");
  await first.s.idle();
  expect(first.s.snapshot().a).toHaveLength(1);
  first.s.dismiss("a", "https://github.com/o/r/pull/1/files");
  await wait(80);
  expect(first.s.snapshot().a).toBeUndefined();
  expect(first.pushes.at(-1)).toEqual({ a: [] });
  await first.s.close();
  const saved = JSON.parse(await readFile(join(dataDir, "pull-requests.json"), "utf8"));
  expect(saved.dismissed).toEqual({ a: ["https://github.com/o/r/pull/1"] });
  fail = false;
  const second = await service(dataDir, { now: time.now, lookup: async () => pr() });
  // Known at once from disk, and still removed.
  expect(second.s.snapshot()).toEqual({});
  expect(() => second.s.dismiss("a", "not a pull request")).toThrow();
});

it("reads again what someone looks at, but never a merged pull request", async () => {
  const dataDir = await temp("service");
  const time = clock();
  let state: PullRequest["state"] = "open";
  let reads = 0;
  const { s } = await service(dataDir, {
    now: time.now,
    history: async () => [{ conversationId: "a", worktree: "/w", branch: "feature", at: 1 }],
    lookup: async () => {
      reads++;
      return pr({ state });
    },
    details: async () => ({ checks: "passing", mergeable: "mergeable", mergeState: "CLEAN" }),
  });
  await wait();
  await s.idle();
  expect(reads).toBe(1);
  expect(s.snapshot().a![0]!.pullRequest).toMatchObject({ checks: "passing", mergeState: "CLEAN" });
  s.refresh("a");
  await s.idle();
  expect(reads).toBe(1);
  time.advance(61_000);
  state = "merged";
  s.refresh("a");
  await s.idle();
  expect(reads).toBe(2);
  time.advance(10 * 60_000);
  s.refresh("a");
  await s.idle();
  expect(reads).toBe(2);
  // Forced (the end of a turn on it), even a merged one is read again.
  s.refresh("a", true);
  await s.idle();
  expect(reads).toBe(3);
});

it("adds the branch a turn ended on, and reads it", async () => {
  const dataDir = await temp("service");
  const { s } = await service(dataDir, {
    current: async () => ({ worktree: "/w", branch: "made-in-turn" }),
    lookup: async (_cwd, branch) => (branch === "made-in-turn" ? pr({ headBranch: branch }) : null),
  });
  s.observe("a", "/w", "main");
  await s.turnEnded("a", "/w/sub");
  await s.idle();
  await wait(80);
  expect(s.snapshot().a?.map((c) => c.branch)).toEqual(["made-in-turn"]);
  expect((await s.context("a", "https://github.com/o/r/pull/1")).name).toBe("PR #1.md");
  await expect(s.context("b", "https://github.com/o/r/pull/1")).rejects.toThrow();
});

// ── Through the engine: a turn's branch becomes the chat's pull request ─────

it("finds a chat's pull request from its turn and serves the commands", async () => {
  const root = await temp("engine");
  const cwd = join(root, "repo");
  await mkdir(cwd);
  await git(cwd, ["init", "-q", "-b", "feature"]);
  await git(cwd, ["config", "user.name", "Test"]);
  await git(cwd, ["config", "user.email", "test@invalid.example"]);
  await writeFile(join(cwd, "a.txt"), "a\n");
  await git(cwd, ["add", "."]);
  await git(cwd, ["commit", "-q", "-m", "initial"]);
  const db = new Database(join(root, "test.sqlite"));
  const storage = Object.fromEntries(
    ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "workspaceDiff", "workspaceBranches"].map(
      (method) => [method, async (...args: any[]) => (db as any)[method](...args)],
    ),
  ) as AsyncPersistence;
  const adapter: Adapter = async (c) => {
    const emitter = new TurnEmitter(c);
    emitter.session("native");
    await writeFile(join(c.cwd, "a.txt"), "b\n");
    emitter.start("answer", "assistant", "Answer", "done");
    emitter.complete("answer");
  };
  const branches: string[] = [];
  const pullRequests = new PullRequestService({
    dataDir: root,
    startDelay: 60_000,
    lookup: async (_worktree, branch) => {
      branches.push(branch);
      return pr({ headBranch: branch, url: "https://github.com/o/r/pull/9", number: 9 });
    },
    current: (folder) => currentBranch(processRunner(), folder),
    history: () => storage.workspaceBranches(),
  });
  await pullRequests.start();
  const workspace = new WorkspaceService((diff) => engine.workspaceUpdated(diff));
  const engine = new Engine(storage, { codex: adapter }, {
    defaultCwd: root,
    workspaceService: workspace,
    pullRequests,
    history: () => ({ instruction: "", env: {}, revoke() {} }),
  });
  cleanup.unshift(async () => {
    await engine.close();
    await pullRequests.close();
    await workspace.close();
    db.close();
  });
  const pushes: Push[] = [];
  engine.listeners.add((push) => pushes.push(push));
  await engine.init();
  const conversation = (await engine.request({ method: "conversation.create", cwd, provider: "codex" })) as Conversation;
  await engine.request({ method: "run.start", conversationId: conversation.id, text: "go" });
  await engine.runs.get(conversation.id)?.done;
  await engine.flush();
  await wait(50);
  await pullRequests.idle();
  expect(branches).toContain("feature");
  const pushed = pushes.filter((p) => p.type === "pullRequests").at(-1);
  expect(pushed).toMatchObject({ type: "pullRequests", conversations: { [conversation.id]: [{ source: "branch", branch: "feature" }] } });
  const boot = (await engine.request({ method: "bootstrap" })) as { pullRequests?: PullRequestMap };
  expect(boot.pullRequests?.[conversation.id]?.[0]?.pullRequest.number).toBe(9);
  expect(await engine.request({ method: "pullRequests.refresh", conversationId: conversation.id })).toEqual({ refreshing: true });
  const context = (await engine.request({
    method: "pullRequests.context",
    conversationId: conversation.id,
    url: "https://github.com/o/r/pull/9",
  })) as { name: string; text: string };
  expect(context.name).toBe("PR #9.md");
  expect(context.text).toContain("https://github.com/o/r/pull/9");
  await engine.request({ method: "pullRequests.dismiss", conversationId: conversation.id, url: "https://github.com/o/r/pull/9" });
  await wait(80);
  expect(pullRequests.snapshot()[conversation.id]).toBeUndefined();
  // The journal knows the branch too: a new service finds it without a turn.
  expect(await storage.workspaceBranches()).toEqual([
    { conversationId: conversation.id, worktree: expect.stringMatching(/repo$/), branch: "feature", at: expect.any(Number) },
  ]);
});

// ── The agent's tools: links by address, the MCP server, through the engine ─

/** GitHub stood in for: the pull requests it knows, by number. */
function github(known: Record<number, Partial<PullRequest>>, reads: string[] = []) {
  return async (url: string) => {
    reads.push(url);
    const n = Number(/\/pull\/(\d+)/.exec(url)?.[1]);
    const over = known[n];
    if (!over) throw new GitHubError("not-found", "Could not resolve to a PullRequest");
    return pr({ url: `https://github.com/Owner/Repo/pull/${n}`, repository: "Owner/Repo", number: n, title: `PR ${n}`, ...over });
  };
}

it("links a pull request by its address, whatever case, and refuses one GitHub does not know", async () => {
  const dataDir = await temp("links");
  const reads: string[] = [];
  const { s, pushes } = await service(dataDir, { view: github({ 9: { state: "open" } }, reads) });
  const linked = await s.link("a", "https://github.com/owner/repo/pull/9/files", "agent", dataDir);
  expect(linked).toMatchObject({ pending: false, pullRequest: { number: 9, repository: "Owner/Repo" } });
  expect(s.listOf("a")).toEqual([{ source: "agent", pullRequest: expect.objectContaining({ number: 9, title: "PR 9" }) }]);
  // The same one again, in another case: one row, no second read within the floor.
  await s.link("a", "https://github.com/OWNER/REPO/pull/9", "agent", dataDir);
  expect(s.listOf("a")).toHaveLength(1);
  expect(reads).toHaveLength(1);
  await expect(s.link("a", "https://github.com/owner/repo/pull/404", "agent", dataDir)).rejects.toThrow(/does not know/);
  await expect(s.link("a", "https://gitlab.com/o/r/-/merge_requests/1", "agent", dataDir)).rejects.toThrow(/Not a GitHub/);
  expect(s.listOf("a").map((c) => c.pullRequest.number)).toEqual([9]);
  await wait(80);
  expect(pushes.at(-1)?.a?.map((c) => c.source)).toEqual(["agent"]);
});

it("keeps a link pending while GitHub cannot be read, pauses the sweep, then fills it in", async () => {
  const dataDir = await temp("pending");
  const time = clock();
  let down = true;
  let reads = 0;
  const { s } = await service(dataDir, {
    now: time.now,
    view: async (url) => {
      reads++;
      if (down) throw new GitHubError("rate-limit", "API rate limit exceeded");
      return github({ 5: { state: "merged", mergedAt: 1 } })(url);
    },
  });
  const linked = await s.link("a", "https://github.com/o/r/pull/5", "agent", dataDir);
  expect(linked).toMatchObject({ pending: true, pullRequest: null, note: expect.stringMatching(/rate-limit/) });
  expect(s.listOf("a")).toEqual([{ source: "agent", pending: true, pullRequest: expect.objectContaining({ number: 5, title: "" }) }]);
  expect(s.diagnostics().paused).toBe(true);
  // Rate limited: the sweep asks nothing until the pause is over.
  time.advance(5 * 60_000);
  s.sweepNow();
  await s.idle(false);
  expect(reads).toBe(1);
  down = false;
  time.advance(11 * 60_000);
  s.sweepNow();
  await s.idle(false);
  expect(reads).toBe(2);
  expect(s.listOf("a")).toEqual([{ source: "agent", pullRequest: expect.objectContaining({ number: 5, state: "merged" }) }]);
  // Merged is final: the sweep never reads it again.
  time.advance(24 * 60 * 60_000);
  s.sweepNow();
  await s.idle(false);
  expect(reads).toBe(2);
});

it("waits longer and longer while GitHub cannot be reached, a probe at a time, until one read succeeds", async () => {
  const dataDir = await temp("offline");
  const time = clock();
  let down = true;
  const reads: string[] = [];
  const { s } = await service(dataDir, {
    now: time.now,
    history: async () => [1, 2, 3, 4, 5, 6].map((n) => ({ conversationId: "a", worktree: "/w", branch: `b${n}`, at: time.now() })),
    lookup: async (_cwd, branch) => {
      reads.push(branch);
      if (down) throw new GitHubError("failed", "error connecting to api.github.com");
      return pr({ url: `https://github.com/o/r/pull/${branch.slice(1)}`, number: +branch.slice(1), state: "merged", headBranch: branch });
    },
  });
  const sweep = async (after: number) => {
    time.advance(after);
    s.sweepNow();
    await s.idle(false);
    return reads.length;
  };
  await wait();
  await s.idle(false);
  // The first sweep asks for four, two at a time: both fail, and the two behind them wait.
  expect(reads).toHaveLength(2);
  expect(s.diagnostics().paused).toBe(true);
  // Two failures: two minutes, then one probe; four minutes, then one more.
  expect(await sweep(119_000)).toBe(2);
  expect(await sweep(2_000)).toBe(3);
  expect(await sweep(239_000)).toBe(3);
  expect(await sweep(2_000)).toBe(4);
  // Back: the probe is answered, and the next sweep is a whole one again.
  down = false;
  expect(await sweep(8 * 60_000 + 1_000)).toBe(5);
  expect(s.diagnostics().paused).toBe(false);
  expect(await sweep(60_000)).toBe(6);
  // The four that failed are asked again when their idle tier says, not at their back-off.
  expect(await sweep(10 * 60_000)).toBe(6);
  expect(await sweep(30 * 60_000)).toBe(10);
  expect(Object.keys(s.snapshot())).toEqual(["a"]);
  expect(s.snapshot().a).toHaveLength(6);
});

it("asks a failing branch again no sooner than its idle tier, and one nobody touched for a month only when looked at", async () => {
  const dataDir = await temp("idle");
  const DAY = 24 * 60 * 60_000;
  const time = clock(100 * DAY);
  const reads: string[] = [];
  const { s } = await service(dataDir, {
    now: time.now,
    history: async () => [
      { conversationId: "a", worktree: "/w", branch: "old", at: time.now() - 40 * DAY },
      { conversationId: "b", worktree: "/w", branch: "week", at: time.now() - 3 * DAY },
    ],
    lookup: async (_cwd, branch) => {
      reads.push(branch);
      throw new Error("gh returned something else");
    },
  });
  const sweep = async (after: number) => {
    time.advance(after);
    s.sweepNow();
    await s.idle(false);
  };
  await wait();
  await s.idle(false);
  expect(reads.sort()).toEqual(["old", "week"]);
  // Past every back-off (15 minutes at most), neither is due: no pause either, GitHub answered.
  await sweep(16 * 60_000);
  await sweep(60 * 60_000);
  expect(reads).toHaveLength(2);
  expect(s.diagnostics().paused).toBe(false);
  // A branch worked on this week, with no pull request known: every two hours.
  await sweep(45 * 60_000);
  expect(reads.slice(2)).toEqual(["week"]);
  await sweep(3 * DAY);
  expect(reads.slice(2)).toEqual(["week", "week"]);
  // The month-old one is read when someone looks.
  s.refresh("a");
  await s.idle(false);
  expect(reads.slice(2)).toEqual(["week", "week", "old"]);
});

it("joins a link and a branch that found the same pull request, and lets a new link undo a removal", async () => {
  const dataDir = await temp("merge");
  const time = clock();
  const { s } = await service(dataDir, {
    now: time.now,
    history: async () => [{ conversationId: "a", worktree: "/w", branch: "feature", at: 1 }],
    lookup: async () => pr({ url: "https://github.com/o/r/pull/1", syncedAt: time.now() }),
    view: async () => pr({ url: "https://github.com/o/r/pull/1", syncedAt: time.now() }),
  });
  s.sweepNow();
  await s.idle(false);
  time.advance(60_000);
  await s.link("a", "https://github.com/O/R/pull/1", "agent", dataDir);
  expect(s.listOf("a")).toEqual([{ source: "agent", branch: "feature", pullRequest: expect.objectContaining({ number: 1 }) }]);
  // "Rimuovi": gone from the link and from the branch alike.
  s.dismiss("a", "https://github.com/o/r/pull/1");
  expect(s.listOf("a")).toEqual([]);
  time.advance(60_000);
  // The agent links it again later: the latest choice wins.
  await s.link("a", "https://github.com/o/r/pull/1", "agent", dataDir);
  expect(s.listOf("a")).toHaveLength(1);
});

it("keeps a damaged state file aside and forgets the chats that are gone", async () => {
  const dataDir = await temp("damaged");
  await writeFile(join(dataDir, "pull-requests.json"), '{"version":1,"seen":');
  const { s } = await service(dataDir, { view: github({ 1: {}, 2: {} }) });
  const { readdir } = await import("node:fs/promises");
  expect((await readdir(dataDir)).some((f) => f.startsWith("pull-requests.json.damaged-"))).toBe(true);
  await s.link("a", "https://github.com/o/r/pull/1", "agent", dataDir);
  await s.link("b", "https://github.com/o/r/pull/2", "manual", dataDir);
  s.observe("b", "/w", "feature");
  expect(s.diagnostics()).toMatchObject({ chats: 2, links: 2 });
  s.retain(["a"]);
  expect(Object.keys(s.snapshot())).toEqual(["a"]);
  expect(s.diagnostics()).toMatchObject({ chats: 1, links: 1, entries: 1 });
});

it("serves the tools over MCP to the token's chat only", async () => {
  const dataDir = await temp("mcp");
  const { s } = await service(dataDir, { view: github({ 7: { state: "open", isDraft: true } }) });
  const server = await servePullRequestsMcp(s);
  cleanup.unshift(() => server.close());
  const grant = server.issue({ conversationId: "a", cwd: dataDir });
  const client = new McpClient({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(grant.access.url), { requestInit: { headers: { Authorization: `Bearer ${grant.access.token}` } } }));
  const tools = await client.listTools();
  expect(tools.tools.map((t) => t.name)).toEqual(["link_pull_request", "list_pull_requests", "unlink_pull_request"]);
  expect(tools.tools[0]!.description).toMatch(/After successfully creating a pull request, always call this tool/);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return { error: !!result.isError, value: (result.content as { text: string }[])[0]!.text };
  };
  const linked = await call("link_pull_request", { url: "https://github.com/owner/repo/pull/7" });
  expect(linked.error).toBe(false);
  expect(JSON.parse(linked.value)).toMatchObject({ linked: true, number: 7, state: "draft", attached: "agent" });
  expect(JSON.parse((await call("list_pull_requests")).value).pullRequests).toHaveLength(1);
  expect((await call("link_pull_request", { url: "not a url" })).error).toBe(true);
  expect((await call("link_pull_request", {})).error).toBe(true);
  expect(JSON.parse((await call("unlink_pull_request", { url: "https://github.com/owner/repo/pull/7" })).value)).toMatchObject({ unlinked: true });
  expect(s.listOf("a")).toEqual([]);
  await client.close();
  // Another token, a revoked one, a page's origin: nothing.
  const post = (token: string, headers: Record<string, string> = {}) =>
    fetch(grant.access.url, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  expect((await post("nope")).status).toBe(403);
  expect((await post(grant.access.token, { Origin: "https://evil.example" })).status).toBe(403);
  grant.revoke();
  expect((await post(grant.access.token)).status).toBe(403);
  expect(server.diagnostics().tokens).toBe(0);
  expect(PULL_REQUESTS_INSTRUCTION).toMatch(/link_pull_request/);
  await expect(runPullRequestTool(s, { conversationId: "a", cwd: dataDir }, "merge_pull_request", {})).rejects.toThrow(/Unknown tool/);
});

it("gives a chat's agent the tools for its turn, and shows what it links", async () => {
  const root = await temp("engine-agent");
  const db = new Database(join(root, "test.sqlite"));
  const storage = Object.fromEntries(
    ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "workspaceDiff", "workspaceBranches"].map(
      (method) => [method, async (...args: any[]) => (db as any)[method](...args)],
    ),
  ) as AsyncPersistence;
  const pullRequests = new PullRequestService({ dataDir: root, startDelay: 60_000, lookup: async () => null, view: github({ 9: { state: "open" } }) });
  await pullRequests.start();
  const mcp = await servePullRequestsMcp(pullRequests);
  const instructions: string[] = [];
  const engine = new Engine(
    storage,
    {
      demo: async (c) => {
        instructions.push(c.instruction);
        return demo(c);
      },
    },
    { defaultCwd: root, pullRequests, pullRequestsMcp: mcp, history: () => ({ instruction: "", env: {}, revoke() {} }) },
  );
  cleanup.unshift(async () => {
    await engine.close();
    await mcp.close();
    await pullRequests.close();
    db.close();
  });
  const pushes: Push[] = [];
  engine.listeners.add((push) => pushes.push(push));
  await engine.init();
  const conversation = (await engine.request({ method: "conversation.create", cwd: root, provider: "demo" })) as Conversation;
  const turn = async (text: string) => {
    await engine.request({ method: "run.start", conversationId: conversation.id, text });
    await engine.runs.get(conversation.id)?.done;
    await engine.flush();
    await wait(80);
  };
  await turn("collega la PR https://github.com/owner/repo/pull/9");
  expect(instructions[0]).toContain(PULL_REQUESTS_INSTRUCTION);
  expect(pushes.filter((p) => p.type === "pullRequests").at(-1)).toMatchObject({
    conversations: { [conversation.id]: [{ source: "agent", pullRequest: { number: 9, title: "PR 9" } }] },
  });
  // The token lived for the turn only.
  expect(mcp.diagnostics().tokens).toBe(0);
  await turn("collega la PR https://github.com/owner/repo/pull/404");
  const page = (await engine.request({ method: "timeline.page", conversationId: conversation.id })) as { items: { title: string; status: string; text: string }[] };
  const failed = page.items.filter((i) => i.title === "cadrega_pull_requests.link_pull_request").at(-1)!;
  expect(failed).toMatchObject({ status: "failed" });
  expect(failed.text).toMatch(/does not know/);
  expect(pullRequests.listOf(conversation.id).map((c) => c.pullRequest.number)).toEqual([9]);
  await turn("scollega la PR https://github.com/owner/repo/pull/9");
  expect(pullRequests.listOf(conversation.id)).toEqual([]);
  expect(pushes.filter((p) => p.type === "pullRequests").at(-1)).toEqual({ type: "pullRequests", conversations: { [conversation.id]: [] } });
  // The person links one from the app.
  await engine.request({ method: "pullRequests.link", conversationId: conversation.id, url: "https://github.com/owner/repo/pull/9" });
  expect(pullRequests.listOf(conversation.id)).toEqual([{ source: "manual", pullRequest: expect.objectContaining({ number: 9 }) }]);
});
