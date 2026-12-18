import { beforeEach, expect, it } from "vitest";
import { isAppTool, isTurnQuestionTool, isVisualTool, isWalletTool, type Event } from "@cadrega/contracts";
import { TurnEmitter, type ProviderContext } from "./types";
import { MistralNormalizer, mistralAgentName, mistralAgentPath, mistralDiff, mistralMcpTool } from "./mistral-normalizer";

const events: Event[] = [];
const streams: { id: string; input: string | null }[] = [];
function context(): ProviderContext {
  return {
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "mistral",
    cwd: "/tmp",
    model: "mistral-large-4-0",
    text: "hello",
    instruction: "",
    session: null,
    env: {},
    signal: new AbortController().signal,
    emit: (event) => events.push(event),
    visualStream: (id, input) => streams.push({ id, input }),
    approve: async () => ({ allow: true }),
  };
}
function setup() {
  const emit = new TurnEmitter(context());
  emit.session("native", "mistral-large-4-0");
  const normalizer = new MistralNormalizer(emit, "native", "mistral-large-4-0");
  const update = (u: Record<string, unknown>, sessionId = "native") => normalizer.update({ sessionId, update: u });
  return { emit, normalizer, update };
}
const starts = () => events.flatMap((e) => (e.type === "item.start" ? [e.item] : []));
const parts = (itemId: string, id = "body") =>
  events.filter((e): e is Extract<Event, { type: "item.part" }> => e.type === "item.part" && e.itemId === itemId && e.part.id === id);
/** The text a part holds after its appends and replacements. */
const text = (itemId: string, id = "body") =>
  parts(itemId, id).reduce((value, e) => (e.operation === "replace" ? e.text : value + e.text), "");
const updates = (itemId: string) => events.filter((e): e is Extract<Event, { type: "item.update" }> => e.type === "item.update" && e.itemId === itemId);
const completed = (itemId: string) =>
  events.find((e): e is Extract<Event, { type: "item.complete" }> => e.type === "item.complete" && e.itemId === itemId)?.status;
const activityOf = (itemId: string) => {
  const item = starts().find((i) => i.id === itemId)!;
  return { ...item.activity, ...updates(itemId).reduce((all, u) => ({ ...all, ...u.patch.activity }), {}) } as Record<string, unknown>;
};

beforeEach(() => {
  events.length = 0;
  streams.length = 0;
});

it("streams reasoning and answer by Vibe's message ids, and keeps the last assistant id as the turn's checkpoint", () => {
  const { normalizer, update } = setup();
  update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Think" }, messageId: "reasoning-1-0" });
  update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "ing" }, messageId: "reasoning-1-0" });
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hel" }, messageId: "assistant-1" });
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "lo" }, messageId: "assistant-1" });
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Second" }, messageId: "assistant-2" });
  // Another session of the process, and a user echo: never this turn's.
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "FOREIGN" }, messageId: "assistant-x" }, "other");
  update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "ECHO" }, messageId: "user-1" });
  normalizer.finish();
  const items = starts();
  expect(items.map((i) => [i.kind, i.native?.messageId])).toEqual([
    ["reasoning", "reasoning-1-0"],
    ["assistant", "assistant-1"],
    ["assistant", "assistant-2"],
  ]);
  expect(text(items[0]!.id)).toBe("Thinking");
  expect(text(items[1]!.id)).toBe("Hello");
  expect(text(items[2]!.id)).toBe("Second");
  expect(normalizer.lastAssistantId).toBe("assistant-2");
  expect(JSON.stringify(events)).not.toContain("FOREIGN");
  expect(JSON.stringify(events)).not.toContain("ECHO");
  // The last message, with no call after it, is the answer; the first one stays as it was.
  expect(updates(items[2]!.id).some((u) => u.patch.responsePhase === "final")).toBe(true);
  expect(updates(items[1]!.id).some((u) => u.patch.responsePhase === "final")).toBe(false);
});

