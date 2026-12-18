/**
 * The gate between `agy acp` and Cadrega's MCP servers (antigravity-mcp-gate.ts): which servers agy
 * is given whole, and how the tools of the ones kept back are listed, described and called.
 */
import { afterEach, expect, it } from "vitest";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  ANTIGRAVITY_EAGER_BYTES,
  ANTIGRAVITY_GATE,
  AntigravityMcpGate,
  antigravityGateCall,
  antigravityHeldServers,
  antigravityToolBytes,
  type AntigravityMcpServer,
} from "./antigravity-mcp-gate";
import { antigravityMcp } from "./antigravity-protocol";
import { SessionMcp } from "./session-mcp";
import type { ProviderContext } from "./types";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const signal = () => new AbortController().signal;

type Tool = { name: string; description: string; inputSchema: Record<string, unknown> };
const tool = (name: string, description = `Does ${name}.`, pad = 0): Tool => ({
  name,
  description: description + "x".repeat(pad),
  inputSchema: { type: "object", properties: { id: { type: "string" } } },
});

/** A server as core's are (mcp-authority.ts): one MCP server a request, or kept MCP sessions. */
async function upstream(tools: Tool[], options: { sessions?: boolean; token?: string } = {}) {
  const calls: { name: string; arguments: unknown; session?: string }[] = [];
  const sessions = new Map<string, { mcp: Server; transport: StreamableHTTPServerTransport }>();
  let initialized = 0;
  const serve = () => {
    const mcp = new Server({ name: "upstream", version: "1" }, { capabilities: { tools: {} } });
    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
    mcp.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      calls.push({ name: request.params.name, arguments: request.params.arguments, session: extra.sessionId });
      if (request.params.name === "refuses")
        return { isError: true, content: [{ type: "text", text: "No." }] };
      return { content: [{ type: "text", text: `ran ${request.params.name}` }], structuredContent: { ok: true } };
    });
    return mcp;
  };
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${options.token ?? "core"}`) return void res.writeHead(403).end();
    const id = req.headers["mcp-session-id"];
    const session = typeof id === "string" ? sessions.get(id) : undefined;
    if (typeof id === "string" && !session) return void res.writeHead(404).end();
    if (req.method === "DELETE" && session) {
      sessions.delete(id as string);
      return void res.writeHead(200).end();
    }
    if (req.method !== "POST") return void res.writeHead(405).end();
    let body = "";
    for await (const chunk of req) body += chunk;
    const message = JSON.parse(body);
    if (message.method === "initialize") initialized++;
    const mcp = session?.mcp ?? serve();
    const transport =
      session?.transport ??
      new StreamableHTTPServerTransport({
        sessionIdGenerator: options.sessions ? () => randomUUID() : undefined,
        enableJsonResponse: true,
      });
    if (!session) await mcp.connect(transport);
    await transport.handleRequest(req, res, message);
    if (!session && transport.sessionId) sessions.set(transport.sessionId, { mcp, transport });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`,
    calls,
    sessions,
    initialized: () => initialized,
  };
}
const entry = (name: string, url: string, token = "core"): AntigravityMcpServer => ({
  type: "http",
  name,
  url,
  headers: [{ name: "Authorization", value: `Bearer ${token}` }],
});
async function agy(server: AntigravityMcpServer) {
  const client = new Client({ name: "antigravity-client", version: "v1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: { headers: Object.fromEntries(server.headers.map(({ name, value }) => [name, value])) },
    }),
  );
  cleanup.push(() => client.close());
  return client;
}
const said = (result: unknown) => (result as { content: { text: string }[] }).content[0]!.text;

it("declares everything when it fits, Cadrega's own servers first when it does not", () => {
  expect(antigravityHeldServers([{ name: "wallet_a", bytes: 30_000 }, { name: "cadrega_canvas", bytes: 17_000 }])).toEqual(new Set());
  // The session this was written for (2026-12-08): 410 tools, 709 KB; agy declared the 118 smallest.
  const held = antigravityHeldServers([
    { name: "cadrega_browser", bytes: 6_526 },
    { name: "cadrega_canvas", bytes: 76_300 },
    { name: "cadrega_bots", bytes: 1_036 },
    { name: "cadrega_orchestra", bytes: 18_178 },
    { name: "cadrega_computers", bytes: 4_977 },
    { name: "cadrega_turn", bytes: 3_747 },
    { name: "cadrega_apps", bytes: 1_411 },
    { name: "cadrega_routines", bytes: 9_100 },
    { name: "wallet_vercel", bytes: 570_000 },
  ]);
  expect([...held].sort()).toEqual(["cadrega_canvas", "cadrega_routines", "wallet_vercel"]);
  // A server that could not be listed: Cadrega's own is left to agy, another waits behind the gate.
  expect(
    antigravityHeldServers([
      { name: "cadrega_orchestra", bytes: undefined },
      { name: "wallet_down", bytes: undefined },
    ]),
  ).toEqual(new Set(["wallet_down"]));
  // What is declared with the gate stays under agy's cut, measured at 56.5 KB at the lowest.
  expect(ANTIGRAVITY_EAGER_BYTES).toBeLessThan(56_000);
});

