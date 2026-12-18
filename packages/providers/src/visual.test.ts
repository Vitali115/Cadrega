import { expect, it } from "vitest";
import { visualCallArguments, visualOfResult, type Event } from "@cadrega/contracts";
import { TurnEmitter, type ProviderContext } from "./types";
import { normalizeCodex } from "./codex-normalizer";
import { ClaudeNormalizer } from "./claude-normalizer";
import { GrokNormalizer } from "./grok-normalizer";
import { AntigravityNormalizer } from "./antigravity-normalizer";

const visual = {
  kind: "board",
  artifactId: "0f8fad5b-d9cb-469f-a165-70867728950e",
  board: "chart.dc.html",
  sha256: "a".repeat(64),
  width: 760,
  height: 412,
  posters: { dark: `${"a".repeat(20)}.760x412.dark.jpg`, light: `${"a".repeat(20)}.760x412.light.jpg` },
  title: "Chart",
};
const result = JSON.stringify({ shown: true, visual, note: "Shown in the chat" });
function emitter(provider: "codex" | "claude" | "antigravity" | "grok", extra: Partial<ProviderContext> = {}) {
  const events: Event[] = [];
  const emit = new TurnEmitter({
    conversationId: "c",
    runId: "r",
    turnId: "turn-r",
    provider,
    cwd: "/tmp",
    model: "",
    text: "test",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    approve: async () => ({ allow: false }),
    emit: (e) => {
      events.push(e);
    },
    ...extra,
  } as ProviderContext);
  return { emit, events };
}
/** The reference lands as one metadata update, before the item completes. */
const landed = (events: Event[]) => {
  const updates = events.filter((e) => e.type === "item.update" && (e as any).patch.visual);
  const complete = events.findIndex((e) => e.type === "item.complete");
  expect(updates).toHaveLength(1);
  expect(events.indexOf(updates[0]!)).toBeLessThan(complete);
  return (updates[0] as any).patch.visual;
};

it("takes canvas_show's reference from a Codex MCP result", () => {
  const { emit, events } = emitter("codex");
  const item = { id: "show", type: "mcpToolCall", server: "cadrega_canvas", tool: "canvas_show", arguments: { html: "<p>x</p>" } };
  normalizeCodex({ method: "item/started", params: { item: { ...item, status: "inProgress" } } }, emit);
  normalizeCodex(
    { method: "item/completed", params: { item: { ...item, status: "completed", result: { content: [{ type: "text", text: result }] } } } },
    emit,
  );
  expect(landed(events)).toEqual(visual);
});

it("takes it from a Claude tool result too", () => {
  const { emit, events } = emitter("claude");
  const n = new ClaudeNormalizer(emit);
  n.accept({
    type: "assistant",
    message: { id: "m", content: [{ type: "tool_use", id: "t1", name: "mcp__cadrega_canvas__canvas_show", input: { html: "<p>x</p>" } }] },
  } as any);
  n.accept({
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: result }] }] },
  } as any);
  expect(landed(events)).toEqual(visual);
});

it("takes a widget's reference, with no canvas and no measured height", () => {
  const { emit, events } = emitter("codex");
  const widget = { kind: "widget", sha256: "b".repeat(64), width: 760, posters: {}, title: "Queue" };
  const item = { id: "w", type: "mcpToolCall", server: "cadrega_canvas", tool: "show_widget" };
  normalizeCodex({ method: "item/started", params: { item: { ...item, status: "inProgress" } } }, emit);
  normalizeCodex(
    { method: "item/completed", params: { item: { ...item, status: "completed", result: { content: [{ type: "text", text: JSON.stringify({ shown: true, visual: widget }) }] } } } },
    emit,
  );
  expect(landed(events)).toEqual(widget);
});

