// Fourth reading of codex/gemini-account, head 2ba6bbab: the catalog that no longer waits for
// Gemini. Each test states the outcome asked for; a failing test is a finding, a passing one a
// confirmation (said in its title).
// Tracked from review-tests/ as they passed.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import type { ModelDescriptor } from "@cadrega/contracts";
const native = vi.hoisted(() => ({ probe: vi.fn() }));
vi.mock("../../providers/src/antigravity-protocol", () => ({ probeAntigravity: native.probe }));
import { Catalog } from "../../providers/src/catalog";
import { AntigravityAccounts, DEFAULT_ANTIGRAVITY_ACCOUNT, type AntigravitySignIn } from "../../providers/src/antigravity-accounts";
import { followAccounts } from "./accounts-changed";
import { Database } from "../../persistence/src/database";
import { Engine } from "./engine";
import { startWithStorage } from "./startup-read";

const scratch = mkdtempSync(join(tmpdir(), "gemini-late-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => { vi.restoreAllMocks(); native.probe.mockReset(); });
const model = (extra: Partial<ModelDescriptor> = {}): ModelDescriptor => ({ provider: "antigravity", model: "gemini", label: "Gemini", description: "", efforts: [], effort: "", fast: false, isDefault: true, ...extra });
const connected = { installed: true, state: "connected" as const };
/** A sign-in service as the core's: its check answers at once, keeps no result (so the catalog probes). */
function service(): AntigravitySignIn {
  return { busy: false, status: async () => connected, refresh: async () => connected, login: async () => ({ id: "f", status: "pending" as const }), loginStatus: () => ({ id: "f", status: "pending" as const }), completeLogin: async (id: string) => ({ id, status: "completed" as const }), cancelLogin: async () => ({ id: "f", status: "cancelled" as const }), close: async () => {} } as AntigravitySignIn;
}
const folder = (name: string) => { const dir = join(scratch, name); mkdirSync(dir, { recursive: true }); return dir; };
const signedIn = (registry: AntigravityAccounts, id: string) => { mkdirSync(join(registry.profile(id), "antigravity-acp"), { recursive: true }); writeFileSync(join(registry.profile(id), "antigravity-acp", "antigravity-oauth-token"), "{}"); };
const tick = (ms = 20) => new Promise(done => setTimeout(done, ms));
async function setup(name: string) {
  const registry = new AntigravityAccounts({ root: folder(name), service });
  await registry.init();
  signedIn(registry, DEFAULT_ANTIGRAVITY_ACCOUNT);
  const none = { list: async () => [] };
  const catalog = new Catalog("/tmp", false, none as never, none as never, {}, registry);
  const probes = catalog as unknown as { grok(): Promise<ModelDescriptor[]>; meta(): Promise<ModelDescriptor[]>; opencode(): Promise<ModelDescriptor[]>; mistral(): Promise<ModelDescriptor[]> };
  vi.spyOn(probes, "grok").mockResolvedValue([model({ provider: "grok", model: "grok-fast" })]);
  vi.spyOn(probes, "meta").mockResolvedValue([]);
  vi.spyOn(probes, "opencode").mockResolvedValue([]);
  // Mistral Vibe answers at once too: never the real vibe-acp, and no late part of its own.
  vi.spyOn(probes, "mistral").mockResolvedValue([]);
  let late = 0;
  catalog.onLate = () => late++;
  return { registry, catalog, late: () => late };
}

it("CONFIRMED: a late Gemini part never lands in a catalog made again since (an account added meanwhile), and the windows are told once", async () => {
  const { registry, catalog, late } = await setup("root-newer");
  // The hook the server wires: an account change makes the catalog anew.
  followAccounts(catalog, () => {}, [registry]);
  const waiting: Array<() => void> = [];
  native.probe.mockImplementation(() => new Promise(done => waiting.push(() => done({ models: [model()], permissionModes: [] }))));
  const first = await catalog.list();
  expect(first.models.map(m => m.provider)).toEqual(["grok"]);
  // Meanwhile: a second account, signed in.
  const b = await registry.add("Gemini 2");
  signedIn(registry, b.id);
  const second = await catalog.list();
  expect(second.models.map(m => m.provider)).toEqual(["grok"]);
  for (let i = 0; i < 6 && (waiting.length || i < 3); i++) { waiting.splice(0).forEach(go => go()); await tick(); }
  const now = await catalog.list();
  const gemini = now.models.filter(m => m.provider === "antigravity");
  expect(gemini.map(m => m.providerInstanceId ?? DEFAULT_ANTIGRAVITY_ACCOUNT).sort()).toEqual([DEFAULT_ANTIGRAVITY_ACCOUNT, b.id].sort());
  expect((now.accounts ?? []).filter(a => a.provider === "antigravity").map(a => a.id).sort()).toEqual([DEFAULT_ANTIGRAVITY_ACCOUNT, b.id].sort());
  expect(late()).toBe(1);
});

// Each refresh while Gemini's part is still out starts another pass over every account, queued
// behind the one before. Where the probes answer, the later ones reuse the first answer. Where
// they fail (offline: up to 90 s each), nothing is reused: the queue grows by a pass a refresh,
// and for all that time each account is «under check» (no removal, a sign-in refused after 45 s).
it("does not queue a new Gemini pass for every refresh while the one before is still out", async () => {
  const { catalog } = await setup("root-pile");
  const waiting: Array<() => void> = [];
  native.probe.mockImplementation(() => new Promise((_, fail) => waiting.push(() => fail(new Error("offline")))));
  await catalog.list();
  for (let i = 0; i < 4; i++) await catalog.list(true); // Settings after each action, a window opening
  for (let i = 0; i < 12; i++) { waiting.splice(0).forEach(go => go()); await tick(10); }
  // One pass running and at most one to follow it.
  expect(native.probe.mock.calls.length).toBeLessThanOrEqual(2);
});

it("CONFIRMED: a turn on a Gemini model the catalog does not hold yet opens on the chat's own model, with no error and nothing rewritten", async () => {
  const registry = new AntigravityAccounts({ root: folder("root-turn"), service });
  await registry.init();
  const archive = join(scratch, "turn.sqlite");
  const seed = new Database(archive);
  const raw = (seed as unknown as { db: DatabaseSync }).db;
  const chat = (id: string, extra: Record<string, unknown> = {}) => ({ id, cwd: scratch, title: "fixture", createdAt: 1, updatedAt: 1, provider: "demo", model: "fixture", runId: null, state: "idle", ...extra });
  raw.prepare("INSERT INTO conversations VALUES(?,?,1)").run("other", JSON.stringify(chat("other")));
  raw.prepare("INSERT INTO conversations VALUES(?,?,1)").run("gemini", JSON.stringify(chat("gemini", { provider: "antigravity", model: "gemini-3.8-flash", effort: "high", inbox: [{ id: "i1", text: "ciao", from: "other", at: 2, hop: 1 }] })));
  seed.close();
  const db = new Database(archive);
  const storage = { ...Object.fromEntries(["inventoryPage", "turns", "session", "executions", "questions", "outbox", "append", "forkOperation", "locate"].map(method => [method, async (...args: unknown[]) => (db as any)[method](...args)])), onFailure() {} };
  const seen: Array<{ model?: string; effort?: string }> = [];
  const adapter = async (input: { selection?: { model?: string; effort?: string }; signal: AbortSignal }) => { seen.push({ model: input.selection?.model, effort: input.selection?.effort }); if (!input.signal.aborted) await new Promise<void>(done => input.signal.addEventListener("abort", () => done(), { once: true })); };
  // The catalog as it goes out early: the other providers' models, nothing of Gemini, no error.
  const early = { models: [model({ provider: "grok", model: "grok-fast" })], errors: {}, accountErrors: {} };
  const engine = new Engine(storage as never, { antigravity: adapter, demo: adapter } as never, { defaultCwd: scratch, history: () => ({ instruction: "", env: {}, revoke() {} }), antigravityAccounts: registry, catalog: async () => early } as never) as any;
  try {
    await startWithStorage(engine, storage as never, archive);
    await tick(100);
    expect([...engine.runs.keys()]).toEqual(["gemini"]);
    const now = engine.conversations.get("gemini");
    expect([now.provider, now.model, now.effort]).toEqual(["antigravity", "gemini-3.8-flash", "high"]);
    expect(engine.runs.get("gemini").provider).toBe("antigravity");
  } finally { try { await engine.close(); } catch { /* closing */ } db.close(); }
});
