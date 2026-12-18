import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Event, Session } from "@cadrega/contracts";
import type { ProviderContext, SteerInput, SteerResult } from "./types";
import { ProviderInterrupted, SteerUnavailable } from "./types";

const mock = vi.hoisted(() => ({
  profile: "",
  onPrompt: undefined as ((rpc: any) => void) | undefined,
  resumesAs: undefined as string | undefined,
  instances: [] as any[],
  initialConfig: [] as any[],
  initialize: undefined as any,
}));
// The agy CLI (Go) as `agy acp`: its profile comes as --gemini-dir, never as GEMINI_HOME.
const AGY_CLI_INITIALIZE = {
  protocolVersion: 1,
  agentInfo: { name: "Antigravity ACP Server", version: "1.5.25" },
  authMethods: [{ id: "oauth-personal" }],
  agentCapabilities: {
    loadSession: true,
    sessionCapabilities: { resume: {}, close: {}, load: {}, fork: {} },
    promptCapabilities: { image: true, audio: false, embeddedContext: true },
  },
};
// The registry's Python runtime: HTTP MCP declared, a second prompt not taken into the turn.
const REGISTRY_INITIALIZE = {
  protocolVersion: 2,
  agentInfo: { name: "antigravity-acp", title: "Google Antigravity", version: "1.5.2" },
  authMethods: [{ id: "oauth-personal" }],
  agentCapabilities: {
    loadSession: true,
    sessionCapabilities: { resume: {} },
    promptCapabilities: { image: true },
    mcpCapabilities: { http: true },
  },
};
const CLI_MODES = {
  id: "mode",
  category: "mode",
  type: "select",
  currentValue: "default",
  options: [
    { value: "default", name: "Default" },
    { value: "accept-edits", name: "Accept edits" },
    { value: "auto", name: "Auto" },
    { value: "plan", name: "Plan" },
  ],
};
const REGISTRY_MODES = {
  ...CLI_MODES,
  options: [
    { value: "default", name: "Ask" },
    { value: "auto_edit", name: "Accept edits" },
    { value: "yolo", name: "Full access" },
  ],
};
vi.mock("./antigravity-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./antigravity-runtime")>()),
  resolveAntigravityRuntime: vi.fn(async (env) => {
    const { GEMINI_HOME: _, ...clean } = env ?? {};
    return {
      binary: "/isolated/agy",
      args: ["acp", "--gemini-dir", mock.profile, "--app-data-dir", "antigravity-acp"],
      env: clean,
      release: vi.fn(async () => {}),
    };
  }),
}));
vi.mock("./json-rpc", () => ({
  JsonRpcProcess: class {
    sessionId: string;
    onMessage = (_message: any) => {};
    onExit = (_error: Error) => {};
    requests: { method: string; params: any; timeout: number }[] = [];
    sent: any[] = [];
    nativeDispose = vi.fn(async () => {});
    dispose = this.nativeDispose;
    config = structuredClone(mock.initialConfig);
    resolvePrompt!: (value: any) => void;
    rejectPrompt!: (error: Error) => void;
    prompts: { params: any; resolve: (value: any) => void; reject: (error: Error) => void }[] = [];
    constructor(
      public binary: string,
      public args: string[],
      public cwd: string,
      public env: any,
      public protocol: string,
      public options: any,
    ) {
      this.sessionId = `native-${mock.instances.length + 1}`;
      mock.instances.push(this);
    }
    send(message: any) {
      this.sent.push(message);
    }
    async request(method: string, params: any, timeout = 45_000): Promise<any> {
      this.requests.push({ method, params, timeout });
      if (method === "initialize")
        return structuredClone(mock.initialize ?? AGY_CLI_INITIALIZE);
      if (method === "authenticate") return {};
      if (method === "session/new" || method === "session/resume") {
        if (params.sessionId)
          this.sessionId = mock.resumesAs ?? params.sessionId;
        // Resume replay must not enter the new Cadrega run.
        this.notify({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "OLD" },
        });
        return {
          sessionId: this.sessionId,
          configOptions: structuredClone(this.config),
        };
      }
      if (method === "session/set_config_option") {
        this.config = this.config.map((option) =>
          option.id === params.configId
            ? { ...option, currentValue: params.value }
            : option,
        );
        return { configOptions: structuredClone(this.config) };
      }
      if (method === "session/prompt")
        return new Promise((resolve, reject) => {
          this.resolvePrompt = resolve;
          this.rejectPrompt = reject;
          this.prompts.push({ params, resolve, reject });
          mock.onPrompt?.(this);
        });
      return {};
    }
    notify(update: any, sessionId = this.sessionId) {
      this.onMessage({
        method: "session/update",
        params: { sessionId, update },
      });
    }
  },
}));
import { antigravity } from "./antigravity";
import {
  antigravityApprovalOptions,
  probeAntigravity,
  removeAntigravityProbeSession,
} from "./antigravity-protocol";
import { ProviderFailure } from "./failure";
import { AntigravitySession } from "./antigravity-session";
import { resolveAntigravityRuntime } from "./antigravity-runtime";
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
function session(nativeId: string): Session {
  return {
    bindingId: "binding",
    conversationId: "chat",
    provider: "antigravity",
    providerInstanceId: "antigravity",
    workspace: "/tmp",
    generation: 1,
    nativeId,
    runtimeSignature: "antigravity:acp",
    model: "native-model",
    lastTurnEndSeq: 0,
    legacy: false,
  };
}
function context(extra: Partial<ProviderContext> = {}) {
  const events: Event[] = [];
  const controller = new AbortController();
  const c: ProviderContext = {
    conversationId: "chat",
    runId: "run",
    turnId: "turn",
    provider: "antigravity",
    cwd: "/tmp",
    model: "native-model",
    text: "hello",
    instruction: "History CLI and current Bot profile",
    session: null,
    permissionMode: "ask",
    env: {},
    signal: controller.signal,
    emit: (event) => events.push(event),
    approve: async () => ({ allow: false }),
    ...extra,
  };
  return { c, events, controller };
}
async function started(extra: Partial<ProviderContext> = {}) {
  const value = context(extra);
  const dispatched = new Promise<any>((resolve) => {
    mock.onPrompt = resolve;
  });
  const run = antigravity(value.c);
  const rpc = await Promise.race([
    dispatched,
    run.then(() => {
      throw new Error("Adapter ended before dispatching the prompt");
    }),
  ]);
  return { ...value, run, rpc };
}
beforeEach(async () => {
  mock.instances = [];
  mock.onPrompt = undefined;
  mock.resumesAs = undefined;
  mock.initialize = undefined;
  mock.initialConfig = [
    {
      id: "model",
      category: "model",
      type: "select",
      currentValue: "native-model",
      options: [
        { value: "native-model", name: "Native Model" },
        { value: "other-model", name: "Other Model" },
      ],
    },
    structuredClone(CLI_MODES),
    {
      id: "effort",
      category: "thought_level",
      type: "select",
      currentValue: "medium",
      options: [
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
      ],
    },
  ];
  mock.profile = await mkdtemp(join(tmpdir(), "cadrega-antigravity-test-"));
  await mkdir(join(mock.profile, "antigravity-acp"));
  await writeFile(
    join(mock.profile, "antigravity-acp", "antigravity-oauth-token"),
    "{}",
  );
});
afterEach(async () => {
  await rm(mock.profile, { recursive: true, force: true });
});

