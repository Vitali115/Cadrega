import { afterEach, expect, it, vi } from "vitest";
import type { Client } from "@cadrega/client";
import type {
  DiffScope,
  Push,
  ReviewFile,
  ReviewFilePatch,
  ReviewSummary,
  WorkspaceChangedPush,
  WorkspaceDiff,
} from "@cadrega/contracts";
import {
  LIVE_REFRESH_MS,
  PATCH_CONCURRENCY,
  SAFETY_REFRESH_MS,
  ReviewStore,
  isReviewCancel,
  latestChangedRun,
  reviewScopeKey,
  toDiffScope,
} from "../../../apps/renderer/src/code/reviewStore";
import { Cell } from "./cell";

afterEach(() => vi.useRealTimers());

const A = "a".repeat(40),
  B = "b".repeat(40),
  C = "c".repeat(40);

function summary(key: string, files: Partial<ReviewFile>[] = []): ReviewSummary {
  return {
    key,
    from: "x",
    to: "WORKTREE",
    root: "/repo",
    worktree: "/repo",
    files: files.map((f) => ({
      path: "a.ts",
      kind: "modify",
      binary: false,
      additions: 1,
      deletions: 1,
      ...f,
    })) as ReviewFile[],
    additions: 1,
    deletions: 1,
    branch: "main",
    head: "h",
  };
}

interface Deferred {
  command: Record<string, unknown>;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}
/** A client whose requests wait until the test answers them. */
function fakeClient() {
  const calls: Deferred[] = [];
  const watchers = new Map<string, Set<(c: WorkspaceChangedPush) => void>>();
  const released: string[] = [];
  const client = {
    pushes: new Set<(p: Push) => void>(),
    diffs: new Map<string, Cell<WorkspaceDiff | null>>(),
    request: vi.fn(
      (command: Record<string, unknown>) =>
        new Promise((resolve, reject) => calls.push({ command, resolve, reject })),
    ),
    watchFolder: vi.fn((cwd: string, listener: (c: WorkspaceChangedPush) => void) => {
      let set = watchers.get(cwd);
      if (!set) watchers.set(cwd, (set = new Set()));
      set.add(listener);
      return () => {
        set!.delete(listener);
        released.push(cwd);
      };
    }),
  };
  const push = (p: Push) => {
    for (const fn of client.pushes) fn(p);
  };
  const changed = (cwd: string) => {
    for (const fn of watchers.get(cwd) ?? []) fn({ type: "workspace.changed", cwd });
  };
  return { client: client as unknown as Client, raw: client, calls, push, changed, watchers, released };
}
const diffEvent = (runId: string, revision: number, state: WorkspaceDiff["state"]): Push => ({
  type: "events",
  events: [
    {
      type: "workspace.diff",
      conversationId: "c1",
      seq: revision,
      diff: {
        conversationId: "c1",
        runId,
        turnId: "t",
        revision,
        state,
        attribution: "workspace-observed",
        files: 1,
        additions: 1,
        deletions: 0,
        binaryFiles: 0,
        updatedAt: revision,
      },
    } as never,
  ],
});
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

it("turns UI levels into RPC scopes only when the chat has what they need", () => {
  expect(toDiffScope({ kind: "turn", conversationId: "c", runId: "r" })).toEqual({
    kind: "turn",
    conversationId: "c",
    runId: "r",
  });
  expect(toDiffScope({ kind: "turn", conversationId: "c" })).toBeNull();
  expect(toDiffScope({ kind: "chat", cwd: "/x" })).toBeNull();
  expect(toDiffScope({ kind: "chat", conversationId: "c", cwd: "/x" })).toEqual({
    kind: "chat",
    conversationId: "c",
  });
  expect(toDiffScope({ kind: "staged", cwd: "/x", conversationId: "c" })).toEqual({
    kind: "staged",
    cwd: "/x",
  });
  expect(toDiffScope({ kind: "unstaged" })).toBeNull();
  expect(toDiffScope({ kind: "branch", cwd: "/x", base: "origin/main" })).toEqual({
    kind: "branch",
    cwd: "/x",
    base: "origin/main",
  });
  expect(toDiffScope({ kind: "branch", cwd: "/x", base: "-x" })).toEqual({ kind: "branch", cwd: "/x" });
  expect(reviewScopeKey({ kind: "branch", cwd: "/x" })).not.toBe(
    reviewScopeKey({ kind: "branch", cwd: "/x", base: "main" }),
  );
});

