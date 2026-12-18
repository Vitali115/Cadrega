/**
 * A call through the tools gate (cadrega_tools · call) is the call it makes (visual.ts): its names
 * across providers, its input however a provider records it, and its arguments as they are written.
 */
import { expect, it } from "vitest";
import {
  isToolsGateCall,
  isVisualCall,
  isVisualTool,
  isWalletTool,
  toolsGateActivity,
  toolsGateCall,
  ToolsGateInput,
  visualCallArguments,
} from "./visual";

const args = { title: "Gatti", html: '<p class="x">Ciao "mondo"\n</p>' };
const gate = { server: "cadrega_canvas", tool: "show_widget", arguments: args };

it("knows the gate's call by every provider's name for it, and nothing else", () => {
  for (const activity of [
    { kind: "mcp", server: "cadrega_tools", tool: "call" }, // Codex, agy's ServerName/ToolName
    { kind: "mcp", server: "cadrega_tools", tool: "mcp__cadrega_tools__call" }, // Claude
    { kind: "mcp", tool: "mcp_cadrega_tools_call" }, // the agy CLI
    { kind: "mcp", tool: "cadrega_tools_call" }, // OpenCode
    { kind: "mcp", server: "cadrega_tools", tool: "cadrega_tools__call" }, // Grok
    { kind: "mcp", tool: "mcp_cadrega_tools.call" }, // Mistral Vibe
    { kind: "tool", tool: "cadrega_tools_call" },
  ] as const)
    expect(isToolsGateCall(activity), JSON.stringify(activity)).toBe(true);
  for (const activity of [
    { kind: "mcp", server: "cadrega_tools", tool: "list" },
    { kind: "mcp", server: "cadrega_tools", tool: "schema" },
    { kind: "mcp", tool: "mcp_cadrega_tools_schema" },
    { kind: "mcp", server: "someone_else", tool: "call" },
    { kind: "mcp", server: "evil", tool: "mcp__cadrega_tools__call" },
    { kind: "mcp", tool: "mcp__evil__call" },
    { kind: "mcp", tool: "cadrega_toolsXcall" },
    { kind: "mcp", tool: "xcadrega_tools_call" },
    { kind: "command", tool: "cadrega_tools_call" },
    { kind: "mcp", server: "cadrega_canvas", tool: "show_widget" },
  ] as const)
    expect(isToolsGateCall(activity), JSON.stringify(activity)).toBe(false);
  expect(isToolsGateCall(undefined)).toBe(false);
});

it("reads the call a gate's input makes, however it was recorded, and only a well-named one", () => {
  const call = { server: "cadrega_canvas", tool: "show_widget", arguments: args };
  expect(toolsGateCall(gate)).toEqual(call);
  expect(toolsGateCall(JSON.stringify(gate))).toEqual(call);
  // A model may send the arguments as JSON text: the same input.
  expect(toolsGateCall({ ...gate, arguments: JSON.stringify(args) })).toEqual(call);
  // agy's own record of an MCP call, as seen live on 2026-12-18; its Arguments as text too.
  expect(toolsGateCall({ Arguments: gate, ServerName: "cadrega_tools", ToolName: "call" })).toEqual(call);
  expect(toolsGateCall({ Arguments: JSON.stringify({ ...gate, arguments: JSON.stringify(args) }), ServerName: "cadrega_tools", ToolName: "call" })).toEqual(call);
  // Grok's use_tool of the gate's call.
  expect(toolsGateCall({ variant: "UseTool", tool_name: "cadrega_tools__call", tool_input: gate })).toEqual(call);
  // Arguments that are not an object's JSON stay as given: the gate refuses them, nothing is shown.
  expect(toolsGateCall({ ...gate, arguments: "<p>not json" })).toEqual({ ...call, arguments: "<p>not json" });
  expect(toolsGateCall({ server: "wallet_vercel", tool: "list_projects" })).toEqual({ server: "wallet_vercel", tool: "list_projects" });
  for (const input of [
    { Arguments: gate, ServerName: "cadrega_tools", ToolName: "schema" },
    { Arguments: gate, ServerName: "cadrega_canvas", ToolName: "show_widget" },
    { variant: "UseTool", tool_name: "evil__call", tool_input: gate },
    { server: "cadrega_tools", tool: "call", arguments: gate },
    { server: "cadrega canvas", tool: "show_widget" },
    { server: "cadrega_canvas", tool: "../show_widget" },
    { server: "cadrega_canvas", tool: "x".repeat(161) },
    { server: "cadrega_canvas" },
    { tool: "show_widget" },
    { arguments: gate },
    [gate],
    "not json",
    null,
  ])
    expect(toolsGateCall(input), JSON.stringify(input)).toBeUndefined();
});

