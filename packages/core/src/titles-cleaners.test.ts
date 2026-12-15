import { afterEach, expect, it, vi } from "vitest";
import type { ModelCatalog } from "@cadrega/contracts";

/*
 * Titles' generators against the dictation's (the independent reading of 1 December 2026, its
 * proofs in review-tests/title-cleaners.proof.test.ts): no real process and no real model, the
 * Codex app-server and the Agent SDK are fakes.
 */
const fake = vi.hoisted(() => ({
  servers: [] as any[],
  queries: [] as any[],
  /** What the Codex app-server says it is (`account/read`). */
  codexAccount: { account: { type: "chatgpt", email: "k@example.com" } } as any,
  /** What the Claude session says it is (`accountInfo()`), and whether the prompt was read. */
  claudeAccount: { apiProvider: "firstParty", email: "k@example.com", subscriptionType: "Claude Max" } as any,
  promptRead: [] as string[],
}));
vi.mock("../../providers/src/json-rpc", () => ({
  JsonRpcProcess: class {
    onMessage = (_message: any) => {};
    onExit = () => {};
    dispose = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      this.exited = true;
    });
    send = vi.fn();
    request = vi.fn(async (method: string) => {
      if (method === "account/read") return fake.codexAccount;
      if (method === "thread/start") return { thread: { id: `thread-${fake.servers.indexOf(this)}` } };
      if (method === "turn/start") return { turn: { id: "turn" } };
      return {};
    });
    args: any[];
    exited = false;
    constructor(...args: any[]) {
      this.args = args;
      fake.servers.push(this);
    }
  },
}));
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: (options: any) => {
    fake.queries.push(options);
    return {
      accountInfo: async () => fake.claudeAccount,
      async *[Symbol.asyncIterator]() {
        fake.promptRead.push(String((await options.prompt.next()).value?.message?.content ?? ""));
        yield { type: "result", subtype: "success", result: "Kitchen estimates", usage: { input_tokens: 1, output_tokens: 1 } };
      },
      return: async () => ({}),
    };
  },
}));
vi.mock("../../providers/src/codex-instance", async (original) => ({ ...(await original<object>()), verifyCodexIdentity: async () => undefined }));

import { codexCleaner } from "./dictation/cleaners";
import { accountIdentity } from "../../providers/src/codex-instance";
import { grokDictationAuth } from "../../providers/src/voice-auth";
import { claudeIdentityRefused, codexIdentityRefused, titleClaudeEnvironment, titleCleaners, titleEnvironment, titleIdentity, writeTitle } from "./title-writers";

afterEach(() => {
  fake.servers.length = 0;
  fake.queries.length = 0;
  fake.promptRead.length = 0;
  fake.codexAccount = { account: { type: "chatgpt", email: "k@example.com" } };
  fake.claudeAccount = { apiProvider: "firstParty", email: "k@example.com", subscriptionType: "Claude Max" };
});
const launches = { claude: (id: string) => ({ instanceId: id, key: id }) };

const catalog: ModelCatalog = {
  models: [
    { provider: "codex", providerInstanceId: "codex:a", model: "luna" },
    { provider: "codex", providerInstanceId: "codex:b", model: "luna" },
  ] as ModelCatalog["models"],
  errors: {},
  voiceAccounts: { "codex:a": true, "codex:b": true },
};
const deps = { env: {}, root: "/tmp/cadrega-titles-test", catalog: async () => catalog, codexLaunch: (id: string) => ({ instanceId: id, key: id, home: "/unused", identity: accountIdentity({ account: { type: "chatgpt", email: "k@example.com" } }) }), claudeEnv: () => ({}) };

it.each(["codex:a", "codex:b"])("a title on %s never ends the process of a dictation at work", async (account) => {
  const dictation = codexCleaner(deps);
  const titles = titleCleaners(deps, launches);
  const stop = new AbortController();
  const dictating = dictation.clean({ system: "Clean", input: "Dictation", account: "codex:a", maxTokens: 100, signal: stop.signal }).catch(() => undefined);
  try {
    await vi.waitFor(() => expect(fake.servers[0]?.request).toHaveBeenCalledWith("turn/start", expect.anything()));
    const outcome = await writeTitle({ chat: { provider: "codex", providerInstanceId: account }, digest: "Test content", timeoutMs: 50 }, { cleaners: titles, catalog: deps.catalog });
    expect(outcome).toMatchObject({ ok: false, kind: "timeout" });
    // The dictation's process is untouched; the title had a process of its own, and it is gone.
    expect(fake.servers[0].dispose).not.toHaveBeenCalled();
    expect(fake.servers).toHaveLength(2);
    expect(fake.servers[1].dispose).toHaveBeenCalled();
  } finally {
    stop.abort();
    await dictating;
    dictation.close?.();
  }
});

