/**
 * The turn plan's tool (cadrega_turn, docs/piano-di-turno.md) on each provider that is offered it:
 * Claude through the session bridge with no permission prompt and without its own to-do tools
 * beside it, a sub-agent's call denied by its PreToolUse hook before it runs. Grok, Antigravity, Meta
 * and Codex are not offered it in this version (contracts' TURN_PROVIDERS).
 */
import { afterEach, expect, it, vi } from "vitest";
import { createServer } from "node:http";
const native = vi.hoisted(() => ({ claude: null as any }));
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ options }: any) => {
    native.claude = options;
    return { close() {} };
  },
}));
import { ClaudeSession, turnPlanHook } from "./claude-session";
import { TURN_SUBAGENT } from "@cadrega/contracts";
import { antigravityMcp } from "./antigravity-protocol";
import { SessionMcp } from "./session-mcp";
import { grokMcp } from "./grok-protocol";
import { metaMcp } from "./meta-protocol";
import type { ProviderContext } from "./types";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function upstream() {
  const received: { path: string; authorization: string }[] = [];
  const server = createServer((req, res) => {
    received.push({ path: req.url ?? "", authorization: req.headers.authorization ?? "" });
    req.resume();
    res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`, received };
}

it("Claude reaches cadrega_turn through the session bridge, without a prompt, and without TodoWrite or the Task list tools", async () => {
  const target = await upstream();
  const c: ProviderContext = {
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "claude",
    cwd: "/tmp",
    model: "",
    text: "",
    instruction: "",
    session: null,
    env: {},
    signal: new AbortController().signal,
    emit() {},
    approve: async () => ({ allow: false }),
    turn: { url: target.url, token: "core-token" },
  } as ProviderContext;
  const prepared = (await SessionMcp.open(c, c.signal))!;
  expect(prepared.access.turn?.url).toMatch(/\/turn$/);
  const session = await ClaudeSession.open({ cwd: "/tmp", env: {}, instruction: "", permissionMode: "ask", ...prepared.access }, "hello", prepared.bridge);
  cleanup.unshift(() => session.close());
  const config = native.claude.mcpServers.cadrega_turn;
  expect(config.type).toBe("http");
  // Never deferred behind tool search: its schema is in the first prompt.
  expect(config.alwaysLoad).toBe(true);
  expect(native.claude.allowedTools).toEqual(["mcp__cadrega_turn__update_plan", "mcp__cadrega_turn__set_goals", "mcp__cadrega_turn__ask_async"]);
  expect(native.claude.disallowedTools).toEqual(["TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet"]);
  expect(session.key.split("|")).toContain("turn");
  const response = await fetch(config.url, { method: "POST", headers: { Authorization: config.headers.Authorization, "Content-Type": "application/json" }, body: "{}" });
  expect(response.status).toBe(200);
  expect(config.headers.Authorization).not.toBe("Bearer core-token");
  expect(target.received).toEqual([{ path: "/mcp", authorization: "Bearer core-token" }]);
});

it("Claude without the tool keeps its own to-do tools and has no cadrega_turn", async () => {
  const session = await ClaudeSession.open({ cwd: "/tmp", env: {}, instruction: "", permissionMode: "ask" }, "hello");
  cleanup.unshift(() => session.close());
  expect(native.claude.mcpServers?.cadrega_turn).toBeUndefined();
  expect(native.claude.disallowedTools).toBeUndefined();
  expect(session.key.split("|")).not.toContain("turn");
});

it("a sub-agent's call is denied before it runs, the main thread's allowed at once, in every permission mode (Claude's PreToolUse hook)", async () => {
  for (const permissionMode of ["ask", "fullAccess"] as const) {
    const session = await ClaudeSession.open({ cwd: "/tmp", env: {}, instruction: "", permissionMode, turn: { url: "http://127.0.0.1:1/turn", token: "t" } }, "hello");
    cleanup.unshift(() => session.close());
    const matchers = native.claude.hooks.PreToolUse;
    expect(matchers).toHaveLength(3);
    expect(matchers[2].matcher).toBe("mcp__cadrega_turn__ask_async");
    expect(matchers[2].hooks).toEqual([turnPlanHook]);
    expect(matchers[0].matcher).toBe("mcp__cadrega_turn__update_plan");
    expect(matchers[0].hooks).toEqual([turnPlanHook]);
    expect(matchers[1].matcher).toBe("mcp__cadrega_turn__set_goals");
    expect(matchers[1].hooks).toEqual([turnPlanHook]);
    // Never asked of the person, whatever the mode: it is pre-approved, and the hook allows it.
    expect(native.claude.allowedTools).toContain("mcp__cadrega_turn__update_plan");
    expect(native.claude.allowedTools).toContain("mcp__cadrega_turn__set_goals");
  }
  const base = { session_id: "s", transcript_path: "/t", cwd: "/tmp", hook_event_name: "PreToolUse" as const, tool_name: "mcp__cadrega_turn__update_plan", tool_input: { advance: true }, tool_use_id: "toolu_1" };
  const options = { signal: new AbortController().signal };
  expect(await turnPlanHook(base, "toolu_1", options)).toEqual({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } });
  expect(await turnPlanHook({ ...base, agent_id: "agent-7", agent_type: "general-purpose" }, "toolu_2", options)).toEqual({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: TURN_SUBAGENT },
  });
  // A session started with --agent names its type without an agent id: it is the main thread.
  expect(await turnPlanHook({ ...base, agent_type: "reviewer" }, "toolu_3", options)).toMatchObject({ hookSpecificOutput: { permissionDecision: "allow" } });
});

it("Grok, Antigravity and Meta Code receive cadrega_turn when offered (for set_goals), and omit it when absent", () => {
  const access = { url: "http://127.0.0.1:1/turn", token: "t" };
  expect(JSON.stringify(grokMcp({ turn: access } as never))).toContain("cadrega_turn");
  expect(JSON.stringify(antigravityMcp({ turn: access } as never))).toContain("cadrega_turn");
  expect(JSON.stringify(metaMcp({ turn: access } as never))).toContain("cadrega_turn");
  expect(JSON.stringify(grokMcp({} as never))).not.toContain("cadrega_turn");
  expect(JSON.stringify(antigravityMcp({} as never))).not.toContain("cadrega_turn");
  expect(JSON.stringify(metaMcp({} as never))).not.toContain("cadrega_turn");
});