it("reads mcp_<server>.<tool> as the server and its tool, so Cadrega's visual, wallet, app and turn hooks fire", () => {
  expect(mistralMcpTool("mcp_cadrega_canvas.show_widget")).toEqual({ server: "cadrega_canvas", tool: "show_widget" });
  expect(mistralMcpTool("mcp_wallet_vercel.list_projects")).toEqual({ server: "wallet_vercel", tool: "list_projects" });
  expect(mistralMcpTool("mcp_app_video_editor.render.frame")).toEqual({ server: "app_video_editor", tool: "render.frame" });
  expect(mistralMcpTool("bash")).toBeUndefined();
  const { update } = setup();
  const input = { html: "<p>Hi</p>", title: "Card" };
  update({
    sessionUpdate: "tool_call",
    toolCallId: "call-widget",
    title: "show_widget",
    kind: "other",
    status: "in_progress",
    rawInput: input,
    _meta: { tool_name: "mcp_cadrega_canvas.show_widget", effect_kind: "tool" },
  });
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: "call-widget",
    status: "completed",
    rawOutput: { content: [{ type: "text", text: '{"shown":true}' }] },
    _meta: { tool_name: "mcp_cadrega_canvas.show_widget", effect_kind: "tool" },
  });
  for (const [id, name] of [
    ["call-wallet", "mcp_wallet_vercel.list_projects"],
    ["call-app", "mcp_app_video_editor.render_frame"],
    ["call-ask", "mcp_cadrega_turn.ask_async"],
  ])
    update({ sessionUpdate: "tool_call", toolCallId: id, title: name, kind: "other", status: "in_progress", _meta: { tool_name: name, effect_kind: "tool" } });
  const [widget, wallet, app, ask] = starts();
  const activity = activityOf(widget!.id);
  expect(activity).toMatchObject({ kind: "mcp", server: "cadrega_canvas", tool: "show_widget" });
  expect(isVisualTool(activity as never)).toBe(true);
  expect(isWalletTool(activityOf(wallet!.id) as never)).toBe(true);
  expect(isAppTool(activityOf(app!.id) as never)).toBe(true);
  expect(isTurnQuestionTool(activityOf(ask!.id) as never, "mistral")).toBe(true);
  // The page streams from the call's input, then the stream closes with the call.
  expect(streams.filter((s) => s.id === widget!.id).map((s) => s.input)).toEqual(["", JSON.stringify(input, null, 2), null]);
  expect(text(widget!.id)).toBe('{"shown":true}');
  expect(completed(widget!.id)).toBe("completed");
});

it("renders Vibe's subagents as agent activity with their task and answer, and a think call without effect too", () => {
  const { update } = setup();
  const meta = { tool_name: "task", effect_kind: "subagent", agent: "explore", task: "Map the repo", child_session_id: "child-1" };
  update({ sessionUpdate: "tool_call", toolCallId: "call-agent", title: "Explore: Map the repo", kind: "think", status: "in_progress", rawInput: { task: "Map the repo", agent: "explore" }, _meta: meta });
  update({ sessionUpdate: "tool_call_update", toolCallId: "call-agent", status: "in_progress", content: [{ type: "content", content: { type: "text", text: "Reading files…" } }], _meta: meta });
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: "call-agent",
    status: "completed",
    rawOutput: { response: "The repo has 3 packages.", turns_used: 4, completed: true },
    _meta: { ...meta, response: "The repo has 3 packages.", turn_count: 4 },
  });
  update({ sessionUpdate: "tool_call", toolCallId: "call-think", title: "Delegated work", kind: "think", status: "failed", rawOutput: "cancelled by the person" });
  const [agent, think] = starts();
  expect(agent!.title).toBe("Explore: Map the repo");
  expect(activityOf(agent!.id)).toMatchObject({ kind: "agent", taskId: "child-1", taskType: "explore", agentStatus: "completed", resolution: "provider", agentId: expect.any(String) });
  expect(text(agent!.id)).toBe("The repo has 3 packages.");
  expect(text(agent!.id, "input")).toContain("Map the repo");
  expect(completed(agent!.id)).toBe("completed");
  expect(activityOf(think!.id)).toMatchObject({ kind: "agent", agentStatus: "failed" });
  expect(text(think!.id)).toBe("cancelled by the person");
  expect(completed(think!.id)).toBe("failed");
});

