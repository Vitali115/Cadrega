import { expect, it } from "vitest";
import type { Event } from "@cadrega/contracts";
import { TurnEmitter, type ProviderContext } from "./types";
import { GrokNormalizer } from "./grok-normalizer";
import { grokContext } from "./context";
function setup() {
  const events: Event[] = [];
  const emit = new TurnEmitter({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "grok",
    cwd: "/tmp",
    model: "",
    text: "",
    instruction: "",
    session: null,
    env: {},
    approve: async () => ({ allow: false }),
    signal: new AbortController().signal,
    emit: (e) => events.push(e),
  } as ProviderContext);
  emit.session("root", "grok-real");
  const n = new GrokNormalizer(emit, "root", "grok-real", 500000);
  const update = (u: any, sid = "root", meta: any = {}) =>
    n.update({ sessionId: sid, update: u, _meta: meta });
  return { n, emit, events, update };
}
it("segments text and reasoning around tools; sparse updates retain native classification", () => {
  const { n, events, update, emit } = setup();
  update({
    sessionUpdate: "agent_thought_chunk",
    content: { text: "thinking" },
  });
  update({
    sessionUpdate: "agent_message_chunk",
    content: { text: "I'll edit it" },
  });
  update({
    sessionUpdate: "tool_call",
    toolCallId: "edit",
    title: "write",
    rawInput: { file_path: "/tmp/a", content: "new" },
    _meta: { "x.ai/tool": { name: "write", namespace: "opencode" } },
  });
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: "edit",
    status: "completed",
    kind: "edit",
    content: [{ type: "diff", path: "/tmp/a", oldText: "old", newText: "new" }],
  });
  update({ sessionUpdate: "agent_message_chunk", content: { text: "Done" } });
  n.finish();
  emit.seal("completed");
  const starts = events.filter((e) => e.type === "item.start");
  expect(starts.map((e) => e.item.kind)).toEqual([
    "reasoning",
    "assistant",
    "tool",
    "assistant",
  ]);
  expect(starts[2]!.item.activity?.kind).toBe("file.change");
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "item.part",
      part: expect.objectContaining({ kind: "diff" }),
      text: "--- /tmp/a\n+++ /tmp/a\n-old\n+new",
    }),
  );
  expect(
    events.filter(
      (e) => e.type === "item.update" && e.patch.responsePhase === "final",
    ),
  ).toHaveLength(1);
});
it("does not mark commentary as final if the last activity was a tool", () => {
  const { n, events, update } = setup();
  update({
    sessionUpdate: "agent_message_chunk",
    content: { text: "Working" },
  });
  update({
    sessionUpdate: "tool_call",
    toolCallId: "cmd",
    kind: "execute",
    rawInput: { command: "pwd" },
  });
  n.finish();
  expect(
    events.some(
      (e) => e.type === "item.update" && e.patch.responsePhase === "final",
    ),
  ).toBe(false);
});
it("keeps child output out of the Bot answer and child token usage out of root context", () => {
  const { n, events, update } = setup();
  update({
    sessionUpdate: "tool_call",
    toolCallId: "spawn",
    title: "spawn_subagent",
    rawInput: { description: "Worker" },
  });
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: "spawn",
    status: "completed",
    rawOutput: { subagent_id: "child" },
  });
  update(
    { sessionUpdate: "agent_message_chunk", content: { text: "child answer" } },
    "child",
    { totalTokens: 999 },
  );
  n.notification({
    sessionId: "root",
    update: {
      sessionUpdate: "subagent_finished",
      subagent_id: "child",
      status: "completed",
      output: "final child answer",
    },
  });
  expect(
    events
      .filter((e) => e.type === "item.start")
      .filter((e) => e.item.kind === "assistant")
      .every((e) => !!e.item.agent),
  ).toBe(true);
  expect(events.some((e) => e.type === "context.updated")).toBe(false);
  expect(n.liveAgents()).toBe(0);
});
it("context comes from the current context observation, never cumulative usage", () => {
  expect(
    grokContext({
      result: {
        context: { used: 123, total: 500000, autoCompactThresholdPercent: 80 },
        usage: { totalTokens: 999999 },
      },
    }),
  ).toMatchObject({
    used: 123,
    capacity: 500000,
    autoCompactThreshold: 400000,
    autoCompactEnabled: null,
  });
  expect(grokContext({ usage: { totalTokens: 999999 } })).toBeNull();
});
it("plans used as progress do not become actionable proposals", () => {
  const { events, update } = setup();
  update({
    sessionUpdate: "plan",
    entries: [{ content: "Inspect", status: "completed" }],
  });
  expect(
    events.find((e) => e.type === "item.start")?.item.activity,
  ).toMatchObject({ kind: "plan", planActionable: false });
});

