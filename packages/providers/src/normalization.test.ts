import { afterEach, expect, it } from "vitest";
import { Database } from "../../persistence/src/database";
import { Client } from "../../client/src/index";
import type {
  Conversation,
  Event,
  Item,
  Push,
  Transport,
} from "@cadrega/contracts";
import { TurnEmitter } from "./types";
import { CodexNormalizer } from "./codex-normalizer";
import { ClaudeNormalizer } from "./claude-normalizer";
const close: (() => void)[] = [];
afterEach(() => {
  for (const fn of close.splice(0)) fn();
});
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v));
async function harness(provider: "codex" | "claude" = "codex") {
  const db = new Database(":memory:"),
    events: Event[] = [];
  const conversation: Conversation = {
    id: "c",
    title: "Test",
    cwd: "/tmp",
    provider,
    model: "",
    state: "running",
    runId: "r",
    updatedAt: 1,
  };
  db.append([
    { type: "conversation", conversation },
    {
      type: "turn.started",
      conversationId: "c",
      turn: {
        id: "t",
        conversationId: "c",
        runId: "r",
        selection: { provider, model: "", effort: "", fast: false },
        effectiveModel: null,
        workspace: "/tmp",
        providerInstanceId: `${provider}:default`,
        sessionBindingId: null,
        sessionGeneration: null,
        status: "running",
        startedAt: 1,
        endedAt: null,
        native: {},
        checkpoint: null,
        legacy: false,
      },
    },
  ]);
  let listen = (_p: Push) => {};
  const transport: Transport = {
    request: async <T>() => db.page("c") as T,
    subscribe: (fn) => {
      listen = fn;
      return () => {};
    },
  };
  const client = new Client(transport, (fn) => fn());
  await client.select("c");
  const emit = new TurnEmitter({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider,
    cwd: "/tmp",
    model: "",
    text: "",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    approve: async () => ({ allow: false }),
    emit: (e) => {
      events.push(e);
      const saved = db.append([e]);
      listen({ type: "events", events: saved });
    },
  });
  const codex = new CodexNormalizer(emit);
  codex.setRoot("root");
  const claude = new ClaudeNormalizer(emit);
  const items = () => db.page("c").items;
  const replay = () => {
    const before = plain(items());
    const executions = plain(db.executions("c"));
    expect(
      plain(client.ids.get().map((id) => client.items.get(id)!.get())),
    ).toEqual(before);
    db.rebuild();
    expect(plain(items())).toEqual(before);
    expect(plain(db.executions("c"))).toEqual(executions);
    // Lanes page on their own: every item is in exactly one scope.
    const root = db.page("c", undefined, 1000, undefined, "root").items;
    expect(root.every((i) => !i.agent)).toBe(true);
    const lanes = new Set(
      before.filter((i) => i.agent).map((i) => i.agent!.id),
    );
    let laneItems = 0;
    for (const lane of lanes) {
      const page = db.page("c", undefined, 1000, undefined, lane).items;
      expect(page.every((i) => i.agent?.id === lane)).toBe(true);
      laneItems += page.length;
    }
    expect(root.length + laneItems).toBe(before.length);
  };
  close.push(() => {
    client.dispose();
    db.close();
  });
  return { db, emit, codex, claude, events, items, replay, client };
}
function codexItem(
  n: CodexNormalizer,
  id: string,
  type: string,
  fields: any = {},
  done = false,
  thread = "root",
) {
  n.accept({
    method: done ? "item/completed" : "item/started",
    params: {
      threadId: thread,
      turnId: "native-turn",
      item: { id, type, ...fields },
    },
  });
}
const partText = (i: Item, id: string) =>
  i.parts?.find((p) => p.id === id)?.text;

it("keeps Codex async questions in order through live updates and replay without opening an approval", async () => {
  const h = await harness();
  const title = "Preferisci la versione breve o estesa?";
  const choice = { title, options: ["Breve", "Estesa"] };
  const text = title + "\n- Breve\n- Estesa";
  // A complete message in a single frame, then one whose questions arrive at the end.
  codexItem(h.codex, "a", "agentMessage", { text, phase: "final_answer", delivery: "async", questions: [choice] }, true);
  codexItem(h.codex, "b", "agentMessage", { text: "" });
  codexItem(h.codex, "b", "agentMessage", {
    text: "Quale formato?\nAltre note?",
    delivery: "async",
    questions: [{ title: "Quale formato?", options: null }, { title: "Altre note?" }],
  }, true);
  codexItem(h.codex, "final", "agentMessage", { phase: "final_answer", text: "Fatto." }, true);
  expect(h.items()).toMatchObject([
    { kind: "assistant", status: "completed", text, responsePhase: "commentary", asyncQuestions: [choice] },
    { asyncQuestions: [{ title: "Quale formato?" }, { title: "Altre note?" }] },
    { responsePhase: "final", text: "Fatto." },
  ]);
  expect(h.items().every((i) => !i.questionnaire)).toBe(true);
  h.replay();
});

it("leaves plain questions, async notices and invalid or oversized sets as prose", async () => {
  const h = await harness();
  const text = "Preferisci la versione breve o estesa?\n- Breve\n- Estesa";
  const frames = [
    {},
    { questions: [{ title: text }] },
    { delivery: "async", questions: null },
    { delivery: "async", questions: [] },
    { delivery: "async", questions: [{ title: " " }] },
    { delivery: "async", questions: [{ title: text, options: [{ label: "Breve" }] }] },
    { delivery: "async", questions: [{ title: "🪑".repeat(9000) }] },
  ];
  frames.forEach((frame, i) => codexItem(h.codex, String(i), "agentMessage", { text, ...frame }, true));
  expect(h.items()).toHaveLength(frames.length);
  expect(h.items().every((i) => i.text === text && !i.asyncQuestions)).toBe(true);
  h.replay();
});