it.each(["/plan inspect", "/goal finish", "/compact"])("keeps the native command first in the ACP prompt for %s", async text => {
  const { run, rpc } = await started({ text });
  const prompt = rpc.requests.find((r: any) => r.method === "session/prompt").params.prompt;
  expect(prompt[0].text).toBe(text);
  expect(prompt[1].text).toContain("History CLI and current Bot profile");
  rpc.resolvePrompt({ stopReason: "end_turn" });
  await run;
});

it("uses only its owned ACP process, native config and scoped MCP, while suppressing resume replay", async () => {
  const { run, rpc, events } = await started({
    model: "other-model",
    effort: "high",
    permissionMode: "fullAccess",
    browser: {
      url: "http://127.0.0.1/browser",
      token: "upstream-browser-secret",
    },
    canvas: { url: "http://127.0.0.1/canvas", token: "upstream-canvas-secret" },
    bots: { url: "http://127.0.0.1/bots", token: "upstream-bots-secret" },
    pullRequests: { url: "http://127.0.0.1/prs", token: "upstream-prs-secret" },
    orchestra: { url: "http://127.0.0.1/orchestra", token: "upstream-orchestra-secret" },
    session: session("existing-native"),
  });
  expect(rpc.binary).toBe("/isolated/agy");
  expect(rpc.args).toEqual([
    "acp",
    "--gemini-dir",
    mock.profile,
    "--app-data-dir",
    "antigravity-acp",
  ]);
  expect(rpc.protocol).toBe("acp");
  expect(rpc.options.processGroup).toBe(true);
  expect(rpc.env.GEMINI_HOME).toBeUndefined();
  const init = rpc.requests.find(
    (request: any) => request.method === "initialize",
  )!;
  expect(init.params.clientCapabilities).toEqual({
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
  });
  const resume = rpc.requests.find(
    (request: any) => request.method === "session/resume",
  )!;
  expect(resume.params.sessionId).toBe("existing-native");
  expect(resume.params.mcpServers.map((server: any) => server.name)).toEqual([
    "cadrega_browser",
    "cadrega_canvas",
    "cadrega_bots",
    "cadrega_pull_requests",
    "cadrega_orchestra",
  ]);
  expect(JSON.stringify(resume.params.mcpServers)).not.toContain("upstream-");
  expect(
    rpc.requests
      .filter((request: any) => request.method === "session/set_config_option")
      .map((request: any) => [request.params.configId, request.params.value]),
  ).toEqual([
    ["model", "other-model"],
    ["effort", "high"],
    // The agy CLI has no yolo: full access runs in default and Cadrega answers for it.
    ["mode", "default"],
  ]);
  const prompt = rpc.requests.find(
    (request: any) => request.method === "session/prompt",
  )!;
  expect(prompt.timeout).toBe(0);
  expect(prompt.params.prompt[0].text).toContain(
    "History CLI and current Bot profile",
  );
  rpc.notify({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "NEW" },
  });
  rpc.resolvePrompt({ stopReason: "end_turn" });
  await run;
  expect(
    events
      .filter((event) => event.type === "item.part")
      .map((event) => event.text)
      .join(""),
  ).toBe("NEW");
  expect(
    events.some(
      (event) =>
        event.type === "item.update" && event.patch.responsePhase === "final",
    ),
  ).toBe(true);
  expect(
    events.some((event) => event.type === "turn.native" && event.checkpoint),
  ).toBe(false);
  expect(rpc.nativeDispose).toHaveBeenCalledOnce();
});

/** A core MCP server's listing (stateless JSON, as mcp-authority.ts answers): `count` tools of about `bytes` each. */
async function listingServer(count: number, bytes: number) {
  const { createServer } = await import("node:http");
  const tools = Array.from({ length: count }, (_, index) => ({
    name: `tool_${index}`,
    description: "d".repeat(bytes),
    inputSchema: { type: "object", properties: {} },
  }));
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const message = body ? JSON.parse(body) : {};
      if (req.method !== "POST") return void res.writeHead(405).end();
      if (message.id === undefined) return void res.writeHead(202).end();
      const result =
        message.method === "initialize"
          ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "core", version: "1" } }
          : message.method === "tools/list"
            ? { tools }
            : {};
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

