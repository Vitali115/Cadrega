import { afterEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeAccounts, type ClaudeAuthClient } from "./claude-accounts";
import {
  claudeAccountIdentity,
  claudeEnvironment,
  verifyClaudeIdentity,
} from "./claude-instance";
import type { AccountInfo } from "@anthropic-ai/claude-agent-sdk";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
class Auth implements ClaudeAuthClient {
  initialize = vi.fn(async () => {});
  authenticate = vi.fn(async () => ({
    manualUrl: "https://claude.ai/oauth/authorize?state=fixture-state",
    automaticUrl:
      "https://claude.ai/oauth/authorize?state=fixture-state&redirect_uri=http%3A%2F%2Flocalhost%3A1234",
  }));
  account: AccountInfo = {
    email: "fixture@example.test",
    subscriptionType: "max",
    apiProvider: "firstParty",
  };
  done!: (account: AccountInfo) => void;
  wait = vi.fn(
    () =>
      new Promise<AccountInfo>((done) => {
        this.done = done;
      }),
  );
  callback = vi.fn(async (_code: string, _state: string) => this.account);
  close = vi.fn(async () => {});
}
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "cadrega-claude-test-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const clients: Auth[] = [];
  const logout = vi.fn(async () => {});
  const usage = vi.fn(async (_env: NodeJS.ProcessEnv, _timeoutMs: number) => ({
    checkedAt: 1,
    source: "probe" as const,
    windows: [],
    email: "fixture@example.test",
  }));
  const status = vi.fn(async () => ({
    loggedIn: true,
    authMethod: "claude.ai",
    email: "fixture@example.test",
    subscriptionType: "max",
  }));
  const accounts = new ClaudeAccounts(root, {
    auth: () => {
      const client = new Auth();
      clients.push(client);
      return client;
    },
    status,
    logout,
    usage,
  });
  await accounts.init();
  cleanup.push(() => accounts.close());
  return { root, accounts, clients, logout, usage, status };
}
async function signIn(accounts: ClaudeAccounts, id: string) {
  await accounts.login(id);
  await accounts.completeLogin(id, "fixture-code#fixture-state");
  expect(accounts.loginStatus(id)?.status).toBe("completed");
}