it("preserves both C2 single-file and T3 changes[] patchUpdated forms before completion, including final reordering and omitted diffs", async () => {
  const h = await harness();
  codexItem(h.codex, "patch", "fileChange", { changes: [] });
  h.codex.accept({
    method: "item/fileChange/patchUpdated",
    params: {
      threadId: "root",
      itemId: "patch",
      path: "a.ts",
      patch: "-old\n+new",
    },
  });
  expect(partText(h.items()[0]!, "diff-0")).toBe("-old\n+new");
  expect(h.items()[0]?.status).toBe("running");
  h.codex.accept({
    method: "item/fileChange/patchUpdated",
    params: {
      threadId: "root",
      itemId: "patch",
      changes: [
        { path: "b.ts", kind: { type: "add" }, diff: "+b" },
        { path: "a.ts", kind: { type: "update" }, diff: "-old\n+newer" },
      ],
    },
  });
  h.codex.accept({
    method: "item/fileChange/outputDelta",
    params: { threadId: "root", itemId: "patch", delta: "apply output" },
  });
  codexItem(
    h.codex,
    "patch",
    "fileChange",
    {
      changes: [
        { path: "b.ts", kind: { type: "add" } },
        { path: "a.ts", kind: { type: "update" }, diff: "-old\n+newer" },
      ],
    },
    true,
  );
  expect(
    h
      .items()[0]
      ?.parts?.filter((p) => p.kind === "diff")
      .map((p) => [p.label, p.text]),
  ).toEqual([
    ["a.ts", "-old\n+newer"],
    ["b.ts", "+b"],
  ]);
  expect(h.items()[0]?.text).toBe("apply output");
  h.replay();
});
it("ignores empty native goal resets when no goal was observed", async () => {
  const h = await harness();
  for (const notification of [
    { method: "thread/goal/cleared", params: { threadId: "root" } },
    { method: "thread/goal/updated", params: { threadId: "root", goal: null } },
    {
      method: "thread/goal/updated",
      params: { threadId: "root", goal: { status: "cleared" } },
    },
  ])
    h.codex.accept(notification);
  codexItem(
    h.codex,
    "answer",
    "agentMessage",
    { text: "Normal answer without goal mode" },
    true,
  );
  expect(h.items()).toHaveLength(1);
  expect(h.items()[0]?.kind).toBe("assistant");
  h.replay();
});
it("classifies fileRead and journals successive goal observations without grouping them as commands", async () => {
  const h = await harness();
  codexItem(
    h.codex,
    "read",
    "fileRead",
    { path: "README.md", text: "source" },
    true,
  );
  expect(h.items()[0]?.activity).toMatchObject({
    kind: "file.read",
    files: [{ path: "README.md" }],
  });
  const goal = {
    objective: "Verify parity",
    createdAt: 1,
    tokensUsed: 12,
    timeUsedSeconds: 5,
  };
  for (const status of ["active", "paused", "complete"])
    h.codex.accept({
      method: "thread/goal/updated",
      params: { threadId: "root", goal: { ...goal, status } },
    });
  expect(h.items()[1]?.activity).toMatchObject({
    kind: "goal",
    goalStatus: "complete",
  });
  expect(JSON.parse(partText(h.items()[1]!, "goal")!)).toMatchObject({
    objective: goal.objective,
    tokensUsed: 12,
  });
  h.codex.accept({
    method: "thread/goal/cleared",
    params: { threadId: "root" },
  });
  expect(h.items()[1]?.activity?.goalStatus).toBe("cleared");
  h.replay();
});
it("distinguishes actionable native plans from progress plans for both providers", async () => {
  const h = await harness();
  codexItem(h.codex, "plan", "plan", { text: "# Proposal\nImplement X" }, true);
  h.codex.accept({
    method: "turn/plan/updated",
    params: {
      threadId: "root",
      plan: [{ step: "Check", status: "completed" }],
    },
  });
  expect(h.items().map((i) => i.activity?.planActionable)).toEqual([
    true,
    false,
  ]);
  h.replay();
  const c = await harness("claude");
  c.claude.accept({
    type: "assistant",
    uuid: "proposal",
    message: {
      id: "m",
      content: [
        {
          type: "tool_use",
          id: "p",
          name: "ExitPlanMode",
          input: { plan: "# Native proposal" },
        },
        {
          type: "tool_use",
          id: "todo",
          name: "TodoWrite",
          input: { todos: [{ content: "check", status: "pending" }] },
        },
      ],
    },
  });
  expect(c.items().map((i) => i.activity?.planActionable)).toEqual([
    true,
    false,
  ]);
  expect(partText(c.items()[0]!, "plan")).toBe("# Native proposal");
  c.replay();
});
it("waits for a child's outstanding tool result before publishing its terminal state", async () => {
  const h = await harness();
  codexItem(
    h.codex,
    "spawn",
    "collabAgentToolCall",
    { tool: "spawnAgent", receiverThreadIds: ["child"] },
    true,
  );
  codexItem(
    h.codex,
    "cmd",
    "commandExecution",
    { command: "echo late" },
    false,
    "child",
  );
  h.codex.accept({
    method: "turn/completed",
    params: {
      threadId: "child",
      turn: { id: "native-turn", status: "completed" },
    },
  });
  expect(h.items().find((i) => i.native?.itemId === "cmd")?.status).toBe(
    "running",
  );
  expect(h.codex.hasActiveChildren).toBe(true);
  codexItem(
    h.codex,
    "cmd",
    "commandExecution",
    {
      command: "echo late",
      aggregatedOutput: "LATE RESULT",
      status: "completed",
    },
    true,
    "child",
  );
  expect(h.items().find((i) => i.native?.itemId === "cmd")?.text).toBe(
    "LATE RESULT",
  );
  expect(
    h.items().find((i) => i.native?.itemId === "spawn")?.activity?.agentStatus,
  ).toBe("completed");
  expect(h.codex.hasActiveChildren).toBe(false);
  h.replay();
});
it("reconciles final output without concatenation, preserves parallel order and exact equal deltas", async () => {
  const h = await harness();
  codexItem(h.codex, "a", "commandExecution", {
    command: "printf a",
    cwd: "/tmp",
  });
  codexItem(h.codex, "b", "commandExecution", { command: "printf b" });
  for (const delta of ["same", "same", "🪑"])
    h.codex.accept({
      method: "item/commandExecution/outputDelta",
      params: { threadId: "root", itemId: "a", turnId: "native-turn", delta },
    });
  expect(h.items()[0]?.text).toBe("samesame🪑");
  codexItem(
    h.codex,
    "b",
    "commandExecution",
    { aggregatedOutput: "second" },
    true,
  );
  codexItem(
    h.codex,
    "a",
    "commandExecution",
    { aggregatedOutput: "corrected 🪑", exitCode: 2, status: "failed" },
    true,
  );
  const [a, b] = h.items();
  expect(a?.text).toBe("corrected 🪑");
  expect(b?.text).toBe("second");
  expect(partText(a!, "input")).toBe("printf a");
  expect(a?.activity).toMatchObject({ exitCode: 2, cwd: "/tmp" });
  h.codex.accept({
    method: "item/commandExecution/outputDelta",
    params: { threadId: "root", itemId: "a", delta: "LATE" },
  });
  h.replay();
  expect(h.db.history("c", "search", "samesame")).toEqual([]);
  expect(h.db.history("c", "search", "corrected")).toHaveLength(1);
});
it("keeps MCP input, latest progress and final result in separate revisions", async () => {
  const h = await harness();
  codexItem(h.codex, "m", "mcpToolCall", {
    server: "docs",
    tool: "lookup",
    arguments: { q: "sqlite" },
  });
  for (const message of ["Connecting", "Reading"])
    h.codex.accept({
      method: "item/mcpToolCall/progress",
      params: { threadId: "root", itemId: "m", message },
    });
  codexItem(
    h.codex,
    "m",
    "mcpToolCall",
    {
      server: "docs",
      tool: "lookup",
      result: { content: [{ type: "text", text: "found" }] },
    },
    true,
  );
  const item = h.items()[0]!;
  expect(partText(item, "input")).toContain("sqlite");
  expect(partText(item, "progress")).toBe("Reading");
  expect(item.text).toContain("found");
  expect(item.text).not.toContain("sqlite");
  h.replay();
});
it("reconciles Claude final text after block stop, deduplicating UUID replay only", async () => {
  const h = await harness("claude"),
    stream = (event: any, uuid?: string) =>
      h.claude.accept({ type: "stream_event", uuid, event });
  stream({ type: "message_start", message: { id: "m" } });
  stream({
    type: "content_block_start",
    index: 0,
    content_block: { type: "text", text: "" },
  });
  stream(
    { type: "content_block_delta", index: 0, delta: { text: "equal" } },
    "one",
  );
  stream(
    { type: "content_block_delta", index: 0, delta: { text: "equal" } },
    "two",
  );
  stream(
    { type: "content_block_delta", index: 0, delta: { text: "equal" } },
    "two",
  );
  expect(h.items()[0]?.text).toBe("equalequal");
  stream({ type: "content_block_stop", index: 0 });
  h.claude.accept({
    type: "assistant",
    uuid: "assistant-uuid",
    message: { id: "m", content: [{ type: "text", text: "Revised 🪑" }] },
  });
  h.claude.accept({ type: "result", subtype: "success", uuid: "result-uuid" });
  stream({ type: "content_block_delta", index: 0, delta: { text: "late" } });
  expect(h.items()).toHaveLength(1);
  expect(h.items()[0]?.text).toBe("Revised 🪑");
  expect(h.items()[0]?.native?.assistantMessageId).toBe("assistant-uuid");
  h.replay();
});
it("hydrates a result-before-start tool without reopening it or mixing input and output", async () => {
  const h = await harness("claude");
  h.claude.accept({
    type: "user",
    uuid: "result",
    message: {
      content: [
        { type: "tool_result", tool_use_id: "read", content: "file contents" },
      ],
    },
  });
  h.claude.accept({
    type: "assistant",
    uuid: "use",
    message: {
      id: "m",
      content: [
        {
          type: "tool_use",
          id: "read",
          name: "Read",
          input: { file_path: "/tmp/a.ts" },
        },
      ],
    },
  });
  h.claude.accept({
    type: "tool_progress",
    uuid: "late",
    tool_use_id: "read",
    tool_name: "Read",
    elapsed_time_seconds: 4,
  });
  const item = h.items()[0]!;
  expect(h.items()).toHaveLength(1);
  expect(item.status).toBe("completed");
  expect(item.text).toBe("file contents");
  expect(item.activity).toMatchObject({
    kind: "file.read",
    files: [{ path: "/tmp/a.ts" }],
  });
  expect(partText(item, "input")).toContain("a.ts");
  h.replay();
  expect(h.db.history("c", "search", "file_path")).toHaveLength(1);
});
it("keeps Claude nested lanes and waits for task_notification instead of task_updated", async () => {
  const h = await harness("claude");
  h.claude.accept({
    type: "assistant",
    uuid: "spawn",
    message: {
      id: "m",
      content: [
        {
          type: "tool_use",
          id: "agent",
          name: "Agent",
          input: { prompt: "inspect" },
        },
      ],
    },
  });
  h.claude.accept({
    type: "system",
    subtype: "task_started",
    uuid: "started",
    task_id: "task",
    tool_use_id: "agent",
    description: "Inspect",
  });
  h.claude.accept({
    type: "user",
    uuid: "background",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: "agent",
          content: "running in background",
        },
      ],
    },
  });
  h.claude.accept({
    type: "assistant",
    uuid: "child",
    parent_tool_use_id: "agent",
    message: {
      id: "child",
      content: [
        {
          type: "tool_use",
          id: "nested",
          name: "Agent",
          input: { prompt: "read" },
        },
      ],
    },
  });
  h.claude.accept({
    type: "assistant",
    uuid: "nested",
    parent_tool_use_id: "nested",
    message: {
      id: "nested",
      content: [{ type: "text", text: "Nested answer" }],
    },
  });
  h.claude.accept({
    type: "system",
    subtype: "task_updated",
    uuid: "updated",
    task_id: "task",
    patch: { status: "completed" },
  });
  expect(h.items()[0]?.status).toBe("running");
  h.claude.accept({
    type: "system",
    subtype: "task_notification",
    uuid: "terminal",
    task_id: "task",
    status: "completed",
    summary: "Inspected",
  });
  const rows = h.items();
  expect(rows[0]?.activity?.resolution).toBe("provider");
  expect(rows[1]?.agent?.id).toBe(rows[0]?.id);
  expect(rows[2]?.agent?.parentAgentId).toBe(rows[0]?.id);
  expect(rows[2]?.parentItemId).toBe(rows[1]?.id);
  h.emit.seal("completed");
  expect(h.items()[1]?.activity?.agentStatus).toBe("unobserved");
  h.replay();
});
it("routes early Codex child output to its spawn lane and seals that child independently", async () => {
  const h = await harness();
  codexItem(
    h.codex,
    "child-text",
    "agentMessage",
    { text: "Child" },
    false,
    "child-thread",
  );
  codexItem(
    h.codex,
    "spawn",
    "collabAgentToolCall",
    {
      tool: "spawnAgent",
      receiverThreadIds: ["child-thread"],
      prompt: "Inspect",
    },
    true,
  );
  expect(h.items()[0]?.status).toBe("running");
  expect(h.items()[1]?.parentItemId).toBe(h.items()[0]?.id);
  codexItem(
    h.codex,
    "child-text",
    "agentMessage",
    { text: "Child answer" },
    true,
    "child-thread",
  );
  h.codex.accept({
    method: "turn/completed",
    params: {
      threadId: "child-thread",
      turn: { id: "native-turn", status: "completed" },
    },
  });
  h.codex.accept({
    method: "item/agentMessage/delta",
    params: { threadId: "child-thread", itemId: "late", delta: "late" },
  });
  codexItem(
    h.codex,
    "root-text",
    "agentMessage",
    { text: "Root answer" },
    true,
  );
  expect(h.items()).toHaveLength(4);
  expect(h.items()[0]?.activity?.agentStatus).toBe("completed");
  expect(h.items()[1]?.agent?.nativeThreadId).toBe("child-thread");
  // The end of the child's work is an event in the root thread, after its output.
  expect(h.items()[2]).toMatchObject({
    kind: "tool",
    title: h.items()[0]!.title,
    status: "completed",
    activity: {
      collaboration: {
        operation: "finished",
        receiverThreadIds: ["child-thread"],
      },
      agentId: h.items()[0]!.id,
      agentStatus: "completed",
    },
  });
  expect(h.items()[2]?.agent).toBeUndefined();
  expect(h.items()[3]?.agent).toBeUndefined();
  h.replay();
});
it("updates one plan in place and preserves file diffs and reasoning channels", async () => {
  const h = await harness();
  for (const status of ["pending", "completed"])
    h.codex.accept({
      method: "turn/plan/updated",
      params: {
        threadId: "root",
        turnId: "turn",
        plan: [{ step: "Read", status }],
      },
    });
  codexItem(
    h.codex,
    "files",
    "fileChange",
    {
      changes: [
        { path: "a.ts", kind: { type: "update" }, diff: "-old\n+new" },
        { path: "b.ts", kind: { type: "add" }, diff: "+second" },
      ],
    },
    true,
  );
  h.codex.accept({
    method: "item/reasoning/summaryTextDelta",
    params: { threadId: "root", itemId: "r", summaryIndex: 0, delta: "Short" },
  });
  h.codex.accept({
    method: "item/reasoning/textDelta",
    params: {
      threadId: "root",
      itemId: "r",
      contentIndex: 0,
      delta: "Detailed",
    },
  });
  codexItem(
    h.codex,
    "r",
    "reasoning",
    { summary: ["Short"], content: ["Detailed"] },
    true,
  );
  h.emit.seal("completed");
  const rows = h.items();
  expect(rows).toHaveLength(3);
  expect(partText(rows[0]!, "plan")).toContain("completed");
  expect(rows[1]?.parts?.map((p) => p.label)).toEqual(["a.ts", "b.ts"]);
  expect(rows[2]?.parts?.map((p) => p.kind)).toEqual(["summary", "reasoning"]);
  h.replay();
});
it("bounds visible parts together, reads exact Unicode originals and rejects stale revisions atomically", async () => {
  const h = await harness();
  h.emit.start("large", "tool", "Large");
  const source = "🪑".repeat(20000) + "end";
  h.emit.snapshot(
    "large",
    { id: "input", kind: "input", format: "text" },
    "i".repeat(24000),
  );
  h.emit.delta("large", source);
  const item = h.items()[0]!;
  expect(
    item.parts!.reduce((sum, p) => sum + Array.from(p.text).length, 0),
  ).toBeLessThanOrEqual(32768);
  const first = h.db.history(
    "c",
    "show",
    "",
    item.id,
    0,
    10,
    0,
    undefined,
    "body",
  ) as any;
  const second = h.db.history(
    "c",
    "show",
    "",
    item.id,
    first.nextOffset,
    10,
    0,
    undefined,
    "body",
  ) as any;
  expect(first.text + second.text).toBe(source);
  const old = plain(h.items());
  const event = h.events.find(
    (e): e is Extract<Event, { type: "item.part" }> => e.type === "item.part",
  )!;
  expect(() => h.db.append([{ ...event, text: "bad" }])).toThrow("revision");
  expect(plain(h.items())).toEqual(old);
  h.emit.complete("large");
  h.replay();
});
it("keeps a terminal emitter closed and releases full buffers", async () => {
  const h = await harness();
  h.emit.start("t", "tool", "Tool");
  h.emit.delta("t", "partial");
  h.emit.seal("interrupted");
  const count = h.events.length;
  h.emit.delta("t", "late");
  h.emit.final("t", "replacement");
  h.emit.start("new", "tool", "Late tool");
  expect(h.events).toHaveLength(count);
  expect(h.emit.items.get("t")?.text).toBe("");
  expect(h.items()[0]?.status).toBe("interrupted");
  h.replay();
});