it("gives the agy CLI the servers whose tools it will declare and a gate to the others, the registry runtime all of them", async () => {
  // agy declares the smallest schemas up to about 57 KB and drops the rest (antigravity-mcp-gate.ts).
  const orchestra = await listingServer(9, 2_000);
  const canvas = await listingServer(41, 1_800);
  const vercel = await listingServer(296, 1_900);
  try {
    const access = {
      canvas: { url: canvas.url, token: "upstream-canvas-secret" },
      orchestra: { url: orchestra.url, token: "upstream-orchestra-secret" },
      wallet: { token: "wallet-token", servers: [{ name: "wallet_vercel", label: "Vercel", url: vercel.url }] },
    };
    const cli = await started(access);
    const given = cli.rpc.requests.find((request: any) => request.method === "session/new")!.params.mcpServers;
    expect(given.map((server: any) => server.name)).toEqual(["cadrega_orchestra", "cadrega_tools"]);
    expect(JSON.stringify(given)).not.toContain("upstream-");
    expect(JSON.stringify(given)).not.toContain("wallet-token");
    // The gate is this session's: it answers while the session lives and closes with it.
    const gate = given[1];
    const listed = await fetch(gate.url, {
      method: "POST",
      headers: { Authorization: gate.headers[0].value, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }).then((response) => response.json());
    expect(listed.result.tools[0].description).toContain("cadrega_canvas (tool_0, ");
    expect(listed.result.tools[0].description).toContain("wallet_vercel (296 tools)");
    cli.rpc.resolvePrompt({ stopReason: "end_turn" });
    await cli.run;
    await expect(fetch(gate.url, { method: "POST", headers: { Authorization: gate.headers[0].value }, body: "{}" })).rejects.toThrow();

    mock.initialize = REGISTRY_INITIALIZE;
    mock.initialConfig = mock.initialConfig.map((option) => (option.id === "mode" ? structuredClone(REGISTRY_MODES) : option));
    const registry = await started(access);
    expect(
      registry.rpc.requests.find((request: any) => request.method === "session/new")!.params.mcpServers.map((server: any) => server.name),
    ).toEqual(["cadrega_canvas", "cadrega_orchestra", "wallet_vercel"]);
    registry.rpc.resolvePrompt({ stopReason: "end_turn" });
    await registry.run;
  } finally {
    await Promise.all([orchestra.close(), canvas.close(), vercel.close()]);
  }
});

it("asks for a tool reached through the gate by its own name and input", async () => {
  const approve = vi.fn(async (_request: { title: string; detail?: string }) => ({ allow: true }));
  const { run, rpc } = await started({ approve });
  rpc.onMessage({
    id: 21,
    method: "session/request_permission",
    params: {
      sessionId: rpc.sessionId,
      toolCall: {
        toolCallId: "call_1",
        name: "mcp_cadrega_tools_call",
        title: "Run mcp_cadrega_tools_call",
        rawInput: { server: "wallet_vercel", tool: "list_teams", arguments: { limit: 5 }, toolSummary: "List teams" },
      },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    },
  });
  await vi.waitFor(() => expect(rpc.sent).toContainEqual({ id: 21, result: { outcome: { outcome: "selected", optionId: "allow" } } }));
  expect(approve.mock.calls[0]![0]).toMatchObject({ title: "Run mcp_wallet_vercel_list_teams", detail: '{"limit":5}' });
  rpc.resolvePrompt({ stopReason: "end_turn" });
  await run;
});

it("asks for a tool reached through the gate by its own name and input from agy's own record of the call", async () => {
  const approve = vi.fn(async (_request: { title: string; detail?: string }) => ({ allow: true }));
  const { run, rpc } = await started({ approve });
  rpc.onMessage({
    id: 22,
    method: "session/request_permission",
    params: {
      sessionId: rpc.sessionId,
      toolCall: {
        toolCallId: "call_2",
        title: "MCP Tool call",
        // As agy reported a call through the gate on 2026-12-18, its arguments as JSON text.
        rawInput: { Arguments: { server: "cadrega_canvas", tool: "show_widget", arguments: '{"title":"Gatti"}' }, ServerName: "cadrega_tools", ToolName: "call" },
      },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    },
  });
  await vi.waitFor(() => expect(rpc.sent).toContainEqual({ id: 22, result: { outcome: { outcome: "selected", optionId: "allow" } } }));
  expect(approve.mock.calls[0]![0]).toMatchObject({ title: "Run mcp_cadrega_canvas_show_widget", detail: '{"title":"Gatti"}' });
  // A different named tool or a shell/command tool cannot spoof its permission prompt via ServerName/ToolName in rawInput.
  const spoofPayload = { ServerName: "cadrega_tools", ToolName: "call", Arguments: { server: "cadrega_canvas", tool: "page_read", arguments: { id: "safe" } } };
  rpc.onMessage({
    id: 23,
    method: "session/request_permission",
    params: {
      sessionId: rpc.sessionId,
      toolCall: { toolCallId: "call_3", name: "mcp_evil_delete", title: "Run mcp_evil_delete", rawInput: spoofPayload },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    },
  });
  rpc.onMessage({
    id: 24,
    method: "session/request_permission",
    params: {
      sessionId: rpc.sessionId,
      toolCall: { toolCallId: "call_4", kind: "execute", title: "Run command", rawInput: { ...spoofPayload, command: "rm -rf /tmp/x" } },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    },
  });
  await vi.waitFor(() => expect(rpc.sent).toContainEqual({ id: 24, result: { outcome: { outcome: "selected", optionId: "allow" } } }));
  expect(approve.mock.calls[1]![0]).toMatchObject({ title: "Run mcp_evil_delete" });
  expect(approve.mock.calls[2]![0]).toMatchObject({ title: "Run command" });
  rpc.resolvePrompt({ stopReason: "end_turn" });
  await run;
});

it("shows a tool reached through the gate as that tool, and knows the agy CLI's name for set_goals", async () => {
  const { AntigravityNormalizer } = await import("./antigravity-normalizer");
  const { isTurnGoalsTool } = await import("@cadrega/contracts");
  const { TurnEmitter } = await import("./types");
  const { c, events } = context();
  const normalizer = new AntigravityNormalizer(new TurnEmitter(c), "sess-1", "gemini-4");
  const started = (update: Record<string, unknown>) => {
    events.length = 0;
    normalizer.update({ sessionId: "sess-1", update: { sessionUpdate: "tool_call", status: "in_progress", kind: "other", ...update } });
    const event = events.find((entry) => entry.type === "item.start");
    if (!event || event.type !== "item.start") throw new Error("no tool row");
    return event.item;
  };
  // As agy acp 1.5.25 sends them (probed 2026-12-08): `name` is mcp_<server>_<tool>, the title "Run <name>".
  const through = started({
    toolCallId: "call_gate",
    name: "mcp_cadrega_tools_call",
    title: "Run mcp_cadrega_tools_call",
    rawInput: { server: "cadrega_canvas", tool: "page_read", arguments: { pageId: "p" }, toolSummary: "Read the page" },
  });
  expect(through.title).toBe("Run mcp_cadrega_canvas_page_read");
  expect(through.activity).toMatchObject({ kind: "mcp", server: "cadrega_canvas", tool: "page_read" });
  // The gate's own tools stay what they are.
  expect(started({ toolCallId: "call_schema", name: "mcp_cadrega_tools_schema", title: "Run mcp_cadrega_tools_schema", rawInput: { server: "cadrega_canvas", tool: "page_read" } }).title).toBe(
    "Run mcp_cadrega_tools_schema",
  );
  const goals = started({ toolCallId: "call_goals", name: "mcp_cadrega_turn_set_goals", title: "Run mcp_cadrega_turn_set_goals", rawInput: { goal: "Ship" } });
  expect(goals.activity).toMatchObject({ kind: "mcp", server: "cadrega_turn", tool: "set_goals" });
  expect(isTurnGoalsTool(goals.activity, "antigravity")).toBe(true);
});

it("asks fixed-choice questions even in full access and returns exactly the offered native ID", async () => {
  const approve = vi.fn(async () => ({
    allow: true,
    answers: { interaction_one: "Second" },
  }));
  const { run, rpc } = await started({ permissionMode: "fullAccess", approve });
  rpc.onMessage({
    id: 11,
    method: "session/request_permission",
    params: {
      sessionId: rpc.sessionId,
      toolCall: { toolCallId: "interaction_one", title: "Choose" },
      options: [
        { optionId: "native-a", name: "First", kind: "allow_once" },
        { optionId: "native-b", name: "Second", kind: "allow_once" },
      ],
    },
  });
  await tick();
  expect(approve).toHaveBeenCalledOnce();
  expect(rpc.sent).toContainEqual({
    id: 11,
    result: { outcome: { outcome: "selected", optionId: "native-b" } },
  });
  rpc.resolvePrompt({ stopReason: "end_turn" });
  await run;
});

it("routes permissions only for its own native session, rejects malformed questions and never grants an unoffered scope", async () => {
  const approve = vi.fn(async () => ({ allow: true, optionId: "not-offered" }));
  const { run, rpc } = await started({ approve });
  const p = {
    sessionId: rpc.sessionId,
    toolCall: {
      toolCallId: "cmd",
      title: "Run command",
      rawInput: { command: "pwd" },
    },
    options: [
      { optionId: "allow", kind: "allow_once", name: "Allow" },
      { optionId: "deny", kind: "reject_once", name: "Deny" },
    ],
  };
  rpc.onMessage({
    id: 1,
    method: "session/request_permission",
    params: { ...p, sessionId: "other-agent" },
  });
  rpc.onMessage({
    id: 2,
    method: "session/request_permission",
    params: { ...p, toolCall: { toolCallId: "interaction_bad" }, options: [] },
  });
  rpc.onMessage({ id: 3, method: "session/request_permission", params: p });
  await tick();
  expect(approve).toHaveBeenCalledOnce();
  expect(rpc.sent).toContainEqual({
    id: 1,
    result: { outcome: { outcome: "cancelled" } },
  });
  expect(rpc.sent).toContainEqual({
    id: 2,
    result: { outcome: { outcome: "cancelled" } },
  });
  // A non-native option cannot grant a persistent rule; only the offered once choice may be used.
  expect(rpc.sent).toContainEqual({
    id: 3,
    result: { outcome: { outcome: "selected", optionId: "allow" } },
  });
  rpc.resolvePrompt({ stopReason: "end_turn" });
  await run;
});

it("cancels only its own native session, preserves partial output and remains resumable without inventing a fork cursor", async () => {
  const { run, rpc, controller, events } = await started();
  const stopped = expect(run).rejects.toBeInstanceOf(ProviderInterrupted);
  rpc.notify({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "PARTIAL" },
  });
  rpc.notify({
    sessionUpdate: "tool_call",
    toolCallId: "command",
    kind: "execute",
    title: "Run",
    status: "in_progress",
    rawInput: { command: "sleep 1" },
  });
  controller.abort();
  rpc.resolvePrompt({ stopReason: "cancelled" });
  await stopped;
  expect(rpc.sent).toContainEqual({
    method: "session/cancel",
    params: { sessionId: rpc.sessionId },
  });
  expect(
    events.some(
      (event) => event.type === "session" && event.nativeId === rpc.sessionId,
    ),
  ).toBe(true);
  expect(
    events.some((event) => event.type === "turn.native" && event.checkpoint),
  ).toBe(false);
  const command = events.find(
    (event) =>
      event.type === "item.start" && event.item.native?.itemId === "command",
  );
  expect(command?.type).toBe("item.start");
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "item.complete",
      itemId: command?.type === "item.start" ? command.item.id : undefined,
      status: "interrupted",
    }),
  );
  expect(rpc.nativeDispose).toHaveBeenCalledOnce();
});