it("projects background commands without resurrecting completed tasks or duplicating output", () => {
  const { n, emit, events, update } = setup();
  update({
    sessionUpdate: "tool_call",
    toolCallId: "shell",
    kind: "execute",
    _meta: { "x.ai/tool": { name: "run_terminal_command" } },
    rawInput: { command: "sleep 1" },
  });
  n.notification({
    sessionId: "root",
    update: {
      sessionUpdate: "task_backgrounded",
      tool_call_id: "shell",
      task_id: "cmd",
      command: "sleep 1",
      cwd: "/tmp",
    },
  });
  n.notification({
    sessionId: "root",
    update: {
      sessionUpdate: "task_completed",
      task_snapshot: {
        task_id: "cmd",
        command: "sleep 1",
        output: "OK",
        exit_code: 0,
        completed: true,
      },
    },
  });
  n.notification({
    sessionId: "root",
    update: {
      sessionUpdate: "task_backgrounded",
      tool_call_id: "shell",
      task_id: "cmd",
      command: "sleep 1",
    },
  });
  expect(events.filter((e) => e.type === "item.start")).toHaveLength(1);
  expect(emit.items.get("root:tool:shell")?.detail.activity).toMatchObject({
    kind: "command",
    taskId: "cmd",
    agentStatus: "completed",
    exitCode: 0,
  });
  expect(
    events.filter((e) => e.type === "item.complete").map((e) => e.status),
  ).toEqual(["completed"]);
});
it("does not treat a truncated background roster as proof that a command disappeared", () => {
  const { n, emit } = setup();
  n.notification({
    sessionId: "root",
    update: {
      sessionUpdate: "background_tasks",
      tasks: [{ task_id: "cmd", command: "sleep 1", status: "running" }],
    },
  });
  n.notification({
    sessionId: "root",
    update: { sessionUpdate: "background_tasks", tasks: [], truncated: true },
  });
  expect(emit.items.get("root:background:cmd")?.done).toBe(false);
  n.notification({
    sessionId: "root",
    update: { sessionUpdate: "background_tasks", tasks: [] },
  });
  expect(
    emit.items.get("root:background:cmd")?.detail.activity?.agentStatus,
  ).toBe("unobserved");
});

it("invalidates context across native compaction and publishes the new root measurement", () => {
  const { n, events } = setup();
  n.notification({
    sessionId: "root",
    update: { sessionUpdate: "auto_compact_started", tokens_used: 400000 },
  });
  n.notification({
    sessionId: "root",
    update: {
      sessionUpdate: "auto_compact_completed",
      tokens_after: 12345,
      summary_preview: "Summary",
    },
  });
  expect(events.filter((e) => e.type === "item.start")).toHaveLength(1);
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "context.updated",
      observation: expect.objectContaining({ used: 12345 }),
    }),
  );
  expect(events).toContainEqual(
    expect.objectContaining({ type: "item.complete", status: "completed" }),
  );
});
it("classifies native use_tool calls to Canvas and Browser as MCP activity", () => {
  const { update, emit } = setup();
  update({
    sessionUpdate: "tool_call",
    toolCallId: "canvas",
    kind: "other",
    rawInput: { tool_name: "cadrega_canvas__canvas_list", tool_input: {} },
    _meta: { "x.ai/tool": { name: "use_tool" } },
  });
  expect(emit.items.get("root:tool:canvas")?.detail.activity).toMatchObject({
    kind: "mcp",
    server: "cadrega_canvas",
    tool: "cadrega_canvas__canvas_list",
  });
});