it("corrects partial input even when its authoritative tool-use arrives after the result", async () => {
  const h = await harness("claude");
  for (const event of [
    { type: "message_start", message: { id: "m" } },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "t", name: "Bash" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { partial_json: '{"command":"p' },
    },
  ])
    h.claude.accept({ type: "stream_event", event });
  h.claude.accept({
    type: "user",
    message: {
      content: [{ type: "tool_result", tool_use_id: "t", content: "/tmp" }],
    },
  });
  h.claude.accept({
    type: "assistant",
    uuid: "final",
    message: {
      id: "m",
      content: [
        { type: "tool_use", id: "t", name: "Bash", input: { command: "pwd" } },
      ],
    },
  });
  expect(JSON.parse(partText(h.items()[0]!, "input")!)).toEqual({
    command: "pwd",
  });
  h.replay();
});
it("preserves a Unicode code point split across native deltas", async () => {
  const h = await harness();
  h.emit.start("emoji", "assistant", "");
  h.emit.delta("emoji", "a\ud83e");
  h.emit.delta("emoji", "\ude91b");
  h.emit.complete("emoji");
  expect(h.items()[0]?.text).toBe("a🪑b");
  expect(h.items()[0]?.length).toBe(3);
  h.replay();
});
it("recovers open parts, pending approval and orphaned agents without inventing success", async () => {
  const h = await harness();
  h.emit.start(
    "agent",
    "tool",
    "Agent",
    "",
    {},
    { activity: { kind: "agent", agentStatus: "running" } },
  );
  h.emit.delta("agent", "partial result");
  h.emit.start(
    "approval",
    "tool",
    "Permission",
    "",
    {},
    { activity: { kind: "approval", decision: "pending" } },
  );
  h.db.recover();
  const first = plain(h.items());
  h.db.recover();
  expect(plain(h.items())).toEqual(first);
  expect(first[0]?.activity?.agentStatus).toBe("unobserved");
  expect(first[1]?.activity?.decision).toBe("interrupted");
  expect(first.every((i) => i.status === "interrupted")).toBe(true);
  expect(h.db.history("c", "search", "partial result")).toHaveLength(1);
  h.db.rebuild();
  expect(plain(h.items())).toEqual(first);
});

it("records a Claude resumed activation without reopening its previous activity", async () => {
  const h = await harness("claude");
  h.claude.accept({
    type: "system",
    subtype: "task_started",
    task_id: "t",
    tool_use_id: "a",
    uuid: "start",
  });
  h.claude.accept({
    type: "system",
    subtype: "task_notification",
    task_id: "t",
    tool_use_id: "a",
    uuid: "end",
    status: "completed",
    summary: "First result",
  });
  const original = h.items()[0]!;
  h.claude.accept({
    type: "system",
    subtype: "task_started",
    task_id: "t",
    tool_use_id: "a",
    uuid: "resume",
    prompt: "Continue",
  });
  h.claude.accept({
    type: "assistant",
    parent_tool_use_id: "a",
    uuid: "new-message",
    message: { id: "m", content: [{ type: "text", text: "Continued" }] },
  });
  h.claude.accept({
    type: "system",
    subtype: "task_progress",
    task_id: "t",
    tool_use_id: "a",
    uuid: "progress",
    summary: "Checking",
  });
  h.claude.accept({
    type: "system",
    subtype: "task_notification",
    task_id: "t",
    tool_use_id: "a",
    uuid: "end2",
    status: "completed",
    summary: "Second result",
  });
  const finished = h
    .items()
    .filter((i) => i.activity?.collaboration?.operation === "finished");
  // One finish event per task_notification, both pointing at the same execution.
  expect(finished.map((i) => [i.activity?.agentId, i.status])).toEqual([
    [original.id, "completed"],
    [original.id, "completed"],
  ]);
  const rows = h
    .items()
    .filter((i) => i.activity?.collaboration?.operation !== "finished");
  expect(rows).toHaveLength(3);
  expect(rows[0]?.text).toBe(original.text);
  expect(rows[1]?.activity?.agentId).toBe(original.id);
  expect(partText(rows[1]!, "summary")).toBe("Second result");
  expect(rows[2]?.agent).toMatchObject({
    id: original.id,
    activationId: rows[1]?.id,
  });
  h.replay();
});
it("records a Codex resumed activation and rejects late frames from the previous native turn", async () => {
  const h = await harness();
  codexItem(
    h.codex,
    "spawn",
    "collabAgentToolCall",
    { tool: "spawnAgent", receiverThreadIds: ["child"] },
    true,
  );
  h.codex.accept({
    method: "turn/started",
    params: { threadId: "child", turn: { id: "old" } },
  });
  h.codex.accept({
    method: "turn/completed",
    params: { threadId: "child", turn: { id: "old", status: "completed" } },
  });
  const original = h.items()[0]!;
  codexItem(
    h.codex,
    "resume",
    "collabAgentToolCall",
    { tool: "resumeAgent", receiverThreadIds: ["child"] },
    true,
  );
  h.codex.accept({
    method: "item/agentMessage/delta",
    params: {
      threadId: "child",
      turnId: "old",
      itemId: "stale",
      delta: "late",
    },
  });
  h.codex.accept({
    method: "turn/started",
    params: { threadId: "child", turn: { id: "new" } },
  });
  h.codex.accept({
    method: "item/completed",
    params: {
      threadId: "child",
      turnId: "new",
      item: { id: "answer", type: "agentMessage", text: "New activation" },
    },
  });
  h.codex.accept({
    method: "turn/completed",
    params: { threadId: "child", turn: { id: "new", status: "completed" } },
  });
  const finished = h
    .items()
    .filter((i) => i.activity?.collaboration?.operation === "finished");
  expect(finished.map((i) => i.activity?.agentId)).toEqual([
    original.id,
    original.id,
  ]);
  const rows = h
    .items()
    .filter((i) => i.activity?.collaboration?.operation !== "finished");
  expect(rows).toHaveLength(3);
  expect(rows[0]?.status).toBe("completed");
  expect(rows[2]?.agent).toMatchObject({
    id: original.id,
    activationId: rows[1]?.id,
  });
  h.replay();
});
it("retains a late tool-use summary without reopening output", async () => {
  const h = await harness("claude");
  h.claude.accept({
    type: "user",
    message: {
      content: [{ type: "tool_result", tool_use_id: "t", content: "done" }],
    },
  });
  h.claude.accept({
    type: "tool_use_summary",
    uuid: "summary",
    preceding_tool_use_ids: ["t"],
    summary: "Read two files",
  });
  expect(partText(h.items()[0]!, "summary")).toBe("Read two files");
  expect(h.items()[0]?.text).toBe("done");
  expect(h.items()[0]?.status).toBe("completed");
  h.replay();
});

