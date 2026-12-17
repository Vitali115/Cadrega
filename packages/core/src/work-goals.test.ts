import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  TURN_GOALS_TOOL,
  TURN_QUESTION_TOOL,
  TURN_PLAN_TOOL,
  WORK_GOAL_CHARS,
  WORK_MAX_DECISIONS,
  WORK_MAX_MILESTONES,
  orchestraSettingsSchema,
  type Conversation,
  type ConversationWork,
  type ForkOperation,
} from "@cadrega/contracts";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter } from "../../providers/src/types";
import { Engine } from "./engine";
import { reduceWork, serveTurnMcp } from "./turn-plan";
import { composeChildWorkFrame, composeTreeMemory, composeWorkSummary, remapWorkForFork } from "./work-compose";
import { chat, children, cleanup, fakeMcp, idle, PACE, page, say, setup, STORAGE, until } from "./orchestra.harness";

async function connectTurn(access: { url: string; token: string }) {
  const transport = new StreamableHTTPClientTransport(new URL(access.url), {
    requestInit: { headers: { Authorization: `Bearer ${access.token}` } },
  });
  const client = new Client({ name: "work-goals-test", version: "1" });
  await client.connect(transport);
  cleanup.push(async () => {
    await client.close().catch(() => {});
  });
  return client;
}

