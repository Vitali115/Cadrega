import { removeManagedProfile } from "./managed-profile";
import { codexBinary } from "./provider-binary";
import { t } from "@cadrega/i18n";
import { personEnvironment } from "../../shared/src/person-environment";
import { posixPermissions, restrictToUser } from "../../shared/src/platform-fs";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile, lstat } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { z } from "zod";
import {
  DEFAULT_CODEX_ACCOUNT,
  codexLoginUrl,
  type CodexAccount,
  type CodexLogin,
} from "@cadrega/contracts";
import { JsonRpcProcess } from "./json-rpc";
import { codexLimits, type CodexRateLimitsRead } from "./usage";
import type { UsageLimits } from "@cadrega/contracts";
import {
  accountIdentity,
  codexArgs,
  codexEnvironment,
  type CodexAccountRead,
  type CodexLaunch,
} from "./codex-instance";

const recordSchema = z.object({
  id: z.string().regex(/^codex:[0-9a-f-]{36}$/),
  name: z.string().trim().min(1).max(80),
  enabled: z.boolean(),
  storage: z.enum(["keyring", "file"]),
  revision: z.number().int().nonnegative(),
  identity: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
const registrySchema = z.object({
  version: z.literal(1),
  accounts: z
    .array(recordSchema)
    .max(20)
    .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length),
});
type Record = z.infer<typeof recordSchema>;
type Rpc = Pick<
  JsonRpcProcess,
  "request" | "send" | "dispose" | "onMessage" | "onExit"
>;
type Attempt = {
  view: CodexLogin;
  loginId?: string;
  rpc: Rpc;
  timer: ReturnType<typeof setTimeout>;
  finishing?: Promise<void>;
  /** A cancel is on its way: an end it causes (the CLI's own «login failed») is the cancel. */
  cancelling?: boolean;
};
const publicAccount = (r: Record): CodexAccount => ({
  id: r.id,
  name: r.name,
  enabled: r.enabled,
  managed: true,
  storage: r.storage,
  state: r.enabled ? "signedOut" : "disabled",
});

/** One registry per Cadrega data directory. Codex alone owns the credentials. */
export class CodexAccounts {
  private records: Record[] = [];
  private statuses = new Map<string, { at: number; key: string; value: CodexAccount }>();
  private probing = new Map<string, { status: Promise<CodexAccount>; done: Promise<CodexAccount> }>();
  /** The catalog can use this short-lived, authenticated process while the lease is held. */
  catalogProbe?: {
    cwd: string;
    needed(): boolean;
    has(key: string): boolean;
    read(launch: CodexLaunch, rpc: Pick<Rpc, "request">, status: CodexAccountRead): Promise<void>;
  };
  private attempts = new Map<string, Attempt>();
  private busy = new Map<string, number>();
  private mutating = new Set<string>();
  private loginStarting = false;
  private writes = Promise.resolve();
  onChange?: () => void;
  /**
   * A sign-in's end, told once per attempt at the moment this service learns it (the core clears
   * what the account needed on «completed», docs/notch.md): whoever reads the status, or not.
   */
  loginEnded?: (accountId: string, status: CodexLogin["status"]) => void;
  constructor(
    readonly root: string,
    private makeRpc: (launch: CodexLaunch, cwd?: string) => Rpc = (launch, cwd) =>
      new JsonRpcProcess(
        codexBinary(),
        ["app-server", ...codexArgs(launch)],
        cwd ?? launch.home ?? homedir(),
        codexEnvironment(launch),
      ),
  ) {}
  async init() {
    try {
      this.records = registrySchema.parse(
        JSON.parse(await readFile(join(this.root, "accounts.json"), "utf8")),
      ).accounts;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  private async save() {
    const body = JSON.stringify({ version: 1, accounts: this.records });
    const write = this.writes.then(async () => {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      const tmp = join(this.root, `${randomUUID()}.tmp`);
      await writeFile(tmp, body, { mode: 0o600, flag: "wx" });
      await rename(tmp, join(this.root, "accounts.json"));
    });
    this.writes = write.catch(() => {});
    await write;
    this.onChange?.();
  }
  private record(id: string) {
    const record = this.records.find((r) => r.id === id);
    if (!record)
      throw new Error(
        "Account Codex non disponibile. Seleziona un account dalle impostazioni.",
      );
    return record;
  }
  resolve(id = DEFAULT_CODEX_ACCOUNT): CodexLaunch {
    if (id === DEFAULT_CODEX_ACCOUNT) return { instanceId: id, key: id };
    const r = this.record(id);
    if (!r.enabled)
      throw new Error(
        "Account Codex disabilitato. Riabilitalo dalle impostazioni.",
      );
    return {
      instanceId: id,
      key: `${id}:${r.revision}`,
      home: join(this.root, id.slice(6)),
      storage: r.storage,
      identity: r.identity,
    };
  }
  /** Pins the profile until the operation (or retained provider session) closes. */
  acquire(id = DEFAULT_CODEX_ACCOUNT) {
    if (
      this.mutating.has(id) ||
      this.attempts.get(id)?.view.status === "pending"
    )
      throw new Error("Accesso Codex in corso. Attendi il completamento.");
    const launch = this.resolve(id);
    this.busy.set(id, (this.busy.get(id) ?? 0) + 1);
    let released = false;
    return {
      launch,
      release: () => {
        if (!released) {
          released = true;
          this.busy.set(id, Math.max(0, (this.busy.get(id) ?? 1) - 1));
        }
      },
    };
  }
  private assertMutable(id: string) {
    if (id === DEFAULT_CODEX_ACCOUNT)
      throw new Error(
        t("core.provider.codex.systemLogin"),
      );
    this.record(id);
    if (this.busy.get(id) || this.mutating.has(id))
      throw new Error(
        t("core.provider.accountBusy"),
      );
  }
  async verifyHome(launch: CodexLaunch) {
    if (!launch.home) return;
    const entry = await lstat(launch.home).catch(() => null);
    if (!entry?.isDirectory() || entry.isSymbolicLink())
      throw new Error(t("core.provider.accountDir"));
  }
  async add(
    name: string,
    storage: "keyring" | "file" = process.platform === "darwin"
      ? "keyring"
      : "file",
  ) {
    if (this.records.length >= 20)
      throw new Error("Puoi configurare fino a 20 account Codex.");
    const r = recordSchema.parse({
      id: `codex:${randomUUID()}`,
      name,
      enabled: true,
      storage,
      revision: 0,
    });
    this.records.push(r);
    this.mutating.add(r.id);
    try {
      await mkdir(join(this.root, r.id.slice(6)), {
        recursive: true,
        mode: 0o700,
      });
      // Windows: the mode is not the folder's, its access list is (its sign-in is a file there).
      if (!posixPermissions())
        await restrictToUser(join(this.root, r.id.slice(6)), { folder: true });
      await this.save();
    } catch (e) {
      this.records = this.records.filter((v) => v !== r);
      throw e;
    } finally {
      this.mutating.delete(r.id);
    }
    return publicAccount(r);
  }
  /**
   * A background catalog probe started by list() holds a short lease on the account; wait for it
   * to finish before mutating so rename/toggle/login/logout right after list() never hits "Account in uso".
   */
  private async waitForProbe(id: string) {
    if (id === DEFAULT_CODEX_ACCOUNT) return;
    const probe = this.probing.get(this.resolve(id).key);
    if (probe) await probe.done.catch(() => {});
  }
  async update(id: string, patch: { name?: string; enabled?: boolean }) {
    await this.waitForProbe(id);
    this.assertMutable(id);
    if (this.attempts.get(id)?.view.status === "pending")
      throw new Error(t("core.provider.cancelLoginFirst"));
    const r = this.record(id),
      previous = { ...r };
    const next = recordSchema.parse({ ...r, ...patch });
    this.mutating.add(id);
    Object.assign(r, next);
    try {
      await this.save();
    } catch (e) {
      Object.assign(r, previous);
      throw e;
    } finally {
      this.mutating.delete(id);
    }
    this.statuses.delete(id);
    return publicAccount(r);
  }
  private async initialize(rpc: Rpc) {
    await rpc.request("initialize", {
      clientInfo: { name: "cadrega_accounts", version: "0.1.0" },
    });
    rpc.send({ method: "initialized" });
  }
  async list(refresh = false, waitForModels = false): Promise<CodexAccount[]> {
    const entries: CodexAccount[] = [
      {
        id: DEFAULT_CODEX_ACCOUNT,
        name: "Codex",
        enabled: true,
        managed: false,
        state: "signedOut",
      },
      ...this.records.map(publicAccount),
    ];
    // Bound app-server probes; no background polling when Settings is closed.
    const read = async (
      entry: CodexAccount,
      lease: ReturnType<CodexAccounts["acquire"]>,
      connected: (account: CodexAccount) => void,
    ): Promise<CodexAccount> => {
      let rpc: Rpc | undefined;
      try {
        await this.verifyHome(lease.launch);
        const catalog = this.catalogProbe?.needed() ? this.catalogProbe : undefined;
        rpc = this.makeRpc(lease.launch, catalog?.cwd);
        await this.initialize(rpc);
        const status = await rpc.request<CodexAccountRead>("account/read", {
          refreshToken: false,
        });
        const { account } = status;
        if (
          entry.managed &&
          account &&
          (!lease.launch.identity ||
            accountIdentity(status) !== lease.launch.identity)
        )
          return { ...entry, state: "unavailable" };
        const value: CodexAccount = {
          ...entry,
          state: account ? "connected" : "signedOut",
          ...(account
            ? {
                authType: account.type,
                ...(typeof account.email === "string"
                  ? { email: account.email }
                  : {}),
                ...(typeof account.planType === "string"
                  ? { plan: account.planType }
                  : {}),
              }
            : {}),
        };
        this.statuses.set(entry.id, { at: Date.now(), key: lease.launch.key, value });
        if (account && catalog) {
          // Settings and Orchestra need only the account. The process stays
          // pinned, and counts against the two slots, until model discovery ends.
          connected(value);
          await catalog.read(lease.launch, rpc, status);
        }
        return value;
      } finally {
        try { await rpc?.dispose(); } finally { lease.release(); }
      }
    };
    const probe = async (entry: CodexAccount): Promise<CodexAccount> => {
      if (!entry.enabled || this.attempts.get(entry.id)?.view.status === "pending") return entry;
      const cached = this.statuses.get(entry.id);
      if (cached && !refresh && Date.now() - cached.at < 60_000) {
        const pending = this.probing.get(cached.key);
        if (pending && waitForModels) return { ...await pending.done };
        // A fresh account alone doesn't answer a catalog invalidated since.
        if (!waitForModels || cached.value.state !== "connected" || this.catalogProbe?.has(cached.key))
          return { ...cached.value, name: entry.name };
      }
      let lease: ReturnType<CodexAccounts["acquire"]>;
      try {
        lease = this.acquire(entry.id);
      } catch {
        return { ...entry, state: "unavailable" };
      }
      const key = lease.launch.key;
      let work = this.probing.get(key);
      while (!work && this.probing.size >= 2) {
        await Promise.race([...this.probing.values()].map(probe => probe.done));
        work = this.probing.get(key);
      }
      if (work) lease.release();
      else {
        this.statuses.delete(entry.id);
        let connected!: (account: CodexAccount) => void;
        const early = new Promise<CodexAccount>(resolve => { connected = resolve; });
        const done = read(entry, lease, connected)
          .catch(() => ({ ...entry, state: "unavailable" as const }))
          .finally(() => this.probing.delete(key));
        work = { status: Promise.race([early, done]), done };
        this.probing.set(key, work);
      }
      return { ...await (waitForModels ? work.done : work.status) };
    };
    const result: CodexAccount[] = [];
    for (let i = 0; i < entries.length; i += 2)
      result.push(...(await Promise.all(entries.slice(i, i + 2).map(probe))));
    return result;
  }
  /** Every configured instance and the folder its CLI writes sessions in:
   * the default one follows the environment's CODEX_HOME, like the CLI. */
  homes(): Array<{ instanceId: string; name: string; enabled: boolean; home: string }> {
    const cli = personEnvironment().CODEX_HOME?.trim() || join(homedir(), ".codex");
    return [
      { instanceId: DEFAULT_CODEX_ACCOUNT, name: "Codex", enabled: true, home: cli },
      ...this.records.map((r) => ({ instanceId: r.id, name: r.name, enabled: r.enabled, home: join(this.root, r.id.slice(6)) })),
    ];
  }
  /**
   * The account's subscription windows, from a short app-server of its own
   * profile: `account/read` for the identity, then `account/rateLimits/read`.
   * `identity` lets the caller count one account linked twice only once.
   */
  async readUsage(id: string, timeoutMs = 15_000): Promise<{ limits: UsageLimits; identity?: string }> {
    const now = Date.now();
    if (this.attempts.get(id)?.view.status === "pending")
      throw new Error("Accesso Codex in corso.");
    let rpc: Rpc | undefined,
      lease: ReturnType<CodexAccounts["acquire"]> | undefined;
    const timer = setTimeout(() => void rpc?.dispose(), timeoutMs);
    try {
      lease = this.acquire(id);
      await this.verifyHome(lease.launch);
      rpc = this.makeRpc(lease.launch);
      await this.initialize(rpc);
      const status = await rpc.request<CodexAccountRead>("account/read", { refreshToken: false });
      if (!status.account)
        return { limits: { checkedAt: now, source: "probe", windows: [], unavailable: { reason: "signedOut", message: "Signed out: sign in from Settings › Providers." } } };
      const identity = accountIdentity(status);
      if (lease.launch.identity && identity !== lease.launch.identity)
        return { limits: { checkedAt: now, source: "probe", windows: [], unavailable: { reason: "failed", message: "This profile is signed in to another account." } } };
      const read = await rpc.request<CodexRateLimitsRead>("account/rateLimits/read", undefined);
      const limits = codexLimits(read, Date.now());
      if (!limits.plan && typeof status.account.planType === "string") limits.plan = status.account.planType;
      return { limits, ...(identity ? { identity } : {}) };
    } finally {
      clearTimeout(timer);
      await rpc?.dispose();
      lease?.release();
    }
  }
  loginStatus(id: string): CodexLogin | null {
    const view = this.attempts.get(id)?.view;
    return view ? { ...view } : null;
  }
  async login(id: string): Promise<CodexLogin> {
    await this.waitForProbe(id);
    this.assertMutable(id);
    if (
      this.loginStarting ||
      [...this.attempts.values()].some((a) => a.view.status === "pending")
    )
      throw new Error(t("core.provider.loginInProgress"));
    this.loginStarting = true;
    this.mutating.add(id);
    let rpc: Rpc | undefined;
    // This attempt, captured where it begins: whatever ends it (`finish`, its timer, its CLI's
    // messages, a cancel) is handed this object, never the account's current attempt looked up later.
    let begun: Attempt | undefined;
    try {
      const launch = this.resolve(id);
      await this.verifyHome(launch);
      rpc = this.makeRpc(launch);
      const view: CodexLogin = {
        accountId: id,
        status: "pending",
        expiresAt: Date.now() + 5 * 60_000,
      };
      const attempt: Attempt = (begun = {
        view,
        rpc,
        timer: setTimeout(() => void this.cancel(id, attempt), 5 * 60_000),
      });
      attempt.timer.unref();
      this.attempts.set(id, attempt);
      rpc.onMessage = (m) => {
        if (
          m.method === "account/login/completed" &&
          (attempt.loginId === undefined ||
            m.params?.loginId === attempt.loginId)
        )
          void this.finish(id, attempt, m.params?.success ? "completed" : "failed");
      };
      rpc.onExit = () => {
        if (attempt.view.status === "pending") void this.finish(id, attempt, "failed");
      };
      await this.initialize(rpc);
      const result = await rpc.request<{ loginId: string; authUrl: string }>(
        "account/login/start",
        { type: "chatgpt" },
      );
      const authUrl = codexLoginUrl(result.authUrl);
      attempt.loginId = result.loginId;
      if (attempt.view.status === "pending") attempt.view.authUrl = authUrl;
      return { ...attempt.view };
    } catch {
      await this.finish(id, begun, "failed");
      await rpc?.dispose();
      throw new Error(
        t("core.provider.codex.loginFailed"),
      );
    } finally {
      this.loginStarting = false;
      if (!begun?.finishing) this.mutating.delete(id);
    }
  }
  /**
   * An attempt's end, decided by the first end learned. A completion that arrives while a cancel
   * is on its way is still this attempt's completion (Codex stored the login), told as such; any
   * other end then is the cancel's.
   */
  private async finish(id: string, attempt: Attempt | undefined, status: CodexLogin["status"]) {
    // Only the attempt it is handed, while it is still the account's: one replaced since (a new
    // sign-in), or already ended, is left as it is.
    if (!attempt || this.attempts.get(id) !== attempt || attempt.view.status !== "pending") return;
    if (attempt.finishing) return attempt.finishing;
    this.mutating.add(id);
    attempt.finishing = Promise.resolve().then(async () => {
      clearTimeout(attempt.timer);
      this.statuses.delete(id);
      const record = this.record(id);
      if (status === "completed") {
        try {
          const result = await attempt.rpc.request<CodexAccountRead>(
            "account/read",
            { refreshToken: false },
          );
          const identity = accountIdentity(result);
          if (!identity || (record.identity && record.identity !== identity)) {
            await attempt.rpc.request("account/logout", {});
            status = "failed";
          } else record.identity = identity;
        } catch {
          status = "failed";
        }
      }
      record.revision++;
      try {
        await this.save();
      } catch {
        status = "failed";
      }
      await attempt.rpc.dispose();
      if (status !== "completed" && attempt.cancelling) status = "cancelled";
      attempt.view = {
        accountId: id,
        status,
        expiresAt: attempt.view.expiresAt,
      };
      this.mutating.delete(id);
      try {
        this.loginEnded?.(id, status);
      } catch {
        // The listener's own trouble is not the sign-in's.
      }
    });
    return attempt.finishing;
  }
  cancelLogin(id: string) {
    return this.cancel(id, this.attempts.get(id));
  }
  /** Cancels `attempt`, the one it is handed: after the wait for Codex, never a sign-in begun since. */
  private async cancel(id: string, attempt: Attempt | undefined) {
    // An end already learned stands: its finishing is awaited, never turned into a cancel.
    if (attempt?.finishing) await attempt.finishing;
    else if (attempt?.view.status === "pending") {
      attempt.cancelling = true;
      if (attempt.loginId)
        await attempt.rpc
          .request("account/login/cancel", { loginId: attempt.loginId })
          .catch(() => {});
      await this.finish(id, attempt, "cancelled");
    }
    // The attempt this cancel was for, as it ended.
    return attempt ? { ...attempt.view } : null;
  }
  async remove(id: string) {
    const attempt = this.attempts.get(id);
    if (attempt?.view.status === "pending") await this.cancelLogin(id);
    await this.waitForProbe(id);
    this.assertMutable(id);
    if (this.attempts.get(id) !== attempt) throw new Error(t("core.provider.loginInProgress"));
    this.mutating.add(id);
    try {
      await removeManagedProfile(this.root, id.slice(6));
      this.records = this.records.filter(record => record.id !== id);
      this.attempts.delete(id);
      this.statuses.delete(id);
      this.busy.delete(id);
      await this.save();
      return { removed: true };
    } finally {
      this.mutating.delete(id);
    }
  }
  async logout(id: string) {
    await this.waitForProbe(id);
    this.assertMutable(id);
    if (this.attempts.get(id)?.view.status === "pending")
      throw new Error(t("core.provider.cancelLoginFirst"));
    this.mutating.add(id);
    let rpc: Rpc | undefined;
    try {
      const launch = this.resolve(id);
      await this.verifyHome(launch);
      rpc = this.makeRpc(launch);
      await this.initialize(rpc);
      await rpc.request("account/logout", {});
      this.record(id).revision++;
      this.statuses.delete(id);
      await this.save();
      return { signedOut: true };
    } catch {
      throw new Error(
        "Disconnessione non riuscita. Riprova dalle impostazioni.",
      );
    } finally {
      await rpc?.dispose();
      this.mutating.delete(id);
    }
  }
  async close() {
    await Promise.all(
      [...this.attempts.keys()].map((id) => this.cancelLogin(id)),
    );
    await this.writes;
  }
}
