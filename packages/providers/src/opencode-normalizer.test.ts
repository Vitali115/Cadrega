import { expect, it } from "vitest";
import type { Event } from "@cadrega/contracts";
import { isTurnGoalsTool, isVisualTool } from "@cadrega/contracts";
import { TurnEmitter, type KeptImage, type ProviderContext } from "./types";
import { OpenCodeNormalizer } from "./opencode-normalizer";
import { sanitizeOpencodeName, splitOpencodeTool } from "./opencode-protocol";

const ROOT = "ses_root";
function harness(servers: string[] = []) {
  const events: Event[] = [];
  const streams: Array<[string, string | null]> = [];
  const kept: string[] = [];
  const c = {
    conversationId: "chat",
    runId: "run",
    turnId: "turn",
    provider: "opencode",
    signal: new AbortController().signal,
    emit: (event: Event) => events.push(event),
    visualStream: (id: string, input: string | null) => streams.push([id, input]),
    media: {
      bytes: (data: Buffer, name: string): KeptImage => {
        kept.push(name);
        return { id: "00000000-0000-4000-8000-00000000000a", name, size: data.length, type: "image/png", width: 1, height: 1 };
      },
      file: () => null,
    },
  } as unknown as ProviderContext;
  const emit = new TurnEmitter(c);
  emit.session(ROOT, "stub/m1");
  const n = new OpenCodeNormalizer(emit, { rootId: ROOT, model: "stub/m1", capacity: 200_000, servers: () => servers });
  const ev = (type: string, properties: Record<string, any>) => n.event({ type, properties });
  const assistant = (id: string, sessionID = ROOT, extra: Record<string, any> = {}) =>
    ev("message.updated", { sessionID, info: { id, sessionID, role: "assistant", parentID: "msg_u", providerID: "stub", modelID: "m1", time: { created: 1 }, ...extra } });
  const part = (p: Record<string, any>, sessionID = ROOT) => ev("message.part.updated", { sessionID, part: { sessionID, ...p } });
  const tool = (callID: string, name: string, state: Record<string, any>, messageID = "msg_a", sessionID = ROOT) =>
    part({ id: `prt_${callID}`, messageID, type: "tool", callID, tool: name, state }, sessionID);
  return { events, streams, kept, emit, n, ev, assistant, part, tool };
}
const starts = (events: Event[]) => events.flatMap((e) => (e.type === "item.start" ? [e.item] : []));
const text = (events: Event[], itemId: string, kind?: string) =>
  events
    .filter((e): e is Extract<Event, { type: "item.part" }> => e.type === "item.part" && e.itemId === itemId && (!kind || e.part.kind === kind))
    .reduce((t, p) => (p.operation === "replace" ? p.text : t + p.text), "");
const status = (events: Event[], itemId: string) =>
  (events.find((e) => e.type === "item.complete" && e.itemId === itemId) as any)?.status;
const latest = (events: Event[], itemId: string) => {
  let activity: any;
  for (const e of events) {
    if (e.type === "item.start" && e.item.id === itemId) activity = e.item.activity;
    if (e.type === "item.update" && e.itemId === itemId && e.patch.activity) activity = e.patch.activity;
  }
  return activity;
};

it("streams text by deltas, buffers deltas that come before their part, and a final snapshot only adds what is new", () => {
  const h = harness();
  h.assistant("msg_a");
  // A delta before its part (a reconnection's order): kept until the part says what it is.
  h.ev("message.part.delta", { sessionID: ROOT, messageID: "msg_a", partID: "prt_1", field: "text", delta: "Hel" });
  h.part({ id: "prt_1", messageID: "msg_a", type: "text", text: "" });
  h.ev("message.part.delta", { sessionID: ROOT, messageID: "msg_a", partID: "prt_1", field: "text", delta: "lo" });
  h.part({ id: "prt_1", messageID: "msg_a", type: "text", text: "Hello world", time: { start: 1, end: 2 } });
  const item = starts(h.events).find((i) => i.kind === "assistant")!;
  expect(text(h.events, item.id)).toBe("Hello world");
  const writes = h.events.filter((e) => e.type === "item.part" && e.itemId === item.id) as any[];
  expect(writes.map((w) => [w.operation, w.text])).toEqual([["append", "Hel"], ["append", "lo"], ["append", " world"]]);
  expect(status(h.events, item.id)).toBe("completed");
});

