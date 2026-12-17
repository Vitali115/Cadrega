/**
 * The turn plan's reducer, words and server (docs/piano-di-turno.md): the three real inputs of the
 * Claude Desktop transcript (reports/claude-desktop-piano-di-turno-2026-11-28.md), validation before
 * change, the order of combined fields, the end-of-run rule, the instruction's structure and the
 * real MCP server with a stub runner.
 */
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { isTurnPlanTool, turnPlanPosition, turnPlanSteps, turnPlanWindow, TURN_PLAN_MAX_STEPS, type TurnPlanStep } from "@cadrega/contracts";
import { closePlan, reducePlan, serveTurnMcp, TURN_TOOL_DEFINITIONS, turnCallMeta, turnPlanInstruction, turnPlanToolName, type TurnPlanInput } from "./turn-plan";

const closing: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

const FIVE: TurnPlanInput["items"] = [
  { content: "Read the transcript", status: "in_progress" },
  { content: "Find the plan calls", status: "pending" },
  { content: "Compare with the code", status: "pending" },
  { content: "Write the report", status: "pending" },
  { content: "Check the links", status: "pending" },
];
const states = (steps: readonly TurnPlanStep[]) => steps.map((s) => s.status);
const apply = (current: readonly TurnPlanStep[] | undefined, input: TurnPlanInput) => {
  const result = reducePlan(current, input);
  if (!result.ok) throw new Error(result.message);
  return result;
};

