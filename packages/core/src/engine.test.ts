import { afterEach, describe, expect, it, vi } from "vitest";
import { setTimeout as delay } from "node:timers/promises";
import { Engine } from "./engine";
import type { WalletService } from "./wallet/service";
import { AppService } from "./apps/service";
import { CANVAS_INSTRUCTION, CANVAS_ONLY_INSTRUCTION, VISUAL_INSTRUCTION, type CanvasScope } from "./canvas-mcp";
import { SPAZIO_INSTRUCTION } from "./spazio-tools";
import { STYLE_INSTRUCTION } from "./style-tools";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppEntry } from "@cadrega/contracts";
import { Database } from "../../persistence/src/database";
import {
  TurnEmitter,
  ProviderInterrupted,
  SteerUnavailable,
  type Adapter,
  type ProviderContext,
} from "../../providers/src/types";
import type { AsyncPersistence } from "../../persistence/src/client";
import { DEMO_REFUSALS } from "../../providers/src/demo";
import { accountRefusal, grokFailure, ProviderFailure } from "../../providers/src/failure";
import { RpcRequestError } from "../../providers/src/json-rpc";
import { Forks } from "./forks";
import { AntigravityService } from "./antigravity";
import { sidebarDocument, workspaceDocument } from "./shared-documents";
import type {
  Answers,
  Conversation,
  ExecutionSummary,
  Page,
  Provider,
  Push,
  SavedEvent,
  QueuedMessage,
} from "@cadrega/contracts";
import { approvalSubject, shownStopTarget } from "@cadrega/contracts";

/** Wire 4: what a page names with a Stop or an answer, from the chat and the requests as this core holds them. */
const openSubject = (e: { approvals: Map<string, { data: { id: string; conversationId: string; runId: string } }> }, id: string) => approvalSubject([...e.approvals.values()].map((p) => p.data), id);
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
});
async function setup(
  adapters: Partial<Record<Provider, Adapter>>,
  /** null: the production default, no cap. */
  maxRuns: number | null = 6,
  options: Partial<ConstructorParameters<typeof Engine>[2]> = {},
) {
  const db = new Database(":memory:");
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
      "forkOperation",
    ].map((method) => [
      method,
      async (...args: any[]) => (db as any)[method](...args),
    ]),
  ) as AsyncPersistence;
  const engine = new Engine(storage, adapters, {
    ...options,
    ...(maxRuns === null ? {} : { maxRuns }),
    defaultCwd: "/tmp",
    history: () => ({
      instruction: "Use the scoped history CLI",
      env: {},
      revoke: () => {},
    }),
  });
  await engine.init();
  cleanup.push(async () => {
    await engine.close();
    db.close();
  });
  return { engine, db };
}
const create = (e: Engine, provider: Provider = "codex") =>
  e.request({
    method: "conversation.create",
    cwd: "/tmp",
    provider,
  }) as Promise<Conversation>;
it("does not complete a turn before the browser authority has been revoked and drained", async () => {
  let closing!: () => void, drained!: () => void;
  const didClose = new Promise<void>((resolve) => {
    closing = resolve;
  });
  const drain = new Promise<void>((resolve) => {
    drained = resolve;
  });
  const access = {
    url: "http://127.0.0.1:1234/mcp",
    token: "scoped-test-token",
  };
  const { engine } = await setup(
    {
      codex: async (context) => {
        expect(context.browser).toEqual(access);
      },
    },
    6,
    {
      browser: async (_owner, signal) => {
        expect(signal.aborted).toBe(false);
        return {
          access,
          async close() {
            closing();
            await drain;
          },
        };
      },
    },
  );
  const c = await create(engine);
  await engine.request({
    method: "run.start",
    conversationId: c.id,
    text: "go",
  });
  await didClose;
  expect(engine.runs.has(c.id)).toBe(true);
  drained();
  await settled(engine, c.id);
  expect(engine.conversations.get(c.id)?.state).toBe("completed");
});
it("retries a transient or uncertain append with immutable identities and publishes in order", async () => {
  const { engine, db } = await setup({});
  const original = engine.storage.append;
  let attempts = 0;
  const identities: string[][] = [];
  engine.storage.append = async (batch) => {
    identities.push(batch.map((e) => e.eventId!));
    const saved = await original(batch);
    if (++attempts === 1)
      throw Object.assign(new Error("commit acknowledgement lost"), {
        retryable: true,
      });
    return saved;
  };
  const observed: SavedEvent[] = [];
  engine.listeners.add((p) => {
    if (p.type === "events") observed.push(...p.events);
  });
  const c = await create(engine);
  expect(identities[1]).toEqual(identities[0]);
  expect(attempts).toBe(2);
  expect(observed.filter((e) => e.type === "conversation")).toHaveLength(1);
  expect(db.list().map((c) => c.id)).toEqual([c.id]);
  await expect(engine.request({ method: "bootstrap" })).resolves.toBeDefined();
});
async function settled(e: Engine, id: string) {
  await e.runs.get(id)?.done;
  await e.flush();
}
it("persists visible question/answer receipts, explicit skips and media before releasing the native callback", async () => {
  let ready!: () => void;
  const waiting = new Promise<void>((r) => {
    ready = r;
  });
  const media = {
    id: crypto.randomUUID(),
    name: "details.png",
    type: "image/png",
    size: 12,
    path: "/fixture/details.png",
  };
  let delivered: Answers | undefined;
  const { engine, db } = await setup(
    {
      codex: async (c) => {
        new TurnEmitter(c).session("native-questions");
        const answer = c.approve({
          title: "Questions",
          detail: "Native questions",
          questions: [
            { id: "q1", question: "Which file?", options: ["A", "B"] },
            { id: "q2", question: "Which format?", options: ["JSON", "Text"] },
          ],
        });
        ready();
        const decision = await answer;
        delivered = decision.answers;
        expect(db.questions()).toEqual([]);
        expect(
          db
            .page(c.conversationId)
            .items.some(
              (i) => i.kind === "user" && i.questionnaire?.state === "answered",
            ),
        ).toBe(true);
      },
    },
    6,
    { attachments: async () => [media] },
  );
  const c = await create(engine);
  await engine.request({
    method: "run.start",
    conversationId: c.id,
    text: "Ask",
  });
  await waiting;
  const id = [...engine.approvals.keys()][0]!;
  await expect(
    engine.request({
      method: "approval.resolve",
      ...openSubject(engine, id),
      id,
      allow: true,
      skipped: ["wrong-id"],
    }),
  ).rejects.toThrow("Unknown skipped");
  await engine.request({
    method: "approval.resolve",
    ...openSubject(engine, id),
    id,
    allow: true,
    answers: { q1: "A" },
    skipped: ["q2"],
    details: "Keep the original",
    attachments: [media.id],
  });
  await settled(engine, c.id);
  expect(delivered?.q1).toContain("Keep the original");
  expect(delivered?.q1).toContain(media.path);
  expect(delivered?.q2).toEqual([]);
  const receipt = db
    .page(c.id)
    .items.find((i) => i.kind === "user" && i.questionnaire);
  expect(receipt?.questionnaire).toMatchObject({
    state: "answered",
    answers: { q1: ["A"], q2: [] },
    skipped: ["q2"],
    details: "Keep the original",
  });
  expect(receipt?.attachments?.[0]?.id).toBe(media.id);
  db.rebuild();
  expect(db.page(c.id).items.find((i) => i.id === receipt?.id)).toEqual(
    receipt,
  );
});
it("steers the selected queued message once with attachments, keeps the other row, and exposes play after stop", async () => {
  let ready!: () => void;
  const registered = new Promise<void>((r) => {
    ready = r;
  });
  const received: { text: string; attachments: unknown[] }[] = [];
  const sessions: (string | undefined)[] = [];
  const attachment = {
    id: crypto.randomUUID(),
    name: "picture.png",
    size: 4,
    type: "image/png",
    path: "/tmp/picture.png",
  };
  const { engine, db } = await setup(
    {
      codex: async (c) => {
        sessions.push(c.session?.nativeId);
        new TurnEmitter(c).session(c.session?.nativeId ?? "native-steer");
        if (sessions.length > 1) return;
        const unregister = c.registerSteer!(async (input) => {
          received.push(input);
          return { delivery: "provider" };
        });
        ready();
        await new Promise<void>((resolve) =>
          c.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        unregister();
      },
    },
    6,
    {
      attachments: async (ids) =>
        ids.map((id) => {
          if (id !== attachment.id) throw new Error("Missing media");
          return attachment;
        }),
    },
  );
  const c = await create(engine);
  await engine.request({
    method: "run.start",
    conversationId: c.id,
    text: "Start",
  });
  await registered;
  const selection = { provider: "codex", model: "", effort: "", fast: false };
  const add = (text: string, attachments: string[]) =>
    engine.request({
      method: "queue.add",
      id: crypto.randomUUID(),
      conversationId: c.id,
      text,
      attachments,
      selection,
    }) as Promise<QueuedMessage>;
  const first = await add("keep first", []),
    second = await add("steer second", [attachment.id]);
  const send = {
    method: "queue.send",
    conversationId: second.conversationId,
    id: second.id,
    revision: second.revision,
    mode: "steer",
  };
  const stale = await engine.request({ ...send, expectedRunId: "previous-run" }) as QueuedMessage;
  expect(stale).toMatchObject({ state: "queued", id: second.id, text: second.text, error: expect.any(String) });
  expect(stale.attachments.map((a) => a.id)).toEqual([attachment.id]);
  expect(received).toHaveLength(0);
  const retry = { ...send, revision: stale.revision, expectedRunId: engine.conversations.get(c.id)!.runId };
  await Promise.all([engine.request(retry), engine.request(retry)]);
  expect(received).toHaveLength(1);
  expect(received[0]).toMatchObject({
    text: "steer second",
    attachments: [attachment],
  });
  expect(engine.outbox.list().map((m) => m.id)).toEqual([first.id]);
  const steer = db
    .page(c.id)
    .items.find((i) => i.userInput?.queueId === second.id);
  expect(steer).toMatchObject({
    kind: "user",
    text: "steer second",
    status: "completed",
    userInput: { delivery: "provider" },
  });
  expect(steer?.attachments?.map((a) => a.id)).toEqual([attachment.id]);
  await engine.request({ method: "run.cancel", conversationId: c.id, target: shownStopTarget(engine.conversations.get(c.id)!)! });
  await settled(engine, c.id);
  expect(engine.conversations.get(c.id)?.resume).toBeDefined();
  await engine.init();
  expect(engine.conversations.get(c.id)?.resume).toBeDefined();
  expect(engine.outbox.list()).toHaveLength(1);
  const turnId = engine.conversations.get(c.id)!.resume!.turnId;
  await engine.request({ method: "run.resume", conversationId: c.id, turnId });
  await settled(engine, c.id);
  expect(sessions).toEqual([undefined, "native-steer"]);
  expect(engine.conversations.get(c.id)?.resume).toBeUndefined();
  expect(engine.outbox.list().map((m) => m.id)).toEqual([first.id]);
  await expect(
    engine.request({ method: "run.resume", conversationId: c.id, turnId }),
  ).rejects.toThrow("changed");
  const before = db.page(c.id);
  db.rebuild();
  expect(db.page(c.id)).toEqual(before);
  expect(db.outbox()).toEqual(engine.outbox.list());
});
it.each([
  { outcome: "completed", bound: true, resumable: false },
  { outcome: "failed", bound: true, resumable: true },
  { outcome: "failed", bound: false, resumable: false },
  { outcome: "interrupted", bound: true, resumable: true },
])(
  "offers Play only for recoverable unfinished turns: $outcome, bound=$bound",
  async ({ outcome, bound, resumable }) => {
    const { engine, db } = await setup({
      codex: async (c) => {
        if (bound) new TurnEmitter(c).session("play-session");
        if (outcome === "failed") throw new Error("Provider connection failed");
        if (outcome === "interrupted")
          throw new ProviderInterrupted("Provider interrupted unexpectedly");
      },
    });
    const c = await create(engine);
    await engine.request({
      method: "run.start",
      conversationId: c.id,
      text: "Go",
    });
    await settled(engine, c.id);
    const last = db.turns(c.id).at(-1)!;
    expect(last.status).toBe(outcome);
    expect(!!engine.conversations.get(c.id)?.resume).toBe(resumable);
    // Bootstrap must recompute the same condition from durable turns/bindings.
    const turns = vi.spyOn(engine.storage, "turns");
    const session = vi.spyOn(engine.storage, "session");
    engine.storage.startupInventoryPage = async cursor => db.startupInventoryPage(cursor);
    await engine.init();
    expect(!!engine.conversations.get(c.id)?.resume).toBe(resumable);
    expect(turns).not.toHaveBeenCalled();
    expect(session).not.toHaveBeenCalled();
    turns.mockRestore();
    session.mockRestore();
    if (!resumable)
      await expect(
        engine.request({
          method: "run.resume",
          conversationId: c.id,
          turnId: last.id,
        }),
      ).rejects.toThrow();
  },
);
it("recovers only structured questions after restart and resumes their original session exactly once", async () => {
  let ready!: () => void;
  const waiting = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const first = await setup({
    claude: async (c) => {
      new TurnEmitter(c).session("native-question-session");
      const pending = c.approve({
        title: "Choose",
        detail: "Native AskUserQuestion",
        questions: [
          {
            id: "q",
            question: "Which files?",
            options: ["A", "B"],
            multiSelect: true,
          },
        ],
      });
      ready();
      await pending;
    },
  });
  const conversation = await create(first.engine, "claude");
  await first.engine.request({
    method: "run.start",
    conversationId: conversation.id,
    text: "Ask me",
  });
  await waiting;
  await first.engine.flush();
  expect(first.db.questions()).toHaveLength(1);
  const recovered = new Database(":memory:");
  recovered.append(first.db.journal(conversation.id));
  recovered.recover();
  const restored = recovered.questions();
  recovered.rebuild();
  expect(recovered.questions()).toEqual(restored);
  const seen: ProviderContext[] = [];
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
    ].map((method) => [
      method,
      async (...args: any[]) => (recovered as any)[method](...args),
    ]),
  ) as AsyncPersistence;
  const engine = new Engine(
    storage,
    {
      claude: async (c) => {
        seen.push(c);
        new TurnEmitter(c).session(c.session!.nativeId);
      },
    },
    {
      defaultCwd: "/tmp",
      maxRuns: 6,
      history: () => ({ instruction: "", env: {}, revoke() {} }),
    },
  );
  cleanup.push(async () => {
    await engine.close();
    recovered.close();
  });
  await engine.init();
  const question = [...engine.approvals.values()][0]!.data;
  expect(question.recovery).toBe("new_turn");
  await expect(
    engine.request({
      method: "approval.resolve",
      ...openSubject(engine, question.id),
      id: question.id,
      allow: true,
      answers: {},
    }),
  ).rejects.toThrow("required questions");
  const commands = await Promise.allSettled([
    engine.request({
      method: "approval.resolve",
      ...openSubject(engine, question.id),
      id: question.id,
      allow: true,
      answers: { q: ["A", "custom"] },
    }),
    engine.request({
      method: "approval.resolve",
      ...openSubject(engine, question.id),
      id: question.id,
      allow: true,
      answers: { q: ["A"] },
    }),
  ]);
  expect(commands.map((c) => c.status)).toEqual(["fulfilled", "rejected"]);
  await settled(engine, conversation.id);
  expect(seen).toHaveLength(1);
  expect(seen[0]?.session?.nativeId).toBe("native-question-session");
  expect(seen[0]?.text).toContain("Which files?\nA, custom");
  expect(recovered.questions()).toEqual([]);
  expect(recovered.turns(conversation.id).at(-1)?.resumedQuestion).toEqual({
    id: question.id,
    answers: { q: ["A", "custom"] },
    skipped: [],
    details: "",
  });
  recovered.rebuild();
  expect(recovered.questions()).toEqual([]);
});
it("does not persist a generic permission request as a recoverable question", async () => {
  let ready!: () => void;
  const waiting = new Promise<void>((r) => {
    ready = r;
  });
  const { engine, db } = await setup({
    claude: async (c) => {
      new TurnEmitter(c).session("permission-session");
      const decision = c.approve({
        title: "Shell permission",
        detail: "touch file",
      });
      ready();
      await decision;
    },
  });
  const c = await create(engine, "claude");
  await engine.request({
    method: "run.start",
    conversationId: c.id,
    text: "Permission",
  });
  await waiting;
  await engine.flush();
  expect(db.questions()).toEqual([]);
});
it("refreshes only a live provider control channel and coalesces concurrent panel reads", async () => {
  let release!: () => void,
    ready!: () => void,
    releaseRead!: () => void,
    calls = 0;
  const held = new Promise<void>((r) => {
    release = r;
  });
  const registered = new Promise<void>((r) => {
    ready = r;
  });
  const reading = new Promise<void>((r) => {
    releaseRead = r;
  });
  const { engine } = await setup({
    claude: async (c) => {
      const emitter = new TurnEmitter(c);
      emitter.session("native-claude", "actual");
      const unregister = c.registerContextReader!(async () => {
        calls++;
        await reading;
      });
      ready();
      await held;
      unregister();
    },
  });
  const c = await create(engine, "claude");
  expect(
    await engine.request({ method: "context.refresh", conversationId: c.id }),
  ).toEqual({ refreshed: false });
  await engine.request({
    method: "run.start",
    conversationId: c.id,
    text: "go",
  });
  await registered;
  const one = engine.request({
    method: "context.refresh",
    conversationId: c.id,
  });
  const two = engine.request({
    method: "context.refresh",
    conversationId: c.id,
  });
  expect(calls).toBe(1);
  releaseRead();
  await Promise.all([one, two]);
  release();
  await settled(engine, c.id);
  expect(
    await engine.request({ method: "context.refresh", conversationId: c.id }),
  ).toEqual({ refreshed: false });
  expect(calls).toBe(1);
});
it("preserves A → B → A native sessions and sends only the new user prompt", async () => {
  const contexts: ProviderContext[] = [];
  const adapter: Adapter = async (c) => {
    contexts.push(c);
    const out = new TurnEmitter(c);
    out.session(
      c.session?.nativeId ?? `native-${c.provider}`,
      `model-${c.provider}`,
    );
    out.observeContext({
      method:
        c.provider === "codex" ? "codex-last-request" : "claude-context-usage",
      used: c.provider === "codex" ? 123 : 456,
      capacity: 1000,
      effectiveLimit: null,
      autoCompactThreshold: null,
      autoCompactEnabled: null,
      categories: {},
    });
    out.start("a", "assistant", "");
    out.delta("a", `reply-${c.provider}`);
    out.complete("a");
  };
  const { engine: e, db } = await setup({ codex: adapter, claude: adapter });
  const c = await create(e);
  for (const [provider, text] of [
    ["codex", "first"],
    ["claude", "second"],
    ["codex", "third"],
  ] as const) {
    await e.request({
      method: "conversation.configure",
      conversationId: c.id,
      provider,
    });
    await e.request({ method: "run.start", conversationId: c.id, text });
    await settled(e, c.id);
  }
  expect(contexts.map((c) => c.text)).toEqual(["first", "second", "third"]);
  expect(contexts[1]!.session).toBeNull();
  expect(contexts[2]!.session?.nativeId).toBe("native-codex");
  expect(contexts[2]!.session!.lastTurnEndSeq).toBeGreaterThan(0);
  expect(contexts[1]!.instruction).not.toContain("reply-codex");
  // Each switch is said at the turn's start (docs/settings.md › «Modello della chat»).
  const items = db.page(c.id).items;
  expect(items.filter((i) => i.kind !== "notice")).toHaveLength(6);
  expect(items.filter((i) => i.kind === "notice").map((i) => `${i.title}: ${i.text}`)).toEqual([
    "Modello: model-codex → Claude predefinito",
    "Modello: model-claude → Codex predefinito",
  ]);
  const view = db.contextView(c.id);
  expect(view.sessions).toHaveLength(2);
  expect(
    view.sessions.find((v) => v.session.provider === "codex")?.snapshot,
  ).toMatchObject({ used: 123, runId: contexts[2]!.runId });
  expect(
    view.sessions.find((v) => v.session.provider === "claude")?.snapshot,
  ).toMatchObject({ used: 456, runId: contexts[1]!.runId });
});
it("admits six independent turns, rejects a seventh and cancels only the selected turn", async () => {
  const adapter: Adapter = async (c) => {
    const out = new TurnEmitter(c);
    out.start("t", "tool", "Streaming");
    while (!c.signal.aborted) {
      out.delta("t", "x");
      await delay(10);
    }
  };
  const { engine: e, db } = await setup({ codex: adapter });
  const chats = await Promise.all(Array.from({ length: 7 }, () => create(e)));
  await Promise.all(
    chats
      .slice(0, 6)
      .map((c) =>
        e.request({ method: "run.start", conversationId: c.id, text: "go" }),
      ),
  );
  await expect(
    e.request({
      method: "run.start",
      conversationId: chats[6]!.id,
      text: "extra",
    }),
  ).rejects.toThrow("slots");
  await expect(
    e.request({
      method: "run.start",
      conversationId: chats[0]!.id,
      text: "duplicate",
    }),
  ).rejects.toThrow("active");
  await e.request({ method: "run.cancel", conversationId: chats[0]!.id, target: shownStopTarget(e.conversations.get(chats[0]!.id)!)! });
  await settled(e, chats[0]!.id);
  expect(e.runs.size).toBe(5);
  expect(db.list().find((c) => c.id === chats[0]!.id)?.state).toBe(
    "interrupted",
  );
  expect(
    db.page(chats[0]!.id).items.find((i) => i.kind === "tool")?.status,
  ).toBe("interrupted");
});
it("admits any number of turns in one folder without a cap and tells each agent it is not alone", async () => {
  const instructions = new Map<string, string>();
  const adapter: Adapter = async (c) => {
    instructions.set(c.conversationId, c.instruction);
    while (!c.signal.aborted) await delay(10);
  };
  const { engine: e } = await setup({ codex: adapter }, null);
  expect((await e.request({ method: "bootstrap" }) as { maxRuns: number | null }).maxRuns).toBeNull();
  const chats = await Promise.all(Array.from({ length: 12 }, () => create(e)));
  await e.request({ method: "run.start", conversationId: chats[0]!.id, text: "first" });
  await vi.waitFor(() => expect(instructions.has(chats[0]!.id)).toBe(true));
  expect(instructions.get(chats[0]!.id)).not.toContain("Other agents are working");
  await Promise.all(
    chats
      .slice(1)
      .map((c) => e.request({ method: "run.start", conversationId: c.id, text: "go" })),
  );
  expect(e.runs.size).toBe(12);
  await vi.waitFor(() => expect(instructions.size).toBe(12));
  expect(instructions.get(chats[11]!.id)).toContain("Other agents are working in /tmp");
  await Promise.all(chats.map((c) => e.request({ method: "run.cancel", conversationId: c.id, target: shownStopTarget(e.conversations.get(c.id)!)! })));
  await Promise.all(chats.map((c) => settled(e, c.id)));
});
it("streams tool output before completion and ignores late callbacks from old runs", async () => {
  let old: ProviderContext | undefined;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const events: SavedEvent[] = [];
  const { engine: e, db } = await setup({
    codex: async (c) => {
      old = c;
      const out = new TurnEmitter(c);
      out.start("t", "tool", "Command");
      out.delta("t", "partial");
      await gate;
      out.delta("t", " final");
      out.complete("t");
    },
  });
  e.listeners.add((p) => {
    if (p.type === "events") events.push(...p.events);
  });
  const c = await create(e);
  await e.request({ method: "run.start", conversationId: c.id, text: "go" });
  await delay(45);
  expect(
    events.some((e) => e.type === "item.part" && e.text === "partial"),
  ).toBe(true);
  expect(e.runs.has(c.id)).toBe(true);
  release();
  await settled(e, c.id);
  const item = db.page(c.id).items.find((i) => i.kind === "tool")!;
  expect(item.text).toBe("partial final");
  old!.emit({
    type: "item.delta",
    conversationId: c.id,
    itemId: item.id,
    text: " stale",
  });
  await e.flush();
  expect(db.page(c.id).items.find((i) => i.kind === "tool")?.text).toBe(
    "partial final",
  );
});
it("routes approvals, and cancellation resolves outstanding approval promises", async () => {
  const answers: boolean[] = [];
  const { engine: e, db } = await setup({
    codex: async (c) => {
      answers.push(
        (
          await c.approve({
            title: "command",
            detail: "touch file",
            native: { itemId: "native-tool", threadId: "native-thread" },
          })
        ).allow,
      );
    },
  });
  const c = await create(e);
  await e.request({ method: "run.start", conversationId: c.id, text: "go" });
  await delay(10);
  const a = [...e.approvals.keys()][0]!;
  expect(a).toBeTruthy();
  await e.request({ method: "approval.resolve", ...openSubject(e, a), id: a, allow: false });
  await settled(e, c.id);
  expect(answers).toEqual([false]);
  expect(
    db.page(c.id).items.find((i) => i.activity?.kind === "approval")?.native,
  ).toMatchObject({ itemId: "native-tool", threadId: "native-thread" });
  await e.request({ method: "run.start", conversationId: c.id, text: "again" });
  await delay(10);
  await e.request({ method: "run.cancel", conversationId: c.id, target: shownStopTarget(e.conversations.get(c.id)!)! });
  await settled(e, c.id);
  expect(answers).toEqual([false, false]);
  expect(e.approvals.size).toBe(0);
});
// 17 November 2026 (docs/settings.md › «Modello della chat»): another provider is picked only at
// rest. Before, the pick during the turn was taken for the next one; now it is refused while the
// turn runs, the turn keeps its own, and the same pick is taken once it has ended.
it("snapshots the running provider, refuses another provider while it runs, and takes it after", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const { engine: e, db } = await setup({
    codex: async (c) => {
      const out = new TurnEmitter(c);
      out.session("codex-native");
      await gate;
    },
  });
  const c = await create(e);
  await e.request({ method: "run.start", conversationId: c.id, text: "go" });
  await expect(e.request({
    method: "conversation.configure",
    conversationId: c.id,
    provider: "claude",
  })).rejects.toThrow("Questa chat sta lavorando su Codex: fermala o aspetta che finisca per cambiare account.");
  release();
  await settled(e, c.id);
  await e.request({
    method: "conversation.configure",
    conversationId: c.id,
    provider: "claude",
  });
  expect(db.list()[0]?.provider).toBe("claude");
  expect(db.session(c.id, "codex")?.nativeId).toBe("codex-native");
  expect(db.session(c.id, "claude")).toBeNull();
});