it("tells reasoning from text by the part, though both deltas say field «text»; empty reasoning makes no row", () => {
  const h = harness();
  h.assistant("msg_a");
  h.part({ id: "prt_r", messageID: "msg_a", type: "reasoning", text: "", time: { start: 1 } });
  h.part({ id: "prt_e", messageID: "msg_a", type: "reasoning", text: "", time: { start: 1, end: 2 } });
  h.ev("message.part.delta", { sessionID: ROOT, messageID: "msg_a", partID: "prt_r", field: "text", delta: "thinking" });
  const rows = starts(h.events);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ kind: "reasoning", title: "Reasoning" });
  expect(text(h.events, rows[0]!.id)).toBe("thinking");
});

it("never shows the person's own words, nor synthetic text", () => {
  const h = harness();
  h.part({ id: "prt_u", messageID: "msg_u", type: "text", text: "my secret prompt" });
  h.ev("message.updated", { sessionID: ROOT, info: { id: "msg_u", sessionID: ROOT, role: "user", time: { created: 1 } } });
  h.assistant("msg_a");
  h.part({ id: "prt_s", messageID: "msg_a", type: "text", text: "Attached media from tool result:", synthetic: true });
  expect(h.events.some((e) => e.type === "item.start")).toBe(false);
});

it("splits MCP names by the longest known server, sanitised as OpenCode does", () => {
  expect(sanitizeOpencodeName("cadrega-turn.x")).toBe("cadrega-turn_x");
  expect(splitOpencodeTool("cadrega-turn_x_set_goals", ["cadrega-turn.x"])).toEqual({ server: "cadrega-turn.x", tool: "set_goals" });
  expect(splitOpencodeTool("wallet_vercel_list_projects", ["wallet", "wallet_vercel"])).toEqual({ server: "wallet_vercel", tool: "list_projects" });
  expect(splitOpencodeTool("bash", ["wallet"])).toBeUndefined();
  const h = harness(["my.server", "wallet_vercel"]);
  h.assistant("msg_a");
  h.tool("c1", "my_server_do_it", { status: "completed", input: {}, output: "ok", title: "", metadata: {}, time: { start: 1, end: 2 } });
  h.tool("c2", "wallet_vercel_list_projects", { status: "completed", input: {}, output: "[]", title: "", metadata: {}, time: { start: 1, end: 2 } });
  const [mine, wallet] = starts(h.events);
  expect(mine!.activity).toMatchObject({ kind: "mcp", server: "my.server", tool: "do_it" });
  expect(wallet!.activity).toMatchObject({ kind: "mcp", server: "wallet_vercel", tool: "list_projects" });
});

it("streams show_widget's raw arguments to the page and keeps Cadrega's goals tool recognisable", () => {
  const h = harness();
  h.assistant("msg_a");
  h.tool("w", "cadrega_canvas_show_widget", { status: "pending", input: {}, raw: '{"html":"<b>' });
  h.tool("w", "cadrega_canvas_show_widget", { status: "pending", input: {}, raw: '{"html":"<b>hi</b>"}' });
  h.tool("w", "cadrega_canvas_show_widget", { status: "completed", input: { html: "<b>hi</b>" }, output: "widget shown", title: "", metadata: {}, time: { start: 1, end: 2 } });
  h.tool("g", "cadrega_turn_set_goals", { status: "completed", input: { goal: "x" }, output: "ok", title: "", metadata: {}, time: { start: 1, end: 2 } });
  const [widget, goals] = starts(h.events);
  expect(isVisualTool(widget!.activity)).toBe(true);
  expect(isTurnGoalsTool(goals!.activity, "opencode")).toBe(true);
  // Announced, then each growth of the input, then the end; the raw text is kept since it equals the input.
  expect(h.streams.map(([, input]) => input)).toEqual(["", '{"html":"<b>', '{"html":"<b>hi</b>"}', null]);
});

