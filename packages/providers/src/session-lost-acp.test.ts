import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Event, Session } from "@cadrega/contracts";
import type { ProviderContext } from "./types";

// Antigravity and Grok no longer have the session a turn resumes (types.ts `sessionLost`). The ACP
// processes below answer as `agy acp` 1.5.x and the grok-4.7 CLI did on 13 Dec 2026 to an id they
// never had; a fresh session opens on the same process.
const mock = vi.hoisted(() => ({
  profile: "",
  instances: [] as any[],
  /** What a method answers instead of its usual answer, one call at a time. */
  refusals: {} as Record<string, unknown[]>,
}));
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
// The real error class stays: it is what a refused request rejects with, and what is classified.
vi.mock("./json-rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./json-rpc")>()),
  JsonRpcProcess: class {
    onMessage = (_message: any) => {};
    onExit = (_error: Error) => {};
    requests: { method: string; params: any }[] = [];
    sent: any[] = [];
    dispose = vi.fn(async () => {});
    constructor(
      public binary: string,
      public args: string[],
    ) {
      mock.instances.push(this);
    }
    get grok() {
      return this.args.includes("--no-leader");
    }
    send(message: any) {
      this.sent.push(message);
    }
    async request(method: string, params: any): Promise<any> {
      this.requests.push({ method, params });
      const refusal = mock.refusals[method]?.shift();
      if (refusal) throw refusal;
      if (method === "initialize")
        return this.grok
          ? {
              agentCapabilities: { loadSession: true, mcpCapabilities: { http: true }, promptCapabilities: { image: false } },
              authMethods: [{ id: "cached_token" }],
              _meta: { modelState: GROK_MODELS },
            }
          : structuredClone(AGY_INITIALIZE);
      if (method === "session/new")
        return this.grok
          ? { sessionId: "fresh-native", models: GROK_MODELS }
          : { sessionId: "fresh-native", configOptions: structuredClone(AGY_CONFIG) };
      if (method === "session/resume" || method === "session/load")
        return this.grok ? { models: GROK_MODELS } : { sessionId: params.sessionId, configOptions: structuredClone(AGY_CONFIG) };
      if (method === "session/set_config_option") return { configOptions: structuredClone(AGY_CONFIG) };
      if (method === "_x.ai/session/info") return { result: { turnIndex: 0, model: "grok-real", context: { used: 1, total: 500000 } } };
      if (method === "session/prompt") return new Promise((resolve) => setTimeout(() => resolve({ stopReason: "end_turn" }), 5));
      return {};
    }
  },
}));
const AGY_INITIALIZE = {
  protocolVersion: 1,
  agentInfo: { name: "Antigravity ACP Server", version: "1.5.25" },
  authMethods: [{ id: "oauth-personal" }],
  agentCapabilities: {
    loadSession: true,
    sessionCapabilities: { resume: {}, close: {}, load: {}, fork: {} },
    promptCapabilities: { image: true, audio: false, embeddedContext: true },
  },
};
const AGY_CONFIG = [
  {
    id: "model",
    category: "model",
    type: "select",
    currentValue: "native-model",
    options: [{ value: "native-model", name: "Native Model" }],
  },
  {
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
  },
];
const GROK_MODELS = {
  currentModelId: "grok-real",
  availableModels: [{ modelId: "grok-real", name: "Grok", _meta: { totalContextTokens: 500000, reasoningEfforts: [{ value: "high", default: true }] } }],
};
import { antigravity } from "./antigravity";
import { grok } from "./grok";
import { RpcRequestError } from "./json-rpc";