it("a title that times out never ends another title's process on the same account", async () => {
  const titles = titleCleaners(deps, launches);
  const long = writeTitle({ chat: { provider: "codex", providerInstanceId: "codex:a" }, digest: "One", timeoutMs: 5_000 }, { cleaners: titles, catalog: deps.catalog });
  await vi.waitFor(() => expect(fake.servers[0]?.request).toHaveBeenCalledWith("turn/start", expect.anything()));
  const short = await writeTitle({ chat: { provider: "codex", providerInstanceId: "codex:a" }, digest: "Two", timeoutMs: 30 }, { cleaners: titles, catalog: deps.catalog });
  expect(short).toMatchObject({ ok: false, kind: "timeout" });
  expect(fake.servers[0].dispose).not.toHaveBeenCalled();
  // The first ends with its own answer, and its process with it.
  fake.servers[0].onMessage({ method: "item/completed", params: { threadId: "thread-0", item: { type: "agentMessage", text: "Confronto preventivi" } } });
  fake.servers[0].onMessage({ method: "turn/completed", params: { threadId: "thread-0", turn: { status: "completed" } } });
  expect(await long).toMatchObject({ ok: true, title: "Confronto preventivi" });
  expect(fake.servers[0].dispose).toHaveBeenCalled();
});

it("a cancel (the core closing) ends a title's own process at once", async () => {
  const titles = titleCleaners(deps, launches);
  const closing = new AbortController();
  const asked = writeTitle({ chat: { provider: "codex", providerInstanceId: "codex:a" }, digest: "One", timeoutMs: 5_000, signal: closing.signal }, { cleaners: titles, catalog: deps.catalog });
  await vi.waitFor(() => expect(fake.servers[0]?.request).toHaveBeenCalledWith("turn/start", expect.anything()));
  closing.abort();
  expect(await asked).toMatchObject({ ok: false, kind: "cancelled" });
  await vi.waitFor(() => expect(fake.servers[0].dispose).toHaveBeenCalled());
});

describe_env();
function describe_env() {
  const ambient = { ANTHROPIC_API_KEY: "synthetic-only", ANTHROPIC_AUTH_TOKEN: "t", ANTHROPIC_BASE_URL: "https://elsewhere.invalid", OPENAI_API_KEY: "o", XAI_API_KEY: "x", HOME: "/Users/k", PATH: "/bin" };
  it("a subscription account's call never carries a key or endpoint of the person's environment", async () => {
    const claudeCatalog: ModelCatalog = {
      models: [{ provider: "claude", model: "haiku", label: "Haiku" }] as ModelCatalog["models"],
      accounts: [{ id: "claude:default", name: "Claude", provider: "claude", kind: "account", managed: false, enabled: true, state: "connected" }],
      errors: {},
    };
    const env = titleEnvironment(ambient);
    const titles = titleCleaners({ ...deps, env, catalog: async () => claudeCatalog, claudeEnv: () => titleClaudeEnvironment({ instanceId: "claude:default", key: "claude:default" }, ambient) }, launches);
    const result = await writeTitle({ chat: { provider: "claude" }, digest: "Test content", timeoutMs: 1_000 }, { cleaners: titles, catalog: async () => claudeCatalog });
    expect(result).toMatchObject({ ok: true });
    expect(fake.queries[0].options.env).toEqual({ HOME: "/Users/k", PATH: "/bin" });
    expect(env).toEqual({ HOME: "/Users/k", PATH: "/bin" });
  });
  it("a default profile that the CLI reports signed in with an API key is not a subscription: «Automatico» does not call", async () => {
    const claudeCatalog: ModelCatalog = {
      models: [{ provider: "claude", model: "haiku", label: "Haiku" }] as ModelCatalog["models"],
      accounts: [{ id: "claude:default", name: "Claude", provider: "claude", kind: "account", managed: false, enabled: true, state: "connected", authType: "api_key" }],
      errors: {},
    };
    const titles = titleCleaners({ ...deps, catalog: async () => claudeCatalog }, launches);
    expect(await writeTitle({ chat: { provider: "claude" }, digest: "x", timeoutMs: 1_000 }, { cleaners: titles, catalog: async () => claudeCatalog })).toMatchObject({ ok: false, kind: "unavailable" });
    // Nor a sign-in Settings › Providers has not registered (its kind cannot be told).
    const unknown = { ...claudeCatalog, accounts: [] };
    expect(await writeTitle({ chat: { provider: "claude" }, digest: "x", timeoutMs: 1_000 }, { cleaners: titles, catalog: async () => unknown })).toMatchObject({ ok: false, kind: "unavailable" });
    expect(fake.queries).toHaveLength(0);
  });
  it("an API key profile the person chose runs on its own key, never an ambient one or endpoint", () => {
    const env = titleClaudeEnvironment({ instanceId: "claude:k", key: "k", home: "/profiles/k", kind: "apiKey", apiKey: "own-key" }, ambient);
    expect(env).toMatchObject({ ANTHROPIC_API_KEY: "own-key", CLAUDE_CONFIG_DIR: "/profiles/k" });
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    const managed = titleClaudeEnvironment({ instanceId: "claude:m", key: "m", home: "/profiles/m", kind: "account" }, ambient);
    expect(Object.keys(managed).filter((k) => k.startsWith("ANTHROPIC_"))).toEqual([]);
  });
}