it("retains buffered content from multiple agents when their spawn notifications arrive separately", async () => {
  const h = await harness();
  for (const id of ["a", "b"])
    codexItem(
      h.codex,
      "answer",
      "agentMessage",
      { text: `answer ${id}` },
      true,
      id,
    );
  for (const id of ["a", "b"])
    codexItem(
      h.codex,
      `spawn-${id}`,
      "collabAgentToolCall",
      { tool: "spawnAgent", receiverThreadIds: [id] },
      true,
    );
  expect(
    h
      .items()
      .filter((i) => i.kind === "assistant")
      .map((i) => i.text),
  ).toEqual(["answer a", "answer b"]);
  h.emit.seal("completed");
  h.replay();
});
it("settles turn-wide diff projections at the root barrier without treating missing tool results as success", async () => {
  const h = await harness();
  h.codex.accept({
    method: "turn/diff/updated",
    params: { threadId: "root", diff: "-old\n+new" },
  });
  codexItem(h.codex, "unfinished", "commandExecution", { command: "pwd" });
  h.emit.seal("completed");
  expect(h.items()[0]?.status).toBe("completed");
  expect(h.items()[1]?.status).toBe("interrupted");
  h.replay();
});
it("keeps a background Bash task classified as a command until its native completion", async () => {
  const h = await harness("claude");
  h.claude.accept({
    type: "assistant",
    message: {
      id: "m",
      content: [
        {
          type: "tool_use",
          id: "bash",
          name: "Bash",
          input: { command: "sleep 1" },
        },
      ],
    },
  });
  h.claude.accept({
    type: "system",
    subtype: "task_started",
    task_id: "bg",
    tool_use_id: "bash",
    task_type: "local_bash",
  });
  h.claude.accept({
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: "bash",
          content: "Running in background",
        },
      ],
    },
  });
  expect(h.items()[0]?.status).toBe("running");
  expect(h.items()[0]?.activity?.kind).toBe("command");
  h.claude.accept({
    type: "system",
    subtype: "task_notification",
    task_id: "bg",
    status: "completed",
    summary: "Command finished",
  });
  expect(h.items()[0]?.status).toBe("completed");
  expect(partText(h.items()[0]!, "summary")).toBe("Command finished");
  expect(h.items()[0]?.text).toBe("Running in background");
  h.replay();
});

it("reads an orphaned Claude shell task by its id, not as an agent", async () => {
  const h = await harness("claude");
  h.claude.accept({
    type: "system",
    subtype: "task_notification",
    task_id: "bes1n3rer",
    status: "stopped",
    summary: "Background shell command didn't finish before the previous session ended",
  });
  h.claude.accept({
    type: "system",
    subtype: "task_notification",
    task_id: "ab2fd59c6f88dd19c",
    status: "stopped",
    summary: "Orphaned",
  });
  const [shell, agent] = h.items();
  expect(shell?.activity).toMatchObject({ kind: "command", background: true, taskId: "bes1n3rer" });
  expect(shell?.title).toBe("Background command");
  expect(agent?.activity?.kind).toBe("agent");
  expect(agent?.title).toBe("Agent");
  h.replay();
});

it("keeps repeated and nested compactions distinct without reopening settled activities", async () => {
  const h = await harness("claude");
  const compact = (subtype: string, parent?: string, tokens?: number) =>
    h.claude.accept({
      type: "system",
      subtype,
      status: "compacting",
      parent_tool_use_id: parent,
      ...(tokens === undefined
        ? {}
        : { compact_metadata: { pre_tokens: tokens } }),
    });
  compact("status");
  compact("status", "child");
  compact("compact_boundary", undefined, 100);
  const first = plain(h.items()[0]);
  compact("status");
  compact("compact_boundary", "child", 200);
  compact("compact_boundary", undefined, 300);
  const items = h.items().filter((i) => i.activity?.kind === "compaction");
  expect(items).toHaveLength(3);
  expect(items[0]).toEqual(first);
  expect(items[1]?.agent).toBeDefined();
  expect(items[2]?.agent).toBeUndefined();
  expect(items.every((i) => i.status === "completed")).toBe(true);
  expect(
    items.map((i) => JSON.parse(partText(i, "details")!).pre_tokens),
  ).toEqual([100, 200, 300]);
  h.emit.seal("completed");
  h.replay();
});

it("keeps per-operation, per-file Codex counts through patch replacement, omitted final patches and bounded previews", async () => {
  const h = await harness();
  codexItem(h.codex, "patch-counts", "fileChange", {
    changes: [
      {
        path: "a.ts",
        diff: "--- a/a.ts\n+++ b/a.ts\n@@ -1 +1,2 @@\n-old\n+new\n+++ content, not a header",
      },
      { path: "b.bin", diff: "Binary files a/b.bin and b/b.bin differ" },
    ],
  });
  expect(h.items()[0]?.activity?.files).toMatchObject([
    { path: "a.ts", diff: { additions: 2, deletions: 1 } },
    { path: "b.bin", diff: null },
  ]);
  h.codex.accept({
    method: "item/fileChange/patchUpdated",
    params: {
      threadId: "root",
      itemId: "patch-counts",
      path: "a.ts",
      patch: "@@ -1 +1 @@\n-old\n+new",
    },
  });
  codexItem(
    h.codex,
    "patch-counts",
    "fileChange",
    { changes: [{ path: "b.bin" }, { path: "a.ts" }] },
    true,
  );
  expect(
    h.items()[0]?.activity?.files?.find((f) => f.path === "a.ts")?.diff,
  ).toEqual({ additions: 1, deletions: 1 });
  const large = Array.from({ length: 2000 }, () => "+" + "x".repeat(30)).join(
    "\n",
  );
  codexItem(
    h.codex,
    "large",
    "fileChange",
    { changes: [{ path: "large.ts", diff: large }] },
    true,
  );
  expect(
    h.items().find((i) => i.activity?.files?.[0]?.path === "large.ts")?.activity
      ?.files?.[0]?.diff,
  ).toEqual({ additions: 2000, deletions: 0 });
  h.replay();
});

it("uses Claude's successful result hunks for every replacement and never mistakes proposed input or repository totals for an edit diff", async () => {
  const h = await harness("claude");
  const start = (id: string, name: string, input: unknown) =>
    h.claude.accept({
      type: "assistant",
      uuid: `a-${id}`,
      message: { id, content: [{ type: "tool_use", id, name, input }] },
    });
  const end = (id: string, result: unknown, error = false) =>
    h.claude.accept({
      type: "user",
      uuid: `r-${id}`,
      tool_use_result: result,
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: id,
            is_error: error,
            content: "done",
          },
        ],
      },
    });
  start("edit", "Edit", {
    file_path: "repeat.ts",
    old_string: "old",
    new_string: "new",
    replace_all: true,
  });
  expect(h.items()[0]?.activity?.files?.[0]?.diff).toBeUndefined();
  end("edit", {
    filePath: "repeat.ts",
    structuredPatch: [
      {
        oldStart: 1,
        oldLines: 3,
        newStart: 1,
        newLines: 3,
        lines: ["-old", "+new", " context", "-old", "+new"],
      },
    ],
    gitDiff: { additions: 80, deletions: 60 },
  });
  expect(h.items()[0]?.activity?.files?.[0]?.diff).toEqual({
    additions: 2,
    deletions: 2,
  });
  expect(partText(h.items()[0]!, "file-diff")).toContain("@@ -1,3 +1,3 @@");
  start("create", "Write", { file_path: "new.ts", content: "one\ntwo\n" });
  end("create", {
    type: "create",
    filePath: "new.ts",
    originalFile: null,
    content: "one\ntwo\n",
    structuredPatch: [],
  });
  expect(h.items()[1]?.activity?.files?.[0]?.diff).toEqual({
    additions: 2,
    deletions: 0,
  });
  start("failed", "Edit", {
    file_path: "repeat.ts",
    old_string: "new",
    new_string: "nope",
  });
  end(
    "failed",
    { filePath: "repeat.ts", structuredPatch: [{ lines: ["-new", "+nope"] }] },
    true,
  );
  expect(h.items()[2]?.activity?.files?.[0]?.diff).toBeUndefined();
  h.replay();
});