it("keeps a subagent Vibe only started (agents.spawn) running, and says its outcome was not observed when the turn ends", () => {
  // The wire of vibe-acp 3.2.4 (18 Dec 2026): the call completes at once with «Started <name>» and
  // the child's session, and nothing more of the subagent comes over ACP.
  const { emit, update } = setup();
  const meta = { tool_name: "agents.spawn", effect_kind: "subagent", agent: "generic", task: "Read NOTE.md and report the codeword." };
  const rawInput = { task: "Read NOTE.md and report the codeword.", agent: "generic" };
  update({ sessionUpdate: "tool_call", toolCallId: "effect-1", title: "Starting explore", kind: "think", status: "in_progress", rawInput, _meta: meta });
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: "effect-1",
    kind: "think",
    status: "completed",
    title: "Starting explore",
    content: [{ type: "content", content: { type: "text", text: "Started explore" } }],
    rawInput,
    _meta: { ...meta, child_session_id: "child-397f264595058b113dbed400" },
  });
  // A spawn Vibe refused is the agent's failure, as before.
  update({ sessionUpdate: "tool_call", toolCallId: "effect-2", title: "Starting explore", kind: "think", status: "in_progress", rawInput, _meta: { ...meta, agent: "explore" } });
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: "effect-2",
    kind: "think",
    status: "failed",
    content: [{ type: "content", content: { type: "text", text: "Unknown subagent type 'explore'. Available types: none" } }],
    rawOutput: { type: "failure", error: { code: "subagent_type_not_found", message: "Unknown subagent type 'explore'. Available types: none", retryable: false } },
    _meta: { ...meta, agent: "explore" },
  });
  const [started, refused] = starts();
  expect(activityOf(started!.id)).toMatchObject({ kind: "agent", nativeType: "subagent", taskId: "child-397f264595058b113dbed400", taskType: "generic", agentStatus: "running", background: true });
  expect(activityOf(started!.id).resolution).toBeUndefined();
  expect(text(started!.id)).toBe("Started explore");
  // The call itself returned.
  expect(completed(started!.id)).toBe("completed");
  expect(activityOf(refused!.id)).toMatchObject({ kind: "agent", agentStatus: "failed", resolution: "provider" });
  expect(text(refused!.id)).toBe("Unknown subagent type 'explore'. Available types: none");
  expect(completed(refused!.id)).toBe("failed");
  // The turn ends: Vibe never said how the subagent ended.
  emit.seal("completed");
  expect(activityOf(started!.id)).toMatchObject({ agentStatus: "unobserved", resolution: "run-boundary" });
  expect(activityOf(refused!.id)).toMatchObject({ agentStatus: "failed", resolution: "provider" });
});

it("turns Vibe's diff content into a diff part and its locations into the files changed", () => {
  const { update } = setup();
  const meta = { tool_name: "edit", effect_kind: "file_edit" };
  update({
    sessionUpdate: "tool_call",
    toolCallId: "call-edit",
    title: "Edit src/a.ts",
    kind: "edit",
    status: "pending",
    rawInput: { file_path: "/w/src/a.ts", old_string: "a", new_string: "b" },
    content: [{ type: "diff", path: "/w/src/a.ts", oldText: "const a = 1;", newText: "const a = 2;" }],
    locations: [{ path: "/w/src/a.ts" }],
    _meta: meta,
  });
  update({ sessionUpdate: "tool_call_update", toolCallId: "call-edit", status: "completed", rawOutput: { file: "/w/src/a.ts", occurrences: [] }, _meta: meta });
  update({
    sessionUpdate: "tool_call",
    toolCallId: "call-write",
    title: "Write new.ts",
    kind: "edit",
    status: "completed",
    content: [{ type: "diff", path: "/w/new.ts", oldText: null, newText: "export {};" }],
    locations: [{ path: "/w/new.ts" }],
    _meta: { tool_name: "write_file", effect_kind: "file_write" },
  });
  const [edit, write] = starts();
  expect(activityOf(edit!.id)).toMatchObject({ kind: "file.change", files: [{ path: "/w/src/a.ts", operation: "file_edit" }] });
  expect(text(edit!.id, "diff")).toBe("--- /w/src/a.ts\n+++ /w/src/a.ts\n-const a = 1;\n+const a = 2;");
  expect(text(write!.id, "diff")).toBe("--- /w/new.ts\n+++ /w/new.ts\n+export {};");
  expect(mistralDiff({ path: "x", oldText: "", newText: "y" })).toBe("--- x\n+++ x\n+y");
  expect(completed(edit!.id)).toBe("completed");
});