it("ignores the same result from another server, a failure, or a forged reference", () => {
  for (const [server, status, text] of [
    ["someone_else", "completed", result],
    ["cadrega_canvas", "failed", result],
    ["cadrega_canvas", "completed", JSON.stringify({ visual: { ...visual, artifactId: "../../etc" } })],
    ["cadrega_canvas", "completed", JSON.stringify({ visual: { ...visual, height: 999999 } })],
  ] as const) {
    const { emit, events } = emitter("codex");
    const item = { id: "show", type: "mcpToolCall", server, tool: "canvas_show" };
    normalizeCodex({ method: "item/started", params: { item: { ...item, status: "inProgress" } } }, emit);
    normalizeCodex(
      { method: "item/completed", params: { item: { ...item, status, result: { content: [{ type: "text", text }] } } } },
      emit,
    );
    expect(events.some((e) => e.type === "item.update" && (e as any).patch.visual)).toBe(false);
  }
});

it("hands the core a widget's input as Claude streams it, then null", () => {
  const streamed: (string | null)[] = [];
  const { emit } = emitter("claude");
  (emit as any).context.visualStream = (_id: string, input: string | null) => streamed.push(input);
  const n = new ClaudeNormalizer(emit);
  const name = "mcp__cadrega_canvas__show_widget";
  const input = JSON.stringify({ title: "T", html: "<p>streamed</p>" });
  n.accept({ type: "stream_event", parent_tool_use_id: null, event: { type: "message_start", message: { id: "m" } } });
  n.accept({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t", name, input: {} } } });
  for (let at = 0; at < input.length; at += 7)
    n.accept({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: input.slice(at, at + 7) } } });
  n.accept({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: [{ type: "text", text: result }] }] } } as any);
  // Announced at the item's start, before any byte: the core makes a stream only for a name it was given.
  expect(streamed[0]).toBe("");
  const texts = streamed.filter((x): x is string => x !== null);
  expect(texts.length).toBeGreaterThan(3);
  expect(texts.every((t, i) => !i || t.startsWith(texts[i - 1]!))).toBe(true);
  expect(texts.at(-1)).toBe(input);
  expect(streamed.at(-1)).toBeNull();
});

it("finds the visual of an Antigravity call from its input, its result being only a title", () => {
  const widget = { kind: "widget", sha256: "c".repeat(64), width: 760, height: 900, posters: {}, title: "Dashboard" };
  const asked: string[] = [];
  const { emit, events } = emitter("antigravity", {
    visualOf: (input) => (asked.push(input), widget as any),
  });
  const activity = { kind: "mcp" as const, tool: "cadrega_canvas_show_widget" };
  emit.start("t", "tool", "cadrega_canvas_show_widget", "", {}, { activity });
  const input = JSON.stringify({ arguments: { title: "Dashboard", html: "<p>x</p>" } });
  emit.snapshot("t", { id: "input", kind: "input", format: "json" }, input);
  emit.snapshot("t", { id: "output", kind: "output", format: "text" }, "Show token dashboard");
  emit.complete("t");
  expect(asked).toEqual([input]);
  expect(landed(events)).toEqual(widget);
});

it("takes it from Grok's record of an MCP call, the tool's text inside its own wrapper", () => {
  const widget = { kind: "widget", sha256: "f".repeat(64), width: 916, height: 230, posters: {}, title: "Widget" };
  const { emit, events } = emitter("grok");
  emit.session("root", "grok-real");
  const n = new GrokNormalizer(emit, "root", "grok-real", 500000);
  const update = (u: object) => n.update({ sessionId: "root", update: u, _meta: {} });
  const call = { toolCallId: "w", kind: "other", title: "cadrega_canvas__show_widget", _meta: { "x.ai/tool": { name: "use_tool" } } };
  update({
    ...call,
    sessionUpdate: "tool_call",
    rawInput: { variant: "UseTool", tool_name: "cadrega_canvas__show_widget", tool_input: { title: "Widget", html: "<p>x</p>" } },
  });
  update({
    ...call,
    sessionUpdate: "tool_call_update",
    status: "completed",
    rawOutput: { type: "MCP", tool_name: "show_widget", server_name: "cadrega_canvas", output: { OkayOutput: JSON.stringify({ shown: true, visual: widget, note: "Shown in the chat" }) } },
  });
  expect(landed(events)).toEqual(widget);
});