describe("the reducer", () => {
  it("replays the transcript's three calls: five steps, advance, then done [2,3] with start 4", () => {
    const first = apply(undefined, { items: FIVE });
    expect(first.message).toBe("Plan shown (5 steps).");
    expect(states(first.steps)).toEqual(["in_progress", "pending", "pending", "pending", "pending"]);
    const second = apply(first.steps, { advance: true });
    expect(second.message).toBe("Plan updated: step 2 of 5 is in progress.");
    expect(states(second.steps)).toEqual(["completed", "in_progress", "pending", "pending", "pending"]);
    const third = apply(second.steps, { done: [2, 3], start: 4 });
    expect(third.message).toBe("Plan updated: step 4 of 5 is in progress.");
    expect(states(third.steps)).toEqual(["completed", "completed", "completed", "in_progress", "pending"]);
  });

  it("advance wraps to an earlier pending step, starts the first pending one when none is in progress, and says when all are done", () => {
    const steps: TurnPlanStep[] = [
      { content: "a", status: "pending" },
      { content: "b", status: "completed" },
      { content: "c", status: "in_progress" },
    ];
    const wrapped = apply(steps, { advance: true });
    expect(states(wrapped.steps)).toEqual(["in_progress", "completed", "completed"]);
    expect(wrapped.message).toBe("Plan updated: step 1 of 3 is in progress.");
    const idle: TurnPlanStep[] = [
      { content: "a", status: "completed" },
      { content: "b", status: "pending" },
      { content: "c", status: "pending" },
    ];
    expect(states(apply(idle, { advance: true }).steps)).toEqual(["completed", "in_progress", "pending"]);
    const last = apply(apply(idle, { done: [2] }).steps, { advance: true });
    expect(states(last.steps)).toEqual(["completed", "completed", "in_progress"]);
    const all = apply(last.steps, { advance: true });
    expect(states(all.steps)).toEqual(["completed", "completed", "completed"]);
    expect(all.message).toBe("Plan updated: all 3 steps are done.");
  });

  it("applies done, then start, then advance; start alone may leave another step in progress, and says so", () => {
    const base = apply(undefined, { items: FIVE }).steps;
    // done 1, start 3, then advance completes 3 (the first in progress) and starts 4.
    const combined = apply(base, { done: [1], start: 3, advance: true });
    expect(states(combined.steps)).toEqual(["completed", "pending", "completed", "in_progress", "pending"]);
    const two = apply(base, { start: 3 });
    expect(states(two.steps)).toEqual(["in_progress", "pending", "in_progress", "pending", "pending"]);
    expect(two.message).toBe("Plan updated: steps 1, 3 of 5 are in progress; keep one at a time.");
  });

  it("validates before it changes anything: an index out of range refuses the whole call and leaves the list as it was", () => {
    const base = apply(undefined, { items: FIVE }).steps;
    const copy = JSON.parse(JSON.stringify(base));
    const refused = reducePlan(base, { done: [1, 7], start: 2, advance: true });
    expect(refused).toEqual({ ok: false, message: "Step 7 does not exist: the list has 5 steps, numbered 1 to 5. Nothing changed." });
    expect(reducePlan(base, { done: [0, 6] })).toMatchObject({ ok: false, message: expect.stringMatching(/^Steps 0, 6 do not exist/) });
    expect(base).toEqual(copy);
  });

  it("asks for the whole list when there is none, and refuses an empty call or a list with no words", () => {
    expect(reducePlan(undefined, { advance: true })).toMatchObject({ ok: false, message: expect.stringContaining('send the whole plan first, {"items": [...]}') });
    expect(reducePlan([], { done: [1] })).toMatchObject({ ok: false });
    expect(reducePlan(undefined, {})).toMatchObject({ ok: false, message: expect.stringMatching(/^Nothing to update/) });
    expect(reducePlan(undefined, { items: [{ content: "  ", status: "pending" }] })).toMatchObject({ ok: false, message: expect.stringContaining("at least one step with words") });
    // A guess at the fields (a model that never saw the schema sent "steps"): where the list goes.
    expect(reducePlan(undefined, { steps: "[...]" } as never)).toMatchObject({ ok: false, message: expect.stringMatching(/^"steps" is not a field of this tool: the whole plan goes in "items"/) });
  });

  it("a whole list wins over the incremental fields beside it, and says so", () => {
    const base = apply(undefined, { items: FIVE }).steps;
    const both = apply(base, { items: [{ content: "New plan", status: "in_progress" }], advance: true, done: [1] });
    expect(states(both.steps)).toEqual(["in_progress"]);
    expect(both.message).toBe("Plan shown (1 step). advance, done and start were not applied: the whole list wins. Send them on their own if they are still needed.");
  });

  it("drops steps without words, cuts long words and keeps at most twelve steps", () => {
    const many = Array.from({ length: 15 }, (_, i) => ({ content: i === 2 ? "" : `Step ${i + 1} ${"x".repeat(i === 0 ? 400 : 0)}`, status: i === 0 ? ("in_progress" as const) : ("pending" as const) }));
    const result = apply(undefined, { items: many });
    expect(result.steps).toHaveLength(TURN_PLAN_MAX_STEPS);
    expect(Array.from(result.steps[0]!.content)).toHaveLength(200);
    expect(result.steps[0]!.content.endsWith("…")).toBe(true);
    expect(result.steps.map((s) => s.content)).not.toContain("");
    expect(result.message).toBe("Plan shown (12 steps). Only the first 12 steps are kept. 1 step without words left out.");
  });

  it("a list with no step in progress, or several, says where it stands", () => {
    const none = apply(undefined, { items: [{ content: "a", status: "pending" }, { content: "b", status: "pending" }] });
    expect(none.message).toBe('Plan shown (2 steps). Now no step is in progress, 2 of 2 still to do; start one with {"start": n} as you begin it.');
  });

  it("at a regular end completes the steps in progress and never a pending one", () => {
    const last: TurnPlanStep[] = [{ content: "a", status: "completed" }, { content: "b", status: "in_progress" }];
    expect(states(closePlan(last)!)).toEqual(["completed", "completed"]);
    // A turn may end to ask the person, with work left: what was not started stays pending.
    expect(states(closePlan([{ content: "a", status: "in_progress" }, { content: "b", status: "pending" }])!)).toEqual(["completed", "pending"]);
    expect(states(closePlan([{ content: "a", status: "in_progress" }, { content: "b", status: "in_progress" }])!)).toEqual(["completed", "completed"]);
    expect(closePlan([{ content: "a", status: "completed" }, { content: "b", status: "pending" }])).toBeUndefined();
  });
});