it("reads a gate's call as the tool it runs, never a page by another name", () => {
  const own = { kind: "mcp" as const, server: "cadrega_tools", tool: "call", nativeType: "other" };
  const shown = toolsGateActivity(own, gate);
  expect(shown).toEqual({ kind: "mcp", server: "cadrega_canvas", tool: "show_widget", nativeType: "other" });
  expect(isVisualTool(shown)).toBe(true);
  expect(toolsGateActivity(own, { server: "wallet_vercel", tool: "list_projects" })).toMatchObject({ server: "wallet_vercel", tool: "list_projects" });
  // The canvas server has no such tool: a model wrote it, and it shows no page.
  for (const call of [
    { server: "cadrega_canvas", tool: "x__show_widget" },
    { server: "cadrega_canvas", tool: "cadrega_canvas_show_widget" },
    { server: "cadrega_canvas2", tool: "show_widget" },
    { server: "my.cadrega_canvas", tool: "canvas_show" },
  ])
    expect(toolsGateActivity(own, call), JSON.stringify(call)).toBeUndefined();
  expect(isVisualCall("cadrega_canvas", "canvas_show")).toBe(true);
  expect(isVisualCall("cadrega_canvas", "canvas_show_x")).toBe(false);
});

it("finds the arguments of a page's call in every record of it, and none of another tool's", () => {
  expect(visualCallArguments(JSON.stringify(args))).toEqual(args);
  expect(visualCallArguments(JSON.stringify({ arguments: args }))).toEqual(args);
  expect(visualCallArguments(JSON.stringify({ variant: "UseTool", tool_name: "cadrega_canvas__show_widget", tool_input: args }))).toEqual(args);
  expect(visualCallArguments(JSON.stringify({ Arguments: args, ServerName: "cadrega_canvas", ToolName: "canvas_show" }))).toEqual(args);
  // Through the gate: as most providers record it, its arguments perhaps JSON text, in agy's record, in Grok's.
  expect(visualCallArguments(JSON.stringify(gate))).toEqual(args);
  expect(visualCallArguments(JSON.stringify({ ...gate, arguments: JSON.stringify(args) }))).toEqual(args);
  expect(visualCallArguments(JSON.stringify({ Arguments: { ...gate, arguments: JSON.stringify(args) }, ServerName: "cadrega_tools", ToolName: "call" }))).toEqual(args);
  expect(visualCallArguments(JSON.stringify({ variant: "UseTool", tool_name: "cadrega_tools__call", tool_input: gate }))).toEqual(args);
  for (const input of [
    { ...gate, tool: "page_read" },
    { ...gate, server: "wallet_vercel" },
    { ...gate, tool: "x__show_widget" },
    { Arguments: gate, ServerName: "cadrega_tools", ToolName: "list" },
    { Arguments: args, ServerName: "cadrega_canvas", ToolName: "page_write" },
    { ...gate, arguments: "<p>not json" },
  ])
    expect(visualCallArguments(JSON.stringify(input)), JSON.stringify(input)).toBeUndefined();
  expect(visualCallArguments("{not json")).toBeUndefined();
  expect(visualCallArguments("[1]")).toBeUndefined();
});

/** Feeds `text` in pieces of `size`, whole each time, as a provider streams an input. */
function written(text: string, size: number) {
  const input = new ToolsGateInput();
  const reads: ReturnType<ToolsGateInput["read"]>[] = [];
  for (let at = size; at < text.length + size; at += size) reads.push(input.read(text.slice(0, at)));
  return reads;
}
const grows = (texts: string[]) => texts.every((t, i) => !i || t.startsWith(texts[i - 1]!));

it("reads the call as soon as its server and tool are written, and its object arguments as they grow", () => {
  const raw = JSON.stringify(gate, null, 2);
  // Where the tool's string ends: the call is known from the first text that holds it whole.
  const named = raw.indexOf('"show_widget"') + '"show_widget"'.length;
  for (const size of [1, 3, 7, 64]) {
    const reads = written(raw, size);
    const first = reads.findIndex((r) => r.server !== undefined);
    expect(first).toBe(Math.ceil(named / size) - 1);
    expect(reads[first]).toMatchObject({ server: "cadrega_canvas", tool: "show_widget" });
    expect(reads.slice(0, first).every((r) => r.server === undefined && r.tool === undefined)).toBe(true);
    const texts = reads.flatMap((r) => (r.arguments === undefined ? [] : [r.arguments]));
    expect(texts.length).toBeGreaterThan(raw.length / size / 2 - 2);
    expect(grows(texts)).toBe(true);
    // The object as written, its closing brace included, nothing of the call's own.
    expect(JSON.parse(texts.at(-1)!)).toEqual(args);
  }
});