it("reads an MCP result as the tool said it, out of Grok's record of the call", () => {
  const { update, emit, events } = setup();
  const call = (id: string, status: string, output: object, extra: object = {}) => {
    update({
      sessionUpdate: "tool_call",
      toolCallId: id,
      title: "use_tool",
      rawInput: { tool_name: "probe__say", tool_input: {} },
      _meta: { "x.ai/tool": { name: "use_tool" } },
    });
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: id,
      status,
      rawOutput: { type: "MCP", tool_name: "say", server_name: "probe", output, ...extra },
    });
  };
  call("ok", "completed", { OkayOutput: "plain words\n{\"total\":7}" });
  call("refused", "failed", { Error: "soft failure: the probe refused" }, { is_error: true });
  const written = (id: string) => {
    const itemId = emit.items.get(`root:tool:${id}`)!.id;
    const parts = events.filter((e) => e.type === "item.part" && e.itemId === itemId && e.part.kind === "output");
    return parts.map((e) => (e as any).text).join("");
  };
  expect(written("ok")).toBe("plain words\n{\"total\":7}");
  expect(written("refused")).toBe("soft failure: the probe refused");
  const statuses = events.filter((e) => e.type === "item.complete").map((e) => (e as any).status);
  expect(statuses).toEqual(["completed", "failed"]);
});

it("records a cancelled child as stopped rather than failed", () => {
  const { n, emit, events } = setup();
  n.notification({
    sessionId: "root",
    update: { sessionUpdate: "subagent_spawned", subagent_id: "child" },
  });
  n.notification({
    sessionId: "root",
    update: {
      sessionUpdate: "subagent_finished",
      subagent_id: "child",
      status: "cancelled",
    },
  });
  expect(emit.items.get("agent:child")?.detail.activity?.agentStatus).toBe(
    "stopped",
  );
  expect(events).toContainEqual(
    expect.objectContaining({ type: "item.complete", status: "interrupted" }),
  );
});

// ── Grok 1.0.77's own shapes, as captured on the wire ──────────────────────────────────────
/** What the timeline has of a row once the events are applied: its parts' text, its status. */
function rows(emit: TurnEmitter, events: Event[]) {
  const text = (key: string, part = "body") => {
    const id = emit.items.get(key)?.id;
    let out = "";
    for (const e of events)
      if (e.type === "item.part" && e.itemId === id && e.part.id === part)
        out = e.operation === "replace" ? e.text : out + e.text;
    return out;
  };
  const status = (key: string) => {
    const id = emit.items.get(key)?.id;
    return events.flatMap((e) => (e.type === "item.complete" && e.itemId === id ? [e.status] : []));
  };
  return { text, status, activity: (key: string) => emit.items.get(key)?.detail.activity };
}
const shell = (id: string, command: string, description: string) => [
  { sessionUpdate: "tool_call", toolCallId: id, title: "run_terminal_command", rawInput: { command, description }, _meta: { "x.ai/tool": { name: "run_terminal_command", kind: "execute" } } },
  { sessionUpdate: "tool_call_update", toolCallId: id, kind: "execute", title: `Execute \`${command}\``, content: [{ type: "content", content: { type: "text", text: description } }], locations: [], rawInput: { variant: "Bash", command, description, is_background: false } },
];
const bash = (command: string, output: string, exit_code: number) => ({ type: "Bash", output_for_prompt: output, exit_code, command, truncated: false, signal: null, timed_out: false, current_dir: "/work", total_bytes: output.length });
const said = (text: string) => [{ type: "content", content: { type: "text", text } }];

it("keeps a background command's row open until its task ends, with the output that came after its call returned", () => {
  const { n, emit, events, update } = setup();
  const r = rows(emit, events);
  const key = "root:tool:bg";
  for (const u of shell("bg", "sleep 3; echo bg-done", "Background sleep")) update(u);
  expect(r.text(key)).toBe("");
  n.notification({ sessionId: "root", update: { sessionUpdate: "task_backgrounded", tool_call_id: "bg", task_id: "task-1", command: "sleep 3; echo bg-done", cwd: "/work", description: "Background sleep", background_reason: "requested" } });
  // The call returns at once: "completed" is the call's, not the command's.
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: "bg",
    status: "completed",
    title: "[bg] sleep 3; echo bg-done (task-1)",
    content: said("Background task task-1 started"),
    rawOutput: { type: "BackgroundTaskStarted", task_id: "task-1", task_type: "bash", status: "running", command: "sleep 3; echo bg-done", summary: "Background task task-1 started", pid: 20514 },
  });
  n.notification({ sessionId: "root", update: { sessionUpdate: "background_tasks", tasks: [{ task_id: "task-1", command: "sleep 3; echo bg-done", cwd: "/work", kind: "bash", status: "running" }] } });
  expect(r.status(key)).toEqual([]);
  expect(r.activity(key)).toMatchObject({ kind: "command", taskId: "task-1", background: true, agentStatus: "running" });
  // Three seconds on: the output, in an update with no status of its own, then the task's end.
  update({ sessionUpdate: "tool_call_update", toolCallId: "bg", content: said("bg-done\n"), rawOutput: bash("sleep 3; echo bg-done", "bg-done\n", 0) });
  expect(r.status(key)).toEqual([]);
  n.notification({ sessionId: "root", update: { sessionUpdate: "task_completed", task_snapshot: { task_id: "task-1", command: "sleep 3; echo bg-done", cwd: "/work", output: "bg-done\n", exit_code: 0, signal: null, completed: true, kind: "bash", explicitly_killed: false, is_backgrounded: true } } });
  expect(r.text(key)).toBe("bg-done\n");
  expect(r.status(key)).toEqual(["completed"]);
  expect(r.activity(key)).toMatchObject({ agentStatus: "completed", exitCode: 0 });
  expect(events.filter((e) => e.type === "item.start")).toHaveLength(1);
});

