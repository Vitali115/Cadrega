/**
 * The turn plan in the engine (docs/piano-di-turno.md), with synthetic adapters that do what a
 * provider does: report the raw call of `update_plan` as a tool row, then call the REAL cadrega_turn
 * server with the session's token (Claude Code names its tool use in `_meta`). What is checked: the
 * raw call never reaches the journal, the list is published once as the run's plan item and on the
 * chat's record, a retry advances once, a sub-agent is refused, a token reaches only its chat's run,
 * the end-of-run rule, a stop leaves the list readable, a new run starts with none, the wiring per
 * provider, the instruction only with the tool, the switch and the session that keeps what it started with.
 */
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { isTurnPlanTool, turnPlanSteps, type Conversation, type SavedEvent } from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter, type ProviderContext } from "../../providers/src/types";
import { serveTurnMcp, TURN_NOT_AT_WORK } from "./turn-plan";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const root = process.cwd();
const METHODS = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation"] as const;
const FIVE = ["Read the code", "Find the cause", "Fix it", "Run the tests", "Update the docs"].map((content, i) => ({ content, status: i === 0 ? "in_progress" : "pending" }));

type Apps = { on: Set<string> };
async function core(adapters: Partial<Record<"claude" | "codex" | "grok" | "mistral" | "demo", Adapter>>, apps?: Apps) {
  const db = new Database(":memory:");
  const storage = Object.fromEntries(METHODS.map((m) => [m, async (...a: unknown[]) => (db[m] as (...x: unknown[]) => unknown).apply(db, a)])) as AsyncPersistence;
  const turnMcp = await serveTurnMcp();
  const appsStub = apps
    ? ({ active: () => new Set(apps.on), enabled: (id: string) => apps.on.has(id), listeners: new Set(), sessionServers: async () => [], instruction: async () => "" } as never)
    : undefined;
  const engine = new Engine(storage, adapters as never, { defaultCwd: root, history: () => ({ instruction: "", env: {}, revoke() {} }), turnMcp, ...(appsStub ? { apps: appsStub } : {}) });
  await engine.init();
  cleanup.push(async () => {
    await engine.close().catch(() => {});
    await turnMcp.close();
    db.close();
  });
  const chat = async (provider: "claude" | "codex" | "grok" | "mistral" | "demo") => (await engine.request({ method: "conversation.create", cwd: root, provider })) as Conversation;
  const run = async (c: Conversation, text = "work") => {
    await engine.request({ method: "run.start", conversationId: c.id, text });
    await vi.waitFor(() => expect(engine.runs.get(c.id)).toBeTruthy());
    return engine.runs.get(c.id)!;
  };
  const finish = async (c: Conversation) => {
    await engine.runs.get(c.id)?.done;
    await engine.flush();
  };
  const journal = (c: Conversation) => db.journal(c.id, 0, 5000);
  return { engine, db, chat, run, finish, journal };
}

/** A provider's session with the tool: its raw call reported as a row, then the real server called. */
async function planner(ctx: ProviderContext) {
  const emit = new TurnEmitter(ctx);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(ctx.turn!.url), { requestInit: { headers: { Authorization: `Bearer ${ctx.turn!.token}` } } }));
  cleanup.push(() => client.close());
  let n = 0;
  const call = async (args: Record<string, unknown>, how: { id?: string; sub?: boolean; row?: boolean; retryOf?: string } = {}) => {
    // Claude Code's tool-use ids are unique: a run's planner never reuses an earlier run's.
    const id = how.retryOf ?? how.id ?? `toolu_${randomUUID().slice(0, 8)}_${++n}`;
    const key = `call:${id}:${n}`;
    if (how.row !== false && !how.retryOf)
      emit.start(key, "tool", "mcp__cadrega_turn__update_plan", "", { itemId: id }, {
        activity: { kind: "mcp", server: "cadrega_turn", tool: "mcp__cadrega_turn__update_plan" },
        ...(how.sub ? { agent: { id: "agent-1", name: "Explore" } } : {}),
      } as never);
    if (how.row !== false && !how.retryOf) emit.snapshot(key, { id: "input", kind: "input", format: "json" }, JSON.stringify(args));
    const result = await client.callTool({ name: "update_plan", arguments: args, _meta: { "claudecode/toolUseId": id } });
    if (how.row !== false && !how.retryOf) emit.complete(key, !!result.isError);
    return { text: (result.content as Array<{ text: string }>)[0]!.text, error: !!result.isError };
  };
  /** A row of work beside the call, as the message's other tool. */
  const work = (name: string) => {
    emit.start(`work:${name}`, "tool", "Bash", "", {}, { activity: { kind: "command", command: name } });
    emit.complete(`work:${name}`);
  };
  return { emit, call, work, client };
}
/** The chat's record as a window is told it: the open run's list is live state (the engine's `published`). */
const shown = (engine: Engine, id: string) => (engine as unknown as { published(c: Conversation): Conversation }).published(engine.conversations.get(id)!);
const planItems = (events: SavedEvent[]) => events.filter((e) => e.type === "item.start" && e.item.kind === "tool" && e.item.activity?.kind === "plan");
const lastPlan = (events: SavedEvent[]) => {
  const parts = events.filter((e): e is Extract<SavedEvent, { type: "item.part" }> => e.type === "item.part" && e.part.kind === "plan");
  return turnPlanSteps(parts.at(-1)!.text)!.map((s) => s.status);
};
const rawCalls = (events: SavedEvent[]) => events.filter((e) => (e.type === "item.start" && isTurnPlanTool(e.item.activity, "claude")) || JSON.stringify(e).includes("mcp__cadrega_turn__update_plan"));

