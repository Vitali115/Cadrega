/**
 * Delivery 4, the owner's change of course (29 Nov): a job's Claude session is an ORDINARY chat's of
 * that Mac (its setting sources, hooks, servers, environment), with one thing apart, kept as it was
 * built: its auto memory lives in a folder of the job's own. Asserted on what the Claude adapter
 * passes the SDK, the SDK a stand-in; the real CLI's own reading is job-cli.security3.test.ts.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { ProviderContext } from "./types";

const sdk = vi.hoisted(() => ({ options: [] as any[] }));
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ options }: any) => {
    sdk.options.push(options);
    return Object.assign(
      (async function* () {
        yield { type: "system", subtype: "init", session_id: `native-${sdk.options.length}` };
        yield { type: "result", subtype: "success", result: "ok" };
      })(),
      { close() {}, getContextUsage: async () => ({}) },
    );
  },
}));
import { claude } from "./claude";

/** The job's own memory folder as the core gives it (engine.ts `jobMemory`). */
const JOB_MEMORY = "/tmp/cadrega-data/jobs/00000000-0000-4000-8000-000000000001/memory";
const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const undo of cleanup.splice(0)) undo();
  sdk.options = [];
});

async function turn(job: boolean, extra: Partial<ProviderContext> = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "cadrega-job-session-"));
  cleanup.push(() => rmSync(cwd, { recursive: true, force: true }));
  await claude({
    conversationId: "c", runId: "r", turnId: "t", provider: "claude", cwd, model: "", text: "lavora", instruction: "ISTRUZIONE", session: null,
    signal: new AbortController().signal, env: { CADREGA_HISTORY_TOKEN: "t" }, emit: () => {}, approve: async () => ({ allow: false }),
    ...(job ? { job: { memory: JOB_MEMORY } } : {}),
    ...extra,
  } as unknown as ProviderContext);
  return sdk.options.at(-1)!;
}

it("a job's Claude session is built as an ordinary chat's: the three setting sources, no MCP fence, no hooks switched off, the person's environment; only its auto memory apart", async () => {
  const before = { ...process.env };
  process.env.GITHUB_TOKEN = "ghp_SYNTHETIC000000000000000000000000000";
  cleanup.push(() => {
    if (before.GITHUB_TOKEN === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = before.GITHUB_TOKEN;
  });
  const chat = await turn(false);
  const job = await turn(true);
  expect(job.settingSources).toEqual(["user", "project", "local"]);
  expect(job.settingSources).toEqual(chat.settingSources);
  expect(job.strictMcpConfig).toBeUndefined();
  expect(job.persistSession).toBeUndefined();
  expect(job.systemPrompt).toEqual(chat.systemPrompt);
  expect(job.env.GITHUB_TOKEN).toBe(chat.env.GITHUB_TOKEN);
  // The one thing apart: the auto memory, in the job's own folder, off both ways.
  expect(chat.settings).toEqual({ fastMode: false });
  expect(job.settings).toEqual({ fastMode: false, autoMemoryEnabled: false, autoDreamEnabled: false, autoMemoryDirectory: JOB_MEMORY });
  expect(job.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe("1");
  expect(chat.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBeUndefined();
});

it("a job's Claude session does not start without a memory folder of its own: it never falls back on the person's auto memory", async () => {
  const before = sdk.options.length;
  await expect(turn(false, { job: {} } as never)).rejects.toThrow(/no memory folder of its own/);
  expect(sdk.options.length).toBe(before);
});
