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
import { CodexSession } from "./codex-session";
import { SessionMcp } from "./session-mcp";
import type { ProviderContext } from "./types";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
for (const provider of ["claude", "codex"] as const) {
  it(`${provider} reattaches native canvas credentials across a detached turn and closes them with the session`, async () => {
    const received: string[] = [];
    const upstream = createServer((req, res) => {
      received.push(req.headers.authorization ?? "");
      req.resume();
      res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    cleanup.push(async () => {
      upstream.closeAllConnections();
      await new Promise<void>((r) => upstream.close(() => r()));
    });
    const url = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/mcp`;
    const context = (token: string): ProviderContext => ({
      conversationId: "c",
      runId: token,
      turnId: token,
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
      canvas: { url, token },
    });
    const first = context("turn-one");
    const prepared = (await SessionMcp.open(first, first.signal))!;
    const options = {
      cwd: "/tmp",
      env: {},
      instruction: "",
      permissionMode: "ask" as const,
      ...prepared.access,
    };
    const session =
      provider === "claude"
        ? await ClaudeSession.open(options, "hello", prepared.bridge)
        : new CodexSession(options, prepared.bridge);
    cleanup.unshift(() => session.close());
    let access: { url: string; token: string };
    if (provider === "claude") {
      const config = native.claude.mcpServers.cadrega_canvas;
      access = {
        url: config.url,
        token: config.headers.Authorization.slice(7),
      };
    } else {
      const config = native.codex.args.find((s: string) =>
        s.startsWith("mcp_servers.cadrega_canvas.url="),
      );
      access = {
        url: JSON.parse(config.slice(config.indexOf("=") + 1)),
        token: native.codex.env.CADREGA_CANVAS_TOKEN,
      };
    }
    expect(access).toEqual(prepared.access.canvas);
    expect(access.token).not.toBe(first.canvas!.token);
    const call = () =>
      fetch(access.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${access.token}` },
        body: "{}",
      });
    session.attach(() => {}, first);
    expect((await call()).status).toBe(200);
    session.detach();
    session.onContinuation = () => {
      expect(session.pendingActivity()).toBe(true);
      session.attach(() => {}, context("turn-two"));
    };
    expect((await call()).status).toBe(200);
    expect(received).toEqual(["Bearer turn-one", "Bearer turn-two"]);
    await session.close();
    await expect(call()).rejects.toThrow();
    expect(received).toHaveLength(2);
  });
}