it("weighs a tool as agy writes it", () => {
  const sample = tool("page_read");
  expect(antigravityToolBytes(sample)).toBe(
    Buffer.byteLength(JSON.stringify({ name: sample.name, description: sample.description, parameters: sample.inputSchema })),
  );
});

it("gives agy all the servers, and no gate, when their tools fit", async () => {
  const small = await upstream([tool("orchestra_start")]);
  const servers = [entry("cadrega_orchestra", small.url)];
  const planned = await AntigravityMcpGate.open(servers, signal());
  expect(planned.gate).toBeUndefined();
  expect(planned.servers).toEqual(servers);
});

it("keeps back what does not fit and lists, describes and calls it through the gate", async () => {
  const orchestra = await upstream([tool("orchestra_start")]);
  const canvas = await upstream([tool("page_read", "Reads a page. Its blocks follow."), tool("page_list", "Lists the pages."), tool("refuses")]);
  const vercel = await upstream(Array.from({ length: 120 }, (_, index) => tool(`vercel_tool_${index}`, `Vercel thing ${index}.`, 400)));
  const servers = [entry("cadrega_canvas", canvas.url), entry("cadrega_orchestra", orchestra.url), entry("wallet_vercel", vercel.url)];
  // Room for the gate's own tools and orchestra's one, not for canvas's three.
  const planned = await AntigravityMcpGate.open(servers, signal(), 4_200);
  cleanup.push(() => planned.gate!.close());
  expect(planned.servers.map((server) => server.name)).toEqual(["cadrega_orchestra", ANTIGRAVITY_GATE]);
  expect(planned.gate!.heldServers()).toEqual(["cadrega_canvas", "wallet_vercel"]);
  const gate = planned.servers.at(-1)!;
  expect(gate.headers[0]!.value).not.toContain("core");

  const client = await agy(gate);
  const { tools } = await client.listTools();
  expect(tools.map((entry) => entry.name)).toEqual(["call", "schema", "list"]);
  // The model reads which servers are behind the gate where it reads the tool: a few names, or a count.
  expect(tools[0]!.description).toContain("cadrega_canvas (page_read, page_list, refuses)");
  expect(tools[0]!.description).toContain("wallet_vercel (120 tools)");
  expect(tools.reduce((sum, entry) => sum + antigravityToolBytes(entry), 0)).toBeLessThan(4_000);

  expect(said(await client.callTool({ name: "list", arguments: {} }))).toBe("cadrega_canvas: 3 tools\nwallet_vercel: 120 tools");
  expect(said(await client.callTool({ name: "list", arguments: { server: "cadrega_canvas" } }))).toBe(
    "cadrega_canvas/page_read: Reads a page.\ncadrega_canvas/page_list: Lists the pages.\ncadrega_canvas/refuses: Does refuses.",
  );
  expect(said(await client.callTool({ name: "list", arguments: { query: "LISTS pages" } }))).toBe("cadrega_canvas/page_list: Lists the pages.");
  expect(said(await client.callTool({ name: "list", arguments: { query: "vercel thing" } }))).toMatch(/60 more: narrow the query\.$/);
  expect(JSON.parse(said(await client.callTool({ name: "schema", arguments: { server: "cadrega_canvas", tool: "page_read" } })))).toEqual({
    server: "cadrega_canvas",
    tool: "page_read",
    description: "Reads a page. Its blocks follow.",
    inputSchema: { type: "object", properties: { id: { type: "string" } } },
  });

  const result = await client.callTool({ name: "call", arguments: { server: "cadrega_canvas", tool: "page_read", arguments: { id: "p1" } } });
  expect(result).toMatchObject({ content: [{ type: "text", text: "ran page_read" }], structuredContent: { ok: true } });
  // Input sent as JSON text is the same input.
  await client.callTool({ name: "call", arguments: { server: "wallet_vercel", tool: "vercel_tool_7", arguments: '{"id":"x"}' } });
  // A server agy was given whole is reached too, should agy not have declared one of its tools.
  await client.callTool({ name: "call", arguments: { server: "cadrega_orchestra", tool: "orchestra_start" } });
  expect(canvas.calls).toEqual([{ name: "page_read", arguments: { id: "p1" }, session: undefined }]);
  expect(vercel.calls).toEqual([{ name: "vercel_tool_7", arguments: { id: "x" }, session: undefined }]);
  expect(orchestra.calls).toEqual([{ name: "orchestra_start", arguments: {}, session: undefined }]);

  // The tool's own refusal comes back as it is; what the gate cannot do is said in words.
  expect(await client.callTool({ name: "call", arguments: { server: "cadrega_canvas", tool: "refuses" } })).toMatchObject({ isError: true, content: [{ text: "No." }] });
  for (const [input, words] of [
    [{ server: "nowhere", tool: "x" }, /Unknown server "nowhere"\. Servers reached through call: cadrega_canvas, wallet_vercel\./],
    [{ server: "cadrega_canvas" }, /A tool name is needed\./],
    [{ server: "cadrega_canvas", tool: "page_read", arguments: [1] }, /arguments must be an object\./],
  ] as const) {
    const refused = await client.callTool({ name: "call", arguments: input });
    expect(refused.isError).toBe(true);
    expect(said(refused)).toMatch(words);
  }
  const missing = await client.callTool({ name: "schema", arguments: { server: "cadrega_canvas", tool: "page_gone" } });
  expect(said(missing)).toBe("cadrega_canvas has no tool page_gone. Its tools: page_read, page_list, refuses.");
});