const OLD_BRIDGE = "[Cadrega session bridge: 2 turns you missed]\nOLD BRIDGE BODY\n\n";
const NEW_BRIDGE = "[Cadrega session bridge: this is a new session]\nNEW BRIDGE BODY\n\n";
const WORDS = "continua da dove eravamo";
const GONE = "00000000-1111-4222-8333-444444444444";
const rpc = (code: number, message: string, data?: unknown) => new RpcRequestError(code, message, data);
/** agy 1.5.x, an id it does not have. */
const AGY_RESUME_UNREAD = () => rpc(-32603, `Failed to read session ${GONE}; retry, or load it with session/load`);
const AGY_NOT_FOUND = () => rpc(-32002, `Session not found: ${GONE}`);
/** The grok CLI, an id it does not have. */
const GROK_NOT_FOUND = () => rpc(-32603, "Path not found.", { detail: "No such file or directory (os error 2)", code: "FS_NOT_FOUND" });

function context(provider: "antigravity" | "grok", extra: Partial<ProviderContext> = {}) {
  const events: Event[] = [];
  const c: ProviderContext = {
    conversationId: "chat",
    runId: "run",
    turnId: "turn",
    provider,
    cwd: "/tmp",
    model: provider === "antigravity" ? "native-model" : "",
    text: OLD_BRIDGE + WORDS,
    bridgePrefix: OLD_BRIDGE,
    instruction: "INSTRUCTION OF THE RESUMED SESSION",
    session: { nativeId: GONE, provider, conversationId: "chat" } as Session,
    permissionMode: "ask",
    env: {},
    signal: new AbortController().signal,
    emit: (event) => events.push(event),
    approve: async () => ({ allow: false }),
    ...extra,
  };
  return { c, events };
}
const agent = () => mock.instances.at(-1)!;
const asked = (method: string) => agent().requests.filter((r: any) => r.method === method);
const sessions = (events: Event[]) => events.filter((e) => e.type === "session").map((e) => (e as { nativeId: string }).nativeId);
const promptText = () => {
  const [prompt] = asked("session/prompt");
  return (prompt!.params.prompt as { type: string; text?: string }[]).filter((p) => p.type === "text").map((p) => p.text).join("\n---\n");
};
beforeEach(async () => {
  mock.instances = [];
  mock.refusals = {};
  mock.profile = await mkdtemp(join(tmpdir(), "cadrega-session-lost-agy-"));
  await mkdir(join(mock.profile, "antigravity-acp"));
  await writeFile(join(mock.profile, "antigravity-acp", "antigravity-oauth-token"), "{}");
});
afterEach(async () => {
  await rm(mock.profile, { recursive: true, force: true });
});