it("closes Claude blocks at content_block_stop and reconciles per-block snapshots by type and stream order", async () => {
  const h = await harness("claude"),
    stream = (event: any, uuid?: string) =>
      h.claude.accept({ type: "stream_event", uuid, event });
  stream({ type: "message_start", message: { id: "m" } });
  stream({
    type: "content_block_start",
    index: 0,
    content_block: { type: "thinking", thinking: "" },
  });
  stream({
    type: "content_block_delta",
    index: 0,
    delta: { thinking: "Let me " },
  });
  stream({
    type: "content_block_delta",
    index: 0,
    delta: { thinking: "see." },
  });
  stream({
    type: "content_block_delta",
    index: 0,
    delta: { signature: "sig" },
  });
  stream({ type: "content_block_stop", index: 0 });
  expect(h.items()[0]?.status).toBe("completed");
  // The CLI snapshots each finished block alone, under the same message id.
  h.claude.accept({
    type: "assistant",
    uuid: "a1",
    message: {
      id: "m",
      content: [
        { type: "thinking", thinking: "Let me see.", signature: "sig" },
      ],
    },
  });
  stream({
    type: "content_block_start",
    index: 1,
    content_block: { type: "text", text: "" },
  });
  stream({ type: "content_block_delta", index: 1, delta: { text: "Answer " } });
  expect(h.items()).toHaveLength(2);
  expect(h.items()[1]?.status).toBe("running");
  stream({ type: "content_block_delta", index: 1, delta: { text: "here" } });
  stream({ type: "content_block_stop", index: 1 });
  h.claude.accept({
    type: "assistant",
    uuid: "a2",
    message: { id: "m", content: [{ type: "text", text: "Answer here" }] },
  });
  stream({
    type: "content_block_start",
    index: 2,
    content_block: { type: "tool_use", id: "t1", name: "Bash", input: {} },
  });
  stream({
    type: "content_block_delta",
    index: 2,
    delta: { partial_json: '{"command":"ls"}' },
  });
  stream({ type: "content_block_stop", index: 2 });
  h.claude.accept({
    type: "assistant",
    uuid: "a3",
    message: {
      id: "m",
      content: [
        { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } },
      ],
    },
  });
  stream({ type: "message_delta", delta: { stop_reason: "tool_use" } });
  stream({ type: "message_stop" });
  const items = h.items();
  expect(
    items.map((i) => [
      i.kind,
      i.status,
      i.native?.itemId,
      i.native?.assistantMessageId,
    ]),
  ).toEqual([
    ["reasoning", "completed", "0", "a1"],
    ["assistant", "completed", "1", "a2"],
    ["tool", "running", "t1", "a3"],
  ]);
  expect(partText(items[0]!, "body")).toBe("Let me see.");
  expect(items[1]?.text).toBe("Answer here");
  // Equal snapshots rewrite nothing: one revision per streamed block.
  expect(
    h.events.filter(
      (e) =>
        e.type === "item.part" &&
        e.itemId === items[1]!.id &&
        e.operation === "replace",
    ),
  ).toHaveLength(0);
  expect(
    h.events.filter(
      (e) => e.type === "item.complete" && e.itemId === items[1]!.id,
    ),
  ).toHaveLength(1);
  h.claude.accept({
    type: "user",
    uuid: "u1",
    message: {
      content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }],
    },
  });
  expect(h.items()[2]?.status).toBe("completed");
  h.replay();
});

it("does not write a later per-block snapshot into a block that is still open", async () => {
  const h = await harness("claude"),
    stream = (event: any) => h.claude.accept({ type: "stream_event", event });
  stream({ type: "message_start", message: { id: "m" } });
  stream({
    type: "content_block_start",
    index: 0,
    content_block: { type: "thinking", thinking: "" },
  });
  stream({ type: "content_block_delta", index: 0, delta: { thinking: "Hmm" } });
  // Its stop frame never arrives; the answer block streams and closes.
  stream({
    type: "content_block_start",
    index: 1,
    content_block: { type: "text", text: "" },
  });
  stream({ type: "content_block_delta", index: 1, delta: { text: "Done" } });
  stream({ type: "content_block_stop", index: 1 });
  h.claude.accept({
    type: "assistant",
    uuid: "a1",
    message: { id: "m", content: [{ type: "thinking", thinking: "Hmm" }] },
  });
  h.claude.accept({
    type: "assistant",
    uuid: "a2",
    message: { id: "m", content: [{ type: "text", text: "Done" }] },
  });
  const items = h.items();
  expect(items).toHaveLength(2);
  expect([
    items[0]!.kind,
    partText(items[0]!, "body"),
    items[0]!.status,
  ]).toEqual(["reasoning", "Hmm", "completed"]);
  expect([items[1]!.kind, items[1]!.text, items[1]!.status]).toEqual([
    "assistant",
    "Done",
    "completed",
  ]);
  h.replay();
});

it("revises a closed block once from its authoritative snapshot and keeps agent scopes apart", async () => {
  const h = await harness("claude"),
    stream = (event: any, parent: string | null = null, uuid?: string) =>
      h.claude.accept({
        type: "stream_event",
        uuid,
        parent_tool_use_id: parent,
        event,
      });
  for (const [parent, id] of [
    ["A", "ma"],
    ["B", "mb"],
  ] as const) {
    stream({ type: "message_start", message: { id } }, parent);
    stream(
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "thinking", thinking: "" },
      },
      parent,
    );
    stream(
      {
        type: "content_block_delta",
        index: 0,
        delta: { thinking: `thought ${parent}` },
      },
      parent,
    );
    stream(
      {
        type: "content_block_start",
        index: 1,
        content_block: { type: "text", text: "" },
      },
      parent,
    );
    stream(
      {
        type: "content_block_delta",
        index: 1,
        delta: { text: `draft ${parent}` },
      },
      parent,
    );
  }
  // A's blocks close; B keeps streaming and is untouched by A's stops.
  stream({ type: "content_block_stop", index: 0 }, "A");
  stream({ type: "content_block_stop", index: 1 }, "A");
  stream({ type: "message_stop" }, "A");
  const byScope = (parent: string) =>
    h
      .items()
      .filter(
        (i) =>
          i.parentItemId ===
          h.items().find((p) => p.native?.itemId === parent)?.id,
      );
  expect(byScope("A").map((i) => i.status)).toEqual(["completed", "completed"]);
  expect(byScope("B").map((i) => i.status)).toEqual(["running", "running"]);
  h.claude.accept({
    type: "assistant",
    uuid: "a-text",
    parent_tool_use_id: "A",
    message: { id: "ma", content: [{ type: "text", text: "final A" }] },
  });
  h.claude.accept({
    type: "assistant",
    uuid: "a-text-again",
    parent_tool_use_id: "A",
    message: { id: "ma", content: [{ type: "text", text: "final A" }] },
  });
  const answer = byScope("A").find((i) => i.kind === "assistant")!;
  expect(answer.text).toBe("final A");
  expect(answer.parts?.find((p) => p.id === "body")?.revision).toBe(2);
  expect(byScope("B").map((i) => i.status)).toEqual(["running", "running"]);
  stream({ type: "content_block_stop", index: 0 }, "B");
  stream({ type: "content_block_stop", index: 1 }, "B");
  expect(
    byScope("B").map((i) => [
      i.status,
      i.parts?.find((p) => p.id === "body")?.text,
    ]),
  ).toEqual([
    ["completed", "thought B"],
    ["completed", "draft B"],
  ]);
  h.replay();
});

it("keeps redacted thinking as one closed block with its notice", async () => {
  const h = await harness("claude"),
    stream = (event: any) => h.claude.accept({ type: "stream_event", event });
  stream({ type: "message_start", message: { id: "m" } });
  stream({
    type: "content_block_start",
    index: 0,
    content_block: { type: "redacted_thinking", data: "opaque" },
  });
  stream({ type: "content_block_stop", index: 0 });
  h.claude.accept({
    type: "assistant",
    uuid: "a1",
    message: {
      id: "m",
      content: [{ type: "redacted_thinking", data: "opaque" }],
    },
  });
  stream({
    type: "content_block_start",
    index: 1,
    content_block: { type: "text", text: "" },
  });
  stream({ type: "content_block_delta", index: 1, delta: { text: "Visible" } });
  stream({ type: "content_block_stop", index: 1 });
  h.claude.accept({
    type: "assistant",
    uuid: "a2",
    message: { id: "m", content: [{ type: "text", text: "Visible" }] },
  });
  const items = h.items();
  expect(items.map((i) => [i.kind, i.status, i.native?.itemId])).toEqual([
    ["reasoning", "completed", "0"],
    ["assistant", "completed", "1"],
  ]);
  expect(items[0]!.parts?.map((p) => p.id)).toEqual(["redacted"]);
  expect(items[0]!.native?.assistantMessageId).toBe("a1");
  h.replay();
});