it("keeps deferred MCP questions in order across runs and delivers a late answer only once", async () => {
  const received: string[] = [];
  const { chat, run, finish, engine, journal, db } = await core({
    claude: async (ctx) => {
      if (ctx.text !== "work") { received.push(ctx.text); return; }
      const p = await planner(ctx);
      const ask = (title: string, id: string, options?: string[]) => p.client.callTool({
        name: "ask_async", arguments: { title, options }, _meta: { "claudecode/toolUseId": id },
      });
      p.emit.start("raw", "tool", "mcp__cadrega_turn__ask_async", "", { itemId: "first" }, {
        activity: { kind: "mcp", server: "cadrega_turn", tool: "mcp__cadrega_turn__ask_async" },
      });
      await ask("Breve o estesa?", "first", ["Breve", "Estesa"]);
      p.emit.complete("raw");
      await ask("Breve o estesa?", "first", ["Breve", "Estesa"]);
      await ask("Come si chiama?", "second");
      p.work("ls");
    },
  });
  const c = await chat("claude");
  await run(c);
  await finish(c);
  const pending = db.conversation(c.id)!.deferredQuestions!;
  expect(JSON.stringify(journal(c))).not.toContain("mcp__cadrega_turn__ask_async");
  expect(pending).toMatchObject([{ title: "Breve o estesa?", options: ["Breve", "Estesa"] }, { title: "Come si chiama?" }]);
  expect(journal(c).some((e) => e.type === "item.start" && e.item.activity?.kind === "command")).toBe(true);
  const reply = (q: typeof pending[number], answer: string | null) => ({
    method: "question.reply" as const, conversationId: c.id, id: q.id, runId: q.runId, answer,
  });
  const late = reply(pending[1]!, "Ada");
  await expect(engine.request({ ...late, runId: "another" })).rejects.toThrow();
  await expect(engine.request({ ...late, conversationId: (await chat("claude")).id })).rejects.toThrow();
  await engine.request(reply(pending[0]!, null));
  expect(db.conversation(c.id)!.deferredQuestions).toEqual([pending[1]]);
  await engine.request(late);
  await finish(c);
  await expect(engine.request(late)).rejects.toThrow();
  expect(received).toEqual(["«Come si chiama?»\nAda"]);
  expect(db.conversation(c.id)!.deferredQuestions).toBeUndefined();
});

it("keeps a reply in the regular outbox when a working provider cannot take it", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const { chat, run, finish, engine, db } = await core({
    grok: async (ctx) => {
      const { client } = await planner(ctx);
      await client.callTool({ name: "ask_async", arguments: { title: "Quale formato?" } });
      await held;
    },
  });
  const c = await chat("grok");
  try {
    const active = await run(c);
    await vi.waitFor(() => expect(shown(engine, c.id).deferredQuestions).toHaveLength(1));
    const { id, runId } = shown(engine, c.id).deferredQuestions![0]!;
    await engine.request({ method: "question.reply", conversationId: c.id, id, runId, answer: "PDF" });
    expect(db.outbox(id)).toMatchObject([{ id, text: "«Quale formato?»\nPDF", state: "queued" }]);
    expect(engine.runs.get(c.id)).toBe(active);
    expect(shown(engine, c.id).deferredQuestions).toBeUndefined();
  } finally {
    release();
    await finish(c);
  }
});

