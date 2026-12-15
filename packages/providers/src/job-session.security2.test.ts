/**
 * Second security reading of delivery 4 (t4-sicurezza.md, «Second reading»): what a JOB's provider
 * session is started with. A job's turn reaches the adapters exactly as an ordinary «ask» chat's turn
 * with no Cadrega tool (the adapters have no notion of a job): these are the options the SDK and the
 * Codex app-server receive then. The native sides are stand-ins (vi.mock); nothing is spawned.
 */
import { afterEach, expect, it, vi } from "vitest";
const native = vi.hoisted(() => ({ claude: null as any, codex: null as any }));
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ options }: any) => {
    native.claude = options;
    return { close() {} };
  },
}));
vi.mock("./json-rpc", () => ({
  JsonRpcProcess: class {
    constructor(binary: string, args: string[], cwd: string, env: any) {
      native.codex = { binary, args, cwd, env };
    }
    async dispose() {}
  },
}));
import { ClaudeSession } from "./claude-session";
import { CodexSession } from "./codex-session";

const sessions: Array<{ close(): Promise<void> | void }> = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
});

it("J1 (the owner's rule of 29 Nov): a job's Claude session has an ordinary chat's options, its auto memory apart", async () => {
  // The reader's J1 read the isolation of 8b0efd6c (no setting source, strict MCP, hooks off), which
  // the owner undid; the separate auto memory of 6526f26b is kept.
  const s = await ClaudeSession.open({ cwd: "/tmp/progetto", env: {}, instruction: "", permissionMode: "ask", job: { memory: "/tmp/data/jobs/j/memory" } }, "hello");
  sessions.push(s);
  const o = native.claude;
  expect(o.settingSources).toEqual(["user", "project", "local"]);
  expect(o.strictMcpConfig).toBeUndefined();
  expect(o.settings).toEqual({ fastMode: false, autoMemoryEnabled: false, autoDreamEnabled: false, autoMemoryDirectory: "/tmp/data/jobs/j/memory" });
  expect(o.permissionMode).toBe("default");
  const chat = await ClaudeSession.open({ cwd: "/tmp/progetto", env: {}, instruction: "", permissionMode: "ask", attachmentsRoot: "/tmp/data/attachments" }, "hello");
  sessions.push(chat);
  expect(native.claude.settingSources).toEqual(["user", "project", "local"]);
  expect(native.claude.settings).toEqual({ fastMode: false });
  expect(native.claude.additionalDirectories).toEqual(["/tmp/data/attachments"]);
});

// Cadrega handles notifications itself. A provider command configured in notify must never run.
it("J2: the Codex app-server keeps the home's MCP servers and profiles with external notifications disabled", async () => {
  const s = new CodexSession({ cwd: "/tmp/progetto", env: { PATH: "/usr/bin" }, instruction: "", permissionMode: "ask" });
  sessions.push(s);
  const { args, env } = native.codex;
  // What Cadrega sets on the command line: no mcp_servers of its own for a job, nothing that empties the home's.
  expect(args.some((a: string) => a.startsWith("mcp_servers"))).toBe(false);
  expect(args.filter((a: string) => /^notify\b/.test(a))).toEqual(["notify=[]"]);
  expect(args[args.indexOf("notify=[]") - 1]).toBe("-c");
  expect(args.some((a: string) => /^(profile|model_providers|projects)\b/.test(a))).toBe(false);
  // The home is whatever the environment names (no account: the person's own CODEX_HOME, or ~/.codex by Codex's default).
  expect(env.CODEX_HOME).toBeUndefined();
});