/* ------------------------------------------- the third round: who the call really goes to */

it("(a) GROK_AUTH and the other ambient credentials never reach a title: Grok uses its login file", async () => {
  const credential = (key: string) => JSON.stringify({ "https://accounts.x.ai/sign-in": { key } });
  const env = titleEnvironment({ GROK_AUTH: credential("synthetic-ambient"), XAI_API_KEY: "k", CODEX_API_KEY: "c", CODEX_BASE_URL: "https://elsewhere.invalid", OPENAI_ORGANIZATION: "o", CLAUDE_CODE_USE_BEDROCK: "1", GROK_HOME: "/g", CODEX_HOME: "/c" });
  expect(env).toEqual({ GROK_HOME: "/g", CODEX_HOME: "/c" });
  expect(await grokDictationAuth(env, { file: async () => credential("synthetic-login") } as never)).toMatchObject({ token: "synthetic-login" });
});

const subscriptionCatalog: ModelCatalog = {
  models: [{ provider: "claude", model: "haiku", label: "Haiku" }, { provider: "codex", model: "luna" }] as ModelCatalog["models"],
  accounts: [
    { id: "claude:default", name: "Claude", provider: "claude", kind: "account", managed: false, enabled: true, state: "connected", email: "k@example.com" },
    { id: "codex:default", name: "Codex", provider: "codex", managed: false, enabled: true, state: "connected", email: "k@example.com" },
  ] as ModelCatalog["accounts"],
  voiceAccounts: { "codex:default": true },
  errors: {},
};
const subscription = { ...deps, catalog: async () => subscriptionCatalog, codexLaunch: (id: string) => ({ instanceId: id, key: id }) };

it("(b) Claude: the session says who it is before the text is yielded; not the account configured, nothing is sent", async () => {
  const titles = titleCleaners(subscription, launches);
  // The default profile now signed in with a key (or another account): refused, the prompt never read.
  for (const info of [
    { apiProvider: "firstParty", apiKeySource: "ANTHROPIC_API_KEY", tokenSource: "none", email: "k@example.com" },
    { apiProvider: "firstParty", tokenSource: "claude.ai", email: "someone-else@example.com" },
    { apiProvider: "bedrock", email: "k@example.com" },
  ]) {
    fake.claudeAccount = info;
    const out = await writeTitle({ chat: { provider: "claude" }, digest: "Secret chat text", timeoutMs: 1_000 }, { cleaners: titles, catalog: subscription.catalog });
    expect(out).toEqual({ ok: false, kind: "refused", reason: "L'accesso di «Claude» non è quello configurato in Impostazioni › Provider: il titolo non è stato scritto." });
  }
  expect(fake.promptRead).toEqual([]);
  // Who it should be: the text goes, after the check.
  // As a real Claude.ai session says it (1 December 2026): its backend, its subscription, its email; no key, no token source.
  fake.claudeAccount = { apiProvider: "firstParty", subscriptionType: "Claude Max", email: "K@example.com" };
  expect(await writeTitle({ chat: { provider: "claude" }, digest: "Secret chat text", timeoutMs: 1_000 }, { cleaners: titles, catalog: subscription.catalog })).toMatchObject({ ok: true });
  expect(fake.promptRead).toHaveLength(1);
});