it("finds the latest turn that changed files", () => {
  const { client, raw } = fakeClient();
  const diff = (runId: string, files: number, updatedAt: number, conversationId = "c1") =>
    new Cell({ runId, files, updatedAt, conversationId } as WorkspaceDiff);
  raw.diffs.set("r1", diff("r1", 2, 1));
  raw.diffs.set("r2", diff("r2", 0, 3));
  raw.diffs.set("r3", diff("r3", 1, 2));
  raw.diffs.set("r4", diff("r4", 1, 9, "other"));
  expect(latestChangedRun(client, "c1")).toBe("r3");
  expect(latestChangedRun(client, "nope")).toBeNull();
});

it("shares one summary per scope, keeps it through refreshes and holds a lease only while shown", async () => {
  vi.useFakeTimers();
  const { client, calls, changed, released, raw } = fakeClient();
  const store = new ReviewStore(client);
  const scope: DiffScope = { kind: "uncommitted", cwd: "/repo" };
  const first = store.get(scope);
  expect(first).toMatchObject({ summary: null, loading: true, error: null });
  expect(store.get(scope)).toBe(first);
  const a = vi.fn(),
    b = vi.fn();
  const offA = store.subscribe(scope, a);
  const offB = store.subscribe({ kind: "uncommitted", cwd: "/repo" }, b);
  expect(raw.watchFolder).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(0);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.command).toEqual({ method: "review.summary", scope });
  const s1 = summary("k1");
  calls[0]!.resolve(s1);
  await flush();
  expect(store.get(scope)).toMatchObject({ summary: s1, loading: false });
  expect(a).toHaveBeenCalledTimes(1);
  expect(b).toHaveBeenCalledTimes(1);

  // A burst of folder notices is one request; the same answer changes nothing.
  changed("/repo");
  changed("/repo");
  await vi.advanceTimersByTimeAsync(0);
  expect(calls).toHaveLength(2);
  calls[1]!.resolve(summary("k1"));
  await flush();
  expect(store.get(scope).summary).toBe(s1);
  expect(a).toHaveBeenCalledTimes(1);

  // A failure keeps the last answer.
  changed("/repo");
  await vi.advanceTimersByTimeAsync(0);
  calls[2]!.reject(new Error("git failed"));
  await flush();
  expect(store.get(scope)).toMatchObject({ summary: s1, error: "git failed", loading: false });

  offA();
  expect(released).toEqual([]);
  offB();
  expect(released).toEqual(["/repo"]);
  // Nobody shows it: notices are gone, and the safety net stops.
  await vi.advanceTimersByTimeAsync(SAFETY_REFRESH_MS * 2);
  expect(calls).toHaveLength(3);
  // The next viewer sees the old answer at once and checks again.
  store.subscribe(scope, vi.fn());
  expect(store.get(scope).summary).toBe(s1);
  await vi.advanceTimersByTimeAsync(0);
  expect(calls).toHaveLength(4);
});

