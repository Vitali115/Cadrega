import { afterEach, expect, it } from "vitest";
import { Database } from "./database";
import { checked, words } from "./start-words";
import type { Conversation, Event, Turn, WorkspaceCheckpoint } from "@cadrega/contracts";

/**
 * Mistral Vibe (provider "mistral") forks natively: `session/fork` cuts at the user entry that opened
 * a turn. Its turns keep the boundary Vibe confirmed (`mistral-assistant`, the turn's last assistant
 * message id), and a fork seeds from it as for Codex, Claude, Grok, Meta and OpenCode, never as
 * Antigravity's history handoff.
 */
const cleanup: Array<() => void> = [];
afterEach(() => cleanup.splice(0).forEach((f) => f()));
const SESSION = "4399dbc3-ffd5-2235-0b2f-826a2c97a577";
const conversation = (id: string): Conversation => ({
  id,
  cwd: "/source",
  title: id,
  provider: "mistral",
  model: "mistral-5-0-nano",
  state: "idle",
  runId: null,
  updatedAt: 1,
});
const files = (id: string): WorkspaceCheckpoint => ({
  id,
  environment: { id: "environment", repository: "/source", commonDirectory: "/source/.git", worktree: "/source", relativeCwd: "", branch: "main", head: "base" },
  tree: id + "-tree",
  indexTree: "index-tree",
  head: "base",
  capturedAt: 1,
  forkable: true,
  limitations: [],
});
function open() {
  const db = new Database(":memory:");
  cleanup.push(() => db.close());
  db.append([{ type: "conversation", conversation: conversation("source") }]);
  return db;
}
type Completed = Extract<Event, { type: "turn.completed" }>;
/** One Mistral turn: started, its native session and cursor, its files, its end. */
function turn(
  db: Database,
  id: string,
  cursor: NonNullable<Turn["checkpoint"]> | null,
  status: Completed["status"] = "completed",
  end: Partial<Completed> = {},
) {
  const t: Omit<Turn, "startSeq" | "endSeq"> = {
    id,
    conversationId: "source",
    runId: id,
    selection: { provider: "mistral", providerInstanceId: "mistral:default", model: "mistral-5-0-nano", effort: "low", fast: false },
    effectiveModel: null,
    workspace: "/source",
    providerInstanceId: "mistral:default",
    sessionBindingId: null,
    sessionGeneration: null,
    status: "running",
    startedAt: 1,
    endedAt: null,
    native: {},
    checkpoint: null,
    legacy: false,
  };
  db.append([
    { type: "turn.started", conversationId: "source", turn: t },
    {
      type: "turn.native",
      conversationId: "source",
      turnId: id,
      native: { sessionId: SESSION },
      ...(cursor ? { checkpoint: cursor } : {}),
    },
    {
      type: "workspace.diff",
      conversationId: "source",
      diff: {
        conversationId: "source",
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
    { type: "turn.completed", conversationId: "source", turnId: id, status, endedAt: 2, ...end },
  ]);
}
const cut = (id: string) => ({ kind: "mistral-assistant" as const, id: `assistant-${id}` });
const failure = { class: "usage_limit" as const, message: "Vibe plan exhausted", evidence: "text" as const, retryable: false };

it("seeds a fork from the boundary Vibe confirmed, with no history handoff", () => {
  const db = open();
  turn(db, "T1", cut("fe7f35a7-8a30-5c82-9744-743c7a22bb09"));
  turn(db, "T2", cut("91b58597-de92-5b0c-8083-7d402f71bb93"));
  expect(db.turns("source").map((t) => t.checkpoint)).toEqual([
    cut("fe7f35a7-8a30-5c82-9744-743c7a22bb09"),
    cut("91b58597-de92-5b0c-8083-7d402f71bb93"),
  ]);
  const point = db.forkPoint("source", "T1", "current");
  expect(point.seeds).toEqual([
    {
      provider: "mistral",
      providerInstanceId: "mistral:default",
      sourceSessionId: SESSION,
      sourceWorkspace: "/source",
      checkpoint: cut("fe7f35a7-8a30-5c82-9744-743c7a22bb09"),
    },
  ]);
  expect(point.handoffs).toBeUndefined();
  // The newest boundary of the instance at the cut is the one a later fork takes.
  expect(db.forkPoint("source", "T2", "current").seeds).toEqual([
    expect.objectContaining({ provider: "mistral", checkpoint: cut("91b58597-de92-5b0c-8083-7d402f71bb93") }),
  ]);
});

it("keeps a failed turn's own Mistral boundary and refuses another provider's", () => {
  const db = open();
  turn(db, "T1", cut("a1"));
  // The cursor seen during the turn is behind the failure: only the failure's own counts.
  turn(db, "T2", cut("seen"), "failed", { failure, checkpoint: cut("own") });
  expect(db.turns("source").at(-1)).toMatchObject({ status: "failed", checkpoint: cut("own") });
  expect(db.forkPoint("source", "T2", "current").seeds[0]!.checkpoint).toEqual(cut("own"));
  // Without a boundary of its own a failed turn has none, and cannot be forked from.
  turn(db, "T3", cut("seen-again"), "failed", { failure });
  expect(db.turns("source").at(-1)!.checkpoint).toBeNull();
  expect(() => db.forkPoint("source", "T3", "current")).toThrow(/native checkpoint/);
  // Another provider's kind, or OpenCode's, never closes a Mistral turn.
  expect(() => turn(db, "T4", null, "failed", { failure, checkpoint: { kind: "grok-prompt", id: "0" } })).toThrow(/Checkpoint kind/);
  expect(() => turn(db, "T5", null, "failed", { failure, checkpoint: { kind: "opencode-message", id: "msg_1" } })).toThrow(/Checkpoint kind/);
});

it("is not Antigravity: an interrupted Mistral turn without a boundary cannot be forked from", () => {
  const db = open();
  turn(db, "T1", cut("a1"));
  turn(db, "T2", cut("seen"), "interrupted");
  expect(db.turns("source").at(-1)).toMatchObject({ status: "interrupted", checkpoint: null });
  expect(() => db.forkPoint("source", "T2", "current")).toThrow(/native checkpoint/);
  // The completed turn before it still forks, from its own boundary.
  expect(db.forkPoint("source", "T1", "current")).toMatchObject({ seeds: [{ checkpoint: cut("a1") }] });
  expect(db.forkPoint("source", "T1", "current").handoffs).toBeUndefined();
});

it("names the provider in the archive's closed words", () => {
  expect(checked({ provider: "mistral" })).toEqual({ provider: "mistral" });
  expect(words("Missing native checkpoint for {provider}", undefined, { provider: "mistral" })).toBe("Missing native checkpoint for mistral");
  expect(checked({ provider: "vibe" })).toEqual({ provider: "an unknown provider" });
});
