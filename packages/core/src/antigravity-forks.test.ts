import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import type { Conversation, ForkMode, ForkOperation, Provider, Turn } from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter, type ProviderContext } from "../../providers/src/types";
import { WorkspaceService } from "../../workspace/src/service";
import { git } from "../../workspace/src/git";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
async function setup(mode: ForkMode) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-antigravity-fork-")), cwd = join(root, "source");
  await mkdir(cwd);
  if (mode === "worktree") {
    await git(cwd, ["init", "-b", "main"]);
    await git(cwd, ["config", "user.name", "Test"]);
    await git(cwd, ["config", "user.email", "test@invalid.example"]);
    await writeFile(join(cwd, "file.txt"), "initial\n");
    await git(cwd, ["add", "."]);
    await git(cwd, ["commit", "-m", "initial"]);
  }
  const path = join(root, "test.sqlite"), db = new Database(path);
  const methods = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "workspaceDiff", "forkOperation", "forkPoint", "forkHistory"] as const;
  const storage = Object.fromEntries(methods.map((method) => [method, async (...args: any[]) => (db[method] as (...args: any[]) => unknown).apply(db, args)])) as AsyncPersistence;
  const observed: Array<{ cid: string; session?: string; instruction: string; agents: ProviderContext["agents"] }> = [];
  const adapter: Adapter = async (c) => {
    observed.push({ cid: c.conversationId, session: c.session?.nativeId, instruction: c.instruction ?? "", agents: c.agents });
    const emitter = new TurnEmitter(c);
    emitter.session(c.session?.nativeId ?? `native-${c.provider}-${c.conversationId}`);
    if (c.provider !== "antigravity") emitter.nativeTurn({ turnId: c.turnId }, { kind: c.provider === "claude" ? "claude-assistant" : "codex-turn", id: c.turnId });
    await writeFile(join(c.cwd, "file.txt"), c.text + "\n");
    emitter.start("answer", "assistant", "Answer", c.text);
    emitter.complete("answer");
    if (c.text === "limited") throw new Error("provider usage limit");
  };
  const native = vi.fn(async (seed: { provider: Provider }) => `forked-${seed.provider}-${randomUUID()}`);
  const service = new WorkspaceService((diff) => engine.workspaceUpdated(diff));
  const engine = new Engine(storage, { antigravity: adapter, codex: adapter, claude: adapter }, {
    defaultCwd: cwd, maxRuns: 3, workspaceService: service,
    forks: { root: join(root, "forks"), native },
    history: () => ({ instruction: "", env: {}, revoke() {} }),
  });
  cleanup.push(async () => { await engine.close(); await service.close(); db.close(); await rm(root, { recursive: true, force: true }); });
  await engine.init();
  const source = await engine.request({ method: "conversation.create", cwd, provider: "antigravity" }) as Conversation;
  const run = async (cid: string, text: string, provider?: Provider) => {
    if (provider) await engine.request({ method: "conversation.configure", conversationId: cid, provider });
    const started = await engine.request({ method: "run.start", conversationId: cid, text }) as { runId: string; turnId: string };
    await engine.runs.get(cid)?.done;
    await engine.flush();
    return started;
  };
  const fork = (cid: string, turnId: string, selected = mode) => engine.request({ method: "fork.create", conversationId: cid, turnId, mode: selected, requestId: randomUUID() }) as Promise<ForkOperation>;
  return { root, cwd, path, db, engine, source, run, fork, native, observed };
}