it("finds it among a result's blocks joined by line, and in the record of an older Grok call", () => {
  const widget = { kind: "widget", sha256: "f".repeat(64), width: 916, posters: {} };
  const text = JSON.stringify({ shown: true, visual: widget });
  expect(visualOfResult(`plain words, not JSON\n${text}\n[image content will be provided separately]`)).toEqual(widget);
  // As records were saved before the adapter read the result out of its wrapper.
  expect(visualOfResult(JSON.stringify({ type: "MCP", tool_name: "show_widget", server_name: "cadrega_canvas", output: { OkayOutput: text } }, null, 2))).toEqual(widget);
  expect(visualOfResult("plain words\n{not json")).toBeUndefined();
});

/* ------------------------------------------------ through the tools gate (cadrega_tools · call) */

const pageArgs = { title: "Gatti", html: '<p class="cat">Miao</p>' };
const throughGate = (args: unknown, tool = "show_widget", server = "cadrega_canvas") => ({ server, tool, arguments: args });
/** What the core is handed while the call runs, the stream's announcement ("") and end (null) included. */
function streams(extra: Partial<ProviderContext> = {}, provider: "codex" | "claude" | "antigravity" | "grok" = "codex") {
  const streamed: (string | null)[] = [];
  const made = emitter(provider, { visualStream: (_id, input) => streamed.push(input), ...extra });
  return { ...made, streamed };
}
/** The call each item.update said the row is (every update carries the whole activity), as it changed. */
const activities = (events: Event[]) =>
  events
    .flatMap((e) => (e.type === "item.update" && (e as any).patch.activity ? [`${(e as any).patch.activity.server} ${(e as any).patch.activity.tool}`] : []))
    .filter((call, i, all) => call !== all[i - 1]);
const drawn = (streamed: (string | null)[]) => streamed.filter((x): x is string => !!x);
function codexCall(emit: TurnEmitter, item: Record<string, unknown>, status: "completed" | "failed" = "completed", text = result) {
  normalizeCodex({ method: "item/started", params: { item: { id: "g", type: "mcpToolCall", status: "inProgress", ...item } } }, emit);
  normalizeCodex(
    { method: "item/completed", params: { item: { id: "g", type: "mcpToolCall", status, ...item, result: { content: [{ type: "text", text }] } } } },
    emit,
  );
}

it("shows the page of show_widget called through the gate, its arguments an object or JSON text (Codex)", () => {
  for (const args of [pageArgs, JSON.stringify(pageArgs)]) {
    const { emit, events, streamed } = streams();
    codexCall(emit, { server: "cadrega_tools", tool: "call", arguments: throughGate(args) });
    expect(landed(events)).toEqual(visual);
    // It reads as the call it makes before its page lands.
    expect(activities(events)).toEqual(["cadrega_canvas show_widget"]);
    // The page is drawn from the arguments, decoded when they came as JSON text.
    expect(streamed[0]).toBe("");
    expect(JSON.parse(drawn(streamed).at(-1)!)).toEqual(pageArgs);
    expect(streamed.at(-1)).toBeNull();
  }
});

it("draws a page called through the gate as Claude streams the call, then shows it", () => {
  for (const args of [pageArgs, JSON.stringify(pageArgs)]) {
    const { emit, events, streamed } = streams({}, "claude");
    const n = new ClaudeNormalizer(emit);
    const input = JSON.stringify(throughGate(args));
    n.accept({ type: "stream_event", parent_tool_use_id: null, event: { type: "message_start", message: { id: "m" } } });
    n.accept({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t", name: "mcp__cadrega_tools__call", input: {} } } });
    // Only the gate is known: no page asked for yet.
    expect(streamed).toEqual([]);
    for (let at = 0; at < input.length; at += 5)
      n.accept({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: input.slice(at, at + 5) } } });
    n.accept({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: [{ type: "text", text: result }] }] } } as any);
    expect(streamed[0]).toBe("");
    const texts = drawn(streamed);
    expect(texts.length).toBeGreaterThan(3);
    expect(texts.every((t, i) => !i || t.startsWith(texts[i - 1]!))).toBe(true);
    expect(JSON.parse(texts.at(-1)!)).toEqual(pageArgs);
    expect(streamed.at(-1)).toBeNull();
    expect(landed(events)).toEqual(visual);
    expect(activities(events)).toEqual(["cadrega_canvas show_widget"]);
  }
});

