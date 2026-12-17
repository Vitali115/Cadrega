// Several Gemini accounts in the engine (providers/src/antigravity-accounts.ts): each chat's process
// runs with its account's own profile, the commands reach the registry, and an account in use or
// removed is refused in words that say so.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { Database } from "../../persistence/src/database";
import { AntigravityAccounts, DEFAULT_ANTIGRAVITY_ACCOUNT } from "../../providers/src/antigravity-accounts";
import { Engine } from "./engine";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const service = () => ({ busy: false, status: async () => ({ installed: true, state: "connected" as const }), refresh: async () => ({ installed: true, state: "connected" as const }), login: async () => ({ id: "x", status: "pending" as const }), loginStatus: (id: string) => ({ id, status: "pending" as const }), completeLogin: async (id: string) => ({ id, status: "completed" as const }), cancelLogin: async (id: string) => ({ id, status: "cancelled" as const }), close: async () => {} });

async function engine() {
  const root = mkdtempSync(join(tmpdir(), "gemini-engine-"));
  roots.push(root);
  const registry = new AntigravityAccounts({ root, service });
  await registry.init();
  const db = new Database(":memory:");
  const storage = {
    ...Object.fromEntries(["inventoryPage", "turns", "session", "executions", "questions", "outbox", "append"].map((method) => [method, async (...args: unknown[]) => (db as any)[method](...args)])),
    onFailure() {},
  };
  const value = new Engine(storage as never, { demo: (async () => undefined) as never }, { defaultCwd: root, antigravityAccounts: registry } as never);
  const internals = value as unknown as {
    acquireAccount(c: unknown): { antigravityEnv?: NodeJS.ProcessEnv; launch: { instanceId: string }; release(): void; verify(): Promise<void> } | undefined;
    runs: Map<string, { providerInstanceId: string }>;
  };
  return { root, registry, value, internals, close: async () => { await value.close(); db.close(); } };
}
const chat = (providerInstanceId?: string) => ({ id: "c", provider: "antigravity", model: "m", cwd: "/fixture", title: "", createdAt: 1, updatedAt: 1, state: "idle", runId: null, ...(providerInstanceId ? { providerInstanceId } : {}) });

it("gives each chat's process its own account's profile, the first under the id older chats carry", async () => {
  const { root, registry, value, internals, close } = await engine();
  try {
    const work = await value.request({ method: "accounts.add", provider: "antigravity", name: "Lavoro" }) as { id: string };
    const old = internals.acquireAccount(chat())!;
    expect(old.launch.instanceId).toBe(DEFAULT_ANTIGRAVITY_ACCOUNT);
    expect(old.antigravityEnv).toEqual({ CADREGA_ANTIGRAVITY_DIR: root, CADREGA_ANTIGRAVITY_PROFILE_DIR: join(root, "profile") });
    const lease = internals.acquireAccount(chat(work.id))!;
    expect(lease.antigravityEnv!.CADREGA_ANTIGRAVITY_PROFILE_DIR).toBe(registry.profile(work.id));
    await lease.verify();
    // Held by a chat: it cannot be removed; let go: it can.
    await expect(value.request({ method: "accounts.remove", accountId: work.id })).rejects.toThrow("Account Gemini in uso");
    lease.release();
    old.release();
    const listed = await value.request({ method: "accounts.list" }) as Array<{ id: string; provider: string }>;
    expect(listed.filter((a) => a.provider === "antigravity").map((a) => a.id)).toEqual([DEFAULT_ANTIGRAVITY_ACCOUNT, work.id]);
    await expect(value.request({ method: "accounts.remove", accountId: work.id })).resolves.toEqual({ removed: true });
    expect(existsSync(registry.profile(work.id))).toBe(false);
    // A chat still bound to it fails with words that say so; nothing of it is rewritten.
    expect(() => internals.acquireAccount(chat(work.id))).toThrow("Questo account Gemini è stato rimosso. Scegli un altro account");
  } finally { await close(); }
});

it("refuses removal while a turn of that account runs, and removal without the provider registry", async () => {
  const { value, internals, close } = await engine();
  try {
    const work = await value.request({ method: "accounts.add", provider: "antigravity", name: "Lavoro" }) as { id: string };
    internals.runs.set("run", { providerInstanceId: work.id } as never);
    await expect(value.request({ method: "accounts.remove", accountId: work.id })).rejects.toThrow("Account Gemini in uso");
    internals.runs.delete("run");
    await expect(value.request({ method: "accounts.remove", accountId: "codex:default" })).rejects.toThrow("Gestione account non disponibile");
    await expect(value.request({ method: "accounts.add", provider: "antigravity", name: "X", storage: "file" })).rejects.toThrow("solo nome");
  } finally { await close(); }
});

it("both command families reach the same default Gemini attempt in either direction", async () => {
  const { value, registry, close } = await engine();
  try {
    const accountId = DEFAULT_ANTIGRAVITY_ACCOUNT;
    const service = registry.service(accountId);
    const id = "fbcc737c-56fe-41b8-8d0b-fdf0429c62a2";
    const view = { id, status: "pending" as const, requiresCode: true };
    vi.spyOn(service, "login").mockResolvedValue(view);
    vi.spyOn(service, "loginStatus").mockReturnValue(view);
    const complete = vi.spyOn(service, "completeLogin");
    const cancel = vi.spyOn(service, "cancelLogin");
    expect(await value.request({ method: "antigravity.login" })).toEqual(view);
    expect(await value.request({ method: "accounts.loginStatus", accountId })).toMatchObject({ accountId, requiresCode: true });
    await value.request({ method: "accounts.completeLogin", accountId, code: "first" });
    expect(complete).toHaveBeenCalledWith(id, "first");
    await value.request({ method: "accounts.login", accountId });
    expect(await value.request({ method: "antigravity.loginStatus", id })).toEqual(view);
    await value.request({ method: "antigravity.completeLogin", id, code: "second" });
    expect(complete).toHaveBeenCalledWith(id, "second");
    await value.request({ method: "antigravity.cancelLogin", id });
    expect(cancel).toHaveBeenCalledWith(id);
  } finally { await close(); }
});
