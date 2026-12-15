import { expect, it } from "vitest";
import { visualOfResult, type Event } from "@cadrega/contracts";
import { TurnEmitter, type ProviderContext } from "./types";
import { normalizeCodex } from "./codex-normalizer";
import { ClaudeNormalizer } from "./claude-normalizer";
import { GrokNormalizer } from "./grok-normalizer";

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
