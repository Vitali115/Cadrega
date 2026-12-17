import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { AntigravityAccounts, DEFAULT_ANTIGRAVITY_ACCOUNT, type AntigravitySignIn } from "./antigravity-accounts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "gemini-accounts-"));
  roots.push(root);
  return root;
}
/** A sign-in service that never starts anything: its profile is the one its environment names. */
function fake(env: NodeJS.ProcessEnv = {}) {
  const service = {
    env,
    busy: false as boolean,
    closed: false,
    onChange: undefined as (() => void) | undefined,
    loginEnded: undefined as ((status: "pending" | "completed" | "cancelled" | "failed") => void) | undefined,
    async status() { return { installed: true, state: "connected" as const }; },
    async refresh() { return this.status(); },
    async login() { return { id: "00000000-0000-4000-8000-000000000000", status: "pending" as const }; },
    loginStatus(id: string) { return { id, status: "pending" as const }; },
    async completeLogin(id: string) { return { id, status: "completed" as const }; },
    async cancelLogin(id: string) { return { id, status: "cancelled" as const }; },
    async close() { service.closed = true; },
  } satisfies AntigravitySignIn & Record<string, unknown>;
  return service;
}
async function registry(root: string, env: NodeJS.ProcessEnv = {}) {
  const made: ReturnType<typeof fake>[] = [];
  const first = fake();
  const accounts = new AntigravityAccounts({ root, env, first, service: (e) => { const s = fake(e); made.push(s); return s; } });
  await accounts.init();
  return { accounts, first, made };
}

it("keeps the existing sign-in as antigravity:default, in place, with no step from the person", async () => {
  const root = fixture();
  // The layout before the registry: one profile with its token, the shared runtime beside it.
  mkdirSync(join(root, "profile", "antigravity-acp"), { recursive: true });
  writeFileSync(join(root, "profile", "antigravity-acp", "antigravity-oauth-token"), "{}");
  mkdirSync(join(root, "runtime"));
  const { accounts } = await registry(root);
  expect((await accounts.list()).map((a) => [a.id, a.name, a.state])).toEqual([[DEFAULT_ANTIGRAVITY_ACCOUNT, "Gemini", "connected"]]);
  const lease = accounts.acquire(DEFAULT_ANTIGRAVITY_ACCOUNT);
  expect(lease.env).toEqual({ CADREGA_ANTIGRAVITY_DIR: root, CADREGA_ANTIGRAVITY_PROFILE_DIR: join(root, "profile") });
  lease.release();
  // Nothing written, nothing moved.
  expect(existsSync(join(root, "accounts.json"))).toBe(false);
  expect(existsSync(join(root, "profile", "antigravity-acp", "antigravity-oauth-token"))).toBe(true);
  // The packaged layout names the same root through CADREGA_ANTIGRAVITY_DIR; a profile named from outside stays that one.
  const named = await registry(root, { CADREGA_ANTIGRAVITY_PROFILE_DIR: join(root, "elsewhere") });
  expect(named.accounts.acquire().env.CADREGA_ANTIGRAVITY_PROFILE_DIR).toBe(join(root, "elsewhere"));
});

it("adds, renames and turns off an account, each with its own folder, and keeps them across starts", async () => {
  const root = fixture();
  const { accounts, made } = await registry(root);
  const work = await accounts.add("  Lavoro ");
  expect(work).toMatchObject({ provider: "antigravity", name: "Lavoro", state: "signedOut", managed: true });
  expect(work.id).toMatch(/^antigravity:[0-9a-f-]{36}$/);
  const folder = join(root, "accounts", work.id.slice("antigravity:".length));
  expect(statSync(folder).mode & 0o777).toBe(0o700);
  expect(accounts.acquire(work.id).env).toEqual({ CADREGA_ANTIGRAVITY_DIR: root, CADREGA_ANTIGRAVITY_PROFILE_DIR: folder });
  // Its own service, on its own profile.
  await accounts.list();
  expect(made.at(-1)!.env.CADREGA_ANTIGRAVITY_PROFILE_DIR).toBe(folder);
  const again = await registry(root);
  expect(again.accounts.entries().map((e) => e.name)).toEqual(["Gemini", "Lavoro"]);
  await again.accounts.update(work.id, { name: "Personale" });
  await again.accounts.update(work.id, { enabled: false });
  expect(() => again.accounts.acquire(work.id)).toThrow("Account Gemini disattivato");
  expect((await again.accounts.list()).find((a) => a.id === work.id)).toMatchObject({ name: "Personale", state: "disabled" });
  const saved = JSON.parse(readFileSync(join(root, "accounts.json"), "utf8"));
  expect(saved.accounts.find((a: { id: string }) => a.id === work.id)).toMatchObject({ name: "Personale", enabled: false, revision: 1 });
});