it("normalizes the synthetic Claude sub-agent turn: one item per block, all closed and snapshotted", async () => {
  const { readFileSync } = await import("node:fs");
  const frames = readFileSync(
    "packages/providers/src/fixtures/agents/agents-capture-claude-2026-09-22.jsonl",
    "utf8",
  )
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line).frame);
  const h = await harness("claude");
  // Root messages stream block by block; a subagent's arrive as snapshots only.
  const streamed = new Map<string, number>(),
    snapshotted = new Map<string, number>();
  const snapshots = new Map<string, string[]>();
  const scopeOf = (m: any) => m.parent_tool_use_id ?? "root";
  for (const m of frames) {
    if (m.type === "result") break;
    if (m.type === "stream_event" && m.event.type === "message_start")
      streamed.set(`${scopeOf(m)}:${m.event.message.id}`, 0);
    if (
      m.type === "stream_event" &&
      m.event.type === "content_block_start" &&
      m.event.content_block.type !== "tool_use"
    ) {
      const k = [...streamed.keys()].findLast((key) =>
        key.startsWith(`${scopeOf(m)}:`),
      )!;
      streamed.set(k, streamed.get(k)! + 1);
    }
    if (m.type === "assistant")
      for (const b of m.message.content)
        if (b.type !== "tool_use") {
          const k = `${scopeOf(m)}:${m.message.id}`;
          if (!streamed.has(k))
            snapshotted.set(k, (snapshotted.get(k) ?? 0) + 1);
          (
            snapshots.get(scopeOf(m)) ??
            snapshots.set(scopeOf(m), []).get(scopeOf(m))!
          ).push(b.text ?? b.thinking ?? "");
        }
    h.claude.accept(m);
  }
  const expected = [...streamed.values(), ...snapshotted.values()].reduce(
    (a, b) => a + b,
    0,
  );
  const prose = h
    .items()
    .filter((i) => i.kind === "assistant" || i.kind === "reasoning");
  expect(snapshotted.size).toBeGreaterThan(0);
  expect([...streamed.values()].some((n) => n > 1)).toBe(true);
  expect(prose).toHaveLength(expected);
  expect(
    prose.every(
      (i) => i.status === "completed" && i.native?.assistantMessageId,
    ),
  ).toBe(true);
  // Per scope, every snapshot landed on its own block, in order, with equal text.
  const parentOf = (i: Item) =>
    i.parentItemId
      ? (h.items().find((p) => p.id === i.parentItemId)?.native?.itemId ?? "?")
      : "root";
  for (const [scope, texts] of snapshots)
    expect(
      prose
        .filter((i) => parentOf(i) === scope)
        .map((i) => i.parts?.find((p) => p.id === "body")?.text ?? ""),
    ).toEqual(texts);
  h.replay();
});

it("keeps a Codex child alive through an input-delivery interruption and a stale resume state", async () => {
  const h = await harness();
  codexItem(
    h.codex,
    "spawn",
    "collabAgentToolCall",
    {
      tool: "spawnAgent",
      receiverThreadIds: ["child"],
      senderThreadId: "root",
      prompt: "Go",
    },
    true,
  );
  h.codex.accept({
    method: "turn/started",
    params: { threadId: "child", turn: { id: "c1" } },
  });
  h.codex.accept({
    method: "item/started",
    params: {
      threadId: "child",
      turnId: "c1",
      item: { id: "msg1", type: "agentMessage" },
    },
  });
  h.codex.accept({
    method: "item/agentMessage/delta",
    params: {
      threadId: "child",
      turnId: "c1",
      itemId: "msg1",
      delta: "Message for",
    },
  });
  // The parent sends input: Codex interrupts the child's turn to deliver it.
  codexItem(
    h.codex,
    "send",
    "collabAgentToolCall",
    {
      tool: "sendInput",
      receiverThreadIds: ["child"],
      senderThreadId: "root",
      prompt: "Reply now",
      agentsStates: { child: "interrupted" },
    },
    true,
  );
  h.codex.accept({
    method: "turn/aborted",
    params: { threadId: "child", turn: { id: "c1", status: "interrupted" } },
  });
  const spawn = () => h.items().find((i) => i.native?.itemId === "spawn")!;
  expect(h.items().find((i) => i.native?.itemId === "msg1")?.status).toBe(
    "interrupted",
  );
  expect([spawn().status, spawn().activity?.agentStatus]).toEqual([
    "running",
    "waiting",
  ]);
  expect(h.codex.hasActiveChildren).toBe(false);
  const send = h.items().find((i) => i.native?.itemId === "send")!;
  expect(send.activity).toMatchObject({
    kind: "tool",
    tool: "sendInput",
    collaboration: {
      operation: "sendInput",
      senderThreadId: "root",
      receiverThreadIds: ["child"],
    },
  });
  // The same activation continues with the next turn.
  h.codex.accept({
    method: "turn/started",
    params: { threadId: "child", turn: { id: "c2" } },
  });
  expect(spawn().activity?.agentStatus).toBe("running");
  h.codex.accept({
    method: "item/completed",
    params: {
      threadId: "child",
      turnId: "c2",
      item: { id: "msg2", type: "agentMessage", text: "Replied" },
    },
  });
  h.codex.accept({
    method: "turn/completed",
    params: { threadId: "child", turn: { id: "c2", status: "completed" } },
  });
  expect([spawn().status, spawn().activity?.agentStatus]).toEqual([
    "completed",
    "completed",
  ]);
  expect(
    h.items().find((i) => i.native?.itemId === "msg2")?.agent?.activationId,
  ).toBe(spawn().id);
  // A resume whose states still say "completed" must not close the new activation.
  codexItem(
    h.codex,
    "resume",
    "collabAgentToolCall",
    {
      tool: "resumeAgent",
      receiverThreadIds: ["child"],
      senderThreadId: "root",
      agentsStates: { child: "completed" },
    },
    true,
  );
  const resume = () => h.items().find((i) => i.native?.itemId === "resume")!;
  expect([resume().status, resume().activity?.agentStatus]).toEqual([
    "running",
    "running",
  ]);
  h.codex.accept({
    method: "turn/started",
    params: { threadId: "child", turn: { id: "c3" } },
  });
  h.codex.accept({
    method: "item/completed",
    params: {
      threadId: "child",
      turnId: "c3",
      item: { id: "msg3", type: "agentMessage", text: "After resume" },
    },
  });
  expect(
    h.items().find((i) => i.native?.itemId === "msg3")?.agent,
  ).toMatchObject({ id: spawn().id, activationId: resume().id });
  h.codex.accept({
    method: "turn/completed",
    params: { threadId: "child", turn: { id: "c3", status: "completed" } },
  });
  expect(resume().activity?.agentStatus).toBe("completed");
  // A later turn on the same thread, without a resume row, is a new activation.
  h.codex.accept({
    method: "turn/started",
    params: { threadId: "child", turn: { id: "c4" } },
  });
  h.codex.accept({
    method: "item/completed",
    params: {
      threadId: "child",
      turnId: "c4",
      item: { id: "msg4", type: "agentMessage", text: "Fourth" },
    },
  });
  const fourth = h.items().find((i) => i.native?.itemId === "msg4")!;
  expect(fourth.agent?.id).toBe(spawn().id);
  expect(fourth.agent?.activationId).not.toBe(resume().id);
  codexItem(
    h.codex,
    "close",
    "collabAgentToolCall",
    {
      tool: "closeAgent",
      receiverThreadIds: ["child"],
      senderThreadId: "root",
    },
    true,
  );
  h.codex.accept({
    method: "item/completed",
    params: {
      threadId: "child",
      turnId: "c4",
      item: { id: "ghost", type: "agentMessage", text: "after close" },
    },
  });
  expect(h.items().some((i) => i.native?.itemId === "ghost")).toBe(false);
  h.emit.seal("completed");
  h.replay();
});

it("normalizes the synthetic Codex sub-agent turn in its subAgentActivity form", async () => {
  const { readFileSync } = await import("node:fs");
  const rows = readFileSync(
    "packages/providers/src/fixtures/agents/agents-capture-codex-2026-09-22.jsonl",
    "utf8",
  )
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const summary = JSON.parse(
    readFileSync(
      "packages/providers/src/fixtures/agents/agents-capture-codex-2026-09-22.json",
      "utf8",
    ),
  );
  const h = await harness();
  h.codex.setRoot(summary.rootThread);
  for (const { direction, frame } of rows)
    if (direction === "in" && frame.method) h.codex.accept(frame);
  const items = h.items();
  const agents = items.filter((i) => i.activity?.kind === "agent");
  expect(
    agents.map((i) => [
      i.title,
      i.status,
      i.activity?.agentStatus,
      i.native?.agentThreadId,
    ]),
  ).toEqual([
    ["coordination_sender", "completed", "completed", "fixture-sender"],
    ["coordination_reviewer", "completed", "completed", "fixture-reviewer"],
  ]);
  const lanes = new Map<string, Item[]>();
  for (const i of items)
    if (i.agent)
      (
        lanes.get(i.agent.id) ?? lanes.set(i.agent.id, []).get(i.agent.id)!
      ).push(i);
  expect([...lanes.keys()].sort()).toEqual(agents.map((a) => a.id).sort());
  for (const lane of lanes.values()) {
    expect(lane.some((i) => i.kind === "reasoning")).toBe(true);
    expect(lane.some((i) => i.kind === "assistant" && i.text.length > 0)).toBe(
      true,
    );
    expect(lane.every((i) => i.status === "completed")).toBe(true);
  }
  // Messages between agents are collaboration rows with sender and receiver, never new agents.
  const messages = items.filter(
    (i) => i.activity?.collaboration?.operation === "interacted",
  );
  expect(messages.length).toBeGreaterThanOrEqual(5);
  expect(
    messages.every(
      (i) =>
        i.activity?.kind === "tool" &&
        i.activity.collaboration?.senderThreadId &&
        i.activity.collaboration.receiverThreadIds?.length === 1,
    ),
  ).toBe(true);
  expect(
    messages.some(
      (i) =>
        i.agent &&
        i.activity?.collaboration?.receiverThreadIds?.[0] ===
          summary.rootThread,
    ),
  ).toBe(true);
  expect(
    items.filter((i) => i.activity?.collaboration?.operation === "wait"),
  ).toHaveLength(3);
  expect(h.codex.hasActiveChildren).toBe(false);
  h.replay();
});