describe("reduceWork and work-compose pure helpers", () => {
  it("creates, increments, enforces expectedRevision atomically, clips bounds, and clears", () => {
    const t1 = 1_700_000_000_000;
    const created = reduceWork(
      undefined,
      {
        goal: "Ship Wave 4 durable objectives across all providers",
        milestones: [
          { id: "m1", title: "Contracts & persistence", status: "completed" },
          { id: "m2", title: "Orchestra child framing", status: "in_progress", link: { kind: "chat", key: "worker" } },
        ],
        decisions: ["Keep set_goals flat", "Single pure composer"],
      },
      t1,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.work?.rev).toBe(1);
    expect(created.work?.updatedAt).toBe(t1);
    expect(created.work?.milestones).toHaveLength(2);
    expect(created.work?.decisions).toEqual(["Keep set_goals flat", "Single pure composer"]);

    // Incremental update by milestone id
    const t2 = t1 + 1000;
    const updated = reduceWork(
      created.work,
      {
        expectedRevision: 1,
        update: [{ id: "m2", status: "completed", note: "Verified in tests" }],
      },
      t2,
    );
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.work?.rev).toBe(2);
    expect(updated.message).toContain("m1:completed");
    expect(updated.message).toContain("m2:completed");
    expect(updated.work?.milestones[1]).toMatchObject({
      id: "m2",
      status: "completed",
      note: "Verified in tests",
    });

    // Unknown milestone id returns valid ids for self-recovery
    const missingId = reduceWork(
      updated.work,
      { update: [{ id: "m99", status: "completed" }] },
      t2 + 500,
    );
    expect(missingId.ok).toBe(false);
    if (!missingId.ok) {
      expect(missingId.message).toContain('Unknown milestone id "m99"');
      expect(missingId.message).toContain("Valid ids: m1, m2");
    }

    // Stale expectedRevision is rejected atomically without mutation and returns current state
    const conflict = reduceWork(
      updated.work,
      {
        expectedRevision: 1,
        goal: "Should not apply",
      },
      t2 + 1000,
    );
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) {
      expect(conflict.message).toContain("current rev is 2");
      expect(conflict.message).toContain("Retry with expectedRevision: 2");
      expect(conflict.message).toContain("Ship Wave 4 durable objectives");
    }

    // Bounds clipping
    const longGoal = "x".repeat(WORK_GOAL_CHARS + 50);
    const manyMilestones = Array.from({ length: WORK_MAX_MILESTONES + 5 }, (_, i) => ({
      id: `id-${i + 1}`,
      title: `Step ${i + 1}`,
      status: "pending" as const,
    }));
    const manyDecisions = Array.from({ length: WORK_MAX_DECISIONS + 4 }, (_, i) => `Decision ${i + 1}`);
    const bounded = reduceWork(
      updated.work,
      { goal: longGoal, milestones: manyMilestones, decisions: manyDecisions },
      t2 + 2000,
    );
    expect(bounded.ok).toBe(true);
    if (!bounded.ok) return;
    expect(Array.from(bounded.work!.goal).length).toBeLessThanOrEqual(WORK_GOAL_CHARS);
    expect(bounded.work!.milestones).toHaveLength(WORK_MAX_MILESTONES);
    expect(bounded.work!.decisions).toHaveLength(WORK_MAX_DECISIONS);

    // Clear removes work cleanly
    const cleared = reduceWork(bounded.work, { clear: true, expectedRevision: 3 }, t2 + 3000);
    expect(cleared.ok).toBe(true);
    if (!cleared.ok) return;
    expect(cleared.work).toBeUndefined();
  });

  it("remaps copied child conversationIds and strips uncopied conversationIds while preserving key", () => {
    const work: ConversationWork = {
      rev: 3,
      updatedAt: 100,
      goal: "Coordinate two workers",
      milestones: [
        { id: "m1", title: "Backend", status: "in_progress", link: { kind: "chat", key: "be", conversationId: "child-1" } },
        { id: "m2", title: "Frontend", status: "pending", link: { kind: "chat", key: "fe", conversationId: "child-2" } },
        { id: "m3", title: "Score", status: "pending", link: { kind: "score", score: "s1", task: "t1" } },
      ],
      decisions: ["Use Wire 4"],
    };
    const remapped = remapWorkForFork(work, new Map([["child-1", "child-1-fork"]]));
    expect(remapped.milestones[0]?.link).toEqual({ kind: "chat", key: "be", conversationId: "child-1-fork" });
    expect(remapped.milestones[1]?.link).toEqual({ kind: "chat", key: "fe" });
    expect(remapped.milestones[2]?.link).toEqual({ kind: "score", score: "s1", task: "t1" });
    expect(remapped.decisions).toEqual(["Use Wire 4"]);
  });

  it("composes bounded child framing and live UI summary from one source of truth", () => {
    const parent = {
      id: "parent",
      work: {
        rev: 1,
        updatedAt: 1,
        goal: "Ship durable goals across Codex, Claude, and Antigravity",
        milestones: [
          { id: "m1", title: "Wire backend reducer", status: "in_progress", note: "Keep atomic", link: { kind: "chat", key: "backend" } },
          { id: "m2", title: "Build UI card", status: "pending", link: { kind: "chat", key: "ui" } },
        ],
        decisions: ["No top-level anyOf", "Never auto-consume reports"],
      },
    } as unknown as Conversation;

    const frame = composeChildWorkFrame(parent, undefined, "backend");
    expect(frame).toBeTruthy();
    expect(frame!.length).toBeLessThanOrEqual(420);
    expect(frame).toContain("[Parent goal (read-only):");
    expect(frame).toContain("Wire backend reducer");
    expect(frame).toContain("No top-level anyOf");

    const child = {
      id: "c1",
      title: "Backend worker",
      state: "running",
      runId: "r1",
      orchestra: { key: "backend", live: true },
    } as unknown as Conversation;
    const summary = composeWorkSummary(parent.work!, [child], []);
    expect(summary[0]).toMatchObject({ liveStatus: "running", conversationId: "c1", liveTitle: "Backend worker" });
    expect(summary[1]?.liveStatus).toBeUndefined();

    const unreadChild = {
      id: "c2",
      title: "UI worker",
      state: "completed",
      orchestra: {
        key: "ui",
        report: { id: "r-ui", status: "completed", text: "Done", at: 10, turnId: "t1", runId: "run1", read: false },
      },
    } as unknown as Conversation;
    const memory = composeTreeMemory(parent, [child, unreadChild], []);
    expect(memory).toContain("[Cadrega tree memory");
    expect(memory).toContain("backend (running)");
    expect(memory).toContain("ui (completed, unread answer)");
    expect(unreadChild.orchestra?.report?.read).toBe(false);
  });
});

