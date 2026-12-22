import { codexBinary } from "./provider-binary";
import { t } from "@cadrega/i18n";
import { personEnvironment } from "../../shared/src/person-environment";
import type { AccountInfo } from "@anthropic-ai/claude-agent-sdk";
import { claudeSdk, ClaudeSdkUnavailableError } from "./claude-sdk";
import type { ModelCatalog, ModelDescriptor } from "@cadrega/contracts";
import { JsonRpcProcess } from "./json-rpc";
import { grokProcess, initializeGrok, grokModels } from "./grok-protocol";
import { metaHost, metaModels, metaControl } from "./meta-protocol";
import { CodexAccounts } from "./codex-accounts";
import type { ClaudeAccounts } from "./claude-accounts";
import { claudeEnvironment, verifyClaudeIdentity, type ClaudeLaunch } from "./claude-instance";
import { accountIdentity, codexArgs, codexEnvironment, verifyCodexIdentity, type CodexLaunch, type CodexAccountRead } from "./codex-instance";
import { readClaudeApiModels, filterClaudeApiModels } from "./claude-model-access";
import { DEFAULT_CODEX_ACCOUNT, DEFAULT_CLAUDE_ACCOUNT } from "@cadrega/contracts";
import { probeAntigravity } from "./antigravity-protocol";
import { DEFAULT_ANTIGRAVITY_ACCOUNT, type AntigravityAccounts } from "./antigravity-accounts";
import { probeOpencode } from "./opencode-models";
import { probeMistral, type MistralAccount } from "./mistral-protocol";

type CodexResult = {
  models: ModelDescriptor[];
  voice: boolean;
  account?: CodexAccountRead["account"];
};
const CATALOG_TTL = 300_000;