it("opens the task's row from the call alone when the notice of the background never came, and fails it with its task", () => {
  const { n, emit, events, update } = setup();
  const r = rows(emit, events);
  for (const u of shell("slow", "make test", "Run the tests")) update(u);
  // Sent to the background by Grok itself after its wait: the task has the call's id.
  update({ sessionUpdate: "tool_call_update", toolCallId: "slow", status: "completed", content: said('Command "Run the tests" is still running after 30s (block_until_ms) and has been moved to the background as task slow.'), rawOutput: { type: "BackgroundTaskStarted", task_id: "slow", task_type: "bash", status: "running", command: "make test" } });
  expect(r.status("root:tool:slow")).toEqual([]);
  expect(r.activity("root:tool:slow")).toMatchObject({ kind: "command", taskId: "slow", background: true, agentStatus: "running" });
  n.notification({ sessionId: "root", update: { sessionUpdate: "task_completed", task_snapshot: { task_id: "slow", command: "make test", output: "2 failed\n", exit_code: 2, completed: true } } });
  expect(r.text("root:tool:slow")).toBe("2 failed\n");
  expect(r.status("root:tool:slow")).toEqual(["failed"]);
  expect(r.activity("root:tool:slow")).toMatchObject({ agentStatus: "failed", exitCode: 2 });
});

it("reads how a command ended from its record: an exit code Grok calls completed is a failure", () => {
  const { emit, events, update } = setup();
  const r = rows(emit, events);
  const run = (id: string, command: string, output: string, code: number) => {
    for (const u of shell(id, command, "Say hello")) update(u);
    // While it runs the code is a placeholder.
    update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "in_progress", content: said(output), rawOutput: bash(command, output, 0) });
    update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", content: said(output), rawOutput: bash(command, output, code) });
  };
  run("bad", "echo hello; exit 3", "hello\n", 3);
  run("good", "echo hello", "hello\n", 0);
  run("quiet", "true", "", 0);
  expect(r.status("root:tool:bad")).toEqual(["failed"]);
  expect(r.activity("root:tool:bad")).toMatchObject({ kind: "command", exitCode: 3, cwd: "/work" });
  expect(r.text("root:tool:bad")).toBe("hello\n");
  expect(r.status("root:tool:good")).toEqual(["completed"]);
  expect(r.activity("root:tool:good")).toMatchObject({ exitCode: 0 });
  // Its description is not its output: a command that says nothing shows nothing.
  expect(r.text("root:tool:quiet")).toBe("");
});