it("draws edit diffs from OpenCode's own patch and a write as a creation", () => {
  const h = harness();
  h.assistant("msg_a");
  const patch = "Index: /w/a.ts\n===\n--- /w/a.ts\n+++ /w/a.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n";
  h.tool("e", "edit", {
    status: "completed",
    input: { filePath: "/w/a.ts", oldString: "old", newString: "new" },
    output: "Edit applied successfully.",
    title: "a.ts",
    metadata: { diff: patch, filediff: { file: "/w/a.ts", patch, additions: 1, deletions: 1 } },
    time: { start: 1, end: 2 },
  });
  h.tool("w", "write", {
    status: "completed",
    input: { filePath: "/w/new.txt", content: "one\ntwo\n" },
    output: "Wrote file successfully.",
    title: "new.txt",
    metadata: { filepath: "/w/new.txt", exists: false },
    time: { start: 1, end: 2 },
  });
  const [edit, write] = starts(h.events);
  expect(latest(h.events, edit!.id)).toMatchObject({ kind: "file.change", files: [{ path: "/w/a.ts", operation: "modify", diff: { additions: 1, deletions: 1 } }] });
  expect(text(h.events, edit!.id, "diff")).toBe(patch);
  expect(latest(h.events, write!.id)).toMatchObject({ kind: "file.change", files: [{ path: "/w/new.txt", operation: "create", diff: { additions: 2, deletions: 0 } }] });
  expect(text(h.events, write!.id, "diff")).toBe("--- /dev/null\n+++ /w/new.txt\n@@ -0,0 +1,2 @@\n+one\n+two");
});

it("marks a command that exited non-zero as failed, with its exit code, though OpenCode says completed", () => {
  const h = harness();
  h.assistant("msg_a");
  h.tool("b", "bash", { status: "completed", input: { command: "exit 3", description: "fail on purpose" }, output: "", title: "fail on purpose", metadata: { exit: 3 }, time: { start: 1, end: 2 } });
  const [bash] = starts(h.events);
  expect(bash).toMatchObject({ title: "fail on purpose", activity: { kind: "command", command: "exit 3", exitCode: 3 } });
  expect(status(h.events, bash!.id)).toBe("failed");
});

it("keeps a tool result's images and strips read's wrapper", async () => {
  const h = harness();
  h.assistant("msg_a");
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  h.tool("m", "cadrega_browser_screenshot", {
    status: "completed",
    input: {},
    output: "screenshot taken",
    title: "",
    metadata: {},
    attachments: [{ id: "prt_f", type: "file", mime: "image/png", url: `data:image/png;base64,${png}` }],
    time: { start: 1, end: 2 },
  });
  h.tool("r", "read", {
    status: "completed",
    input: { filePath: "/w/a.ts" },
    output: "<path>/w/a.ts</path>\n<type>file</type>\n<content>\n1: hello\n</content>",
    title: "a.ts",
    metadata: {},
    time: { start: 1, end: 2 },
  });
  await h.emit.flushMedia();
  const [shot, read] = starts(h.events);
  expect(h.kept).toEqual(["screenshot.png"]);
  expect(h.events).toContainEqual(expect.objectContaining({ type: "item.update", itemId: shot!.id, patch: expect.objectContaining({ media: [expect.objectContaining({ origin: "agent", action: "created" })] }) }));
  expect(text(h.events, read!.id, "output")).toBe("1: hello");
  expect(read!.activity).toMatchObject({ kind: "file.read", files: [{ path: "/w/a.ts", operation: "read" }] });
});

