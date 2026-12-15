import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { Database } from "../../persistence/src/database";
import { AntigravityAccounts, DEFAULT_ANTIGRAVITY_ACCOUNT, type AntigravitySignIn } from "../../providers/src/antigravity-accounts";
import { Engine } from "./engine";
import { startWithStorage } from "./startup-read";

const scratch = mkdtempSync(join(tmpdir(), "gemini-second-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

const connected = { installed: true, state: "connected" as const };
function service(extra: Partial<AntigravitySignIn> = {}): AntigravitySignIn {
  return { busy: false, status: async () => connected, refresh: async () => connected, login: async () => ({ id: "flow", status: "pending" as const }), loginStatus: () => ({ id: "flow", status: "pending" as const }), cancelLogin: async () => ({ id: "flow", status: "cancelled" as const }), close: async () => {}, ...extra } as AntigravitySignIn;
}
const folder = (name: string) => { const dir = join(scratch, name); mkdirSync(dir, { recursive: true }); return dir; };
const chat = (id: string, extra: Record<string, unknown> = {}) => ({ id, cwd: scratch, title: "fixture", createdAt: 1, updatedAt: 1, provider: "demo", model: "fixture", runId: null, state: "idle", ...extra });
const sqlOf = (db: Database) => (db as unknown as { db: DatabaseSync }).db;
const pause = async ({ signal }: { signal: AbortSignal }) => { if (!signal.aborted) await new Promise<void>(done => signal.addEventListener("abort", () => done(), { once: true })); };
function archiveWith(name: string, rows: [string, Record<string, unknown>][]) {
  const path = join(scratch, name + ".sqlite");
  const db = new Database(path);
  try { for (const [id, extra] of rows) sqlOf(db).prepare("INSERT INTO conversations VALUES(?,?,1)").run(id, JSON.stringify(chat(id, extra))); } finally { db.close(); }
  return path;
}
const copy = (path: string, tag: string) => { const to = path.replace(/\.sqlite$/, `-${tag}.sqlite`); writeFileSync(to, readFileSync(path)); return to; };
const METHODS = ["inventoryPage", "turns", "session", "executions", "questions", "outbox", "append", "forkOperation", "locate"];
/** Start the product on a synthetic archive and capture its diagnostics. */
async function once(archive: string, options: Record<string, unknown>, patch?: (engine: any) => void) {
  const db = new Database(archive);
  const storage = { ...Object.fromEntries(METHODS.map(method => [method, async (...args: unknown[]) => (db as any)[method === "append" && typeof (db as any).append !== "function" ? "ingest" : method](...args)])), onFailure() {} };
  const engine = new Engine(storage as never, { antigravity: pause, grok: pause, demo: pause } as never, { defaultCwd: scratch, history: () => ({ instruction: "", env: {}, revoke() {} }), ...options } as never) as any;
  patch?.(engine);
  let failure: any;
  const logged: string[] = [];
  const warn = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(" ")); });
  try {
    await startWithStorage(engine, storage as never, archive);
    if (engine.storageFailure) throw engine.storageFailure;
  } catch (error) { failure = error; } finally { warn.mockRestore(); }
  const out = { failure, running: [...(engine.runs?.keys?.() ?? [])] as string[], warnings: [...(engine.startupWarnings ?? [])] as string[], logged, engine };
  return { ...out, close: async () => { try { await engine.close(); } catch { /* the latched failure */ } db.close(); } };
}
const stored = (archive: string, id: string) => { const sql = new DatabaseSync(archive, { readOnly: true }); try { return { data: String(sql.prepare("SELECT data FROM conversations WHERE id=?").get(id)?.data), events: Number(sql.prepare("SELECT count(*) AS n FROM events").get()?.n) }; } finally { sql.close(); } };
const gone = "antigravity:11111111-2222-4333-8444-555555555555";