it("refreshes through the safety net every 30 s while subscribed, never faster", async () => {
  vi.useFakeTimers();
  const { client, calls } = fakeClient();
  const store = new ReviewStore(client);
  const scope: DiffScope = { kind: "staged", cwd: "/repo" };
  store.subscribe(scope, vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  calls[0]!.resolve(summary("k"));
  await vi.advanceTimersByTimeAsync(SAFETY_REFRESH_MS - 1);
  expect(calls).toHaveLength(1);
  // The net's tick schedules the request on a timer of its own.
  await vi.advanceTimersByTimeAsync(2);
  expect(calls).toHaveLength(2);
  // A request out while another notice comes: one more after it, not two at once.
  store.refresh(scope);
  await vi.advanceTimersByTimeAsync(0);
  expect(calls).toHaveLength(2);
  calls[1]!.resolve(summary("k"));
  await vi.advanceTimersByTimeAsync(0);
  expect(calls).toHaveLength(3);
});

it("follows workspace.diff pushes for turn and chat scopes, at most every 400 ms while live", async () => {
  vi.useFakeTimers();
  const { client, calls, push, raw } = fakeClient();
  const store = new ReviewStore(client);
  const turn: DiffScope = { kind: "turn", conversationId: "c1", runId: "r1" };
  const chat: DiffScope = { kind: "chat", conversationId: "c1" };
  const other: DiffScope = { kind: "turn", conversationId: "c1", runId: "r0" };
  const listener = vi.fn();
  store.subscribe(turn, listener);
  store.subscribe(chat, vi.fn());
  store.subscribe(other, vi.fn());
  expect(raw.watchFolder).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(0);
  expect(calls).toHaveLength(3);
  for (const call of calls) call.resolve(summary("k0"));
  await flush();

  push(diffEvent("r1", 1, "live"));
  expect(store.get(turn).live).toBe(true);
  expect(store.get(chat).live).toBe(true);
  expect(store.get(other).live).toBe(false);
  // The first answers were asked at 0 ms: the live window holds these back.
  await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS - 1);
  expect(calls).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(1);
  // The turn and the chat, not the other turn.
  expect(calls.map((c) => (c.command.scope as DiffScope).kind)).toEqual([
    "turn",
    "chat",
    "turn",
    "turn",
    "chat",
  ]);
  calls[3]!.resolve(summary("k1"));
  calls[4]!.resolve(summary("k1"));
  await flush();
  // A duplicate revision is ignored; a newer one waits for the 400 ms window.
  push(diffEvent("r1", 1, "live"));
  push(diffEvent("r1", 2, "live"));
  await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS - 50);
  expect(calls).toHaveLength(5);
  await vi.advanceTimersByTimeAsync(50);
  expect(calls).toHaveLength(7);
  calls[5]!.resolve(summary("k2"));
  calls[6]!.resolve(summary("k2"));
  await flush();
  // The turn ends: no longer live, refreshed once more without the throttle.
  push(diffEvent("r1", 3, "complete"));
  expect(store.get(turn).live).toBe(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(calls).toHaveLength(9);
  // A reconnect may have lost events: everything shown is asked again.
  calls[7]!.resolve(summary("k3"));
  calls[8]!.resolve(summary("k3"));
  await flush();
  push({ type: "reset" });
  await vi.advanceTimersByTimeAsync(0);
  expect(calls).toHaveLength(12);
});