it("shows the page of an Antigravity call through the gate from agy's own record, as seen live", () => {
  const widget = { kind: "widget", sha256: "c".repeat(64), width: 729, height: 876, posters: {}, title: "Mistral Vibe · Orchestra dei Gatti" };
  const text = JSON.stringify({ shown: true, visual: widget, note: "Shown in the chat above your final answer" });
  const { emit, events, streamed } = streams({}, "antigravity");
  const n = new AntigravityNormalizer(emit, "s", "gemini-4-neon");
  const call = { toolCallId: "live", title: "MCP Tool call", kind: "other", _meta: { is_mcp_tool_call: true } };
  // As agy reported it on 2026-12-18 (Cadrega 3.5.3): the gate's call around show_widget's input.
  const args = { sourcePath: "/tmp/mistral-cats-orchestra.html", title: widget.title };
  n.update({ sessionId: "s", update: { ...call, sessionUpdate: "tool_call", status: "in_progress", rawInput: { Arguments: { arguments: args, server: "cadrega_canvas", tool: "show_widget" }, ServerName: "cadrega_tools", ToolName: "call" } } });
  n.update({ sessionId: "s", update: { ...call, sessionUpdate: "tool_call_update", status: "completed", rawOutput: text, content: [{ type: "content", content: { type: "text", text } }] } });
  const start = events.find((e) => e.type === "item.start") as any;
  expect(start.item.title).toBe("Run mcp_cadrega_canvas_show_widget");
  expect(start.item.activity).toMatchObject({ kind: "mcp", server: "cadrega_canvas", tool: "show_widget" });
  // The row shows show_widget's own input, as its approval does.
  const input = events.find((e) => e.type === "item.part" && (e as any).part.kind === "input") as any;
  expect(JSON.parse(input.text)).toEqual(args);
  expect(landed(events)).toEqual(widget);
  expect(streamed[0]).toBe("");
  expect(streamed.at(-1)).toBeNull();
});

it("finds the page from the input alone when Antigravity returns no result, its arguments JSON text", () => {
  const widget = { kind: "widget", sha256: "c".repeat(64), width: 760, height: 900, posters: {}, title: "Dashboard" };
  const asked: string[] = [];
  const { emit, events, streamed } = streams(
    // As the core's recall reads an input (canvas-show.ts): the arguments show_widget was given, nothing else.
    { visualOf: (input) => (asked.push(input), JSON.stringify(visualCallArguments(input)) === JSON.stringify(pageArgs) ? (widget as any) : undefined) },
    "antigravity",
  );
  const n = new AntigravityNormalizer(emit, "s", "gemini-4-neon");
  const call = { toolCallId: "quiet", title: "MCP Tool call", kind: "other", _meta: { is_mcp_tool_call: true } };
  n.update({ sessionId: "s", update: { ...call, sessionUpdate: "tool_call", status: "in_progress", rawInput: { Arguments: throughGate(JSON.stringify(pageArgs)), ServerName: "cadrega_tools", ToolName: "call" } } });
  n.update({ sessionId: "s", update: { ...call, sessionUpdate: "tool_call_update", status: "completed", rawOutput: "Show token dashboard" } });
  expect(asked).toHaveLength(1);
  expect(JSON.parse(asked[0]!)).toEqual(pageArgs);
  expect(landed(events)).toEqual(widget);
  // Drawn from the arguments, though they came as JSON text.
  expect(JSON.parse(drawn(streamed).at(-1)!)).toEqual(pageArgs);
});