it("(b) Codex: the default account's own process says who it is before the thread gets the text", async () => {
  const titles = titleCleaners(subscription, launches);
  for (const read of [{ account: { type: "apiKey" } }, { account: { type: "chatgpt", email: "replacement@example.com" } }, { account: null }]) {
    fake.codexAccount = read;
    const out = await writeTitle({ chat: { provider: "codex" }, digest: "Secret chat text", timeoutMs: 1_000 }, { cleaners: titles, catalog: subscription.catalog });
    expect(out).toEqual({ ok: false, kind: "refused", reason: "L'accesso di «Codex» non è quello configurato in Impostazioni › Provider: il titolo non è stato scritto." });
  }
  for (const server of fake.servers) {
    expect(server.request.mock.calls.map((c: any[]) => c[0])).not.toContain("thread/start");
    expect(server.dispose).toHaveBeenCalled();
    // Routed by the built-in OpenAI provider, whatever config.toml says.
    expect(server.args[1]).toEqual(expect.arrayContaining(["-c", 'model_provider="openai"']));
  }
});

it("(b) the deciders: a managed account by its marker, an API key profile by its key", () => {
  const managed = { instanceId: "claude:m", key: "m", home: "/p", kind: "account" as const, identity: "not-this-one" };
  expect(claudeIdentityRefused(managed, { apiProvider: "firstParty", tokenSource: "claude.ai", email: "k@example.com" } as never)).toBe(true);
  const key = { instanceId: "claude:k", key: "k", home: "/p", kind: "apiKey" as const, apiKey: "x" };
  expect(claudeIdentityRefused(key, { apiProvider: "firstParty", apiKeySource: "ANTHROPIC_API_KEY", tokenSource: "none" } as never)).toBe(false);
  expect(claudeIdentityRefused(key, { apiProvider: "firstParty", tokenSource: "claude.ai", email: "k@example.com" } as never)).toBe(true);
  expect(codexIdentityRefused({ instanceId: "codex:m", key: "m", home: "/p", identity: "marker" }, { account: { type: "chatgpt", email: "k@example.com" } }, false)).toBe(true);
  expect(codexIdentityRefused({ instanceId: "codex:k", key: "k" }, { account: { type: "apiKey" } }, true)).toBe(false);
  expect(codexIdentityRefused({ instanceId: "codex:k", key: "k" }, { account: { type: "chatgpt", email: "k@example.com" } }, true)).toBe(true);
});

it("(e) drain ends a title's process and resolves only once it has exited", async () => {
  const titles = titleCleaners(deps, launches);
  const closing = new AbortController();
  const asked = writeTitle({ chat: { provider: "codex", providerInstanceId: "codex:a" }, digest: "One", timeoutMs: 5_000, signal: closing.signal }, { cleaners: titles, catalog: deps.catalog });
  await vi.waitFor(() => expect(fake.servers[0]?.request).toHaveBeenCalledWith("turn/start", expect.anything()));
  closing.abort();
  await asked;
  await Promise.all(titles.map((c) => c.drain?.()));
  // A fake process "exits" 20 ms after it is told to end: drain waited for it.
  expect(fake.servers.map((p) => p.exited)).toEqual([true]);
});

/* ------------------------------------- the fourth round: a missing field is a refusal */

const claudeAi = { apiProvider: "firstParty", subscriptionType: "Claude Max", email: "k@example.com" } as const;

it("(1) Codex: a field the decision needs and the process did not give is a refusal", () => {
  const d = { instanceId: "codex:default", key: "default" };
  // The catalog knows an email: the live one must be there, not blank, and equal.
  expect(codexIdentityRefused(d, { account: { type: "chatgpt" } }, false, "expected@example.invalid")).toBe(true);
  expect(codexIdentityRefused(d, { account: { type: "chatgpt", email: "   " } }, false, "expected@example.invalid")).toBe(true);
  expect(codexIdentityRefused(d, { account: { type: "chatgpt", email: "other@example.invalid" } }, false, "expected@example.invalid")).toBe(true);
  expect(codexIdentityRefused(d, { account: { type: "chatgpt", email: " Expected@example.invalid " } }, false, "expected@example.invalid")).toBe(false);
  // A managed account without its marker: refused, never matched by email.
  expect(codexIdentityRefused({ ...d, instanceId: "codex:managed", home: "/unused" }, { account: { type: "chatgpt", email: "other@example.invalid" } }, false)).toBe(true);
  // The one open case: the default account the catalog knows nothing of: any ChatGPT sign-in.
  expect(codexIdentityRefused(d, { account: { type: "chatgpt" } }, false)).toBe(false);
  expect(codexIdentityRefused(d, { account: { type: "chatgpt" } }, false, "  ")).toBe(false);
  // A key account the person chose: a key, from that account's own folder.
  expect(codexIdentityRefused(d, { account: { type: "apiKey" } }, true)).toBe(false);
  expect(codexIdentityRefused(d, { account: null }, true)).toBe(true);
});