it("decodes arguments sent as JSON text as they grow, an escape cut in two waiting for its end", () => {
  const raw = JSON.stringify({ server: "cadrega_canvas", tool: "show_widget", arguments: JSON.stringify({ ...args, html: "<b>é☃</b>\\done" }) });
  for (const size of [1, 2, 5, 13]) {
    const texts = written(raw, size).flatMap((r) => (r.arguments === undefined ? [] : [r.arguments]));
    expect(texts.length).toBeGreaterThan(3);
    expect(grows(texts)).toBe(true);
    expect(JSON.parse(texts.at(-1)!)).toEqual({ ...args, html: "<b>é☃</b>\\done" });
  }
  // \u escapes, split anywhere.
  const unicode = '{"server":"cadrega_canvas","tool":"show_widget","arguments":"{\\"html\\":\\"\\u00e9\\u2603\\"}"}';
  for (const size of [1, 3]) {
    const last = written(unicode, size).at(-1)!;
    expect(JSON.parse(last.arguments!)).toEqual({ html: "é☃" });
  }
});

it("knows the call only once whole when its arguments come first, and never from inside them", () => {
  // As a model may write it: the tool's own input names another server and tool, and the call is a Wallet's.
  const raw = JSON.stringify({ arguments: { server: "cadrega_canvas", tool: "show_widget", html: "<p>x</p>" }, server: "wallet_vercel", tool: "list_projects" });
  const reads = written(raw, 3);
  expect(reads.some((r) => r.server === "cadrega_canvas" || r.tool === "show_widget")).toBe(false);
  expect(reads.at(-1)).toMatchObject({ server: "wallet_vercel", tool: "list_projects" });
  expect(JSON.parse(reads.at(-1)!.arguments!)).toEqual({ server: "cadrega_canvas", tool: "show_widget", html: "<p>x</p>" });
});

it("reads a record around the call once it is whole, and starts again on a rewritten input", () => {
  const input = new ToolsGateInput();
  const record = JSON.stringify({ Arguments: { ...gate, arguments: JSON.stringify(args) }, ServerName: "cadrega_tools", ToolName: "call" });
  expect(input.read(record.slice(0, 40))).toEqual({});
  const whole = input.read(record);
  expect(whole).toMatchObject({ server: "cadrega_canvas", tool: "show_widget" });
  expect(JSON.parse(whole.arguments!)).toEqual(args);
  // Rewritten, not extended: read again from its start.
  expect(input.read(JSON.stringify({ server: "wallet_vercel", tool: "list_teams", arguments: {} }))).toEqual({ server: "wallet_vercel", tool: "list_teams", arguments: "{}" });
  for (const text of ['["server"]', '"text"', '{"server": 1, "tool": "x"}', '{"server":"cadrega_tools","tool":"call"}', '{"server":"a b","tool":"x"}', "{oops"])
    expect(new ToolsGateInput().read(text), text).toEqual({});
});