it("fails an overproducing turn explicitly while retaining admitted output and other conversations", async () => {
  const { engine: e, db } = await setup({
    codex: async (c) => {
      const out = new TurnEmitter(c);
      out.start("flood", "tool", "Flood");
      // Past the item cap (8 M characters). Before 26 Nov 2026 this was 400 deltas (6.5 M), failed by
      // the engine's 4 MB pending queue; an item the item cap allows now never fails there
      // (engine.ts `CHAT_PENDING_BYTES`, docs/limits.md › «Frame dei provider»).
      for (let i = 0; i < 600; i++) out.delta("flood", "x".repeat(16384));
    },
  });
  const c = await create(e);
  await e.request({ method: "run.start", conversationId: c.id, text: "flood" });
  await settled(e, c.id);
  expect(db.list()[0]?.state).toBe("failed");
  expect(e.runs.size).toBe(0);
  const items = db.page(c.id).items;
  expect(items.find((i) => i.kind === "tool")!.length).toBeGreaterThan(
    1_000_000,
  );
  expect(items.find((i) => i.kind === "notice")?.text).toContain("8 MB");
  expect((await create(e)).state).toBe("idle");
});

it("distinguishes a provider-side interruption from success or failure", async () => {
  const { engine: e, db } = await setup({
    codex: async (c) => {
      new TurnEmitter(c).start("t", "tool", "Command");
      throw new ProviderInterrupted("upstream interruption");
    },
  });
  const c = await create(e);
  await e.request({ method: "run.start", conversationId: c.id, text: "go" });
  await settled(e, c.id);
  expect(db.list()[0]?.state).toBe("interrupted");
  expect(db.page(c.id).items.find((i) => i.kind === "tool")?.status).toBe(
    "interrupted",
  );
});

it("keeps a turn's ending unseen until the person reads the chat, and can make it unseen again", async () => {
  const { engine: e, db } = await setup({
    codex: async (c) => {
      new TurnEmitter(c).start("a", "assistant", "Answer");
    },
  });
  const c = await create(e);
  expect(e.conversations.get(c.id)!.turnEndedAt).toBeUndefined();
  const before = Date.now();
  await e.request({ method: "run.start", conversationId: c.id, text: "go" });
  await settled(e, c.id);
  const ended = e.conversations.get(c.id)!.turnEndedAt!;
  expect(ended).toBeGreaterThanOrEqual(before);
  expect(e.conversations.get(c.id)!.readAt).toBeUndefined();
  expect(db.list()[0]?.turnEndedAt).toBe(ended);
  // Wire 4: one outcome, unseen until the person is shown it.
  expect(e.conversations.get(c.id)).toMatchObject({ outcome: 1, seen: 0 });
  expect(db.list()[0]).toMatchObject({ outcome: 1, seen: 0 });
  const read = await e.request({ method: "conversation.read", conversationId: c.id, through: 1 });
  expect(read).toEqual({ outcome: 1, seen: 1 });
  // The date the pages not moved yet read says the same.
  expect(e.conversations.get(c.id)!.readAt).toBeGreaterThanOrEqual(ended);
  // A second look writes nothing new.
  const events = db.journal(c.id).length;
  expect(await e.request({ method: "conversation.read", conversationId: c.id, through: 1 })).toEqual(read);
  expect(db.journal(c.id).length).toBe(events);
  expect(await e.request({ method: "conversation.read", conversationId: c.id, unread: true })).toEqual({ outcome: 1, seen: 0 });
  expect(e.conversations.get(c.id)!.readAt).toBe(ended - 1);
});

it("marks a tool interrupted when cancellation resolves its pending approval", async () => {
  const { engine: e, db } = await setup({
    codex: async (c) => {
      const out = new TurnEmitter(c);
      out.start("t", "tool", "Approval");
      const answer = await c.approve({
        title: "Approve",
        detail: "read-only test",
      });
      out.complete("t", !answer.allow);
    },
  });
  const c = await create(e);
  await e.request({ method: "run.start", conversationId: c.id, text: "go" });
  await delay(10);
  await e.request({ method: "run.cancel", conversationId: c.id, target: shownStopTarget(e.conversations.get(c.id)!)! });
  await settled(e, c.id);
  expect(db.page(c.id).items.find((i) => i.kind === "tool")?.status).toBe(
    "interrupted",
  );
});

it("snapshots model, effort, fast tier and attachments, and takes another provider once the turn has ended", async () => {
  const seen: ProviderContext[] = [];
  const file = {
    id: "11111111-1111-4111-8111-111111111111",
    name: "context.txt",
    size: 5,
    type: "text/plain",
    path: "/tmp/context.txt",
  };
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { engine: e, db } = await setup(
    {
      codex: async (c) => {
        seen.push(c);
        await held;
      },
    },
    6,
    {
      catalog: async () => ({
        models: [
          {
            provider: "codex",
            model: "model-a",
            label: "Model A",
            description: "",
            effort: "high",
            efforts: ["high", "low"],
            fast: false,
            fastTier: "priority",
            isDefault: true,
          },
        ],
        errors: {},
      }),
      attachments: async () => [file],
    },
  );
  const c = await create(e);
  await e.request({
    method: "run.start",
    conversationId: c.id,
    text: "",
    attachments: [file.id],
    selection: {
      provider: "codex",
      model: "model-a",
      effort: "high",
      fast: true,
    },
  });
  while (!seen.length) await delay(1);
  // Another provider is picked only at rest (17 November 2026): refused while the turn runs.
  const claude = {
    method: "conversation.configure",
    conversationId: c.id,
    provider: "claude",
    model: "sonnet",
    effort: "low",
    fast: false,
  };
  await expect(e.request(claude)).rejects.toThrow("sta lavorando");
  expect(seen[0]).toMatchObject({
    provider: "codex",
    model: "model-a",
    effort: "high",
    fastTier: "priority",
    attachments: [file],
  });
  release();
  await settled(e, c.id);
  await e.request(claude);
  expect(e.conversations.get(c.id)).toMatchObject({
    provider: "claude",
    effort: "low",
    fast: false,
    state: "completed",
  });
  const stored = db.page(c.id).items[0]!;
  expect(stored.attachments).toEqual([
    { id: file.id, name: file.name, size: 5, type: file.type },
  ]);
  expect(JSON.stringify(stored)).not.toContain("/tmp/context.txt");
});
it("rejects an empty turn and refuses unsupported effort before calling an adapter", async () => {
  let called = false;
  const { engine: e } = await setup(
    {
      codex: async () => {
        called = true;
      },
    },
    6,
    // The model's own row says its efforts. A model with no row (hidden, or a failed read) is
    // the provider's to refuse since 17 November 2026: the picker's list never blocks a turn.
    { catalog: async () => ({ models: [{ provider: "codex" as const, model: "a", label: "A", description: "", efforts: ["low", "high"], effort: "high", fast: false, isDefault: true }], errors: {} }) },
  );
  const c = await create(e);
  await expect(
    e.request({ method: "run.start", conversationId: c.id, text: "" }),
  ).rejects.toThrow("message or attachment");
  await e.request({
    method: "run.start",
    conversationId: c.id,
    text: "hello",
    selection: { provider: "codex", model: "a", effort: "ultra", fast: false },
  });
  await settled(e, c.id);
  expect(called).toBe(false);
  expect(e.conversations.get(c.id)?.state).toBe("failed");
});