it("removes an account and its own folder only, refusing while it is in use or signing in", async () => {
  const root = fixture();
  mkdirSync(join(root, "runtime"));
  writeFileSync(join(root, "runtime", "binary"), "shared");
  const { accounts } = await registry(root);
  const a = await accounts.add("A"), b = await accounts.add("B");
  const folderA = accounts.profile(a.id), folderB = accounts.profile(b.id);
  writeFileSync(join(folderB, "token"), "b");
  const lease = accounts.acquire(a.id);
  await expect(accounts.remove(a.id)).rejects.toThrow("Account Gemini in uso");
  lease.release();
  const service = accounts.service(a.id) as ReturnType<typeof fake>;
  service.busy = true;
  await expect(accounts.remove(a.id)).rejects.toThrow("Accesso Gemini in corso");
  service.busy = false;
  await expect(accounts.remove(a.id)).resolves.toEqual({ removed: true });
  expect(service.closed).toBe(true);
  expect(existsSync(folderA)).toBe(false);
  // Another account's folder and the shared runtime stay.
  expect(readFileSync(join(folderB, "token"), "utf8")).toBe("b");
  expect(readFileSync(join(root, "runtime", "binary"), "utf8")).toBe("shared");
  expect(accounts.entries().map((e) => e.id)).toEqual([DEFAULT_ANTIGRAVITY_ACCOUNT, b.id]);
  // A chat that still names it is told so, in words it can act on.
  expect(() => accounts.acquire(a.id)).toThrow("Questo account Gemini è stato rimosso. Scegli un altro account");
  expect((await registry(root)).accounts.has(a.id)).toBe(false);
});

it("never deletes through a link, nor a folder given from outside", async () => {
  const root = fixture();
  const { accounts } = await registry(root);
  const a = await accounts.add("A");
  const folder = accounts.profile(a.id);
  const outside = fixture();
  writeFileSync(join(outside, "keep"), "person's");
  rmSync(folder, { recursive: true });
  symlinkSync(outside, folder);
  await expect(accounts.remove(a.id)).rejects.toThrow("non è una cartella di Cadrega");
  await expect(accounts.verifyHome(a.id)).rejects.toThrow("non è disponibile");
  expect(readFileSync(join(outside, "keep"), "utf8")).toBe("person's");
  expect(accounts.has(a.id)).toBe(true);
  // The first sign-in named by CADREGA_ANTIGRAVITY_PROFILE_DIR is not Cadrega's to delete.
  const given = join(outside, "profile");
  mkdirSync(given);
  const named = await registry(root, { CADREGA_ANTIGRAVITY_PROFILE_DIR: given });
  await expect(named.accounts.remove(DEFAULT_ANTIGRAVITY_ACCOUNT)).rejects.toThrow("indicata dall’esterno");
  expect(existsSync(given)).toBe(true);
});

it("removes the first sign-in too, and the setup card's sign-in brings the first account back", async () => {
  const root = fixture();
  mkdirSync(join(root, "profile", "antigravity-acp"), { recursive: true });
  const { accounts, first } = await registry(root);
  await accounts.remove(DEFAULT_ANTIGRAVITY_ACCOUNT);
  expect(existsSync(join(root, "profile"))).toBe(false);
  expect(accounts.entries()).toEqual([]);
  // The server's own service is kept (not closed): the setup card signs in with it again.
  expect(first.closed).toBe(false);
  expect((await registry(root)).accounts.entries()).toEqual([]);
  await accounts.restoreFirst();
  expect(accounts.entries().map((e) => e.id)).toEqual([DEFAULT_ANTIGRAVITY_ACCOUNT]);
  expect(accounts.service(DEFAULT_ANTIGRAVITY_ACCOUNT)).toBe(first);
});

it("tells each account's sign-in end by its id, and maps a sign-in to the account's view", async () => {
  const root = fixture();
  const { accounts, first } = await registry(root);
  const a = await accounts.add("A");
  const ended: string[] = [];
  accounts.loginEnded = (id, status) => ended.push(`${id} ${status}`);
  first.loginEnded!("completed");
  accounts.service(a.id).loginEnded!("failed");
  expect(ended).toEqual([`${DEFAULT_ANTIGRAVITY_ACCOUNT} completed`, `${a.id} failed`]);
  expect(await accounts.login(a.id)).toEqual({ accountId: a.id, status: "pending", expiresAt: expect.any(Number) });
  expect(accounts.loginStatus(a.id)).toMatchObject({ accountId: a.id, status: "pending" });
  expect(await accounts.cancelLogin(a.id)).toMatchObject({ status: "cancelled" });
  await expect(accounts.logout(a.id)).rejects.toThrow("Rimuovi");
});