/** A new snapshot. Never change a catalog a reader already holds. */
function merged(value: ModelCatalog, part: ModelCatalog): ModelCatalog {
  return {
    ...value,
    models: [...value.models, ...part.models],
    errors: { ...value.errors, ...part.errors },
    accountErrors: { ...(value.accountErrors ?? {}), ...(part.accountErrors ?? {}) },
    ...(part.accounts ? { accounts: [...(value.accounts ?? []), ...part.accounts] } : {}),
    ...(part.permissionModes ? { permissionModes: { ...value.permissionModes, ...part.permissionModes } } : {}),
  };
}
export class Catalog {
  private cached?: { at: number; value: ModelCatalog };
  private pending?: Promise<ModelCatalog>;
  private refreshing = false;
  private revision = 0;
  private codexProbes = new Map<string, CodexResult | null>();
  constructor(
    private cwd: string,
    private demo = false,
    private accounts?: CodexAccounts,
    private claudeAccounts?: ClaudeAccounts,
    private env: NodeJS.ProcessEnv = personEnvironment(),
    private antigravityAccounts?: AntigravityAccounts,
  ) {
    // At boot Orchestra can ask for accounts before the first models.list.
    // Capture that same probe, once per profile revision, until the catalog consumes it.
    if (accounts) accounts.catalogProbe = {
      cwd,
      needed: () => !this.cached || Date.now() - this.cached.at >= CATALOG_TTL,
      has: key => this.codexProbes.has(key),
      read: async (launch, rpc, before) => {
        // A model error is not a failed sign-in, nor a reason to start another CLI.
        const result = await this.readCodexModels(rpc, before).catch(() => null);
        this.codexProbes.set(launch.key, result);
      },
    };
  }
  /** A provider finished after the initial snapshot. Windows read the updated cache. */
  onLate?: () => void;
  /**
   * Mistral Vibe's account as its last probe read it: plan, e-mail, allowance; never its key
   * (mistral-protocol.ts `mistralAccount`). Undefined until a probe signed in.
   */
  mistralAccount?: MistralAccount;
  /** Each Mistral Vibe probe's account, for whoever shows it (the usage panel, Settings). */
  onMistralAccount?: (account: MistralAccount | undefined) => void;
  /** The permission modes the last Mistral Vibe probe advertised. */
  private mistralModes?: ModelCatalog["permissionModes"];
  invalidate() { this.revision++; this.cached = undefined; this.codexProbes.clear(); }
  list(refresh = false): Promise<ModelCatalog> {
    if (this.pending && this.refreshing) return this.pending;
    if (refresh) this.invalidate();
    if (this.cached && Date.now() - this.cached.at < CATALOG_TTL) return Promise.resolve(this.cached.value);
    if (this.pending) return this.pending;
    this.refreshing = refresh;
    const revision = this.revision;
    return this.pending = this.load(refresh, revision).then(value => {
      this.pending = undefined;
      if (revision !== this.revision) return this.list(true);
      this.cached = { at: Date.now(), value };
      return value;
    }, error => { this.pending = undefined; throw error; });
  }
  private async load(refresh = false, revision = this.revision): Promise<ModelCatalog> {
    const value: ModelCatalog = { models: [], errors: {}, voice: false, accountErrors: {}, voiceAccounts: {} };
    const local = { provider: "demo" as const, model: "diagnostic", label: "Diagnostic stream", description: "Local streaming test", efforts: [], effort: "", fast: false, isDefault: true };
    if (process.env.CADREGA_CHECK_CORE === "1") {
      value.models.push(local);
      return value;
    }
    const codex = async () => {
      const accounts = this.accounts ? await this.accounts.list(refresh, true) : [{ id: DEFAULT_CODEX_ACCOUNT, name: "Codex", enabled: true, managed: false, state: "connected" as const }];
      if (revision !== this.revision) return;
      value.accounts = [...(value.accounts ?? []), ...accounts];
      const probe = async (account: typeof accounts[number]) => {
        if (!account.enabled) return;
        if (account.state !== "connected") {
          value.accountErrors![account.id] = account.state === "signedOut" ? t("core.provider.catalog.signIn") : t("core.provider.catalog.unavailable");
          return;
        }
        let lease: ReturnType<CodexAccounts["acquire"]> | undefined;
        try {
          lease = this.accounts?.acquire(account.id);
          if (lease) await this.accounts!.verifyHome(lease.launch);
          const shared = lease && this.codexProbes.get(lease.launch.key);
          if (lease) this.codexProbes.delete(lease.launch.key);
          const result = shared === undefined ? await this.codex(lease?.launch) : shared;
          if (!result) throw new Error("Codex catalog probe failed");
          if (result.account) Object.assign(account, {
            ...(result.account.planType ? { plan: result.account.planType } : {}),
            ...(result.account.email ? { email: result.account.email } : {}),
            authType: result.account.type,
          });
          value.models.push(...result.models.map(m => ({ ...m, ...(account.managed ? { providerInstanceId: account.id, accountName: account.name } : {}) })));
          value.voiceAccounts![account.id] = result.voice;
          if (account.id === DEFAULT_CODEX_ACCOUNT) value.voice = result.voice;
        } catch {
          const error = t("core.provider.catalog.codex");
          value.accountErrors![account.id] = error;
          if (!account.managed) value.errors.codex = error;
        } finally { lease?.release(); }
      };
      for (let i = 0; i < accounts.length; i += 2) await Promise.all(accounts.slice(i, i + 2).map(probe));
    };
    const claude = async () => {
      const accounts = this.claudeAccounts ? await this.claudeAccounts.list(refresh) : [{ id: DEFAULT_CLAUDE_ACCOUNT, name: "Claude", enabled: true, managed: false, state: "connected" as const }];
      if (this.claudeAccounts) value.accounts = [...(value.accounts ?? []), ...accounts];
      const probe = async (account: typeof accounts[number]) => {
        if (!account.enabled) return;
        if (account.state !== "connected") {
          value.accountErrors![account.id] = "Collega questo profilo Claude dalle impostazioni.";
          return;
        }
        let lease: ReturnType<ClaudeAccounts["acquire"]> | undefined;
        try {
          lease = this.claudeAccounts?.acquire(account.id);
          if (lease) await this.claudeAccounts!.verifyHome(lease.launch);
          const result = await this.claude(lease?.launch);
          Object.assign(account, {
            ...(result.account.subscriptionType ? { plan: result.account.subscriptionType } : {}),
            ...(result.account.email ? { email: result.account.email } : {}),
          });
          value.models.push(...result.models.map(m => ({ ...m, ...(account.managed ? { providerInstanceId: account.id, accountName: account.name } : {}) })));
        } catch (failure) {
          const error = failure instanceof ClaudeSdkUnavailableError
            ? failure.message
            : t("core.provider.catalog.claude");
          value.accountErrors![account.id] = error;
          if (!account.managed) value.errors.claude = error;
        } finally { lease?.release(); }
      };
      for (let i = 0; i < accounts.length; i += 2) await Promise.all(accounts.slice(i, i + 2).map(probe));
    };
    const antigravity = async (value: ModelCatalog) => {
      const registry = this.antigravityAccounts;
      if (!registry) {
        const result = await probeAntigravity(this.cwd, this.env);
        if (!result.models.length) throw new Error("Antigravity did not advertise any available models. Sign in or refresh its connection.");
        value.models.push(...result.models);
        value.permissionModes = { ...value.permissionModes, antigravity: result.permissionModes ?? [] };
        return;
      }
      // Each Gemini account with its own profile; the first keeps untagged models (`antigravity:default`,
      // what older chats carry), the others carry their id and name, as Codex's and Claude's.
      if (registry.unreadable) throw new Error("Gli account Gemini non sono leggibili da questa versione di Cadrega (accounts.json).");
      const entries = registry.entries();
      const seen: Array<{ id: string; name: string; enabled: boolean; connected: boolean }> = [];
      let failure: unknown;
      for (const entry of entries) {
        if (!entry.enabled) { seen.push({ ...entry, connected: false }); continue; }
        try {
          // Held as a check, in the registry's one queue; not run for an account never signed in.
          await registry.verifyHome(entry.id);
          const result = await registry.probe(entry.id, (env) => probeAntigravity(this.cwd, { ...this.env, ...env }));
          if (!result.models.length) throw new Error("Antigravity did not advertise any available models. Sign in or refresh its connection.");
          value.models.push(...result.models.map(m => entry.id === DEFAULT_ANTIGRAVITY_ACCOUNT ? m : { ...m, providerInstanceId: entry.id, accountName: entry.name }));
          value.permissionModes = { ...value.permissionModes, antigravity: result.permissionModes ?? [] };
          seen.push({ ...entry, connected: true });
        } catch (error) {
          failure ??= error;
          value.accountErrors![entry.id] = "Catalogo Gemini non disponibile per questo account. Accedi di nuovo o aggiorna la connessione.";
          seen.push({ ...entry, connected: false });
        }
      }
      // Every Gemini account is listed, the single first one too: its card offers «Remove».
      value.accounts = [...(value.accounts ?? []), ...seen.map(e => ({ provider: "antigravity" as const, id: e.id, name: e.name, managed: true, enabled: e.enabled, state: !e.enabled ? "disabled" as const : e.connected ? "connected" as const : "signedOut" as const }))];
      // The provider's own error only when no account answered (the setup card's case).
      if (failure && !seen.some(e => e.connected)) throw failure;
    };
    // Keep the account, voice and model-alias answers together. A slow optional
    // CLI needn't delay a usable catalog for windows that follow onLate.
    const providers = ["grok", "meta", "opencode", "mistral"] as const;
    type OptionalProvider = typeof providers[number] | "antigravity";
    const parts = new Map<OptionalProvider, ModelCatalog>();
    let published: ModelCatalog | undefined;
    let scheduled = false;
    let available!: () => void;
    const firstModel = new Promise<void>(resolve => { available = resolve; });
    const snapshot = () => {
      let next = value;
      for (const provider of providers) {
        const part = parts.get(provider);
        if (part) next = merged(next, part);
      }
      if (this.demo) next = { ...next, models: [...next.models, local] };
      const gemini = parts.get("antigravity");
      return gemini ? merged(next, gemini) : next;
    };
    const collect = async (provider: OptionalProvider) => {
      const part: ModelCatalog = { models: [], errors: {}, accountErrors: {} };
      try {
        if (provider === "antigravity") await antigravity(part);
        else part.models = await this[provider]();
        if (provider === "mistral" && this.mistralModes) part.permissionModes = this.mistralModes;
      } catch (error) {
        // Settings displays OpenCode's and Mistral Vibe's own words, without "Error:".
        part.errors[provider] = (provider === "opencode" || provider === "mistral") && error instanceof Error ? error.message : String(error);
      }
      parts.set(provider, part);
      if (part.models.length) available();
      if (!published || scheduled) return;
      scheduled = true;
      setImmediate(() => {
        scheduled = false;
        if (revision !== this.revision || !this.cached || this.cached.value !== published) return;
        this.cached.value = published = snapshot();
        this.onLate?.();
      });
    };
    void collect("antigravity");
    const others = Promise.all(providers.map(collect));
    const result = await Promise.allSettled([codex(), claude()]);
    if (result[0]!.status === "rejected") value.errors.codex = "Catalogo account Codex non disponibile.";
    if (result[1]!.status === "rejected") value.errors.claude = "Catalogo account Claude non disponibile.";
    if (!this.onLate) await others;
    else if (!value.models.length && !this.demo) await Promise.race([firstModel, others]);
    await new Promise((done) => setImmediate(done));
    published = snapshot();
    return published;
  }
  /**
   * Mistral Vibe: a probe session's models, thinking levels and approval modes, and the account
   * it signs in with (mistral-protocol.ts `probeMistral`). Not installed or signed out: its error alone.
   */
  private async mistral(): Promise<ModelDescriptor[]> {
    this.mistralModes = undefined;
    let probe;
    try {
      probe = await probeMistral(this.cwd, this.env);
    } catch (error) {
      // Signed out or gone: the account read before is no longer the one Vibe has.
      this.mistralAccount = undefined;
      this.onMistralAccount?.(undefined);
      throw error;
    }
    this.mistralModes = { mistral: probe.permissionModes };
    this.mistralAccount = probe.account;
    this.onMistralAccount?.(probe.account);
    return probe.models;
  }
  /** OpenCode: the person's connected providers, from `opencode models --verbose` (opencode-models.ts). */
  private opencode(): Promise<ModelDescriptor[]> {
    return probeOpencode(this.cwd, this.env);
  }
  private async meta(): Promise<ModelDescriptor[]> {
    const host = await metaHost(this.cwd);
    try {
      const result = await metaControl(host.connection.request("model/list", {}), "model/list");
      const models = metaModels(result.models as Parameters<typeof metaModels>[0]);
      if (!models.length) throw new Error("Meta Code did not advertise any models");
      return models;
    } finally { await host.close(); }
  }
  private async grok(): Promise<ModelDescriptor[]> {
    const rpc = grokProcess(this.cwd, personEnvironment());
    try {
      const init = await initializeGrok(rpc, personEnvironment());
      const models = grokModels(init._meta?.modelState);
      if (!models.length) throw new Error("Grok did not advertise its model catalog. Update the CLI.");
      return models;
    } finally { await rpc.dispose(); }
  }
  private async codex(launch?: CodexLaunch): Promise<CodexResult> {
    const rpc = new JsonRpcProcess(
      codexBinary(),
      ["app-server", ...codexArgs(launch)],
      this.cwd,
      codexEnvironment(launch),
    );
    try {
      await rpc.request("initialize", {
        clientInfo: { name: "cadrega_3_catalog", version: "0.1.0" },
      });
      rpc.send({ method: "initialized" });
      const before = await verifyCodexIdentity(rpc, launch) ??
        await rpc.request<CodexAccountRead>("account/read", { refreshToken: false });
      return await this.readCodexModels(rpc, before);
    } finally {
      await rpc.dispose();
    }
  }
  private async readCodexModels(rpc: Pick<JsonRpcProcess, "request">, before: CodexAccountRead): Promise<CodexResult> {
    const listed: ListedCodexModel[] = [];
    let cursor: string | null = null;
    do {
      const page: { data: ListedCodexModel[]; nextCursor: string | null } =
        await rpc.request("model/list", {
          limit: 100,
          includeHidden: false,
          ...(cursor ? { cursor } : {}),
        });
      listed.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor && listed.length < 500);
    // Re-check the identity on the same connection after the last page.
    const status = await rpc.request<CodexAccountRead>("account/read", { refreshToken: false });
    if (accountIdentity(before) !== accountIdentity(status) || before.account?.type !== status.account?.type)
      throw new Error(t("core.provider.catalog.codexChanged"));
    return { models: codexModels(listed), voice: status.account?.type === "chatgpt", account: status.account };
  }
  private async claude(launch?: ClaudeLaunch): Promise<{ models: ModelDescriptor[]; account: AccountInfo }> {
    const { query } = await claudeSdk();
    const controller = new AbortController();
    // An empty, held-open input stream initializes the control channel without
    // sending a user prompt or starting a billable model turn.
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const q = query({
      prompt: (async function* () {
        await held;
      })(),
      options: { cwd: this.cwd, env: claudeEnvironment(launch) as Record<string, string>, settingSources: [], persistSession: false, abortController: controller },
    });
    let timer: NodeJS.Timeout | undefined;
    try {
      const result = await Promise.race([
        (async () => {
          await verifyClaudeIdentity(q, launch);
          const [reported, account] = await Promise.all([q.supportedModels(), q.accountInfo()]);
          let models = mergeClaudeModels(reported);
          if (launch?.kind === "apiKey") models = filterClaudeApiModels(models, await readClaudeApiModels(launch.apiKey!, undefined, controller.signal));
          if (!models.length) throw new Error("Questo account non riporta modelli disponibili.");
          return { models, account };
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => { controller.abort(); reject(new Error("Claude catalog timed out")); },
            20000,
          );
        }),
      ]);
      return result;
    } finally {
      if (timer) clearTimeout(timer);
      release();
      controller.abort();
      q.close();
    }
  }
}