it("projects executions and activations from the synthetic Codex and Claude turns", async () => {
  const { readFileSync } = await import("node:fs");
  const codexRows = readFileSync(
    "packages/providers/src/fixtures/agents/agents-capture-codex-2026-09-22.jsonl",
    "utf8",
  )
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  const summary = JSON.parse(
    readFileSync(
      "packages/providers/src/fixtures/agents/agents-capture-codex-2026-09-22.json",
      "utf8",
    ),
  );
  const h = await harness();
  h.codex.setRoot(summary.rootThread);
  for (const { direction, frame } of codexRows)
    if (direction === "in" && frame.method) h.codex.accept(frame);
  const executions = h.db
    .executions("c")
    .sort((a, b) => a.name.localeCompare(b.name));
  expect(
    executions.map((e) => [
      e.kind,
      e.name,
      e.status,
      e.parentId,
      e.activations.length,
      e.items > 0,
      e.tools >= 1,
      e.pending,
    ]),
  ).toEqual([
    ["agent", "coordination_reviewer", "completed", null, 1, true, true, 0],
    ["agent", "coordination_sender", "completed", null, 1, true, true, 0],
  ]);
  expect(
    executions.every(
      (e) => e.endSeq !== null && e.lastSeq >= e.endSeq! && e.nativeThreadId,
    ),
  ).toBe(true);
  const lane = h.db.page("c", undefined, 100, undefined, executions[0]!.id);
  expect(lane.items.length).toBe(executions[0]!.items);
  expect(lane.items.every((i) => i.agent?.id === executions[0]!.id)).toBe(true);
  expect(
    h.db
      .page("c", undefined, 100, undefined, "root")
      .items.some((i) => i.agent),
  ).toBe(false);
  h.replay();
  // Claude: two agents, each resumed through SendMessage, so two activations per execution.
  const claudeRows = readFileSync(
    "packages/providers/src/fixtures/agents/agents-capture-claude-2026-09-22.jsonl",
    "utf8",
  )
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l).frame);
  const c = await harness("claude");
  for (const m of claudeRows) {
    if (m.type === "result") break;
    c.claude.accept(m);
  }
  c.emit.seal("completed");
  const agents = c.db.executions("c");
  expect(agents).toHaveLength(2);
  // Before the first result one agent was already resumed through SendMessage.
  expect(agents.some((a) => a.activations.length >= 2)).toBe(true);
  for (const agent of agents) {
    expect(agent.kind).toBe("agent");
    expect(agent.taskType).toBe("local_agent");
    expect(agent.background).toBe(true);
    expect(agent.activations.every((a) => a.endSeq !== null)).toBe(true);
    expect(["completed", "unobserved"]).toContain(agent.status);
  }
  c.replay();
});

it("attributes a request to the lane of the tool it concerns", async () => {
  const h = await harness("claude");
  h.claude.accept({
    type: "system",
    subtype: "task_started",
    task_id: "t1",
    tool_use_id: "spawn",
    subagent_type: "general-purpose",
    description: "Child",
  });
  h.claude.accept({
    type: "assistant",
    uuid: "child-msg",
    parent_tool_use_id: "spawn",
    message: {
      id: "cm",
      content: [
        {
          type: "tool_use",
          id: "child-tool",
          name: "Bash",
          input: { command: "ls" },
        },
      ],
    },
  });
  const lane = h.emit.owner({ itemId: "child-tool" });
  const tool = h.items().find((i) => i.native?.itemId === "child-tool")!;
  expect(lane).toEqual({ agent: tool.agent, parentItemId: tool.parentItemId });
  expect(h.emit.owner({ itemId: "spawn" })).toEqual({});
  expect(h.emit.owner({ itemId: "unknown" })).toEqual({});
  h.emit.start(
    "request",
    "tool",
    "Approval",
    "",
    { itemId: "child-tool" },
    {
      ...lane,
      activity: { kind: "approval", requestId: "r", decision: "pending" },
    },
  );
  const execution = h.db.executions("c").find((e) => e.id === tool.agent!.id)!;
  expect(execution.pending).toBe(1);
  expect(
    h.db
      .page("c", undefined, 100, undefined, tool.agent!.id)
      .items.some((i) => i.activity?.kind === "approval"),
  ).toBe(true);
  h.emit.update("request", {
    activity: { kind: "approval", requestId: "r", decision: "allowed" },
  });
  expect(
    h.db.executions("c").find((e) => e.id === tool.agent!.id)!.pending,
  ).toBe(0);
  h.emit.complete("request");
  h.replay();
});

it("keeps one activation row per turn for a known agent and lets the execution follow its latest activation", async () => {
  const h = await harness("claude");
  h.claude.seed([
    {
      agentId: "exec-alfa",
      name: "ALFA",
      taskId: "t-alfa",
      toolUseIds: ["spawn-alfa"],
      kind: "agent",
    },
  ]);
  // A child frame arrives first, then the task's own start through a new SendMessage: one row.
  h.claude.accept({
    type: "assistant",
    uuid: "c1",
    parent_tool_use_id: "spawn-alfa",
    message: {
      id: "m1",
      content: [
        {
          type: "tool_use",
          id: "child-tool",
          name: "Bash",
          input: { command: "ls" },
        },
      ],
    },
  });
  h.claude.accept({
    type: "system",
    subtype: "task_started",
    task_id: "t-alfa",
    tool_use_id: "send-2",
    subagent_type: "general-purpose",
    description: "ALFA",
    uuid: "ts",
  });
  h.claude.accept({
    type: "user",
    uuid: "c2",
    parent_tool_use_id: "send-2",
    message: {
      content: [
        { type: "tool_result", tool_use_id: "child-tool", content: "ok" },
      ],
    },
  });
  const rows = h.items().filter((i) => i.activity?.kind === "agent");
  expect(rows).toHaveLength(1);
  expect(rows[0]!.activity).toMatchObject({
    agentId: "exec-alfa",
    taskId: "t-alfa",
  });
  expect(
    h
      .items()
      .filter((i) => i.agent)
      .every((i) => i.agent!.id === "exec-alfa"),
  ).toBe(true);
  h.claude.accept({
    type: "system",
    subtype: "task_notification",
    task_id: "t-alfa",
    tool_use_id: "send-2",
    status: "completed",
    summary: "done",
    uuid: "tn",
  });
  expect(
    rows[0] &&
      h.items().find((i) => i.id === rows[0]!.id)?.activity?.agentStatus,
  ).toBe("completed");
  // The execution's state is its latest activation's: an older row sealed later cannot regress it.
  h.emit.start(
    "older",
    "tool",
    "ALFA",
    "",
    { itemId: "spawn-old" },
    {
      activity: {
        kind: "agent",
        agentStatus: "running",
        taskId: "t-alfa",
        agentId: "exec-alfa",
      },
    },
  );
  h.emit.start(
    "newer",
    "tool",
    "ALFA",
    "",
    { itemId: "spawn-new" },
    {
      activity: {
        kind: "agent",
        agentStatus: "running",
        taskId: "t-alfa",
        agentId: "exec-alfa",
      },
    },
  );
  h.emit.update("newer", {
    activity: {
      kind: "agent",
      agentStatus: "completed",
      resolution: "provider",
    },
  });
  h.emit.complete("newer");
  h.emit.update("older", {
    activity: {
      kind: "agent",
      agentStatus: "unobserved",
      resolution: "run-boundary",
    },
  });
  h.emit.complete("older");
  const execution = h.db.executions("c").find((e) => e.id === "exec-alfa")!;
  expect(execution.status).toBe("completed");
  expect(execution.activations.map((a) => a.status)).toEqual([
    "completed",
    "unobserved",
    "completed",
  ]);
  h.replay();
});

it("replays every native Claude background result without multiplying agent identities", async () => {
  const { readFileSync } = await import("node:fs");
  const h = await harness("claude");
  const frames = readFileSync("packages/providers/src/fixtures/agents/agents-capture-claude-forward-2026-09-22.jsonl", "utf8")
    .trim().split("\n").map(l => JSON.parse(l).frame);
  for (const frame of frames) {
    if (h.claude.resultSeen) h.claude.continue();
    h.claude.accept(frame);
  }
  h.emit.seal("completed");
  const agents = h.db.executions("c").filter(e => e.kind === "agent");
  expect(agents).toHaveLength(3);
  expect(agents.map(e => e.name).sort()).toEqual([
    "Subagent Alfa messaging test", "Subagent Beta messaging test", "Subagent Gamma messaging test",
  ]);
  expect(agents.every(e => e.status === "completed")).toBe(true);
  expect(h.items().filter(i => i.agent).every(i => agents.some(e => e.id === i.agent!.id))).toBe(true);
  const before = h.db.page("c", undefined, 200).items;
  h.db.rebuild();
  expect(h.db.page("c", undefined, 200).items).toEqual(before);
  expect(h.db.executions("c").filter(e => e.kind === "agent")).toEqual(agents);
});

