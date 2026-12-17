import { removeManagedProfile } from "./managed-profile";
import { t } from "@cadrega/i18n";
import { person } from "../../shared/src/processes";
import { personEnvironment } from "../../shared/src/person-environment";
import { posixPermissions, restrictToUser } from "../../shared/src/platform-fs";
import { randomUUID, createHash } from "node:crypto";
import { createRequire } from "node:module";
import {
  mkdir,
  readFile,
  rename,
  writeFile,
  lstat,
  unlink,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { z } from "zod";
import type { AccountInfo, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { CLAUDE_SDK_PACKAGE, claudeSdk, ClaudeSdkUnavailableError, detectBundledClaudeSdk, detectUserClaudeSdk, isClaudeSdkAvailable } from "./claude-sdk";
import {
  DEFAULT_CLAUDE_ACCOUNT,
  claudeLoginUrl,
  type ClaudeAccount,
  type ProviderLogin,
  type UsageLimits,
} from "@cadrega/contracts";
import {
  claudeAccountIdentity,
  claudeEnvironment,
  type ClaudeLaunch,
} from "./claude-instance";
import { readClaudeUsage } from "./claude-usage";

const recordSchema = z.object({
  id: z.string().regex(/^claude:[0-9a-f-]{36}$/),
  name: z.string().trim().min(1).max(80),
  enabled: z.boolean(),
  kind: z.enum(["account", "apiKey"]),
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
type Profile = z.infer<typeof recordSchema>;
type AuthStatus = {
  loggedIn: boolean;
  authMethod?: string;
  email?: string | null;
  subscriptionType?: string | null;
};
export type ClaudeAuthClient = {
  initialize(): Promise<void>;
  authenticate(): Promise<{ manualUrl: string; automaticUrl?: string }>;
  wait(): Promise<AccountInfo>;
  callback(code: string, state: string): Promise<AccountInfo>;
  close(): Promise<void>;
};
type Dependencies = {
  auth(launch: ClaudeLaunch): ClaudeAuthClient | Promise<ClaudeAuthClient>;
  status(launch: ClaudeLaunch): Promise<AuthStatus>;
  logout(launch: ClaudeLaunch): Promise<void>;
  usage(
    env: NodeJS.ProcessEnv,
    timeoutMs: number,
  ): Promise<UsageLimits & { email?: string }>;
};
type Attempt = {
  view: ProviderLogin;
  client: ClaudeAuthClient;
  timer: ReturnType<typeof setTimeout>;
  state?: string;
  finishing?: Promise<void>;
  cancelled?: boolean;
};

function apiKeyValue(value: string) {
  const key = value.trim();
  if (!key || key.length > 4096 || /\s/.test(key))
    throw new Error(t("core.provider.claude.invalidKey"));
  return key;
}

/** Use the exact native CLI shipped alongside the pinned SDK, including packaged builds. */
function cliBinary() {
  if (process.env.CADREGA_CLAUDE_BINARY)
    return process.env.CADREGA_CLAUDE_BINARY;
  const sdk = detectBundledClaudeSdk() ?? detectUserClaudeSdk();
  if (!sdk) throw new ClaudeSdkUnavailableError();
  let pkg: string;
  try {
    const sdkRequire = createRequire(sdk.entry);
    pkg = sdkRequire.resolve(
      `${CLAUDE_SDK_PACKAGE}-${process.platform}-${process.arch}/package.json`,
    );
  } catch (error) {
    // No SDK beside this Core (an optional dependency): no CLI either.
    throw new ClaudeSdkUnavailableError(error);
  }
  return join(
    dirname(pkg),
    process.platform === "win32" ? "claude.exe" : "claude",
  );
}

function command(
  launch: ClaudeLaunch,
  args: string[],
): Promise<{ code: number; stdout: string }> {
  return new Promise((accept, reject) => {
    person.execFile(
      cliBinary(),
      args,
      {
        cwd: homedir(),
        env: claudeEnvironment(launch),
        timeout: 15_000,
        maxBuffer: 64 * 1024,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error && (typeof error.code !== "number" || error.killed))
          reject(new Error(t("core.provider.claude.cliMissing")));
        else accept({ code: error ? Number(error.code) : 0, stdout });
      },
    );
  });
}

async function authClient(launch: ClaudeLaunch): Promise<ClaudeAuthClient> {
  const { query } = await claudeSdk();
  const controller = new AbortController();
  const prompt = (async function* (): AsyncGenerator<SDKUserMessage> {
    await new Promise<void>((done) => {
      if (controller.signal.aborted) done();
      else
        controller.signal.addEventListener("abort", () => done(), {
          once: true,
        });
    });
  })();
  const q = query({
    prompt,
    options: {
      cwd: homedir(),
      env: claudeEnvironment(launch),
      abortController: controller,
      settingSources: [],
      persistSession: false,
    },
  });
  // Native OAuth controls verified with the pinned SDK. They do not send a
  // prompt, expose tokens, or open a browser. Guard the boundary on SDK upgrades.
  const native = q as unknown as {
    claudeAuthenticate?: (
      subscription: boolean,
    ) => Promise<{ manualUrl: string; automaticUrl?: string }>;
    claudeOAuthCallback?: (
      code: string,
      state: string,
    ) => Promise<{ account: AccountInfo }>;
    claudeOAuthWaitForCompletion?: () => Promise<{ account: AccountInfo }>;
  };
  return {
    async initialize() {
      await q.initializationResult();
      if (
        !native.claudeAuthenticate ||
        !native.claudeOAuthCallback ||
        !native.claudeOAuthWaitForCompletion
      )
        throw new Error(
          t("core.provider.claude.cliNoLogin"),
        );
    },
    authenticate: () => native.claudeAuthenticate!(true),
    wait: async () => (await native.claudeOAuthWaitForCompletion!()).account,
    callback: async (code, state) =>
      (await native.claudeOAuthCallback!(code, state)).account,
    async close() {
      controller.abort();
      await q.return?.(undefined).catch(() => {});
    },
  };
}

const defaults: Dependencies = {
  auth: authClient,
  async status(launch) {
    const read = await command(launch, ["auth", "status", "--json"]);
    const value = JSON.parse(read.stdout) as AuthStatus;
    if (typeof value.loggedIn !== "boolean" || ![0, 1].includes(read.code))
      throw new Error("Stato Claude non disponibile.");
    return value;
  },
  async logout(launch) {
    if ((await command(launch, ["auth", "logout"])).code !== 0)
      throw new Error("Disconnessione Claude non riuscita.");
  },
  usage: readClaudeUsage,
};

/** One registry per data directory. OAuth secrets remain entirely owned by Claude. */
export class ClaudeAccounts {
  private records: Profile[] = [];
  private secrets = new Map<string, string>();
  private statuses = new Map<string, { at: number; value: ClaudeAccount }>();
  /** The plan as the last usage read named it: `auth status` says "max" for Ultra too. */
  private plans = new Map<string, string>();
  private probing = new Map<string, Promise<ClaudeAccount>>();
  private attempts = new Map<string, Attempt>();
  private busy = new Map<string, number>();
  private mutating = new Set<string>();
  private loginStarting = false;
  private writes = Promise.resolve();
  private dependencies: Dependencies;
  onChange?: () => void;
  /**
   * A sign-in's end, told once per attempt at the moment this service learns it (the core clears
   * what the account needed on «completed», docs/notch.md): whoever reads the status, or not.
   */
  loginEnded?: (accountId: string, status: ProviderLogin["status"]) => void;
  constructor(
    readonly root: string,
    dependencies: Partial<Dependencies> = {},
  ) {
    this.dependencies = { ...defaults, ...dependencies };
  }
  async init() {
    try {
      this.records = registrySchema.parse(
        JSON.parse(await readFile(join(this.root, "accounts.json"), "utf8")),
      ).accounts;
      for (const r of this.records) {
        if (r.kind !== "apiKey") continue;
        const file = join(this.home(r.id), "api-key");
        const entry = await lstat(file).catch(() => null);
        if (entry && (!entry.isFile() || entry.isSymbolicLink()))
          throw new Error(t("core.provider.claude.storage"));
        if (entry)
          this.secrets.set(r.id, apiKeyValue(await readFile(file, "utf8")));
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  private home(id: string) {
    return join(this.root, id.slice(7));
  }
  private async writePrivate(file: string, body: string) {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = join(dirname(file), `${randomUUID()}.tmp`);
    try {
      await writeFile(tmp, body, { mode: 0o600, flag: "wx" });
      await rename(tmp, file);
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }
  private async save() {
    const body = JSON.stringify({ version: 1, accounts: this.records });
    const write = this.writes.then(() =>
      this.writePrivate(join(this.root, "accounts.json"), body),
    );
    this.writes = write.catch(() => {});
    await write;
    this.onChange?.();
  }
  private record(id: string) {
    const r = this.records.find((r) => r.id === id);
    if (!r)
      throw new Error(
        "Account Claude non disponibile. Seleziona un account dalle impostazioni.",
      );
    return r;
  }
  private publicAccount(r: Profile): ClaudeAccount {
    return {
      id: r.id,
      provider: "claude",
      name: r.name,
      kind: r.kind,
      enabled: r.enabled,
      managed: true,
      state: !r.enabled
        ? "disabled"
        : r.kind === "apiKey" && this.secrets.has(r.id)
          ? "connected"
          : "signedOut",
      ...(r.kind === "apiKey" ? { authType: "api_key" } : {}),
    };
  }
  private managedLaunch(r: Profile): ClaudeLaunch {
    return {
      instanceId: r.id,
      key: `${r.id}:${r.revision}`,
      home: this.home(r.id),
      kind: r.kind,
      ...(r.identity ? { identity: r.identity } : {}),
      ...(r.kind === "apiKey" && this.secrets.has(r.id)
        ? { apiKey: this.secrets.get(r.id) }
        : {}),
    };
  }
  resolve(id = DEFAULT_CLAUDE_ACCOUNT): ClaudeLaunch {
    if (id === DEFAULT_CLAUDE_ACCOUNT) return { instanceId: id, key: id };
    const r = this.record(id);
    if (!r.enabled)
      throw new Error(
        "Account Claude disabilitato. Riabilitalo dalle impostazioni.",
      );
    return this.managedLaunch(r);
  }
  acquire(id = DEFAULT_CLAUDE_ACCOUNT) {
    if (
      this.mutating.has(id) ||
      this.attempts.get(id)?.view.status === "pending"
    )
      throw new Error("Accesso Claude in corso. Attendi il completamento.");
    const launch = this.resolve(id);
    if (launch.kind === "apiKey" && !launch.apiKey)
      throw new Error("Aggiungi una chiave API a questo profilo Claude.");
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
    if (id === DEFAULT_CLAUDE_ACCOUNT)
      throw new Error(
        t("core.provider.claude.systemLogin"),
      );
    this.record(id);
    if (this.busy.get(id) || this.mutating.has(id))
      throw new Error(
        t("core.provider.accountBusy"),
      );
  }
  async verifyHome(launch: ClaudeLaunch) {
    if (!launch.home) return;
    const current = this.managedLaunch(this.record(launch.instanceId));
    if (current.key !== launch.key || current.home !== launch.home)
      throw new Error(
        t("core.provider.claude.profileChanged"),
      );
    const entry = await lstat(launch.home).catch(() => null);
    if (!entry?.isDirectory() || entry.isSymbolicLink())
      throw new Error(t("core.provider.accountDir"));
  }
  async add(
    name: string,
    kind: "account" | "apiKey" = "account",
    apiKey?: string,
  ) {
    if (this.records.length >= 20)
      throw new Error("Puoi configurare fino a 20 account Claude.");
    if (kind === "account" && apiKey !== undefined)
      throw new Error("Scegli un profilo con chiave API.");
    const secret =
      kind === "apiKey" && apiKey !== undefined
        ? apiKeyValue(apiKey)
        : undefined;
    const r = recordSchema.parse({
      id: `claude:${randomUUID()}`,
      name,
      kind,
      enabled: true,
      revision: 0,
    });
    this.records.push(r);
    this.mutating.add(r.id);
    try {
      await mkdir(this.home(r.id), { recursive: true, mode: 0o700 });
      // Windows: the mode is not the folder's, its access list is (the key, Claude's sign-in).
      if (!posixPermissions())
        await restrictToUser(this.home(r.id), { folder: true });
      if (secret) {
        await this.writePrivate(join(this.home(r.id), "api-key"), secret);
        this.secrets.set(r.id, secret);
      }
      await this.save();
    } catch (error) {
      this.records = this.records.filter((p) => p !== r);
      this.secrets.delete(r.id);
      await unlink(join(this.home(r.id), "api-key")).catch(() => {});
      throw error;
    } finally {
      this.mutating.delete(r.id);
    }
    return this.publicAccount(r);
  }
  async update(
    id: string,
    patch: { name?: string; enabled?: boolean; apiKey?: string },
  ) {
    this.assertMutable(id);
    if (this.attempts.get(id)?.view.status === "pending")
      throw new Error(t("core.provider.cancelLoginFirst"));
    const r = this.record(id),
      previous = { ...r },
      previousSecret = this.secrets.get(id);
    if (patch.apiKey !== undefined && r.kind !== "apiKey")
      throw new Error(t("core.provider.claude.accountLogin"));
    const secret =
      patch.apiKey === undefined ? undefined : apiKeyValue(patch.apiKey);
    const next = recordSchema.parse({
      ...r,
      name: patch.name ?? r.name,
      enabled: patch.enabled ?? r.enabled,
      revision: r.revision + (secret === undefined ? 0 : 1),
    });
    this.mutating.add(id);
    try {
      await this.verifyHome(this.managedLaunch(r));
      if (secret !== undefined) {
        await this.writePrivate(join(this.home(id), "api-key"), secret);
        this.secrets.set(id, secret);
      }
      Object.assign(r, next);
      await this.save();
    } catch (error) {
      Object.assign(r, previous);
      if (secret !== undefined) {
        if (previousSecret) {
          this.secrets.set(id, previousSecret);
          await this.writePrivate(
            join(this.home(id), "api-key"),
            previousSecret,
          );
        } else {
          this.secrets.delete(id);
          await unlink(join(this.home(id), "api-key")).catch(() => {});
        }
      }
      throw error;
    } finally {
      this.mutating.delete(id);
    }
    this.statuses.delete(id);
    return this.publicAccount(r);
  }
  async list(refresh = false): Promise<ClaudeAccount[]> {
    const entries: ClaudeAccount[] = [
      {
        id: DEFAULT_CLAUDE_ACCOUNT,
        provider: "claude",
        kind: "account",
        name: "Claude",
        enabled: true,
        managed: false,
        state: "signedOut",
      },
      ...this.records.map((r) => this.publicAccount(r)),
    ];
    if (this.dependencies.status === defaults.status && !process.env.CADREGA_CLAUDE_BINARY && !isClaudeSdkAvailable())
      return entries.map(entry => entry.enabled ? { ...entry, state: "unavailable" as const } : entry);
    const probe = async (entry: ClaudeAccount): Promise<ClaudeAccount> => {
      if (
        !entry.enabled ||
        entry.kind === "apiKey" ||
        this.attempts.get(entry.id)?.view.status === "pending"
      )
        return entry;
      const cached = this.statuses.get(entry.id);
      if (cached && !refresh && Date.now() - cached.at < 60_000)
        return { ...cached.value, name: entry.name };
      const existing = this.probing.get(entry.id);
      if (existing) return existing;
      const work = (async () => {
        let lease: ReturnType<ClaudeAccounts["acquire"]> | undefined;
        try {
          lease = this.acquire(entry.id);
          await this.verifyHome(lease.launch);
          const status = await this.dependencies.status(lease.launch);
          const identity = claudeAccountIdentity({
            email: status.email ?? undefined,
          });
          if (
            entry.managed &&
            status.loggedIn &&
            (!lease.launch.identity || identity !== lease.launch.identity)
          )
            return { ...entry, state: "unavailable" as const };
          const value: ClaudeAccount = {
            ...entry,
            state: status.loggedIn ? "connected" : "signedOut",
            ...(status.authMethod ? { authType: status.authMethod } : {}),
            ...(status.email ? { email: status.email } : {}),
            ...(status.subscriptionType
              ? { plan: this.plans.get(entry.id) ?? status.subscriptionType }
              : {}),
          };
          this.statuses.set(entry.id, { at: Date.now(), value });
          return value;
        } catch {
          return { ...entry, state: "unavailable" as const };
        } finally {
          lease?.release();
        }
      })();
      this.probing.set(entry.id, work);
      try {
        return await work;
      } finally {
        this.probing.delete(entry.id);
      }
    };
    const result: ClaudeAccount[] = [];
    for (let i = 0; i < entries.length; i += 2)
      result.push(...(await Promise.all(entries.slice(i, i + 2).map(probe))));
    return result;
  }
  homes(): Array<{
    instanceId: string;
    name: string;
    enabled: boolean;
    home: string;
  }> {
    return [
      {
        instanceId: DEFAULT_CLAUDE_ACCOUNT,
        name: "Claude",
        enabled: true,
        home: resolve(
          personEnvironment().CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude"),
        ),
      },
      ...this.records.map((r) => ({
        instanceId: r.id,
        name: r.name,
        enabled: r.enabled,
        home: this.home(r.id),
      })),
    ];
  }
  async readUsage(
    id: string,
    timeoutMs = 20_000,
  ): Promise<{ limits: UsageLimits; identity?: string }> {
    const lease = this.acquire(id);
    try {
      await this.verifyHome(lease.launch);
      if (lease.launch.kind === "apiKey")
        return {
          limits: {
            checkedAt: Date.now(),
            source: "probe",
            windows: [],
            unavailable: {
              reason: "unsupported",
              message:
                "Le chiavi API non hanno finestre di abbonamento Claude.",
            },
          },
          identity: createHash("sha256")
            .update(`api:${lease.launch.apiKey}`)
            .digest("hex"),
        };
      const { email, ...limits } = await this.dependencies.usage(
        claudeEnvironment(lease.launch),
        timeoutMs,
      );
      if (limits.plan) this.plans.set(id, limits.plan);
      const identity = claudeAccountIdentity({ email });
      if (
        lease.launch.home &&
        (!lease.launch.identity || identity !== lease.launch.identity)
      )
        throw new Error("Questo profilo Claude usa un altro account.");
      return { limits, ...(identity ? { identity } : {}) };
    } finally {
      lease.release();
    }
  }
  loginStatus(id: string): ProviderLogin | null {
    const view = this.attempts.get(id)?.view;
    return view ? { ...view } : null;
  }
  async login(id: string): Promise<ProviderLogin> {
    this.assertMutable(id);
    if (this.record(id).kind !== "account")
      throw new Error(
        "Aggiungi una chiave API a questo profilo dalle impostazioni.",
      );
    if (
      this.loginStarting ||
      [...this.attempts.values()].some((a) => a.view.status === "pending")
    )
      throw new Error(t("core.provider.loginInProgress"));
    this.loginStarting = true;
    this.mutating.add(id);
    let client: ClaudeAuthClient | undefined;
    let startupTimer: ReturnType<typeof setTimeout> | undefined;
    // This attempt, captured where it begins: whatever ends it (`finish`, its timer, the CLI's
    // answers) is handed this object, never the account's current attempt looked up later.
    let attempt: Attempt | undefined;
    try {
      const launch = this.resolve(id);
      await this.verifyHome(launch);
      client = await this.dependencies.auth(launch);
      const begun: Attempt = (attempt = {
        client,
        view: {
          accountId: id,
          status: "pending",
          requiresCode: true,
          expiresAt: Date.now() + 5 * 60_000,
        },
        timer: setTimeout(() => void this.finish(id, begun, "failed"), 5 * 60_000),
      });
      begun.timer.unref();
      this.attempts.set(id, begun);
      const activeClient = client;
      const urls = await Promise.race([
        (async () => {
          await activeClient.initialize();
          if (
            begun.cancelled ||
            begun.finishing ||
            begun.view.status !== "pending"
          )
            throw new Error("Accesso Claude terminato.");
          return activeClient.authenticate();
        })(),
        new Promise<never>((_, reject) => {
          startupTimer = setTimeout(
            () => reject(new Error(t("core.provider.claude.loginTimedOut"))),
            20_000,
          );
          startupTimer.unref();
        }),
      ]);
      if (begun.view.status !== "pending" || begun.cancelled)
        return { ...begun.view };
      const manualUrl = claudeLoginUrl(urls.manualUrl);
      const automaticUrl = urls.automaticUrl
        ? claudeLoginUrl(urls.automaticUrl)
        : undefined;
      begun.state = new URL(manualUrl).searchParams.get("state") ?? undefined;
      if (!begun.state) throw new Error("Stato OAuth Claude mancante.");
      begun.view.authUrl = automaticUrl ?? manualUrl;
      void client.wait().then(
        (account) => this.finish(id, begun, "completed", account),
        () => this.finish(id, begun, "failed"),
      );
      return { ...begun.view };
    } catch {
      await this.finish(id, attempt, "failed");
      await client?.close();
      throw new Error(
        t("core.provider.claude.loginFailed"),
      );
    } finally {
      clearTimeout(startupTimer);
      this.loginStarting = false;
      if (!attempt?.finishing) this.mutating.delete(id);
    }
  }
  async completeLogin(id: string, code: string) {
    const attempt = this.attempts.get(id);
    if (
      !attempt ||
      attempt.finishing ||
      attempt.view.status !== "pending" ||
      !attempt.state
    )
      throw new Error("Nessun accesso Claude in corso.");
    const parts = code.trim().split("#");
    if (
      parts.length !== 2 ||
      !/^[A-Za-z0-9._~-]+$/.test(parts[0]!) ||
      parts[1] !== attempt.state
    )
      throw new Error(t("core.provider.claude.copyCode"));
    try {
      const account = await attempt.client.callback(parts[0]!, parts[1]!);
      // This attempt's answer, after a wait: it ends this attempt only (`finish` checks it is still
      // the one), never a sign-in begun since on the same account.
      await this.finish(id, attempt, "completed", account);
    } catch {
      await this.finish(id, attempt, "failed");
      throw new Error(
        "Accesso Claude non riuscito. Avvia un nuovo accesso dalle impostazioni.",
      );
    }
    return { ...attempt.view };
  }
  /**
   * Ends `attempt`, the one it is handed. One replaced since (a new sign-in on the account), or
   * already ended, is left as it is: an answer that comes late ends nothing else.
   */
  private async finish(
    id: string,
    attempt: Attempt | undefined,
    status: ProviderLogin["status"],
    account?: AccountInfo,
  ) {
    if (!attempt || this.attempts.get(id) !== attempt || attempt.view.status !== "pending") return;
    if (attempt.finishing) return attempt.finishing;
    this.mutating.add(id);
    attempt.finishing = Promise.resolve().then(async () => {
      clearTimeout(attempt.timer);
      this.statuses.delete(id);
      const r = this.record(id);
      // The first end learned decides the attempt (`cancelLogin` waits for one already learned).
      if (status === "completed") {
        // Before discarding a sign-in for lack of an email, ask the CLI's own
        // stored login: logging out here would erase a valid account.
        const email =
          account?.email ??
          (await this.dependencies
            .status(this.resolve(id))
            .then((s) => (s.loggedIn ? s.email : undefined), () => undefined));
        const identity = claudeAccountIdentity({ email: email ?? undefined });
        if (!identity || (r.identity && identity !== r.identity)) {
          status = "failed";
          await this.dependencies.logout(this.resolve(id)).catch(() => {});
        } else r.identity = identity;
      }
      r.revision++;
      try {
        await this.save();
      } catch {
        status = "failed";
      }
      await attempt.client.close().catch(() => {});
      attempt.view = {
        accountId: id,
        status,
        expiresAt: attempt.view.expiresAt,
      };
      attempt.state = undefined;
      this.mutating.delete(id);
      try {
        this.loginEnded?.(id, status);
      } catch {
        // The listener's own trouble is not the sign-in's.
      }
      this.onChange?.();
    });
    return attempt.finishing;
  }
  async cancelLogin(id: string) {
    const attempt = this.attempts.get(id);
    if (attempt?.finishing) await attempt.finishing;
    else if (attempt?.view.status === "pending") {
      attempt.cancelled = true;
      await this.finish(id, attempt, "cancelled");
    }
    // The attempt this cancel was for, as it ended: not one begun since.
    return attempt ? { ...attempt.view } : null;
  }
  async remove(id: string) {
    const attempt = this.attempts.get(id);
    if (attempt?.view.status === "pending") await this.cancelLogin(id);
    await this.probing.get(id);
    this.assertMutable(id);
    if (this.attempts.get(id) !== attempt) throw new Error(t("core.provider.loginInProgress"));
    this.mutating.add(id);
    try {
      await removeManagedProfile(this.root, id.slice(7));
      this.records = this.records.filter(record => record.id !== id);
      this.attempts.delete(id);
      this.statuses.delete(id);
      this.busy.delete(id);
      this.secrets.delete(id);
      this.plans.delete(id);
      await this.save();
      return { removed: true };
    } finally {
      this.mutating.delete(id);
    }
  }
  async logout(id: string) {
    this.assertMutable(id);
    if (this.attempts.get(id)?.view.status === "pending")
      throw new Error(t("core.provider.cancelLoginFirst"));
    this.mutating.add(id);
    try {
      const launch = this.managedLaunch(this.record(id));
      await this.verifyHome(launch);
      if (launch.kind === "apiKey") {
        await unlink(join(this.home(id), "api-key")).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
          },
        );
        this.secrets.delete(id);
      } else await this.dependencies.logout(launch);
      this.record(id).revision++;
      this.statuses.delete(id);
      await this.save();
      return { signedOut: true };
    } catch {
      throw new Error(
        "Disconnessione Claude non riuscita. Riprova dalle impostazioni.",
      );
    } finally {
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