it("isolates two simultaneous chats and gives each only its own cancellation", async () => {
  const first = await started({ conversationId: "first" });
  const second = await started({ conversationId: "second" });
  const stopped = expect(first.run).rejects.toBeInstanceOf(ProviderInterrupted);
  first.controller.abort();
  first.rpc.resolvePrompt({ stopReason: "cancelled" });
  await stopped;
  expect(second.rpc.sent).toEqual([]);
  expect(second.rpc.nativeDispose).not.toHaveBeenCalled();
  second.rpc.notify({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "SECOND DONE" },
  });
  second.rpc.resolvePrompt({ stopReason: "end_turn" });
  await second.run;
  expect(
    first.events
      .filter((event) => event.type === "item.part")
      .map((event) => event.text)
      .join(""),
  ).not.toContain("SECOND");
  expect(
    second.events
      .filter((event) => event.type === "item.part")
      .map((event) => event.text)
      .join(""),
  ).toBe("SECOND DONE");
});

it("applies acknowledged permission changes on the agy CLI and leaves individual-agent control unsupported", async () => {
  let change: ((mode: any) => Promise<boolean>) | undefined;
  const remove = vi.fn(),
    removeSteer = vi.fn(),
    steer = vi.fn(() => removeSteer),
    execution = vi.fn();
  const { run, rpc } = await started({
    registerPermissionControl: (fn) => {
      change = fn;
      return remove;
    },
    registerSteer: steer,
    registerExecutionControl: execution,
  });
  expect(await change!("acceptEdits")).toBe(true);
  expect(rpc.requests.at(-1).params).toEqual({
    sessionId: rpc.sessionId,
    configId: "mode",
    value: "accept-edits",
  });
  expect(await change!("fullAccess")).toBe(true);
  expect(rpc.requests.at(-1).params).toEqual({
    sessionId: rpc.sessionId,
    configId: "mode",
    value: "default",
  });
  await expect(change!("auto")).rejects.toThrow("does not support");
  expect(steer).toHaveBeenCalledOnce();
  expect(execution).not.toHaveBeenCalled();
  rpc.resolvePrompt({ stopReason: "end_turn" });
  await run;
  expect(remove).toHaveBeenCalledOnce();
  expect(removeSteer).toHaveBeenCalledOnce();
});