it("answers only its own token, on its own path", async () => {
  const big = await upstream(Array.from({ length: 30 }, (_, index) => tool(`t${index}`, "A tool.", 300)));
  const planned = await AntigravityMcpGate.open([entry("wallet_big", big.url)], signal(), 5_000);
  cleanup.push(() => planned.gate!.close());
  const gate = planned.servers.at(-1)!;
  const post = (url: string, headers: Record<string, string>) =>
    fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  const authorization = gate.headers[0]!.value;
  expect((await post(gate.url, { Authorization: "Bearer core" })).status).toBe(403);
  expect((await post(gate.url, { Authorization: authorization, Origin: "http://evil.example" })).status).toBe(403);
  expect((await post(gate.url.replace(/\/mcp$/, "/other"), { Authorization: authorization })).status).toBe(404);
  expect((await fetch(gate.url, { headers: { Authorization: authorization } })).status).toBe(405);
  expect((await post(gate.url, { Authorization: authorization })).status).toBe(200);
  await planned.gate!.close();
  await expect(post(gate.url, { Authorization: authorization })).rejects.toThrow();
});

it("reaches core through the session bridge, with a new MCP session each turn", async () => {
  // cadrega_turn keeps MCP sessions that belong to one turn's token (core's mcp-authority.ts).
  const turn = await upstream([tool("set_goals")], { sessions: true });
  const canvas = await upstream(Array.from({ length: 40 }, (_, index) => tool(`canvas_${index}`, "A canvas tool.", 300)));
  const c = { turn: { url: turn.url, token: "core" }, canvas: { url: canvas.url, token: "core" } } as ProviderContext;
  const prepared = (await SessionMcp.open(c, signal()))!;
  cleanup.push(() => prepared.bridge.close());
  const offered = antigravityMcp(prepared.access);
  const planned = await AntigravityMcpGate.open(offered, signal(), 6_000);
  cleanup.push(() => planned.gate!.close());
  expect(planned.servers.map((server) => server.name)).toEqual(["cadrega_turn", ANTIGRAVITY_GATE]);
  // The listing's own session on a server agy lists itself is ended, not left open.
  await expect.poll(() => turn.sessions.size).toBe(0);
  const client = await agy(planned.servers.at(-1)!);
  await client.callTool({ name: "call", arguments: { server: "cadrega_turn", tool: "set_goals", arguments: { id: "one" } } });
  await client.callTool({ name: "call", arguments: { server: "cadrega_turn", tool: "set_goals", arguments: { id: "two" } } });
  expect(turn.calls.map((call) => call.session)).toEqual([turn.calls[0]!.session, turn.calls[0]!.session]);
  expect(turn.calls[0]!.session).toBeTruthy();
  const before = turn.initialized();
  planned.gate!.turn();
  await client.callTool({ name: "call", arguments: { server: "cadrega_turn", tool: "set_goals", arguments: { id: "three" } } });
  expect(turn.initialized()).toBe(before + 1);
  expect(turn.calls[2]!.session).not.toBe(turn.calls[0]!.session);
  await client.callTool({ name: "call", arguments: { server: "cadrega_canvas", tool: "canvas_3", arguments: { id: "c" } } });
  expect(canvas.calls).toEqual([{ name: "canvas_3", arguments: { id: "c" }, session: undefined }]);
});