describe("what a list looks like to every reader", () => {
  it("reads Cadrega's item, Codex's plan and Claude's todos the same way", () => {
    expect(turnPlanSteps(JSON.stringify({ steps: [{ content: "a", status: "in_progress" }] }))).toEqual([{ content: "a", status: "in_progress" }]);
    expect(turnPlanSteps(JSON.stringify({ explanation: "x", steps: [{ step: "a", status: "inProgress" }, { step: "b", status: "completed" }] }))).toEqual([
      { content: "a", status: "in_progress" },
      { content: "b", status: "completed" },
    ]);
    expect(turnPlanSteps(JSON.stringify([{ content: "a", status: "pending", activeForm: "Doing a" }]))).toEqual([{ content: "a", status: "pending" }]);
    expect(turnPlanSteps('{"steps": [')).toBeUndefined();
    expect(turnPlanSteps("{}")).toBeUndefined();
  });

  it("keeps every step of a provider's list, cuts only a step's words, and a record's window never moves where it stands", () => {
    const thirteen = Array.from({ length: 13 }, (_, i) => ({ step: `native step ${i + 1}`, status: i === 12 ? "inProgress" : "completed" }));
    const steps = turnPlanSteps(JSON.stringify({ explanation: "why", steps: thirteen }))!;
    expect(steps).toHaveLength(13);
    expect(turnPlanPosition({ steps })).toEqual({ at: 13, total: 13, done: false });
    // A step with no words keeps its place; long words are cut for the record only.
    expect(turnPlanSteps(JSON.stringify([{ content: "", status: "completed" }, { content: "x".repeat(900), status: "in_progress" }]))!.map((s) => [s.content.length, s.status])).toEqual([[0, "completed"], [300, "in_progress"]]);
    // Past a hundred steps the record keeps the hundred around where the list stands.
    const long = Array.from({ length: 250 }, (_, i) => ({ content: `s${i + 1}`, status: (i < 180 ? "completed" : i === 180 ? "in_progress" : "pending") as TurnPlanStep["status"] }));
    const window = turnPlanWindow(long);
    expect(window.steps).toHaveLength(100);
    expect(window.total).toBe(250);
    expect(turnPlanPosition(window)).toEqual({ at: 181, total: 250, done: false });
    expect(turnPlanWindow(steps)).toEqual({ steps });
  });

  it("says where a list stands: the step in progress, else the next to do", () => {
    const s = (...st: TurnPlanStep["status"][]) => st.map((status, i) => ({ content: String(i), status }));
    expect(turnPlanPosition({ steps: s("completed", "in_progress", "pending", "pending", "pending") })).toEqual({ at: 2, total: 5, done: false });
    expect(turnPlanPosition({ steps: s("completed", "completed", "pending", "pending", "pending") })).toEqual({ at: 3, total: 5, done: false });
    expect(turnPlanPosition({ steps: s("completed", "completed") })).toEqual({ at: 2, total: 2, done: true });
  });

  it("knows the tool's raw call by its exact name for the provider that has it, and nothing else", () => {
    expect(isTurnPlanTool({ tool: "mcp__cadrega_turn__update_plan", server: "cadrega_turn" }, "claude")).toBe(true);
    expect(isTurnPlanTool({ tool: "update_plan", server: "cadrega_turn" }, "demo")).toBe(true);
    // Not the other forms, nor for a provider not offered the tool.
    expect(isTurnPlanTool({ tool: "update_plan", server: "cadrega_turn" }, "claude")).toBe(false);
    expect(isTurnPlanTool({ tool: "mcp__cadrega_turn__update_plan", server: "cadrega_turn" }, "grok")).toBe(false);
    expect(isTurnPlanTool({ tool: "update_plan", server: "cadrega_turn" }, "codex")).toBe(false);
    // Codex's own plan tool, Claude's TodoWrite, another server's tool of a like name.
    expect(isTurnPlanTool({ tool: "update_plan" }, "demo")).toBe(false);
    expect(isTurnPlanTool({ tool: "TodoWrite" }, "claude")).toBe(false);
    expect(isTurnPlanTool({ tool: "mcp__cadrega_turn_archive__update_plan", server: "cadrega_turn_archive" }, "claude")).toBe(false);
  });
});