describe("Antigravity", () => {
  it("not_found: a resume agy cannot read, a load that says the session is gone → one question, session/new on the same process, new instruction and bridge", async () => {
    mock.refusals["session/resume"] = [AGY_RESUME_UNREAD()];
    mock.refusals["session/load"] = [AGY_NOT_FOUND()];
    const sessionLost = vi.fn(() => ({ instruction: "INSTRUCTION OF A FRESH SESSION", textPrefix: NEW_BRIDGE }));
    const { c, events } = context("antigravity", { sessionLost });
    await antigravity(c);
    expect(sessionLost).toHaveBeenCalledTimes(1);
    expect(sessionLost).toHaveBeenCalledWith({ reason: "not_found", method: "session/load", said: `Session not found: ${GONE}` });
    expect(mock.instances).toHaveLength(1);
    expect(agent().requests.map((r: any) => r.method).filter((m: string) => m.startsWith("session/") && m !== "session/set_config_option")).toEqual([
      "session/resume",
      "session/load",
      "session/new",
      "session/prompt",
    ]);
    expect(asked("session/new")[0]!.params.sessionId).toBeUndefined();
    const text = promptText();
    expect(text).toContain("INSTRUCTION OF A FRESH SESSION");
    expect(text).not.toContain("RESUMED");
    expect(text).toContain(NEW_BRIDGE + WORDS);
    expect(text).not.toContain("OLD BRIDGE");
    expect(sessions(events)).toEqual(["fresh-native"]);
  });

  it("a resume agy cannot read but its load can: the session goes on, nothing asked", async () => {
    mock.refusals["session/resume"] = [AGY_RESUME_UNREAD()];
    const sessionLost = vi.fn(() => ({ instruction: "NEVER", textPrefix: NEW_BRIDGE }));
    const { c, events } = context("antigravity", { sessionLost });
    await antigravity(c);
    expect(sessionLost).not.toHaveBeenCalled();
    expect(asked("session/new")).toHaveLength(0);
    expect(promptText()).toContain(OLD_BRIDGE + WORDS);
    expect(sessions(events)).toEqual([GONE]);
  });

  it("a resume that cannot be read, and a load refused for another reason: the resume's refusal stands", async () => {
    mock.refusals["session/resume"] = [AGY_RESUME_UNREAD()];
    mock.refusals["session/load"] = [rpc(-32603, "fetch failed: ECONNRESET")];
    const sessionLost = vi.fn(() => ({ instruction: "NEVER", textPrefix: NEW_BRIDGE }));
    const { c } = context("antigravity", { sessionLost });
    await expect(antigravity(c)).rejects.toThrow("Failed to read session");
    expect(sessionLost).not.toHaveBeenCalled();
    expect(asked("session/new")).toHaveLength(0);
  });

  it("not_found straight from session/resume (other ACP words): the same fresh session", async () => {
    mock.refusals["session/resume"] = [rpc(-32602, `Unknown session ${GONE}`)];
    const sessionLost = vi.fn(() => ({ instruction: "INSTRUCTION OF A FRESH SESSION", textPrefix: NEW_BRIDGE }));
    const { c, events } = context("antigravity", { sessionLost });
    await antigravity(c);
    expect(sessionLost).toHaveBeenCalledTimes(1);
    expect(asked("session/load")).toHaveLength(0);
    expect(sessions(events)).toEqual(["fresh-native"]);
  });

  for (const [kind, error] of [
    ["auth", () => rpc(-32000, "Authentication required")],
    ["network", () => rpc(-32603, "fetch failed: ECONNRESET")],
    ["rate limit", () => rpc(-32603, "Resource exhausted", { code: "RESOURCE_EXHAUSTED", status: 429 })],
    ["server", () => rpc(-32603, "Internal error", { status: 500 })],
  ] as const)
    it(`${kind}: never asks, and the turn fails as it always has`, async () => {
      mock.refusals["session/resume"] = [error()];
      const sessionLost = vi.fn(() => ({ instruction: "NEVER", textPrefix: NEW_BRIDGE }));
      const { c, events } = context("antigravity", { sessionLost });
      await expect(antigravity(c)).rejects.toBeTruthy();
      expect(sessionLost).not.toHaveBeenCalled();
      expect(asked("session/new")).toHaveLength(0);
      expect(asked("session/prompt")).toHaveLength(0);
      expect(sessions(events)).toEqual([]);
    });

  it("not_found twice (the fresh session refused as well): one question, no loop, the turn fails", async () => {
    mock.refusals["session/resume"] = [AGY_RESUME_UNREAD()];
    mock.refusals["session/load"] = [AGY_NOT_FOUND()];
    mock.refusals["session/new"] = [rpc(-32002, "Session not found: fresh")];
    const sessionLost = vi.fn(() => ({ instruction: "INSTRUCTION OF A FRESH SESSION", textPrefix: NEW_BRIDGE }));
    const { c } = context("antigravity", { sessionLost });
    await expect(antigravity(c)).rejects.toBeTruthy();
    expect(sessionLost).toHaveBeenCalledTimes(1);
    expect(asked("session/new")).toHaveLength(1);
    expect(asked("session/prompt")).toHaveLength(0);
  });

  it("not_found with the core saying no (or the core of today): the load's refusal stands", async () => {
    for (const extra of [{ sessionLost: vi.fn(() => undefined) }, { sessionUnreadable: vi.fn(() => ({ instruction: "NEVER" })) }]) {
      mock.refusals["session/resume"] = [AGY_RESUME_UNREAD()];
      mock.refusals["session/load"] = [AGY_NOT_FOUND()];
      const { c } = context("antigravity", extra);
      await expect(antigravity(c)).rejects.toThrow("Session not found");
      expect(asked("session/new")).toHaveLength(0);
    }
  });
});