it("queues patches four at a time, by priority, with dedupe, cancellation and a shared cache", async () => {
  vi.useFakeTimers();
  const { client, calls } = fakeClient();
  const store = new ReviewStore(client);
  const turn: DiffScope = { kind: "turn", conversationId: "c1", runId: "r1" };
  const chat: DiffScope = { kind: "chat", conversationId: "c1" };
  const file = (n: number): Partial<ReviewFile> & { path: string; kind: ReviewFile["kind"] } => ({
    path: `f${n}.ts`,
    kind: "modify",
    oldId: A,
    newId: n % 2 ? B : C,
  });
  const done: string[] = [];
  const ask = (n: number, priority: "background" | "visible" | "hover", signal?: AbortSignal) =>
    store
      .patch(turn, "k", file(n), { priority, signal })
      .then((p) => done.push(p.path))
      .catch((e) => done.push(isReviewCancel(e) ? `cancel:${n}` : `error:${n}`));
  for (let n = 0; n < 6; n++) void ask(n, "background");
  const controller = new AbortController();
  void ask(6, "background", controller.signal);
  void ask(7, "hover");
  void ask(7, "hover");
  expect(calls).toHaveLength(PATCH_CONCURRENCY);
  expect(store.queueStats).toMatchObject({ running: 4, queued: 4 });
  controller.abort();
  await flush();
  expect(done).toEqual(["cancel:6"]);
  expect(store.queueStats.queued).toBe(3);
  const answer = (call: Deferred) => {
    const path = call.command.path as string;
    const n = Number(path.slice(1, -3));
    call.resolve({
      path,
      text: `diff --git a/${path} b/${path}\nindex ${A}..${n % 2 ? B : C} 100644\n@@ -1 +1 @@\n-a\n+b\n`,
      truncated: false,
      oldId: A,
      newId: n % 2 ? B : C,
    } satisfies ReviewFilePatch);
  };
  answer(calls[0]!);
  await flush();
  // The hovered file goes before the older background ones.
  expect(calls[4]!.command.path).toBe("f7.ts");
  expect(calls[4]!.command).not.toHaveProperty("context");
  for (const call of calls.slice(1)) answer(call);
  await flush();
  for (const call of calls.slice(5)) answer(call);
  await flush();
  await flush();
  expect(done.filter((d) => d === "f7.ts")).toHaveLength(2);
  // Six background files and one hovered, asked twice: seven requests.
  expect(calls).toHaveLength(7);
  // Content-addressed: the same change seen from the whole chat needs no request.
  const hit = store.peekPatch(chat, "other-key", file(3));
  expect(hit?.path).toBe("f3.ts");
  await expect(store.patch(chat, "other-key", file(3))).resolves.toBe(hit);
  expect(calls).toHaveLength(7);
  // Another context is another patch.
  void store.patch(turn, "k", file(3), { context: 1 });
  expect(calls).toHaveLength(8);
  expect(calls[7]!.command).toMatchObject({ method: "review.patch", context: 1, key: "k" });
});

