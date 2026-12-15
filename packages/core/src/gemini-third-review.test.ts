// Third reading of codex/gemini-account, head ca9c6911 (base 692717a2). Each test states the
// outcome asked for; a failing test is a finding, a passing one a confirmation (said in its title).
// Tracked from review-tests/ as they passed.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { Database } from "../../persistence/src/database";
import { AntigravityAccounts, DEFAULT_ANTIGRAVITY_ACCOUNT, type AntigravitySignIn } from "../../providers/src/antigravity-accounts";
import { Engine } from "./engine";
import { startWithStorage } from "./startup-read";

const scratch = mkdtempSync(join(tmpdir(), "gemini-third-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());
const connected = { installed: true, state: "connected" as const };
function service(extra: Partial<AntigravitySignIn> = {}): AntigravitySignIn {
  return { busy: false, status: async () => connected, refresh: async () => connected, login: async () => ({ id: "flow", status: "pending" as const }), loginStatus: () => ({ id: "flow", status: "pending" as const }), cancelLogin: async () => ({ id: "flow", status: "cancelled" as const }), close: async () => {}, ...extra } as AntigravitySignIn;
}
const folder = (name: string) => { const dir = join(scratch, name); mkdirSync(dir, { recursive: true }); return dir; };
const signedIn = (registry: AntigravityAccounts, id: string) => { mkdirSync(join(registry.profile(id), "antigravity-acp"), { recursive: true }); writeFileSync(join(registry.profile(id), "antigravity-acp", "antigravity-oauth-token"), "{}"); };
const chat = (id: string, extra: Record<string, unknown> = {}) => ({ id, cwd: scratch, title: "fixture", createdAt: 1, updatedAt: 1, provider: "demo", model: "fixture", runId: null, state: "idle", ...extra });
const pause = async ({ signal }: { signal: AbortSignal }) => { if (!signal.aborted) await new Promise<void>(done => signal.addEventListener("abort", () => done(), { once: true })); };
const tick = (ms = 20) => new Promise(done => setTimeout(done, ms));

// --- 1. The catalog's probe can start on an account that is being removed. ---
// Until this round the catalog took the account as a chat does (`acquire`), which a removal under
// way refuses. `probe` takes its hold after an awaited look at the saved sign-in and never looks at
// `mutating`: a probe that begins just before a removal, or while one runs, starts the runtime in
// the folder being deleted. The runtime makes its profile folder again as it launches
// (antigravity-runtime.ts:51): a removed account's folder is back, with no record to delete it by.
it("does not start the catalog's probe on an account that is being removed", async () => {
  const registry = new AntigravityAccounts({ root: folder("root-probe"), service });
  await registry.init();
  const a = await registry.add("A");
  signedIn(registry, a.id);
  const profile = registry.profile(a.id);
  let ran = false;
  // What the runtime does as it launches: its folder made again, then written in.
  const work = async () => { ran = true; await tick(30); mkdirSync(join(profile, "antigravity-acp"), { recursive: true }); writeFileSync(join(profile, "antigravity-acp", "settings.json"), "{}"); return "probed"; };
  const probing = registry.probe(a.id, work as never).then(() => "probed", (error: Error) => "refused: " + error.message);
  const removing = registry.remove(a.id).then(() => "removed", (error: Error) => "refused: " + error.message);
  const [probe, removal] = await Promise.all([probing, removing]);
  await tick(60);
  // One of the two gives way: a removal refused while the check runs, or a probe that does not run.
  expect({ probe, removal, ran, folderBack: removal === "removed" && existsSync(profile) }).toMatchObject({ folderBack: false });
  expect(removal === "removed" && ran, "the probe ran on an account whose removal went through").toBe(false);
});

// --- 2. A started chat refused for its account is not tried again when the account is back. ---
// The retry timer is rightly gone for an account that was removed. But the same words cover an
// account turned off, and one signing in (seconds): turned on again, or signed in, nothing admits
// the chat (the engine's `accountsChanged` tells the windows only); it waits for some other event
// of its tree.
it("starts a waiting started chat once its account is turned on again", async () => {
  const archive = join(scratch, "pending.sqlite");
  const seed = new Database(archive);
  const raw = (seed as unknown as { db: DatabaseSync }).db;
  raw.prepare("INSERT INTO conversations VALUES(?,?,1)").run("parent", JSON.stringify(chat("parent")));
  raw.prepare("INSERT INTO conversations VALUES(?,?,1)").run("child", JSON.stringify(chat("child", { provider: "antigravity", orchestra: { parent: "parent", root: "parent", key: "task", depth: 1, context: "prompt", pending: { text: "ready", at: 1 } } })));
  seed.close();
  const registry = new AntigravityAccounts({ root: folder("root-back"), service });
  await registry.init();
  await registry.update(DEFAULT_ANTIGRAVITY_ACCOUNT, { enabled: false });
  const db = new Database(archive);
  const storage = { ...Object.fromEntries(["inventoryPage", "turns", "session", "executions", "questions", "outbox", "append", "forkOperation", "locate"].map(method => [method, async (...args: unknown[]) => (db as any)[method](...args)])), onFailure() {} };
  const engine = new Engine(storage as never, { antigravity: pause, demo: pause } as never, { defaultCwd: scratch, history: () => ({ instruction: "", env: {}, revoke() {} }), antigravityAccounts: registry } as never) as any;
  try {
    await startWithStorage(engine, storage as never, archive);
    expect(engine.orchestra.queueNote(engine.conversations.get("child"))?.note).toBe("It cannot start: Its account is unavailable (turned off, removed or signing in): choose another account for it.");
    expect([...engine.runs.keys()]).toEqual([]);
    // The person turns the account on again, as Settings does.
    await engine.request({ method: "accounts.update", accountId: DEFAULT_ANTIGRAVITY_ACCOUNT, enabled: true });
    engine.accountsChanged();
    await tick(300);
    expect([...engine.runs.keys()], "the chat's turn opened").toEqual(["child"]);
  } finally { try { await engine.close(); } catch { /* closing */ } db.close(); }
});

// --- 3. A sign-in that waited for a check does not look again at what it checked before waiting. ---
it("refuses a sign-in when a chat took the account while the sign-in waited for a check", async () => {
  let release = () => {};
  const held = new Promise<typeof connected>(done => { release = () => done(connected); });
  let logins = 0;
  const registry = new AntigravityAccounts({ root: folder("root-login"), service: () => service({ refresh: () => held, login: async () => { logins++; return { id: "flow", status: "pending" as const }; } }) });
  await registry.init();
  const a = await registry.add("A");
  const checking = registry.refresh(a.id);
  await tick();
  const login = registry.login(a.id).then(() => "started", (error: Error) => "refused: " + error.message);
  await tick();
  const lease = registry.acquire(a.id); // a chat's turn begins on it meanwhile
  release();
  await checking;
  const outcome = await login;
  lease.release();
  expect(outcome).toMatch(/^refused: Account Gemini in uso/);
  expect(logins).toBe(0);
});

// --- 4. Confirmations. ---
it("CONFIRMED: the two holds: a turn takes an account under check, a removal is refused in the check's own words, and each refuses a removal alone", async () => {
  let release = () => {};
  const held = new Promise<typeof connected>(done => { release = () => done(connected); });
  const registry = new AntigravityAccounts({ root: folder("root-holds"), service: () => service({ refresh: () => held }) });
  await registry.init();
  const a = await registry.add("A");
  const checking = registry.refresh(a.id);
  await tick();
  const lease = registry.acquire(a.id);
  await expect(registry.remove(a.id)).rejects.toThrow("in uso");
  lease.release();
  await expect(registry.remove(a.id)).rejects.toThrow("Verifica dell’accesso Gemini in corso");
  await expect(registry.update(a.id, { name: "B" })).rejects.toThrow("Verifica dell’accesso Gemini in corso");
  release();
  await checking;
  await expect(registry.remove(a.id)).resolves.toEqual({ removed: true });
});
it("CONFIRMED: an account never signed in is not probed, a sign-in waits for our own check and then starts, and E's line is logged, not a start notice", async () => {
  const registry = new AntigravityAccounts({ root: folder("root-misc"), service });
  await registry.init();
  const a = await registry.add("A");
  let ran = false;
  await expect(registry.probe(a.id, (async () => { ran = true; return 1; }) as never)).rejects.toThrow("senza accesso");
  expect(ran).toBe(false);
  signedIn(registry, a.id);
  let release = () => {};
  const held = new Promise<number>(done => { release = () => done(1); });
  const probing = registry.probe(a.id, (() => held) as never);
  await tick();
  const login = registry.login(a.id);
  await tick();
  release();
  await probing;
  await expect(login).resolves.toMatchObject({ accountId: a.id, status: "pending" });
  // E at the start: the line on the console, nothing among the start's notices.
  const said: string[] = [];
  vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => { said.push(args.join(" ")); });
  const archive = join(scratch, "e.sqlite");
  const seed = new Database(archive);
  const raw = (seed as unknown as { db: DatabaseSync }).db;
  raw.prepare("INSERT INTO conversations VALUES(?,?,1)").run("other", JSON.stringify(chat("other")));
  raw.prepare("INSERT INTO conversations VALUES(?,?,1)").run("waiting", JSON.stringify(chat("waiting", { provider: "antigravity", inbox: [{ id: "i1", text: "ciao", from: "other", at: 2, hop: 1 }] })));
  seed.close();
  const off = new AntigravityAccounts({ root: folder("root-e"), service });
  await off.init();
  await off.update(DEFAULT_ANTIGRAVITY_ACCOUNT, { enabled: false });
  const db = new Database(archive);
  const storage = { ...Object.fromEntries(["inventoryPage", "turns", "session", "executions", "questions", "outbox", "append", "forkOperation", "locate"].map(method => [method, async (...args: unknown[]) => (db as any)[method](...args)])), onFailure() {} };
  const engine = new Engine(storage as never, { antigravity: pause, demo: pause } as never, { defaultCwd: scratch, history: () => ({ instruction: "", env: {}, revoke() {} }), antigravityAccounts: off } as never) as any;
  try {
    await startWithStorage(engine, storage as never, archive);
    expect([...engine.startupWarnings]).toEqual([]);
    expect(said).toContain('Waiting messages stay with their chat: its account is unavailable (tabella conversations, riga "waiting")');
    expect(engine.conversations.get("waiting").inbox).toHaveLength(1);
  } finally { try { await engine.close(); } catch { /* closing */ } db.close(); }
});
