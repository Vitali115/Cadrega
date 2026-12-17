import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexAccounts } from "./codex-accounts";
import { codexArgs, codexEnvironment } from "./codex-instance";
import type { RpcMessage } from "./json-rpc";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
class Rpc {
  onMessage = (_m: RpcMessage) => {};
  onExit = (_e: Error) => {};
  send = vi.fn();
  dispose = vi.fn(async () => {});
  async request<T = any>(method: string, _params?: unknown): Promise<T> {
    if (method === "account/read")
      return {
        account: {
          type: "chatgpt",
          email: "fixture@example.test",
          planType: "plus",
        },
      } as T;
    if (method === "account/login/start")
      return {
        loginId: "login",
        authUrl: "https://auth.openai.com/authorize?fixture=1",
      } as T;
    if (method === "account/login/cancel")
      this.onMessage({
        method: "account/login/completed",
        params: { loginId: "login", success: false },
      });
    return {} as T;
  }
}
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "cadrega-accounts-test-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const calls: { rpc: Rpc; home?: string }[] = [];
  const accounts = new CodexAccounts(root, (launch) => {
    const rpc = new Rpc();
    calls.push({ rpc, home: launch.home });
    return rpc;
  });
  await accounts.init();
  cleanup.push(() => accounts.close());
  return { root, accounts, calls };
}
it("preserves the inherited default and removes credential and endpoint overrides only for managed profiles", () => {
  const env = {
    HOME: "/home/test",
    PATH: "/bin",
    CODEX_HOME: "/original",
    OPENAI_API_KEY: "fixture-secret",
    OPENAI_BASE_URL: "https://fixture.invalid",
    CODEX_ACCESS_TOKEN: "fixture-token",
  };
  expect(codexEnvironment(undefined, env)).toEqual(env);
  const launch = {
    instanceId: "codex:test",
    key: "test",
    home: "/private/test",
    storage: "keyring" as const,
  };
  expect(codexEnvironment(launch, env)).toEqual({
    HOME: env.HOME,
    PATH: env.PATH,
    CODEX_HOME: launch.home,
  });
  expect(env.CODEX_HOME).toBe("/original");
  expect(codexArgs()).toEqual([]);
  expect(codexArgs(launch)).toContain('cli_auth_credentials_store="keyring"');
  expect(() =>
    codexEnvironment({ instanceId: "codex:missing", key: "x" }),
  ).toThrow();
});
it("persists only private profile metadata and restores stable independent homes", async () => {
  const { root, accounts } = await setup();
  const a = await accounts.add("Personale", "file"),
    b = await accounts.add("Lavoro", "keyring");
  expect(accounts.resolve(a.id).home).not.toBe(accounts.resolve(b.id).home);
  expect((await stat(accounts.resolve(a.id).home!)).mode & 0o777).toBe(0o700);
  expect((await stat(join(root, "accounts.json"))).mode & 0o777).toBe(0o600);
  const restored = new CodexAccounts(root);
  await restored.init();
  expect(restored.resolve(a.id)).toEqual(accounts.resolve(a.id));
  await accounts.login(a.id);
  const attempt = (await accounts.loginStatus(a.id))!;
  expect(attempt.status).toBe("pending");
  // Complete the managed authentication before exposing this identity.
  await accounts.cancelLogin(a.id);
  const publicData = await accounts.list();
  expect(publicData[0]).toMatchObject({
    email: "fixture@example.test",
    state: "connected",
  });
  const stored = await readFile(join(root, "accounts.json"), "utf8");
  expect(stored).not.toContain("fixture@example.test");
  expect(stored).not.toMatch(/token|secret|authUrl/);
  expect(JSON.stringify(publicData)).not.toContain(root);
});
it("pins in-use profiles, isolates logout, and refuses missing or disabled profiles", async () => {
  const { accounts, calls } = await setup();
  const a = await accounts.add("A"),
    b = await accounts.add("B");
  const lease = accounts.acquire(a.id);
  await expect(accounts.logout(a.id)).rejects.toThrow("in uso");
  await expect(accounts.update(a.id, { enabled: false })).rejects.toThrow(
    "in uso",
  );
  await accounts.logout(b.id);
  expect(calls.at(-1)?.home).toBe(accounts.resolve(b.id).home);
  lease.release();
  lease.release();
  await accounts.update(a.id, { enabled: false });
  expect(() => accounts.acquire(a.id)).toThrow("disabilitato");
  expect(() => accounts.acquire("codex:missing")).toThrow("non disponibile");
  await expect(accounts.logout("codex:default")).rejects.toThrow("CLI");
});
it("serializes native OAuth, blocks use until completion, cancels without exposing a stale URL", async () => {
  const { accounts, calls } = await setup();
  const a = await accounts.add("A"),
    b = await accounts.add("B");
  const login = await accounts.login(a.id);
  expect(login.status).toBe("pending");
  expect(() => accounts.acquire(a.id)).toThrow("in corso");
  await expect(accounts.login(b.id)).rejects.toThrow("in corso");
  expect(await accounts.cancelLogin(a.id)).toMatchObject({
    status: "cancelled",
  });
  expect(accounts.loginStatus(a.id)).not.toHaveProperty("authUrl");
  expect(calls[0]!.rpc.dispose).toHaveBeenCalled();
  await accounts.login(b.id);
  calls.at(-1)!.rpc.onMessage({
    method: "account/login/completed",
    params: { loginId: "login", success: true },
  });
  await vi.waitFor(() =>
    expect(accounts.loginStatus(b.id)?.status).toBe("completed"),
  );
  const lease = accounts.acquire(b.id);
  lease.release();
});
it("does not launch a managed account through a replaced directory", async () => {
  const { root, accounts } = await setup();
  const a = await accounts.add("A");
  const launch = accounts.resolve(a.id);
  await rm(launch.home!, { recursive: true });
  await symlink(root, launch.home!);
  await expect(accounts.verifyHome(launch)).rejects.toThrow(
    "directory privata",
  );
});
it("rejects a different identity when reconnecting an existing profile", async () => {
  const { accounts, calls } = await setup();
  const a = await accounts.add("A");
  await accounts.login(a.id);
  calls.at(-1)!.rpc.onMessage({
    method: "account/login/completed",
    params: { loginId: "login", success: true },
  });
  await vi.waitFor(() =>
    expect(accounts.loginStatus(a.id)?.status).toBe("completed"),
  );
  const identity = accounts.resolve(a.id).identity;
  expect(identity).toMatch(/^[a-f0-9]{64}$/);
  await accounts.logout(a.id);
  await accounts.login(a.id);
  const other = calls.at(-1)!.rpc;
  const logout = vi.fn();
  other.request = async <T>(method: string) => {
    if (method === "account/logout") logout();
    return (
      method === "account/read"
        ? { account: { type: "chatgpt", email: "different@example.test" } }
        : {}
    ) as T;
  };
  other.onMessage({
    method: "account/login/completed",
    params: { loginId: "login", success: true },
  });
  await vi.waitFor(() =>
    expect(accounts.loginStatus(a.id)?.status).toBe("failed"),
  );
  expect(logout).toHaveBeenCalledOnce();
  expect(accounts.resolve(a.id).identity).toBe(identity);
});
it("verifies account identity before a managed native operation without touching default authentication", async () => {
  const { accountIdentity, verifyCodexIdentity } = await import(
    "./codex-instance"
  );
  const read = {
    account: { type: "chatgpt", email: "a@example.test" },
    workspaceRouting: { chatgptAccountId: "workspace-A" },
  };
  const request = vi.fn(async () => read);
  const rpc = { request: request as Rpc["request"] };
  const launch = {
    instanceId: "codex:a",
    key: "a",
    home: "/private/a",
    identity: accountIdentity(read),
  };
  await verifyCodexIdentity(rpc);
  expect(request).not.toHaveBeenCalled();
  await verifyCodexIdentity(rpc, launch);
  request.mockResolvedValue({
    ...read,
    workspaceRouting: { chatgptAccountId: "workspace-B" },
  });
  await expect(verifyCodexIdentity(rpc, launch)).rejects.toThrow(
    "non corrisponde",
  );
  await expect(
    verifyCodexIdentity(rpc, { ...launch, identity: undefined }),
  ).rejects.toThrow("non corrisponde");
});
it("admits only one OAuth startup even when two windows request login simultaneously", async () => {
  const { accounts, calls } = await setup();
  const a = await accounts.add("A"),
    b = await accounts.add("B");
  const result = await Promise.allSettled([
    accounts.login(a.id),
    accounts.login(b.id),
  ]);
  expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(result.filter((r) => r.status === "rejected")).toHaveLength(1);
  expect(calls).toHaveLength(1);
});
it("reserves the profile count before concurrent creation yields to the filesystem", async () => {
  const { accounts } = await setup();
  const result = await Promise.allSettled(
    Array.from({ length: 21 }, (_, i) => accounts.add(`Account ${i}`)),
  );
  expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(20);
  expect(result.filter((r) => r.status === "rejected")).toHaveLength(1);
});