it("puts a sub-agent's rows under its task, whatever arrives first", () => {
  const h = harness();
  h.assistant("msg_a");
  // The child's events before its task is known: held, then placed.
  h.ev("session.created", { sessionID: "ses_c", info: { id: "ses_c", parentID: ROOT, title: "look around (@explore subagent)" } });
  h.assistant("msg_c", "ses_c");
  h.part({ id: "prt_c", messageID: "msg_c", type: "text", text: "found it" }, "ses_c");
  expect(starts(h.events)).toHaveLength(0);
  h.tool("t", "task", { status: "running", input: { description: "look around", prompt: "go", subagent_type: "explore" }, title: "look around", metadata: { sessionId: "ses_c" }, time: { start: 1 } });
  const [task, child] = starts(h.events);
  expect(task).toMatchObject({ kind: "tool", activity: { kind: "agent", taskId: "t", agentId: "ses_c", taskType: "explore", agentStatus: "running" } });
  expect(child).toMatchObject({ kind: "assistant", parentItemId: task!.id, agent: { id: "ses_c", name: "explore", nativeThreadId: "ses_c" } });
  expect(h.n.childOf({ taskId: "t" })).toBe("ses_c");
  h.ev("session.status", { sessionID: "ses_c", status: { type: "busy" } });
  expect(h.n.busyChildren()).toEqual(["ses_c"]);
  h.tool("t", "task", { status: "error", input: { description: "look around", prompt: "go", subagent_type: "explore" }, error: "Task cancelled", metadata: {}, time: { start: 1, end: 2 } });
  expect(latest(h.events, task!.id)).toMatchObject({ agentStatus: "stopped" });
  expect(status(h.events, task!.id)).toBe("interrupted");
});

it("keeps OpenCode's to-do list as one plan row of the turn, cancelled steps dropped", () => {
  const h = harness();
  h.ev("todo.updated", { sessionID: ROOT, todos: [{ content: "a", status: "completed", priority: "high" }, { content: "b", status: "in_progress", priority: "low" }, { content: "c", status: "cancelled", priority: "low" }] });
  h.ev("todo.updated", { sessionID: ROOT, todos: [{ content: "a", status: "completed" }, { content: "b", status: "completed" }] });
  h.assistant("msg_a");
  h.tool("td", "todowrite", { status: "completed", input: { todos: [] }, output: "", title: "", metadata: {}, time: { start: 1, end: 2 } });
  const rows = starts(h.events);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ title: "Plan", activity: { kind: "plan", scope: "turn", planActionable: false } });
  expect(JSON.parse(text(h.events, rows[0]!.id, "plan"))).toEqual([{ step: "a", status: "completed" }, { step: "b", status: "completed" }]);
});

it("reports each step's usage once as opencode-context-usage, and an abort is never the session's error", () => {
  const h = harness();
  h.assistant("msg_a");
  const step = { id: "prt_sf", messageID: "msg_a", type: "step-finish", reason: "stop", cost: 0, tokens: { input: 60, output: 7, reasoning: 3, cache: { read: 40, write: 2 } } };
  h.part(step);
  h.part(step);
  const usage = h.events.filter((e) => e.type === "context.updated") as any[];
  expect(usage).toHaveLength(1);
  expect(usage[0].observation).toMatchObject({ method: "opencode-context-usage", used: 109, capacity: 200_000, model: "stub/m1", nativeSessionId: ROOT });
  h.assistant("msg_b", ROOT, { error: { name: "MessageAbortedError", data: { message: "aborted" } } });
  expect(h.n.errors.has(ROOT)).toBe(false);
  h.assistant("msg_c", ROOT, { error: { name: "APIError", data: { message: "boom", statusCode: 500 } } });
  expect(h.n.errors.get(ROOT)).toMatchObject({ name: "APIError" });
  expect(h.n.lastAssistant()?.id).toBe("msg_c");
});

/* ------------------------------------------------------------ compaction (W10.1) */

/** All the words any row was given, so a summary that leaked anywhere is found. */
const allText = (events: Event[]) =>
  events.flatMap((e) => (e.type === "item.part" ? [e.text] : e.type === "item.start" ? [e.item.title, e.item.text ?? ""] : [])).join("\n");