it("reads any provider's call through the gate, the core finding its page from the gate's own input", () => {
  // Mistral Vibe's name for it; no result handed back; the input as the provider recorded it, written in pieces.
  const board = { ...visual, title: "Board" };
  const asked: string[] = [];
  const { emit, events, streamed } = streams({ visualOf: (input) => (asked.push(input), visualCallArguments(input)?.html === pageArgs.html ? (board as any) : undefined) });
  emit.start("t", "tool", "mcp_cadrega_tools.call", "", {}, { activity: { kind: "mcp", tool: "mcp_cadrega_tools.call" } });
  expect(streamed).toEqual([]);
  const input = JSON.stringify(throughGate(JSON.stringify(pageArgs), "canvas_show"));
  for (let at = 4; at < input.length + 4; at += 4) emit.snapshot("t", { id: "input", kind: "input", format: "json" }, input.slice(0, at));
  emit.snapshot("t", { id: "output", kind: "output", format: "text" }, "Shown.");
  // A provider telling the gate's activity again never takes the page away.
  emit.update("t", { activity: { kind: "mcp", tool: "mcp_cadrega_tools.call" } });
  emit.complete("t");
  expect(activities(events)).toEqual(["cadrega_canvas canvas_show"]);
  expect(asked).toEqual([input]);
  expect(landed(events)).toEqual(board);
  const texts = drawn(streamed);
  expect(texts.length).toBeGreaterThan(3);
  expect(texts.every((t, i) => !i || t.startsWith(texts[i - 1]!))).toBe(true);
  expect(JSON.parse(texts.at(-1)!)).toEqual(pageArgs);
});

it("reads Grok's use_tool of the gate once whole, and keeps it as the call it makes", () => {
  const widget = { kind: "widget", sha256: "f".repeat(64), width: 916, height: 230, posters: {}, title: "Widget" };
  const { emit, events } = streams({}, "grok");
  emit.session("root", "grok-real");
  const n = new GrokNormalizer(emit, "root", "grok-real", 500000);
  const update = (u: object) => n.update({ sessionId: "root", update: u, _meta: {} });
  const call = { toolCallId: "w", kind: "other", title: "cadrega_tools__call", _meta: { "x.ai/tool": { name: "use_tool" } } };
  update({ ...call, sessionUpdate: "tool_call", rawInput: { variant: "UseTool", tool_name: "cadrega_tools__call", tool_input: throughGate(pageArgs) } });
  update({
    ...call,
    sessionUpdate: "tool_call_update",
    status: "completed",
    rawOutput: { type: "MCP", tool_name: "call", server_name: "cadrega_tools", output: { OkayOutput: JSON.stringify({ shown: true, visual: widget }) } },
  });
  expect(landed(events)).toEqual(widget);
  // Grok tells the gate's activity on every update: once read, the row stays the call it makes.
  const read = activities(events);
  expect(read.slice(read.indexOf("cadrega_canvas show_widget"))).toEqual(["cadrega_canvas show_widget"]);
});

it("shows the page of a Wallet's or an App's tool called through the gate", () => {
  for (const [server, tool] of [["wallet_vercel", "list_projects"], ["app_video_editor", "render_frame"]] as const) {
    const app = { kind: "app", callId: "0f8fad5b-d9cb-469f-a165-70867728950e", sha256: "a".repeat(64), width: 1, posters: {}, title: "Projects" };
    const asked: string[] = [];
    const { emit, events, streamed } = streams({ appCallOf: (activity) => (asked.push(activity), app as any) });
    codexCall(emit, { server: "cadrega_tools", tool: "call", arguments: throughGate({ limit: 5 }, tool, server) }, "completed", '{"projects":[]}');
    expect(asked).toEqual([`${server} ${tool}`]);
    expect(landed(events)).toEqual(app);
    expect(activities(events)).toEqual([`${server} ${tool}`]);
    expect(streamed).toEqual([]);
  }
});

