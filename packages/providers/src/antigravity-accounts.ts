import { t } from "@cadrega/i18n";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import type { AntigravityAccount, AntigravityLogin, AntigravityStatus, ProviderLogin } from "@cadrega/contracts";
import { antigravityTokenPath } from "./antigravity-runtime";
import { ownedByMe } from "../../shared/src/platform-fs";

/**
 * Whether a profile holds `agy acp`'s own saved sign-in: a regular file, never a link. The retired
 * runtime's `acp_token.json`, left beside it by an older Cadrega, signs nobody in to the CLI.
 */
const signedIn = (profile: string) =>
  lstat(antigravityTokenPath(profile)).then((entry) => entry.isFile() && entry.size > 0, () => false);

/** The first Gemini sign-in, in `<root>/profile`, under the id every older chat carries. */
export const DEFAULT_ANTIGRAVITY_ACCOUNT = "antigravity:default";
const PREFIX = "antigravity:";
function checking() {
  return t("core.provider.gemini.checking");
}
function removing() {
  return t("core.provider.gemini.removing");
}
const ID = /^antigravity:(default|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** What a sign-in service does for one profile (core/src/antigravity.ts, `AntigravityService`). */
export interface AntigravitySignIn {
  readonly busy: boolean;
  readonly loginExpiresAt?: number;
  completeLogin(id: string, code: string): Promise<AntigravityLogin>;
  onChange?: () => void;
  loginEnded?: (status: AntigravityLogin["status"]) => void;
  status(): Promise<AntigravityStatus>;
  refresh(): Promise<AntigravityStatus>;
  login(): Promise<AntigravityLogin>;
  loginStatus(id: string): AntigravityLogin;
  cancelLogin(id: string): Promise<AntigravityLogin>;
  close(): Promise<void>;
  /** The last confirmation's answer, and a probe made elsewhere counted as one (core's service). */
  lastProbe?: { at: number; result: { models: unknown[]; permissionModes?: unknown } };
  observe?(result: { models: unknown[]; permissionModes?: unknown }): void;
}

const recordSchema = z.object({
  id: z.string().regex(ID),
  name: z.string().min(1).max(80),
  enabled: z.boolean(),
  revision: z.number().int().nonnegative(),
});
type Record = z.infer<typeof recordSchema>;
const registrySchema = z.object({ version: z.literal(1), accounts: z.array(recordSchema) });

/**
 * Cadrega's own Gemini (Antigravity) sign-ins: one folder each, the runtime shared. Records live in
 * `<root>/accounts.json`. Without that file (every installation before this registry), the one
 * sign-in in `<root>/profile` is the account `antigravity:default`, as it is: nothing moves and
 * nobody signs in again. Every account, the first included, is Cadrega's own and can be removed:
 * its record goes and its own folder is deleted, never through a link, never the shared runtime.
 */
export class AntigravityAccounts {
  private records: Record[] = [{ id: DEFAULT_ANTIGRAVITY_ACCOUNT, name: "Gemini", enabled: true, revision: 0 }];
  private services = new Map<string, AntigravitySignIn>();
  private logins = new Map<string, string>();
  private leases = new Map<string, number>();
  /** Accounts held by a check of their sign-in (ours, not a chat's): their own words when they refuse. */
  private checking = new Map<string, number>();
  /** The catalog's probe of each account while it is queued or running (joined by later ones). */
  private probing = new Map<string, Promise<unknown>>();
  private mutating = new Set<string>();
  /** Accounts whose sign-in was confirmed with the runtime once (a service starts as «signed out»). */
  private checked = new Map<string, number>();
  /** Set when `accounts.json` could not be read: Gemini is unavailable and the file is never written. */
  unreadable = false;
  private writes = Promise.resolve();
  onChange?: () => void;
  /** A sign-in's end, per account (docs/notch.md): the core clears what the account needed. */
  loginEnded?: (accountId: string, status: AntigravityLogin["status"]) => void;
  readonly root: string;
  constructor(
    private options: {
      root: string;
      env?: NodeJS.ProcessEnv;
      /** The first account's service (the server's own, which the setup card and voice use). */
      first?: AntigravitySignIn;
      /** A service for another profile; its environment names that profile. */
      service: (env: NodeJS.ProcessEnv) => AntigravitySignIn;
    },
  ) {
    this.root = resolve(options.root);
    if (options.first) this.adopt(DEFAULT_ANTIGRAVITY_ACCOUNT, options.first);
  }
  /** Never stops the core: a file this build cannot read (newer, damaged) leaves Gemini unavailable. */
  async init() {
    try {
      this.records = registrySchema.parse(JSON.parse(await readFile(join(this.root, "accounts.json"), "utf8"))).accounts;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      this.unreadable = true;
      this.records = [];
    }
  }
  private readable() {
    if (this.unreadable)
      throw new Error(t("core.provider.gemini.unreadable"));
  }
  private async save() {
    this.readable();
    const body = JSON.stringify({ version: 1, accounts: this.records });
    const write = this.writes.then(async () => {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      const tmp = join(this.root, `accounts-${randomUUID()}.tmp`);
      await writeFile(tmp, body, { mode: 0o600, flag: "wx" });
      await rename(tmp, join(this.root, "accounts.json"));
    });
    this.writes = write.catch(() => {});
    await write;
    this.onChange?.();
  }
  private adopt(id: string, service: AntigravitySignIn) {
    service.loginEnded = (status) => {
      try { this.loginEnded?.(id, status); } catch { /* the listener's trouble is not the sign-in's */ }
    };
    service.onChange = () => this.onChange?.();
    this.services.set(id, service);
    return service;
  }
  private record(id: string) {
    this.readable();
    const record = this.records.find((r) => r.id === id);
    if (!record) throw new Error(t("core.provider.gemini.removed"));
    return record;
  }
  /** The account's own sign-in folder. The first one keeps `<root>/profile` (or the folder named for it). */
  profile(id: string) {
    if (id === DEFAULT_ANTIGRAVITY_ACCOUNT) return resolve(this.options.env?.CADREGA_ANTIGRAVITY_PROFILE_DIR || join(this.root, "profile"));
    if (!ID.test(id)) throw new Error("Account Gemini non valido.");
    return join(this.root, "accounts", id.slice(PREFIX.length));
  }
  /** The environment a process of this account runs with: the shared runtime, its own profile. */
  environment(id: string): NodeJS.ProcessEnv {
    return { CADREGA_ANTIGRAVITY_DIR: this.root, CADREGA_ANTIGRAVITY_PROFILE_DIR: this.profile(id) };
  }
  service(id: string): AntigravitySignIn {
    this.record(id);
    return this.services.get(id) ?? this.adopt(id, this.options.service({ ...(this.options.env ?? {}), ...this.environment(id) }));
  }
  /** The accounts as recorded, in order (the catalog probes the enabled ones). */
  entries(): Array<{ id: string; name: string; enabled: boolean }> {
    return this.records.map(({ id, name, enabled }) => ({ id, name, enabled }));
  }
  has(id: string) {
    return this.records.some((r) => r.id === id);
  }
  /** Pins the account until the chat's process or the probe ends. */
  acquire(id = DEFAULT_ANTIGRAVITY_ACCOUNT) {
    const record = this.record(id);
    if (!record.enabled) throw new Error("Account Gemini disattivato. Riattivalo dalle impostazioni o scegli un altro account.");
    if (this.mutating.has(id) || this.services.get(id)?.busy) throw new Error("Accesso Gemini in corso. Attendi il completamento.");
    this.leases.set(id, (this.leases.get(id) ?? 0) + 1);
    let released = false;
    return {
      launch: { instanceId: id, key: `${id}:${record.revision}` },
      env: this.environment(id),
      release: () => {
        if (released) return;
        released = true;
        this.leases.set(id, Math.max(0, (this.leases.get(id) ?? 1) - 1));
      },
    };
  }
  /** A profile folder that exists must be a real folder (never a link); one not yet made is fine. */
  async verifyHome(id: string) {
    const entry = await lstat(this.profile(id)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (entry && (!entry.isDirectory() || entry.isSymbolicLink()))
      throw new Error(t("core.provider.gemini.folderMissing"));
  }
  private assertIdle(id: string) {
    this.record(id);
    if (this.leases.get(id) || this.mutating.has(id))
      throw new Error(t("core.provider.gemini.busy"));
    if (this.checking.get(id)) throw new Error(checking());
    if (this.services.get(id)?.busy) throw new Error("Accesso Gemini in corso. Attendi il completamento o annullalo.");
  }
  /**
   * Confirms the account's sign-in with the runtime, holding the account as a chat does: a removal
   * meanwhile is refused (the runtime writes in the account's folder while it runs).
   */
  async refresh(id: string) {
    const record = this.record(id);
    if (!record.enabled || this.mutating.has(id)) return this.service(id).status();
    const release = this.hold(id);
    try {
      return await this.confirm(id);
    } finally {
      release();
    }
  }
  private hold(id: string) {
    this.checking.set(id, (this.checking.get(id) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.checking.set(id, Math.max(0, (this.checking.get(id) ?? 1) - 1));
    };
  }
  /** Whether the account has a saved sign-in: without one there is nothing to check. */
  private saved(id: string) {
    return signedIn(this.profile(id));
  }
  /**
   * The catalog's probe of one account: held as a check, in the same queue as every other check,
   * and not run at all for an account with no saved sign-in.
   */
  async probe<T extends { models: unknown[] }>(id: string, work: (env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
    const record = this.record(id);
    if (!record.enabled) throw new Error("Account Gemini disattivato. Riattivalo dalle impostazioni o scegli un altro account.");
    if (this.mutating.has(id)) throw new Error(removing());
    // A probe of this account already queued or running is joined, not repeated: refreshes while
    // one is out add no pass (offline each can take minutes, and holds the account meanwhile).
    const pending = this.probing.get(id);
    if (pending) return pending as Promise<T>;
    // Held before anything is awaited: a removal from now on is refused, in the check's words.
    const release = this.hold(id);
    let probe: Promise<T> | undefined = undefined;
    probe = (async () => {
      try {
        if (!(await this.saved(id))) throw new Error("Account Gemini senza accesso: accedi dalle impostazioni.");
        const run = this.checks.then(async () => {
          if (!this.has(id) || this.mutating.has(id)) throw new Error(removing());
          // A confirmation of this account within the minute gave the same answer: no second launch.
          const service = this.services.get(id);
          const fresh = service?.lastProbe;
          if (fresh && Date.now() - fresh.at < 60_000 && fresh.result.models.length) return fresh.result as T;
          const result = await work(this.environment(id));
          // And this probe counts as the account's confirmation.
          service?.observe?.(result);
          this.checked.set(id, Date.now());
          return result;
        });
        this.checks = run.catch(() => undefined);
        return await run;
      } finally {
        release();
        if (this.probing.get(id) === probe) this.probing.delete(id);
      }
    })();
    this.probing.set(id, probe);
    return probe;
  }
  /** Every check this registry makes runs after the one before it: never two runtimes at once from here. */
  private checks: Promise<unknown> = Promise.resolve();
  private confirm(id: string) {
    const run = this.checks.then(() => this.service(id).refresh()).then((status) => {
      this.checked.set(id, Date.now());
      return status;
    });
    this.checks = run.catch(() => undefined);
    return run;
  }
  /**
   * Each account's sign-in is confirmed before it is reported (Orchestra refuses one «signed out»),
   * then again past a minute, as Codex's; one account at a time, as the catalog probes them.
   */
  async list(refresh = false, wait = true): Promise<AntigravityAccount[]> {
    const listed: AntigravityAccount[] = [];
    const records = [...this.records];
    // Every account this listing will check is held from now until its own check ends.
    const due = new Map(records.filter((r) => {
      const at = this.checked.get(r.id);
      return r.enabled && !this.mutating.has(r.id) && (refresh || at === undefined || Date.now() - at > 60_000);
    }).map((r) => [r.id, this.hold(r.id)]));
    // Whatever ends the listing, every hold it took is let go (each once).
    try {
    for (const r of records) {
      // Removed while the listing ran: nothing to tell, nothing to check.
      if (!this.has(r.id)) { due.get(r.id)?.(); continue; }
      const view = { provider: "antigravity" as const, id: r.id, name: r.name, managed: true, enabled: r.enabled };
      if (!r.enabled) { listed.push({ ...view, state: "disabled" }); continue; }
      const release = due.get(r.id);
      if (release && !wait) {
        // Not waited for (Orchestra's list at the start): checked in the background, still held,
        // and told meanwhile by its saved sign-in, the file the check itself starts from.
        void this.confirm(r.id).catch(() => undefined).finally(release);
        // Its hold is the background check's now, let go when that check ends.
        due.delete(r.id);
        const saved = await signedIn(this.profile(r.id));
        listed.push({ ...view, state: saved ? "connected" : "signedOut" });
        continue;
      }
      const status = await (release ? this.confirm(r.id) : this.service(r.id).status()).catch(() => undefined).finally(() => release?.());
      const state = !status || status.state === "unavailable" ? "unavailable" as const : status.state === "connected" ? "connected" as const : "signedOut" as const;
      listed.push({ ...view, state, ...(status?.state === "connecting" ? { signingIn: true } : {}) });
    }
    } finally {
      for (const release of due.values()) release();
    }
    return listed;
  }
  async add(name: string): Promise<AntigravityAccount> {
    this.readable();
    if (this.records.length >= 20) throw new Error("Puoi avere al massimo 20 account Gemini.");
    const record = { id: `${PREFIX}${randomUUID()}`, name: name.trim(), enabled: true, revision: 0 };
    await mkdir(join(this.root, "accounts"), { recursive: true, mode: 0o700 });
    await mkdir(this.profile(record.id), { mode: 0o700 });
    this.records.push(record);
    try {
      await this.save();
    } catch (error) {
      // Not recorded: its new, empty folder goes too, so nothing is left without a record.
      this.records = this.records.filter((r) => r !== record);
      await rm(this.profile(record.id), { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    return { provider: "antigravity", id: record.id, name: record.name, managed: true, enabled: true, state: "signedOut" };
  }
  /** The first account again, for the setup card's sign-in after every account was removed. */
  async restoreFirst() {
    this.readable();
    if (this.has(DEFAULT_ANTIGRAVITY_ACCOUNT)) return;
    this.records.unshift({ id: DEFAULT_ANTIGRAVITY_ACCOUNT, name: "Gemini", enabled: true, revision: 0 });
    await this.save();
  }
  async update(id: string, patch: { name?: string; enabled?: boolean }) {
    this.assertIdle(id);
    const record = this.record(id);
    if (patch.name !== undefined) record.name = patch.name.trim();
    if (patch.enabled !== undefined && patch.enabled !== record.enabled) {
      record.enabled = patch.enabled;
      record.revision++;
    }
    await this.save();
    return (await this.list()).find((a) => a.id === id)!;
  }
  /**
   * Removes the account and deletes its own sign-in folder: refused while a chat or a sign-in uses
   * it, and for a folder Cadrega was given from outside, a link, or anything not under its root.
   */
  async remove(id: string) {
    this.assertIdle(id);
    const folder = this.profile(id);
    if (id === DEFAULT_ANTIGRAVITY_ACCOUNT && this.options.env?.CADREGA_ANTIGRAVITY_PROFILE_DIR)
      throw new Error(t("core.provider.gemini.externalDir"));
    this.mutating.add(id);
    try {
      const entry = await lstat(folder).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      if (entry) {
        if (!entry.isDirectory() || entry.isSymbolicLink())
          throw new Error(t("core.provider.gemini.notCadregaDir"));
        const expected = join(await realpath(this.root), folder.slice(this.root.length + 1));
        // This user's (POSIX: its uid; Windows: every stat says 0, ownership is the access list's).
        if (await realpath(folder) !== expected || !ownedByMe(entry))
          throw new Error(t("core.provider.gemini.notCadregaDir"));
      }
      const service = this.services.get(id);
      this.services.delete(id);
      this.logins.delete(id);
      this.checked.delete(id);
      // The first account's service is the server's own (the setup card, voice): never closed, or
      // it could not sign in again; it learns that its token is gone from its own refresh.
      if (service !== this.options.first) await service?.close();
      if (entry) await rm(folder, { recursive: true, force: true });
      this.records = this.records.filter((r) => r.id !== id);
      await this.save();
      if (id === DEFAULT_ANTIGRAVITY_ACCOUNT && this.options.first) {
        this.adopt(id, this.options.first);
        await this.options.first.refresh().catch(() => undefined);
      }
      return { removed: true };
    } finally {
      this.mutating.delete(id);
    }
  }
  async login(id: string): Promise<ProviderLogin> {
    return this.loginView(id, await this.loginAttempt(id));
  }
  async loginAttempt(id: string): Promise<AntigravityLogin> {
    const record = this.record(id);
    if (!record.enabled) throw new Error("Account Gemini disattivato. Riattivalo dalle impostazioni.");
    if (this.leases.get(id) || this.mutating.has(id))
      throw new Error("Account Gemini in uso. Termina le chat che lo usano prima di accedere di nuovo.");
    // Our own check of this account (the catalog's, a listing's) is waited for, briefly: a sign-in
    // right after «Add» does not fail on it.
    if (this.checking.get(id)) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([this.checks, new Promise((done) => { timer = setTimeout(done, 45_000); })]);
      clearTimeout(timer);
      if (this.checking.get(id)) throw new Error(checking());
      // Looked at again after the wait: a chat or a removal may have taken it meanwhile.
      const now = this.record(id);
      if (!now.enabled) throw new Error("Account Gemini disattivato. Riattivalo dalle impostazioni.");
      if (this.leases.get(id) || this.mutating.has(id))
        throw new Error("Account Gemini in uso. Termina le chat che lo usano prima di accedere di nuovo.");
    }
    this.mutating.add(id);
    try {
      await this.verifyHome(id);
      const view = await this.service(id).login();
      this.logins.set(id, view.id);
      return view;
    } finally {
      this.mutating.delete(id);
    }
  }
  async completeLogin(id: string, code: string): Promise<ProviderLogin> {
    const flow = this.logins.get(id);
    if (!flow) throw new Error("Antigravity sign-in is no longer current");
    const view = await this.service(id).completeLogin(flow, code);
    return this.loginView(id, view);
  }
  loginStatus(id: string): ProviderLogin | null {
    const flow = this.logins.get(id);
    if (!flow) return null;
    try { return this.loginView(id, this.service(id).loginStatus(flow)); } catch { return null; }
  }
  async cancelLogin(id: string): Promise<ProviderLogin | null> {
    const flow = this.logins.get(id);
    if (!flow) return null;
    return this.loginView(id, await this.service(id).cancelLogin(flow));
  }
  async logout(_id: string): Promise<never> {
    throw new Error("Per un account Gemini usa «Rimuovi»: elimina il suo accesso da Cadrega.");
  }
  private loginView(accountId: string, view: AntigravityLogin): ProviderLogin {
    if (this.logins.get(accountId) !== view.id) throw new Error("Antigravity sign-in is no longer current");
    const { id, ...login } = view;
    return { accountId, ...login, expiresAt: this.service(accountId).loginExpiresAt ?? Date.now() + 10 * 60_000 };
  }
  async close() {
    const others = [...this.services.entries()].filter(([, s]) => s !== this.options.first).map(([, s]) => s);
    this.services.clear();
    await Promise.allSettled(others.map((s) => s.close()));
  }
}