type ReportedModel = {
  value: string;
  resolvedModel?: string;
  displayName: string;
  description: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: string[];
  supportsFastMode?: boolean;
};
const CONTEXT = /\s*(?:with\s+\S+\s+context|\(\S+\s+context\))$/i;
const CLAUDE_FAMILIES = ["opus", "fable", "sonnet", "haiku"];
function claudeGeneration(value: string) {
  const match = value.match(/(?:claude-)?(opus|fable|sonnet|haiku)[ -](\d+)(?:[.-](\d{1,2})(?!\d))?/i);
  return match ? { family: match[1]!.toLowerCase(), version: [Number(match[2]), Number(match[3] ?? 0)] } : undefined;
}
function formatClaudeGeneration(gen: { family: string; version: number[] }) {
  return `${gen.family[0]!.toUpperCase()}${gen.family.slice(1)} ${gen.version[0]}${gen.version[1] ? `.${gen.version[1]}` : ""}`;
}
const CLAUDE_MODEL_NAME = /^(?:claude[- ])?(opus|fable|sonnet|haiku)[ -]\d+(?:[.-]\d{1,2})?$/i;
function claudeLabel(row: ReportedModel) {
  const descriptionName = row.description.split(" · ")[0]!;
  const cleanDescription = descriptionName.replace(CONTEXT, "").replace(/\s*\(recommended\)$/i, "").trim();
  // Use the description prefix directly only when it is itself a model name (e.g. "Opus 4.8 with 1M context"),
  // never a sentence like SDK 0.3.354's "Use the default model (currently Opus 5.6)".
  if (CLAUDE_MODEL_NAME.test(cleanDescription)) return cleanDescription;
  const cleanDisplay = row.displayName.replace(CONTEXT, "").replace(/\s*\(recommended\)$/i, "").trim();
  if (claudeGeneration(cleanDisplay)) return cleanDisplay;
  const resolved = (row.resolvedModel && claudeGeneration(row.resolvedModel)) || claudeGeneration(cleanDescription);
  if (resolved) return formatClaudeGeneration(resolved);
  return cleanDisplay;
}
function claudeModelKey(row: ReportedModel) {
  const id = row.resolvedModel ?? row.value;
  const own = claudeGeneration(id) ?? claudeGeneration(claudeLabel(row));
  // Opus/Sonnet 4.6 have separate 200K and 1M choices. Native 1M
  // generations use one row even when an alias still carries [1m].
  const optionalContext = own && ["opus", "sonnet"].includes(own.family) && own.version[0] === 4 && own.version[1] === 6;
  return optionalContext ? id : id.replace(/\[1m\]$/i, "");
}
/** The account's native catalog is the complete set: never append model ids. */
export function mergeClaudeModels(reported: ReportedModel[]): ModelDescriptor[] {
  const groups = new Map<string, ReportedModel[]>();
  for (const row of reported) {
    const key = claudeModelKey(row);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const models = [...groups.entries()].map(([key, rows]): ModelDescriptor => {
    const row = rows.find(m => m.value === "default") ?? rows[0]!;
    const label = claudeLabel(row);
    const own = claudeGeneration(row.resolvedModel ?? "") ?? claudeGeneration(label);
    const optionalContext = own && ["opus", "sonnet"].includes(own.family) && own.version[0] === 4 && own.version[1] === 6;
    const oneM = [row.value, row.resolvedModel ?? "", row.description, row.displayName].some(value => /\[1m\]|\b1M\s+context\b/i.test(value));
    const efforts = row.supportsEffort === false ? [] : row.supportedEffortLevels ?? [];
    return {
      provider: "claude", model: row.value,
      ...(row.resolvedModel ? { resolvedModel: row.resolvedModel } : {}),
      aliases: [...new Set([key, ...rows.flatMap(m => [m.value, ...(m.resolvedModel ? [m.resolvedModel] : [])])])].filter(id => id !== row.value),
      label: optionalContext && !oneM ? `${label} 200K` : label,
      description: row.description, efforts,
      effort: efforts.includes("high") ? "high" : (efforts[0] ?? ""),
      fast: false, fastTier: row.supportsFastMode ? "fast" : undefined,
      isDefault: rows.some(m => m.value === "default"),
    };
  });
  const generationOf = (m: ModelDescriptor) => claudeGeneration(m.resolvedModel ?? "") ?? claudeGeneration(m.label);
  for (const model of models) {
    const own = generationOf(model);
    if (own && models.some(other => {
      const next = generationOf(other);
      return next?.family === own.family && newer(next.version, own.version);
    })) model.secondary = true;
  }
  const rank = (m: ModelDescriptor) => {
    const family = generationOf(m)?.family;
    return family ? CLAUDE_FAMILIES.indexOf(family) : CLAUDE_FAMILIES.length;
  };
  return models.sort((a, b) => Number(!!a.secondary) - Number(!!b.secondary) || rank(a) - rank(b));
}

type ListedCodexModel = {
  model: string;
  displayName: string;
  description: string;
  hidden?: boolean;
  isDefault: boolean;
  supportedReasoningEfforts: { reasoningEffort: string }[];
  defaultReasoningEffort: string;
  serviceTiers?: { id: string; name: string }[];
  additionalSpeedTiers?: string[];
  /** The successor the server recommends, e.g. "gpt-5.5" → "gpt-5.6-sol". */
  upgrade?: string | null;
};
const TIERS = ["astra", "sol", "terra", "luna"];
/** "gpt-5.6-terra" → version [5, 6], tier "terra"; "gpt-5.5" has no tier. */
function generation(model: string) {
  const match = model.match(/^gpt-(\d+(?:\.\d+)*)-([a-z]+)$/);
  return match && TIERS.includes(match[2]!)
    ? { version: match[1]!.split(".").map(Number), tier: match[2]! }
    : null;
}
function newer(a: number[], b: number[]) {
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}
const tierRank = (model: string) => {
  const tier = generation(model)?.tier;
  return tier ? TIERS.indexOf(tier) : TIERS.length;
};
/**
 * Codex's line-up is the server's own, per account: nothing is added by id,
 * since Codex runs a model it does not list without that model's metadata.
 * A tier's older generation goes under "other models" once a newer one of the
 * same tier is listed (GPT-5.6 Sol after GPT-6 Sol), so GPT-5.6 Terra stays
 * while GPT-6 has no Terra; a model outside the tiers goes there once the
 * server lists its recommended successor. The tiers read in their own order:
 * Astra, Sol, Terra, Luna; a tier this code does not know still shows, after
 * them, with a label of the same form ("GPT-7-Nova" reads "GPT-7 Nova").
 */
export function codexModels(listed: ListedCodexModel[]): ModelDescriptor[] {
  const shown = listed
    .filter((m) => !m.hidden)
    .sort((a, b) => tierRank(a.model) - tierRank(b.model));
  const offered = new Set(shown.map((m) => m.model));
  const superseded = (m: ListedCodexModel) => {
    const own = generation(m.model);
    if (!own)
      return !!m.upgrade && m.upgrade !== m.model && offered.has(m.upgrade);
    return shown.some((other) => {
      const next = generation(other.model);
      return next?.tier === own.tier && newer(next.version, own.version);
    });
  };
  return shown.map((m) => ({
    provider: "codex",
    model: m.model,
    label: m.displayName.replace(/^(GPT-\d+(?:\.\d+)*)-([A-Z][a-z]+)$/, "$1 $2"),
    description: m.description,
    efforts: m.supportedReasoningEfforts.map((e) => e.reasoningEffort),
    effort: m.defaultReasoningEffort,
    fast: false,
    fastTier:
      m.serviceTiers?.find((t) => t.name.toLowerCase() === "fast")?.id ??
      (m.additionalSpeedTiers?.includes("fast") ? "fast" : undefined),
    isDefault: m.isDefault,
    ...(superseded(m) ? { secondary: true } : {}),
  }));
}