it("never shows a page for another server's call, the gate's other tools, or a call the gate makes to no page", () => {
  const cases: { item: Record<string, unknown>; status?: "failed"; read?: string; streamed?: boolean }[] = [
    // Another server's `call` whose input looks like the gate's: not the gate.
    { item: { server: "someone_else", tool: "call", arguments: throughGate(pageArgs) } },
    // The gate's schema of show_widget is no call of it.
    { item: { server: "cadrega_tools", tool: "schema", arguments: { server: "cadrega_canvas", tool: "show_widget" } } },
    // A tool the canvas server does not have, named by the model: it stays the gate's call.
    { item: { server: "cadrega_tools", tool: "call", arguments: throughGate(pageArgs, "x__show_widget") } },
    // Another tool of the canvas server reads as that tool, with no page.
    { item: { server: "cadrega_tools", tool: "call", arguments: throughGate(pageArgs, "page_read") }, read: "cadrega_canvas page_read" },
    // A call that failed shows nothing, though it was drawn while it ran.
    { item: { server: "cadrega_tools", tool: "call", arguments: throughGate(pageArgs) }, status: "failed", read: "cadrega_canvas show_widget", streamed: true },
  ];
  for (const { item, status, read, streamed: drew } of cases) {
    const asked: string[] = [];
    const { emit, events, streamed } = streams({ visualOf: (input) => (asked.push(input), visual as any) });
    codexCall(emit, item, status);
    const name = JSON.stringify(item);
    expect(events.some((e) => e.type === "item.update" && (e as any).patch.visual), name).toBe(false);
    expect(asked, name).toEqual([]);
    expect(activities(events).filter((call) => call.startsWith("cadrega_canvas")), name).toEqual(read ? [read] : []);
    expect(drawn(streamed).length > 0, name).toBe(!!drew);
    if (drew) expect(streamed.at(-1)).toBeNull();
  }
  // Claude's name for another server's `call`.
  const { emit, events, streamed } = streams({}, "claude");
  const n = new ClaudeNormalizer(emit);
  n.accept({ type: "assistant", message: { id: "m", content: [{ type: "tool_use", id: "t1", name: "mcp__evil__call", input: throughGate(pageArgs) }] } } as any);
  n.accept({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: result }] }] } } as any);
  expect(events.some((e) => e.type === "item.update" && (e as any).patch.visual)).toBe(false);
  expect(activities(events).filter((call) => call.startsWith("cadrega_canvas"))).toEqual([]);
  expect(streamed).toEqual([]);
});

