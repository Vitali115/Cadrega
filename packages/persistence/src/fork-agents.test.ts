import { afterEach, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Database } from "./database";
import type {
  Conversation,
  Event,
  ExecutionSummary,
  ForkOperation,
  Item,
  Turn,
  WorkspaceCheckpoint,
} from "@cadrega/contracts";

const cleanup: Array<() => void> = [];
afterEach(() => cleanup.splice(0).forEach((f) => f()));
const conversation = (id: string): Conversation => ({
  id,
  cwd: "/source",
  title: id,
  provider: "claude",
  model: "",
  state: "idle",
  runId: null,
  updatedAt: 1,
});
const files = (id: string): WorkspaceCheckpoint => ({
  id,
  environment: {
    id: "environment",
    repository: "/source",
    commonDirectory: "/source/.git",
    worktree: "/source",
    relativeCwd: "",
    branch: "main",
    head: "base",
  },
  tree: id + "-tree",
  indexTree: "index-tree",
  head: "base",
  capturedAt: 1,
  forkable: true,
  limitations: [],
});
function open(path = ":memory:") {
  const db = new Database(path);
  cleanup.push(() => db.close());
  return db;
}
/** One Claude turn whose body the test writes: items, updates, completions. */
function turn(
  db: Database,
  cid: string,
  id: string,
  body: (item: (detail: Partial<Item> & { id: string }) => Event, at: TurnBody) => Event[],
  status: Extract<Event, { type: "turn.completed" }>["status"] = "completed",
  end: Partial<Extract<Event, { type: "turn.completed" }>> = {},
) {
  const t: Omit<Turn, "startSeq" | "endSeq"> = {
    id,
    conversationId: cid,
    runId: id,
    selection: { provider: "claude", model: "", effort: "", fast: false },
    effectiveModel: null,
    workspace: "/source",
    providerInstanceId: "claude:default",
    sessionBindingId: null,
    sessionGeneration: null,
    status: "running",
    startedAt: 1,
    endedAt: null,
    native: {},
    checkpoint: null,
    legacy: false,
  };
  const item = (detail: Partial<Item> & { id: string }): Event => ({
    type: "item.start",
    item: {
      conversationId: cid,
      runId: id,
      turnId: id,
      provider: "claude",
      kind: "tool",
      status: "running",
      title: detail.id,
      text: "",
      ...detail,
    },
  });
  const at: TurnBody = {
    update: (itemId, patch) => ({
      type: "item.update",
      conversationId: cid,
      itemId,
      patch,
    }),
    complete: (itemId, done = "completed") => ({
      type: "item.complete",
      conversationId: cid,
      itemId,
      status: done,
    }),
  };
  db.append([
    { type: "turn.started", conversationId: cid, turn: t },
    {
      type: "turn.native",
      conversationId: cid,
      turnId: id,
      native: { sessionId: "native-" + cid },
      checkpoint: { kind: "claude-assistant", id: id + "-cut" },
    },
    ...body(item, at),
    {
      type: "workspace.diff",
      conversationId: cid,
      diff: {
        conversationId: cid,
        runId: id,
        turnId: id,
        revision: 1,
        state: "complete",
        attribution: "workspace-observed",
        before: files(id + "-before"),
        after: files(id),
        currentTree: id + "-tree",
        files: 0,
        additions: 0,
        deletions: 0,
        binaryFiles: 0,
        updatedAt: 1,
      },
    },
    { type: "turn.completed", conversationId: cid, turnId: id, status, endedAt: 2, ...end },
  ]);
}
interface TurnBody {
  update(itemId: string, patch: Extract<Event, { type: "item.update" }>["patch"]): Event;
  complete(itemId: string, status?: Item["status"]): Event;
}
function fork(db: Database, source: string, turnId: string, child: string) {
  const point = db.forkPoint(source, turnId, "current");
  const operation: ForkOperation = {
    id: child + "-operation",
    mode: "current",
    sourceConversationId: source,
    sourceTurnId: turnId,
    cutoff: point.turn.endSeq!,
    conversation: { ...conversation(child), forkOperationId: child + "-operation" },
    checkpoint: point.checkpoint,
    branch: null,
    worktree: "/source",
    phase: "preparing",
    seeds: point.seeds,
    updatedAt: 3,
  };
  db.append([{ type: "fork.updated", conversationId: child, operation }]);
  db.forkHistory(operation);
}
/** Claude's shape: the row starts without agentId, learns its own id as the agent's. */
const agentTurn = (
  db: Database,
  cid: string,
  id: string,
  activation: string,
  agentId: string | undefined,
  children: number,
  end: "completed" | "session",
) =>
  turn(db, cid, id, (item, at) => [
    item({
      id: activation,
      title: "Spec " + (agentId ?? activation),
      activity: { kind: "agent", agentStatus: "running", ...(agentId ? { agentId } : {}) },
    }),
    at.update(activation, {
      activity: { kind: "agent", agentStatus: "running", agentId: agentId ?? activation, taskId: "task-" + (agentId ?? activation) },
    }),
    ...Array.from({ length: children }, (_, i) => [
      item({
        id: `${activation}-child-${i}`,
        title: "Read file " + i,
        activity: { kind: "file.read" },
        parentItemId: activation,
        agent: { id: agentId ?? activation, activationId: activation },
      }),
      at.complete(`${activation}-child-${i}`),
    ]).flat(),
    ...(end === "completed"
      ? [
          at.update(activation, {
            activity: { kind: "agent", agentStatus: "completed", resolution: "provider" },
          }),
          at.complete(activation),
        ]
      : [
          at.update(activation, {
            activity: { kind: "agent", agentStatus: "running", resolution: "session" },
          }),
          at.complete(activation),
        ]),
  ]);