it("does not hide unread B history after A returns and records scoped reads separately from native continuity", async () => {
  const contexts: ProviderContext[] = [];
  let readB = false;
  const adapter: Adapter = async (c) => {
    contexts.push(c);
    const out = new TurnEmitter(c);
    out.session(c.session?.nativeId ?? `native-${c.provider}`);
    out.nativeTurn(
      { turnId: `native-${contexts.length}` },
      { kind: "codex-turn", id: `native-${contexts.length}` },
    );
    if (readB) {
      const b = db
        .page(c.conversationId)
        .items.find((item) => item.text === "B_ONLY_MARKER")!;
      await e.request(
        {
          method: "history",
          conversationId: c.conversationId,
          action: "show",
          itemId: b.id,
        },
        c.runId,
      );
    }
    out.start("reply", "assistant", "Answer", `reply ${c.text}`);
    out.complete("reply");
  };
  const { engine: e, db } = await setup({ codex: adapter, claude: adapter });
  const c = await create(e);
  for (const [provider, text] of [
    ["codex", "A1"],
    ["claude", "B_ONLY_MARKER"],
    ["codex", "A2"],
  ] as const) {
    await e.request({
      method: "run.start",
      conversationId: c.id,
      text,
      selection: { provider, model: "", effort: "", fast: false },
    });
    await settled(e, c.id);
  }
  const binding = db.session(c.id, "codex")!;
  expect(db.reads(binding.bindingId)).toEqual([]);
  expect(db.turns(c.id).map((t) => t.native.turnId)).toEqual([
    "native-1",
    "native-2",
    "native-3",
  ]);
  readB = true;
  await e.request({ method: "run.start", conversationId: c.id, text: "A3" });
  await settled(e, c.id);
  // No sequence line any more (Smart Continuity, D6): what A missed comes as a session bridge at the
  // head of its turn's text (session-bridge.engine.test.ts), from an archive that can give one.
  expect(contexts[3]?.instruction).not.toContain("Cadrega sequence");
  expect(contexts[3]?.instruction).toContain("Use the scoped history CLI");
  expect(contexts[3]?.instruction).not.toContain("B_ONLY_MARKER");
  expect(contexts[3]?.session?.bindingId).toBe(contexts[2]?.session?.bindingId);
  expect(db.reads(binding.bindingId)).toMatchObject([
    { type: "history.read", reads: [{ kind: "content" }] },
  ]);
  const turns = await e.request({ method: "turns.list", conversationId: c.id });
  expect(turns).toEqual(db.turns(c.id));
  const page = db.page(c.id);
  db.rebuild();
  expect(db.turns(c.id)).toEqual(turns);
  expect(db.page(c.id)).toEqual(page);
});

it("persists approvals abandoned by a failed provider as interrupted, not user denials", async () => {
  const { engine, db } = await setup({
    codex: async (c) => {
      void c.approve({ title: "Permission", detail: "Read a file" });
      await delay(10);
      throw new Error("Transport stopped");
    },
  });
  const c = await create(engine);
  await engine.request({
    method: "run.start",
    conversationId: c.id,
    text: "go",
  });
  await settled(engine, c.id);
  const approval = db
    .page(c.id)
    .items.find((i) => i.activity?.kind === "approval");
  expect(approval?.activity?.decision).toBe("interrupted");
  expect(approval?.status).toBe("interrupted");
  expect(engine.conversations.get(c.id)?.state).toBe("failed");
});

it("stamps every item event with its lane and pushes execution summaries after a quiet moment", async () => {
  const events: SavedEvent[] = [];
  const summaries: ExecutionSummary[][] = [];
  const { engine: e } = await setup({
    codex: async (c) => {
      const out = new TurnEmitter(c);
      out.start(
        "spawn",
        "tool",
        "Agent",
        "",
        { itemId: "spawn" },
        { activity: { kind: "agent", agentStatus: "running" } },
      );
      const lane = {
        id: out.id("spawn"),
        activationId: out.id("spawn"),
        name: "Agent",
      };
      out.start(
        "child",
        "tool",
        "Read file",
        "",
        { itemId: "child" },
        {
          agent: lane,
          parentItemId: out.id("spawn"),
          activity: { kind: "file.read" },
        },
      );
      out.delta("child", "contents");
      out.complete("child");
      out.update("spawn", {
        activity: {
          kind: "agent",
          agentStatus: "completed",
          resolution: "provider",
        },
      });
      out.complete("spawn");
      out.start("answer", "assistant", "");
      out.delta("answer", "Done");
      out.complete("answer");
    },
  });
  e.listeners.add((p) => {
    if (p.type === "events") events.push(...p.events);
    if (p.type === "executions") summaries.push(p.executions);
  });
  const c = await create(e);
  await e.request({ method: "run.start", conversationId: c.id, text: "go" });
  await settled(e, c.id);
  const spawn = events.find(
    (x) => x.type === "item.start" && x.item.activity?.kind === "agent",
  )!;
  const spawnId = spawn.type === "item.start" ? spawn.item.id : "";
  const scopes = events
    .filter((x) => "itemId" in x || x.type === "item.start")
    .map((x) => [x.type, x.context?.scope ?? "root"]);
  expect(scopes.filter(([, scope]) => scope === spawnId)).toHaveLength(3);
  expect(
    scopes.filter(([, scope]) => scope === "root").length,
  ).toBeGreaterThanOrEqual(5);
  expect(
    scopes.every(([, scope]) => scope === "root" || scope === spawnId),
  ).toBe(true);
  await delay(400);
  expect(summaries.length).toBeGreaterThanOrEqual(1);
  const last = summaries.at(-1)!;
  expect(last).toHaveLength(1);
  expect(last[0]).toMatchObject({
    id: spawnId,
    kind: "agent",
    status: "completed",
    items: 1,
    tools: 1,
    pending: 0,
  });
  expect(
    (await e.request({
      method: "executions.list",
      conversationId: c.id,
    })) as ExecutionSummary[],
  ).toEqual(last);
  const rootPage = (await e.request({
    method: "timeline.page",
    conversationId: c.id,
    scope: "root",
    limit: 60,
  })) as Page;
  expect(rootPage.items.map((i) => i.title)).toEqual(["You", "Agent", ""]);
  const lanePage = (await e.request({
    method: "timeline.page",
    conversationId: c.id,
    scope: spawnId,
    limit: 60,
  })) as Page;
  expect(lanePage.items.map((i) => i.title)).toEqual(["Read file"]);
});