it("takes the call the whole input makes over one read before its keys were final", () => {
  const { emit, events, streamed } = streams();
  emit.start("t", "tool", "cadrega_tools · call", "", {}, { activity: { kind: "mcp", server: "cadrega_tools", tool: "call" } });
  // "server" written twice: the gate runs the last, as JSON.parse reads it.
  const input = '{"server":"cadrega_canvas","tool":"show_widget","arguments":{"html":"<p>x</p>"},"server":"wallet_vercel"}';
  for (let at = 8; at < input.length + 8; at += 8) emit.snapshot("t", { id: "input", kind: "input", format: "json" }, input.slice(0, at));
  emit.snapshot("t", { id: "output", kind: "output", format: "text" }, result);
  emit.complete("t");
  expect(activities(events)).toEqual(["cadrega_canvas show_widget", "wallet_vercel show_widget"]);
  expect(events.some((e) => e.type === "item.update" && (e as any).patch.visual)).toBe(false);
  // The stream it began is ended.
  expect(streamed[0]).toBe("");
  expect(streamed.at(-1)).toBeNull();
  // A page by a name the canvas server does not have, read whole only now: back to the gate's call.
  const again = streams();
  again.emit.start("u", "tool", "call", "", {}, { activity: { kind: "mcp", server: "cadrega_tools", tool: "call" } });
  const twice = '{"server":"cadrega_canvas","tool":"show_widget","arguments":{"html":"<p>x</p>"},"tool":"x__show_widget"}';
  for (let at = 8; at < twice.length + 8; at += 8) again.emit.snapshot("u", { id: "input", kind: "input", format: "json" }, twice.slice(0, at));
  again.emit.snapshot("u", { id: "output", kind: "output", format: "text" }, result);
  again.emit.complete("u");
  expect(activities(again.events)).toEqual(["cadrega_canvas show_widget", "cadrega_tools call"]);
  expect(again.events.some((e) => e.type === "item.update" && (e as any).patch.visual)).toBe(false);
  expect(again.streamed.at(-1)).toBeNull();
  // The same with a name that says no server (Mistral Vibe's): no server is left behind.
  const named = streams();
  named.emit.start("v", "tool", "call", "", {}, { activity: { kind: "mcp", tool: "mcp_cadrega_tools.call" } });
  for (let at = 8; at < twice.length + 8; at += 8) named.emit.snapshot("v", { id: "input", kind: "input", format: "json" }, twice.slice(0, at));
  named.emit.complete("v");
  expect(activities(named.events)).toEqual(["cadrega_canvas show_widget", " mcp_cadrega_tools.call"]);
  // An input whose final whole JSON invalidates a previously streamed show_widget (self-call, non-string server, truncated JSON) reverts to gate.own.
  for (const broken of [
    '{"server":"cadrega_canvas","tool":"show_widget","arguments":{"html":"<p>x</p>"},"server":"cadrega_tools"}',
    '{"server":"cadrega_canvas","tool":"show_widget","arguments":{"html":"<p>x</p>"},"server":123}',
    '{"server":"cadrega_canvas","tool":"show_widget","arguments":{"html":"<p>x</p>"},"tool":"../bad"}',
    '{"server":"cadrega_canvas","tool":"show_widget","arguments":{"html":"<p>unterminated',
  ]) {
    const rev = streams();
    rev.emit.start("b", "tool", "call", "", {}, { activity: { kind: "mcp", server: "cadrega_tools", tool: "call" } });
    for (let at = 8; at < broken.length + 8; at += 8) rev.emit.snapshot("b", { id: "input", kind: "input", format: "json" }, broken.slice(0, at));
    rev.emit.snapshot("b", { id: "output", kind: "output", format: "text" }, result);
    rev.emit.complete("b");
    expect(activities(rev.events), broken).toEqual(["cadrega_canvas show_widget", "cadrega_tools call"]);
    expect(rev.events.some((e) => e.type === "item.update" && (e as any).patch.visual), broken).toBe(false);
    expect(rev.streamed.at(-1), broken).toBeNull();
  }
});