describe("the words the agent reads", () => {
  it("the instruction keeps Claude Desktop's structure in its own words, with the provider's name for the tool, and stays short", () => {
    const text = turnPlanInstruction("claude");
    const words = text.split(/\s+/).length;
    expect(words).toBeGreaterThanOrEqual(120);
    expect(words).toBeLessThanOrEqual(190);
    expect(text).toContain("mcp__cadrega_turn__update_plan");
    for (const part of ["Activity panel", "edits files or runs more than one command", "Writing your answer is not a step", "the last step is your last piece of work", '{"done": [2, 3], "start": 4}', "SAME message as the turn's very first tool call", "step one", '{"advance": true}', "never spend a message on this tool alone", "steers you", "Keep one step in progress", "person's language", "do not repeat them in your answer"])
      expect(text).toContain(part);
    // Not their prompt: none of its sentences.
    expect(text).not.toContain("under your latest message");
    expect(turnPlanToolName("demo")).toBe("update_plan (MCP server cadrega_turn)");
  });

  it("describes update_plan and set_goals with flat schemas, integers for the indexes and the four ways to call update_plan", () => {
    expect(TURN_TOOL_DEFINITIONS.map((t) => t.name)).toEqual(["update_plan", "set_goals", "ask_async"]);
    const [tool, goals] = TURN_TOOL_DEFINITIONS;
    expect(tool!.inputSchema).not.toHaveProperty("anyOf");
    expect(goals!.inputSchema).not.toHaveProperty("anyOf");
    expect(tool).toMatchObject({ _meta: { "anthropic/alwaysLoad": true } });
    expect(goals).toMatchObject({ _meta: { "anthropic/alwaysLoad": true } });
    const props = tool!.inputSchema.properties as Record<string, { type?: string; items?: { type?: string } }>;
    expect(Object.keys(props)).toEqual(["items", "advance", "done", "start"]);
    expect(props.start!.type).toBe("integer");
    expect(props.done!.items!.type).toBe("integer");
    for (const words of ['{"items": [...]}', '{"advance": true}', '{"done": [2, 3], "start": 4}', "Never send this tool alone"]) expect(tool!.description).toContain(words);
  });

  it("knows a call by Claude Code's tool use in its _meta and by its MCP session and JSON-RPC id", () => {
    expect(turnCallMeta({ meta: { "claudecode/toolUseId": "toolu_1" } })).toEqual({ toolUseId: "toolu_1" });
    expect(turnCallMeta({ meta: { other: 1 }, session: "s1", requestId: 4 })).toEqual({ request: "rpc:s1:n:4" });
    // An older CLI names no tool use: the transport's identity alone.
    expect(turnCallMeta({ session: "s1", requestId: "r7" })).toEqual({ request: "rpc:s1:s:r7" });
    // The id's type is kept, a long id is hashed whole: never cut, never stringified into another.
    expect(turnCallMeta({ session: "s1", requestId: 9999 })).not.toEqual(turnCallMeta({ session: "s1", requestId: "9999" }));
    const long = "x".repeat(300);
    expect(turnCallMeta({ session: "s1", requestId: long + "a" }).request).not.toBe(turnCallMeta({ session: "s1", requestId: long + "b" }).request);
    expect(turnCallMeta({ session: "s1", requestId: long + "a" }).request).toMatch(/^rpc:s1:h:[0-9a-f]{64}$/);
    // No session (a server that keeps none): no transport identity.
    expect(turnCallMeta({ requestId: 4 })).toEqual({});
    expect(turnCallMeta(undefined)).toEqual({});
  });
});

describe("the server", () => {
  async function client(access: { url: string; token: string }, meta?: Record<string, unknown>) {
    const c = new Client({ name: "test", version: "1" });
    await c.connect(new StreamableHTTPClientTransport(new URL(access.url), { requestInit: { headers: { Authorization: `Bearer ${access.token}` } } }));
    closing.push(() => c.close());
    return { call: (args: Record<string, unknown>) => c.callTool({ name: "update_plan", arguments: args, ...(meta ? { _meta: meta } : {}) }), list: () => c.listTools() };
  }

  it("answers the chat its token names with the runner's words, passes Claude Code's tool use, refuses wrong fields before the runner", async () => {
    const mcp = await serveTurnMcp();
    closing.push(() => mcp.close());
    const calls: unknown[] = [];
    mcp.bind((owner, args, meta) => {
      calls.push({ owner, args, meta });
      if (args.advance) throw new Error("No turn is at work in this chat");
      return "Plan shown (1 step).";
    });
    const a = mcp.issue({ conversationId: "chat-a" });
    const asA = await client(a.access, { "claudecode/toolUseId": "toolu_9" });
    expect((await asA.list()).tools.map((t) => t.name)).toEqual(["update_plan", "set_goals", "ask_async"]);
    const shown = await asA.call({ items: [{ content: "a", status: "in_progress" }] });
    expect(shown.isError).toBeFalsy();
    expect((shown.content as Array<{ text: string }>)[0]!.text).toBe("Plan shown (1 step).");
    expect(calls).toEqual([{ owner: { conversationId: "chat-a" }, args: { items: [{ content: "a", status: "in_progress" }] }, meta: { toolUseId: "toolu_9", request: expect.stringMatching(/^rpc:[0-9a-f-]{36}:n:\d+$/) } }]);
    const refused = await asA.call({ advance: true });
    expect(refused.isError).toBe(true);
    expect((refused.content as Array<{ text: string }>)[0]!.text).toBe("No turn is at work in this chat");
    // Not an integer, not a status: the schema refuses before the runner sees it.
    expect((await asA.call({ start: 1.5 })).isError).toBe(true);
    expect((await asA.call({ items: [{ content: "a", status: "done" }] })).isError).toBe(true);
    expect(calls).toHaveLength(2);
    a.revoke();
    await expect(client(a.access)).rejects.toThrow();
  });
});
