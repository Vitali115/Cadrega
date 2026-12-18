import { afterEach, expect, it, vi } from "vitest";
import type { ClaudeAccount } from "@cadrega/contracts";
import type { ClaudeAccounts } from "./claude-accounts";
import type { CodexAccounts } from "./codex-accounts";
vi.mock("./antigravity-protocol", () => ({ probeAntigravity: vi.fn(async () => ({ models: [], permissionModes: [] })) }));
const mock = vi.hoisted(() => ({ envs: [] as NodeJS.ProcessEnv[], close: vi.fn() }));
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({ query: ({ options }: any) => {
  mock.envs.push(options.env);
  return { close: mock.close, accountInfo: async () => ({ apiProvider: "firstParty", apiKeySource: "ANTHROPIC_API_KEY", tokenSource: "none", ...(!options.env.CLAUDE_CONFIG_DIR ? { subscriptionType: "Claude Max" } : {}) }), supportedModels: async () => {
    if (options.env.ANTHROPIC_API_KEY === "sk-ant-test-failing") throw new Error("Rejected");
    return [
      { value: "haiku", resolvedModel: "claude-haiku-4-5", displayName: "Haiku 4.5", description: "Fast" },
      { value: "sonnet", resolvedModel: "claude-sonnet-5-5", displayName: "Sonnet 5.5", description: "Daily tasks" },
    ];
  } };
} }));
vi.mock("./claude-model-access", async (original) => ({
  ...await original<typeof import("./claude-model-access")>(),
  readClaudeApiModels: vi.fn(async () => new Set(["claude-haiku-4-5-20251001"])),
}));
import { Catalog, mergeClaudeModels } from "./catalog";
afterEach(() => { vi.restoreAllMocks(); mock.envs.length = 0; mock.close.mockClear(); });

it("loads each Claude catalog in its own environment and contains per-account failures", async () => {
  const rows: ClaudeAccount[] = [
    { id: "claude:default", provider: "claude", kind: "account", name: "Claude", managed: false, enabled: true, state: "connected" },
    ...["a", "b", "signed-out", "disabled"].map(id => ({ id: `claude:${id}`, provider: "claude" as const, kind: "apiKey" as const, name: id, managed: true, enabled: id !== "disabled", state: id === "signed-out" ? "signedOut" as const : "connected" as const })),
  ];
  const releases = vi.fn();
  const claudeAccounts = {
    list: async () => rows,
    verifyHome: vi.fn(async () => {}),
    acquire: (id: string) => ({ launch: id === "claude:default" ? { instanceId: id, key: id } : { instanceId: id, key: `${id}:1`, home: `/tmp/${id}`, kind: "apiKey", apiKey: id === "claude:b" ? "sk-ant-test-failing" : "sk-ant-test-a" }, release: releases }),
  } as unknown as ClaudeAccounts;
  const catalog = new Catalog("/tmp", false, { list: async () => [] } as unknown as CodexAccounts, claudeAccounts);
  vi.spyOn(catalog as any, "grok").mockResolvedValue([]);
  vi.spyOn(catalog as any, "meta").mockResolvedValue([]);
  vi.spyOn(catalog as any, "opencode").mockResolvedValue([]);
  vi.spyOn(catalog as any, "mistral").mockResolvedValue([]);
  const result = await catalog.list();
  expect(result.accounts).toEqual(rows);
  expect(result.accounts?.find(a => a.id === "claude:default")?.plan).toBe("Claude Max");
  expect(result.models.some(m => m.provider === "claude" && !m.providerInstanceId)).toBe(true);
  expect(result.models.filter(m => m.providerInstanceId === "claude:a").every(m => m.accountName === "a")).toBe(true);
  expect(result.models.some(m => m.providerInstanceId === "claude:a")).toBe(true);
  expect(result.models.filter(m => m.providerInstanceId === "claude:a").map(m => m.model)).toEqual(["haiku"]);
  expect(result.models.some(m => m.providerInstanceId === "claude:b")).toBe(false);
  expect(result.errors.claude).toBeUndefined();
  expect(result.accountErrors).toMatchObject({ "claude:b": expect.any(String), "claude:signed-out": expect.any(String) });
  expect(mock.envs).toHaveLength(3);
  expect(mock.envs.find(e => e.CLAUDE_CONFIG_DIR === "/tmp/claude:a")?.ANTHROPIC_API_KEY).toBe("sk-ant-test-a");
  expect(mock.close).toHaveBeenCalledTimes(3);
  expect(releases).toHaveBeenCalledTimes(3);
});

it("refreshes native account plans and model access together instead of reusing the account-status cache", async () => {
  let plan = "Claude Max";
  const list = vi.fn(async () => [{ id: "claude:default", provider: "claude", kind: "account", name: "Claude", enabled: true, managed: false, state: "connected", plan: "old cached plan" }]);
  const accounts = { list, acquire: () => ({ launch: { instanceId: "claude:default", key: "claude:default" }, release: vi.fn() }), verifyHome: async () => {} } as unknown as ClaudeAccounts;
  const catalog = new Catalog("/tmp", false, { list: async () => [] } as unknown as CodexAccounts, accounts);
  vi.spyOn(catalog as any, "grok").mockResolvedValue([]);
  vi.spyOn(catalog as any, "meta").mockResolvedValue([]);
  vi.spyOn(catalog as any, "opencode").mockResolvedValue([]);
  vi.spyOn(catalog as any, "mistral").mockResolvedValue([]);
  const native = vi.spyOn(catalog as any, "claude").mockImplementation(async () => ({ models: mergeClaudeModels(plan === "Claude Max" ? [
    { value: "default", resolvedModel: "claude-opus-5-5", displayName: "Opus 5.5", description: "" },
  ] : [
    { value: "default", resolvedModel: "claude-sonnet-5-5", displayName: "Sonnet 5.5", description: "" },
  ]), account: { subscriptionType: plan } }));
  expect((await catalog.list()).accounts?.[0]?.plan).toBe("Claude Max");
  plan = "Claude Pro";
  expect((await catalog.list()).models[0]?.resolvedModel).toBe("claude-opus-5-5");
  const refreshed = await catalog.list(true);
  expect(refreshed.accounts?.[0]?.plan).toBe("Claude Pro");
  expect(refreshed.models.map(m => m.resolvedModel)).toEqual(["claude-sonnet-5-5"]);
  expect(list.mock.calls).toEqual([[false], [true]]);
  expect(native).toHaveBeenCalledTimes(2);
});