it("stops one execution through the provider's control and records the request on its activation", async () => {
  const stops: { taskId?: string; threadId?: string }[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const { engine: e, db } = await setup({
    codex: async (c) => {
      const out = new TurnEmitter(c);
      const unregister = c.registerExecutionControl?.(async (native) => {
        stops.push(native);
        return !!native.taskId;
      });
      out.start(
        "spawn",
        "tool",
        "Agent",
        "",
        { itemId: "spawn" },
        {
          activity: { kind: "agent", agentStatus: "running", taskId: "task-1" },
        },
      );
      await gate;
      out.update("spawn", {
        activity: {
          kind: "agent",
          agentStatus: "stopped",
          resolution: "provider",
        },
      });
      out.complete("spawn", "interrupted");
      unregister?.();
    },
  });
  const c = await create(e);
  await e.request({ method: "run.start", conversationId: c.id, text: "go" });
  await delay(60);
  const [execution] = (await e.request({
    method: "executions.list",
    conversationId: c.id,
  })) as ExecutionSummary[];
  expect(execution?.status).toBe("running");
  expect(
    await e.request({
      method: "execution.stop",
      conversationId: c.id,
      executionId: execution!.id,
    }),
  ).toEqual({ accepted: true });
  expect(stops).toEqual([{ taskId: "task-1", threadId: undefined }]);
  const after = (await e.request({
    method: "executions.list",
    conversationId: c.id,
  })) as ExecutionSummary[];
  expect(after[0]?.control?.stop).toBe("accepted");
  expect(
    db.page(c.id).items.find((i) => i.native?.itemId === "spawn")?.activity
      ?.control?.stop,
  ).toBe("accepted");
  release();
  await settled(e, c.id);
  expect(
    (await e.request({
      method: "execution.stop",
      conversationId: c.id,
      executionId: execution!.id,
    })) as { accepted: boolean },
  ).toMatchObject({ accepted: false });
  await expect(
    e.request({
      method: "execution.stop",
      conversationId: c.id,
      executionId: "missing",
    }),
  ).rejects.toThrow("Unknown execution");
});

it("keeps a provider session past its turn, opens a continuation turn when it speaks, and retires it on Stop", async () => {
  let turns = 0;
  const runtime = {
    key: "",
    live: 1,
    liveTasks() {
      return this.live;
    },
    stopTask: async () => {},
    close: vi.fn(async () => {}),
    onContinuation: undefined as (() => void) | undefined,
    onExit: undefined as ((error?: Error) => void) | undefined,
  };
  const seen: {
    continuation?: boolean;
    agents?: unknown;
    runtime?: unknown;
  }[] = [];
  const { engine: e, db } = await setup({
    codex: async (c) => {
      turns++;
      seen.push({
        continuation: c.continuation,
        agents: c.agents,
        runtime: c.runtime,
      });
      runtime.key = [
        c.provider,
        c.cwd,
        c.model,
        c.effort ?? "",
        c.fastTier ? "fast" : "",
        c.permissionMode,
        c.bot ? "bot" : "",
        "",
        "",
      ].join("|");
      const out = new TurnEmitter(c);
      if (turns === 1) {
        out.start(
          "spawn",
          "tool",
          "Alfa",
          "",
          { itemId: "spawn" },
          {
            activity: {
              kind: "agent",
              agentStatus: "running",
              taskId: "task-1",
              background: true,
            },
          },
        );
        out.seal("completed", () => true);
        c.keepRuntime?.(runtime);
      } else {
        const known = c.agents?.[0];
        out.start(
          "notify",
          "tool",
          known?.name ?? "?",
          "",
          { itemId: "spawn" },
          {
            activity: {
              kind: "agent",
              agentStatus: "completed",
              resolution: "provider",
              taskId: "task-1",
              ...(known ? { agentId: known.agentId } : {}),
            },
          },
        );
        out.complete("notify");
        runtime.live = 0;
        c.keepRuntime?.(runtime);
      }
    },
  });
  const c = await create(e);
  await e.request({ method: "run.start", conversationId: c.id, text: "spawn" });
  await settled(e, c.id);
  let [execution] = (await e.request({
    method: "executions.list",
    conversationId: c.id,
  })) as ExecutionSummary[];
  expect(execution).toMatchObject({ status: "running", endSeq: null });
  expect(runtime.onContinuation).toBeTypeOf("function");
  expect(runtime.close).not.toHaveBeenCalled();
  // The session speaks: a turn of its own, no user message, same agent identity.
  runtime.onContinuation!();
  await vi.waitFor(() => expect(turns).toBe(2));
  await settled(e, c.id);
  expect(seen[1]).toMatchObject({
    continuation: true,
    runtime,
    agents: [
      { agentId: execution!.id, taskId: "task-1", toolUseIds: ["spawn"] },
    ],
  });
  const list = (await e.request({
    method: "turns.list",
    conversationId: c.id,
  })) as { id: string; status: string }[];
  expect(list).toHaveLength(2);
  const page = db.page(c.id);
  expect(page.items.map((i) => [i.kind, i.title])).toEqual([
    ["user", "You"],
    ["tool", "Alfa"],
    ["notice", "Ripresa automatica"],
    ["tool", "Alfa"],
  ]);
  [execution] = (await e.request({
    method: "executions.list",
    conversationId: c.id,
  })) as ExecutionSummary[];
  expect(execution).toMatchObject({
    status: "completed",
    activations: [expect.anything(), expect.anything()],
  });
  // Nothing live any more: the session was not kept, so the process was closed.
  expect(runtime.close).toHaveBeenCalledTimes(1);
});

it("opens the continuation turn at once when the session spoke before the core listened", async () => {
  let turns = 0;
  const runtime = {
    key: "",
    live: 1,
    liveTasks() {
      return this.live;
    },
    stopTask: async () => {},
    close: vi.fn(async () => {}),
    pendingActivity: () => turns === 1,
    onContinuation: undefined as (() => void) | undefined,
    onExit: undefined as ((e?: Error) => void) | undefined,
  };
  const { engine: e } = await setup({
    codex: async (c) => {
      turns++;
      runtime.key = [
        c.provider,
        c.cwd,
        c.model,
        c.effort ?? "",
        c.fastTier ? "fast" : "",
        c.permissionMode,
        c.bot ? "bot" : "",
        "",
        "",
      ].join("|");
      const out = new TurnEmitter(c);
      out.start(
        "spawn",
        "tool",
        "Alfa",
        "",
        { itemId: "spawn" },
        {
          activity: { kind: "agent", agentStatus: "running", taskId: "task-1" },
        },
      );
      if (turns === 1) out.seal("completed", () => true);
      else {
        out.update("spawn", {
          activity: {
            kind: "agent",
            agentStatus: "completed",
            resolution: "provider",
          },
        });
        out.complete("spawn");
        runtime.live = 0;
      }
      c.keepRuntime?.(runtime);
    },
  });
  const c = await create(e);
  await e.request({ method: "run.start", conversationId: c.id, text: "spawn" });
  await vi.waitFor(() => expect(turns).toBe(2));
  await settled(e, c.id);
  expect(
    (
      (await e.request({
        method: "turns.list",
        conversationId: c.id,
      })) as unknown[]
    ).length,
  ).toBe(2);
  expect(runtime.close).toHaveBeenCalledTimes(1);
});

it("closes an idle session on Stop and marks its agents stopped", async () => {
  const runtime = {
    key: "",
    live: 1,
    liveTasks() {
      return this.live;
    },
    stopTask: async () => {},
    close: vi.fn(async () => {}),
    onContinuation: undefined as (() => void) | undefined,
    onExit: undefined as ((e?: Error) => void) | undefined,
  };
  const { engine: e } = await setup({
    codex: async (c) => {
      runtime.key = [
        c.provider,
        c.cwd,
        c.model,
        c.effort ?? "",
        c.fastTier ? "fast" : "",
        c.permissionMode,
        c.bot ? "bot" : "",
        "",
        "",
      ].join("|");
      const out = new TurnEmitter(c);
      out.start(
        "spawn",
        "tool",
        "Alfa",
        "",
        { itemId: "spawn" },
        {
          activity: { kind: "agent", agentStatus: "running", taskId: "task-1" },
        },
      );
      out.seal("completed", () => true);
      c.keepRuntime?.(runtime);
    },
  });
  const c = await create(e);
  await e.request({ method: "run.start", conversationId: c.id, text: "spawn" });
  await settled(e, c.id);
  expect(
    (
      (await e.request({
        method: "executions.list",
        conversationId: c.id,
      })) as ExecutionSummary[]
    )[0]?.status,
  ).toBe("running");
  // Wire 4: the Stop names the work the turn left in its session, provably that turn's.
  const residual = shownStopTarget(e.conversations.get(c.id)!)!;
  expect(residual).toMatchObject({ kind: "background" });
  expect(
    await e.request({ method: "run.cancel", conversationId: c.id, target: residual }),
  ).toEqual({ cancelled: true, stop: "requested" });
  expect(runtime.close).toHaveBeenCalledTimes(1);
  // Nothing of it runs any more: no Stop is armed for it.
  expect(shownStopTarget(e.conversations.get(c.id)!)).toBeUndefined();
  expect(
    (
      (await e.request({
        method: "executions.list",
        conversationId: c.id,
      })) as ExecutionSummary[]
    )[0],
  ).toMatchObject({ status: "stopped" });
  expect(
    await e.request({ method: "run.cancel", conversationId: c.id, target: residual }),
  ).toEqual({ cancelled: false, stop: "gone" });
});

it("seeds completed Claude agents when a fresh process resumes the saved native session", async () => {
  const seen: ProviderContext[] = [];
  const { engine, db } = await setup({ claude: async c => {
    seen.push(c);
    const out = new TurnEmitter(c);
    out.session("claude-session");
    if (seen.length === 1) {
      out.start("agent", "tool", "ALFA", "", { itemId: "original-tool" }, {
        activity: { kind: "agent", taskId: "task-alfa", agentStatus: "completed" },
      });
      out.complete("agent");
    }
  }});
  const c = await create(engine, "claude");
  await engine.request({ method: "run.start", conversationId: c.id, text: "start" });
  await settled(engine, c.id);
  const [agent] = db.executions(c.id);
  await engine.request({ method: "run.start", conversationId: c.id, text: "resume the same agent" });
  await settled(engine, c.id);
  expect(seen[1]?.runtime).toBeUndefined();
  expect(seen[1]?.agents).toEqual([{ agentId: agent!.id, name: "ALFA", taskId: "task-alfa", toolUseIds: ["original-tool"], kind: "agent", activationId: agent!.activations.at(-1)!.id }]);
});
it("renames a chat from its menu, trimmed and kept after a reload of the list", async () => {
  const { engine: e } = await setup({});
  const c = await create(e);
  const renamed = (await e.request({
    method: "conversation.rename",
    conversationId: c.id,
    title: "  Nuovo titolo  ",
  })) as Conversation;
  expect(renamed.title).toBe("Nuovo titolo");
  const boot = (await e.request({ method: "bootstrap" })) as {
    conversations: Conversation[];
  };
  expect(boot.conversations.find((x) => x.id === c.id)?.title).toBe(
    "Nuovo titolo",
  );
  await expect(
    e.request({ method: "conversation.rename", conversationId: c.id, title: "   " }),
  ).rejects.toThrow();
});
it("names a chat from its first words without cutting an emoji in half", async () => {
  const { engine: e } = await setup({ codex: async () => {} });
  // The 72nd unit is the first half of the emoji: the title ends before it, whole.
  const c = await create(e);
  await e.request({ method: "run.start", conversationId: c.id, text: `${"a".repeat(71)}🙂 and the rest` });
  await settled(e, c.id);
  const title = e.conversations.get(c.id)!.title;
  expect(title).toBe("a".repeat(71));
  // A lone surrogate is what the shell's JSON parser refuses.
  expect(title).not.toMatch(/\p{Surrogate}/u);
  // A cut that falls between characters is where it was.
  const plain = await create(e);
  await e.request({ method: "run.start", conversationId: plain.id, text: `${"b".repeat(70)}🙂🙂` });
  await settled(e, plain.id);
  expect(e.conversations.get(plain.id)!.title).toBe(`${"b".repeat(70)}🙂`);
});

it("keeps A/B/A native sessions separate and records the selected Codex account on every turn", async () => {
  const { CodexAccounts } = await import("../../providers/src/codex-accounts");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const root = await mkdtemp("/tmp/cadrega-engine-accounts-");
  const accounts = new CodexAccounts(root);
  await accounts.init();
  const a = await accounts.add("A"), b = await accounts.add("B");
  const resumed: (string | undefined)[] = [];
  const { engine, db } = await setup({ codex: async c => {
    resumed.push(c.session?.nativeId);
    expect(c.codexLaunch?.home).toBe(accounts.resolve(c.codexLaunch!.instanceId).home);
    new TurnEmitter(c).session(c.session?.nativeId ?? `native-${c.codexLaunch!.instanceId}`);
  } }, 6, { accounts });
  cleanup.push(async () => { await accounts.close(); await rm(root, { recursive: true, force: true }); });
  const c = await create(engine);
  for (const account of [a, b, a]) {
    // The person's pick of an account is its own command (a message carries no selection to an existing chat).
    await engine.request({ method: "conversation.configure", conversationId: c.id, provider: "codex", providerInstanceId: account.id, model: "", effort: "", fast: false });
    await engine.request({ method: "run.start", conversationId: c.id, text: account.name });
    await settled(engine, c.id);
  }
  expect(resumed).toEqual([undefined, undefined, `native-${a.id}`]);
  expect(db.turns(c.id).map(t => t.providerInstanceId)).toEqual([a.id, b.id, a.id]);
  expect(db.session(c.id, "codex", "/tmp", a.id)?.nativeId).toBe(`native-${a.id}`);
  expect(db.session(c.id, "codex", "/tmp", b.id)?.nativeId).toBe(`native-${b.id}`);
  expect(db.session(c.id, "codex", "/tmp")).toBeNull();
  await engine.request({ method: "conversation.configure", conversationId: c.id, provider: "claude", model: "", effort: "", fast: false });
  expect(engine.conversations.get(c.id)?.providerInstanceId).toBeUndefined();
});

async function accountFixture() {
  const { CodexAccounts } = await import("../../providers/src/codex-accounts");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const root = await mkdtemp("/tmp/cadrega-accounts-engine-");
  const accounts = new CodexAccounts(root);
  await accounts.init();
  const a = await accounts.add("A"), b = await accounts.add("B");
  return { accounts, a, b, cleanup: async () => { await accounts.close(); await rm(root, { recursive: true, force: true }); } };
}
it("keeps Claude API profiles and A/B/A session resumes isolated without journaling credentials", async () => {
  const { ClaudeAccounts } = await import("../../providers/src/claude-accounts");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const root = await mkdtemp("/tmp/cadrega-engine-claude-accounts-");
  const claudeAccounts = new ClaudeAccounts(root);
  await claudeAccounts.init();
  const a = await claudeAccounts.add("Claude API A", "apiKey", "sk-ant-test-engine-a");
  const b = await claudeAccounts.add("Claude API B", "apiKey", "sk-ant-test-engine-b");
  const resumed: (string | undefined)[] = [];
  const { engine, db } = await setup({ claude: async c => {
    const launch = c.claudeLaunch!;
    expect(c.codexLaunch).toBeUndefined();
    expect(launch.home).toBe(claudeAccounts.resolve(launch.instanceId).home);
    resumed.push(c.session?.nativeId);
    new TurnEmitter(c).session(c.session?.nativeId ?? `native-${launch.instanceId}`);
  } }, 6, { claudeAccounts });
  cleanup.push(async () => { await claudeAccounts.close(); await rm(root, { recursive: true, force: true }); });
  const c = await create(engine, "claude");
  for (const account of [a, b, a]) {
    // The person's pick of an account is its own command (a message carries no selection to an existing chat).
    await engine.request({ method: "conversation.configure", conversationId: c.id, provider: "claude", providerInstanceId: account.id, model: "", effort: "", fast: false });
    await engine.request({ method: "run.start", conversationId: c.id, text: account.name });
    await settled(engine, c.id);
  }
  expect(resumed).toEqual([undefined, undefined, `native-${a.id}`]);
  expect(db.turns(c.id).map(t => t.providerInstanceId)).toEqual([a.id, b.id, a.id]);
  expect(db.session(c.id, "claude", "/tmp", a.id)?.nativeId).toBe(`native-${a.id}`);
  expect(db.session(c.id, "claude", "/tmp", b.id)?.nativeId).toBe(`native-${b.id}`);
  expect(db.session(c.id, "claude", "/tmp")).toBeNull();
  expect(JSON.stringify(await engine.request({ method: "bootstrap" }))).not.toContain("sk-ant-test-engine");
  expect(JSON.stringify(db.history(c.id, "show"))).not.toContain("sk-ant-test-engine");
});

it("pins each Claude profile while concurrent chats run and rejects cross-account steering", async () => {
  const { ClaudeAccounts } = await import("../../providers/src/claude-accounts");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const root = await mkdtemp("/tmp/cadrega-engine-claude-concurrent-");
  const claudeAccounts = new ClaudeAccounts(root);
  await claudeAccounts.init();
  const a = await claudeAccounts.add("A", "apiKey", "sk-ant-test-engine-a"), b = await claudeAccounts.add("B", "apiKey", "sk-ant-test-engine-b");
  const contexts: ProviderContext[] = [];
  const steer = vi.fn(async () => ({ delivery: "input_channel" as const }));
  const { engine } = await setup({ claude: async c => {
    contexts.push(c);
    new TurnEmitter(c).session(`native-${c.claudeLaunch!.instanceId}`);
    c.registerSteer!(steer);
    await new Promise<void>(resolve => c.signal.addEventListener("abort", () => resolve(), { once: true }));
  } }, 6, { claudeAccounts });
  cleanup.push(async () => { await claudeAccounts.close(); await rm(root, { recursive: true, force: true }); });
  const first = await create(engine, "claude"), second = await create(engine, "claude");
  const selection = (id: string) => ({ provider: "claude", providerInstanceId: id, model: "", effort: "", fast: false });
  await Promise.all([engine.request({ method: "run.start", conversationId: first.id, text: "A", selection: selection(a.id) }), engine.request({ method: "run.start", conversationId: second.id, text: "B", selection: selection(b.id) })]);
  await vi.waitFor(() => expect(contexts).toHaveLength(2));
  expect(new Set(contexts.map(c => c.claudeLaunch?.home)).size).toBe(2);
  expect(new Set(contexts.map(c => c.claudeLaunch?.apiKey)).size).toBe(2);
  await expect(claudeAccounts.update(a.id, { apiKey: "sk-ant-test-replacement" })).rejects.toThrow("in uso");
  const queued = await engine.request({ method: "queue.add", id: crypto.randomUUID(), conversationId: first.id, text: "for B", attachments: [], selection: selection(b.id) }) as QueuedMessage;
  await expect(engine.request({ method: "queue.send", conversationId: queued.conversationId, id: queued.id, revision: queued.revision, mode: "steer" })).resolves.toMatchObject({ state: "queued", error: expect.stringContaining("different provider or account") });
  expect(steer).not.toHaveBeenCalled();
  for (const c of [first, second]) { await engine.request({ method: "run.cancel", conversationId: c.id, target: shownStopTarget(engine.conversations.get(c.id)!)! }); await settled(engine, c.id); }
  await claudeAccounts.update(a.id, { apiKey: "sk-ant-test-replacement" });
});
it("refuses cross-account steering while letting separate chats use both accounts concurrently", async () => {
  const { accounts, a, b, cleanup: clean } = await accountFixture();
  const contexts: ProviderContext[] = [];
  const steer = vi.fn(async () => ({ delivery: "provider" as const }));
  const { engine } = await setup({ codex: async c => {
    contexts.push(c);
    new TurnEmitter(c).session(`native-${c.codexLaunch!.instanceId}`);
    c.registerSteer!(steer);
    await new Promise<void>(resolve => c.signal.addEventListener("abort", () => resolve(), { once: true }));
  } }, 6, { accounts });
  cleanup.push(clean);
  const first = await create(engine), second = await create(engine);
  const selection = (id: string) => ({ provider: "codex", providerInstanceId: id, model: "", effort: "", fast: false });
  await Promise.all([engine.request({ method: "run.start", conversationId: first.id, text: "A", selection: selection(a.id) }), engine.request({ method: "run.start", conversationId: second.id, text: "B", selection: selection(b.id) })]);
  await vi.waitFor(() => expect(contexts).toHaveLength(2));
  expect(new Set(contexts.map(c => c.codexLaunch?.home)).size).toBe(2);
  const queued = await engine.request({ method: "queue.add", id: crypto.randomUUID(), conversationId: first.id, text: "for B", attachments: [], selection: selection(b.id) }) as QueuedMessage;
  await expect(engine.request({ method: "queue.send", conversationId: queued.conversationId, id: queued.id, revision: queued.revision, mode: "steer" })).resolves.toMatchObject({ state: "queued", error: expect.stringContaining("different provider or account") });
  expect(steer).not.toHaveBeenCalled();
  expect(engine.outbox.list().map(m => m.id)).toContain(queued.id);
  await expect(accounts.update(a.id, { enabled: false })).rejects.toThrow("in uso");
  for (const c of [first, second]) { await engine.request({ method: "run.cancel", conversationId: c.id, target: shownStopTarget(engine.conversations.get(c.id)!)! }); await settled(engine, c.id); }
  await accounts.update(a.id, { enabled: false });
});
// 17 November 2026 (docs/settings.md › «Modello della chat»): the work goes on where it began, and
// another account is refused at the pick while it lives, so the chat never shows B while A works.
it("continues retained work on its original account, and refuses another account until that work has ended", async () => {
  const { accounts, a, b, cleanup: clean } = await accountFixture();
  const seen: string[] = [];
  const runtime = { key: "", live: 1, liveTasks() { return this.live; }, stopTask: async () => {}, close: vi.fn(async () => {}), onContinuation: undefined as (() => void) | undefined, onExit: undefined as ((error?: Error) => void) | undefined };
  const { engine, db } = await setup({ codex: async c => {
    seen.push(c.codexLaunch!.instanceId);
    runtime.key = ["codex", c.codexLaunch!.key, c.cwd, c.model, c.effort ?? "", c.fastTier ? "fast" : "", c.permissionMode, "", "", ""].join("|");
    new TurnEmitter(c).session("original-native");
    if (c.continuation) runtime.live = 0;
    c.keepRuntime!(runtime);
  } }, 6, { accounts });
  cleanup.push(clean);
  const c = await create(engine);
  await engine.request({ method: "run.start", conversationId: c.id, text: "background", selection: { provider: "codex", providerInstanceId: a.id, model: "" } });
  await settled(engine, c.id);
  await expect(engine.request({ method: "conversation.configure", conversationId: c.id, provider: "codex", providerInstanceId: b.id })).rejects.toThrow("sta lavorando");
  expect(engine.conversations.get(c.id)?.providerInstanceId).toBe(a.id);
  expect(runtime.close).not.toHaveBeenCalled();
  await expect(accounts.logout(a.id)).rejects.toThrow("in uso");
  runtime.onContinuation!();
  await vi.waitFor(() => expect(seen).toHaveLength(2));
  await settled(engine, c.id);
  expect(seen).toEqual([a.id, a.id]);
  expect(db.turns(c.id).map(t => t.providerInstanceId)).toEqual([a.id, a.id]);
  // The work has ended: the pick is taken.
  await engine.request({ method: "conversation.configure", conversationId: c.id, provider: "codex", providerInstanceId: b.id });
  expect(engine.conversations.get(c.id)?.providerInstanceId).toBe(b.id);
  await accounts.update(a.id, { enabled: false });
});
it("hands a turn's rate limits to the usage service under the run's account, and says when the turn ended", async () => {
  const observe = vi.fn(),
    turnEnded = vi.fn();
  const { engine } = await setup(
    {
      codex: async (c) => {
        c.usage?.({ windows: [{ id: "primary", kind: "session", usedPercent: 42 }] });
      },
    },
    6,
    { usage: { observe, turnEnded, listeners: new Set(), snapshot: () => ({ accounts: [], scannedAt: null, scanning: false, timeZone: "UTC" }) } as any },
  );
  const c = await create(engine);
  await engine.request({ method: "run.start", conversationId: c.id, text: "go" });
  await settled(engine, c.id);
  expect(observe).toHaveBeenCalledWith("codex:default", { windows: [{ id: "primary", kind: "session", usedPercent: 42 }] });
  expect(turnEnded).toHaveBeenCalledWith("codex:default");
  expect(((await engine.request({ method: "bootstrap" })) as any).usage).toEqual({ accounts: [], scannedAt: null, scanning: false, timeZone: "UTC" });
});
it("creates a chat without a project in its own folder under the chats root and tells the agent where it works", async () => {
  const { mkdtemp, rm, readdir } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = await mkdtemp(join(tmpdir(), "cadrega-recents-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  let seen: ProviderContext | undefined;
  const { engine } = await setup(
    { codex: async (context) => { seen = context; } },
    6,
    { chatsRoot: root },
  );
  const c = (await engine.request({
    method: "conversation.create",
    projectless: true,
    nameHint: "Riassumi il README del progetto",
    provider: "codex",
  })) as Conversation;
  expect(c.projectless).toBe(true);
  expect(c.cwd.startsWith(root)).toBe(true);
  expect(c.cwd.endsWith("riassumi-il-readme-del-progetto")).toBe(true);
  expect((await readdir(c.cwd)).sort()).toEqual(["outputs", "work"]);
  await engine.request({ method: "run.start", conversationId: c.id, text: "Riassumi il README del progetto" });
  await vi.waitFor(() => expect(seen).toBeDefined());
  expect(seen!.cwd).toBe(c.cwd);
  expect(seen!.instruction).toContain("This chat has no project");
  expect(seen!.env?.PWD).toBe(c.cwd);
  await expect(engine.request({ method: "conversation.create", provider: "codex" })).rejects.toThrow(/workspace directory/);
});
it("starts a voice chat from the pill in Recents, names it after the first words and ends the run with the call", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join, basename } = await import("node:path");
  const root = await mkdtemp(join(tmpdir(), "cadrega-voice-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  let close!: () => void;
  const fake: Adapter = async (context) => {
    expect(context.voice?.sdp).toBe("offer");
    expect(context.voice?.instructions).toContain("Always speak Italian.");
    const closed = new Promise<void>((resolve) => (close = resolve));
    context.registerVoice?.({
      start: async () => ({ sdp: "unused" }),
      stop: async () => { context.voiceEvent?.({ type: "closed", reason: "requested" }); close(); },
      text: async () => {},
      effort: async () => {},
    });
    context.voiceEvent?.({ type: "sdp", sdp: "answer" });
    context.voiceEvent?.({ type: "transcript", role: "user", text: "Ciao, organizziamo la settimana" });
    await closed;
  };
  const settings = { voice: "sol", language: "it", style: "natural", instructions: "", effortNotice: true, effortNoticeDismissed: false, pill: true, pillShortcut: "Alt+Shift+Space", voiceShortcut: "", dictation: { engine: "codex", language: "auto", cleanup: { enabled: false, level: "medium", afterSend: "review" } }, realtime: { engine: "codex", voices: {}, looks: {}, speed: 1, language: "auto" } } as const;
  const { engine } = await setup({ codex: fake }, 6, {
    chatsRoot: root,
    voiceSettings: { get: async () => settings, save: async () => {} },
  });
  const started = (await engine.request({ method: "voice.start", sdp: "offer" })) as { conversationId: string; sdp: string };
  expect(started.sdp).toBe("answer");
  const c = engine.conversations.get(started.conversationId)!;
  expect(c.projectless).toBe(true);
  expect(basename(c.cwd)).toBe("chat-vocale");
  expect(c.voice).toBe("active");
  expect(c.title).toBe("Ciao, organizziamo la settimana");
  await expect(engine.request({ method: "voice.start", sdp: "offer" })).rejects.toThrow(/già attiva/);
  await engine.request({ method: "voice.stop", conversationId: c.id });
  expect(await engine.request({ method:"voice.call.list", conversationId:c.id })).toMatchObject([
    {engine:"codex", voice:"sol", status:"ended", entryCount:1, summaryStatus:"unavailable"},
  ]);
  await vi.waitFor(() => expect(engine.runs.has(c.id)).toBe(false));
  expect(engine.conversations.get(c.id)!.voice).toBeUndefined();
  const claude = await create(engine, "claude");
  await expect(engine.request({ method: "voice.start", conversationId: claude.id, sdp: "offer" })).rejects.toThrow(/Codex/);
});

it("rejects a stale whole-stash write and preserves the committed draft", async () => {
  type Stash = import("@cadrega/contracts").Stash;
  let saved: Stash | null = null;
  const { engine } = await setup({}, 6, { stash: { async get() { return saved; }, async save(value) { saved = value; } } });
  const draft = { id: "11111111-1111-4111-8111-111111111111", text: "keep me", savedAt: 1, conversationId: null, attachments: [] };
  const first = engine.request({ method: "stash.save", expectedRevision: 0, stash: { version: 1, entries: [draft], archived: [] } });
  const stale = engine.request({ method: "stash.save", expectedRevision: 0, stash: { version: 1, entries: [], archived: [] } });
  const result = await Promise.allSettled([first, stale]);
  expect(result[0]).toMatchObject({ status: "fulfilled", value: { saved: true, revision: 1 } });
  expect(result[1]).toMatchObject({ status: "rejected", reason: { code: "stash_conflict" } });
  expect(await engine.request({ method: "stash.get" })).toMatchObject({ revision: 1, entries: [draft] });
});
it("does not acknowledge saves when their persistence is unavailable", async () => {
  const { engine } = await setup({});
  await expect(engine.request({ method: "stash.save", stash: { version: 1, entries: [], archived: [] } })).rejects.toThrow("unavailable");
});

it("reports a provider's classified failure once, keeps the boundary it confirmed and says when the limit resets", async () => {
  const failure = {
    class: "usage_limit" as const,
    message: "You've hit your session limit · resets 1:20am (Europe/Rome)",
    code: "rate_limit",
    resetAt: Date.now() + 3_600_000,
    windows: ["five_hour"],
    evidence: "structured" as const,
    retryable: false,
  };
  const { engine, db } = await setup({
    claude: async (c) => {
      const e = new TurnEmitter(c);
      e.session("native-session", "claude");
      // A cursor seen during the turn, behind the failure.
      e.nativeTurn({ assistantMessageId: "early" }, { kind: "claude-assistant", id: "early" });
      throw new ProviderFailure(failure, { kind: "claude-assistant", id: "synthetic" });
    },
  });
  const c = await create(engine, "claude");
  await engine.request({ method: "run.start", conversationId: c.id, text: "go" });
  await settled(engine, c.id);
  expect(db.turns(c.id).at(-1)).toMatchObject({
    status: "failed",
    failure,
    checkpoint: { kind: "claude-assistant", id: "synthetic" },
  });
  const notices = db.page(c.id).items.filter((i) => i.kind === "notice");
  expect(notices).toHaveLength(1);
  expect(notices[0]).toMatchObject({ title: "Usage limit reached", status: "failed", failure });
  expect(engine.conversations.get(c.id)?.resume).toMatchObject({ provider: "claude", failure });
});

it("keeps no checkpoint for a failure the provider did not classify", async () => {
  const { engine, db } = await setup({
    claude: async (c) => {
      const e = new TurnEmitter(c);
      e.session("native-session", "claude");
      e.nativeTurn({ assistantMessageId: "early" }, { kind: "claude-assistant", id: "early" });
      throw new Error("Claude stream ended without a result");
    },
  });
  const c = await create(engine, "claude");
  await engine.request({ method: "run.start", conversationId: c.id, text: "go" });
  await settled(engine, c.id);
  const turn = db.turns(c.id).at(-1)!;
  expect(turn).toMatchObject({ status: "failed", checkpoint: null });
  expect(turn.failure).toBeUndefined();
  expect(db.page(c.id).items.find((i) => i.kind === "notice")?.title).toBe("Turn failed");
});

it("shows when the provider reads a steer, and withdraws or hurries one it still holds", async () => {
  let ready!: () => void;
  const registered = new Promise<void>((r) => (ready = r));
  let context!: ProviderContext;
  const held = new Set<string>();
  const hurried: string[] = [];
  const { engine, db } = await setup({
    claude: async (c) => {
      context = c;
      new TurnEmitter(c).session("native-steer");
      const unregister = c.registerSteer!(async (input) => {
        held.add(input.id);
        return { delivery: "input_channel", awaiting: true };
      });
      const unregisterInput = c.registerInputControl!({
        withdraw: async (id) => {
          if (!held.delete(id)) return false;
          c.inputState!(id, "withdrawn", Date.now());
          return true;
        },
        now: async (id) => {
          if (!held.has(id)) return false;
          hurried.push(id);
          return true;
        },
      });
      ready();
      await new Promise<void>((resolve) =>
        c.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      unregister();
      unregisterInput();
    },
  });
  const c = await create(engine, "claude");
  await engine.request({ method: "run.start", conversationId: c.id, text: "Start" });
  await registered;
  const selection = { provider: "claude", model: "", effort: "", fast: false };
  const steer = async (text: string) => {
    const queued = (await engine.request({
      method: "queue.add",
      id: crypto.randomUUID(),
      conversationId: c.id,
      text,
      attachments: [],
      selection,
    })) as QueuedMessage;
    await engine.request({ method: "queue.send", conversationId: queued.conversationId, id: queued.id, revision: queued.revision, mode: "steer" });
    return queued.id;
  };
  const row = (queueId: string) =>
    db.page(c.id).items.find((i) => i.userInput?.queueId === queueId)!;
  const read = await steer("read this"),
    takeBack = await steer("never mind"),
    hurry = await steer("this first");
  expect(row(read).userInput).toEqual({ queueId: read, delivery: "input_channel", awaiting: true });
  // The model takes it: read, at that moment, with nothing left to control.
  context.inputState!(read, "seen", 1_700_000_000_000);
  await engine.flush();
  expect(row(read).userInput).toEqual({ queueId: read, delivery: "input_channel", seenAt: 1_700_000_000_000 });
  await expect(engine.request({ method: "input.withdraw", conversationId: c.id, queueId: takeBack })).resolves.toEqual({ done: true });
  expect(row(takeBack).userInput).toEqual({ queueId: takeBack, delivery: "withdrawn" });
  await expect(engine.request({ method: "input.withdraw", conversationId: c.id, queueId: takeBack })).resolves.toEqual({ done: false });
  await expect(engine.request({ method: "input.now", conversationId: c.id, queueId: hurry })).resolves.toEqual({ done: true });
  expect(hurried).toEqual([hurry]);
  // A withdrawal reported by mistake does not survive the model reading it.
  context.inputState!(hurry, "withdrawn", 1_700_000_000_500);
  context.inputState!(hurry, "seen", 1_700_000_001_000);
  await engine.flush();
  expect(row(hurry).userInput).toEqual({ queueId: hurry, delivery: "input_channel", seenAt: 1_700_000_001_000 });
  await engine.request({ method: "run.cancel", conversationId: c.id, target: shownStopTarget(engine.conversations.get(c.id)!)! });
  await settled(engine, c.id);
  // Without a run nothing is held any more.
  await expect(engine.request({ method: "input.now", conversationId: c.id, queueId: hurry })).resolves.toEqual({ done: false });
});

it("deletes a queued message whatever revision the window held, and twice is once", async () => {
  const { engine } = await setup({});
  const c = await create(engine);
  const selection = { provider: "codex", model: "", effort: "", fast: false };
  const queued = (await engine.request({
    method: "queue.add",
    id: crypto.randomUUID(),
    conversationId: c.id,
    text: "first",
    attachments: [],
    selection,
  })) as QueuedMessage;
  const edited = (await engine.request({ method: "queue.edit", conversationId: queued.conversationId, id: queued.id, revision: queued.revision, text: "edited", attachments: [], selection })) as QueuedMessage;
  expect(edited.revision).toBe(2);
  // The window still had revision 1.
  const removed = (await engine.request({ method: "queue.remove", conversationId: queued.conversationId, id: queued.id, revision: queued.revision })) as QueuedMessage;
  expect(removed.state).toBe("removed");
  await expect(engine.request({ method: "queue.remove", conversationId: queued.conversationId, id: queued.id, revision: 1 })).resolves.toMatchObject({ state: "removed" });
  expect(engine.outbox.list()).toEqual([]);
});

it("shows a steer as waiting when the provider says so late, and returns one the model never read to the queue", async () => {
  let ready!: () => void;
  const registered = new Promise<void>((r) => (ready = r));
  let context!: ProviderContext;
  const { engine, db } = await setup({
    claude: async (c) => {
      context = c;
      new TurnEmitter(c).session("native-steer");
      const unregister = c.registerSteer!(async (input) => {
        // The provider reports it queued before the steer call returns.
        c.inputState!(input.id, "queued", Date.now());
        return { delivery: "input_channel" };
      });
      ready();
      await new Promise<void>((resolve) =>
        c.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      unregister();
    },
  });
  const c = await create(engine, "claude");
  await engine.request({ method: "run.start", conversationId: c.id, text: "Start" });
  await registered;
  const selection = { provider: "claude", model: "", effort: "", fast: false };
  const queued = (await engine.request({
    method: "queue.add",
    id: crypto.randomUUID(),
    conversationId: c.id,
    text: "tranne il sito locale",
    attachments: [],
    selection,
  })) as QueuedMessage;
  await engine.request({ method: "queue.send", conversationId: queued.conversationId, id: queued.id, revision: queued.revision, mode: "steer" });
  const row = () => db.page(c.id).items.find((i) => i.userInput?.queueId === queued.id)!;
  expect(row().userInput).toEqual({ queueId: queued.id, delivery: "input_channel", awaiting: true });
  expect(engine.outbox.list()).toEqual([]);
  // The run ends before the model reads it.
  context.inputState!(queued.id, "dropped", Date.now());
  await vi.waitFor(() => expect(engine.outbox.list().map((m) => m.id)).toEqual([queued.id]));
  expect(engine.outbox.list()[0]).toMatchObject({ state: "queued", error: expect.stringContaining("tornato in coda") });
  await engine.flush();
  expect(row().userInput).toEqual({ queueId: queued.id, delivery: "not_sent" });
  await engine.request({ method: "run.cancel", conversationId: c.id, target: shownStopTarget(engine.conversations.get(c.id)!)! });
  await settled(engine, c.id);
});

it("tells the window when a lone background command starts and when it ends", async () => {
  let finish!: () => void;
  const hold = new Promise<void>((resolve) => (finish = resolve));
  const { engine } = await setup({
    claude: async (c) => {
      const out = new TurnEmitter(c);
      out.session("native-shell");
      out.start("shell", "tool", "Sleep", "", {}, {
        activity: { kind: "command", background: true, command: "sleep 1", taskId: "b44altmd0", taskType: "local_bash" },
      });
      await hold;
      out.complete("shell");
    },
  });
  const latest: { status: string }[][] = [];
  engine.listeners.add((p) => {
    if (p.type === "executions") latest.push(p.executions);
  });
  const c = await create(engine, "claude");
  await engine.request({ method: "run.start", conversationId: c.id, text: "go" });
  await vi.waitFor(() => expect(latest.at(-1)?.[0]?.status).toBe("running"));
  finish();
  await settled(engine, c.id);
  await vi.waitFor(() => expect(latest.at(-1)?.[0]?.status).toBe("completed"));
});

it("does not call a row the session keeps running interrupted when the person stops the turn", async () => {
  let ready!: () => void;
  const started = new Promise<void>((resolve) => (ready = resolve));
  const { engine, db } = await setup({
    claude: async (c) => {
      const out = new TurnEmitter(c);
      out.session("native-kept");
      out.start("shell", "tool", "Sleep", "", {}, {
        activity: { kind: "command", background: true, command: "sleep 1", taskId: "b44altmd0", taskType: "local_bash" },
      });
      out.start("step", "tool", "Read", "", {}, { activity: { kind: "file.read" } });
      ready();
      await new Promise<void>((resolve) => c.signal.addEventListener("abort", () => resolve(), { once: true }));
      out.seal("interrupted", (item) => !!item.detail.activity?.taskId);
    },
  });
  const c = await create(engine, "claude");
  await engine.request({ method: "run.start", conversationId: c.id, text: "go" });
  await started;
  await engine.request({ method: "run.cancel", conversationId: c.id, target: shownStopTarget(engine.conversations.get(c.id)!)! });
  await settled(engine, c.id);
  await engine.flush();
  const items = db.page(c.id).items;
  expect(items.find((i) => i.activity?.taskId)?.status).toBe("completed");
  expect(items.find((i) => i.activity?.kind === "file.read")?.status).toBe("interrupted");
  expect(db.executions(c.id)[0]).toMatchObject({ status: "running" });
});

it.each([false, true])("sends a message refused by a closing turn as the next turn, and shows it once (bound %s)", async (bound) => {
  const texts: string[] = [];
  let ready!: () => void;
  const registered = new Promise<void>((r) => (ready = r));
  const { engine, db } = await setup({
    claude: async (c) => {
      texts.push(c.text);
      new TurnEmitter(c).session("native-closing");
      if (texts.length > 1) return;
      let close!: () => void;
      const closed = new Promise<void>((r) => (close = r));
      const unregister = c.registerSteer!(async () => {
        close();
        throw new SteerUnavailable("Claude has finished accepting live input", true);
      });
      ready();
      await closed;
      unregister();
    },
  });
  const c = await create(engine, "claude");
  await engine.request({ method: "run.start", conversationId: c.id, text: "Start" });
  await registered;
  const queued = (await engine.request({
    method: "queue.add",
    id: crypto.randomUUID(),
    conversationId: c.id,
    text: "e poi questo",
    attachments: [],
    selection: { provider: "claude", model: "", effort: "", fast: false },
  })) as QueuedMessage;
  const sent = (await engine.request({
    method: "queue.send",
    conversationId: queued.conversationId,
    id: queued.id,
    revision: queued.revision,
    mode: "steer",
    ...(bound ? { expectedRunId: engine.conversations.get(c.id)!.runId } : {}),
  })) as QueuedMessage;
  expect(sent).toMatchObject({ state: "sent", delivery: "new_turn" });
  expect(engine.outbox.list()).toEqual([]);
  await settled(engine, c.id);
  expect(texts).toHaveLength(2);
  expect(texts[1]).toContain("e poi questo");
  await engine.flush();
  const rows = db.page(c.id).items.filter((i) => i.kind === "user" && i.text === "e poi questo");
  // The refused copy is hidden, the turn's own opens the next run.
  expect(rows.filter((i) => i.userInput?.delivery !== "withdrawn")).toHaveLength(1);
});
it("keeps a message in the queue, without a second copy in the chat, when a live turn refuses it", async () => {
  let ready!: () => void;
  const registered = new Promise<void>((r) => (ready = r));
  const { engine, db } = await setup({
    claude: async (c) => {
      new TurnEmitter(c).session("native-refused");
      const unregister = c.registerSteer!(async () => {
        throw new SteerUnavailable("Not now");
      });
      ready();
      await new Promise<void>((resolve) =>
        c.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      unregister();
    },
  });
  const c = await create(engine, "claude");
  await engine.request({ method: "run.start", conversationId: c.id, text: "Start" });
  await registered;
  const queued = (await engine.request({
    method: "queue.add",
    id: crypto.randomUUID(),
    conversationId: c.id,
    text: "resto qui",
    attachments: [],
    selection: { provider: "claude", model: "", effort: "", fast: false },
  })) as QueuedMessage;
  const kept = (await engine.request({
    method: "queue.send",
    conversationId: queued.conversationId,
    id: queued.id,
    revision: queued.revision,
    mode: "steer",
  })) as QueuedMessage;
  expect(kept).toMatchObject({ state: "queued", error: "Not now" });
  await engine.flush();
  expect(db.page(c.id).items.find((i) => i.userInput?.queueId === queued.id)?.userInput).toEqual({
    queueId: queued.id,
    delivery: "withdrawn",
  });
  await engine.request({ method: "run.cancel", conversationId: c.id, target: shownStopTarget(engine.conversations.get(c.id)!)! });
  await settled(engine, c.id);
});

it("cancels and resumes Antigravity while the other four providers keep their own live work", async () => {
  const contexts = new Map<Provider, ProviderContext>();
  let antigravityCalls = 0;
  const wait: Adapter = async (context) => {
    contexts.set(context.provider, context);
    const emit = new TurnEmitter(context);
    emit.session(`native-${context.conversationId}`);
    emit.start("tool", "tool", "Own work");
    if (context.provider === "antigravity" && ++antigravityCalls === 2) {
      expect(context.session?.nativeId).toBe(`native-${context.conversationId}`);
      emit.complete("tool");
      return;
    }
    await new Promise<void>((resolve) => context.signal.addEventListener("abort", () => resolve(), { once: true }));
    emit.seal("interrupted");
  };
  const { engine, db } = await setup({ antigravity: wait, codex: wait, claude: wait, grok: wait, meta: wait });
  const chats = await Promise.all((["antigravity", "codex", "claude", "grok", "meta"] as Provider[]).map((provider) => create(engine, provider)));
  for (const chat of chats) await engine.request({ method: "run.start", conversationId: chat.id, text: "Keep doing your own work" });
  for (let n = 0; n < 100 && contexts.size < chats.length; n++) await delay(10);
  expect(contexts.size).toBe(5);
  const anti = chats[0]!;
  await engine.request({ method: "run.cancel", conversationId: anti.id, target: shownStopTarget(engine.conversations.get(anti.id)!)! });
  await settled(engine, anti.id);
  expect(db.turns(anti.id).at(-1)).toMatchObject({ status: "interrupted", checkpoint: null });
  const turnId = engine.conversations.get(anti.id)!.resume!.turnId;
  await engine.request({ method: "run.resume", conversationId: anti.id, turnId });
  await settled(engine, anti.id);
  expect(db.turns(anti.id).at(-1)?.status).toBe("completed");
  for (const other of chats.slice(1)) {
    expect(contexts.get(other.provider)!.signal.aborted).toBe(false);
    expect(engine.conversations.get(other.id)!.state).toBe("running");
    expect(db.turns(other.id).at(-1)?.status).toBe("running");
    expect(db.page(other.id).items.find((i) => i.title === "Own work")?.status).toBe("running");
  }
});

it("passes Antigravity setup environment only to that provider and never journals it", async () => {
  const service = new AntigravityService({ root: "/tmp/cadrega-antigravity-profile-fixture", cwd: "/tmp" });
  const seen = new Map<Provider, ProviderContext>();
  const adapter: Adapter = async (context) => { seen.set(context.provider, context); new TurnEmitter(context).session(`native-${context.provider}`); };
  const { engine, db } = await setup({ antigravity: adapter, codex: adapter }, 6, { antigravity: service });
  for (const provider of ["antigravity", "codex"] as const) {
    const c = await create(engine, provider);
    await engine.request({ method: "run.start", conversationId: c.id, text: "Own session" });
    await settled(engine, c.id);
    expect(JSON.stringify(db.page(c.id))).not.toContain("/tmp/cadrega-antigravity-profile-fixture");
  }
  expect(seen.get("antigravity")!.env.CADREGA_ANTIGRAVITY_DIR).toBe("/tmp/cadrega-antigravity-profile-fixture");
  expect(seen.get("codex")!.env.CADREGA_ANTIGRAVITY_DIR).toBeUndefined();
  await service.close();
});

it("blocks only Antigravity admission during setup, without taking an execution slot from another provider", async () => {
  const service = new AntigravityService({ root: "/tmp/unused-antigravity-profile", cwd: "/tmp" });
  const busy = vi.spyOn(service, "busy", "get").mockReturnValue(true);
  const adapter: Adapter = async () => {};
  const { engine, db } = await setup({ antigravity: adapter, codex: adapter }, 6, { antigravity: service });
  const anti = await create(engine, "antigravity"), codex = await create(engine, "codex");
  await expect(engine.request({ method: "run.start", conversationId: anti.id, text: "Wait" })).rejects.toThrow("setup");
  expect(db.turns(anti.id)).toHaveLength(0);
  await engine.request({ method: "run.start", conversationId: codex.id, text: "Proceed" });
  await settled(engine, codex.id);
  expect(db.turns(codex.id).at(-1)?.status).toBe("completed");
  busy.mockRestore();
  await service.close();
});

it("instructs a fresh Antigravity fork to read its frozen Cadrega history without transferring native tasks", async () => {
  let context: ProviderContext | undefined;
  const { engine, db } = await setup({ antigravity: async (c) => { context = c; new TurnEmitter(c).session("new-fork-session"); } });
  const c = await create(engine, "antigravity");
  const operationId = "antigravity-history-fixture";
  const fork = { ...c, forkOperationId: operationId };
  db.append([{ type: "fork.updated", conversationId: c.id, operation: {
    id: operationId, sourceConversationId: "source", sourceTurnId: "source-turn", cutoff: 1,
    conversation: fork, mode: "current", phase: "ready", seeds: [], handoffs: ["antigravity:default"],
    branch: null, worktree: "/tmp", updatedAt: Date.now(),
  } }]);
  engine.conversations.set(c.id, fork);
  await engine.request({ method: "run.start", conversationId: c.id, text: "Continue the saved work" });
  await settled(engine, c.id);
  expect(context!.session).toBeNull();
  expect(context!.agents).toEqual([]);
  expect(context!.instruction).toContain("fresh Antigravity session");
  expect(context!.instruction).toContain("read the original task, decisions and completed work");
  expect(context!.instruction).toContain("No native transcript or running subagents were transferred");
  expect(db.turns(c.id).at(-1)?.native.sessionId).toBe("new-fork-session");
});

describe("apps in a turn", () => {
  const appsOf = async (off: string[]) => {
    const directory = await mkdtemp(join(tmpdir(), "apps-"));
    cleanup.push(() => rm(directory, { recursive: true, force: true }));
    const apps = new AppService(directory);
    await apps.load();
    for (const id of off) await apps.setEnabled(id, false);
    return apps;
  };
  const fakeCanvas = () => {
    const issued: (CanvasScope | undefined)[] = [];
    return { issued, canvasMcp: { issue: (_signal?: AbortSignal, _cwd?: string, _id?: string, scope?: CanvasScope) => (issued.push(scope), { access: { url: "http://127.0.0.1:1/mcp", token: "t" }, revoke() {} }) } };
  };
  const turn = async (engine: Engine, id: string) => {
    await engine.request({ method: "run.start", conversationId: id, text: "go" });
    await settled(engine, id);
  };

  it("with every app on, an agent reads what it read before", async () => {
    const { canvasMcp, issued } = fakeCanvas();
    let seen: ProviderContext | undefined;
    const { engine } = await setup({ codex: async (c) => void (seen = c) }, 6, { apps: await appsOf([]), canvasMcp, spazio: { listeners: new Set() } as never, styles: { listeners: new Set() } as never });
    const c = await create(engine);
    await turn(engine, c.id);
    expect(issued[0]).toEqual({ canvas: true, visual: true, pages: true, styles: true });
    expect(seen!.instruction).toContain(`\n${CANVAS_INSTRUCTION}\n${SPAZIO_INSTRUCTION}\n${STYLE_INSTRUCTION}`);
  });

  it("an app turned off takes its tools and its words out of the next turn, and leaves the others", async () => {
    const { canvasMcp, issued } = fakeCanvas();
    let seen: ProviderContext | undefined;
    const { engine } = await setup({ codex: async (c) => void (seen = c) }, 6, { apps: await appsOf(["styles", "visual"]), canvasMcp, spazio: { listeners: new Set() } as never, styles: { listeners: new Set() } as never });
    const c = await create(engine);
    await turn(engine, c.id);
    expect(issued[0]).toEqual({ canvas: true, visual: false, pages: true, styles: false });
    expect(seen!.instruction).toContain(CANVAS_ONLY_INSTRUCTION);
    expect(seen!.instruction).not.toContain(VISUAL_INSTRUCTION);
    expect(seen!.instruction).toContain(SPAZIO_INSTRUCTION);
    expect(seen!.instruction).not.toContain(STYLE_INSTRUCTION);
  });

  it("with every app on the canvas server turned off, the session gets no server at all", async () => {
    const { canvasMcp, issued } = fakeCanvas();
    let seen: ProviderContext | undefined;
    const { engine } = await setup({ codex: async (c) => void (seen = c) }, 6, { apps: await appsOf(["canvas", "visual", "pages", "styles"]), canvasMcp });
    const c = await create(engine);
    await turn(engine, c.id);
    expect(issued).toEqual([]);
    expect(seen!.canvas).toBeUndefined();
  });

  it("browser, pull requests and terminal follow their switches", async () => {
    const browser = vi.fn(async () => ({ access: {} as never, close: async () => {} }));
    const observe = vi.fn(), turnEnded = vi.fn(async () => {});
    const pullRequestsMcp = { issue: vi.fn(() => ({ access: { url: "http://127.0.0.1:1/mcp", token: "t" }, revoke() {} })) };
    let seen: ProviderContext | undefined;
    const { engine } = await setup({ codex: async (c) => void (seen = c) }, 6, {
      apps: await appsOf(["browser", "pull-requests", "terminal"]),
      browser: browser as never,
      pullRequests: { observe, turnEnded, retain() {}, listeners: new Set(), snapshot: () => ({}) } as never,
      pullRequestsMcp,
    });
    (engine as unknown as { options: { history: unknown } }).options.history = () => ({ instruction: "", environmentInstruction: "USE THE TERMINAL", env: {}, revoke() {} });
    const c = await create(engine);
    await turn(engine, c.id);
    expect(browser).not.toHaveBeenCalled();
    expect(pullRequestsMcp.issue).not.toHaveBeenCalled();
    expect(turnEnded).not.toHaveBeenCalled();
    expect(seen!.browser).toBeUndefined();
    expect(seen!.pullRequests).toBeUndefined();
    expect(seen!.instruction).not.toContain("USE THE TERMINAL");
  });

  it("a live session keeps the apps it started with: turning one off must not stop work in progress", async () => {
    const { canvasMcp, issued } = fakeCanvas();
    const apps = await appsOf([]);
    const attached: boolean[] = [];
    const close = vi.fn(async () => {});
    const { engine } = await setup(
      {
        codex: async (c) => {
          attached.push(!!c.runtime);
          c.keepRuntime!((c.runtime as never) ?? { key: ["codex", c.cwd, c.model, c.effort ?? "", c.fastTier ? "fast" : "", c.permissionMode, "", "", "canvas"].join("|"), liveTasks: () => 1, stopTask: async () => {}, close });
        },
      },
      6,
      { apps, canvasMcp },
    );
    const c = await create(engine);
    await turn(engine, c.id);
    await apps.setEnabled("canvas", false);
    await apps.setEnabled("pages", false);
    await turn(engine, c.id);
    expect(attached).toEqual([false, true]);
    expect(close).not.toHaveBeenCalled();
    expect(issued.at(-1)).toEqual({ canvas: true, visual: true, pages: true, styles: true });
  });

  it("says each app's state, with the ones whose switch lives elsewhere read from there", async () => {
    const { engine } = await setup({}, 6, { apps: await appsOf(["canvas"]) });
    const listed = (await engine.request({ method: "apps.list" })) as AppEntry[];
    expect(listed.find((app) => app.id === "canvas")).toMatchObject({ enabled: false, tier: "certified", off: "everything" });
    expect(listed.find((app) => app.id === "memory")).toMatchObject({ enabled: true, managedIn: "history" });
    expect(listed.find((app) => app.id === "bots")).toMatchObject({ enabled: false, managedIn: "bots" });
    await expect(engine.request({ method: "apps.setEnabled", id: "wallet", enabled: false })).rejects.toThrow(/cannot be turned off/);
    await expect(engine.request({ method: "apps.setEnabled", id: "memory", enabled: false })).rejects.toThrow(/own page/);
    await expect(engine.request({ method: "apps.setEnabled", id: "nonsense", enabled: false })).rejects.toThrow(/no such app/);
  });
});

describe("the Wallet in a turn", () => {
  const server = (name: string) => ({ name, label: name, url: `http://127.0.0.1:1/c/${name}` });
  const fakeWallet = (start: string[]) => {
    const state = { list: start, issued: 0, revoked: 0 };
    const wallet = {
      listeners: new Set(),
      issue: () => {
        if (!state.list.length) return undefined;
        state.issued++;
        return { access: { token: `token-${state.issued}`, servers: state.list.map(server) }, revoke: () => void state.revoked++ };
      },
      instruction: (_owner: unknown, access: { servers: unknown[] } | undefined) => (access ? "\nWALLET IS HERE" : "\nWALLET WAITS"),
    } as unknown as WalletService;
    return { wallet, state };
  };

  it("gives the session its servers and token, says so to the agent, and revokes when the turn ends", async () => {
    const { wallet, state } = fakeWallet(["wallet_linear"]);
    let seen: ProviderContext | undefined;
    const { engine } = await setup({ codex: async (c) => void (seen = c) }, 6, { wallet });
    const c = await create(engine);
    await engine.request({ method: "run.start", conversationId: c.id, text: "go" });
    await settled(engine, c.id);
    expect(seen!.wallet).toEqual({ token: "token-1", servers: [server("wallet_linear")] });
    expect(seen!.instruction).toContain("WALLET IS HERE");
    expect(state.revoked).toBe(1);
  });

  it("gives a turn nothing when nothing is ready, and still tells the agent what is waiting", async () => {
    const { wallet } = fakeWallet([]);
    let seen: ProviderContext | undefined;
    const { engine } = await setup({ codex: async (c) => void (seen = c) }, 6, { wallet });
    const c = await create(engine);
    await engine.request({ method: "run.start", conversationId: c.id, text: "go" });
    await settled(engine, c.id);
    expect(seen!.wallet).toBeUndefined();
    expect(seen!.instruction).toContain("WALLET WAITS");
  });

  it("a retained session keeps its token and its list: a new card must not stop work in progress", async () => {
    const { wallet, state } = fakeWallet(["wallet_linear"]);
    const seen: (ProviderContext["wallet"] | undefined)[] = [];
    const attached: boolean[] = [];
    const runtimes: { key: string; close: ReturnType<typeof vi.fn> }[] = [];
    const { engine } = await setup(
      {
        codex: async (c) => {
          seen.push(c.wallet);
          attached.push(!!c.runtime);
          const runtime = (c.runtime as never) ?? {
            key: ["codex", c.cwd, c.model, c.effort ?? "", c.fastTier ? "fast" : "", c.permissionMode, "", "", ""].join("|"),
            liveTasks: () => 1,
            stopTask: async () => {},
            close: vi.fn(async () => {}),
          };
          if (!c.runtime) runtimes.push(runtime);
          c.keepRuntime!(runtime);
        },
      },
      6,
      { wallet },
    );
    const c = await create(engine);
    const turn = async () => {
      await engine.request({ method: "run.start", conversationId: c.id, text: "go" });
      await settled(engine, c.id);
    };
    await turn();
    await turn();
    expect(attached).toEqual([false, true]);
    expect(seen.map((access) => access?.token)).toEqual(["token-1", "token-1"]);
    expect(state.issued).toBe(1);
    expect(state.revoked).toBe(0);
    state.list = ["wallet_linear", "wallet_notion"];
    await turn();
    expect(attached).toEqual([false, true, true]);
    expect(runtimes[0]!.close).not.toHaveBeenCalled();
    expect(seen.at(-1)?.servers.map((entry) => entry.name)).toEqual(["wallet_linear"]);
    expect(seen.at(-1)?.token).toBe("token-1");
  });
});

it("holds the workspace and the sidebar for every page, and tells them the appearance saved", async () => {
  const memory = <T>() => {
    let value: T | null = null;
    return { get: async () => value, save: async (next: T) => void (value = next) };
  };
  const appearance = memory<import("@cadrega/contracts").Appearance>();
  const { engine } = await setup({}, 6, {
    workspace: workspaceDocument(memory()),
    sidebar: sidebarDocument(memory()),
    appearance,
  });
  const pushes: Push[] = [];
  engine.listeners.add((push) => pushes.push(push));
  // What a new connection is told first.
  const first = engine.sharedState();
  // …and what the accounts need (docs/notch.md), always: none here.
  expect(first.map((push) => push.type)).toEqual(["workspace", "sidebar", "accounts"]);
  expect(first.at(-1)).toEqual({ type: "accounts", needs: {}, only: "needs" });
  const got = (await engine.request({ method: "workspace.get" })) as { workspace: { tabs: unknown[] }; revision: number };
  expect(got).toEqual({ workspace: expect.objectContaining({ tabs: [], layouts: {} }), revision: expect.any(Number) });
  const id = "11111111-1111-4111-8111-111111111111";
  const applied = await engine.request({
    method: "workspace.apply",
    ops: [{ type: "tool.open", owner: "new", tool: "terminal", id }],
    clientId: "page",
    seq: 1,
  });
  expect(applied).toEqual({ revision: got.revision + 1 });
  expect(pushes).toEqual([
    { type: "workspace", workspace: expect.objectContaining({ tabs: [expect.objectContaining({ id })] }), revision: got.revision + 1, clientId: "page" },
  ]);
  // Wire 4: a pin adds a chat this Computer has.
  const c = await create(engine);
  await engine.request({ method: "sidebar.apply", ops: [{ type: "chat.pin", id: c.id, pinned: true }] });
  expect(pushes.at(-1)).toMatchObject({ type: "sidebar", sidebar: { pinned: [c.id] } });
  expect(pushes.at(-1)).not.toHaveProperty("clientId");
  expect(await engine.request({ method: "sidebar.get" })).toMatchObject({ sidebar: { pinned: [c.id] }, revision: expect.any(Number) });
  // An op the union does not know is refused before it reaches the document.
  await expect(engine.request({ method: "workspace.apply", ops: [{ type: "tab.fly", owner: "new" }] })).rejects.toThrow();
  const saved = { ...(await import("@cadrega/contracts")).appearanceSchema.parse({}), theme: "light" as const };
  await engine.request({ method: "appearance.save", appearance: saved, clientId: "settings" });
  expect(pushes.at(-1)).toEqual({ type: "appearance", appearance: saved, clientId: "settings" });
  expect(await appearance.get()).toEqual(saved);
});

it("tells every window which chats images came to, as they come", async () => {
  const { engine } = await setup({});
  const c = await create(engine);
  const pushes: Push[] = [];
  engine.listeners.add((push) => pushes.push(push));
  const item = { id: "shot", conversationId: c.id, runId: "r", kind: "tool", title: "Screenshot", text: "", provider: "codex", status: "completed" };
  (engine as any).emit({ type: "item.start", item: { ...item, id: "plain" } });
  await engine.flush();
  expect(pushes.filter((p) => p.type === "media")).toEqual([]);
  (engine as any).emit({ type: "item.start", item: { ...item, media: [{ id: "m1", type: "image/png", name: "shot.png" }] } });
  await engine.flush();
  expect(pushes.filter((p) => p.type === "media")).toEqual([{ type: "media", conversationIds: [c.id] }]);
});
it("tells every window when the provider accounts change, to read the catalog again", async () => {
  const { engine } = await setup({});
  const pushes: unknown[] = [];
  engine.listeners.add((p) => pushes.push(p));
  engine.accountsChanged();
  expect(pushes).toEqual([{ type: "accounts", needs: {} }]);
});

describe("what an account needs (docs/notch.md): one state per account, in the core, from structure only", () => {
  const SECRETS = ["diag.person@example.com", "sk-ant-api03-DIAGkeyfragment9", "DIAGtoken42", "pay.example.com"];
  const needsOf = (pushes: Push[]) => pushes.filter((p): p is Extract<Push, { type: "accounts" }> => p.type === "accounts").map((p) => p.needs);
  const needs = (e: Engine) => (e.sharedState().find((p) => p.type === "accounts") as Extract<Push, { type: "accounts" }>).needs;
  /** Grok refusing the account as its CLI does: a JSON-RPC error, classified at Grok's border. */
  const grokRefusal = (message: string, code = -32000) => new ProviderFailure(grokFailure(new RpcRequestError(code, message), "login")!);
  const refused = (need: "signin" | "key" | "billing") => new ProviderFailure({ class: "auth", message: "Unauthorized", need, evidence: "structured", retryable: false });
  const go = async (e: Engine, c: Conversation, text = "go") => {
    await e.request({ method: "run.start", conversationId: c.id, text });
    await settled(e, c.id);
  };

  it("is set by a turn refused for the account, told as a word, and cleared by a turn that goes through", async () => {
    let refuse = true;
    const { engine } = await setup({
      demo: async (c) => {
        new TurnEmitter(c).session("native-demo");
        if (refuse) throw new ProviderFailure(accountRefusal(DEMO_REFUSALS["pagamento rifiutato"]!.message, DEMO_REFUSALS["pagamento rifiutato"]!.evidence)!);
      },
    });
    const pushes: Push[] = [];
    engine.listeners.add((p) => pushes.push(p));
    const c = await create(engine, "demo");
    await go(engine, c);
    expect(engine.conversations.get(c.id)?.resume?.failure).toMatchObject({ class: "auth", need: "billing" });
    expect(needsOf(pushes)).toEqual([{ "demo:default": "billing" }]);
    expect(pushes.filter((p) => p.type === "accounts")).toEqual([{ type: "accounts", needs: { "demo:default": "billing" }, only: "needs" }]);
    // A window that connects now is told it at once.
    expect(engine.sharedState().filter((p) => p.type === "accounts")).toEqual([{ type: "accounts", needs: { "demo:default": "billing" }, only: "needs" }]);
    // None of the provider's words leaves as the account's state; they stay in the chat's own failure.
    const told = JSON.stringify([...pushes.filter((p) => p.type === "accounts"), ...engine.sharedState()]);
    for (const secret of SECRETS) expect(told).not.toContain(secret);
    expect(engine.conversations.get(c.id)?.resume?.failure?.message).toContain("pay.example.com");
    refuse = false;
    await go(engine, c, "again");
    expect(needsOf(pushes).at(-1)).toEqual({});
    expect(engine.sharedState().filter((p) => p.type === "accounts")).toEqual([{ type: "accounts", needs: {}, only: "needs" }]);
  });

  it("says nothing new for a failure that needs nothing of the account, nor for one already said", async () => {
    let fail: Error | null = new Error("Grok stopped: error");
    const { engine } = await setup({
      grok: async (c) => {
        new TurnEmitter(c).session("native-grok");
        if (fail) throw fail;
      },
    });
    const pushes: Push[] = [];
    engine.listeners.add((p) => pushes.push(p));
    const c = await create(engine, "grok");
    await go(engine, c);
    expect(engine.conversations.get(c.id)?.resume?.failure).toBeUndefined();
    expect(needsOf(pushes)).toEqual([]);
    // The words of a refusal, thrown as words: still nothing (rule 1).
    fail = new Error("Grok stopped: 401 Unauthorized");
    await go(engine, c, "words");
    expect(needsOf(pushes)).toEqual([]);
    fail = grokRefusal("Authentication required");
    for (const text of ["one", "two"]) await go(engine, c, text);
    expect(needsOf(pushes)).toEqual([{ "grok:default": "signin" }]);
  });

  it("keeps two accounts of one provider apart, and a new key clears only its own", async () => {
    const { ClaudeAccounts } = await import("../../providers/src/claude-accounts");
    const { claudeFailure } = await import("../../providers/src/failure");
    const { mkdtemp, rm } = await import("node:fs/promises");
    const root = await mkdtemp("/tmp/cadrega-engine-needs-");
    const claudeAccounts = new ClaudeAccounts(root);
    await claudeAccounts.init();
    const a = await claudeAccounts.add("Lavoro", "apiKey", "sk-ant-test-needs-a");
    const b = await claudeAccounts.add("Casa", "apiKey", "sk-ant-test-needs-b");
    let gate: Promise<void> | undefined;
    const { engine } = await setup({
      claude: async (c) => {
        new TurnEmitter(c).session(`native-${c.claudeLaunch!.instanceId}`);
        await gate;
        const credential = c.claudeLaunch?.kind === "apiKey" ? ("key" as const) : ("login" as const);
        const result = c.claudeLaunch!.instanceId === a.id
          ? { type: "result", subtype: "success", is_error: true, api_error_status: 401, result: "Unauthorized" }
          : { type: "result", subtype: "success", is_error: true, result: "Your credit balance is too low to access the Anthropic API." };
        throw new ProviderFailure(claudeFailure(result, { limits: [], credential, assistantError: c.claudeLaunch!.instanceId === a.id ? undefined : "billing_error" }));
      },
    }, 6, { claudeAccounts });
    cleanup.push(async () => { await claudeAccounts.close(); await rm(root, { recursive: true, force: true }); });
    const pushes: Push[] = [];
    engine.listeners.add((p) => pushes.push(p));
    for (const account of [a, b]) {
      const c = await create(engine, "claude");
      await engine.request({ method: "conversation.configure", conversationId: c.id, provider: "claude", providerInstanceId: account.id, model: "", effort: "", fast: false });
      await go(engine, c);
    }
    expect(needsOf(pushes).at(-1)).toEqual({ [a.id]: "key", [b.id]: "billing" });
    await engine.request({ method: "accounts.update", accountId: a.id, apiKey: "sk-ant-test-needs-a2" });
    expect(needsOf(pushes).at(-1)).toEqual({ [b.id]: "billing" });
    expect(JSON.stringify(pushes.filter((p) => p.type === "accounts"))).not.toContain("sk-ant-test-needs");
    // Turned off, an account needs nothing that is published, and every window is told (R3).
    await engine.request({ method: "accounts.update", accountId: b.id, enabled: false });
    expect(needsOf(pushes).at(-1)).toEqual({});
    // An account in use cannot be turned off (the service refuses): its need stays.
    let release!: () => void;
    gate = new Promise<void>((r) => (release = r));
    const busy = await create(engine, "claude");
    await engine.request({ method: "conversation.configure", conversationId: busy.id, provider: "claude", providerInstanceId: a.id, model: "", effort: "", fast: false });
    await engine.request({ method: "run.start", conversationId: busy.id, text: "busy" });
    await expect(engine.request({ method: "accounts.update", accountId: a.id, enabled: false })).rejects.toThrow("in uso");
    release();
    await settled(engine, busy.id);
    expect(needs(engine)).toEqual({ [a.id]: "key" });
  });

  // Astra's review of ed378aa5 (review-tests/engine.test.ts), as tracked tests.
  it.each(["grok", "meta"] as const)("R1 %s application error reaches the real account state", async (provider) => {
    const { engine } = await setup({
      [provider]: async (c: Parameters<Adapter>[0]) => {
        new TurnEmitter(c).session("fixture");
        throw new Error("Tool failed: ENOENT /tmp/billing/402.json");
      },
    });
    await go(engine, await create(engine, provider));
    expect(needs(engine)).toEqual({});
  });

  it("R3 disabling an account must retire its standing need", async () => {
    const { engine } = await setup({
      codex: async (c) => {
        new TurnEmitter(c).session("fixture");
        throw refused("signin");
      },
    });
    await go(engine, await create(engine, "codex"));
    expect(needs(engine)).toEqual({ "codex:default": "signin" });
    (engine as any).options.accounts = { update: async (id: string, patch: object) => ({ id, ...patch }) };
    await engine.request({ method: "accounts.update", accountId: "codex:default", enabled: false });
    engine.accountsChanged();
    expect(needs(engine)).toEqual({});
  });

  it("R3 the push names only accounts that exist and are on, worked out where it is made", async () => {
    let homes = [{ instanceId: "codex:default", enabled: true }];
    let gate: Promise<void> | undefined;
    const { engine } = await setup({
      codex: async (c) => {
        new TurnEmitter(c).session("fixture");
        await gate;
        throw refused("key");
      },
    }, 6, { accounts: { homes: () => homes, acquire: () => undefined } as never });
    const pushes: Push[] = [];
    engine.listeners.add((p) => pushes.push(p));
    const c = await create(engine, "codex");
    await go(engine, c);
    expect(needs(engine)).toEqual({ "codex:default": "key" });
    // Removed elsewhere (not through accounts.update): the next push leaves it out.
    homes = [];
    engine.accountsChanged();
    expect(needsOf(pushes).at(-1)).toEqual({});
    // Back, then turned off while a turn of it is in flight: the turn's late refusal raises nothing.
    homes = [{ instanceId: "codex:default", enabled: true }];
    let release!: () => void;
    gate = new Promise<void>((r) => (release = r));
    await engine.request({ method: "run.start", conversationId: c.id, text: "late" });
    homes = [{ instanceId: "codex:default", enabled: false }];
    engine.accountsChanged();
    release();
    await settled(engine, c.id);
    expect(engine.conversations.get(c.id)?.resume?.failure).toMatchObject({ class: "auth", need: "key" });
    expect(needs(engine)).toEqual({});
    expect(needsOf(pushes).at(-1)).toEqual({});
  });

  it("R5 polling an old completed login must not clear a newer failure", async () => {
    const { engine } = await setup({
      codex: async (c) => {
        new TurnEmitter(c).session("fixture");
        throw refused("signin");
      },
    });
    // The login completed before the refusal; the service keeps its completed attempt.
    (engine as any).options.accounts = { loginStatus: async () => ({ accountId: "codex:default", status: "completed" }), acquire: () => undefined };
    await go(engine, await create(engine, "codex"));
    expect(needs(engine)).toEqual({ "codex:default": "signin" });
    await engine.request({ method: "accounts.loginStatus", accountId: "codex:default" });
    expect(needs(engine)).toEqual({ "codex:default": "signin" });
  });

  it("a sign-in clears the need when its service says it completed, once, whoever reads its status", async () => {
    let refuse = true;
    let status = "pending";
    const service = {
      login: async (accountId: string) => ({ accountId, status: "pending" }),
      loginStatus: async (accountId: string) => ({ accountId, status }),
      cancelLogin: async (accountId: string) => ({ accountId, status }),
      acquire: () => undefined,
      loginEnded: undefined as undefined | ((accountId: string, status: string) => void),
    };
    const { engine } = await setup({
      codex: async (c) => {
        new TurnEmitter(c).session("fixture");
        if (refuse) throw refused("signin");
      },
    }, 6, { accounts: service as never });
    const c = await create(engine, "codex");
    await go(engine, c);
    await engine.request({ method: "accounts.login", accountId: "codex:default" });
    // Reads answer «completed» before the service said it: they clear nothing.
    status = "completed";
    await engine.request({ method: "accounts.loginStatus", accountId: "codex:default" });
    await engine.request({ method: "accounts.cancelLogin", accountId: "codex:default" });
    expect(needs(engine)).toEqual({ "codex:default": "signin" });
    // The service's own end of the attempt: the event.
    service.loginEnded!("codex:default", "completed");
    expect(needs(engine)).toEqual({});
    // Refused again after that sign-in: reading the same completed attempt clears nothing.
    await go(engine, c, "again");
    await engine.request({ method: "accounts.loginStatus", accountId: "codex:default" });
    expect(needs(engine)).toEqual({ "codex:default": "signin" });
    // An attempt that ended otherwise clears nothing either.
    service.loginEnded!("codex:default", "cancelled");
    expect(needs(engine)).toEqual({ "codex:default": "signin" });
    refuse = false;
    await go(engine, c, "through");
    expect(needs(engine)).toEqual({});
  });

  // Astra's second reading of 48ffe8e8 (review-tests/second.test.ts), as tracked tests.
  it("S5 an unobserved completed login cannot be attributed to a different attempt", async () => {
    const accountId = "codex:default";
    let view = { accountId, status: "pending", expiresAt: 10000 };
    const { engine } = await setup({
      codex: async (ctx) => {
        new TurnEmitter(ctx).session("fixture");
        throw new ProviderFailure({ class: "auth", message: "fixture", need: "signin", evidence: "structured", retryable: false });
      },
    }, 6, { accounts: { acquire: () => undefined, login: async () => ({ ...view }), loginStatus: () => ({ ...view }) } as never });
    await engine.request({ method: "accounts.login", accountId });
    // The service now presents a different attempt, with its own expiry.
    view = { accountId, status: "completed", expiresAt: 50000 };
    await go(engine, await create(engine, "codex"));
    await engine.request({ method: "accounts.loginStatus", accountId });
    expect(needs(engine)).toEqual({ [accountId]: "signin" });
  });

  describe("the real Codex service tells its sign-in's end (rule D)", () => {
    const store = async (cancel?: (rpc: { onMessage: (m: unknown) => void }) => void) => {
      const { CodexAccounts } = await import("../../providers/src/codex-accounts");
      const { mkdtemp, rm } = await import("node:fs/promises");
      const root = await mkdtemp(join(tmpdir(), "cadrega-review-login-"));
      const rpc = {
        onMessage: (_: unknown) => {},
        onExit: () => {},
        send() {},
        dispose: async () => {},
        request: async (method: string) => {
          if (method === "account/read") return { account: { type: "chatgpt", email: "test@example.invalid" } };
          if (method === "account/login/start") return { loginId: "test", authUrl: "https://auth.openai.com/authorize?fixture=1" };
          if (method === "account/login/cancel") cancel?.(rpc);
          return {};
        },
      };
      const accounts = new CodexAccounts(root, () => rpc as never);
      await accounts.init();
      cleanup.push(async () => { await accounts.close(); await rm(root, { recursive: true, force: true }); });
      const { id } = await accounts.add("fixture", "file");
      const { engine } = await setup({}, 6, { accounts });
      (engine as any).needEvent(id, { kind: "refused", need: "signin" });
      expect(needs(engine)).toEqual({ [id]: "signin" });
      return { engine, accounts, rpc, id };
    };

    // Adapted: the engine is made with the service (it follows the service's ends from its start),
    // where the proof put the service in after.
    it("S5 cancelling after native completion still observes this successful login", async () => {
      const { engine, accounts, rpc, id } = await store();
      await engine.request({ method: "accounts.login", accountId: id });
      rpc.onMessage({ method: "account/login/completed", params: { loginId: "test", success: true } });
      await vi.waitFor(() => expect(accounts.loginStatus(id)?.status).toBe("completed"));
      expect(await engine.request({ method: "accounts.cancelLogin", accountId: id })).toMatchObject({ status: "completed" });
      await engine.request({ method: "accounts.loginStatus", accountId: id });
      expect(needs(engine)).toEqual({});
    });

    it("a completion that arrives while a cancel is on its way is still that attempt's completion", async () => {
      const { engine, id } = await store((rpc) => rpc.onMessage({ method: "account/login/completed", params: { loginId: "test", success: true } }));
      await engine.request({ method: "accounts.login", accountId: id });
      expect(await engine.request({ method: "accounts.cancelLogin", accountId: id })).toMatchObject({ status: "completed" });
      expect(needs(engine)).toEqual({});
    });

    it("the end a cancel itself causes is the cancel: the need stands", async () => {
      const { engine, id } = await store((rpc) => rpc.onMessage({ method: "account/login/completed", params: { loginId: "test", success: false } }));
      await engine.request({ method: "accounts.login", accountId: id });
      expect(await engine.request({ method: "accounts.cancelLogin", accountId: id })).toMatchObject({ status: "cancelled" });
      expect(needs(engine)).toEqual({ [id]: "signin" });
    });
  });

  it("positive late client sees both same-tick changes and a real catalog update", async () => {
    const { engine } = await setup({});
    const first: any[] = [];
    const late: any[] = [];
    engine.listeners.add((p) => {
      if (p.type === "accounts") first.push(p);
    });
    const event = (kind: string, need?: string) => (engine as any).needEvent("grok:default", { kind, need });
    event("refused", "key");
    late.push(...engine.sharedState().filter((p) => p.type === "accounts"));
    engine.listeners.add((p) => {
      if (p.type === "accounts") late.push(p);
    });
    event("completed");
    engine.accountsChanged();
    expect(first).toEqual(late);
    expect(late.map((p) => p.needs)).toEqual([{ "grok:default": "key" }, {}, {}]);
    expect(late.at(-1).only).toBeUndefined();
  });

  it("positive no provider text enters needs pushes; later clients receive the state and success clears it", async () => {
    let bad = true;
    const secret = "fixture.person@example.test sk-fixture-only https://host.test/?token=fixture";
    const { engine } = await setup({
      grok: async (c) => {
        new TurnEmitter(c).session("fixture");
        // Adapted: Grok's refusal as its CLI answers it (a JSON-RPC error), not an Error's words.
        if (bad) throw grokRefusal("401 Unauthorized " + secret);
      },
    });
    const pushes: Push[] = [];
    engine.listeners.add((p) => pushes.push(p));
    const c = await create(engine, "grok");
    await go(engine, c);
    expect(needs(engine)).toEqual({ "grok:default": "signin" });
    expect(JSON.stringify(pushes.filter((p) => p.type === "accounts"))).not.toContain(secret);
    expect(JSON.stringify(engine.sharedState())).not.toContain(secret);
    bad = false;
    await go(engine, c, "again");
    expect(needs(engine)).toEqual({});
  });

  it.each([true, false])("positive shared account is last-result-wins; failure first=%s", async (failureFirst) => {
    const gates = new Map<string, () => void>();
    let first = "";
    const { engine } = await setup({
      grok: async (ctx) => {
        new TurnEmitter(ctx).session("fixture-" + ctx.text);
        await new Promise<void>((r) => gates.set(ctx.text, r));
        // Adapted: Grok's structured refusal, as above.
        if (ctx.text === first) throw grokRefusal("401 Unauthorized");
      },
    });
    const c = await create(engine, "grok");
    const other = await create(engine, "grok");
    first = c.id;
    for (const id of [c.id, other.id]) await engine.request({ method: "run.start", conversationId: id, text: id });
    for (let i = 0; i < 100 && gates.size < 2; i++) await delay(2);
    expect(gates.size).toBe(2);
    const one = failureFirst ? c.id : other.id;
    const two = failureFirst ? other.id : c.id;
    gates.get(one)!();
    await settled(engine, one);
    gates.get(two)!();
    await settled(engine, two);
    expect(needs(engine)).toEqual(failureFirst ? {} : { "grok:default": "signin" });
  });
});

// Astra's third reading of 0b6893f6 (review-tests/third-engine.test.ts), as tracked tests.
it("T5 a service cannot publish a later sign-in to an engine already closed", async () => {
  const service: { loginEnded?: (id: string, status: string) => void } = {};
  const { engine } = await setup({}, 6, { accounts: service as never });
  (engine as any).needEvent("codex:default", { kind: "refused", need: "signin" });
  const pushes: unknown[] = [];
  engine.listeners.add((p) => {
    if (p.type === "accounts") pushes.push(p);
  });
  const callback = service.loginEnded;
  await engine.close();
  service.loginEnded?.("codex:default", "completed");
  expect(pushes).toHaveLength(0);
  // Let go at close; and the callback the service may still hold tells nothing either.
  expect(service.loginEnded).toBeUndefined();
  callback?.("codex:default", "completed");
  expect(pushes).toHaveLength(0);
});

it("T11 two waiters on one failed fork operation produce one failure occurrence", async () => {
  const { engine } = await setup({});
  const chat = await create(engine, "grok");
  const fork = await create(engine, "grok");
  let copied!: () => void;
  let open!: () => void;
  const copying = new Promise<void>((r) => (copied = r));
  const gate = new Promise<void>((r) => (open = r));
  const op = { sourceConversationId: chat.id, sourceTurnId: "t", mode: "current", conversation: fork, phase: "preparing" };
  Object.assign(engine.storage, {
    forkOperation: async () => op,
    forkHistory: async () => {
      copied();
      await gate;
      throw Error("fixture");
    },
  });
  const service = new Forks(engine.storage, {} as never, { root: "/tmp", persist: async () => {}, ready() {}, native: async () => { throw Error("unexpected"); } });
  (engine as any).forks = service;
  const command = { method: "fork.create", conversationId: chat.id, turnId: "t", requestId: "11111111-1111-4111-8111-111111111111", mode: "current" } as const;
  const records: string[] = [];
  engine.listeners.add((push) => {
    if (push.type !== "events") return;
    for (const event of push.events)
      if (event.type === "conversation" && event.conversation.id === chat.id && event.conversation.forkOutcome) records.push(event.conversation.forkOutcome.id);
  });
  const first = engine.request(command).catch((e: unknown) => e);
  await copying;
  const called = vi.spyOn(service, "create");
  const second = engine.request(command).catch((e: unknown) => e);
  // As written: the same request reaches the fork's one door and joins its operation there.
  try {
    await vi.waitFor(() => expect(called).toHaveBeenCalledOnce());
  } finally {
    open();
  }
  const [one, two] = await Promise.all([first, second]);
  // Both waiters are one run of the command: its one failure, recorded once.
  expect(one).toBe(two);
  expect(new Set(records).size).toBe(1);
  expect(engine.conversations.get(chat.id)?.forkOutcome?.fork).toBe(fork.id);
});

// Astra's fourth reading of 9a0dc981 (review-tests/fourth-fork.test.ts), as tracked tests. Adapted
// only in the record's name: one `forkOutcome` per run of the command, with `ok`, where the proof
// read `forkFailed`.
describe("a fork's one outcome: said once, by the command, when the command has ended", () => {
  it.each([false, true])("Q2 successive fork operations with the same request id are each reported (stable storage error %s)", async (stable) => {
    const { engine } = await setup({});
    const chat = await create(engine, "grok");
    const problem = new Error("fixture temporarily unavailable");
    const lookup = vi.fn(async () => {
      throw stable ? problem : new Error("fixture temporarily unavailable");
    });
    Object.assign(engine.storage, { forkOperation: lookup });
    (engine as any).forks = new Forks(engine.storage, {} as never, { root: "/tmp", persist: async () => {}, ready() {}, native: async () => { throw Error("unexpected"); } });
    const command = { method: "fork.create", conversationId: chat.id, turnId: "t", requestId: "11111111-1111-4111-8111-111111111111", mode: "current" } as const;
    const records = new Set<string>();
    engine.listeners.add((push) => {
      if (push.type !== "events") return;
      for (const event of push.events) if (event.type === "conversation" && event.conversation.forkOutcome && !event.conversation.forkOutcome.ok) records.add(event.conversation.forkOutcome.id);
    });
    await expect(engine.request(command)).rejects.toThrow("temporarily unavailable");
    await expect(engine.request(command)).rejects.toThrow("temporarily unavailable");
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(records.size).toBe(2);
  });

  const forkRig = async () => {
    const { engine } = await setup({}, 6, { workspaceService: {} as never, forks: { root: "/tmp", native: async () => { throw Error("unexpected"); } } as never });
    const chat = await create(engine, "grok");
    return { engine, chat };
  };
  const topicsOf = (deriver: import("../../../apps/renderer/src/notch/derive").NotchDeriver) => async (engine: Engine) => {
    const bootstrap = (await engine.request({ method: "bootstrap" })) as { conversations: Conversation[] };
    return deriver
      .update({ now: Date.now(), conversations: bootstrap.conversations, front: "elsewhere", linked: true, online: true, usage: null, approvals: [] })
      .moments.flatMap((m) => (m.kind === "notice" ? [m.notice.topic] : []));
  };

  it("Q3 a failing fork displayed during history copying is never announced as successful", async () => {
    const { NotchDeriver } = await import("../../../apps/renderer/src/notch/derive");
    // The first slice is committed, the next one is paused. The window has time to read the
    // same bootstrap it reads on the reset produced by the first slice.
    const { engine, chat } = await forkRig();
    const requestId = "11111111-1111-4111-8111-111111111111";
    const fork = { ...chat, id: "new-fork", forkOf: chat.id, forkRoot: chat.id, forkOperationId: requestId, createdAt: Date.now() };
    const op = { id: requestId, sourceConversationId: chat.id, sourceTurnId: "t", mode: "current", conversation: fork, phase: "preparing", seeds: [] };
    let next!: () => void;
    let resume!: () => void;
    const reached = new Promise<void>((r) => (next = r));
    const held = new Promise<void>((r) => (resume = r));
    const copy = vi
      .fn()
      .mockResolvedValueOnce({ ...op, history: { through: 1, total: 10, copied: 1 } })
      .mockImplementationOnce(async () => {
        next();
        await held;
        throw Error("fixture copy failure");
      });
    Object.assign(engine.storage, { forkOperation: async () => op, forkHistory: copy });
    const read = topicsOf(new NotchDeriver());
    await read(engine);
    const pending = engine.request({ method: "fork.create", conversationId: chat.id, turnId: "t", mode: "current", requestId }).catch((e: unknown) => e);
    await reached;
    let first: string[];
    try {
      first = await read(engine);
      // The tab is there early, as before; only the announcement waits.
      expect(engine.conversations.has("new-fork")).toBe(true);
    } finally {
      resume();
    }
    expect(await pending).toBeInstanceOf(Error);
    const last = await read(engine);
    expect(last).toContain("fork-failed");
    expect([...first, ...last]).toEqual(["fork-failed"]);
  });

  it("Q4 a failed Orchestra finalization of a listed fork is recorded for its source and destination", async () => {
    const { engine, chat } = await forkRig();
    const requestId = "11111111-1111-4111-8111-111111111111";
    const fork = await create(engine, "grok");
    const op = { id: requestId, sourceConversationId: chat.id, sourceTurnId: "t", mode: "current", conversation: { ...fork, forkOf: chat.id }, phase: "ready", cutoff: 1, seeds: [], orchestra: { mode: "leave" } };
    engine.conversations.set(fork.id, op.conversation);
    // Recovery can repeat the command with the fork already saved as ready but Orchestra unfinished.
    Object.assign(engine.storage, { forkOperation: async () => op, turns: async () => { throw Error("fixture: cut history unavailable"); } });
    await expect(engine.request({ method: "fork.create", conversationId: chat.id, turnId: "t", mode: "current", requestId })).rejects.toThrow("cut history unavailable");
    expect(engine.conversations.get(chat.id)?.forkOutcome).toMatchObject({ ok: false, turnId: "t", fork: fork.id });
  });

  it("a fork that succeeds is announced once its whole command ended, and once", async () => {
    const { NotchDeriver } = await import("../../../apps/renderer/src/notch/derive");
    const { engine, chat } = await forkRig();
    const requestId = "11111111-1111-4111-8111-111111111111";
    const fork = await create(engine, "grok");
    const op = { id: requestId, sourceConversationId: chat.id, sourceTurnId: "t", mode: "current", conversation: { ...fork, forkOf: chat.id }, phase: "ready", cutoff: 1, seeds: [] };
    let finish!: () => void;
    const finishing = new Promise<void>((r) => (finish = r));
    Object.assign(engine.storage, { forkOperation: async () => op });
    const forked = vi.spyOn(engine.orchestra, "forked").mockImplementation(async () => {
      await finishing;
    });
    const read = topicsOf(new NotchDeriver());
    await read(engine);
    engine.conversations.set(fork.id, op.conversation);
    const command = { method: "fork.create", conversationId: chat.id, turnId: "t", mode: "current", requestId } as const;
    const one = engine.request(command);
    const two = engine.request(command);
    await vi.waitFor(() => expect(forked).toHaveBeenCalled());
    // The tab is listed; Orchestra is finishing: nothing announced yet.
    expect(await read(engine)).toEqual([]);
    finish();
    await Promise.all([one, two]);
    // Two identical requests, one run: one record, one «Fork riuscito».
    expect(forked).toHaveBeenCalledTimes(1);
    expect(engine.conversations.get(chat.id)?.forkOutcome).toMatchObject({ ok: true, turnId: "t", fork: fork.id });
    expect(await read(engine)).toEqual(["fork-done"]);
    expect(await read(engine)).toEqual([]);
  });
});

it("S1 a pending fork failure stays with its own source even for shared request IDs", async () => {
  const { engine } = await setup({});
  const c = await create(engine, "grok");
  const other = await create(engine, "grok");
  const fork = await create(engine, "grok");
  let entered!: () => void;
  let release!: () => void;
  const copying = new Promise<void>((r) => (entered = r));
  const gate = new Promise<void>((r) => (release = r));
  const op = { sourceConversationId: c.id, sourceTurnId: "t", mode: "current", conversation: fork, phase: "preparing" };
  Object.assign(engine.storage, {
    forkOperation: async () => op,
    forkHistory: async () => {
      entered();
      await gate;
      throw new Error("fixture copy failure");
    },
  });
  const service = new Forks(engine.storage, {} as never, { root: "/tmp", persist: async () => {}, ready() {}, native: async () => { throw Error("unexpected"); } });
  (engine as any).forks = service;
  const cmd = { method: "fork.create", turnId: "t", requestId: "11111111-1111-4111-8111-111111111111", mode: "current" } as const;
  const first = engine.request({ ...cmd, conversationId: c.id }).catch((e: unknown) => e);
  await copying;
  const attached = vi.spyOn(service, "create");
  const second = engine.request({ ...cmd, conversationId: other.id }).catch((e: unknown) => e);
  try {
    await vi.waitFor(() => expect(attached).toHaveBeenCalledTimes(1));
  } finally {
    release();
  }
  const [, refused] = await Promise.all([first, second]);
  // Refused at the door, before it could join: its own failure, never the other request's.
  expect((refused as Error).message).toContain("identity reused");
  expect(engine.conversations.get(c.id)?.forkOutcome?.fork).toBe(fork.id);
  expect(engine.conversations.get(other.id)?.forkOutcome?.fork).toBeUndefined();
  // Two records, each with its own id.
  expect(engine.conversations.get(other.id)?.forkOutcome?.id).not.toBe(engine.conversations.get(c.id)?.forkOutcome?.id);
});

it("R7 reused fork request id must not link a different source chat to the old fork", async () => {
  const { engine } = await setup({});
  const c = await create(engine, "grok");
  const unrelated = await create(engine, "grok");
  const foreign = await create(engine, "grok");
  (engine as any).forks = new Forks(engine.storage, {} as never, { root: "/tmp", native: async () => { throw new Error("must not run"); }, persist: async () => {}, ready() {} });
  (engine.storage as any).forkOperation = async () => ({ sourceConversationId: unrelated.id, sourceTurnId: "other-turn", conversation: foreign });
  await expect(engine.request({ method: "fork.create", conversationId: c.id, turnId: "t", requestId: "11111111-1111-4111-8111-111111111111", mode: "current" })).rejects.toThrow("identity reused");
  // Said on the chat that asked, with what this request named, and no fork: it made none.
  expect(engine.conversations.get(c.id)?.forkOutcome).toEqual({ id: expect.any(String), ok: false, at: expect.any(Number), turnId: "t", mode: "current", open: c.id });
  expect(engine.conversations.get(unrelated.id)?.forkOutcome).toBeUndefined();
});

it("reads the original session again before a new turn after an optional startup skip", async () => {
  const bindings: Array<string | undefined> = [];
  const {engine, db} = await setup({codex: async ctx => {
    bindings.push(ctx.session?.bindingId);
    new TurnEmitter(ctx).session(ctx.session?.nativeId ?? "original-session");
  }});
  const chat = await create(engine);
  const send = async () => {
    await engine.request({method:"run.start", conversationId:chat.id, text:"fixture"});
    await settled(engine, chat.id);
  };
  await send();
  const original = db.session(chat.id,"codex")!;
  const failure = new Error("session lookup unavailable");
  const lookup = vi.spyOn(db,"session").mockImplementation(()=>{throw failure;});
  const log = vi.spyOn(console,"warn").mockImplementation(()=>{});
  try {
    await engine.init();
    expect([...engine.startupWarnings]).toEqual([`Could not load session binding during startup (tabella conversations, riga "${chat.id}")`]);
    await send();
    expect(bindings).toEqual([undefined]);
  } finally {lookup.mockRestore(); log.mockRestore();}
  expect(db.session(chat.id,"codex")).toEqual(original);
  await send();
  expect(bindings).toEqual([undefined, original.bindingId]);
});