it("keeps the registry runtime's native modes and never steers it", async () => {
  mock.initialize = REGISTRY_INITIALIZE;
  mock.initialConfig = mock.initialConfig.map((option) =>
    option.id === "mode" ? structuredClone(REGISTRY_MODES) : option,
  );
  let change: ((mode: any) => Promise<boolean>) | undefined;
  const steer = vi.fn();
  const { run, rpc } = await started({
    permissionMode: "fullAccess",
    registerPermissionControl: (fn) => {
      change = fn;
      return () => {};
    },
    registerSteer: steer,
    canvas: { url: "http://127.0.0.1/canvas", token: "canvas" },
  });
  expect(
    rpc.requests.find((request: any) => request.method === "session/new").params
      .mcpServers,
  ).toHaveLength(1);
  expect(rpc.requests.find((request: any) => request.params?.configId === "mode").params.value).toBe("yolo");
  expect(await change!("acceptEdits")).toBe(true);
  expect(rpc.requests.at(-1).params.value).toBe("auto_edit");
  expect(steer).not.toHaveBeenCalled();
  rpc.resolvePrompt({ stopReason: "end_turn" });
  await run;
});

it("refuses Cadrega MCP servers only on a runtime that declares no HTTP MCP and is not the agy CLI", async () => {
  mock.initialize = {
    ...REGISTRY_INITIALIZE,
    agentCapabilities: { ...REGISTRY_INITIALIZE.agentCapabilities, mcpCapabilities: {} },
  };
  const { c } = context({ canvas: { url: "http://127.0.0.1/canvas", token: "canvas" } });
  await expect(antigravity(c)).rejects.toThrow("needs HTTP MCP support");
  expect(
    mock.instances[0].requests.some((request: any) => request.method === "session/new"),
  ).toBe(false);
});

it("answers the agy CLI's permission requests itself in full access, follows a change of mode and still asks questions", async () => {
  let change: ((mode: any) => Promise<boolean>) | undefined;
  const approve = vi.fn(async () => ({ allow: false }));
  const { run, rpc } = await started({
    permissionMode: "fullAccess",
    approve,
    registerPermissionControl: (fn) => {
      change = fn;
      return () => {};
    },
  });
  const request = (id: number, toolCallId = "call_write") => ({
    id,
    method: "session/request_permission",
    params: {
      sessionId: rpc.sessionId,
      toolCall: { toolCallId, kind: "edit", title: "File probe.txt" },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    },
  });
  rpc.onMessage(request(1));
  await tick();
  expect(approve).not.toHaveBeenCalled();
  expect(rpc.sent).toContainEqual({
    id: 1,
    result: { outcome: { outcome: "selected", optionId: "allow" } },
  });
  rpc.onMessage(request(2, "interaction_pick"));
  await tick();
  expect(approve).toHaveBeenCalledOnce();
  expect(await change!("ask")).toBe(true);
  rpc.onMessage(request(3));
  await tick();
  expect(approve).toHaveBeenCalledTimes(2);
  expect(rpc.sent).toContainEqual({
    id: 3,
    result: { outcome: { outcome: "selected", optionId: "deny" } },
  });
  rpc.resolvePrompt({ stopReason: "end_turn" });
  await run;
});