it("steers a native async question once, ignoring child messages, repeated snapshots and prose", async () => {
  const sent: string[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const { chat, run, finish, engine } = await core({
    codex: async (ctx) => {
      ctx.registerSteer!(async ({ text }) => { sent.push(text); return { delivery: "provider" }; });
      const emit = new TurnEmitter(ctx);
      const asyncQuestions = [{ title: "Breve o estesa?", options: ["Breve", "Estesa"] }];
      emit.start("child", "assistant", "Agent", "", {}, { asyncQuestions, agent: { id: "child", name: "Worker" } } as never);
      emit.start("nested", "assistant", "Agent", "", {}, { parentItemId: "child" });
      emit.update("nested", { asyncQuestions });
      emit.start("read", "tool", "Read", "", {});
      emit.update("read", { asyncQuestions });
      emit.start("normal", "assistant", "Assistant", "Hai finito?\n- Sì\n- No", {});
      emit.start("ask", "assistant", "Assistant", "Breve o estesa?", {}, { asyncQuestions });
      emit.update("ask", { asyncQuestions });
      emit.complete("ask");
      await held;
    },
  });
  const c = await chat("codex");
  try {
    await run(c);
    await vi.waitFor(() => expect(shown(engine, c.id).deferredQuestions).toHaveLength(1));
    const { id, runId } = shown(engine, c.id).deferredQuestions![0]!;
    const reply = { method: "question.reply" as const, conversationId: c.id, id, runId, answer: "Estesa" };
    const requests = await Promise.allSettled([engine.request(reply), engine.request(reply)]);
    expect(requests.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    await vi.waitFor(() => expect(sent).toEqual(["«Breve o estesa?»\nEstesa"]));
    expect(shown(engine, c.id).deferredQuestions).toBeUndefined();
  } finally {
    release();
    await finish(c);
  }
});

it("Claude's turn: the transcript's three calls, a retry that advances once, no raw call in the journal, one plan item, the record ended as the run", async () => {
  const said: string[] = [];
  let context!: ProviderContext;
  const { chat, run, finish, journal, engine } = await core({
    claude: async (ctx) => {
      context = ctx;
      const p = await planner(ctx);
      p.work("ls");
      said.push((await p.call({ items: FIVE })).text);
      p.work("grep");
      said.push((await p.call({ advance: true }, { id: "toolu_adv" })).text);
      // The same tool use again (a retry of the transport): answered, not applied again.
      said.push((await p.call({ advance: true }, { retryOf: "toolu_adv" })).text);
      expect(shown(engine, ctx.conversationId).plan!.steps.map((s) => s.status)).toEqual(["completed", "in_progress", "pending", "pending", "pending"]);
      said.push((await p.call({ done: [2, 3], start: 4 })).text);
      // Refused calls change nothing: out of range, and no list fields.
      said.push((await p.call({ done: [9] })).text);
    },
  });
  const c = await chat("claude");
  await run(c);
  await finish(c);
  expect(context.turn).toBeTruthy();
  expect(context.instruction).toContain("mcp__cadrega_turn__update_plan");
  expect(said).toEqual([
    "Plan shown (5 steps).",
    "Plan updated: step 2 of 5 is in progress.",
    "Plan updated: step 2 of 5 is in progress.",
    "Plan updated: step 4 of 5 is in progress.",
    "Step 9 does not exist: the list has 5 steps, numbered 1 to 5. Nothing changed.",
  ]);
  const events = journal(c);
  expect(rawCalls(events)).toEqual([]);
  // The work rows stay; the plan is ONE item, in Codex's shape, updated in place.
  expect(events.filter((e) => e.type === "item.start" && e.item.activity?.kind === "command")).toHaveLength(2);
  expect(planItems(events)).toHaveLength(1);
  expect(planItems(events)[0]).toMatchObject({ item: { title: "Plan", activity: { kind: "plan", scope: "turn", planActionable: false } } });
  // A regular end: the step in progress is completed, the one never started stays pending, in the
  // item and on the record, and the record says the list closed with its run.
  expect(lastPlan(events)).toEqual(["completed", "completed", "completed", "completed", "pending"]);
  const record = shown(engine, c.id);
  expect(record.plan).toMatchObject({ source: "cadrega", ended: "completed", steps: [{ status: "completed" }, { status: "completed" }, { status: "completed" }, { status: "completed" }, { status: "pending" }] });
  expect(record.plan!.steps[0]!.content).toBe("Read the code");
});

it("a regular end completes the step in progress and leaves the pending ones; a new run starts with none; a stopped run, or a failed one, keeps its list as it was", async () => {
  let mode: "finish" | "hold" | "fail" = "finish";
  const { chat, run, finish, engine, journal } = await core({
    claude: async (ctx) => {
      const p = await planner(ctx);
      await p.call({ items: [{ content: "Look around", status: "in_progress" }, { content: "Change it", status: "pending" }, { content: "Check it", status: "pending" }] });
      await p.call({ advance: true });
      // A turn that ends to ask the person, with step 3 never started.
      if (mode === "finish") return;
      if (mode === "fail") throw new Error("the provider failed");
      await new Promise((resolve) => ctx.signal.addEventListener("abort", resolve, { once: true }));
      // Past the stop the run takes no call.
      expect((await p.call({ advance: true })).text).toBe(TURN_NOT_AT_WORK);
    },
  });
  const c = await chat("claude");
  await run(c);
  await finish(c);
  expect(shown(engine, c.id).plan).toMatchObject({ ended: "completed", steps: [{ status: "completed" }, { status: "completed" }, { status: "pending" }] });
  expect(lastPlan(journal(c))).toEqual(["completed", "completed", "pending"]);
  mode = "hold";
  const second = await run(c, "again");
  // The new run started with no list.
  await vi.waitFor(() => expect(shown(engine, c.id).plan?.runId).toBe(second.id));
  expect(shown(engine, c.id).plan!.ended).toBeUndefined();
  await engine.request({ method: "run.cancel", conversationId: c.id, target: { kind: "run", runId: second.id } });
  await finish(c);
  expect(shown(engine, c.id).plan).toMatchObject({ runId: second.id, ended: "interrupted", steps: [{ status: "completed" }, { status: "in_progress" }, { status: "pending" }] });
  mode = "fail";
  const third = await run(c, "once more");
  await finish(c);
  expect(shown(engine, c.id).plan).toMatchObject({ runId: third.id, ended: "failed", steps: [{ status: "completed" }, { status: "in_progress" }, { status: "pending" }] });
});

it("a run that answered and waits for its own background work is still open: its list stays live and takes updates, and closes at the regular end", async () => {
  const seen: Array<{ ended?: string; open: boolean; steps: string }> = [];
  const { chat, run, finish, engine, journal } = await core({
    claude: async (ctx) => {
      const p = await planner(ctx);
      await p.call({ items: FIVE });
      p.emit.start("answer", "assistant", "", "Tests started in background; I will report.");
      p.emit.complete("answer");
      p.emit.phase("waiting_for_agents");
      const look = () => {
        const c = shown(engine, ctx.conversationId);
        seen.push({ ended: c.plan?.ended, open: c.runId === c.plan?.runId, steps: c.plan!.steps.map((s) => s.status[0]).join("") });
      };
      await engine.flush();
      look();
      // A report wakes the parent inside the same run: it may still keep its list.
      p.emit.phase("working");
      expect((await p.call({ advance: true })).text).toBe("Plan updated: step 2 of 5 is in progress.");
      look();
    },
  });
  const c = await chat("claude");
  await run(c);
  await finish(c);
  expect(seen).toEqual([
    { ended: undefined, open: true, steps: "ipppp" },
    { ended: undefined, open: true, steps: "cippp" },
  ]);
  expect(journal(c).some((e) => e.type === "turn.phase" && e.phase === "waiting_for_agents")).toBe(true);
  expect(shown(engine, c.id).plan).toMatchObject({ ended: "completed", steps: [{ status: "completed" }, { status: "completed" }, { status: "pending" }, { status: "pending" }, { status: "pending" }] });
});

it("a token reaches only its chat's run, and dies with the session (a sub-agent's call is denied before it runs: provider-turn-mcp.test.ts)", async () => {
  const words: string[] = [];
  let access!: { url: string; token: string };
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const { chat, run, finish, engine } = await core({
    claude: async (ctx) => {
      access = ctx.turn!;
      const p = await planner(ctx);
      words.push((await p.call({ items: FIVE })).text);
      words.push((await p.call({ advance: true })).text);
      await held;
    },
  });
  const a = await chat("claude");
  const b = await chat("claude");
  await run(a);
  await vi.waitFor(() => expect(words).toHaveLength(2));
  expect(words).toEqual(["Plan shown (5 steps).", "Plan updated: step 2 of 5 is in progress."]);
  // The list is A's alone: B has no run and no list.
  expect(shown(engine, b.id).plan).toBeUndefined();
  expect(shown(engine, a.id).plan!.steps).toHaveLength(5);
  release();
  await finish(a);
  // The session ended: its token is revoked, and nothing answers it.
  const client = new Client({ name: "late", version: "1" });
  await expect(client.connect(new StreamableHTTPClientTransport(new URL(access.url), { requestInit: { headers: { Authorization: `Bearer ${access.token}` } } }))).rejects.toThrow();
});

it("offers goals across providers and update_plan only to Claude, preserving native plans", async () => {
  const seen: Record<string, ProviderContext> = {};
  const offered: Record<string, string[]> = {};
  const inspect = async (provider: string, ctx: ProviderContext) => {
    seen[provider] = ctx;
    const { client } = await planner(ctx);
    offered[provider] = (await client.listTools()).tools.map((tool) => tool.name).sort();
  };
  const native = JSON.stringify({ explanation: "Why", steps: [{ step: "Inspect", status: "completed" }, { step: "Patch", status: "inProgress" }] });
  const { chat, run, finish, engine, journal } = await core({
    claude: (ctx) => inspect("claude", ctx),
    grok: (ctx) => inspect("grok", ctx),
    mistral: (ctx) => inspect("mistral", ctx),
    codex: async (ctx) => {
      await inspect("codex", ctx);
      // Codex's native plan, as codex-normalizer.ts projects turn/plan/updated.
      const emit = new TurnEmitter(ctx);
      emit.start("plan", "tool", "Plan", "", {}, { activity: { kind: "plan", scope: "turn", planActionable: false } });
      emit.snapshot("plan", { id: "plan", kind: "plan", format: "json" }, native);
    },
  });
  for (const provider of ["claude", "grok", "mistral", "codex"] as const) {
    const c = await chat(provider);
    await run(c);
    await finish(c);
    expect(seen[provider]!.instruction).toContain('"Source: Article title"');
    if (provider === "codex") {
      // The record closes the step in progress at the regular end; Codex's own item stays as Codex wrote it.
      expect(shown(engine, c.id).plan).toMatchObject({ source: "provider", ended: "completed", steps: [{ content: "Inspect", status: "completed" }, { content: "Patch", status: "completed" }] });
      const parts = journal(c).filter((e): e is Extract<SavedEvent, { type: "item.part" }> => e.type === "item.part" && e.part.kind === "plan");
      expect(parts.map((p) => p.text)).toEqual([native]);
      expect(planItems(journal(c))).toHaveLength(1);
    }
  }
  expect(seen.claude!.turn).toBeTruthy();
  expect(seen.claude!.instruction).toContain("mcp__cadrega_turn__update_plan");
  expect(offered.claude).toEqual(["ask_async", "set_goals", "update_plan"]);
  expect(seen.claude!.instruction).toContain("mcp__cadrega_turn__set_goals");
  // Mistral Vibe asks through Cadrega's ask_async beside its own question tool, and has no update_plan.
  for (const provider of ["grok", "mistral", "codex"]) {
    expect(offered[provider]).toEqual(provider === "codex" ? ["set_goals"] : ["ask_async", "set_goals"]);
    expect(seen[provider]!.instruction).toContain("set_goals");
    expect(seen[provider]!.instruction).not.toContain("Turn plan:");
    expect(seen[provider]!.instruction).not.toContain("update_plan");
  }
  expect(seen.grok!.instruction).toContain("ask_async");
  expect(seen.codex!.instruction).not.toContain("ask_async");
});

it("the switch: off, no tool and no instruction; a session kept with live work keeps what it started with, the next one follows the switch", async () => {
  const apps = { on: new Set(["plan"]) };
  const seen: ProviderContext[] = [];
  let live = 1;
  const runtime = { key: "", liveTasks: () => live, stopTask: async () => {}, close: async () => {}, onContinuation: undefined, onExit: undefined };
  const { chat, run, finish } = await core(
    {
      claude: async (ctx) => {
        seen.push(ctx);
        new TurnEmitter(ctx).start("a", "assistant", "ok", "ok");
        if (live) ctx.keepRuntime?.(runtime as never);
      },
    },
    apps,
  );
  const c = await chat("claude");
  await run(c);
  await finish(c);
  expect(seen[0]!.turn).toBeTruthy();
  // Turned off while the session is kept with work in background: it keeps its tool.
  apps.on.delete("plan");
  await run(c, "second");
  await finish(c);
  expect(seen[1]!.runtime).toBe(runtime);
  expect(seen[1]!.turn).toEqual(seen[0]!.turn);
  expect(seen[1]!.instruction).toContain("Turn plan:");
  // The work ends during the third turn, still on that session: it closes at that turn's end.
  live = 0;
  await run(c, "third");
  await finish(c);
  expect(seen[2]!.runtime).toBe(runtime);
  expect(seen[2]!.turn).toEqual(seen[0]!.turn);
  // The next session starts with the switch as it is now.
  await run(c, "fourth");
  await finish(c);
  const last = seen.at(-1)!;
  expect(last.runtime).toBeUndefined();
  expect(last.turn).toBeUndefined();
  expect(last.instruction).not.toContain("Turn plan:");
  expect(last.instruction).not.toContain("update_plan");
});

it("the diagnostic «piano»: the real calls beside their rows, the plan changed and an update out of order, a regular end; «ferma» stays at step 3 after a Stop; «lascia» ends with steps to do", async () => {
  const { demo } = await import("../../providers/src/demo");
  const { chat, run, finish, engine, journal } = await core({ demo });
  const c = await chat("demo");
  await run(c, "piano 5 3");
  await finish(c);
  const events = journal(c);
  expect(rawCalls(events)).toEqual([]);
  expect(planItems(events)).toHaveLength(1);
  // Each published list in order: the first, the advance, the changed plan, the out-of-order update, the end's.
  const lists = events.filter((e): e is Extract<SavedEvent, { type: "item.part" }> => e.type === "item.part" && e.part.kind === "plan").map((e) => turnPlanSteps(e.text)!);
  expect(lists.map((l) => l.map((s) => s.status[0]).join(""))).toEqual(["ipppp", "cippp", "ccipp", "cccci", "ccccc"]);
  expect(lists[1]![2]!.content).toBe("Correggo il calcolo");
  expect(lists[2]![2]!.content).toBe("Aggiungo un test del caso vuoto");
  expect(shown(engine, c.id).plan).toMatchObject({ source: "cadrega", ended: "completed" });
  const answer = events.find((e) => (e.type === "item.delta" || e.type === "item.part") && /Fatto: 5 passi .* 4 chiamate a update_plan/.test(e.text));
  expect(answer).toBeTruthy();

  const stopped = await run(c, "piano 5 3 ferma");
  await vi.waitFor(() => expect(shown(engine, c.id).plan?.steps.map((s) => s.status)).toEqual(["completed", "completed", "in_progress", "pending", "pending"]), { timeout: 5000 });
  await engine.request({ method: "run.cancel", conversationId: c.id, target: { kind: "run", runId: stopped.id } });
  await finish(c);
  expect(shown(engine, c.id).plan).toMatchObject({ runId: stopped.id, ended: "interrupted", steps: [{ status: "completed" }, { status: "completed" }, { status: "in_progress" }, { status: "pending" }, { status: "pending" }] });

  // A regular end with steps to do: step 3 completed, 4 and 5 pending, the list closed.
  await run(c, "piano 5 3 lascia");
  await finish(c);
  expect(shown(engine, c.id).plan).toMatchObject({ ended: "completed", steps: [{ status: "completed" }, { status: "completed" }, { status: "completed" }, { status: "pending" }, { status: "pending" }] });

  const failing = await run(c, "piano 5 3 fallisce");
  await finish(c);
  expect(shown(engine, c.id).plan).toMatchObject({ runId: failing.id, ended: "failed", steps: [{ status: "completed" }, { status: "completed" }, { status: "in_progress" }, { status: "pending" }, { status: "pending" }] });

  // Waiting for its own background work: the run is open, the list live at step 3.
  const waiting = await run(c, "piano 5 3 attesa");
  await vi.waitFor(() => expect(journal(c).some((e) => e.type === "turn.phase" && e.phase === "waiting_for_agents" && e.context?.runId === waiting.id)).toBe(true), { timeout: 5000 });
  await engine.flush();
  expect(shown(engine, c.id)).toMatchObject({ runId: waiting.id, plan: { runId: waiting.id, steps: [{ status: "completed" }, { status: "completed" }, { status: "in_progress" }, { status: "pending" }, { status: "pending" }] } });
  expect(shown(engine, c.id).plan!.ended).toBeUndefined();
  await finish(c);
  expect(shown(engine, c.id).plan).toMatchObject({ runId: waiting.id, ended: "completed", steps: [{ status: "completed" }, { status: "completed" }, { status: "completed" }, { status: "pending" }, { status: "pending" }] });
}, 40_000);