it("says what Grok's backend searched, on the web and on X, once the result names it", () => {
  const { emit, events, update } = setup();
  const r = rows(emit, events);
  const search = (id: string, variant: string, rawOutput: object) => {
    update({ sessionUpdate: "tool_call", toolCallId: id, title: variant === "XSearch" ? "X search:" : "Web search:", kind: "search", status: "in_progress", rawInput: { variant, backend: true }, _meta: { backend: true } });
    update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", title: variant === "XSearch" ? "X search:" : "Web search:", rawOutput });
  };
  update({ sessionUpdate: "tool_call", toolCallId: "early", title: "Web search:", kind: "search", status: "in_progress", rawInput: { variant: "WebSearch", backend: true } });
  expect(r.activity("root:tool:early")).toMatchObject({ kind: "web", tool: "web_search" });
  expect(emit.items.get("root:tool:early")?.title).toBe("Web search");
  search("ws", "WebSearch", { action: { type: "search", query: "agent client protocol zed", sources: [{ type: "url", url: "https://zed.dev/acp" }, { type: "url", url: "https://github.com/agentclientprotocol/python-sdk" }] }, id: "ws", status: "completed" });
  search("open", "WebSearch", { action: { type: "open_page", url: "https://example.com/page" }, id: "open", status: "completed" });
  search("find", "WebSearch", { action: { type: "find_in_page", url: "https://zed.dev/acp", pattern: "session" }, id: "find", status: "completed" });
  search("x", "XSearch", { call_id: "xs", input: '{"query":"Rust Electron (GPU OR wgpu)","limit":"8","mode":"Latest"}', name: "x_keyword_search", id: "x" });
  expect(r.activity("root:tool:ws")).toMatchObject({ kind: "web", tool: "web_search", queries: ["agent client protocol zed"] });
  expect(emit.items.get("root:tool:ws")?.title).toBe("Web search: agent client protocol zed");
  expect(r.text("root:tool:ws")).toBe("https://zed.dev/acp\nhttps://github.com/agentclientprotocol/python-sdk");
  expect(JSON.parse(r.text("root:tool:ws", "input"))).toEqual({ type: "search", query: "agent client protocol zed" });
  expect(r.activity("root:tool:open")).toMatchObject({ kind: "web", urls: ["https://example.com/page"] });
  expect(r.activity("root:tool:find")).toMatchObject({ kind: "web", queries: ["session"], urls: ["https://zed.dev/acp"] });
  expect(r.activity("root:tool:x")).toMatchObject({ kind: "web", tool: "x_keyword_search", queries: ["Rust Electron (GPU OR wgpu)"] });
  expect(emit.items.get("root:tool:x")?.title).toBe("X search: Rust Electron (GPU OR wgpu)");
  expect(r.text("root:tool:x")).toBe("");
  expect(r.status("root:tool:ws")).toEqual(["completed"]);
});

it("shows a grep's matches, a folder's listing, a task's output and a stop as the tool said them", () => {
  const { emit, events, update } = setup();
  const r = rows(emit, events);
  const call = (id: string, name: string, kind: string, rawInput: object, final: object) => {
    update({ sessionUpdate: "tool_call", toolCallId: id, title: name, rawInput, _meta: { "x.ai/tool": { name, kind } } });
    update({ sessionUpdate: "tool_call_update", toolCallId: id, ...final });
  };
  call("grep", "grep", "search", { pattern: "hello", path: "/work" }, {
    kind: "search",
    status: "completed",
    content: said("found 2 matches"),
    rawOutput: { type: "GrepSearch", stdout: [60, 119], stderr: [], exit_code: 0, match_count: 2, file_matches: [{ path: "/work/a.txt", matches: [{ line_number: 1, content: "hello from a.txt" }] }, { path: "/work/b.txt", matches: [{ line_number: 7, content: "say hello" }] }] },
  });
  // No match is grep's exit 1: an answer, not a failure.
  call("none", "grep", "search", { pattern: "zzz" }, { kind: "search", status: "completed", content: said("found 0 matches"), rawOutput: { type: "GrepSearch", exit_code: 1, match_count: 0, file_matches: [] } });
  call("list", "list_dir", "list", { target_directory: "/work" }, { kind: "other", status: "completed", locations: [{ path: "/work" }], rawOutput: { type: "ListDir", Content: { content: "- /work/\n  - a.txt\n  - b.txt", absolute_root_path: "/work" } } });
  call("gone", "list_dir", "list", { target_directory: "nowhere" }, { kind: "other", status: "failed", rawOutput: { type: "ListDir", NotFound: "Error: nowhere does not exist." } });
  call("wait", "get_command_or_subagent_output", "background_task_action", { task_ids: ["t1"] }, { kind: "other", status: "completed", rawOutput: { type: "TaskOutput", Result: { task_id: "t1", command: "sleep 3; echo bg-done", status: "completed", exit_code: 0, output: "bg-done\n" } } });
  call("all", "get_command_or_subagent_output", "background_task_action", { task_ids: ["t1", "t2"] }, {
    kind: "other",
    status: "completed",
    rawOutput: { type: "TaskOutput", MultiResult: { mode: "wait_all", summary: "1/2 tasks completed (wait_all)", results: [{ task_id: "t1", command: "make", status: "completed", exit_code: 0, output: "ok\n" }, { task_id: "t2", command: "", status: "not_found", exit_code: null, output: "Task t2 not found." }] } },
  });
  call("kill", "kill_command_or_subagent", "background_task_action", { task_id: "t1" }, { kind: "other", status: "completed", rawOutput: { type: "KillTask", Result: { task_id: "t1", outcome: "killed", message: "Task was terminated successfully" } } });
  expect(r.text("root:tool:grep")).toBe("found 2 matches\n\n/work/a.txt\n1:hello from a.txt\n\n/work/b.txt\n7:say hello");
  expect(r.text("root:tool:none")).toBe("found 0 matches");
  expect(r.status("root:tool:none")).toEqual(["completed"]);
  expect(r.text("root:tool:list")).toBe("- /work/\n  - a.txt\n  - b.txt");
  expect(r.activity("root:tool:list")).toMatchObject({ kind: "file.read", files: [{ path: "/work" }] });
  expect(r.text("root:tool:gone")).toBe("Error: nowhere does not exist.");
  expect(r.status("root:tool:gone")).toEqual(["failed"]);
  expect(r.text("root:tool:wait")).toBe("sleep 3; echo bg-done · completed, exit 0\nbg-done");
  expect(r.text("root:tool:all")).toBe("1/2 tasks completed (wait_all)\n\nmake · completed, exit 0\nok\n\nt2 · not_found\nTask t2 not found.");
  expect(r.text("root:tool:kill")).toBe("Task was terminated successfully");
});