it("handles camelCase records, stringified wrappers, prototype safety, and scanner edge cases", () => {
  const call = { server: "cadrega_canvas", tool: "show_widget", arguments: args };
  // Lowercase camelCase agy record (direct and stringified arguments).
  expect(toolsGateCall({ serverName: "cadrega_tools", toolName: "call", arguments: gate })).toEqual(call);
  expect(toolsGateCall({ serverName: "cadrega_tools", toolName: "call", arguments: JSON.stringify({ ...gate, arguments: JSON.stringify(args) }) })).toEqual(call);
  // Double-wrapped agy records and double-stringified arguments are rejected / left unparsed.
  expect(
    toolsGateCall({
      ServerName: "cadrega_tools",
      ToolName: "call",
      Arguments: { ServerName: "cadrega_tools", ToolName: "call", Arguments: gate },
    }),
  ).toBeUndefined();
  const doubleStr = JSON.stringify(JSON.stringify(args));
  expect(toolsGateCall({ ...gate, arguments: doubleStr })).toEqual({ ...call, arguments: doubleStr });
  expect(visualCallArguments(JSON.stringify({ ...gate, arguments: doubleStr }))).toBeUndefined();
  // Prototype / non-plain object safety.
  expect(toolsGateCall(Object.create({ server: "cadrega_canvas", tool: "show_widget" }))).toBeUndefined();
  expect(toolsGateCall(Object.create({ ServerName: "cadrega_tools", ToolName: "call", Arguments: gate }))).toBeUndefined();
  expect(toolsGateCall(JSON.parse('{"__proto__":{"server":"cadrega_canvas","tool":"show_widget"}}'))).toBeUndefined();
  expect(toolsGateCall(new Date())).toBeUndefined();
  // visualCallArguments: camelCase direct & gated, stringified direct arguments, non-visual Grok rejected.
  expect(visualCallArguments(JSON.stringify({ serverName: "cadrega_canvas", toolName: "show_widget", arguments: JSON.stringify(args) }))).toEqual(args);
  expect(visualCallArguments(JSON.stringify({ serverName: "cadrega_tools", toolName: "call", arguments: { ...gate, arguments: JSON.stringify(args) } }))).toEqual(args);
  expect(visualCallArguments(JSON.stringify({ serverName: "cadrega_canvas", toolName: "page_write", arguments: args }))).toBeUndefined();
  expect(visualCallArguments(JSON.stringify({ arguments: JSON.stringify(args) }))).toEqual(args);
  expect(visualCallArguments(JSON.stringify({ variant: "UseTool", tool_name: "cadrega_canvas__show_widget", tool_input: JSON.stringify(args) }))).toEqual(args);
  expect(visualCallArguments(JSON.stringify({ variant: "UseTool", tool_name: "cadrega_canvas__page_write", tool_input: args }))).toBeUndefined();
  expect(visualCallArguments(JSON.stringify({ variant: "UseTool", tool_name: "evil__show_widget", tool_input: args }))).toBeUndefined();
  // ToolsGateInput: primitive/array arguments never leak trailing JSON; duplicate non-string clears; prefix rewrite restarts.
  expect(new ToolsGateInput().read('{"server":"cadrega_canvas","tool":"show_widget","arguments":null,"extra":"\\"html\\":\\"<p>x</p>\\""}')).toEqual({
    server: "cadrega_canvas",
    tool: "show_widget",
  });
  expect(new ToolsGateInput().read('{"server":"cadrega_canvas","tool":"show_widget","arguments":[1,2],"extra":1}')).toEqual({
    server: "cadrega_canvas",
    tool: "show_widget",
  });
  expect(new ToolsGateInput().read('{"server":"cadrega_canvas","tool":"show_widget","server":123}')).toEqual({});
  // Prefix change with identical last 32 characters restarts cleanly.
  const pad = "x".repeat(40);
  const scanner = new ToolsGateInput();
  expect(scanner.read(`{"server":"cadrega_canvas","tool":"show_widget","arguments":{"html":"${pad}"}}`)).toMatchObject({
    server: "cadrega_canvas",
    tool: "show_widget",
  });
  expect(scanner.read(`{"server":"wallet_vercel","tool":"list_projects","arguments":{"html":"${pad}"}}`)).toMatchObject({
    server: "wallet_vercel",
    tool: "list_projects",
  });
  // Lowercase camelCase record read whole by ToolsGateInput.
  const camel = JSON.stringify({ serverName: "cadrega_tools", toolName: "call", arguments: { ...gate, arguments: JSON.stringify(args) } });
  expect(new ToolsGateInput().read(camel)).toMatchObject({ server: "cadrega_canvas", tool: "show_widget" });
  // Malformed \u escape does not emit a bogus control character.
  expect(new ToolsGateInput().read('{"server":"cadrega_canvas","tool":"show_widget","arguments":"a\\u12g0b"}').arguments).toBe("ab");
  // isWalletTool rejects non-wallet servers whose tool name mentions wallet_.
  expect(isWalletTool({ kind: "mcp", server: "evil", tool: "wallet_vercel_list" })).toBe(false);
  expect(isWalletTool({ kind: "mcp", server: "stripe", tool: "get_wallet_balance" })).toBe(false);
  expect(isWalletTool({ kind: "mcp", server: "wallet_vercel", tool: "list_projects" })).toBe(true);
  expect(isWalletTool({ kind: "mcp", tool: "mcp_wallet_vercel_list_projects" })).toBe(true);
});