it("confirms each account's sign-in with the runtime the first time it is listed, then reads it", async () => {
  const root = fixture();
  const { accounts, first } = await registry(root);
  let refreshed = 0;
  const refresh = first.refresh.bind(first);
  first.refresh = async () => { refreshed++; return refresh(); };
  await accounts.list();
  await accounts.list();
  expect(refreshed).toBe(1);
  await accounts.list(true);
  expect(refreshed).toBe(2);
});

it("lists without waiting for the runtime when asked (the start), still holding each account it checks", async () => {
  const root = fixture();
  let release = () => {};
  const held = new Promise<{ installed: true; state: "connected" }>((done) => { release = () => done({ installed: true, state: "connected" }); });
  const accounts = new AntigravityAccounts({ root, service: () => ({ ...fake(), refresh: () => held }) });
  await accounts.init();
  const a = await accounts.add("A");
  mkdirSync(join(accounts.profile(a.id), "antigravity-acp"), { recursive: true });
  writeFileSync(join(accounts.profile(a.id), "antigravity-acp", "antigravity-oauth-token"), "{}");
  // Answered at once, by the saved sign-in, while both checks still run.
  expect((await accounts.list(false, false)).map((x) => [x.id, x.state])).toEqual([[DEFAULT_ANTIGRAVITY_ACCOUNT, "signedOut"], [a.id, "connected"]]);
  // Held by our own check, not by a chat: its own words.
  await expect(accounts.remove(a.id)).rejects.toThrow("Verifica dell’accesso Gemini in corso: riprova tra poco.");
  release();
  await new Promise((done) => setTimeout(done, 10));
  await expect(accounts.remove(a.id)).resolves.toEqual({ removed: true });
});

it("checks one account at a time, also in the background", async () => {
  const root = fixture();
  let running = 0, most = 0;
  const slow = async () => { running++; most = Math.max(most, running); await new Promise((done) => setTimeout(done, 15)); running--; return { installed: true as const, state: "connected" as const }; };
  const accounts = new AntigravityAccounts({ root, service: () => ({ ...fake(), refresh: slow }) });
  await accounts.init();
  await accounts.add("A");
  await accounts.add("B");
  await accounts.list(false, false);
  await accounts.list(true);
  expect(most).toBe(1);
});

it("does not probe an account never signed in, and a sign-in right after «Add» waits for our own probe", async () => {
  const root = fixture();
  const { accounts } = await registry(root);
  const a = await accounts.add("A");
  let ran = 0;
  await expect(accounts.probe(a.id, async () => { ran++; return { models: [] }; })).rejects.toThrow("senza accesso");
  expect(ran).toBe(0);
  mkdirSync(join(accounts.profile(a.id), "antigravity-acp"), { recursive: true });
  writeFileSync(join(accounts.profile(a.id), "antigravity-acp", "antigravity-oauth-token"), "{}");
  let release = () => {};
  const probing = accounts.probe(a.id, () => new Promise<{ models: unknown[] }>((done) => { release = () => done({ models: [] }); }));
  await new Promise((done) => setTimeout(done, 5));
  const login = accounts.login(a.id);
  let settled = false;
  void login.then(() => { settled = true; });
  await new Promise((done) => setTimeout(done, 5));
  expect(settled).toBe(false);
  release();
  await expect(probing).resolves.toEqual({ models: [] });
  await expect(login).resolves.toMatchObject({ accountId: a.id, status: "pending" });
});

it("never counts the retired runtime's acp_token.json, nor a linked token, as a saved sign-in", async () => {
  const root = fixture();
  const accounts = new AntigravityAccounts({ root, service: () => ({ ...fake(), refresh: () => new Promise(() => {}) }) });
  await accounts.init();
  const a = await accounts.add("A");
  const acp = join(accounts.profile(a.id), "antigravity-acp");
  mkdirSync(acp, { recursive: true });
  // What an older Cadrega left: agy acp signs nobody in with it.
  writeFileSync(join(acp, "acp_token.json"), JSON.stringify({ client_id: "c", refresh_token: "r" }));
  let ran = 0;
  await expect(accounts.probe(a.id, async () => { ran++; return { models: [] }; })).rejects.toThrow("senza accesso");
  expect(ran).toBe(0);
  const states = async () => new Map((await accounts.list(false, false)).map((x) => [x.id, x.state]));
  expect((await states()).get(a.id)).toBe("signedOut");
  // A token that is a link to somewhere else is not this profile's own.
  writeFileSync(join(root, "elsewhere"), "{}");
  symlinkSync(join(root, "elsewhere"), join(acp, "antigravity-oauth-token"));
  expect((await states()).get(a.id)).toBe("signedOut");
  rmSync(join(acp, "antigravity-oauth-token"));
  writeFileSync(join(acp, "antigravity-oauth-token"), "{}");
  expect((await states()).get(a.id)).toBe("connected");
});