it("maps original child tool ids to a known agent resumed by SendMessage before child output", async () => {
  const h = await harness("claude");
  h.claude.seed([{ agentId: "alfa", name: "ALFA", taskId: "task-alfa", toolUseIds: ["original"], kind: "agent" }]);
  h.claude.accept({ type: "assistant", message: { id: "send-message", content: [{ type: "tool_use", id: "send", name: "SendMessage", input: { to: "task-alfa", message: "Write another confirmation" } }] } });
  h.claude.accept({ type: "system", subtype: "task_started", task_id: "task-alfa", tool_use_id: "send", task_type: "local_agent", description: "ALFA", is_backgrounded: true, prompt: "Write another confirmation" });
  h.claude.accept({ type: "assistant", parent_tool_use_id: "original", subagent_type: "general-purpose", message: { id: "child", content: [{ type: "text", text: "Confirmed" }] } });
  h.claude.accept({ type: "system", subtype: "task_notification", task_id: "task-alfa", tool_use_id: "send", status: "completed", summary: "Confirmed" });
  h.emit.seal("completed");
  const agents = h.db.executions("c");
  expect(agents).toHaveLength(1);
  expect(agents[0]).toMatchObject({ id: "alfa", name: "ALFA", status: "completed", items: 1 });
  expect(agents[0]!.activations).toHaveLength(1);
  expect(h.items().find(i => i.kind === "assistant")?.agent?.id).toBe("alfa");
  h.replay();
});

it("closes a stopped Claude child's open tools immediately without closing its sibling", async () => {
  const h = await harness("claude");
  for (const name of ["alpha", "beta"]) {
    h.claude.accept({ type: "system", subtype: "task_started", task_id: name, tool_use_id: name, task_type: "local_agent", description: name });
    h.claude.accept({ type: "assistant", parent_tool_use_id: name, message: { id: name, content: [{ type: "tool_use", id: `${name}-bash`, name: "Bash", input: { command: "sleep 30" } }] } });
  }
  h.claude.accept({ type: "system", subtype: "task_notification", task_id: "beta", tool_use_id: "beta", status: "stopped" });
  // The SDK reports the interrupted inner command after its owning agent.
  h.claude.accept({ type: "system", subtype: "task_notification", task_id: "beta-command", tool_use_id: "beta-bash", task_type: "local_bash", status: "stopped", summary: "Command stopped" });
  const beta = h.db.executions("c").find(e => e.name === "beta")!;
  expect(beta.status).toBe("stopped");
  expect(h.db.page("c", undefined, 100, undefined, beta.id).items.map(i => i.status)).toEqual(["interrupted"]);
  expect(h.items().find(i => i.native?.itemId === "alpha-bash")?.status).toBe("running");
  h.replay();
});

it("reports an earlier agent's late outcome on its own activation, without a new start", async () => {
  const h = await harness("claude");
  h.claude.accept({ type: "system", subtype: "task_started", task_id: "task-alfa", tool_use_id: "original", task_type: "local_agent", description: "ALFA", is_backgrounded: true });
  h.claude.accept({ type: "assistant", parent_tool_use_id: "original", message: { id: "child", content: [{ type: "text", text: "Working" }] } });
  // The turn fails (a usage limit): the agent has no reporter any more.
  h.emit.seal("failed");
  const [sealed] = h.db.executions("c");
  expect(sealed).toMatchObject({ status: "unobserved", resolution: "run-boundary" });
  // The resumed process says what became of it.
  const next = new TurnEmitter((h.emit as any).context);
  const claude = new ClaudeNormalizer(next);
  claude.seed(
    h.db.executions("c").map((e) => ({
      agentId: e.id,
      name: e.name,
      taskId: e.taskId,
      toolUseIds: e.activations.flatMap((a) => (a.nativeItemId ? [a.nativeItemId] : [])),
      kind: "agent" as const,
      activationId: e.activations.at(-1)!.id,
    })),
  );
  const before = h.events.length;
  claude.accept({ type: "system", subtype: "task_notification", task_id: "task-alfa", tool_use_id: "original", status: "stopped", summary: "Stopped by the limit" });
  next.seal("completed");
  const late = h.events.slice(before);
  // No activation row starts: only the caller's line says it ended.
  const started = late.flatMap((e) => (e.type === "item.start" ? [e.item] : []));
  expect(started.map((i) => i.activity?.collaboration?.operation)).toEqual(["finished"]);
  const [agent] = h.db.executions("c");
  expect(agent!.activations).toHaveLength(1);
  expect(agent).toMatchObject({ status: "stopped", resolution: "provider" });
  expect(h.items().find((i) => i.id === sealed!.activations[0]!.id)?.activity?.agentStatus).toBe("stopped");
  h.replay();
});

it("ties the heartbeats of a running Agent call to its own row: one agent, timed at each, and no row «Agent · Running» (Claude Code 2.1.321)", async () => {
  // Models the sequence observed on 2026-11-16 (a captured foreground run): a sub-agent in the
  // foreground at a gate for ~100 s. Every 30 s the CLI sent tool_progress with heartbeat: true,
  // tool_name "Agent", parent_tool_use_id the Agent call and an id of its own,
  // "<call id>-heartbeat-N". Each used to become a row of its own, counted as a sub-agent.
  const { readFileSync } = await import("node:fs");
  const frames = JSON.parse(
    readFileSync("packages/providers/src/fixtures/agents/claude-agent-heartbeats-2026-11-16.json", "utf8"),
  ) as any[];
  const beats = frames.filter((m) => m.type === "tool_progress");
  expect(beats.map((m) => [m.heartbeat, m.tool_name, m.elapsed_time_seconds, m.tool_use_id === `${m.parent_tool_use_id}-heartbeat-${beats.indexOf(m)}`])).toEqual([
    [true, "Agent", 30, true],
    [true, "Agent", 60, true],
    [true, "Agent", 90, true],
  ]);
  const h = await harness("claude");
  for (const m of frames) h.claude.accept(m);
  const items = h.items();
  expect(items.filter((i) => i.kind === "tool" && i.title === "Agent")).toEqual([]);
  expect(items.filter((i) => i.native?.itemId?.includes("-heartbeat-"))).toEqual([]);
  const agents = items.filter((i) => i.activity?.kind === "agent" && i.native?.itemId === beats[0]!.parent_tool_use_id);
  expect(agents.map((i) => i.title)).toEqual(["Eseguire gate.py A"]);
  // Timed at each heartbeat, on its own row (later updates carry the last time along); its
  // progress still says what it is doing.
  expect([
    ...new Set(
      h.events.flatMap((e) =>
        e.type === "item.update" && e.itemId === agents[0]!.id && e.patch.activity?.elapsedMs !== undefined ? [e.patch.activity.elapsedMs] : [],
      ),
    ),
  ]).toEqual([30_000, 60_000, 90_000]);
  expect(partText(agents[0]!, "progress")).not.toMatch(/^Running · /);
  expect(h.db.executions("c").map((e) => [e.kind, e.name, e.status])).toEqual([
    ["agent", "Eseguire gate.py A", "completed"],
  ]);
  h.replay();
});

it("keeps a background sub-agent and a background job as the CLI reports them, with no row of their progress (Claude Code 2.1.321)", async () => {
  // Models the sequence observed on 2026-11-16 (a captured background run): with the parent at
  // rest the CLI sent no tool_progress for either; task_started, task_progress, task_notification.
  const { readFileSync } = await import("node:fs");
  const frames = JSON.parse(
    readFileSync("packages/providers/src/fixtures/agents/claude-background-agent-and-job-2026-11-16.json", "utf8"),
  ) as any[];
  expect(frames.filter((m) => m.type === "tool_progress")).toEqual([]);
  const h = await harness("claude");
  // The run's first result ends this logical turn; the rest are the session's own turns.
  for (const m of frames) {
    h.claude.accept(m);
    if (m.type === "result") h.claude.continue();
  }
  expect(
    h.db
      .executions("c")
      .map((e) => [e.kind, e.status])
      .sort(),
  ).toEqual([
    ["agent", "completed"],
    ["background-command", "completed"],
  ]);
  expect(h.items().filter((i) => i.kind === "tool" && i.title === "Agent")).toEqual([]);
});

it("records observed subagent message.model on the parent agent execution and ignores synthetic frames", async () => {
  const h = await harness("claude");
  h.claude.accept({
    type: "assistant",
    uuid: "u-root",
    session_id: "s1",
    message: {
      id: "m-root",
      model: "claude-opus-5-5",
      content: [
        {
          type: "tool_use",
          id: "toolu_sub_1",
          name: "Agent",
          input: { description: "Check logs", model: "haiku", effort: "low" },
        },
      ],
    },
  });
  h.claude.accept({
    type: "assistant",
    uuid: "u-sub-synth",
    parent_tool_use_id: "toolu_sub_1",
    message: {
      id: "m-sub-0",
      model: "<synthetic>",
      content: [{ type: "text", text: "Synthetic notice" }],
    },
  });
  h.claude.accept({
    type: "assistant",
    uuid: "u-sub-1",
    parent_tool_use_id: "toolu_sub_1",
    message: {
      id: "m-sub-1",
      model: "claude-haiku-4-5-20251001",
      content: [{ type: "text", text: "Subagent reply" }],
    },
  });
  const executions = h.db.executions("c");
  expect(executions).toHaveLength(1);
  expect(executions[0]).toMatchObject({
    kind: "agent",
    model: "claude-haiku-4-5-20251001",
    requestedModel: "haiku",
    effort: "low",
  });
  h.replay();
});