it("streams a command's output as Vibe sends it, then takes its recorded transcript; a failed command fails", () => {
  const { update } = setup();
  const meta = { tool_name: "bash", effect_kind: "shell" };
  update({ sessionUpdate: "tool_call", toolCallId: "call-sh", title: "ls -la", kind: "execute", status: "in_progress", rawInput: { command: "ls -la" }, _meta: meta });
  update({ sessionUpdate: "tool_call_update", toolCallId: "call-sh", status: "in_progress", content: [{ type: "content", content: { type: "text", text: "a\n" } }], _meta: meta });
  update({ sessionUpdate: "tool_call_update", toolCallId: "call-sh", status: "in_progress", content: [{ type: "content", content: { type: "text", text: "b\n" } }], _meta: meta });
  update({ sessionUpdate: "tool_call_update", toolCallId: "call-sh", status: "completed", rawOutput: { stdout: "a\nb\n", stderr: "", output: "a\nb\nc\n", truncated: false }, _meta: meta });
  update({ sessionUpdate: "tool_call", toolCallId: "call-bad", title: "false", kind: "execute", status: "failed", rawOutput: { message: "exit status 1" }, _meta: meta });
  const [sh, bad] = starts();
  expect(activityOf(sh!.id)).toMatchObject({ kind: "command", command: "ls -la" });
  expect(text(sh!.id)).toBe("a\nb\nc\n");
  expect(completed(sh!.id)).toBe("completed");
  expect(text(bad!.id)).toBe("exit status 1");
  expect(completed(bad!.id)).toBe("failed");
});

it("shows Vibe's tool discovery compact, its plan as the turn's one plan row, and hides the to-do call behind it", () => {
  const { update } = setup();
  update({
    sessionUpdate: "tool_call",
    toolCallId: "call-search",
    title: "Searching tools",
    kind: "other",
    status: "completed",
    rawInput: { query: "canvas" },
    content: [{ type: "content", content: { type: "text", text: "LONG LIST OF TOOL SCHEMAS ".repeat(20) } }],
    _meta: { tool_name: "search_tool_functions", effect_kind: "tool" },
  });
  update({ sessionUpdate: "tool_call", toolCallId: "call-todo", title: "Update todos", kind: "other", status: "completed", _meta: { tool_name: "todo", effect_kind: "todo" } });
  update({ sessionUpdate: "plan", entries: [{ content: "Read", status: "completed", priority: "high" }, { content: "Write", status: "in_progress", priority: "medium" }] });
  update({ sessionUpdate: "plan", entries: [{ content: "Read", status: "completed" }, { content: "Write", status: "completed" }] });
  const items = starts();
  expect(items.map((i) => i.title)).toEqual(["Searching tools", "Plan"]);
  expect(parts(items[0]!.id)).toHaveLength(0);
  expect(text(items[0]!.id, "input")).toContain("canvas");
  expect(activityOf(items[1]!.id)).toMatchObject({ kind: "plan", scope: "turn", planActionable: false });
  expect(JSON.parse(text(items[1]!.id, "plan"))).toEqual([
    { step: "Read", status: "completed" },
    { step: "Write", status: "completed" },
  ]);
});