describe("Wave 4 engine integration", () => {
  it("scopes cadrega_turn tools by provider and role (director vs leaf child)", async () => {
    const turnMcp = await serveTurnMcp();
    cleanup.push(() => turnMcp.close());
    const offered: Record<string, string[] | null> = {};
    let codexUpdatePlanRejected = false;

    // maxDepth: 1 makes depth-1 children true leaf workers (cannot start chats)
    const { engine, root } = await setup(
      async (c, o) => {
        if (c.text === "inspect-codex-director") {
          const client = await connectTurn(c.turn!);
          const tools = (await client.listTools()).tools.map((t) => t.name);
          offered.codexDirector = tools;
          const bad = await client
            .callTool({ name: TURN_PLAN_TOOL, arguments: { items: [{ content: "x", status: "in_progress" }] } })
            .catch(() => ({ isError: true }));
          codexUpdatePlanRejected = Boolean((bad as { isError?: boolean }).isError);
          await o.call(c.conversationId, "orchestra_start", {
            key: "claude-leaf",
            title: "Claude leaf",
            prompt: "inspect-claude-leaf",
            provider: "claude",
            role: "worker",
          });
          await o.call(c.conversationId, "orchestra_start", {
            key: "codex-leaf",
            title: "Codex leaf",
            prompt: "inspect-codex-leaf",
            provider: "codex",
            role: "worker",
          });
          say(c, "a1", "started leaves");
          return;
        }
        if (c.text === "inspect-claude-director") {
          const client = await connectTurn(c.turn!);
          offered.claudeDirector = (await client.listTools()).tools.map((t) => t.name);
          say(c, "a2", "inspected claude director");
          return;
        }
        if (c.text.includes("inspect-claude-leaf")) {
          const client = await connectTurn(c.turn!);
          offered.claudeLeaf = (await client.listTools()).tools.map((t) => t.name);
          say(c, "a3", "claude leaf done");
          return;
        }
        if (c.text.includes("inspect-codex-leaf")) {
          offered.codexLeaf = c.turn
            ? (await (await connectTurn(c.turn)).listTools()).tools.map((t) => t.name)
            : null;
          say(c, "a4", "codex leaf done");
          return;
        }
        say(c, "aw", "ok");
      },
      { enabled: true, deliver: "person", depth: 1 },
      { turnMcp },
    );

    const codexDir = await chat(engine, root, "codex");
    await engine.request({ method: "run.start", conversationId: codexDir.id, text: "inspect-codex-director" });
    await until(() => offered.codexDirector && offered.claudeLeaf !== undefined && offered.codexLeaf !== undefined);
    await idle(engine);

    const claudeDir = await chat(engine, root, "claude");
    await engine.request({ method: "run.start", conversationId: claudeDir.id, text: "inspect-claude-director" });
    await idle(engine);

    expect(offered.codexDirector).toEqual([TURN_GOALS_TOOL]);
    expect(codexUpdatePlanRejected).toBe(true);
    expect(offered.claudeDirector).toEqual([TURN_PLAN_TOOL, TURN_GOALS_TOOL, TURN_QUESTION_TOOL]);
    expect(offered.claudeLeaf).toEqual([TURN_PLAN_TOOL, TURN_QUESTION_TOOL]);
    expect(offered.codexLeaf).toBeNull();
  });

  it("sets TurnPlan.ended to 'waiting' while Orchestra children are expected and closes it on wake completion", async () => {
    const turnMcp = await serveTurnMcp();
    cleanup.push(() => turnMcp.close());
    let releaseChild!: () => void;
    const childGate = new Promise<void>((resolve) => {
      releaseChild = resolve;
    });
    let directorTurn = 0;

    const { engine, root } = await setup(
      async (c, o) => {
        if (c.text === "start-delegated-work") {
          directorTurn++;
          const client = await connectTurn(c.turn!);
          await client.callTool({
            name: TURN_PLAN_TOOL,
            arguments: {
              items: [
                { content: "Delegate audit", status: "completed" },
                { content: "Wait for audit & integrate", status: "in_progress" },
              ],
            },
          });
          await o.call(c.conversationId, "orchestra_start", {
            key: "audit",
            title: "Audit",
            prompt: "run-audit",
            provider: "codex",
            role: "review",
          });
          say(c, "d1", "Delegated to audit.");
          return;
        }
        if (c.text.includes("run-audit")) {
          await childGate;
          say(c, "c1", "Audit clean.");
          return;
        }
        // Wake turn on director
        directorTurn++;
        say(c, "d2", "Integrated audit result.");
      },
      { enabled: true, deliver: "auto" },
      { turnMcp },
    );

    const dir = await chat(engine, root, "claude");
    await engine.request({ method: "run.start", conversationId: dir.id, text: "start-delegated-work" });
    // Wait specifically for the director's turn 1 to finish while the child is still gated
    await until(() => directorTurn === 1 && !engine.runs.has(dir.id), "director turn 1 to finish");

    // Director finished turn 1 while child is still active: plan must be in "waiting" with step 2 still in_progress
    const waiting = engine.conversations.get(dir.id)!;
    expect(waiting.plan?.ended).toBe("waiting");
    expect(waiting.plan?.steps.map((s) => s.status)).toEqual(["completed", "in_progress"]);

    // Now let the child finish; auto-wake fires turn 2 on director
    releaseChild();
    await until(() => directorTurn === 2, "director wake turn");
    await idle(engine);

    // Director finished turn 2 with no remaining Orchestra work: plan closes to "completed"
    const finished = engine.conversations.get(dir.id)!;
    expect(finished.plan?.ended).toBe("completed");
    expect(finished.plan?.steps.map((s) => s.status)).toEqual(["completed", "completed"]);
  });

  it("frames Orchestra child tasks with parent durable goals without polluting child timeline user items", async () => {
    const turnMcp = await serveTurnMcp();
    cleanup.push(() => turnMcp.close());
    let childProviderText = "";

    const { engine, root } = await setup(
      async (c, o) => {
        if (c.text === "delegate-with-goal") {
          const client = await connectTurn(c.turn!);
          const res = await client.callTool({
            name: TURN_GOALS_TOOL,
            arguments: {
              goal: "Refactor storage layer safely",
              milestones: [
                {
                  id: "m-schema",
                  title: "Verify SQLite migrations",
                  status: "in_progress",
                  note: "Preserve Wire 4",
                  link: { kind: "chat", key: "db-worker" },
                },
              ],
              decisions: ["Additive schema only"],
            },
          });
          expect(res.isError).toBeFalsy();
          await o.call(c.conversationId, "orchestra_start", {
            key: "db-worker",
            title: "DB Worker",
            prompt: "Inspect migration files and report findings.",
            provider: "claude",
            role: "worker",
          });
          say(c, "d1", "Dispatched db-worker.");
          return;
        }
        if (c.text.includes("Inspect migration files")) {
          childProviderText = c.text;
          say(c, "w1", "Migrations look additive.");
          return;
        }
        say(c, "d2", "Done.");
      },
      { enabled: true, deliver: "person" },
      { turnMcp },
    );

    const dir = await chat(engine, root, "codex");
    await engine.request({ method: "run.start", conversationId: dir.id, text: "delegate-with-goal" });
    await until(() => childProviderText.length > 0);
    await idle(engine);
    const worker = children(engine, dir.id)[0]!;

    // Provider received the read-only parent goal frame prepended before Orchestra's task wrapper
    expect(childProviderText.startsWith("[Parent goal (read-only): Refactor storage layer safely")).toBe(true);
    expect(childProviderText).toContain("Verify SQLite migrations");
    expect(childProviderText).toContain("Additive schema only");
    expect(childProviderText).toContain("Inspect migration files and report findings.");
    const frameMatch = childProviderText.match(/^\[Parent goal \(read-only\):[\s\S]*?\]/);
    expect(frameMatch).toBeTruthy();
    expect(frameMatch![0].length).toBeLessThanOrEqual(420);

    // Persisted child user message remains clean (no parent goal framing injected)
    const items = await page(engine, worker.id);
    const userItem = items.find((i) => i.kind === "user");
    expect(userItem?.text).toBe("Inspect migration files and report findings.");

    // Durable work persisted on director
    const dirRecord = engine.conversations.get(dir.id)!;
    expect(dirRecord.work?.goal).toBe("Refactor storage layer safely");
    expect(dirRecord.work?.rev).toBe(1);
  });

  it("injects deterministic tree memory on provider switch without consuming unread reports, and respects history=false", async () => {
    const turnMcp = await serveTurnMcp();
    cleanup.push(() => turnMcp.close());
    const instructions: string[] = [];
    const historyState = { enabled: true };

    const { engine, root } = await setup(
      async (c, o) => {
        if (c.text === "turn-1") {
          const client = await connectTurn(c.turn!);
          await client.callTool({
            name: TURN_GOALS_TOOL,
            arguments: {
              goal: "Migrate telemetry pipeline",
              milestones: [
                { id: "m1", title: "Audit emitters", status: "in_progress", link: { kind: "chat", key: "auditor" } },
              ],
              decisions: ["Zero breaking changes"],
            },
          });
          await o.call(c.conversationId, "orchestra_start", {
            key: "auditor",
            title: "Auditor",
            prompt: "audit-emitters",
            provider: "claude",
            role: "review",
          });
          say(c, "t1", "Started auditor.");
          return;
        }
        if (c.text.includes("audit-emitters")) {
          say(c, "a1", "All emitters audited.");
          return;
        }
        instructions.push(c.instruction ?? "");
        say(c, "t2", "Continued on new provider.");
      },
      { enabled: true, deliver: "person" },
      {
        turnMcp,
        historySettings: {
          get: async () => ({
            enabled: historyState.enabled,
            maskSecrets: true,
            semantic: "off" as const,
            engine: "auto" as const,
          }),
          save: async (next: { enabled: boolean }) => {
            historyState.enabled = next.enabled;
          },
        },
      },
    );

    const dir = await chat(engine, root, "codex");
    await engine.request({ method: "run.start", conversationId: dir.id, text: "turn-1" });
    await idle(engine);

    // Child finished and left an UNREAD report (deliver: "person", report.read is falsy/undefined)
    const childBefore = children(engine, dir.id)[0]!;
    expect(childBefore.orchestra?.report).toBeTruthy();
    expect(childBefore.orchestra?.report?.read).toBeFalsy();

    // Switch provider to claude (fresh session binding -> !session)
    await engine.request({
      method: "conversation.configure",
      conversationId: dir.id,
      provider: "claude",
    });
    await engine.request({ method: "run.start", conversationId: dir.id, text: "turn-2-after-switch" });
    await idle(engine);

    expect(instructions[0]).toContain("[Cadrega tree memory — read-only context for this fresh session]");
    expect(instructions[0]).toContain("Migrate telemetry pipeline");
    expect(instructions[0]).toContain("Orchestra chats: auditor (completed)");

    // Now disable history and switch back to codex: tree memory must NOT be injected
    historyState.enabled = false;
    await engine.request({
      method: "conversation.configure",
      conversationId: dir.id,
      provider: "codex",
    });
    await engine.request({ method: "run.start", conversationId: dir.id, text: "turn-3-no-history" });
    await idle(engine);

    expect(instructions[1]).not.toContain("[Cadrega tree memory");
  });

  it("remaps work milestone chat links when forking with forkChats='copy' and strips stale ids with 'leave'", async () => {
    const turnMcp = await serveTurnMcp();
    cleanup.push(() => turnMcp.close());
    const root = await mkdtemp(join(tmpdir(), "cadrega-work-forks-"));
    const settings = orchestraSettingsSchema.parse({ enabled: true, deliver: "person", forkChats: "copy" });
    const db = new Database(join(root, "test.sqlite"));
    db.recover();
    const storage = Object.fromEntries(
      [...STORAGE, "forkPoint", "forkHistory"].map((method) => [method, async (...args: any[]) => (db as any)[method](...args)]),
    ) as AsyncPersistence;
    const orchestra = fakeMcp();
    let natives = 0;
    const workspace = {
      begin: async (_cwd: string, conversationId: string, runId: string, turnId: string) => ({
        conversationId,
        runId,
        turnId,
        revision: 1,
        state: "incomplete",
        attribution: "workspace-observed",
        files: 0,
        additions: 0,
        deletions: 0,
        binaryFiles: 0,
        updatedAt: Date.now(),
      }),
      finish: async () => undefined,
      unwatch: () => {},
      restore: async () => {},
    } as never;
    const runAdapter: Adapter = async (c) => {
      const e = new TurnEmitter(c);
      e.session(c.session?.nativeId ?? `native-${c.conversationId}`);
      e.nativeTurn({ turnId: c.turnId }, { kind: "codex-turn", id: c.turnId });
      if (c.text === "setup-fork") {
        const started = await orchestra.call(c.conversationId, "orchestra_start", {
          key: "helper",
          title: "Helper",
          prompt: "help-me",
          provider: "claude",
          role: "worker",
        });
        const childId = started.started[0].id as string;
        const client = await connectTurn(c.turn!);
        await client.callTool({
          name: TURN_GOALS_TOOL,
          arguments: {
            goal: "Fork test objective",
            milestones: [
              {
                id: "m1",
                title: "Helper work",
                status: "in_progress",
                link: { kind: "chat", key: "helper", conversationId: childId },
              },
            ],
          },
        });
        say(c, "d1", "Ready to fork.");
        return;
      }
      say(c, "w1", "Helper done.");
    };
    const engine = new Engine(
      storage,
      { codex: runAdapter, claude: runAdapter },
      {
        defaultCwd: root,
        orchestraMcp: orchestra.mcp,
        orchestraPace: PACE,
        orchestraSettings: { get: async () => settings, save: async (v) => void Object.assign(settings, v) },
        history: () => ({ instruction: "", env: {}, revoke() {} }),
        turnMcp,
        workspaceService: workspace,
        forks: { root: join(root, "forks"), native: async () => `native-fork-${++natives}` },
      },
    );
    await engine.init();
    cleanup.push(async () => {
      await engine.close();
      db.close();
      await rm(root, { recursive: true, force: true });
    });

    const dir = await chat(engine, root, "codex");
    await engine.request({ method: "run.start", conversationId: dir.id, text: "setup-fork" });
    await idle(engine);
    const origChild = children(engine, dir.id)[0]!;

    const turns = (await engine.request({ method: "turns.list", conversationId: dir.id })) as Array<{
      id: string;
      status: string;
      endSeq: number | null;
    }>;
    const turn = turns.filter((t) => t.status === "completed" && t.endSeq !== null).at(-1)!;

    // Fork with copy: forked parent's work link points to the forked child's new ID
    const copiedOp = (await engine.request({
      method: "fork.create",
      conversationId: dir.id,
      turnId: turn.id,
      requestId: randomUUID(),
      mode: "current",
      orchestra: "copy",
    })) as ForkOperation;
    const copiedFork = engine.conversations.get(copiedOp.conversation.id)!;
    const copiedChildren = children(engine, copiedFork.id);
    expect(copiedChildren).toHaveLength(1);
    expect(copiedChildren[0]!.id).not.toBe(origChild.id);
    expect(copiedFork.work?.milestones[0]?.link).toEqual({
      kind: "chat",
      key: "helper",
      conversationId: copiedChildren[0]!.id,
    });

    // Fork with leave: forked parent keeps key but strips stale conversationId
    const leftOp = (await engine.request({
      method: "fork.create",
      conversationId: dir.id,
      turnId: turn.id,
      requestId: randomUUID(),
      mode: "current",
      orchestra: "leave",
    })) as ForkOperation;
    const leftFork = engine.conversations.get(leftOp.conversation.id)!;
    expect(children(engine, leftFork.id)).toHaveLength(0);
    expect(leftFork.work?.milestones[0]?.link).toEqual({
      kind: "chat",
      key: "helper",
    });
  });
});