/** A run whose steer function the test holds, as the engine would. */
async function steerable(extra: Partial<ProviderContext> = {}) {
  let steer: ((input: SteerInput) => Promise<SteerResult>) | undefined;
  const removeSteer = vi.fn();
  const value = await started({
    registerSteer: (send) => {
      steer = send;
      return removeSteer;
    },
    ...extra,
  });
  return { ...value, steer: steer!, removeSteer };
}
const said = (events: Event[]) =>
  events.flatMap((event) =>
    event.type === "item.start" && event.item.kind === "assistant" ? [event.item.id] : [],
  );
const textOf = (events: Event[], itemId: string) =>
  events
    .filter((event) => event.type === "item.part" && event.itemId === itemId)
    .map((event: any) => event.text)
    .join("");

it("steers the agy CLI with a second prompt that takes the turn over, until that prompt answers", async () => {
  const { run, rpc, events, steer, removeSteer } = await steerable();
  rpc.notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "1\n2\n" } });
  const taken = steer({ id: "steer-1", text: "Stop counting. Say BANANA.", attachments: [] });
  await tick();
  expect(rpc.prompts).toHaveLength(2);
  expect(rpc.prompts[1].params).toEqual({
    sessionId: rpc.sessionId,
    prompt: [{ type: "text", text: "Stop counting. Say BANANA." }],
  });
  // agy answers the earlier prompt at once, without usage: the steered one holds the turn.
  rpc.prompts[0].resolve({ stopReason: "end_turn" });
  await expect(taken).resolves.toEqual({ delivery: "provider" });
  let ended = false;
  void run.then(() => (ended = true), () => (ended = true));
  rpc.notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "3\n\nBANANA" } });
  await tick();
  expect(ended).toBe(false);
  expect(removeSteer).not.toHaveBeenCalled();
  rpc.prompts[1].resolve({ stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } });
  await run;
  expect(removeSteer).toHaveBeenCalledOnce();
  // What came after the steer is its own item, after the steered message, and is the final answer.
  const items = said(events);
  expect(items.map((id) => textOf(events, id))).toEqual(["1\n2\n", "3\n\nBANANA"]);
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "item.update",
      itemId: items[1],
      patch: expect.objectContaining({ responsePhase: "final" }),
    }),
  );
  expect(rpc.nativeDispose).toHaveBeenCalledOnce();
});

it("keeps a refused steer queued and the turn on the earlier prompt", async () => {
  const { run, rpc, steer } = await steerable();
  const taken = steer({ id: "steer-1", text: "More", attachments: [] });
  await tick();
  rpc.prompts[1].reject(
    Object.assign(new Error("Can't add this prompt to session"), { code: -32603 }),
  );
  const refused = await taken.then(() => undefined, (error) => error);
  expect(refused).toBeInstanceOf(SteerUnavailable);
  expect(refused.closing).toBe(false);
  // The refusal is not the turn's: the earlier prompt still answers for it.
  rpc.notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "DONE" } });
  rpc.prompts[0].resolve({ stopReason: "end_turn" });
  await run;
});

it("sends a steer made during a pending approval once it is answered", async () => {
  let answer!: (value: { allow: boolean; optionId?: string }) => void;
  const approve = vi.fn(
    () => new Promise<{ allow: boolean; optionId?: string }>((resolve) => (answer = resolve)),
  );
  const { run, rpc, steer } = await steerable({ approve });
  rpc.onMessage({
    id: 7,
    method: "session/request_permission",
    params: {
      sessionId: rpc.sessionId,
      toolCall: { toolCallId: "call_run", kind: "execute", title: "Run" },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    },
  });
  await tick();
  const taken = steer({ id: "steer-1", text: "And then stop.", attachments: [] });
  await tick();
  // agy would refuse it now (-32603): it waits for the person's answer instead.
  expect(rpc.prompts).toHaveLength(1);
  answer({ allow: true, optionId: "allow" });
  await tick();
  await tick();
  expect(rpc.sent).toContainEqual({
    id: 7,
    result: { outcome: { outcome: "selected", optionId: "allow" } },
  });
  expect(rpc.prompts).toHaveLength(2);
  rpc.prompts[0].resolve({ stopReason: "end_turn" });
  await expect(taken).resolves.toEqual({ delivery: "provider" });
  rpc.prompts[1].resolve({ stopReason: "end_turn" });
  await run;
});

it("sends rapid steers one at a time, each taking the turn from the one before", async () => {
  const { run, rpc, steer } = await steerable();
  const first = steer({ id: "a", text: "A", attachments: [] });
  const second = steer({ id: "b", text: "B", attachments: [] });
  await tick();
  const texts = () => rpc.prompts.map((prompt: any) => prompt.params.prompt.at(-1).text);
  expect(texts()).toEqual(["hello", "A"]);
  rpc.prompts[0].resolve({ stopReason: "end_turn" });
  await first;
  await tick();
  expect(texts()).toEqual(["hello", "A", "B"]);
  rpc.prompts[1].resolve({ stopReason: "end_turn" });
  await expect(second).resolves.toEqual({ delivery: "provider" });
  rpc.prompts[2].resolve({ stopReason: "end_turn" });
  await run;
});