it("reads a compaction checkpoint as a compaction, invalidating the context, and reports usage as the context Vibe works with", () => {
  const { normalizer, update } = setup();
  update({
    sessionUpdate: "usage_update",
    used: 10338,
    size: 400000,
    cost: { amount: 0.02, currency: "USD" },
    _meta: { steps: 2, promptTokens: 10323, completionTokens: 15, cachedTokens: 3072, totalTokens: 10338 },
  });
  update({ sessionUpdate: "tool_call", toolCallId: "cp-1", title: "Compaction", kind: "think", status: "in_progress", _meta: { checkpoint_kind: "compaction" } });
  update({ sessionUpdate: "tool_call_update", toolCallId: "cp-1", title: "Compaction", kind: "think", status: "completed", _meta: { checkpoint_kind: "compaction" } });
  normalizer.prompt({ totalTokens: 10338, inputTokens: 10323, outputTokens: 15, cachedReadTokens: 3072 });
  const contexts = events.filter((e): e is Extract<Event, { type: "context.updated" }> => e.type === "context.updated").map((e) => e.observation);
  expect(contexts[0]).toMatchObject({ status: "observed", used: 10338, capacity: 400000, method: "mistral-context-usage", model: "mistral-large-4-0", nativeSessionId: "native" });
  expect(contexts.slice(1).every((o) => o.status === "invalidated")).toBe(true);
  const [compaction] = starts();
  expect(compaction!.title).toBe("Context compaction");
  expect(activityOf(compaction!.id)).toMatchObject({ kind: "compaction" });
  expect(normalizer.billing).toEqual({
    session: { steps: 2, promptTokens: 10323, completionTokens: 15, cachedTokens: 3072, totalTokens: 10338 },
    cost: { amount: 0.02, currency: "USD" },
    turn: { totalTokens: 10338, inputTokens: 10323, outputTokens: 15, cachedReadTokens: 3072 },
  });
});

it("keeps what a permission request names, and makes the answer commentary once a call follows it", () => {
  const { normalizer, update } = setup();
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Let me look." }, messageId: "assistant-1" });
  update({ sessionUpdate: "tool_call", toolCallId: "call-1", title: "Read a.ts", kind: "read", status: "pending", rawInput: { file_path: "/w/a.ts" }, _meta: { tool_name: "read_file", effect_kind: "file_read" } });
  update({ sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "completed", title: null, rawOutput: { file_path: "/w/a.ts", content: "export {}" }, _meta: { tool_name: "read_file", effect_kind: "file_read" } });
  expect(normalizer.call("call-1")).toMatchObject({ title: "Read a.ts", rawInput: { file_path: "/w/a.ts" } });
  normalizer.finish();
  const [message, read] = starts();
  expect(updates(message!.id).some((u) => u.patch.responsePhase === "final")).toBe(false);
  expect(activityOf(read!.id)).toMatchObject({ kind: "file.read", files: [{ path: "/w/a.ts", operation: "read" }] });
  expect(text(read!.id)).toBe("export {}");
});

it("names a spawned agent by its own name, its task the activation's prompt", () => {
  const { update } = setup();
  const meta = { tool_name: "agents.spawn", effect_kind: "subagent", agent: "generic", task: "Saluta con una sola parola: Ciao." };
  update({ sessionUpdate: "tool_call", toolCallId: "effect-a3cc", title: "Starting ciao-1", kind: "think", status: "in_progress", rawInput: { agent: "generic", task: meta.task }, _meta: meta });
  update({ sessionUpdate: "tool_call_update", toolCallId: "effect-a3cc", title: "Starting ciao-1", status: "completed", _meta: { ...meta, child_session_id: "child-6babeb9f713949bb067262cf" } });
  const [row] = starts();
  expect(row!.title).toBe("ciao-1");
  expect(updates(row!.id).every((u) => u.patch.title === "ciao-1")).toBe(true);
  expect(text(row!.id, "prompt")).toBe("Saluta con una sola parola: Ciao.");
  expect(parts(row!.id, "prompt")[0]!.part).toEqual({ id: "prompt", kind: "input", format: "text" });
  // A title that is not Vibe's «Starting <name>» stays as it is.
  expect(mistralAgentName("Explore: Map the repo")).toBeUndefined();
  expect(mistralAgentName("Started ciao-2")).toBe("ciao-2");
  expect(mistralAgentPath("/root/ciao-3")).toBe("ciao-3");
  expect(mistralAgentPath(42)).toBeUndefined();
});