it("keeps back a server it cannot list, and lists it when asked", async () => {
  const late = await upstream([tool("late_tool")], { token: "later" });
  const big = await upstream(Array.from({ length: 30 }, (_, index) => tool(`t${index}`, "A tool.", 300)));
  // The first listing is refused (a wrong token stands for a server that is down).
  const servers = [entry("wallet_late", late.url, "wrong"), entry("wallet_big", big.url)];
  const planned = await AntigravityMcpGate.open(servers, signal(), 5_000);
  cleanup.push(() => planned.gate!.close());
  expect(planned.gate!.heldServers().sort()).toEqual(["wallet_big", "wallet_late"]);
  const client = await agy(planned.servers.at(-1)!);
  const { tools } = await client.listTools();
  expect(tools[0]!.description).toContain("wallet_late;");
  const listed = await client.callTool({ name: "list", arguments: { server: "wallet_late" } });
  expect(listed.isError).toBe(true);
  expect(said(listed)).toBe("wallet_late could not be listed right now.");
  // A call that cannot be delivered is said, and never sent a second time.
  const failed = await client.callTool({ name: "call", arguments: { server: "wallet_late", tool: "late_tool" } });
  expect(failed.isError).toBe(true);
  expect(said(failed)).toMatch(/^wallet_late\.late_tool did not answer: /);
  expect(late.calls).toEqual([]);
});

it("reads a call through the gate as the call it makes", () => {
  expect(antigravityGateCall("mcp_cadrega_tools_call", { server: "cadrega_canvas", tool: "page_read", arguments: { id: "p" }, toolSummary: "Read" })).toEqual({
    server: "cadrega_canvas",
    tool: "page_read",
    arguments: { id: "p" },
  });
  expect(antigravityGateCall("mcp_cadrega_tools_schema", { server: "cadrega_canvas", tool: "page_read" })).toBeUndefined();
  expect(antigravityGateCall("mcp_cadrega_tools_call", { server: "cadrega_canvas" })).toBeUndefined();
  expect(antigravityGateCall("mcp_cadrega_canvas_page_read", { id: "p" })).toBeUndefined();
});

it("reads agy's own record of a call through the gate, the arguments sent as JSON text too", () => {
  const args = { sourcePath: "/tmp/cats.html", title: "Gatti" };
  // As agy reported it on 2026-12-18: no tool name, the server and tool around the gate's input.
  const live = { Arguments: { arguments: args, server: "cadrega_canvas", tool: "show_widget" }, ServerName: "cadrega_tools", ToolName: "call" };
  for (const name of [undefined, "MCP Tool call", "mcp_cadrega_tools_call"])
    expect(antigravityGateCall(name, live)).toEqual({ server: "cadrega_canvas", tool: "show_widget", arguments: args });
  expect(
    antigravityGateCall(undefined, { ...live, Arguments: { ...live.Arguments, arguments: JSON.stringify(args) } }),
  ).toEqual({ server: "cadrega_canvas", tool: "show_widget", arguments: args });
  expect(antigravityGateCall("mcp_cadrega_tools_call", { server: "cadrega_canvas", tool: "show_widget", arguments: JSON.stringify(args) })).toEqual({
    server: "cadrega_canvas",
    tool: "show_widget",
    arguments: args,
  });
  // The gate's other tools, another server's record, a call of the gate itself: none.
  expect(antigravityGateCall(undefined, { ...live, ToolName: "schema" })).toBeUndefined();
  expect(antigravityGateCall(undefined, { ...live, ServerName: "cadrega_canvas", ToolName: "show_widget" })).toBeUndefined();
  expect(antigravityGateCall(undefined, live.Arguments)).toBeUndefined();
  expect(antigravityGateCall(undefined, { ...live, Arguments: { server: "cadrega_tools", tool: "call" } })).toBeUndefined();
  // Lowercase camelCase record & JSON-stringified rawInput.
  const camel = { serverName: "cadrega_tools", toolName: "call", arguments: { server: "cadrega_canvas", tool: "show_widget", arguments: JSON.stringify(args) } };
  expect(antigravityGateCall(undefined, camel)).toEqual({ server: "cadrega_canvas", tool: "show_widget", arguments: args });
  expect(antigravityGateCall("call_mcp_tool", JSON.stringify(live))).toEqual({ server: "cadrega_canvas", tool: "show_widget", arguments: args });
  expect(antigravityGateCall("mcp_cadrega_tools_call", JSON.stringify(live.Arguments))).toEqual({ server: "cadrega_canvas", tool: "show_widget", arguments: args });
  // Never let a ServerName/ToolName payload spoof a different explicitly-named tool or inherited prototype.
  expect(antigravityGateCall("mcp_evil_delete", live)).toBeUndefined();
  expect(antigravityGateCall("run_command", live)).toBeUndefined();
  expect(antigravityGateCall("mcp_cadrega_tools_schema", live)).toBeUndefined();
  expect(antigravityGateCall(undefined, Object.create(live))).toBeUndefined();
});