it("(1) Claude: a session that does not say its backend, its auth, its email, or a managed marker absent: refused", () => {
  const d = { instanceId: "claude:default", key: "default" };
  expect(claudeIdentityRefused(d, { email: " " } as never)).toBe(true);
  expect(claudeIdentityRefused(d, { email: "k@example.com" } as never), "no backend said").toBe(true);
  expect(claudeIdentityRefused(d, { apiProvider: "firstParty", email: "k@example.com" } as never), "no auth said").toBe(true);
  expect(claudeIdentityRefused(d, { ...claudeAi, email: "   " } as never), "blank email").toBe(true);
  expect(claudeIdentityRefused({ ...d, instanceId: "claude:managed", home: "/unused", kind: "account" }, claudeAi as never), "managed, no marker").toBe(true);
  expect(claudeIdentityRefused(d, claudeAi as never, { email: "other@example.com" })).toBe(true);
  expect(claudeIdentityRefused(d, claudeAi as never, { email: " K@example.com " })).toBe(false);
  // The one open case: the default profile the catalog knows nothing of: any Claude.ai sign-in.
  expect(claudeIdentityRefused(d, { ...claudeAi, email: "anyone@example.com" } as never)).toBe(false);
});

it("(3) a default profile the catalog calls «API key», chosen: the gate expects a key, as the catalog says", async () => {
  const keyed: ModelCatalog = {
    models: [{ provider: "claude", model: "haiku", label: "Haiku" }] as ModelCatalog["models"],
    accounts: [{ id: "claude:default", name: "Claude", provider: "claude", kind: "account", managed: false, enabled: true, state: "connected", authType: "api_key" }] as ModelCatalog["accounts"],
    errors: {},
  };
  const gate = titleIdentity(async () => keyed, { claude: (id) => ({ instanceId: id, key: id }), codex: (id) => ({ instanceId: id, key: id }) });
  await expect(gate.claude!("claude:default", { apiProvider: "firstParty", apiKeySource: "/login managed key" } as never)).resolves.toBeUndefined();
  await expect(gate.claude!("claude:default", claudeAi as never)).rejects.toThrow("non è quello configurato");
  await expect(gate.claude!("claude:default", { apiProvider: "firstParty", apiKeySource: "none" } as never)).rejects.toThrow("non è quello configurato");
});

it("(2) a title goes where that account's own chats go: model_provider pinned, the account's own base URL left alone", async () => {
  const titles = titleCleaners(subscription, launches);
  fake.codexAccount = { account: { type: "chatgpt", email: "k@example.com" } };
  const asked = writeTitle({ chat: { provider: "codex" }, digest: "x", timeoutMs: 1_000 }, { cleaners: titles, catalog: subscription.catalog });
  await vi.waitFor(() => expect(fake.servers[0]).toBeTruthy());
  const args: string[] = fake.servers[0].args[1];
  expect(args).toEqual(expect.arrayContaining(["-c", 'model_provider="openai"']));
  // Nothing overrides what the account's own config.toml says of its endpoint.
  expect(args.join(" ")).not.toMatch(/base_url/);
  // Its folder, where that config.toml lives, is the one its chats use.
  expect(titleEnvironment({ CODEX_HOME: "/Users/k/.codex", OPENAI_BASE_URL: "https://elsewhere.invalid" })).toEqual({ CODEX_HOME: "/Users/k/.codex" });
  await vi.waitFor(() => expect(fake.servers[0].request).toHaveBeenCalledWith("turn/start", expect.anything()));
  fake.servers[0].onMessage({ method: "turn/completed", params: { threadId: "thread-0", turn: { status: "completed" } } });
  await asked;
});

it("(4) a broken pipe reports onExit before the child exits: drain still waits for it", async () => {
  const titles = titleCleaners(deps, launches);
  const closing = new AbortController();
  const asked = writeTitle({ chat: { provider: "codex", providerInstanceId: "codex:a" }, digest: "One", timeoutMs: 5_000, signal: closing.signal }, { cleaners: titles, catalog: deps.catalog });
  await vi.waitFor(() => expect(fake.servers[0]?.request).toHaveBeenCalledWith("turn/start", expect.anything()));
  // The channel fails (EPIPE): the process is not gone yet.
  fake.servers[0].onExit(new Error("EPIPE"));
  expect(fake.servers[0].exited).toBe(false);
  closing.abort();
  await asked;
  await Promise.all(titles.map((c) => c.drain?.()));
  expect(fake.servers.map((p) => p.exited)).toEqual([true]);
});