const SUMMARY = "## Objective\n- (none)\n\n## Important Details\n- none\n\n## Work State\n- greeted\n\n## Next Move\n- wait\n\n## Relevant Files\n- none";
/** OpenCode 1.19.6's summary message: streamed as an answer, deltas, reasoning and usage included. */
function summarise(h: ReturnType<typeof harness>, id: string, parentID: string, flags: Record<string, any>) {
  h.ev("message.updated", { sessionID: ROOT, info: { id, sessionID: ROOT, role: "assistant", parentID, providerID: "stub", modelID: "m1", time: { created: 1 }, ...flags } });
  h.part({ id: `${id}_r`, messageID: id, type: "reasoning", text: "", time: { start: 1 } });
  h.ev("message.part.delta", { sessionID: ROOT, messageID: id, partID: `${id}_r`, field: "text", delta: "thinking about the summary" });
  h.part({ id: `${id}_t`, messageID: id, type: "text", text: "", time: { start: 1 } });
  for (const delta of SUMMARY.match(/[\s\S]{1,9}/g)!) h.ev("message.part.delta", { sessionID: ROOT, messageID: id, partID: `${id}_t`, field: "text", delta });
  h.part({ id: `${id}_t`, messageID: id, type: "text", text: SUMMARY, time: { start: 1, end: 2 } });
  h.part({ id: `${id}_s`, messageID: id, type: "step-finish", reason: "stop", cost: 0, tokens: { input: 900, output: 80, reasoning: 0, cache: { read: 0, write: 0 } } });
  h.ev("message.updated", { sessionID: ROOT, info: { id, sessionID: ROOT, role: "assistant", parentID, providerID: "stub", modelID: "m1", time: { created: 1, completed: 2 }, finish: "stop", ...flags } });
}
const answer = (h: ReturnType<typeof harness>, id: string, parentID: string, words: string) => {
  h.ev("message.updated", { sessionID: ROOT, info: { id, sessionID: ROOT, role: "assistant", parentID, providerID: "stub", modelID: "m1", time: { created: 1 } } });
  h.part({ id: `${id}_t`, messageID: id, type: "text", text: words, time: { start: 1, end: 2 } });
  h.ev("message.updated", { sessionID: ROOT, info: { id, sessionID: ROOT, role: "assistant", parentID, providerID: "stub", modelID: "m1", time: { created: 1, completed: 2 }, finish: "stop" } });
};
const user = (h: ReturnType<typeof harness>, id: string, extra: Record<string, any> = {}) =>
  h.ev("message.updated", { sessionID: ROOT, info: { id, sessionID: ROOT, role: "user", time: { created: 1 }, ...extra } });
const request = (h: ReturnType<typeof harness>, id: string) => {
  user(h, id);
  h.part({ id: `${id}_c`, messageID: id, type: "compaction", auto: true });
};

for (const [flag, flags] of [
  ["summary: true", { summary: true }],
  ['mode: "compaction"', { mode: "compaction" }],
  ['agent: "compaction"', { agent: "compaction" }],
] as const)
  it(`hides a compaction summary told by ${flag}: no words, no reasoning, no usage; the answers around it untouched`, () => {
    const h = harness();
    user(h, "msg_01u");
    answer(h, "msg_02a", "msg_01u", "Hey! What can I help you with?");
    request(h, "msg_03c");
    summarise(h, "msg_04s", "msg_03c", flags);
    h.ev("session.compacted", { sessionID: ROOT });
    user(h, "msg_05f");
    answer(h, "msg_06a", "msg_05f", "Still here.");
    const rows = starts(h.events);
    expect(rows.map((r) => r.kind)).toEqual(["assistant", "tool", "assistant"]);
    expect(text(h.events, rows[0]!.id)).toBe("Hey! What can I help you with?");
    expect(text(h.events, rows[2]!.id)).toBe("Still here.");
    expect(rows[1]).toMatchObject({ title: "Contesto compattato", activity: { kind: "compaction" } });
    expect(status(h.events, rows[1]!.id)).toBe("completed");
    const words = allText(h.events);
    for (const leaked of ["## Objective", "Work State", "Next Move", "Relevant Files", "thinking about the summary", "- (none)"]) expect(words).not.toContain(leaked);
    // The summary call's tokens are not the context's.
    expect(h.events.filter((e) => e.type === "context.updated" && (e as any).observation?.method === "opencode-context-usage")).toHaveLength(0);
    expect(h.n.compacted).toBe(true);
    // The follow-up OpenCode wrote after the turn's message answers the turn; nothing before the request does.
    expect(h.n.compactionFollowUp("msg_05f", "msg_01u")).toBe(true);
    expect(h.n.compactionFollowUp("msg_03c", "msg_01u")).toBe(true);
    expect(h.n.compactionFollowUp("msg_05f", "msg_06x")).toBe(false);
  });