it.each([
  ["current", "completed"], ["current", "failed"], ["worktree", "completed"], ["worktree", "failed"],
] as const)("transfers the exact Cadrega history from a %s Antigravity %s turn into a fresh session", async (mode, status) => {
  const s = await setup(mode), text = status === "failed" ? "limited" : "at-cut";
  const cut = await s.run(s.source.id, text);
  const turn = s.db.turns(s.source.id).find((t) => t.id === cut.turnId)!;
  expect(turn).toMatchObject({ status, checkpoint: null });
  await s.run(s.source.id, "future");
  const original = s.db.page(s.source.id);
  const answer = original.items.find((item) => item.runId === cut.runId && item.kind === "assistant")!;
  const part = answer.parts![0]!;
  s.db.append([{ type: "item.part", conversationId: s.source.id, itemId: answer.id, part: { id: part.id, kind: part.kind, format: part.format }, operation: "replace", baseRevision: part.revision, revision: part.revision + 1, text: "FUTURE REVISION" }]);
  const snapshot = s.db.page(s.source.id), operation = await s.fork(s.source.id, cut.turnId), child = operation.conversation.id;
  expect(operation).toMatchObject({ phase: "ready", mode, handoffs: ["antigravity:default"], seeds: [], conversation: { provider: "antigravity", state: "idle", runId: null } });
  expect(operation.conversation.resume).toBeUndefined();
  expect(s.native).not.toHaveBeenCalled();
  expect(s.db.session(child, "antigravity", operation.conversation.cwd)).toBeNull();
  expect(s.db.page(child).items.some((item) => item.kind === "assistant" && item.text === text)).toBe(true);
  expect(s.db.history(child, "search", "future")).toEqual([]);
  // The fork reads the source's answer by its id, as it stood at the cut.
  expect(s.db.history(child, "show", "", answer.id)).toMatchObject({ text });
  expect(await readFile(join(operation.conversation.cwd, "file.txt"), "utf8")).toBe(mode === "worktree" ? text + "\n" : "future\n");
  // The source's history is untouched; the one thing the command adds there is its outcome's
  // record (docs/notch.md, «A fork's outcome»), a single event that moves only its position.
  const forked = s.db.page(s.source.id);
  expect({ ...forked, context: { ...forked.context, seq: 0 } }).toEqual({ ...snapshot, context: { ...snapshot.context, seq: 0 } });
  expect(s.engine.conversations.get(s.source.id)?.forkOutcome).toMatchObject({ ok: true, fork: child });
  const childCut = await s.run(child, "child-only");
  expect(s.observed.filter((entry) => entry.cid === child)[0]).toMatchObject({ session: undefined, agents: [] });
  expect(s.db.session(child, "antigravity", operation.conversation.cwd)?.nativeId).toBe(`native-antigravity-${child}`);
  expect(s.db.session(s.source.id, "antigravity", s.cwd)?.nativeId).toBe(`native-antigravity-${s.source.id}`);
  expect(s.db.page(s.source.id)).toEqual(forked);
  // A fork of the fork copies both prefixes, and also starts without its parent's binding.
  const second = await s.fork(child, childCut.turnId);
  expect(second.handoffs).toEqual(["antigravity:default"]);
  expect(second.seeds).toEqual([]);
  expect(s.db.session(second.conversation.id, "antigravity", second.conversation.cwd)).toBeNull();
  expect(s.db.page(second.conversation.id).items.some((item) => item.text === "child-only")).toBe(true);
  const durable = s.db.page(second.conversation.id);
  s.db.rebuild();
  expect(s.db.page(second.conversation.id)).toEqual(durable);
  expect(s.db.forkOperation(second.id)?.handoffs).toEqual(["antigravity:default"]);
  const reopened = new Database(s.path);
  try {
    expect(reopened.page(second.conversation.id)).toEqual(durable);
    expect(reopened.forkOperation(second.id)?.handoffs).toEqual(["antigravity:default"]);
    expect(reopened.session(second.conversation.id, "antigravity", second.conversation.cwd)).toBeNull();
  } finally { reopened.close(); }
});

it("preserves native provider seeds alongside a bounded Antigravity handoff", async () => {
  const s = await setup("current");
  const codex = await s.run(s.source.id, "codex-prefix", "codex");
  const claude = await s.run(s.source.id, "claude-prefix", "claude");
  const anti = await s.run(s.source.id, "limited", "antigravity");
  await s.run(s.source.id, "future-codex", "codex");
  const operation = await s.fork(s.source.id, anti.turnId);
  expect(operation.handoffs).toEqual(["antigravity:default"]);
  expect(operation.seeds.map((seed) => [seed.provider, seed.checkpoint.id])).toEqual([["claude", claude.turnId], ["codex", codex.turnId]]);
  expect(s.native.mock.calls.map(([seed]) => seed.provider)).toEqual(["claude", "codex"]);
  expect(s.db.session(operation.conversation.id, "antigravity", s.cwd)).toBeNull();
  for (const provider of ["claude", "codex"] as const)
    expect(s.db.session(operation.conversation.id, provider, s.cwd)?.nativeId).toMatch(new RegExp(`^forked-${provider}-`));
  expect(s.db.history(operation.conversation.id, "search", "future-codex")).toEqual([]);
  s.db.rebuild();
  expect(s.db.forkOperation(operation.id)?.handoffs).toEqual(["antigravity:default"]);
});

it("requires a closed Antigravity turn and a real file checkpoint for a historical worktree", async () => {
  const s = await setup("current");
  const ended = await s.run(s.source.id, "at-cut");
  await expect(s.fork(s.source.id, ended.turnId, "worktree")).rejects.toThrow(/no restorable file checkpoint/);
  const started: Omit<Turn, "startSeq" | "endSeq"> = { ...s.db.turns(s.source.id).at(-1)!, id: "still-running", runId: "still-running", status: "running", endedAt: null };
  s.db.append([{ type: "turn.started", conversationId: s.source.id, turn: started }]);
  expect(() => s.db.forkPoint(s.source.id, "still-running", "current")).toThrow(/finished turn/);
});