// Astra's third reading of 0b6893f6 (review-tests/third-codex-login.test.ts), as written: a cancel
// ends the attempt it was asked for, never a sign-in begun on the account since.
it("T13 a late cancel reply for A must not cancel the new Codex sign-in B",async()=>{
  const {accounts,calls}=await setup();
  const {id}=await accounts.add("fixture","file");
  const events:string[]=[];
  accounts.loginEnded=(_,status)=>events.push(status);
  await accounts.login(id);
  const first=calls.at(-1)!.rpc;
  const old=first.request.bind(first);
  let release!:()=>void;
  first.request=async(method,...args)=>{if(method==="account/login/cancel") await new Promise<void>(r=>{release=r});else return old(method,...args); return {} as any;};
  const cancelling=accounts.cancelLogin(id);
  first.onMessage({method:"account/login/completed",params:{loginId:"login",success:true}});
  await vi.waitFor(()=>expect(accounts.loginStatus(id)?.status).toBe("completed"));
  await accounts.login(id);
  release();await cancelling;
  expect({status:accounts.loginStatus(id)?.status,events}).toEqual({status:"pending",events:["completed"]});
});

it("removes only idle managed profiles, cancelling pending sign-ins and rejecting links", async () => {
  const { root, accounts } = await setup();
  await expect(accounts.remove("codex:default")).rejects.toThrow();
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