// --- Departure E. ---
it("CONFIRMED: E keeps the waiting messages as they were over three starts, in order, none twice; each start writes the row again", async () => {
  const inbox = [{ id: "i1", text: "primo", from: "other", at: 2, hop: 1 }, { id: "i2", text: "secondo", from: "other", at: 3, hop: 1 }];
  const archive = archiveWith("three", [["other", {}], ["waiting", { provider: "antigravity", inbox }]]);
  const registry = new AntigravityAccounts({ root: folder("root-three"), service });
  await registry.init();
  await registry.update(DEFAULT_ANTIGRAVITY_ACCOUNT, { enabled: false });
  const source = stored(archive, "waiting");
  const grown: number[] = [];
  let events = source.events;
  for (const round of [1, 2, 3]) {
    const start = await once(archive, { antigravityAccounts: registry });
    try {
      expect(start.failure, `start ${round}`).toBeUndefined();
      expect(start.running).toEqual([]);
      // Logged, and not among the start's reading failures (its dialog).
      expect(start.warnings).toEqual([]);
      expect(start.logged).toContain('Waiting messages stay with their chat: its account is unavailable (tabella conversations, riga "waiting")');
    } finally { await start.close(); }
    const now = stored(archive, "waiting");
    // The messages byte for byte, in their place in the row; the row itself gains `canSteer:false`
    // the first time it is written again, and is then the same after every start.
    expect(now.data.slice(0, source.data.length - 1), `start ${round}: the stored chat up to its inbox`).toBe(source.data.slice(0, -1));
    expect(now.data, `start ${round}`).toBe(source.data.slice(0, -1) + ',"canSteer":false}');
    grown.push(now.events - events);
    events = now.events;
  }
  // Two conversation events a start (the inbox taken, the inbox put back): the same each time.
  expect(grown).toEqual([grown[0], grown[0], grown[0]]);
  expect(grown[0]).toBeGreaterThan(0);
  // The account turned on again: the messages leave with the next start, once.
  await registry.update(DEFAULT_ANTIGRAVITY_ACCOUNT, { enabled: true });
  const after = await once(archive, { antigravityAccounts: registry });
  try { expect(after.failure).toBeUndefined(); expect(after.running).toEqual(["waiting"]); expect(after.engine.conversations.get("waiting").inbox).toBeUndefined(); } finally { await after.close(); }
});
it("CONFIRMED: another failure of that turn still stops the start, on an account that can be used or not", async () => {
  const archive = archiveWith("other-failure", [["other", {}], ["waiting", { provider: "antigravity", inbox: [{ id: "i1", text: "ciao", from: "other", at: 2, hop: 1 }] }]]);
  for (const off of [false, true]) {
    const registry = new AntigravityAccounts({ root: folder("root-other-" + off), service });
    await registry.init();
    if (off) await registry.update(DEFAULT_ANTIGRAVITY_ACCOUNT, { enabled: false });
    // What a turn does before it takes its account fails for another reason.
    const start = await once(copy(archive, String(off)), { antigravityAccounts: registry }, engine => { engine.turnSelection = () => { throw new Error("another failure"); }; });
    try { expect(start.failure, `account off: ${off}`).toBeDefined(); expect(start.warnings).toEqual([]); } finally { await start.close(); }
  }
});
// E as written names an account «turned off or removed». What the code lets through is every
// refusal of `acquireAccount`: also an account id the chat's provider cannot have at all (a stored
// value no writer produces), where the installed build and the main line stop the start. To be
// written into E, or kept a stop.
it("completes, where the main line stops, on a waiting chat whose stored account is not one its provider can have (departure E, every reason)", async () => {
  const archive = archiveWith("foreign", [["other", {}], ["waiting", { provider: "grok", providerInstanceId: "codex:default", inbox: [{ id: "i1", text: "ciao", from: "other", at: 2, hop: 1 }] }]]);
  const now = await once(copy(archive, "branch"), {});
  try {
    expect(now.failure).toBeUndefined();
    expect(now.engine.conversations.get("waiting").inbox).toHaveLength(1);
    expect(now.logged).toContain('Waiting messages stay with their chat: its account is unavailable (tabella conversations, riga "waiting")');
  } finally { await now.close(); }
});

// --- A started chat on an account that is gone. ---
// Reported: «gets closed words and stops retrying». The engine's `task` catches the turn's failure
// itself (engine.ts:3862) and answers «It could not start (ACCOUNT_UNAVAILABLE)»; Orchestra's new
// words are in a `catch` that this never reaches, and the retry timer is armed as for any refusal.
it("tells a started chat's starter that its account is unavailable, and does not keep trying", async () => {
  const archive = archiveWith("pending", [["parent", {}], ["child", { provider: "antigravity", providerInstanceId: gone, orchestra: { parent: "parent", root: "parent", key: "task", depth: 1, context: "prompt", pending: { text: "ready", at: 1 } } }]]);
  const registry = new AntigravityAccounts({ root: folder("root-pending"), service });
  await registry.init();
  const start = await once(archive, { antigravityAccounts: registry });
  try {
    expect(start.failure).toBeUndefined();
    const note = start.engine.orchestra.queueNote(start.engine.conversations.get("child"))?.note as string;
    expect(note).toContain("Its account is unavailable");
    expect(note).not.toContain("tries again by itself");
    expect(start.engine.orchestra.retry, "a retry is armed").toBeUndefined();
  } finally { await start.close(); }
});