it("draws one compaction row whatever arrives first: its part, its summary, session.compacted, a read-back again", () => {
  const h = harness();
  user(h, "msg_01u");
  request(h, "msg_03c");
  const [row] = starts(h.events);
  // Running while the summary is written.
  expect(row).toMatchObject({ title: "Contesto compattato", activity: { kind: "compaction" } });
  expect(status(h.events, row!.id)).toBeUndefined();
  summarise(h, "msg_04s", "msg_03c", { summary: true, mode: "compaction", agent: "compaction" });
  expect(status(h.events, row!.id)).toBe("completed");
  h.ev("session.compacted", { sessionID: ROOT });
  // A read-back feeds the same messages again.
  request(h, "msg_03c");
  summarise(h, "msg_04s", "msg_03c", { summary: true });
  expect(starts(h.events)).toHaveLength(1);

  // session.compacted before its messages (a lost stream, then the read-back): still one row.
  const late = harness();
  user(late, "msg_01u");
  late.ev("session.compacted", { sessionID: ROOT });
  request(late, "msg_03c");
  summarise(late, "msg_04s", "msg_03c", { summary: true });
  const rows = starts(late.events);
  expect(rows).toHaveLength(1);
  expect(status(late.events, rows[0]!.id)).toBe("completed");
  expect(allText(late.events)).not.toContain("## Objective");
});

it("holds a summary's parts that come before its message, and a failed compaction fails its row", () => {
  const h = harness();
  user(h, "msg_01u");
  request(h, "msg_03c");
  // A part before its message's role is known is held: once the message is the summary, it is dropped.
  h.part({ id: "prt_early", messageID: "msg_04s", type: "text", text: "## Objective\n- early", time: { start: 1, end: 2 } });
  h.ev("message.updated", {
    sessionID: ROOT,
    info: { id: "msg_04s", sessionID: ROOT, role: "assistant", parentID: "msg_03c", mode: "compaction", agent: "compaction", summary: true, time: { created: 1, completed: 2 }, finish: "error", error: { name: "ContextOverflowError", data: { message: "Session too large to compact" } } },
  });
  const rows = starts(h.events);
  expect(rows).toHaveLength(1);
  expect(status(h.events, rows[0]!.id)).toBe("failed");
  expect(allText(h.events)).not.toContain("early");
  // The failure stands: it is the turn's.
  expect(h.n.errors.get(ROOT)).toMatchObject({ name: "ContextOverflowError" });
  expect(h.n.lastAssistant()?.id).toBe("msg_04s");
});

it("never takes a user message's change summary for a compaction", () => {
  const h = harness();
  user(h, "msg_01u", { summary: { additions: 1, deletions: 0, files: 1, diffs: [] } });
  answer(h, "msg_02a", "msg_01u", "Done.");
  const rows = starts(h.events);
  expect(rows).toHaveLength(1);
  expect(text(h.events, rows[0]!.id)).toBe("Done.");
});

it("says when OpenCode compacts again on the first answer after a compaction (a loop), never for work in between", () => {
  const h = harness();
  let loops = 0;
  h.n.onCompactionLoop = () => loops++;
  user(h, "msg_01u");
  answer(h, "msg_02a", "msg_01u", "Hey!");
  request(h, "msg_03c");
  summarise(h, "msg_04s", "msg_03c", { summary: true });
  user(h, "msg_05f");
  // Steps of real work after the compaction, then a compaction: no loop.
  answer(h, "msg_06a", "msg_05f", "step one");
  answer(h, "msg_07a", "msg_05f", "step two");
  request(h, "msg_08c");
  expect(loops).toBe(0);
  summarise(h, "msg_09s", "msg_08c", { summary: true });
  user(h, "msg_10f");
  // One answer, and the window is full again.
  answer(h, "msg_11a", "msg_10f", "Hey again!");
  request(h, "msg_12c");
  expect(loops).toBe(1);
});