it("preserves the default environment, isolates managed OAuth, and scopes API keys without moving HOME", () => {
  const env = {
    HOME: "/home/fixture",
    PATH: "/bin",
    CLAUDE_CONFIG_DIR: "/system",
    ANTHROPIC_API_KEY: "inherited-key",
    ANTHROPIC_BASE_URL: "https://elsewhere.invalid",
    ANTHROPIC_AUTH_TOKEN: "inherited-token",
    ANTHROPIC_PROFILE: "elsewhere",
    CLAUDE_CODE_OAUTH_REFRESH_TOKEN: "inherited-refresh",
    CLAUDE_CODE_USE_BEDROCK: "1",
  };
  expect(claudeEnvironment(undefined, env)).toEqual(env);
  const launch = {
    instanceId: "claude:fixture",
    key: "fixture",
    home: "/private/fixture",
    kind: "account" as const,
  };
  // No host-managed flag: with it the CLI ignores the sign-in it stored and
  // reports the profile signed out right after a successful login.
  expect(claudeEnvironment(launch, env)).toEqual({
    HOME: env.HOME,
    PATH: env.PATH,
    CLAUDE_CONFIG_DIR: launch.home,
  });
  expect(
    claudeEnvironment(
      { ...launch, kind: "apiKey", apiKey: "profile-secret" },
      env,
    ),
  ).toEqual({
    HOME: env.HOME,
    PATH: env.PATH,
    CLAUDE_CONFIG_DIR: launch.home,
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
    ANTHROPIC_API_KEY: "profile-secret",
  });
  expect(env.ANTHROPIC_API_KEY).toBe("inherited-key");
  expect(() =>
    claudeEnvironment({ instanceId: "claude:missing", key: "x" }, env),
  ).toThrow("directory");
  expect(() => claudeEnvironment({ ...launch, kind: "apiKey" }, env)).toThrow(
    "chiave API",
  );
});
it("stores API keys privately, restores them, and never includes them in registry or public responses", async () => {
  const { root, accounts, status } = await setup();
  const api = await accounts.add(
    "API personale",
    "apiKey",
    "fixture-private-key",
  );
  const account = await accounts.add("Abbonamento");
  expect(api).toMatchObject({
    provider: "claude",
    kind: "apiKey",
    state: "connected",
  });
  expect(accounts.resolve(api.id).home).not.toBe(
    accounts.resolve(account.id).home,
  );
  const file = join(accounts.resolve(api.id).home!, "api-key");
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect((await stat(accounts.resolve(api.id).home!)).mode & 0o777).toBe(0o700);
  expect((await stat(join(root, "accounts.json"))).mode & 0o777).toBe(0o600);
  const stored = await readFile(join(root, "accounts.json"), "utf8");
  expect(stored).not.toContain("fixture-private-key");
  const rows = await accounts.list();
  expect(JSON.stringify(rows)).not.toContain("fixture-private-key");
  expect(JSON.stringify(rows)).not.toContain(root);
  expect(status).toHaveBeenCalledTimes(2); // default + OAuth; no API request.
  const restored = new ClaudeAccounts(root);
  await restored.init();
  expect(restored.resolve(api.id)).toEqual(accounts.resolve(api.id));
});
it("pins busy profiles, rotates launch revisions on API replacement, and supports re-enabling a profile", async () => {
  const { accounts } = await setup();
  const api = await accounts.add("API", "apiKey", "first-key");
  const first = accounts.resolve(api.id);
  const lease = accounts.acquire(api.id);
  await expect(
    accounts.update(api.id, { apiKey: "second-key" }),
  ).rejects.toThrow("in uso");
  await expect(accounts.logout(api.id)).rejects.toThrow("in uso");
  lease.release();
  lease.release();
  await accounts.update(api.id, { apiKey: "second-key" });
  expect(accounts.resolve(api.id).key).not.toBe(first.key);
  await expect(accounts.verifyHome(first)).rejects.toThrow("cambiato");
  await accounts.update(api.id, { enabled: false });
  expect(() => accounts.acquire(api.id)).toThrow("disabilitato");
  await accounts.update(api.id, { enabled: true });
  expect(accounts.resolve(api.id).apiKey).toBe("second-key");
  await accounts.logout(api.id);
  expect(() => accounts.acquire(api.id)).toThrow("chiave API");
  expect((await accounts.list()).find((r) => r.id === api.id)?.state).toBe(
    "signedOut",
  );
});
it("handles native OAuth URLs, accepts only the active state, and strips callback data after completion", async () => {
  const { accounts, clients, root } = await setup();
  const profile = await accounts.add("Lavoro");
  const login = await accounts.login(profile.id);
  expect(login).toMatchObject({ status: "pending", requiresCode: true });
  expect(login.authUrl).toContain("https://claude.ai/");
  expect(() => accounts.acquire(profile.id)).toThrow("in corso");
  await expect(
    accounts.completeLogin(profile.id, "code#another-state"),
  ).rejects.toThrow("codice completo");
  expect(clients[0]!.callback).not.toHaveBeenCalled();
  expect(
    await accounts.completeLogin(profile.id, "fixture-code#fixture-state"),
  ).toMatchObject({ status: "completed" });
  expect(accounts.loginStatus(profile.id)).not.toHaveProperty("authUrl");
  expect(accounts.loginStatus(profile.id)).not.toHaveProperty("requiresCode");
  expect(clients[0]!.close).toHaveBeenCalledOnce();
  expect(accounts.resolve(profile.id).identity).toBe(
    claudeAccountIdentity(clients[0]!.account),
  );
  const registry = await readFile(join(root, "accounts.json"), "utf8");
  expect(registry).not.toMatch(
    /fixture-code|fixture-state|fixture@example|authUrl/,
  );
});
it("supports automatic callback completion and cancellation without opening another login", async () => {
  const { accounts, clients } = await setup();
  const a = await accounts.add("A"),
    b = await accounts.add("B");
  await accounts.login(a.id);
  await expect(accounts.login(b.id)).rejects.toThrow("in corso");
  clients[0]!.done(clients[0]!.account);
  await vi.waitFor(() =>
    expect(accounts.loginStatus(a.id)?.status).toBe("completed"),
  );
  await accounts.login(b.id);
  expect(await accounts.cancelLogin(b.id)).toMatchObject({
    status: "cancelled",
  });
  expect(clients[1]!.close).toHaveBeenCalled();
  clients[1]!.done(clients[1]!.account);
  await Promise.resolve();
  expect(accounts.loginStatus(b.id)?.status).toBe("cancelled");
  expect(accounts.resolve(b.id).identity).toBeUndefined();
});
it("keeps a sign-in whose answer has no email by asking the CLI's stored login", async () => {
  const { accounts, clients, logout, status } = await setup();
  const profile = await accounts.add("Senza email");
  await accounts.login(profile.id);
  clients[0]!.done({ apiProvider: "firstParty" });
  await vi.waitFor(() =>
    expect(accounts.loginStatus(profile.id)?.status).toBe("completed"),
  );
  expect(status).toHaveBeenCalled();
  expect(logout).not.toHaveBeenCalled();
  expect(accounts.resolve(profile.id).identity).toBe(
    claudeAccountIdentity({ email: "fixture@example.test" }),
  );
  await accounts.logout(profile.id);
  await accounts.login(profile.id);
  status.mockResolvedValueOnce({ loggedIn: false, authMethod: "none" } as never);
  clients[1]!.done({ apiProvider: "firstParty" });
  await vi.waitFor(() =>
    expect(accounts.loginStatus(profile.id)?.status).toBe("failed"),
  );
});
it("rejects unsafe OAuth destinations and releases the failed attempt", async () => {
  const { accounts } = await setup();
  const profile = await accounts.add("Unsafe");
  const unsafe = new ClaudeAccounts(accounts.root, {
    auth: () => {
      const client = new Auth();
      client.authenticate = vi.fn(async () => ({
        manualUrl: "https://claude.ai.attacker.invalid/oauth?state=x",
        automaticUrl: "https://claude.ai/oauth?state=x",
      }));
      return client;
    },
  });
  await unsafe.init();
  cleanup.push(() => unsafe.close());
  await expect(unsafe.login(profile.id)).rejects.toThrow("Impossibile");
  expect(unsafe.loginStatus(profile.id)).toMatchObject({ status: "failed" });
  const lease = unsafe.acquire(profile.id);
  lease.release();
});
it("refuses identity substitution when a profile signs in again and before native session input", async () => {
  const { accounts, clients, logout } = await setup();
  const profile = await accounts.add("Personale");
  await signIn(accounts, profile.id);
  const original = accounts.resolve(profile.id);
  await expect(
    verifyClaudeIdentity(
      { accountInfo: async () => clients[0]!.account },
      original,
    ),
  ).resolves.toBeUndefined();
  await expect(
    verifyClaudeIdentity(
      {
        accountInfo: async () => ({
          email: "different@example.test",
          apiProvider: "firstParty",
        }),
      },
      original,
    ),
  ).rejects.toThrow("non corrisponde");
  await accounts.logout(profile.id);
  await accounts.login(profile.id);
  clients[1]!.account = { email: "different@example.test" };
  await accounts.completeLogin(profile.id, "fixture-code#fixture-state");
  expect(accounts.loginStatus(profile.id)?.status).toBe("failed");
  expect(accounts.resolve(profile.id).identity).toBe(original.identity);
  expect(logout).toHaveBeenCalledTimes(2);
});
it("reads usage in each profile environment, reports API limits unsupported, and rejects replaced folders", async () => {
  const { accounts, root, usage } = await setup();
  const profile = await accounts.add("Abbonamento");
  await signIn(accounts, profile.id);
  const result = await accounts.readUsage(profile.id);
  expect(result.identity).toBe(accounts.resolve(profile.id).identity);
  expect(usage.mock.calls[0]?.[0]).toMatchObject({
    CLAUDE_CONFIG_DIR: accounts.resolve(profile.id).home,
  });
  const api = await accounts.add("API", "apiKey", "fixture-key");
  expect((await accounts.readUsage(api.id)).limits.unavailable?.reason).toBe(
    "unsupported",
  );
  expect(usage).toHaveBeenCalledOnce();
  const launch = accounts.resolve(profile.id);
  await rm(launch.home!, { recursive: true });
  await symlink(root, launch.home!);
  await expect(accounts.verifyHome(launch)).rejects.toThrow(
    "directory privata",
  );
});
it("rejects default profile mutations and preserves the profile cap under concurrent adds", async () => {
  const { accounts } = await setup();
  await expect(accounts.login("claude:default")).rejects.toThrow("CLI Claude");
  const results = await Promise.allSettled(
    Array.from({ length: 21 }, (_, i) => accounts.add(`Account ${i}`)),
  );
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(20);
  expect(accounts.homes()).toHaveLength(21);
});
it("checks the effective API provider and credential source while keeping the system profile compatible", async () => {
  const launch = {
    instanceId: "claude:fixture",
    key: "fixture",
    home: "/fixture",
    kind: "apiKey" as const,
    apiKey: "fixture-key",
  };
  const api: AccountInfo = {
    apiProvider: "firstParty",
    apiKeySource: "ANTHROPIC_API_KEY",
    tokenSource: "none",
  };
  await expect(
    verifyClaudeIdentity({ accountInfo: async () => api }, launch),
  ).resolves.toBeUndefined();
  await expect(
    verifyClaudeIdentity(
      { accountInfo: async () => ({ ...api, apiKeySource: "apiKeyHelper" }) },
      launch,
    ),
  ).rejects.toThrow("chiave API");
  await expect(
    verifyClaudeIdentity(
      { accountInfo: async () => ({ ...api, apiProvider: "bedrock" }) },
      launch,
    ),
  ).rejects.toThrow("provider Anthropic");
  const oauth: AccountInfo = {
    email: "fixture@example.test",
    apiProvider: "firstParty",
    subscriptionType: "max",
  };
  const accountLaunch = {
    ...launch,
    kind: "account" as const,
    identity: claudeAccountIdentity(oauth),
  };
  await expect(
    verifyClaudeIdentity({ accountInfo: async () => oauth }, accountLaunch),
  ).resolves.toBeUndefined();
  await expect(
    verifyClaudeIdentity(
      {
        accountInfo: async () => ({
          ...oauth,
          apiKeySource: "ANTHROPIC_API_KEY",
        }),
      },
      accountLaunch,
    ),
  ).rejects.toThrow("accesso con account");
  await expect(
    verifyClaudeIdentity(
      {
        accountInfo: async () => ({
          ...oauth,
          tokenSource: "ANTHROPIC_AUTH_TOKEN",
        }),
      },
      accountLaunch,
    ),
  ).rejects.toThrow("accesso con account");
  const system = vi.fn(async () => ({ apiProvider: "bedrock" as const }));
  await verifyClaudeIdentity(
    { accountInfo: system },
    { instanceId: "claude:default", key: "claude:default" },
  );
  expect(system).not.toHaveBeenCalled();
});
it("rolls back a replaced API secret if registry persistence fails", async () => {
  const { root, accounts } = await setup();
  const profile = await accounts.add("API", "apiKey", "original-key");
  const before = accounts.resolve(profile.id);
  await rm(join(root, "accounts.json"));
  await mkdir(join(root, "accounts.json"));
  await expect(
    accounts.update(profile.id, { apiKey: "replacement-key" }),
  ).rejects.toThrow();
  expect(accounts.resolve(profile.id)).toEqual(before);
  expect(await readFile(join(before.home!, "api-key"), "utf8")).toBe(
    "original-key",
  );
  await rm(join(root, "accounts.json"), { recursive: true });
});
it("lets a completion already being committed win a concurrent cancellation", async () => {
  const { accounts, clients } = await setup();
  const profile = await accounts.add("A");
  await accounts.login(profile.id);
  let release!: () => void;
  clients[0]!.close = vi.fn(
    () =>
      new Promise<void>((done) => {
        release = done;
      }),
  );
  const completing = accounts.completeLogin(profile.id, "code#fixture-state");
  await vi.waitFor(() => expect(clients[0]!.close).toHaveBeenCalledOnce());
  const cancelling = accounts.cancelLogin(profile.id);
  release();
  await completing;
  expect(await cancelling).toMatchObject({ status: "completed" });
});
it("bounds startup of an unresponsive native authentication client", async () => {
  const { root } = await setup();
  const client = new Auth();
  client.initialize = vi.fn(() => new Promise<void>(() => {}));
  const accounts = new ClaudeAccounts(root, { auth: () => client });
  await accounts.init();
  cleanup.push(() => accounts.close());
  const profile = await accounts.add("Timeout");
  vi.useFakeTimers();
  try {
    const pending = accounts.login(profile.id);
    const rejected = expect(pending).rejects.toThrow("Impossibile");
    await vi.waitFor(() => expect(client.initialize).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(20_000);
    await rejected;
    expect(accounts.loginStatus(profile.id)?.status).toBe("failed");
    expect(client.close).toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

// Astra's third reading of 0b6893f6 (review-tests/third-login.test.ts), as written: every end of a
// sign-in is handed the attempt it ends, never the account's current one looked up after a wait.
it("T6 a late callback for cancelled attempt A cannot complete attempt B on the same account", async () => {
  const {accounts,clients} = await setup();
  const {id} = await accounts.add("fixture");
  const events: string[] = [];
  accounts.loginEnded = (_,status) => events.push(status);
  await accounts.login(id);
  let complete!: () => void;
  clients[0]!.callback.mockImplementation(async () => {
    await new Promise<void>(r=>{complete=r;});
    return clients[0]!.account;
  });
  const first = accounts.completeLogin(id,"example#fixture-state");
  await accounts.cancelLogin(id);
  await accounts.login(id);
  expect(accounts.loginStatus(id)?.status).toBe("pending");
  complete();
  await first;
  expect({status:accounts.loginStatus(id)?.status,events}).toEqual({status:"pending",events:["cancelled"]});
});

it("removes only idle managed profiles, cancelling pending sign-ins and rejecting links", async () => {
  const { root, accounts } = await setup();
  await expect(accounts.remove("claude:default")).rejects.toThrow();
  const { id } = await accounts.add("Disposable");
  const lease = accounts.acquire(id);
  await expect(accounts.remove(id)).rejects.toThrow();
  lease.release();
  await accounts.login(id);
  const folder = join(root, id.split(":")[1]!);
  expect(await accounts.remove(id)).toEqual({ removed: true });
  await expect(stat(folder)).rejects.toMatchObject({ code: "ENOENT" });
  expect(JSON.parse(await readFile(join(root, "accounts.json"), "utf8")).accounts).toEqual([]);
  const other = await accounts.add("Link");
  const link = join(root, other.id.split(":")[1]!);
  await rm(link, { recursive: true });
  await symlink(root, link, "dir");
  await expect(accounts.remove(other.id)).rejects.toThrow();
  expect((await stat(root)).isDirectory()).toBe(true);
});