// --- The hold a listing takes on every account it will check. ---
// Taken for all of them before the first check; let go one by one inside the loop. An account the
// listing does not hold (checked within the minute) can be removed while an earlier check runs;
// reaching it, the loop throws, and the accounts after it stay held for good: no removal, no
// rename, no sign-in until the core is started again.
it("lets go of every account a listing held, whatever ends the listing", async () => {
  let at = 1_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => at);
  let release = () => {};
  const held = new Promise<typeof connected>(done => { release = () => done(connected); });
  let slow = false;
  const registry = new AntigravityAccounts({ root: folder("root-leak"), first: service({ refresh: () => (slow ? held : Promise.resolve(connected)) }), service });
  await registry.init();
  const b = await registry.add("B"), c = await registry.add("C");
  await registry.list(true);
  at += 120_000;            // the first account and C are due again;
  await registry.refresh(b.id); // B was checked just now: this listing will not hold it.
  slow = true;
  const listing = registry.list(false).then(() => "listed", () => "threw");
  await new Promise(done => setTimeout(done, 20));
  await expect(registry.remove(b.id)).resolves.toEqual({ removed: true });
  release();
  await listing;
  await new Promise(done => setTimeout(done, 20));
  // Nothing uses C now: it can be removed.
  await expect(registry.remove(c.id)).resolves.toEqual({ removed: true });
});

// --- Confirmations on the checks. ---
it("CONFIRMED: the start does not wait for the runtime, a turn can take an account while its check runs, and a removal meanwhile is refused", async () => {
  let release = () => {};
  const held = new Promise<typeof connected>(done => { release = () => done(connected); });
  const root = folder("root-start");
  mkdirSync(join(root, "profile", "antigravity-acp"), { recursive: true });
  writeFileSync(join(root, "profile", "antigravity-acp", "antigravity-oauth-token"), "{}");
  const registry = new AntigravityAccounts({ root, first: service({ refresh: () => held }), service });
  await registry.init();
  const archive = archiveWith("start", [["other", {}], ["waiting", { provider: "antigravity", inbox: [{ id: "i1", text: "ciao", from: "other", at: 2, hop: 1 }] }]]);
  const start = await once(archive, { antigravityAccounts: registry });
  try {
    expect(start.failure).toBeUndefined();
    // The waiting chat's turn opened on the account being checked.
    expect(start.running).toEqual(["waiting"]);
    await expect(start.engine.request({ method: "accounts.remove", accountId: DEFAULT_ANTIGRAVITY_ACCOUNT })).rejects.toThrow("in uso");
  } finally { release(); await start.close(); }
});
it("CONFIRMED: checks run one after another, and a check that fails lets its account go", async () => {
  let running = 0, most = 0;
  const each = () => service({ refresh: async () => { most = Math.max(most, ++running); await new Promise(done => setTimeout(done, 15)); running--; throw new Error("probe failed"); } });
  const registry = new AntigravityAccounts({ root: folder("root-queue"), first: each(), service: each });
  await registry.init();
  const b = await registry.add("B"), c = await registry.add("C");
  await Promise.all([registry.list(true), registry.refresh(DEFAULT_ANTIGRAVITY_ACCOUNT).catch(() => undefined), registry.list(false, false)]);
  await new Promise(done => setTimeout(done, 200));
  expect(most).toBe(1);
  await expect(registry.remove(b.id)).resolves.toEqual({ removed: true });
  await expect(registry.remove(c.id)).resolves.toEqual({ removed: true });
});
it("CONFIRMED: an add past twenty accounts is refused, and one whose record cannot be written leaves no folder", async () => {
  const { chmodSync, existsSync, readdirSync } = await import("node:fs");
  const root = folder("root-cap");
  const registry = new AntigravityAccounts({ root, service });
  await registry.init();
  for (let i = 0; i < 19; i++) await registry.add("Gemini " + (i + 2));
  await expect(registry.add("uno di troppo")).rejects.toThrow("al massimo 20");
  if (process.getuid?.() === 0) return;
  const other = folder("root-orphan");
  const second = new AntigravityAccounts({ root: other, service });
  await second.init();
  await second.add("A");
  const before = readdirSync(join(other, "accounts")).sort();
  chmodSync(other, 0o500);
  try { await expect(second.add("B")).rejects.toThrow(); } finally { chmodSync(other, 0o700); }
  expect(readdirSync(join(other, "accounts")).sort()).toEqual(before);
  expect(second.entries().map(e => e.name)).toEqual(["Gemini", "A"]);
  expect(existsSync(join(other, "accounts.json"))).toBe(true);
});