it("keeps one to-do list a turn, the turn's own: the call that wrote it is not a second row", () => {
  const { emit, events, update } = setup();
  const r = rows(emit, events);
  const write = (id: string, todos: { id: string; content: string; status: string }[], status = "completed") => {
    update({ sessionUpdate: "tool_call", toolCallId: id, title: "todo_write", rawInput: { todos, merge: false }, _meta: { "x.ai/tool": { name: "todo_write", kind: "plan" } } });
    update({ sessionUpdate: "tool_call_update", toolCallId: id, kind: "think", title: "Updating plan", rawInput: { variant: "TodoWrite", merge: false, todos } });
    const state = Object.fromEntries(todos.map((t) => [t.id, { content: t.content, priority: "medium", status: t.status }]));
    update({ sessionUpdate: "tool_call_update", toolCallId: id, status, rawOutput: status === "failed" ? { error: "tool_execution_failed", message: "bad todos" } : { type: "Todo", TodosUpdated: { summary_for_prompt: "", todos: Object.values(state), state: { todos: state } } } });
  };
  write("w1", [{ id: "1", content: "one", status: "pending" }, { id: "2", content: "two", status: "pending" }]);
  // Its own record stands until the plan is reported.
  expect(JSON.parse(r.text("root:plan", "plan"))).toEqual([{ step: "one", status: "pending" }, { step: "two", status: "pending" }]);
  update({ sessionUpdate: "plan", entries: [{ content: "one", priority: "medium", status: "pending" }, { content: "two", priority: "medium", status: "pending" }] });
  write("w2", [{ id: "1", content: "one", status: "completed" }, { id: "2", content: "two", status: "in_progress" }]);
  update({ sessionUpdate: "plan", entries: [{ content: "one", priority: "medium", status: "completed" }, { content: "two", priority: "medium", status: "in_progress" }] });
  const started = events.filter((e) => e.type === "item.start");
  expect(started).toHaveLength(1);
  expect(started[0]!.item.activity).toMatchObject({ kind: "plan", scope: "turn", planActionable: false });
  expect(JSON.parse(r.text("root:plan", "plan"))).toEqual([{ step: "one", status: "completed" }, { step: "two", status: "in_progress" }]);
  // A write that failed is a tool's failure, seen as one.
  write("w3", [{ id: "9", content: "nine", status: "pending" }], "failed");
  expect(r.activity("root:tool:w3")).toMatchObject({ kind: "tool" });
  expect(r.status("root:tool:w3")).toEqual(["failed"]);
  // The turn ends: the list ended with it, it was not cut short.
  emit.seal("completed");
  expect(r.status("root:plan")).toEqual(["completed"]);
});
