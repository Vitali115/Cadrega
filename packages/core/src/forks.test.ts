import { afterEach, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { Engine } from "./engine";
import { forkTitle } from "./forks";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import type {
  Conversation,
  ForkOperation,
  WorkspaceDiff,
} from "@cadrega/contracts";
import { WorkspaceService } from "../../workspace/src/service";
import { git } from "../../workspace/src/git";
import { TurnEmitter, type Adapter } from "../../providers/src/types";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
it("integrates baseline, real diff, native seeds, recoverable failed preparation and branch isolation through Engine commands", async () => {
  const root = await mkdtemp(join(tmpdir(), "cadrega-engine-fork-")),
    cwd = join(root, "source");
  await mkdir(cwd);
  await git(cwd, ["init", "-b", "main"]);
  await git(cwd, ["config", "user.name", "Test"]);
  await git(cwd, ["config", "user.email", "test@invalid.example"]);
  await writeFile(join(cwd, "file.txt"), "original\n");
  await git(cwd, ["add", "."]);
  await git(cwd, ["commit", "-m", "initial"]);
  await writeFile(join(cwd, "user-dirty.txt"), "preexisting user work\n");
  const db = new Database(join(root, "test.sqlite"));
  const storage = Object.fromEntries(
    [
      "append",
      "list",
      "inventoryPage",
      "conversation",
      "page",
      "session",
      "history",
      "turns",
      "questions",
      "outbox",
      "executions",
      "workspaceDiff",
      "forkOperation",
      "forkPoint",
      "forkHistory",
    ].map((method) => [
      method,
      async (...args: any[]) => (db as any)[method](...args),
    ]),
  ) as AsyncPersistence;
  const adapter: Adapter = async (c) => {
    const emitter = new TurnEmitter(c);
    emitter.session(c.session?.nativeId ?? "native-parent");
    emitter.nativeTurn(
      { turnId: c.turnId },
      { kind: "codex-turn", id: c.turnId },
    );
    await writeFile(join(c.cwd, "file.txt"), c.text + "\n");
    emitter.start("answer", "assistant", "Answer", c.text);
    emitter.complete("answer");
  };
  let unavailable = true,
    nativeCalls = 0;
  const service = new WorkspaceService((diff) => engine.workspaceUpdated(diff));
  const engine = new Engine(
    storage,
    { codex: adapter },
    {
      defaultCwd: cwd,
      maxRuns: 3,
      workspaceService: service,
      forks: {
        root: join(root, "forks"),
        native: async () => {
          nativeCalls++;
          if (unavailable)
            throw new Error("Native service temporarily unavailable");
          return "native-child";
        },
      },
      history: () => ({ instruction: "", env: {}, revoke() {} }),
    },
  );
  cleanup.push(async () => {
    await engine.close();
    await service.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  await engine.init();
  const c = (await engine.request({
    method: "conversation.create",
    cwd,
    provider: "codex",
  })) as Conversation;
  const run = async (cid: string, text: string) => {
    const started = (await engine.request({
      method: "run.start",
      conversationId: cid,
      text,
    })) as { runId: string; turnId: string };
    await engine.runs.get(cid)?.done;
    await engine.flush();
    return started;
  };
  const cut = await run(c.id, "at-cut");
  await run(c.id, "future");
  const diff = (await engine.request({
    method: "workspace.diff",
    conversationId: c.id,
    runId: cut.runId,
  })) as WorkspaceDiff;
  expect(diff).toMatchObject({
    files: 1,
    additions: 1,
    deletions: 1,
    state: "complete",
  });
  const requestId = randomUUID();
  await expect(
    engine.request({
      method: "fork.create",
      conversationId: c.id,
      turnId: cut.turnId,
      requestId,
    }),
  ).rejects.toThrow("Native service");
  const failed = db.forkOperation(requestId)!;
  expect(failed.phase).toBe("failed");
  // Said on the chat it was asked from, for the island (docs/notch.md): when, what this request
  // named (its turn; no mode asked), and the fork this request made, if listed.
  const listed = engine.conversations.has(failed.conversation.id);
  const failedRecord = engine.conversations.get(c.id)?.forkOutcome;
  expect(failedRecord).toEqual({ id: expect.any(String), ok: false, at: expect.any(Number), turnId: cut.turnId, ...(listed ? { fork: failed.conversation.id, forkTitle: expect.any(String), open: failed.conversation.id } : { open: c.id }) });
  await expect(
    engine.request({
      method: "run.start",
      conversationId: failed.conversation.id,
      text: "too early",
    }),
  ).rejects.toThrow("ancora in preparazione");
  expect(await readFile(join(failed.worktree, "file.txt"), "utf8")).toBe(
    "at-cut\n",
  );
  await writeFile(
    join(failed.worktree, "keep.txt"),
    "user edit during recovery\n",
  );
  unavailable = false;
  const op = (await engine.request({
    method: "fork.create",
    conversationId: c.id,
    turnId: cut.turnId,
    requestId,
  })) as ForkOperation;
  expect(op.phase).toBe("ready");
  expect(nativeCalls).toBe(2);
  // The same request id run again is another run, with its own outcome: this one succeeded.
  const recovered = engine.conversations.get(c.id)?.forkOutcome;
  expect(recovered?.id).not.toBe(failedRecord?.id);
  expect(recovered).toEqual({ id: expect.any(String), ok: true, at: expect.any(Number), turnId: cut.turnId, fork: op.conversation.id, forkTitle: engine.conversations.get(op.conversation.id)?.title, open: op.conversation.id });
  expect(await readFile(join(op.worktree, "keep.txt"), "utf8")).toBe(
    "user edit during recovery\n",
  );
  expect(db.page(op.conversation.id).items.map((i) => i.text)).toContain(
    "at-cut",
  );
  expect(db.history(op.conversation.id, "search", "future")).toEqual([]);
  await engine.request({
    method: "fork.create",
    conversationId: c.id,
    turnId: cut.turnId,
    requestId,
  });
  expect(nativeCalls).toBe(2);
  expect(engine.conversations.get(c.id)?.forkOutcome).toMatchObject({ ok: true, fork: op.conversation.id });
  expect(engine.conversations.get(c.id)?.forkOutcome?.id).not.toBe(recovered?.id);
  await run(op.conversation.id, "child-only");
  expect(await readFile(join(cwd, "file.txt"), "utf8")).toBe("future\n");
  expect(await readFile(join(op.worktree, "file.txt"), "utf8")).toBe(
    "child-only\n",
  );
  expect(db.session(op.conversation.id, "codex")?.nativeId).toBe(
    "native-child",
  );
  db.rebuild();
  expect(db.forkOperation(requestId)?.phase).toBe("ready");
});

it.each(["plain", "unborn"])(
  "forks exact multi-provider history in the current %s workspace, preserving current files",
  async (kind) => {
    const root = await mkdtemp(join(tmpdir(), "cadrega-current-fork-")),
      cwd = join(root, "source");
    await mkdir(cwd);
    if (kind === "unborn") await git(cwd, ["init", "-b", "main"]);
    const db = new Database(join(root, "test.sqlite"));
    const storage = Object.fromEntries(
      [
        "append",
        "list",
        "inventoryPage",
        "conversation",
        "page",
        "session",
        "history",
        "turns",
        "questions",
        "outbox",
        "executions",
        "workspaceDiff",
        "forkOperation",
        "forkPoint",
        "forkHistory",
      ].map((method) => [
        method,
        async (...args: any[]) => (db as any)[method](...args),
      ]),
    ) as AsyncPersistence;
    const adapter: Adapter = async (c) => {
      const emitter = new TurnEmitter(c);
      emitter.session(c.session?.nativeId ?? `parent-${c.provider}`);
      emitter.nativeTurn(
        { turnId: c.turnId },
        {
          kind: c.provider === "claude" ? "claude-assistant" : "codex-turn",
          id: c.turnId,
        },
      );
      await writeFile(join(c.cwd, "file.txt"), c.text + "\n");
      emitter.start("answer", "assistant", "Answer", c.text);
      emitter.complete("answer");
    };
    const calls: { provider: string; checkpoint: string; cwd: string }[] = [];
    const service = new WorkspaceService((diff) =>
      engine.workspaceUpdated(diff),
    );
    const engine = new Engine(
      storage,
      { codex: adapter, claude: adapter },
      {
        defaultCwd: cwd,
        maxRuns: 3,
        workspaceService: service,
        forks: {
          root: join(root, "forks"),
          native: async (seed, target) => {
            calls.push({
              provider: seed.provider,
              checkpoint: seed.checkpoint.id,
              cwd: target,
            });
            return `${seed.provider}-child-${calls.length}`;
          },
        },
        history: () => ({ instruction: "", env: {}, revoke() {} }),
      },
    );
    cleanup.push(async () => {
      await engine.close();
      await service.close();
      db.close();
      await rm(root, { recursive: true, force: true });
    });
    await engine.init();
    const source = (await engine.request({
      method: "conversation.create",
      cwd,
      provider: "codex",
    })) as Conversation;
    const run = async (provider: "codex" | "claude", text: string) => {
      await engine.request({
        method: "conversation.configure",
        conversationId: source.id,
        provider,
      });
      const started = (await engine.request({
        method: "run.start",
        conversationId: source.id,
        text,
      })) as { runId: string; turnId: string };
      await engine.runs.get(source.id)?.done;
      await engine.flush();
      return started;
    };
    const a = await run("codex", "A1"),
      b = await run("claude", "B1");
    await run("codex", "A2-future");
    const requestId = randomUUID();
    const command = {
      method: "fork.create" as const,
      conversationId: source.id,
      turnId: b.turnId,
      requestId,
      mode: "current" as const,
    };
    const op = (await engine.request(command)) as ForkOperation;
    expect(op).toMatchObject({
      mode: "current",
      branch: null,
      worktree: cwd,
      phase: "ready",
      conversation: {
        cwd,
        title: "A1 (fork)",
        forkOf: source.id,
        forkRoot: source.id,
      },
    });
    expect(calls).toEqual([
      { provider: "claude", checkpoint: b.turnId, cwd },
      { provider: "codex", checkpoint: a.turnId, cwd },
    ]);
    expect(await readFile(join(cwd, "file.txt"), "utf8")).toBe("A2-future\n");
    expect(db.history(op.conversation.id, "search", "A2-future")).toEqual([]);
    expect(db.page(op.conversation.id).items.map((i) => i.text)).toContain(
      "B1",
    );
    expect(db.session(op.conversation.id, "codex")?.nativeId).not.toBe(
      db.session(source.id, "codex")?.nativeId,
    );
    await engine.request(command);
    expect(calls).toHaveLength(2);
    await expect(
      engine.request({ ...command, mode: "worktree" }),
    ).rejects.toThrow("identity");
    db.rebuild();
    expect(((await engine.request(command)) as ForkOperation).mode).toBe(
      "current",
    );
    expect(calls).toHaveLength(2);
    if (kind === "plain") {
      expect(op.checkpoint).toBeUndefined();
      await expect(
        engine.request({
          ...command,
          mode: "worktree",
          requestId: randomUUID(),
        }),
      ).rejects.toThrow("no restorable file checkpoint");
    } else {
      const isolated = (await engine.request({
        ...command,
        mode: "worktree",
        requestId: randomUUID(),
      })) as ForkOperation;
      expect(
        await readFile(join(isolated.conversation.cwd, "file.txt"), "utf8"),
      ).toBe("B1\n");
      // The family's second fork, numbered rather than piled up.
      expect(isolated.conversation).toMatchObject({
        title: "A1 (fork 2)",
        forkOf: source.id,
        forkRoot: source.id,
      });
      expect(await readFile(join(cwd, "file.txt"), "utf8")).toBe("A2-future\n");
    }
  },
);

it("names a fork after its family's first chat and numbers it, instead of piling suffixes up", () => {
  expect(forkTitle("Piano", 0)).toBe("Piano (fork)");
  expect(forkTitle("Piano (fork)", 1)).toBe("Piano (fork 2)");
  expect(forkTitle("Piano (fork) (fork) (fork)", 3)).toBe("Piano (fork 4)");
  expect(forkTitle("Piano (fork 2) (fork)", 9)).toBe("Piano (fork 10)");
  // A name the person gave stays.
  expect(forkTitle("Variante B", 4)).toBe("Variante B (fork 5)");
  expect(forkTitle("Su (forks) e (fork)", 0)).toBe("Su (forks) e (fork)");
});