describe("Grok", () => {
  it("not_found: a load whose files are gone → one question, session/new on the same process, new instruction and bridge", async () => {
    mock.refusals["session/load"] = [GROK_NOT_FOUND()];
    const sessionLost = vi.fn(() => ({ instruction: "INSTRUCTION OF A FRESH SESSION", textPrefix: NEW_BRIDGE }));
    const { c, events } = context("grok", { sessionLost });
    await grok(c);
    expect(sessionLost).toHaveBeenCalledTimes(1);
    expect(sessionLost).toHaveBeenCalledWith({
      reason: "not_found",
      method: "session/load",
      said: "Path not found. No such file or directory (os error 2)",
    });
    expect(mock.instances).toHaveLength(1);
    expect(asked("session/load")[0]!.params.sessionId).toBe(GONE);
    expect(asked("session/new")).toHaveLength(1);
    expect(asked("session/new")[0]!.params.sessionId).toBeUndefined();
    expect(asked("session/prompt")[0]!.params.sessionId).toBe("fresh-native");
    const text = promptText();
    expect(text).toContain("INSTRUCTION OF A FRESH SESSION");
    expect(text).not.toContain("RESUMED");
    expect(text).toContain(NEW_BRIDGE + WORDS);
    expect(text).not.toContain("OLD BRIDGE");
    expect(sessions(events)).toEqual(["fresh-native"]);
  });

  for (const [kind, error] of [
    ["auth", () => rpc(-32000, "Unauthorized", { code: "UNAUTHENTICATED" })],
    ["network", () => rpc(-32603, "error sending request: connection reset")],
    ["rate limit", () => rpc(-32603, "rate limited", { code: "RATE_LIMITED", status: 429 })],
    ["server", () => rpc(-32603, "Internal error", { status: 500 })],
  ] as const)
    it(`${kind}: never asks, and the turn fails as it always has`, async () => {
      mock.refusals["session/load"] = [error()];
      const sessionLost = vi.fn(() => ({ instruction: "NEVER", textPrefix: NEW_BRIDGE }));
      const { c, events } = context("grok", { sessionLost });
      await expect(grok(c)).rejects.toBeTruthy();
      expect(sessionLost).not.toHaveBeenCalled();
      expect(asked("session/new")).toHaveLength(0);
      expect(asked("session/prompt")).toHaveLength(0);
      expect(sessions(events)).toEqual([]);
    });

  it("not_found twice (the fresh session refused as well): one question, no loop, the turn fails", async () => {
    mock.refusals["session/load"] = [GROK_NOT_FOUND()];
    mock.refusals["session/new"] = [GROK_NOT_FOUND()];
    const sessionLost = vi.fn(() => ({ instruction: "INSTRUCTION OF A FRESH SESSION", textPrefix: NEW_BRIDGE }));
    const { c } = context("grok", { sessionLost });
    await expect(grok(c)).rejects.toBeTruthy();
    expect(sessionLost).toHaveBeenCalledTimes(1);
    expect(asked("session/new")).toHaveLength(1);
    expect(asked("session/prompt")).toHaveLength(0);
  });

  it("not_found with the core saying no (or the core of today): the load's refusal stands", async () => {
    for (const extra of [{ sessionLost: vi.fn(() => undefined) }, { sessionUnreadable: vi.fn(() => ({ instruction: "NEVER" })) }]) {
      mock.refusals["session/load"] = [GROK_NOT_FOUND()];
      const { c } = context("grok", extra);
      await expect(grok(c)).rejects.toBeTruthy();
      expect(asked("session/new")).toHaveLength(0);
    }
  });

  it("a fresh chat (nothing to load) never asks", async () => {
    mock.refusals["session/new"] = [GROK_NOT_FOUND()];
    const sessionLost = vi.fn(() => ({ instruction: "NEVER" }));
    const { c } = context("grok", { sessionLost, session: null });
    await expect(grok(c)).rejects.toBeTruthy();
    expect(sessionLost).not.toHaveBeenCalled();
  });
});