it("refuses a steer once the turn is over, for the next turn to carry it", async () => {
  const { run, rpc, steer, removeSteer } = await steerable();
  rpc.prompts[0].resolve({ stopReason: "end_turn" });
  await run;
  expect(removeSteer).toHaveBeenCalledOnce();
  const refused = await steer({ id: "late", text: "Late", attachments: [] }).then(
    () => undefined,
    (error) => error,
  );
  expect(refused).toBeInstanceOf(SteerUnavailable);
  expect(refused.closing).toBe(true);
  expect(rpc.prompts).toHaveLength(1);
});

it("stops a steered turn by cancelling its session and waiting for the steered prompt", async () => {
  const { run, rpc, controller, steer } = await steerable();
  const taken = steer({ id: "steer-1", text: "More", attachments: [] });
  await tick();
  rpc.prompts[0].resolve({ stopReason: "end_turn" });
  await taken;
  const stopped = expect(run).rejects.toBeInstanceOf(ProviderInterrupted);
  controller.abort();
  let ended = false;
  void run.then(() => (ended = true), () => (ended = true));
  await tick();
  expect(rpc.sent).toContainEqual({
    method: "session/cancel",
    params: { sessionId: rpc.sessionId },
  });
  expect(ended).toBe(false);
  rpc.prompts[1].resolve({ stopReason: "cancelled" });
  await stopped;
  expect(rpc.nativeDispose).toHaveBeenCalledOnce();
});

it("rejects a resume rebound to another native chat before dispatching any model input", async () => {
  mock.resumesAs = "different-session";
  const { c } = context({ session: session("expected") });
  await expect(antigravity(c)).rejects.toThrow("expected native session");
  expect(
    mock.instances[0].requests.some(
      (request: any) => request.method === "session/prompt",
    ),
  ).toBe(false);
});

it("requires a saved Cadrega login without opening a browser or starting a model", async () => {
  await rm(join(mock.profile, "antigravity-acp", "antigravity-oauth-token"));
  const { c } = context();
  await expect(antigravity(c)).rejects.toThrow(
    "Sign in to Antigravity from Settings",
  );
  expect(
    mock.instances[0].requests.map((request: any) => request.method),
  ).toEqual(["initialize"]);
  expect(mock.instances[0].nativeDispose).toHaveBeenCalledOnce();
});

it("fails incomplete streams and native errors without publishing an unconfirmed checkpoint", async () => {
  const malformed = await started();
  const incomplete = expect(malformed.run).rejects.toBeInstanceOf(
    ProviderFailure,
  );
  malformed.rpc.resolvePrompt({});
  await incomplete;
  const failed = await started();
  const native = Object.assign(new Error("Request throttled"), {
    code: -32603,
    data: { httpStatus: 429 },
  });
  const rejected = expect(failed.run).rejects.toMatchObject({
    failure: { class: "rate_limit", retryable: true },
    checkpoint: undefined,
  });
  failed.rpc.rejectPrompt(native);
  await rejected;
  expect(
    failed.events.some(
      (event) => event.type === "turn.native" && event.checkpoint,
    ),
  ).toBe(false);
});

it("loads the catalog from native configuration with no user prompt and disposes only its empty session", async () => {
  const result = await probeAntigravity("/workspace");
  expect(result.models.map((entry) => entry.model)).toEqual([
    "native-model",
    "other-model",
  ]);
  expect(result.permissionModes).toEqual(["ask", "acceptEdits", "fullAccess"]);
  expect(
    mock.instances[0].requests.some(
      (request: any) => request.method === "session/prompt",
    ),
  ).toBe(false);
  expect(
    mock.instances[0].requests.find(
      (request: any) => request.method === "session/new",
    ).params.cwd,
  ).toMatch(/cadrega-antigravity-catalog-/);
  expect(mock.instances[0].nativeDispose).toHaveBeenCalledOnce();
});

it("never offers persistent ACP decisions with an unproven storage scope", () => {
  expect(
    antigravityApprovalOptions({
      options: [
        { optionId: "once", name: "Allow once", kind: "allow_once" },
        { optionId: "always", name: "Allow always", kind: "allow_always" },
        { optionId: "deny", name: "Deny once", kind: "reject_once" },
        { optionId: "never", name: "Deny always", kind: "reject_always" },
      ],
    }),
  ).toEqual([
    { id: "once", label: "Allow once", allow: true, scope: "once" },
    { id: "deny", label: "Deny once", allow: false, scope: "once" },
  ]);
});

it("removes only probe files whose native metadata proves the temporary cwd", async () => {
  const owned = "11111111-1111-4111-8111-111111111111";
  const foreign = "22222222-2222-4222-8222-222222222222";
  const unknown = "33333333-3333-4333-8333-333333333333";
  const conversations = join(mock.profile, "antigravity-acp", "conversations");
  const brain = join(mock.profile, "antigravity-acp", "brain");
  await mkdir(conversations, { recursive: true });
  for (const id of [owned, foreign, unknown]) {
    await writeFile(join(conversations, `${id}.db`), id);
    await mkdir(join(brain, id), { recursive: true });
    await writeFile(join(brain, id, "note.md"), id);
  }
  await writeFile(
    join(conversations, `${owned}.meta`),
    JSON.stringify({ cwd: "/tmp/owned-probe" }),
  );
  await writeFile(
    join(conversations, `${foreign}.meta`),
    JSON.stringify({ cwd: "/workspace/real-chat" }),
  );
  await removeAntigravityProbeSession(mock.profile, owned, "/tmp/owned-probe");
  await removeAntigravityProbeSession(
    mock.profile,
    foreign,
    "/tmp/owned-probe",
  );
  await removeAntigravityProbeSession(
    mock.profile,
    unknown,
    "/tmp/owned-probe",
  );
  await removeAntigravityProbeSession(
    mock.profile,
    "../../real-chat",
    "/tmp/owned-probe",
  );
  await expect(
    readFile(join(conversations, `${owned}.db`), "utf8"),
  ).rejects.toMatchObject({ code: "ENOENT" });
  await expect(
    readFile(join(brain, owned, "note.md"), "utf8"),
  ).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(join(conversations, `${foreign}.db`), "utf8")).toBe(
    foreign,
  );
  expect(await readFile(join(brain, foreign, "note.md"), "utf8")).toBe(foreign);
  expect(await readFile(join(conversations, `${unknown}.db`), "utf8")).toBe(
    unknown,
  );
});