/* ------------------------------------------------------------ the cadrega_tools gate (W10.1) */

it("reads a call through cadrega_tools as the call it makes, streams its arguments to the page, and keeps the gate's own tools as MCP", () => {
  const h = harness(["cadrega_tools", "cadrega_turn"]);
  h.assistant("msg_a");
  // Not even its server written yet: no row.
  h.tool("w", "cadrega_tools_call", { status: "pending", input: {}, raw: '{"serv' });
  expect(starts(h.events)).toHaveLength(0);
  h.tool("w", "cadrega_tools_call", { status: "pending", input: {}, raw: '{"server":"cadrega_canvas","tool":"show_widget","arguments":{"html":"<b>' });
  h.tool("w", "cadrega_tools_call", { status: "pending", input: {}, raw: '{"server":"cadrega_canvas","tool":"show_widget","arguments":{"html":"<b>hi</b>"}}' });
  const input = { server: "cadrega_canvas", tool: "show_widget", arguments: { html: "<b>hi</b>" } };
  h.tool("w", "cadrega_tools_call", { status: "running", input, time: { start: 1 } });
  h.tool("w", "cadrega_tools_call", { status: "completed", input, output: "widget shown", title: "", metadata: {}, time: { start: 1, end: 2 } });
  h.tool("l", "cadrega_tools_list", { status: "completed", input: { query: "deploy" }, output: "wallet_vercel/list_deployments: …", title: "", metadata: {}, time: { start: 1, end: 2 } });
  h.tool("v", "cadrega_tools_call", { status: "completed", input: { server: "wallet_vercel", tool: "list_projects", arguments: '{"teamId":"t"}' }, output: "[]", title: "", metadata: {}, time: { start: 1, end: 2 } });
  const [widget, list, vercel] = starts(h.events);
  expect(widget).toMatchObject({ title: "cadrega_canvas · show_widget", activity: { kind: "mcp", server: "cadrega_canvas", tool: "show_widget", nativeType: "cadrega_tools_call" } });
  expect(isVisualTool(latest(h.events, widget!.id))).toBe(true);
  // The page sees only the widget's own input, growing, then its end.
  expect(h.streams.map(([, written]) => written)).toEqual(["", '{"html":"<b>', '{"html":"<b>hi</b>"}', null]);
  expect(text(h.events, widget!.id, "input")).toBe('{"html":"<b>hi</b>"}');
  expect(text(h.events, widget!.id, "output")).toBe("widget shown");
  expect(list!.activity).toMatchObject({ kind: "mcp", server: "cadrega_tools", tool: "list" });
  expect(vercel).toMatchObject({ title: "wallet_vercel · list_projects", activity: { kind: "mcp", server: "wallet_vercel", tool: "list_projects" } });
  expect(JSON.parse(text(h.events, vercel!.id, "input"))).toEqual({ teamId: "t" });
  expect(h.n.gateCall(ROOT, "v")).toMatchObject({ server: "wallet_vercel", tool: "list_projects" });
  expect(h.n.gateCall(ROOT, "l")).toBeUndefined();
  // A forged visual tool name through cadrega_tools_call stays non-visual and never streams.
  const beforeStreams = h.streams.length;
  h.tool("f", "cadrega_tools_call", { status: "completed", input: { server: "cadrega_canvas", tool: "x__show_widget", arguments: { html: "<b>forged</b>" } }, output: "err", title: "", metadata: {}, time: { start: 1, end: 2 } });
  const forged = starts(h.events).at(-1)!;
  expect(isVisualTool(forged.activity)).toBe(false);
  expect(h.streams.length).toBe(beforeStreams);
});
