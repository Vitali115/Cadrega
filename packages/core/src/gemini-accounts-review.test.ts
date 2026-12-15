import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, expect, it, vi } from "vitest";
import { Database } from "../../persistence/src/database";
import { AntigravityAccounts, DEFAULT_ANTIGRAVITY_ACCOUNT, type AntigravitySignIn } from "../../providers/src/antigravity-accounts";
import { Engine } from "./engine";

const scratch = mkdtempSync(join(tmpdir(), "gemini-review-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const connected = { installed: true, state: "connected" as const };
function service(extra: Partial<AntigravitySignIn> = {}): AntigravitySignIn {
  return { busy: false, status: async () => connected, refresh: async () => connected, login: async () => ({ id: "flow", status: "pending" as const }), loginStatus: () => ({ id: "flow", status: "pending" as const }), cancelLogin: async () => ({ id: "flow", status: "cancelled" as const }), close: async () => {}, ...extra } as AntigravitySignIn;
}
const folder = (name: string) => { const dir = join(scratch, name); mkdirSync(dir, { recursive: true }); return dir; };
const chat = (id: string, extra: Record<string, unknown> = {}) => ({ id, cwd: scratch, title: "fixture", createdAt: 1, updatedAt: 1, provider: "demo", model: "fixture", runId: null, state: "idle", ...extra });
const sqlOf = (db: Database) => (db as unknown as { db: DatabaseSync }).db;
const pause = async ({ signal }: { signal: AbortSignal }) => { if (!signal.aborted) await new Promise<void>(done => signal.addEventListener("abort", () => done(), { once: true })); };
const gone = "antigravity:11111111-2222-4333-8444-555555555555";

/** Start the engine on a synthetic archive with the configured accounts. */
async function start(archive: string, registry?: AntigravityAccounts) {
  const db = new Database(archive);
  const storage = { ...Object.fromEntries(["inventoryPage", "turns", "session", "executions", "questions", "outbox", "append", "forkOperation"].map(method => [method, async (...args: unknown[]) => (db as any)[method](...args)])), onFailure() {} };
  const engine = new Engine(storage as never, { antigravity: pause, demo: pause } as never, { defaultCwd: scratch, history: () => ({ instruction: "", env: {}, revoke() {} }), ...(registry ? { antigravityAccounts: registry } : {}) } as never) as any;
  let failure: unknown;
  try { await engine.init(); } catch (error) { failure = error; }
  const out = { failure, running: [...(engine.runs?.keys?.() ?? [])] as string[], inbox: engine.conversations?.get?.("waiting")?.inbox as unknown[] | undefined, engine };
  return { ...out, close: async () => { try { await engine.close(); } catch { /* the latched failure */ } db.close(); } };
}
function archiveWith(name: string, rows: [string, Record<string, unknown>][]) {
  const path = join(scratch, name + ".sqlite");
  const db = new Database(path);
  try { for (const [id, extra] of rows) sqlOf(db).prepare("INSERT INTO conversations VALUES(?,?,1)").run(id, JSON.stringify(chat(id, extra))); } finally { db.close(); }
  return path;
}
const copy = (path: string, tag: string) => { const to = path.replace(/\.sqlite$/, `-${tag}.sqlite`); writeFileSync(to, readFileSync(path)); return to; };

// --- 1. A chat with messages waiting, on a Gemini account that is no longer there, stops the start. ---
// The start drains every waiting inbox by opening a turn (engine.ts:879-883); a failure there is
// thrown as a row diagnosis and the start stops («Cadrega non può aprire l'archivio»). Until this
// branch a Gemini chat took no account lease (acquireAccount returned nothing for it), so that
// turn opened. Now `acquire` throws for an account that was removed, and for one turned off.
it("starts when a chat with waiting messages is on a Gemini account that was removed", async () => {
  const archive = archiveWith("removed", [["other", {}], ["waiting", { provider: "antigravity", providerInstanceId: gone, inbox: [{ id: "i1", text: "ciao", from: "other", at: 2, hop: 1 }] }]]);
  // (The main line has no such chat to compare with: one Gemini sign-in, and its chats carry no account of their own.)
  const registry = new AntigravityAccounts({ root: folder("root-removed"), service });
  await registry.init();
  const now = await start(copy(archive, "branch"), registry);
  try {
    expect(now.failure).toBeUndefined();
    expect(now.running).toEqual([]);
    expect(now.inbox).toEqual([{ id: "i1", text: "ciao", from: "other", at: 2, hop: 1 }]);
  } finally { await now.close(); }
});
it("starts when a chat with waiting messages is on the first Gemini account and that account is turned off", async () => {
  const archive = archiveWith("off", [["other", {}], ["waiting", { provider: "antigravity", inbox: [{ id: "i1", text: "ciao", from: "other", at: 2, hop: 1 }] }]]);
  const registry = new AntigravityAccounts({ root: folder("root-off"), service });
  await registry.init();
  await registry.update(DEFAULT_ANTIGRAVITY_ACCOUNT, { enabled: false });
  const now = await start(copy(archive, "branch"), registry);
  try {
    expect(now.failure).toBeUndefined();
    expect(now.running).toEqual([]);
    expect(now.inbox).toEqual([{ id: "i1", text: "ciao", from: "other", at: 2, hop: 1 }]);
  } finally { await now.close(); }
});

// --- 2. A removal while that account's sign-in is being confirmed deletes the folder under a live process. ---
// `list()` confirms each sign-in with the runtime (`service.refresh()`: a process started in the
// account's folder, for seconds) without a lease and without `busy`. Settings › Providers asks for
// that refresh when it opens; «Remove» pressed meanwhile is not refused. The runtime makes its
// profile folder again whenever it starts or writes (antigravity-runtime.ts:51), so a removed
// sign-in can be written back with nobody left to delete it.
it("refuses a removal while that account's sign-in is being confirmed with the runtime", async () => {
  let release = () => {};
  const held = new Promise<typeof connected>(done => { release = () => done(connected); });
  const registry = new AntigravityAccounts({ root: folder("root-probe"), service: () => service({ refresh: () => held }) });
  await registry.init();
  const added = await registry.add("Lavoro");
  const listing = registry.list(true);
  await new Promise(done => setTimeout(done, 20));
  let removed: unknown, refused: unknown;
  try { removed = await registry.remove(added.id); } catch (error) { refused = error; }
  release();
  await listing;
  expect(removed, "removed while a probe of that account was running").toBeUndefined();
  expect(String((refused as Error | undefined)?.message)).toMatch(/in uso|in corso/);
});

// --- 3. An accounts.json this build cannot read stops the whole core. ---
// server.ts:281 awaits `init()` at the top level; any failure but a missing file is thrown. A file
// from a newer build (the way back after an update), or one damaged by hand, and Cadrega does not
// start at all. Gemini's accounts are not needed to open the archive: the core starts, the file is
// left as it is, and the Gemini accounts say they are unavailable.
it("starts with an accounts.json it cannot read, and leaves the file as it is", async () => {
  for (const [name, body] of [["newer", JSON.stringify({ version: 2, accounts: [], more: true })], ["damaged", "{ not json"], ["shape", JSON.stringify({ version: 1, accounts: [{ id: "antigravity:default" }] })]] as const) {
    const root = folder("root-" + name);
    writeFileSync(join(root, "accounts.json"), body);
    const registry = new AntigravityAccounts({ root, service });
    let failure: unknown;
    try { await registry.init(); } catch (error) { failure = error; }
    expect(failure, `${name}: init must not stop the core`).toBeUndefined();
    await registry.add("x").catch(() => undefined);
    expect(readFileSync(join(root, "accounts.json"), "utf8"), `${name}: the unreadable file is not written over`).toBe(body);
  }
});

// --- 4. A started chat waiting on a removed account is told nothing, and Cadrega keeps trying. ---
// The refusal has no code, so the closed words are «It could not start (Error)», followed by
// «Cadrega tries again by itself»: it never will start. A bounded code of its own (as the other
// refusals of the start carry) would say it.
it("says why a started chat cannot start once its Gemini account was removed", async () => {
  const archive = archiveWith("pending", [["parent", {}], ["child", { provider: "antigravity", providerInstanceId: gone, orchestra: { parent: "parent", root: "parent", key: "task", depth: 1, context: "prompt", pending: { text: "ready", at: 1 } } }]]);
  const registry = new AntigravityAccounts({ root: folder("root-pending"), service });
  await registry.init();
  const now = await start(archive, registry);
  try {
    expect(now.failure).toBeUndefined();
    const note = now.engine.orchestra.queueNote(now.engine.conversations.get("child"))?.note as string;
    expect(note).not.toContain("(Error)");
  } finally { await now.close(); }
});

// --- 5. Confirmations on deletion. ---
it("CONFIRMED: removal deletes only the account's own folder, through no link, and never a folder named from outside", async () => {
  const root = folder("root-delete");
  const registry = new AntigravityAccounts({ root, service });
  await registry.init();
  const a = await registry.add("A"), b = await registry.add("B");
  writeFileSync(join(registry.profile(b.id), "token"), "b");
  mkdirSync(join(root, "profile"), { recursive: true });
  writeFileSync(join(root, "profile", "token"), "first");
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin", "runtime"), "shared");
  // The account's folder swapped for a link to another account's folder: refused, nothing deleted.
  rmSync(registry.profile(a.id), { recursive: true });
  symlinkSync(registry.profile(b.id), registry.profile(a.id));
  await expect(registry.remove(a.id)).rejects.toThrow("non viene eliminata");
  expect(existsSync(join(registry.profile(b.id), "token"))).toBe(true);
  // `accounts` itself swapped for a link elsewhere: the folder found there is not Cadrega's.
  const elsewhere = folder("elsewhere");
  const c = await registry.add("C");
  mkdirSync(join(elsewhere, c.id.slice("antigravity:".length)));
  writeFileSync(join(elsewhere, c.id.slice("antigravity:".length), "kept"), "x");
  rmSync(join(root, "accounts"), { recursive: true });
  symlinkSync(elsewhere, join(root, "accounts"));
  await expect(registry.remove(c.id)).rejects.toThrow("non viene eliminata");
  expect(existsSync(join(elsewhere, c.id.slice("antigravity:".length), "kept"))).toBe(true);
  expect(existsSync(join(root, "bin", "runtime"))).toBe(true);
  expect(existsSync(join(root, "profile", "token"))).toBe(true);
  // Ids that are not Cadrega's own form never become a path.
  for (const id of ["antigravity:../profile", "antigravity:DEFAULT", "antigravity:" + "a".repeat(36), "codex:default"]) await expect(registry.remove(id)).rejects.toThrow();
  // The first sign-in named from outside is never deleted.
  const outside = folder("outside-profile");
  writeFileSync(join(outside, "token"), "mine");
  const named = new AntigravityAccounts({ root: folder("root-named"), env: { CADREGA_ANTIGRAVITY_PROFILE_DIR: outside }, service });
  await named.init();
  await expect(named.remove(DEFAULT_ANTIGRAVITY_ACCOUNT)).rejects.toThrow("dall’esterno");
  expect(existsSync(join(outside, "token"))).toBe(true);
});
it("CONFIRMED: a root that is a link deletes inside the real root only; a removal cut before its record is written leaves an account that can be removed again", async () => {
  const real = folder("real-root"), link = join(scratch, "linked-root");
  symlinkSync(real, link);
  const registry = new AntigravityAccounts({ root: link, service });
  await registry.init();
  const a = await registry.add("A"), b = await registry.add("B");
  await expect(registry.remove(a.id)).resolves.toEqual({ removed: true });
  expect(existsSync(join(real, "accounts", a.id.slice(12)))).toBe(false);
  expect(existsSync(join(real, "accounts", b.id.slice(12)))).toBe(true);
  // The folder gone, the record still written (a crash after the deletion): the next start lists it, signed out or not, and it can be removed.
  rmSync(join(real, "accounts", b.id.slice(12)), { recursive: true });
  const again = new AntigravityAccounts({ root: link, service });
  await again.init();
  expect(again.entries().map(e => e.id)).toEqual([DEFAULT_ANTIGRAVITY_ACCOUNT, b.id]);
  await expect(again.remove(b.id)).resolves.toEqual({ removed: true });
  expect(again.entries().map(e => e.id)).toEqual([DEFAULT_ANTIGRAVITY_ACCOUNT]);
});
it("CONFIRMED: with no accounts.json nothing is written or moved, and removing the first then signing in from the setup card restores antigravity:default", async () => {
  const root = folder("root-migration");
  mkdirSync(join(root, "profile", "antigravity-acp"), { recursive: true });
  writeFileSync(join(root, "profile", "antigravity-acp", "antigravity-oauth-token"), "{}");
  const registry = new AntigravityAccounts({ root, service });
  await registry.init();
  expect((await registry.list()).map(a => [a.id, a.state])).toEqual([[DEFAULT_ANTIGRAVITY_ACCOUNT, "connected"]]);
  registry.acquire().release();
  expect(existsSync(join(root, "accounts.json"))).toBe(false);
  expect(readFileSync(join(root, "profile", "antigravity-acp", "antigravity-oauth-token"), "utf8")).toBe("{}");
  await registry.remove(DEFAULT_ANTIGRAVITY_ACCOUNT);
  expect(existsSync(join(root, "profile"))).toBe(false);
  expect(registry.entries()).toEqual([]);
  await registry.restoreFirst();
  expect(registry.entries().map(e => e.id)).toEqual([DEFAULT_ANTIGRAVITY_ACCOUNT]);
  expect(registry.profile(DEFAULT_ANTIGRAVITY_ACCOUNT)).toBe(join(root, "profile"));
});
it("CONFIRMED: a save that fails leaves the record on disk and says so (the folder is already gone)", async () => {
  if (process.getuid?.() === 0) return;
  const root = folder("root-readonly");
  const registry = new AntigravityAccounts({ root, service });
  await registry.init();
  const a = await registry.add("A");
  chmodSync(root, 0o500);
  try { await expect(registry.remove(a.id)).rejects.toThrow(); } finally { chmodSync(root, 0o700); }
  const again = new AntigravityAccounts({ root, service });
  await again.init();
  expect(again.has(a.id)).toBe(true);
});

// --- Departure E, side by side (docs/archive-compatibility.md): every provider, one place. ---
// A chat with waiting messages on an account it cannot use (here a Codex account turned off): the
// main line stops the start and has cleared the inbox; this branch completes the start, keeps the
// inbox, and names the chat in closed words.
it("keeps the waiting messages of a chat whose account is turned off, and the start goes on (main line: stops, inbox cleared)", async () => {
  const off = "codex:22222222-3333-4444-8555-666666666666";
  const archive = archiveWith("codex-off", [["other", {}], ["waiting", { provider: "codex", providerInstanceId: off, inbox: [{ id: "i1", text: "ciao", from: "other", at: 2, hop: 1 }] }]]);
  const accounts = { acquire: () => { throw new Error("Account Codex disabilitato. Riattivalo dalle impostazioni."); }, list: async () => [], verifyHome: async () => {} };
  const run = async (path: string) => {
    const db = new Database(path);
    const storage = { ...Object.fromEntries(["inventoryPage", "turns", "session", "executions", "questions", "outbox", "append", "forkOperation"].map(method => [method, async (...args: unknown[]) => (db as any)[method](...args)])), onFailure() {} };
    const engine = new Engine(storage as never, { codex: pause, demo: pause } as never, { defaultCwd: scratch, accounts, history: () => ({ instruction: "", env: {}, revoke() {} }) } as never) as any;
    let failure: unknown;
    const logged: string[] = [];
    const warn = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(" ")); });
    try { await engine.init(); } catch (error) { failure = error; } finally { warn.mockRestore(); }
    const out = { failure, inbox: engine.conversations?.get?.("waiting")?.inbox as unknown[] | undefined, warnings: [...(engine.startupWarnings ?? [])] as string[], logged };
    try { await engine.close(); } catch { /* the latched failure */ }
    db.close();
    return out;
  };
  const now = await run(copy(archive, "branch"));
  expect(now.failure).toBeUndefined();
  expect(now.inbox).toHaveLength(1);
  // Logged; not among the start's reading failures, which its dialog lists.
  expect(now.logged).toContain('Waiting messages stay with their chat: its account is unavailable (tabella conversations, riga "waiting")');
  expect(now.warnings).toEqual([]);
});