/** What a summary says, without sequence numbers that differ between conversations. */
const essential = (executions: ExecutionSummary[]) =>
  executions
    .map((e) => ({
      id: e.id,
      conversationId: e.conversationId,
      kind: e.kind,
      name: e.name,
      status: e.status,
      items: e.items,
      tools: e.tools,
      resolution: e.resolution,
      activations: e.activations.map((a) => ({ id: a.id, status: a.status })),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
/** Every activation and lane row an execution names belongs to its own conversation. */
function expectOwn(db: Database, cid: string) {
  const ids = new Set(db.page(cid, undefined, 1000).items.map((i) => i.id));
  for (const execution of db.executions(cid)) {
    expect(execution.conversationId).toBe(cid);
    for (const a of execution.activations) expect(ids.has(a.id)).toBe(true);
    const lane = db.page(cid, undefined, 1000, undefined, execution.id).items;
    expect(lane.length).toBe(execution.items);
    for (const row of lane) {
      // The lane's rows name the copy's own activation row.
      expect(row.agent?.activationId).toBe(row.parentItemId);
      expect(ids.has(row.parentItemId!)).toBe(true);
    }
  }
}

it("keeps a fork's agents apart from its source's, live and after rebuild", () => {
  const db = open();
  db.append([{ type: "conversation", conversation: conversation("source") }]);
  agentTurn(db, "source", "T1", "a1", undefined, 2, "completed");
  // A second activation of the same agent, and an agent left running in the session.
  turn(db, "source", "T2", (item, at) => [
    item({ id: "a2", title: "Spec a1", activity: { kind: "agent", agentStatus: "running", agentId: "a1" } }),
    item({ id: "a2-child", activity: { kind: "command" }, parentItemId: "a2", agent: { id: "a1", activationId: "a2" } }),
    at.complete("a2-child"),
    at.update("a2", { activity: { kind: "agent", agentStatus: "completed", agentId: "a1" } }),
    at.complete("a2"),
    item({ id: "b1", title: "Background agent", activity: { kind: "agent", agentStatus: "running" } }),
    at.update("b1", { activity: { kind: "agent", agentStatus: "running", agentId: "b1", resolution: "session" } }),
    at.complete("b1"),
  ]);
  fork(db, "source", "T2", "fork");
  // The source goes on: its running agent finishes there.
  turn(db, "source", "T3", (_, at) => [
    at.update("b1", { activity: { kind: "agent", agentStatus: "completed", resolution: "provider" } }),
  ]);
  const source = essential(db.executions("source"));
  expect(source.find((e) => e.id === "a1")!.activations.map((a) => a.id)).toEqual(["a1", "a2"]);
  expect(source.find((e) => e.id === "a1")!.items).toBe(3);
  expect(source.find((e) => e.id === "b1")!.status).toBe("completed");

  const copy = essential(db.executions("fork"));
  expect(copy.map((e) => e.id)).toEqual(["a1", "b1"]);
  const a1 = copy.find((e) => e.id === "a1")!;
  expect(a1.items).toBe(3);
  expect(a1.activations).toHaveLength(2);
  // The fork reads its source's rows through the cut: the same activations, by their ids.
  expect(a1.activations.map((a) => a.id)).toEqual(["a1", "a2"]);
  // Inherited while running: history without liveness, and the source's ending never reaches it.
  const b1 = copy.find((e) => e.id === "b1")!;
  expect(b1.status).toBe("unobserved");
  expect(b1.resolution).toBe("fork");

  // The fork works on: a new activation of the inherited agent, in the fork only.
  agentTurn(db, "fork", "F1", "a3", "a1", 1, "completed");
  expect(essential(db.executions("source"))).toEqual(source);
  expect(essential(db.executions("fork")).find((e) => e.id === "a1")!.activations).toHaveLength(3);
  expectOwn(db, "source");
  expectOwn(db, "fork");

  const live = { source: db.executions("source"), fork: db.executions("fork") };
  db.rebuild();
  expect(db.executions("source")).toEqual(live.source);
  expect(db.executions("fork")).toEqual(live.fork);
});

it("forks a fork without touching either ancestor", () => {
  const db = open();
  db.append([{ type: "conversation", conversation: conversation("source") }]);
  agentTurn(db, "source", "T1", "a1", undefined, 2, "session");
  fork(db, "source", "T1", "first");
  agentTurn(db, "first", "F1", "a2", "a1", 1, "completed");
  const before = {
    source: essential(db.executions("source")),
    first: essential(db.executions("first")),
  };
  fork(db, "first", "F1", "second");
  agentTurn(db, "second", "S1", "a3", "a1", 4, "completed");
  expect(essential(db.executions("source"))).toEqual(before.source);
  expect(essential(db.executions("first"))).toEqual(before.first);
  expect(before.source[0]!.status).toBe("running");
  const second = essential(db.executions("second"));
  expect(second).toHaveLength(1);
  expect(second[0]!.activations).toHaveLength(3);
  expect(second[0]!.items).toBe(2 + 1 + 4);
  for (const cid of ["source", "first", "second"]) expectOwn(db, cid);
});

it("derives executions again per conversation when opening a database that keyed them by agent alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "cadrega-executions-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "db.sqlite");
  const db = new Database(path);
  db.append([{ type: "conversation", conversation: conversation("source") }]);
  agentTurn(db, "source", "T1", "a1", undefined, 2, "completed");
  fork(db, "source", "T1", "fork");
  agentTurn(db, "fork", "F1", "a2", "a1", 1, "completed");
  const expected = {
    source: essential(db.executions("source")),
    fork: essential(db.executions("fork")),
  };
  db.close();
  // Version 13 as it was: one execution row per agent id, written by both
  // chats. Every activation row is there, filed under the shared id.
  const old = new DatabaseSync(path);
  old.exec(`ALTER TABLE executions RENAME TO current_executions; ALTER TABLE activations RENAME TO current_activations;
    DROP INDEX executions_conversation; DROP INDEX activations_execution;
    CREATE TABLE executions(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,run_id TEXT NOT NULL,kind TEXT NOT NULL,name TEXT NOT NULL,parent_id TEXT,status TEXT NOT NULL,start_seq INTEGER NOT NULL,end_seq INTEGER,last_seq INTEGER NOT NULL,started_at INTEGER,ended_at INTEGER,data TEXT NOT NULL);
    CREATE INDEX executions_conversation ON executions(conversation_id,last_seq);
    CREATE TABLE activations(id TEXT PRIMARY KEY,execution_id TEXT NOT NULL,conversation_id TEXT NOT NULL,run_id TEXT NOT NULL,status TEXT NOT NULL,start_seq INTEGER NOT NULL,end_seq INTEGER,started_at INTEGER,ended_at INTEGER,data TEXT NOT NULL);
    CREATE INDEX activations_execution ON activations(execution_id,start_seq);
    INSERT INTO executions SELECT * FROM current_executions WHERE conversation_id='source';
    UPDATE executions SET status='running',end_seq=NULL,last_seq=99999,data='{"items":9,"tools":9,"pending":0}';
    INSERT INTO activations SELECT * FROM current_activations;
    DROP TABLE current_executions; DROP TABLE current_activations;
    PRAGMA user_version=13;`);
  old.close();
  const upgraded = open(path);
  expect(essential(upgraded.executions("source"))).toEqual(expected.source);
  expect(essential(upgraded.executions("fork"))).toEqual(expected.fork);
  const inspect = new DatabaseSync(path, { readOnly: true });
  cleanup.push(() => inspect.close());
  expect(inspect.prepare("PRAGMA user_version").get()?.user_version).toBe(15);
});

it("keeps a failed turn's own boundary, and forks from it", () => {
  const db = open();
  db.append([{ type: "conversation", conversation: conversation("source") }]);
  agentTurn(db, "source", "T1", "a1", undefined, 1, "completed");
  const failure = {
    class: "usage_limit" as const,
    message: "You've hit your session limit · resets 1:20am (Europe/Rome)",
    code: "rate_limit",
    resetAt: 1792884000000,
    windows: ["five_hour"],
    evidence: "structured" as const,
    retryable: false,
  };
  // The cursor seen during the turn is behind the failure: it does not count.
  turn(db, "source", "T2", () => [], "failed", {
    failure,
    checkpoint: { kind: "claude-assistant", id: "synthetic-uuid" },
  });
  const failed = db.turns("source").at(-1)!;
  expect(failed).toMatchObject({ status: "failed", failure, checkpoint: { kind: "claude-assistant", id: "synthetic-uuid" } });
  const point = db.forkPoint("source", "T2", "current");
  expect(point.seeds).toEqual([
    expect.objectContaining({ checkpoint: { kind: "claude-assistant", id: "synthetic-uuid" } }),
  ]);
  fork(db, "source", "T2", "fork");
  expect(db.turns("fork").map((t) => t.status)).toEqual(["completed", "failed"]);

  // Without a confirmed boundary a failed turn keeps none, even with an earlier cursor.
  turn(db, "source", "T3", () => [], "failed", { failure });
  expect(db.turns("source").at(-1)!.checkpoint).toBeNull();
  expect(() => db.forkPoint("source", "T3", "current")).toThrow(/native checkpoint/);
  // An interrupted turn has none either.
  turn(db, "source", "T4", () => [], "interrupted");
  expect(db.turns("source").at(-1)!.checkpoint).toBeNull();
  // A later fork from a completed turn seeds from the failed turn's boundary, not an older success.
  turn(db, "source", "T5", () => []);
  expect(db.forkPoint("source", "T5", "current").seeds).toHaveLength(1);
  expect(() =>
    turn(db, "source", "T6", () => [], "failed", {
      checkpoint: { kind: "codex-turn", id: "wrong" },
    }),
  ).toThrow(/Checkpoint kind/);
});

it("keeps a late outcome on an inherited row with the fork, stamped with the fork's running turn", () => {
  const db = open();
  db.append([{ type: "conversation", conversation: conversation("source") }]);
  turn(db, "source", "t1", (item, at) => [
    item({ id: "shell", activity: { kind: "command", taskId: "b1", background: true } }),
    at.complete("shell", "failed"),
  ]);
  fork(db, "source", "t1", "child");
  const running: Omit<Turn, "startSeq" | "endSeq"> = {
    id: "t2",
    conversationId: "child",
    runId: "r2",
    selection: { provider: "claude", model: "", effort: "", fast: false },
    effectiveModel: null,
    workspace: "/source",
    providerInstanceId: "claude:default",
    sessionBindingId: null,
    sessionGeneration: null,
    status: "running",
    startedAt: 3,
    endedAt: null,
    native: {},
    checkpoint: null,
    legacy: false,
  };
  db.append([{ type: "turn.started", conversationId: "child", turn: running }]);
  const warn = console.warn;
  console.warn = () => {};
  try {
    db.ingest([
      {
        type: "item.update",
        context: { turnId: "t2", runId: "r2" },
        conversationId: "child",
        itemId: "shell",
        patch: { activity: { kind: "command", agentStatus: "stopped", resolution: "provider" } },
      },
    ]);
  } finally {
    console.warn = warn;
  }
  const status = (cid: string) => db.page(cid).items.find((i) => i.id === "shell")?.activity?.agentStatus;
  expect(status("child")).toBe("stopped");
  expect(status("source")).toBeUndefined();
});