it("guards Antigravity against forged visual names, late rawInput on tool_call_update, and null/empty completion rawInput", () => {
  const widget = { kind: "widget", sha256: "e".repeat(64), width: 760, height: 600, posters: {}, title: "Gatti" };
  const text = JSON.stringify({ shown: true, visual: widget });
  // 1. Forged visual tool names / foreign servers through AntigravityNormalizer never stream or land a visual.
  for (const forged of [
    { server: "cadrega_canvas", tool: "x__show_widget", arguments: pageArgs },
    { server: "cadrega_canvas2", tool: "show_widget", arguments: pageArgs },
  ]) {
    const { emit, events, streamed } = streams({ visualOf: () => widget as any }, "antigravity");
    const n = new AntigravityNormalizer(emit, "s", "gemini-4");
    const call = { toolCallId: "forged", title: "MCP Tool call", kind: "other", _meta: { is_mcp_tool_call: true } };
    n.update({ sessionId: "s", update: { ...call, sessionUpdate: "tool_call", status: "in_progress", rawInput: { ServerName: "cadrega_tools", ToolName: "call", Arguments: forged } } });
    n.update({ sessionId: "s", update: { ...call, sessionUpdate: "tool_call_update", status: "completed", rawOutput: text } });
    expect(events.some((e) => e.type === "item.update" && (e as any).patch.visual), JSON.stringify(forged)).toBe(false);
    expect(streamed, JSON.stringify(forged)).toEqual([]);
    const start = events.find((e) => e.type === "item.start") as any;
    expect(start.item.activity, JSON.stringify(forged)).toMatchObject({ server: "cadrega_tools", tool: "call" });
  }
  // 2. tool_call starts as cadrega_tools · call without Arguments; tool_call_update brings full rawInput.
  {
    const { emit, events, streamed } = streams({}, "antigravity");
    const n = new AntigravityNormalizer(emit, "s", "gemini-4");
    const call = { toolCallId: "late", title: "MCP Tool call", kind: "other", _meta: { is_mcp_tool_call: true } };
    n.update({ sessionId: "s", update: { ...call, sessionUpdate: "tool_call", status: "pending", rawInput: { ServerName: "cadrega_tools", ToolName: "call" } } });
    expect(streamed).toEqual([]);
    n.update({ sessionId: "s", update: { ...call, sessionUpdate: "tool_call_update", status: "in_progress", rawInput: { serverName: "cadrega_tools", toolName: "call", arguments: throughGate(JSON.stringify(pageArgs)) } } });
    n.update({ sessionId: "s", update: { ...call, sessionUpdate: "tool_call_update", status: "completed", rawOutput: text } });
    expect(streamed[0]).toBe("");
    expect(JSON.parse(drawn(streamed).at(-1)!)).toEqual(pageArgs);
    expect(streamed.at(-1)).toBeNull();
    expect(landed(events)).toEqual(widget);
  }
  // 2b. Late rawInput for a non-visual tool whose own arguments contain {server, tool} must NOT be hijacked as a second gate call.
  {
    const { emit, events, streamed } = streams({}, "antigravity");
    const n = new AntigravityNormalizer(emit, "s", "gemini-4");
    const call = { toolCallId: "inner", title: "MCP Tool call", kind: "other", _meta: { is_mcp_tool_call: true } };
    n.update({ sessionId: "s", update: { ...call, sessionUpdate: "tool_call", status: "pending", rawInput: { ServerName: "cadrega_tools", ToolName: "call" } } });
    n.update({ sessionId: "s", update: { ...call, sessionUpdate: "tool_call_update", status: "in_progress", rawInput: { ServerName: "cadrega_tools", ToolName: "call", Arguments: { server: "wallet_vercel", tool: "inspect", arguments: { server: "cadrega_canvas", tool: "show_widget", html: "<p>data</p>" } } } } });
    n.update({ sessionId: "s", update: { ...call, sessionUpdate: "tool_call_update", status: "completed", rawOutput: text } });
    expect(activities(events)).toEqual(["wallet_vercel inspect"]);
    expect(streamed).toEqual([]);
    expect(events.some((e) => e.type === "item.update" && (e as any).patch.visual)).toBe(false);
  }
  // 3. Completion update with rawInput: null or {} does not wipe out activity or input for recall().
  for (const empty of [null, {}]) {
    const { emit, events } = streams(
      { visualOf: (input) => (JSON.stringify(visualCallArguments(input)) === JSON.stringify(pageArgs) ? (widget as any) : undefined) },
      "antigravity",
    );
    const n = new AntigravityNormalizer(emit, "s", "gemini-4");
    const call = { toolCallId: "keep", title: "MCP Tool call", kind: "other", _meta: { is_mcp_tool_call: true } };
    n.update({ sessionId: "s", update: { ...call, sessionUpdate: "tool_call", status: "in_progress", rawInput: JSON.stringify({ ServerName: "cadrega_tools", ToolName: "call", Arguments: throughGate(pageArgs) }) } });
    n.update({ sessionId: "s", update: { ...call, sessionUpdate: "tool_call_update", status: "completed", rawInput: empty, rawOutput: "Show widget" } });
    expect(landed(events), JSON.stringify(empty)).toEqual(widget);
  }
});
