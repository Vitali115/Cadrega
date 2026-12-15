import { afterEach, expect, it, vi } from "vitest";
import { createServer } from "node:http";
const native = vi.hoisted(() => ({ claude: null as any, codex: null as any }));
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ options }: any) => {
    native.claude = options;
    return { close() {} };
  },
}));
vi.mock("./json-rpc", () => ({
  JsonRpcProcess: class {
    constructor(_binary: string, args: string[], _cwd: string, env: any) {
      native.codex = { args, env };
    }
    async dispose() {}
  },
}));
import { ClaudeSession } from "./claude-session";
import { CodexSession, configuredShellExcludes } from "./codex-session";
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
const context = (provider: "claude" | "codex", access: { url: string; token: string }): ProviderContext => ({
  conversationId: "c",
  runId: "r",
  turnId: "t",
  provider,
  cwd: "/tmp",
  model: "",
  text: "",
  instruction: "",
  session: null,
  env: {},
  signal: new AbortController().signal,
  emit() {},
  approve: async () => ({ allow: false }),
  pullRequests: access,
});

for (const provider of ["claude", "codex"] as const) {
  it(`${provider} reaches cadrega_pull_requests through the session bridge, without a permission prompt`, async () => {
    const target = await upstream();
    const c = context(provider, { url: target.url, token: "core-token" });
    const prepared = (await SessionMcp.open(c, c.signal))!;
    expect(prepared.access.pullRequests?.url).toMatch(/\/pullRequests$/);
    const options = { cwd: "/tmp", env: {}, instruction: "", permissionMode: "ask" as const, ...prepared.access };
    const session = provider === "claude" ? await ClaudeSession.open(options, "hello", prepared.bridge) : new CodexSession(options, prepared.bridge);
    cleanup.unshift(() => session.close());
    let access: { url: string; token: string };
    if (provider === "claude") {
      const config = native.claude.mcpServers.cadrega_pull_requests;
      access = { url: config.url, token: config.headers.Authorization.slice(7) };
      // Linking only records the pull request on the chat: allowed without asking.
      expect(native.claude.allowedTools).toEqual([
        "mcp__cadrega_pull_requests__link_pull_request",
        "mcp__cadrega_pull_requests__list_pull_requests",
        "mcp__cadrega_pull_requests__unlink_pull_request",
      ]);
      expect(native.claude.permissionMode).toBe("default");
    } else {
      const args: string[] = native.codex.args;
      const url = args.find((s) => s.startsWith("mcp_servers.cadrega_pull_requests.url="))!;
      access = { url: JSON.parse(url.slice(url.indexOf("=") + 1)), token: native.codex.env.CADREGA_PULL_REQUESTS_TOKEN };
      expect(args).toContain('mcp_servers.cadrega_pull_requests.default_tools_approval_mode="approve"');
      expect(args).toContain('mcp_servers.cadrega_pull_requests.bearer_token_env_var="CADREGA_PULL_REQUESTS_TOKEN"');
    }
    expect(session.key.split("|")).toContain("pullRequests");
    const response = await fetch(access.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${access.token}`, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(200);
    // The native side holds the bridge's token; the core's travels only upstream.
    expect(access.token).not.toBe("core-token");
    expect(target.received).toEqual([{ path: "/mcp", authorization: "Bearer core-token" }]);
  });
}

it("names the server the same way for Grok and Meta Code", () => {
  const access = { url: "http://127.0.0.1:1/pullRequests", token: "t" };
  expect(grokMcp({ pullRequests: access })).toEqual([
    { type: "http", name: "cadrega_pull_requests", url: access.url, headers: [{ name: "Authorization", value: "Bearer t" }] },
  ]);
  expect(metaMcp({ pullRequests: access, canvas: access })).toEqual({
    mcpServers: {
      cadrega_canvas: expect.objectContaining({ url: access.url }),
      cadrega_pull_requests: { transport: "streamableHttp", url: access.url, headers: { Authorization: "Bearer t" }, mode: "required" },
    },
  });
});

const orchestraTools = [
  "mcp__cadrega_orchestra__orchestra_catalog",
  "mcp__cadrega_orchestra__orchestra_start",
  "mcp__cadrega_orchestra__orchestra_send",
  "mcp__cadrega_orchestra__orchestra_wait",
  "mcp__cadrega_orchestra__orchestra_list",
  "mcp__cadrega_orchestra__orchestra_stop",
  "mcp__cadrega_orchestra__orchestra_score",
  "mcp__cadrega_orchestra__orchestra_answer",
  "mcp__cadrega_orchestra__orchestra_note",
  "mcp__cadrega_orchestra__orchestra_set",
];
for (const provider of ["claude", "codex"] as const) {
  it(`${provider} reaches cadrega_orchestra through the session bridge, without a permission prompt`, async () => {
    const target = await upstream();
    const { pullRequests: _, ...rest } = context(provider, { url: "", token: "" });
    const c: ProviderContext = { ...rest, orchestra: { url: target.url, token: "core-token" } };
    const prepared = (await SessionMcp.open(c, c.signal))!;
    expect(prepared.access.orchestra?.url).toMatch(/\/orchestra$/);
    const options = { cwd: "/tmp", env: {}, instruction: "", permissionMode: "ask" as const, ...prepared.access };
    const session = provider === "claude" ? await ClaudeSession.open(options, "hello", prepared.bridge) : new CodexSession(options, prepared.bridge);
    cleanup.unshift(() => session.close());
    let access: { url: string; token: string };
    if (provider === "claude") {
      const config = native.claude.mcpServers.cadrega_orchestra;
      expect(config.type).toBe("http");
      access = { url: config.url, token: config.headers.Authorization.slice(7) };
      // The chats an agent starts show in its chat and the person can stop them: no prompt.
      expect(native.claude.allowedTools).toEqual(orchestraTools);
      expect(native.claude.permissionMode).toBe("default");
    } else {
      const args: string[] = native.codex.args;
      const url = args.find((s) => s.startsWith("mcp_servers.cadrega_orchestra.url="))!;
      access = { url: JSON.parse(url.slice(url.indexOf("=") + 1)), token: native.codex.env.CADREGA_ORCHESTRA_TOKEN };
      expect(args).toContain('mcp_servers.cadrega_orchestra.default_tools_approval_mode="approve"');
      expect(args).toContain('mcp_servers.cadrega_orchestra.bearer_token_env_var="CADREGA_ORCHESTRA_TOKEN"');
      expect(args).toContain("mcp_servers.cadrega_orchestra.startup_timeout_sec=10");
      expect(args).toContain("mcp_servers.cadrega_orchestra.tool_timeout_sec=60");
      expect(args.join(" ")).not.toContain(access.token);
      // The shells Codex opens never see the token.
      const exclude = args.find((arg) => arg.startsWith("shell_environment_policy.exclude="))!;
      expect(JSON.parse(exclude.slice(exclude.indexOf("=") + 1))).toContain("CADREGA_ORCHESTRA_TOKEN");
    }
    expect(session.key.split("|")).toContain("orchestra");
    const response = await fetch(access.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${access.token}`, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(200);
    expect(access.token).not.toBe("core-token");
    expect(target.received).toEqual([{ path: "/mcp", authorization: "Bearer core-token" }]);
  });
}

it("names cadrega_orchestra the same way for Grok, Antigravity and Meta Code", () => {
  const access = { url: "http://127.0.0.1:1/orchestra", token: "t" };
  const http = { type: "http", name: "cadrega_orchestra", url: access.url, headers: [{ name: "Authorization", value: "Bearer t" }] };
  expect(grokMcp({ orchestra: access })).toEqual([http]);
  expect(antigravityMcp({ orchestra: access })).toEqual([http]);
  expect(metaMcp({ orchestra: access })).toEqual({
    mcpServers: {
      cadrega_orchestra: { transport: "streamableHttp", url: access.url, headers: { Authorization: "Bearer t" }, mode: "required" },
    },
  });
});

const computersTools = [
  "mcp__cadrega_computers__computers_list",
  "mcp__cadrega_computers__job_start",
  "mcp__cadrega_computers__job_list",
  "mcp__cadrega_computers__job_send",
  "mcp__cadrega_computers__job_stop",
  "mcp__cadrega_computers__job_wait",
];
for (const provider of ["claude", "codex"] as const) {
  it(`${provider} reaches cadrega_computers through the session bridge, without a permission prompt`, async () => {
    const target = await upstream();
    const { pullRequests: _, ...rest } = context(provider, { url: "", token: "" });
    const c: ProviderContext = { ...rest, computers: { url: target.url, token: "core-token" } };
    const prepared = (await SessionMcp.open(c, c.signal))!;
    expect(prepared.access.computers?.url).toMatch(/\/computers$/);
    const options = { cwd: "/tmp", env: {}, instruction: "", permissionMode: "ask" as const, ...prepared.access };
    const session = provider === "claude" ? await ClaudeSession.open(options, "hello", prepared.bridge) : new CodexSession(options, prepared.bridge);
    cleanup.unshift(() => session.close());
    let access: { url: string; token: string };
    if (provider === "claude") {
      const config = native.claude.mcpServers.cadrega_computers;
      expect(config.type).toBe("http");
      access = { url: config.url, token: config.headers.Authorization.slice(7) };
      // Work entrusted to another Computer shows in its chat with its stop, as Orchestra's chats: no prompt.
      expect(native.claude.allowedTools).toEqual(computersTools);
      expect(native.claude.permissionMode).toBe("default");
    } else {
      const args: string[] = native.codex.args;
      const url = args.find((s) => s.startsWith("mcp_servers.cadrega_computers.url="))!;
      access = { url: JSON.parse(url.slice(url.indexOf("=") + 1)), token: native.codex.env.CADREGA_COMPUTERS_TOKEN };
      expect(args).toContain('mcp_servers.cadrega_computers.default_tools_approval_mode="approve"');
      expect(args).toContain('mcp_servers.cadrega_computers.bearer_token_env_var="CADREGA_COMPUTERS_TOKEN"');
      expect(args).toContain("mcp_servers.cadrega_computers.startup_timeout_sec=10");
      // job_wait may wait 120 s.
      expect(args).toContain("mcp_servers.cadrega_computers.tool_timeout_sec=150");
      expect(args.join(" ")).not.toContain(access.token);
      const exclude = args.find((arg) => arg.startsWith("shell_environment_policy.exclude="))!;
      expect(JSON.parse(exclude.slice(exclude.indexOf("=") + 1))).toContain("CADREGA_COMPUTERS_TOKEN");
    }
    expect(session.key.split("|")).toContain("computers");
    const response = await fetch(access.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${access.token}`, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(200);
    expect(access.token).not.toBe("core-token");
    expect(target.received).toEqual([{ path: "/mcp", authorization: "Bearer core-token" }]);
  });
}

it("names cadrega_computers the same way for Grok, Antigravity and Meta Code", () => {
  const access = { url: "http://127.0.0.1:1/computers", token: "t" };
  const http = { type: "http", name: "cadrega_computers", url: access.url, headers: [{ name: "Authorization", value: "Bearer t" }] };
  expect(grokMcp({ computers: access })).toEqual([http]);
  expect(antigravityMcp({ computers: access })).toEqual([http]);
  expect(metaMcp({ computers: access })).toEqual({
    mcpServers: {
      cadrega_computers: { transport: "streamableHttp", url: access.url, headers: { Authorization: "Bearer t" }, mode: "required" },
    },
  });
});

it("lets a job_wait through the bridge for longer than another tool's minute", async () => {
  // The limit the bridge gives each call upstream: job_wait's 120 s fit in cadrega_computers' alone.
  const received: string[] = [];
  const server = createServer((req, res) => {
    received.push(req.url ?? "");
    req.resume();
    res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`;
  const timeouts: number[] = [];
  const original = AbortSignal.timeout;
  AbortSignal.timeout = (ms: number) => (timeouts.push(ms), original.call(AbortSignal, ms));
  cleanup.push(async () => void (AbortSignal.timeout = original));
  const { pullRequests: _, ...rest } = context("claude", { url: "", token: "" });
  const c: ProviderContext = { ...rest, computers: { url, token: "core-token" }, orchestra: { url, token: "core-token" } };
  const prepared = (await SessionMcp.open(c, c.signal))!;
  cleanup.unshift(() => prepared.bridge.close());
  for (const name of ["computers", "orchestra"] as const) {
    const target = prepared.access[name]!;
    const response = await fetch(target.url, { method: "POST", headers: { Authorization: `Bearer ${target.token}`, "Content-Type": "application/json" }, body: "{}" });
    expect(response.status).toBe(200);
  }
  expect(timeouts).toEqual([150_000, 60_000]);
  expect(received).toEqual(["/mcp", "/mcp"]);
});

const wallet = {
  token: "session-token",
  servers: [{ name: "wallet_linear", label: "Linear", url: "http://127.0.0.1:1/c/linear" }],
};

it("gives every provider the wallet's loopback servers with the session's token, and nothing else", async () => {
  const auth = { name: "Authorization", value: "Bearer session-token" };
  expect(grokMcp({ wallet })).toEqual([{ type: "http", name: "wallet_linear", url: wallet.servers[0]!.url, headers: [auth] }]);
  expect(antigravityMcp({ wallet })).toEqual([{ type: "http", name: "wallet_linear", url: wallet.servers[0]!.url, headers: [auth] }]);
  // A service being down must not stop a Meta session, unlike Cadrega's own servers.
  expect(metaMcp({ wallet })).toEqual({
    mcpServers: {
      wallet_linear: { transport: "streamableHttp", url: wallet.servers[0]!.url, headers: { Authorization: "Bearer session-token" }, mode: "optional" },
    },
  });
  await ClaudeSession.open({ cwd: "/tmp", env: {}, instruction: "", permissionMode: "ask", wallet }, "hello");
  expect(native.claude.mcpServers.wallet_linear).toEqual({ type: "http", url: wallet.servers[0]!.url, headers: { Authorization: "Bearer session-token" } });
  // Someone else's tools still ask: nothing is allowed ahead of time.
  expect(native.claude.allowedTools ?? []).not.toContain(expect.stringContaining("wallet_"));
});

it("keeps the wallet's token out of the shells Codex opens, with the person's own exclusions", () => {
  new CodexSession({ cwd: "/tmp", env: {}, instruction: "", permissionMode: "ask", wallet });
  const args: string[] = native.codex.args;
  expect(args).toContain(`mcp_servers.wallet_linear.url=${JSON.stringify(wallet.servers[0]!.url)}`);
  expect(args).toContain('mcp_servers.wallet_linear.bearer_token_env_var="CADREGA_WALLET_TOKEN"');
  expect(args.some((arg) => arg.includes("wallet_linear.default_tools_approval_mode"))).toBe(false);
  expect(args.join(" ")).not.toContain("session-token");
  expect(native.codex.env.CADREGA_WALLET_TOKEN).toBe("session-token");
  const exclude = args.find((arg) => arg.startsWith("shell_environment_policy.exclude="))!;
  expect(JSON.parse(exclude.slice(exclude.indexOf("=") + 1))).toEqual(expect.arrayContaining(["CADREGA_WALLET_TOKEN", "CADREGA_BROWSER_TOKEN"]));
});

it("reads the exclusions a Codex home already has", async () => {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const home = await mkdtemp(join(tmpdir(), "codex-home-"));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  expect(configuredShellExcludes(home)).toEqual([]);
  await writeFile(join(home, "config.toml"), `model = "x"\nexclude = ["not this one"]\n\n[shell_environment_policy]\ninherit = "all"\nexclude = [\n  "AWS_*",\n  'GH_TOKEN',\n]\n\n[tui]\nexclude = ["nor this"]\n`);
  expect(configuredShellExcludes(home)).toEqual(["AWS_*", "GH_TOKEN"]);
  // A bracket inside a pattern does not end the list.
  await writeFile(join(home, "config.toml"), `[shell_environment_policy]\nexclude = ["AWS_*", "*[Tt]oken*", "GH_TOKEN"] # mine\nset = { A = "not this" }\n`);
  expect(configuredShellExcludes(home)).toEqual(["AWS_*", "*[Tt]oken*", "GH_TOKEN"]);
});

it("leaves the session's key alone: a retained session keeps what it started with", () => {
  const key = (access?: typeof wallet) => ClaudeSession.keyFor({ cwd: "/tmp", env: {}, instruction: "", permissionMode: "ask", ...(access ? { wallet: access } : {}) });
  expect(key(wallet)).toBe(key());
});