it("makes agents.send_message a new activation of the agent it names: the core's execution, by its child session or its name", () => {
  const { normalizer, update } = setup();
  normalizer.seed([
    { agentId: "execution-1", name: "Starting ciao-1", taskId: "child-1", toolUseIds: [], kind: "agent" },
    { agentId: "command-1", name: "ciao-1", toolUseIds: [], kind: "command" },
  ]);
  const meta = { tool_name: "agents.send_message", effect_kind: "tool" };
  update({ sessionUpdate: "tool_call", toolCallId: "effect-m1", title: "agents.send_message", kind: "other", status: "in_progress", rawInput: { agent_path: "/root/ciao-1", message: "Now write ciao-1.txt." }, _meta: meta });
  update({ sessionUpdate: "tool_call_update", toolCallId: "effect-m1", status: "completed", rawOutput: { content: [], structured_content: { type: "success" }, type: "success" }, _meta: meta });
  // A message Vibe refused: the agent's activation failed, nothing started.
  update({ sessionUpdate: "tool_call", toolCallId: "effect-m2", title: "agents.send_message", kind: "other", status: "in_progress", rawInput: { agent_path: "/root/nobody", message: "Hi" }, _meta: meta });
  update({ sessionUpdate: "tool_call_update", toolCallId: "effect-m2", status: "failed", rawOutput: { type: "failure", error: { message: "No agent named nobody" } }, _meta: meta });
  const [sent, refused] = starts();
  expect(sent!.title).toBe("ciao-1");
  expect(activityOf(sent!.id)).toMatchObject({ kind: "agent", agentId: "execution-1", taskId: "child-1", tool: "agents.send_message", agentStatus: "running", background: true });
  expect(text(sent!.id, "prompt")).toBe("Now write ciao-1.txt.");
  expect(completed(sent!.id)).toBe("completed");
  expect(refused!.title).toBe("nobody");
  expect(activityOf(refused!.id)).toMatchObject({ kind: "agent", agentStatus: "failed", resolution: "provider" });
  expect(activityOf(refused!.id).agentId).toBe(refused!.id);
  expect(text(refused!.id)).toContain("No agent named nobody");
});

it("reads Vibe's builtins called as generic tools (from run_typescript) by their names: command, file read, file change", () => {
  const { update } = setup();
  for (const [id, name, input] of [
    ["c1", "bash", { command: "ls -la" }],
    ["c2", "read_file", { path: "/w/a.ts" }],
    ["c3", "write_file", { path: "/w/b.ts", content: "x" }],
    ["c4", "self.wait", { timeout_ms: 30000 }],
  ] as const)
    update({ sessionUpdate: "tool_call", toolCallId: id, title: name, kind: "other", status: "in_progress", rawInput: input, _meta: { tool_name: name, effect_kind: "tool" } });
  const [bash, read, write, wait] = starts();
  expect(activityOf(bash!.id)).toMatchObject({ kind: "command", command: "ls -la", nativeType: "tool" });
  expect(activityOf(read!.id)).toMatchObject({ kind: "file.read", files: [{ path: "/w/a.ts" }] });
  expect(activityOf(write!.id)).toMatchObject({ kind: "file.change", files: [{ path: "/w/b.ts" }] });
  expect(activityOf(wait!.id)).toMatchObject({ kind: "tool", tool: "self.wait" });
});