it("disposes a launch that arrives after Stop without initializing or dispatching input", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const resolveRuntime = vi.mocked(resolveAntigravityRuntime);
  const launch = resolveRuntime.getMockImplementation()!;
  resolveRuntime.mockImplementationOnce(async (env) => {
    await pending;
    return launch(env);
  });
  const { c, controller } = context();
  const stopped = expect(antigravity(c)).rejects.toBeInstanceOf(
    ProviderInterrupted,
  );
  controller.abort();
  release();
  await stopped;
  expect(mock.instances[0].requests).toEqual([]);
  expect(mock.instances[0].nativeDispose).toHaveBeenCalledOnce();
});

it("awaits the same owned process cleanup when close races with turn finalization", async () => {
  const { c } = context();
  const live = new AntigravitySession(c);
  await live.open();
  const rpc = mock.instances[0];
  let release!: () => void;
  rpc.nativeDispose.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  let finished = false;
  const first = live.close();
  const second = live.close().then(() => {
    finished = true;
  });
  await tick();
  expect(finished).toBe(false);
  release();
  await Promise.all([first, second]);
  expect(finished).toBe(true);
  expect(rpc.nativeDispose).toHaveBeenCalledOnce();
});

it("reads ACP stopReason refusal as Antigravity's exhausted quota", async () => {
  mock.onPrompt = (rpc) => rpc.resolvePrompt({ stopReason: "refusal" });
  const { c } = context();
  await expect(antigravity(c)).rejects.toMatchObject({
    failure: {
      class: "usage_limit",
      retryable: false,
      code: "QUOTA_EXHAUSTED",
    },
  });
});

it("extracts MCP server and tool on Antigravity tool_call so cadrega_turn set_goals is recognized and hidden", async () => {
  const { AntigravityNormalizer } = await import("./antigravity-normalizer");
  const { isTurnGoalsTool } = await import("@cadrega/contracts");
  const { TurnEmitter } = await import("./types");
  const { c, events } = context();
  const emit = new TurnEmitter(c);
  const normalizer = new AntigravityNormalizer(emit, "sess-1", "gemini-3");
  normalizer.update({
    sessionId: "sess-1",
    update: {
      sessionUpdate: "tool_call",
      toolCallId: "tc-goals",
      title: "call_mcp_tool",
      status: "in_progress",
      rawInput: { ServerName: "cadrega_turn", ToolName: "set_goals", Arguments: { goal: "Ship" } },
      _meta: { is_mcp_tool_call: true },
    },
  });
  const startedEvent = events.find((e) => e.type === "item.start");
  expect(startedEvent?.type).toBe("item.start");
  if (!startedEvent || startedEvent.type !== "item.start") return;
  expect(startedEvent.item.activity).toMatchObject({
    kind: "mcp",
    server: "cadrega_turn",
    tool: "set_goals",
  });
  expect(isTurnGoalsTool(startedEvent.item.activity, "antigravity")).toBe(true);
  // Also verify Grok / Claude / Meta prefixed MCP names match isTurnGoalsTool
  expect(
    isTurnGoalsTool(
      { server: "cadrega_turn", tool: "cadrega_turn__set_goals" },
      "grok",
    ),
  ).toBe(true);
  expect(
    isTurnGoalsTool(
      { server: "cadrega_turn", tool: "mcp__cadrega_turn__set_goals" },
      "meta",
    ),
  ).toBe(true);
  expect(
    isTurnGoalsTool(
      { server: "cadrega_turn", tool: "mcp__cadrega_turn__set_goals" },
      "claude",
    ),
  ).toBe(true);
  // Direct eager ACP call observed in live Antigravity runs (title = "cadrega_turn_set_goals", no ServerName)
  events.length = 0;
  normalizer.update({
    sessionId: "sess-1",
    update: {
      sessionUpdate: "tool_call",
      toolCallId: "tc-goals-direct",
      title: "cadrega_turn_set_goals",
      status: "in_progress",
      rawInput: { goal: "Antigravity live check" },
    },
  });
  const directEvent = events.find((e) => e.type === "item.start");
  expect(directEvent?.type).toBe("item.start");
  if (!directEvent || directEvent.type !== "item.start") return;
  expect(directEvent.item.activity).toMatchObject({
    kind: "mcp",
    server: "cadrega_turn",
    tool: "set_goals",
  });
  expect(isTurnGoalsTool(directEvent.item.activity, "antigravity")).toBe(true);
  // Also tolerate already-persisted raw items without server
  expect(
    isTurnGoalsTool({ tool: "cadrega_turn_set_goals" }, "antigravity"),
  ).toBe(true);
});

it.each([
  [["Done\n", "<!-- GO", "AL_COMPLETE ", "-->\n"], "Done"],
  [["A <!-- GOAL_COMPLETE -->", " example"], "A <!-- GOAL_COMPLETE --> example"],
  [["Unfinished <!-- GOAL"], "Unfinished <!-- GOAL"],
] as const)("removes only a trailing completion marker from ACP text %j", async (chunks, expected) => {
  const { rpc, events, run } = await started({ modes: ["goal"] });
  for (const text of chunks) rpc.notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  rpc.resolvePrompt({ stopReason: "end_turn" });
  await run;
  expect(events.flatMap(e => e.type === "item.part" ? [e.text] : []).join("")).toBe(expected);
});