it("drops queued patches for an older answer and keys id-less files by the answer", async () => {
  vi.useFakeTimers();
  const { client, calls, changed } = fakeClient();
  const store = new ReviewStore(client);
  const scope: DiffScope = { kind: "uncommitted", cwd: "/repo" };
  store.subscribe(scope, vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  calls[0]!.resolve(summary("k1"));
  await flush();
  const results: string[] = [];
  for (let n = 0; n < 5; n++)
    store
      .patch(scope, "k1", { path: `big${n}`, kind: "create" }) // no ids: a large untracked file
      .then(
        () => results.push(`ok${n}`),
        (e) => results.push(isReviewCancel(e) ? `${e.reason}${n}` : "error"),
      );
  expect(calls).toHaveLength(5);
  changed("/repo");
  await vi.advanceTimersByTimeAsync(0);
  calls[5]!.resolve(summary("k2"));
  await flush();
  // The queued one is stale; the four already sent finish and fill the cache.
  expect(results).toEqual(["stale4"]);
  for (const call of calls.slice(1, 5))
    call.resolve({ path: call.command.path, text: "", truncated: false });
  await flush();
  expect(store.peekPatch(scope, "k1", { path: "big0", kind: "create" })).toBeDefined();
  expect(store.peekPatch(scope, "k2", { path: "big0", kind: "create" })).toBeUndefined();
  expect(store.patchKey(scope, "k1", { path: "x", kind: "create" })).not.toBe(
    store.patchKey(scope, "k2", { path: "x", kind: "create" }),
  );
  expect(store.patchKey(scope, "k1", { path: "x", kind: "modify", oldId: A, newId: B })).toBe(
    store.patchKey({ kind: "chat", conversationId: "c" }, "k9", {
      path: "x",
      kind: "modify",
      oldId: A,
      newId: B,
    }),
  );
});

it("does not cache a live patch whose ids differ from the summary's", async () => {
  const { client, calls } = fakeClient();
  const store = new ReviewStore(client);
  const scope: DiffScope = { kind: "unstaged", cwd: "/repo" };
  const file = { path: "a.ts", kind: "modify" as const, oldId: A, newId: B };
  const pending = store.patch(scope, "k", file);
  calls[0]!.resolve({ path: "a.ts", text: "x\n@@", truncated: false, oldId: A, newId: C });
  await pending;
  expect(store.peekPatch(scope, "k", file)).toBeUndefined();
});

it("loads both sides for Pierre's loadDiffFiles, one function per answer", async () => {
  const { client, calls } = fakeClient();
  const store = new ReviewStore(client);
  const scope: DiffScope = { kind: "turn", conversationId: "c1", runId: "r1" };
  const load = store.loadDiffFiles(scope, "k");
  expect(store.loadDiffFiles(scope, "k")).toBe(load);
  expect(store.loadDiffFiles(scope, "k2")).not.toBe(load);
  const pending = load({ name: "b.ts", prevName: "a.ts", type: "rename-changed" } as never);
  expect(calls[0]!.command).toEqual({
    method: "review.contents",
    scope,
    key: "k",
    path: "b.ts",
    previousPath: "a.ts",
  });
  calls[0]!.resolve({ path: "b.ts", old: "one", new: "two", oldId: A, newId: B, binary: false, truncated: false });
  const files = await pending;
  expect(files.oldFile).toMatchObject({ name: "a.ts", contents: "one", cacheKey: `b:${A}:a.ts` });
  expect(files.newFile).toMatchObject({ name: "b.ts", contents: "two", cacheKey: `b:${B}:b.ts` });
  const binary = load({ name: "x.png", type: "change" } as never);
  calls[1]!.resolve({ path: "x.png", old: null, new: null, binary: true, truncated: false });
  await expect(binary).rejects.toThrow("File binario");
});

it("asks again for what is shown when the window gets focus", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  try {
    const { client, calls } = fakeClient();
    const store = new ReviewStore(client);
    const shown: DiffScope = { kind: "uncommitted", cwd: "/repo" };
    store.subscribe(shown, vi.fn());
    store.get({ kind: "staged", cwd: "/repo" });
    await vi.advanceTimersByTimeAsync(1);
    calls[0]!.resolve(summary("k"));
    await flush();
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.map((c) => (c.command.scope as DiffScope).kind)).toEqual(["uncommitted", "uncommitted"]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("leaves a finished turn to its pushes: no safety net, no focus refresh", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  try {
    const { client, calls, push } = fakeClient();
    const store = new ReviewStore(client);
    const turn: DiffScope = { kind: "turn", conversationId: "c1", runId: "r1" };
    const folder: DiffScope = { kind: "uncommitted", cwd: "/repo" };
    store.subscribe(turn, vi.fn());
    store.subscribe(folder, vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    for (const call of calls) call.resolve(summary("k"));
    await flush();
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(1);
    calls.at(-1)!.resolve(summary("k"));
    await flush();
    await vi.advanceTimersByTimeAsync(SAFETY_REFRESH_MS);
    // The folder twice (focus, net); the turn never again.
    expect(calls.map((c) => (c.command.scope as DiffScope).kind)).toEqual([
      "turn",
      "uncommitted",
      "uncommitted",
      "uncommitted",
    ]);
    // A push still refreshes it, and a reconnect asks everything again.
    push(diffEvent("r1", 1, "complete"));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.at(-1)!.command.scope).toEqual(turn);
    for (const call of calls) call.resolve(summary("k"));
    await flush();
    const before = calls.length;
    push({ type: "reset" });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.length - before).toBe(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
