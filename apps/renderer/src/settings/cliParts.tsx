import { Cell, type Client } from "@cadrega/client";
import {
  DEFAULT_ANTIGRAVITY_INSTANCE,
  type AntigravityLogin,
  type BinaryProvider,
  type ModelCatalog,
  type ProviderAccount,
  type ProviderLogin,
  type ProviderVersion,
  type ProviderVersions,
  type VersionedProvider,
} from "@cadrega/contracts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { t as translate, tPlural, useT } from "../i18n";
import { catalogModelLabel, modelStore } from "../models";
import { providerUpdates, type ProviderVersionStore } from "../notch/updates";
import { adapterLabel } from "../providers";
import { Icon, useCell } from "../ui";

/**
 * What the welcome (onboarding/OnboardingSheet.tsx) and Settings › Provider e modelli
 * (ProviderSettings.tsx, ProviderRows.tsx, ProviderVersions.tsx) share of a provider: its one name,
 * where its command comes from, the command that updates it, which copy on this computer Cadrega
 * runs, the one engine that installs, updates and signs in (`useProviderSetup`), and the small
 * parts a row is made of while it does (the phase's word, a sign-in's actions and its code, a key,
 * a refusal with its command). Each page draws its own rows from them. Styled in settings.css
 * («The CLIs»).
 */

/* ── Names ──────────────────────────────────────────────────────────────────── */

/** The providers a person connects: «demo» is Cadrega's own stand-in, never one of them. */
export const REAL_PROVIDERS: readonly VersionedProvider[] = ["claude", "codex", "antigravity", "opencode", "mistral", "grok", "meta"];
export const isRealProvider = (provider: string): provider is VersionedProvider => (REAL_PROVIDERS as readonly string[]).includes(provider);
const NAMES: Record<string, string> = { claude: "Claude", codex: "Codex", antigravity: "Gemini", opencode: "OpenCode", mistral: "Mistral Vibe", grok: "Grok", meta: "Muse", demo: "Diagnostic" };
/** A provider's one name, wherever it is said: the welcome, Settings, the versions, the picker. */
export const providerName = (provider: string) => NAMES[provider] ?? provider;
/** What an adapter was called before its present label: a core or a saved list may still say it. */
const OLD_ADAPTER_NAMES: Record<string, readonly string[]> = { meta: ["Meta Code"] };
/** An account's name as it is shown: one still called after its adapter («Muse Code», once «Meta Code»; «Antigravity») reads by the provider's one name. */
export const entryName = (entry: { provider: string; name: string }) =>
  entry.name === adapterLabel(entry.provider) || OLD_ADAPTER_NAMES[entry.provider]?.includes(entry.name) ? providerName(entry.provider) : entry.name;
/** Whether the catalog lists a model of a real provider: what «ready» counts, never the demo. */
export const realProvidersReady = (catalog: Pick<ModelCatalog, "models">) => REAL_PROVIDERS.filter((id) => catalog.models.some((m) => m.provider === id));

/** The providers whose command Cadrega can be pointed at (contracts `provider.cli.binary.set`; Mistral Vibe's is `vibe-acp`). */
export const BINARY_PROVIDERS: readonly VersionedProvider[] = ["codex", "opencode", "grok", "meta", "mistral"];
export const isBinaryProvider = (provider: VersionedProvider): provider is BinaryProvider => BINARY_PROVIDERS.includes(provider);

/** A command's present copy: installed, or there with no version to read. */
export const cliPresent = (v: ProviderVersion) => !!(v.installed || v.binaryPath);
/**
 * Whether what runs the provider is really on this computer: the core's own word when it says one
 * (`runtimeAvailable`: a packaged Cadrega carries no Claude runtime until it is installed), else the
 * command's presence.
 */
export const cliUsable = (v: ProviderVersion) => v.runtimeAvailable ?? cliPresent(v);

/** How the copy in use was installed, as its row's tag says it. */
export function methodLabel(v: ProviderVersion, t: typeof translate = translate) {
  if (v.customBinaryPath && v.customBinaryPath === v.binaryPath) return t("settings.cli.method.manual");
  switch (v.installMethod) {
    case "brew":
    case "npm":
    case "pnpm":
    case "bun":
      return v.installMethod;
    case "app":
      return t("settings.cli.method.app");
    case "standalone":
      return t("settings.cli.method.standalone");
    case "cadrega":
      return t("settings.cli.method.cadrega");
    case "self":
      return t("settings.cli.method.self");
    default:
      return v.via === "cadrega" ? t("settings.cli.method.cadrega") : v.via === "self" ? t("settings.cli.method.self") : null;
  }
}

/** Where another copy was found (`alternateBinaries[].source`, core provider-binaries.ts `binarySource`). */
export function sourceLabel(source: string, t: typeof translate = translate) {
  switch (source) {
    case "homebrew":
    case "brew":
      return "Homebrew";
    case "codex-app":
    case "app":
      return "Codex.app";
    case "npm":
      return t("settings.cli.source.npm");
    case "pnpm":
      return "pnpm";
    case "bun":
      return "bun";
    case "local-bin":
      return "~/.local/bin";
    case "standalone":
      return t("settings.cli.source.standalone");
    case "self":
      return t("settings.cli.source.self");
    case "manual":
      return t("settings.cli.source.manual");
    default:
      return t("settings.cli.source.path");
  }
}
/** The source of the copy in use, in the same words as the others'. */
const activeSource = (v: ProviderVersion) =>
  v.customBinaryPath && v.customBinaryPath === v.binaryPath
    ? "manual"
    : v.installMethod === "brew"
      ? "homebrew"
      : v.installMethod === "app"
        ? "codex-app"
        : v.installMethod && v.installMethod !== "unknown" && v.installMethod !== "cadrega"
          ? v.installMethod
          : "path";

/** Another copy on this computer newer than the one in use: what «Usa questa copia» switches to. */
export const newerCopy = (v: ProviderVersion) => v.alternateBinaries?.find((b) => b.newer && b.version);

/** «Mac» on a Mac, «computer» elsewhere: how the welcome and the picker name the machine they have looked at. */
export function deviceName(t: typeof translate = translate) {
  const platform = typeof window === "undefined" ? undefined : (window as { cadregaDesktop?: { platform?: string } }).cadregaDesktop?.platform;
  const mac = platform ? platform === "darwin" : typeof navigator !== "undefined" && /Mac/i.test(navigator.platform ?? "");
  return mac ? "Mac" : t("settings.onboarding.computer");
}

/**
 * Mistral Vibe's way in, for a computer that has never seen it: Mistral's own installer (it puts
 * `vibe` and `vibe-acp` on the PATH, in ~/.local/bin), then `vibe-acp --setup`, which signs in to a
 * Mistral account or takes an API key and keeps it for Vibe; Vibe also reads a `MISTRAL_API_KEY`
 * from the environment. Said wherever the core names no command of its own for it.
 */
export const MISTRAL_SETUP = {
  install: "curl -LsSf https://mistral.ai/vibe/install.sh | bash",
  signIn: "vibe-acp --setup",
  apiKey: "MISTRAL_API_KEY",
} as const;
/** The command that installs a provider from the Terminal: the core's, else the provider's own (Mistral Vibe's installer). */
export const installCommandOf = (provider: string, v: ProviderVersion | undefined) => v?.installCommand ?? (provider === "mistral" ? MISTRAL_SETUP.install : undefined);
/** The command that signs a provider in from the Terminal: the core's, else the provider's own (`vibe-acp --setup`). */
export const loginCommandOf = (provider: string, v: ProviderVersion | undefined) => v?.loginCommand ?? (provider === "mistral" ? MISTRAL_SETUP.signIn : undefined);

/** The command that does by hand what the button does: update when installed, install when not. */
export const cliCommand = (v: ProviderVersion) => (cliUsable(v) ? v.updateCommand : installCommandOf(v.provider, v)) ?? null;

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
/** «Copied» for a second and a half after a copy that went. */
function useCopied() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return [
    copied,
    (text: string) =>
      void copyText(text).then((ok) => {
        if (!ok) return;
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1500);
      }),
  ] as const;
}

/** The copy button of a command: its icon turns into a check while «copied» holds. `say` names something else it copies (a sign-in link), and then only names it. */
export function CopyCommand({ command, className = "cli-copy", say }: { command: string; className?: string; say?: string }) {
  const t = useT();
  const [copied, copy] = useCopied();
  const label = copied ? t("settings.cli.copied") : (say ?? t("settings.cli.copy"));
  return (
    <button type="button" className={`${className}${copied ? " is-copied" : ""}`} aria-label={say ? label : `${label}: ${command}`} title={say ? label : `${label} · ${command}`} data-cli-copy={command} onClick={() => copy(command)}>
      <span className="cli-copy-pair">
        <Icon name="copy" />
        <Icon name="check" />
      </span>
    </button>
  );
}

/** A command in a well, with its copy button. */
export function CommandPill({ command }: { command: string }) {
  return (
    <span className="cli-cmd">
      <code>{command}</code>
      <CopyCommand command={command} />
    </span>
  );
}

/** The thin bar under a row while its command updates: the core tells no percentage, so it only moves. */
export function CliProgress() {
  return (
    <div className="cli-prog" aria-hidden="true">
      <b />
    </div>
  );
}

/**
 * «Avanzate»: the copy Cadrega runs among those found on this computer, a path given by hand, and
 * the command for the Terminal. Choosing a copy is `provider.cli.binary.set`; the core answers with
 * the versions read again, and a path it refuses is said under the field.
 */
export function CliAdvanced({
  v,
  store,
  onChanged,
  withCommand = true,
}: {
  v: ProviderVersion;
  store: ProviderVersionStore;
  onChanged?: () => void;
  /** False where the row already shows the command (a command only the person can install). */
  withCommand?: boolean;
}) {
  const t = useT();
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const binary = isBinaryProvider(v.provider) ? v.provider : null;
  const command = withCommand ? cliCommand(v) : null;
  const others = v.alternateBinaries ?? [];
  const use = async (next: string | null) => {
    if (!binary || busy || v.updating) return;
    setBusy(true);
    setError("");
    try {
      await store.setBinary(binary, next);
      setPath("");
      onChanged?.();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };
  const manual = () => {
    const next = path.trim();
    if (!next) field.current?.focus();
    else void use(next);
  };
  const listed = !!binary && (!!v.binaryPath || others.length > 0);
  return (
    <div className="cli-adv" data-cli-advanced={v.provider}>
      {binary && (
        <>
          <div className="cli-adv-h">{t("settings.cli.advanced.binary")}</div>
          <div className="cli-bins" role="radiogroup" aria-label={t("settings.cli.advanced.binaryOf", { name: providerName(v.provider) })}>
            {v.binaryPath && (
              <div className="cli-bin" role="radio" aria-checked="true" data-cli-bin="active">
                <span className="cli-radio" />
                <span className="cli-bin-copy">
                  <span className="cli-mono cli-bin-path">{v.binaryPath}</span>
                  <span className="cli-bin-meta">{sourceLabel(activeSource(v), t)}</span>
                </span>
                <span className="st-tag">{t("settings.cli.advanced.inUse")}</span>
                {v.installed && <span className="cli-mono cli-bin-v">{v.installed}</span>}
              </div>
            )}
            {others.map((b) => (
              <button key={b.path} type="button" className="cli-bin" role="radio" aria-checked="false" disabled={busy || !!v.updating} data-cli-bin={b.path} onClick={() => void use(b.path)}>
                <span className="cli-radio" />
                <span className="cli-bin-copy">
                  <span className="cli-mono cli-bin-path">{b.path}</span>
                  <span className="cli-bin-meta">{sourceLabel(b.source, t)}</span>
                </span>
                {b.newer && <span className="st-tag is-ok">{t("settings.cli.advanced.newer")}</span>}
                {b.version && <span className="cli-mono cli-bin-v">{b.version}</span>}
              </button>
            ))}
            <form
              className="cli-bin is-manual"
              onSubmit={(e) => {
                e.preventDefault();
                manual();
              }}
            >
              <span className="cli-radio" />
              <input
                ref={field}
                className="cli-field cli-mono"
                type="text"
                spellCheck={false}
                autoComplete="off"
                maxLength={1024}
                placeholder={t("settings.cli.advanced.manualPlaceholder", { name: v.provider })}
                aria-label={t("settings.cli.advanced.manualLabel")}
                value={path}
                disabled={busy}
                onChange={(e) => setPath(e.target.value)}
              />
              <button type="submit" className="st-button is-secondary is-small" disabled={busy || !!v.updating}>
                {t("settings.cli.advanced.use")}
              </button>
            </form>
          </div>
          {v.customBinaryPath && (
            <div className="cli-adv-line">
              <span>{listed ? t("settings.cli.advanced.manualInUse") : t("settings.cli.advanced.manualMissing")}</span>
              <button type="button" className="cli-link" disabled={busy || !!v.updating} data-cli-reset={v.provider} onClick={() => void use(null)}>
                {t("settings.cli.advanced.reset")}
              </button>
            </div>
          )}
          {error && (
            <p className="cli-error" role="alert">
              {error}
            </p>
          )}
        </>
      )}
      {command ? (
        <div className="cli-adv-line">
          <span>{t("settings.cli.advanced.terminal")}</span>
          <CommandPill command={command} />
        </div>
      ) : (
        withCommand &&
        v.installMethod === "app" && (
          <div className="cli-adv-line">
            <span>{t("settings.cli.advanced.withApp")}</span>
          </div>
        )
      )}
    </div>
  );
}

/** A fold that opens by its grid row: what is folded takes no tab stop and no space. */
export function Fold({ open, children, className = "" }: { open: boolean; children: React.ReactNode; className?: string }) {
  return (
    <div className={`cli-fold${open ? " is-open" : ""}${className ? ` ${className}` : ""}`} inert={!open}>
      <div>{children}</div>
    </div>
  );
}

/* ── The one engine: install, update, sign in ───────────────────────────────── */

type Pid = VersionedProvider;
/** The providers Cadrega signs in itself; the others sign in from their own command. */
export const SIGN_IN: readonly Pid[] = ["claude", "codex", "antigravity"];
/** What a sign-in is called by: the subscription the person already has. */
export const PLAN_NAMES: Record<string, string> = { claude: "Claude", codex: "ChatGPT", antigravity: "Google", opencode: "OpenCode", mistral: "Mistral", grok: "Grok", meta: "Muse" };

/** missing: nothing to run it · auth: there, but it lists no model · old: it works, its command is behind · ready. */
export type RowState = "missing" | "auth" | "old" | "ready";
/** Where a provider stands, from the two facts the core tells: what runs it and the models it lists. */
export function rowState(provider: Pid, v: ProviderVersion | undefined, catalog: Pick<ModelCatalog, "models">): RowState {
  if (catalog.models.some((m) => m.provider === provider)) return v?.newer ? "old" : "ready";
  // Claude's runtime ships with Cadrega unless the core says it does not (a packaged build).
  if (provider === "claude") return v?.runtimeAvailable === false ? "missing" : "auth";
  return v && cliUsable(v) ? "auth" : "missing";
}
/** The models a provider lists, by the names the picker shows, each once, the main ones first. */
export function modelNames(catalog: Pick<ModelCatalog, "models">, provider: string) {
  const own = catalog.models.filter((m) => m.provider === provider);
  return [...new Set([...own.filter((m) => !m.secondary), ...own.filter((m) => m.secondary)].map(catalogModelLabel))];
}
/** The first free «Codex», «Claude 2»… among the accounts' names: the one rule every way of adding an account names it by. */
export function freeName(accounts: readonly { name: string }[], provider: string) {
  const label = providerName(provider);
  if (!accounts.some((a) => a.name === label)) return label;
  let n = 2;
  while (accounts.some((a) => a.name === `${label} ${n}`)) n++;
  return `${label} ${n}`;
}

/** A sign-in under way, by the account it signs in (Gemini's first one: `antigravity:default`). */
export interface LoginAttempt {
  /** The account's id: the key it is kept by. */
  key: string;
  provider: Pid;
  /** `antigravity.login`: the attempt's own id (Gemini's first account). */
  googleId?: string;
  status: "pending" | "completed" | "cancelled" | "failed";
  authUrl?: string;
  /** The provider's page ends with a code to paste back here (Claude, Gemini 1.5.32). */
  requiresCode?: boolean;
  error?: string;
  /** The browser could not be opened: said on the row, the link stays there to press. */
  notice?: string;
}
export type Doing = "install" | "update" | "copy" | "refresh" | "check" | "signin" | "key" | "work";
/** By row: a provider's id on a provider's row, an account's id on an account's. */
export interface SetupState {
  doing: Readonly<Record<string, Doing | undefined>>;
  errors: Readonly<Record<string, string | undefined>>;
  /** Every sign-in under way, by account: one never hides another, and none is lost to a hiccup. */
  logins: ReadonlyMap<string, LoginAttempt>;
  /** The code typed for a sign-in, by account, kept while the page shows something else. */
  codes: Readonly<Record<string, string | undefined>>;
  /** The rows whose API key field is open. */
  keys: Readonly<Record<string, boolean | undefined>>;
  /** A change of command just done: «Aggiornato», and how many models came with it. Cleared after a moment. */
  done: Readonly<Record<string, { added: number } | undefined>>;
  /** The models a provider lists since its command changed and did not before. */
  news: Readonly<Record<string, readonly string[] | undefined>>;
}
const NOTHING: SetupState = { doing: {}, errors: {}, logins: new Map(), codes: {}, keys: {}, done: {}, news: {} };
const message = (failure: unknown) => (failure instanceof Error ? failure.message : String(failure));
const loginOpener = (provider: string) => {
  const desktop = typeof window === "undefined" ? undefined : window.cadregaDesktop;
  return provider === "claude" ? desktop?.openClaudeLogin : provider === "antigravity" ? desktop?.openAntigravityLogin : desktop?.openCodexLogin;
};
/** The sign-in under way for a provider, whichever account it signs in: a provider's row shows it. */
export const attemptOf = (logins: SetupState["logins"], provider: string) => {
  const mine = [...logins.values()].filter((a) => a.provider === provider);
  return mine.find((a) => a.status === "pending") ?? mine[0];
};

/**
 * What is being done to the providers of one core, kept beside its versions and its catalog: the
 * welcome, Settings › Account and Settings › Versioni read the same rows, so an install begun on one
 * is seen on the others, and a sign-in begun before Settings closed is found again when it opens.
 */
export class ProviderSetupStore {
  readonly state = new Cell<SetupState>(NOTHING);
  /** The accounts as last listed. */
  readonly accounts = new Cell<ProviderAccount[] | null>(null);
  /** Accounts made here and never connected: a sign-in cancelled takes them away again. */
  private created = new Set<string>();
  private clearing = new Map<string, ReturnType<typeof setTimeout>>();
  private watchers = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private client: Client) {}
  private get versions() {
    return providerUpdates(this.client);
  }
  private get models() {
    return modelStore(this.client);
  }
  private mark<K extends "doing" | "errors" | "codes" | "keys" | "done" | "news">(field: K, key: string, value: SetupState[K][string]) {
    const now = this.state.get();
    this.state.set({ ...now, [field]: { ...now[field], [key]: value } });
  }
  private login(attempt: LoginAttempt | null, key = attempt!.key) {
    const logins = new Map(this.state.get().logins);
    if (attempt) logins.set(key, attempt);
    else logins.delete(key);
    this.state.set({ ...this.state.get(), logins });
  }
  private names(provider: string) {
    return new Set(modelNames(this.models.catalog.get(), provider));
  }
  /** One thing at a time on a row; what it refuses is said on that row, a secret never in it. */
  private async run(row: string, what: Doing, work: () => Promise<void>, secret?: string) {
    if (this.state.get().doing[row]) return;
    this.mark("doing", row, what);
    this.mark("errors", row, undefined);
    try {
      await work();
    } catch (failure) {
      const text = message(failure);
      this.mark("errors", row, secret?.trim() ? text.replaceAll(secret.trim(), "[redacted]") : text);
    } finally {
      this.mark("doing", row, undefined);
    }
  }
  /** Something else of a row's own (turned off, signed out, removed): one at a time like the rest, its refusal said there. */
  perform(row: string, work: () => Promise<void>, secret?: string) {
    return this.run(row, "work", work, secret);
  }
  async listAccounts(refresh = false) {
    const rows = (await this.client.request<ProviderAccount[] | null>({ method: "accounts.list", ...(refresh ? { refresh: true } : {}) })) ?? [];
    this.accounts.set(rows);
    return rows;
  }
  /** The accounts and the catalog read again after a sign-in, a key, a change of command. */
  async reread(accountId?: string) {
    await this.listAccounts(true).catch(() => {});
    await this.models.load(true).catch(() => {});
    void this.client.request({ method: "usage.refresh", instanceId: accountId, force: true }).catch(() => {});
  }
  /** The sign-ins the core still holds (begun before this page was): found again, each on its account. */
  async resume() {
    const rows = await this.listAccounts();
    for (const account of rows.filter((a) => a.managed)) {
      if (this.state.get().logins.get(account.id)?.status === "pending") continue;
      const held = await this.client.request<ProviderLogin | null>({ method: "accounts.loginStatus", accountId: account.id }).catch(() => null);
      if (held?.status === "pending")
        this.login({ key: account.id, provider: (account.provider ?? "codex") as Pid, status: "pending", authUrl: held.authUrl, requiresCode: held.requiresCode });
    }
    this.schedule();
    return rows;
  }

  /* The command. */
  /** The versions once the change has ended: a core that answers at once and goes on telling by its pushes is waited for. */
  private async changed(provider: Pid, request: Promise<ProviderVersions>) {
    const of = (all: ProviderVersions | null) => all?.versions.find((v) => v.provider === provider);
    const first = of(await request);
    if (!first?.updating) return first;
    return new Promise<ProviderVersion | undefined>((resolve) => {
      const end = () => {
        off();
        clearTimeout(limit);
        resolve(of(this.versions.versions.get()));
      };
      const off = this.versions.versions.subscribe(() => !of(this.versions.versions.get())?.updating && end());
      const limit = setTimeout(end, 20 * 60_000);
    });
  }
  /** «Aggiornato», and what it brought: said for a moment, the new models kept until the next change. */
  private finished(row: string, provider: Pid, before: Set<string>) {
    const added = [...this.names(provider)].filter((name) => !before.has(name));
    this.mark("news", provider, added);
    this.mark("done", row, { added: added.length });
    clearTimeout(this.clearing.get(row));
    const timer = setTimeout(() => this.mark("done", row, undefined), 4000);
    (timer as { unref?: () => void }).unref?.();
    this.clearing.set(row, timer);
  }
  private async change(row: string, provider: Pid, work: () => Promise<ProviderVersions>) {
    const before = this.names(provider);
    const v = await this.changed(provider, work());
    if (v?.updatePhase === "error" || v?.updateError) return false;
    this.mark("doing", row, "refresh");
    await this.models.load(true).catch(() => {});
    this.finished(row, provider, before);
    return true;
  }
  update(provider: Pid, row: string = provider) {
    return this.run(row, "update", async () => void (await this.change(row, provider, () => this.versions.updateCli(provider, "update"))));
  }
  /** One after the other (two of a package manager's runs at once lock each other), every row busy from the press. */
  async updateAll(providers: readonly Pid[]) {
    const mine = providers.filter((id) => !this.state.get().doing[id]);
    for (const id of mine) {
      this.mark("doing", id, "update");
      this.mark("errors", id, undefined);
    }
    for (const id of mine) {
      try {
        await this.change(id, id, () => this.versions.updateCli(id, "update"));
      } catch (failure) {
        this.mark("errors", id, message(failure));
      } finally {
        this.mark("doing", id, undefined);
      }
    }
  }
  /** Installed, then signed in when it lists nothing yet and Cadrega can sign it in. */
  install(provider: Pid, row: string = provider, thenSignIn = SIGN_IN.includes(provider)) {
    return this.run(row, "install", async () => {
      if (!(await this.change(row, provider, () => this.versions.updateCli(provider, "install")))) return;
      if (!thenSignIn || this.names(provider).size) return;
      this.mark("doing", row, "signin");
      await this.begin(provider);
    });
  }
  /** Retry after a failed install: check disk first in case the person installed it from the Terminal. */
  retryInstall(provider: Pid, row: string = provider, thenSignIn = SIGN_IN.includes(provider)) {
    return this.run(row, "check", async () => {
      await this.versions.check(true).catch(() => {});
      const current = this.versions.versions.get()?.versions.find((v) => v.provider === provider);
      if (current && cliUsable(current)) {
        this.mark("doing", row, "refresh");
        await this.reread();
        if (!thenSignIn || this.names(provider).size) return;
        this.mark("doing", row, "signin");
        await this.begin(provider);
        return;
      }
      if (!current?.canInstall) return;
      this.mark("doing", row, "install");
      if (!(await this.change(row, provider, () => this.versions.updateCli(provider, "install")))) return;
      if (!thenSignIn || this.names(provider).size) return;
      this.mark("doing", row, "signin");
      await this.begin(provider);
    });
  }
  switchCopy(provider: Pid, path: string, row: string = provider) {
    return this.run(row, "copy", async () => {
      if (isBinaryProvider(provider)) await this.change(row, provider, () => this.versions.setBinary(provider, path));
    });
  }
  /** «Ricontrolla»: the computer looked at again for this row, and the catalog read again. */
  recheck(row: string) {
    return this.run(row, "check", async () => void (await Promise.allSettled([this.versions.check(true), this.reread()])));
  }

  /* The sign-in. */
  private async open(attempt: LoginAttempt, url: string) {
    const openIt = loginOpener(attempt.provider);
    if (!openIt) return;
    try {
      await openIt(url);
    } catch {
      const now = this.state.get().logins.get(attempt.key);
      if (now) this.login({ ...now, notice: translate("settings.providers.error.browser") });
    }
  }
  private async began(attempt: LoginAttempt) {
    this.mark("codes", attempt.key, undefined);
    await this.settle(attempt);
    if (attempt.status === "pending" && attempt.authUrl) await this.open(attempt, attempt.authUrl);
    this.schedule();
  }
  /** A provider's sign-in, begun: its own page opens in the browser, the row follows how it goes. */
  private async begin(provider: Pid) {
    if (provider === "antigravity") {
      const started = await this.client.request<AntigravityLogin>({ method: "antigravity.login" });
      return this.began({ key: DEFAULT_ANTIGRAVITY_INSTANCE, provider, googleId: started.id, status: started.status, authUrl: started.authUrl, requiresCode: started.requiresCode, error: started.error });
    }
    const accounts = await this.listAccounts();
    // An account of Cadrega's own waiting for its sign-in, else a new one: the system's own («default»)
    // signs in from its command, never from here.
    const waiting = accounts.find((a) => (a.provider ?? "codex") === provider && a.managed && a.enabled && a.state !== "connected" && a.kind !== "apiKey");
    const account = waiting ?? (await this.add(provider as "codex" | "claude", freeName(accounts, provider)));
    await this.beginAccount(account.id, provider);
  }
  private async beginAccount(accountId: string, provider: Pid) {
    const started = await this.client.request<ProviderLogin>({ method: "accounts.login", accountId });
    await this.began({ key: accountId, provider, status: started.status, authUrl: started.authUrl, requiresCode: started.requiresCode, error: started.error });
  }
  /** A new account of Cadrega's own, remembered as never connected until its sign-in ends well. */
  async add(provider: "codex" | "claude" | "antigravity", name: string, more: { storage?: "keyring" | "file"; kind?: "account" | "apiKey"; apiKey?: string } = {}) {
    const account = await this.client.request<ProviderAccount>({
      method: "accounts.add",
      provider,
      name,
      ...(provider === "codex" ? { storage: more.storage ?? "keyring" } : {}),
      ...(provider === "claude" ? { kind: more.kind ?? "account" } : {}),
      ...(more.apiKey ? { apiKey: more.apiKey } : {}),
    });
    if (more.kind !== "apiKey") this.created.add(account.id);
    return account;
  }
  signIn(provider: Pid, row: string = provider) {
    return this.run(row, "signin", () => this.begin(provider));
  }
  signInAccount(account: { id: string; provider?: string }) {
    return this.run(account.id, "signin", () => this.beginAccount(account.id, (account.provider ?? "codex") as Pid));
  }
  /** How an attempt stands now: kept while it waits or has failed, read again and let go when it ends. */
  private async settle(next: LoginAttempt) {
    this.login(next);
    if (next.status === "pending") return;
    if (next.status === "completed") this.created.delete(next.key);
    if (next.status === "cancelled") await this.forget(next.key);
    await this.reread(next.key);
    if (next.status !== "failed" && this.state.get().logins.get(next.key) === next) this.login(null, next.key);
  }
  /** An account made here whose sign-in never ended well is taken away: no «Accesso richiesto» left behind. */
  private async forget(accountId: string) {
    if (!this.created.delete(accountId)) return;
    await this.client.request({ method: "accounts.remove", accountId }).catch(() => {});
  }
  cancelSignIn(key: string, row = key) {
    const attempt = this.state.get().logins.get(key);
    if (!attempt) return Promise.resolve();
    return this.run(row, "signin", async () => {
      if (attempt.googleId) await this.client.request({ method: "antigravity.cancelLogin", id: attempt.googleId });
      else await this.client.request({ method: "accounts.cancelLogin", accountId: key });
      this.mark("codes", key, undefined);
      await this.settle({ ...attempt, status: "cancelled" });
    });
  }
  setCode(key: string, code: string) {
    this.mark("codes", key, code);
  }
  completeSignIn(key: string, row = key) {
    const attempt = this.state.get().logins.get(key),
      code = (this.state.get().codes[key] ?? "").trim();
    if (!attempt || !code) return Promise.resolve();
    return this.run(
      row,
      "signin",
      async () => {
        const next = attempt.googleId
          ? await this.client.request<AntigravityLogin>({ method: "antigravity.completeLogin", id: attempt.googleId, code })
          : await this.client.request<ProviderLogin>({ method: "accounts.completeLogin", accountId: key, code });
        this.mark("codes", key, undefined);
        await this.settle({ ...attempt, status: next.status, error: next.error });
        this.schedule();
      },
      code,
    );
  }
  reopen(key: string) {
    const attempt = this.state.get().logins.get(key);
    if (attempt?.authUrl) void this.open(attempt, attempt.authUrl);
  }
  /** The API key field of a row, opened or put away. */
  keyField(row: string, open: boolean) {
    this.mark("keys", row, open || undefined);
    if (!open) this.mark("errors", row, undefined);
  }
  /** A Claude API key: a new account for it, or the key of the account named. */
  saveKey(value: string, row = "claude", accountId?: string) {
    const key = value.trim();
    if (!key) return Promise.resolve();
    return this.run(
      row,
      "key",
      async () => {
        const v = this.versions.versions.get()?.versions.find((x) => x.provider === "claude");
        // A key runs nothing where Claude's runtime is not: installed first, where Cadrega can.
        if (v?.runtimeAvailable === false && v.canInstall && !(await this.change(row, "claude", () => this.versions.updateCli("claude", "install")))) return;
        let id = accountId;
        if (id) await this.client.request({ method: "accounts.update", accountId: id, apiKey: key });
        else id = (await this.add("claude", freeName(await this.listAccounts(), "claude"), { kind: "apiKey", apiKey: key })).id;
        this.mark("keys", row, undefined);
        await this.reread(id);
      },
      key,
    );
  }

  /* While a browser is open, asked every two seconds how each sign-in went. */
  private schedule() {
    if (this.timer || !this.watchers || ![...this.state.get().logins.values()].some((a) => a.status === "pending")) return;
    this.timer = setTimeout(() => void this.tick(), 2000);
  }
  private async tick() {
    this.timer = undefined;
    for (const attempt of [...this.state.get().logins.values()]) {
      if (attempt.status !== "pending") continue;
      try {
        const next = attempt.googleId
          ? await this.client.request<AntigravityLogin | null>({ method: "antigravity.loginStatus", id: attempt.googleId })
          : await this.client.request<ProviderLogin | null>({ method: "accounts.loginStatus", accountId: attempt.key });
        // Cancelled, completed by its code or begun again meanwhile: that answer is of another attempt.
        const now = this.state.get().logins.get(attempt.key);
        if (now?.status !== "pending" || now.googleId !== attempt.googleId) continue;
        const status = next?.status ?? "cancelled";
        const told = { ...now, status, authUrl: next?.authUrl ?? now.authUrl, requiresCode: next?.requiresCode ?? now.requiresCode, error: next?.error };
        // A sign-in tells its page a moment after it starts (Google's): opened once, when it appears.
        if (status === "pending" && next?.authUrl && !now.authUrl) void this.open(told, next.authUrl);
        await this.settle(told);
      } catch {
        // A hiccup of the connection must not strand a sign-in under way: it stays, and is asked again.
      }
    }
    this.schedule();
  }
  /** Someone shows these rows: the sign-ins under way are followed until nobody does. */
  watch() {
    this.watchers++;
    this.schedule();
    return () => {
      if (--this.watchers) return;
      clearTimeout(this.timer);
      this.timer = undefined;
    };
  }
}
const setups = new WeakMap<Client, ProviderSetupStore>();
export function providerSetup(client: Client) {
  let store = setups.get(client);
  if (!store) setups.set(client, (store = new ProviderSetupStore(client)));
  return store;
}
/** The engine and what it is doing, followed while the caller is on the page. */
export function useProviderSetup(client: Client) {
  const setup = providerSetup(client);
  const state = useCell(setup.state);
  useEffect(() => setup.watch(), [setup]);
  return { setup, ...state };
}

/* ── What a row is made of ──────────────────────────────────────────────────── */

/** What a change of command is doing now, in a word: the core's own phase when it tells one. */
export function phaseLabel(v: ProviderVersion | undefined, doing: Doing | undefined, t: typeof translate = translate) {
  const phase = doing === "refresh" ? "refreshing" : doing === "check" ? "checking" : doing === "copy" ? "switching" : v?.updating || doing ? v?.updatePhase : undefined;
  const fallback = doing === "install" || (v && !doing && !cliUsable(v)) ? "installing" : "updating";
  const word = t(`settings.setup.phase.${phase === "checking" || phase === "downloading" || phase === "installing" || phase === "verifying" || phase === "refreshing" || phase === "updating" || phase === "switching" ? phase : fallback}`);
  const detail = v?.updating ? v.updateDetail?.trim() : "";
  return detail && detail.length <= 36 ? `${word} ${detail}` : word;
}
/** The spinner and its word, where a row's button was. */
export function LineLive({ children }: { children: ReactNode }) {
  return (
    <span className="ob-live" role="status">
      <span className="cli-spin" />
      <span>{children}</span>
    </span>
  );
}
/** A sign-in waiting for its page: open it again, copy its link, or call it off. */
export function LoginActions({ attempt, busy, onReopen, onCancel }: { attempt: LoginAttempt; busy?: boolean; onReopen: () => void; onCancel: () => void }) {
  const t = useT();
  return (
    <>
      {attempt.authUrl && (
        <>
          <a
            className="st-button is-secondary is-small"
            href={attempt.authUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-login-act="reopen"
            onClick={(event) => {
              if (!loginOpener(attempt.provider)) return;
              event.preventDefault();
              onReopen();
            }}
          >
            <Icon name="stExternal" />
            {t("settings.setup.login.reopen")}
          </a>
          <CopyCommand command={attempt.authUrl} className="st-button is-ghost is-icon is-small cli-copy-button" say={t("settings.providers.login.copyLink")} />
        </>
      )}
      <button type="button" className="st-button is-ghost is-small" disabled={busy} data-login-act="cancel" onClick={onCancel}>
        {t("common.cancel")}
      </button>
    </>
  );
}
/** Under a row whose sign-in ends with a code (Claude, Gemini): where it is pasted back. */
export function LoginCode({ attempt, code, busy, onCode, onComplete }: { attempt: LoginAttempt; code: string; busy?: boolean; onCode: (code: string) => void; onComplete: () => void }) {
  const t = useT();
  return (
    <form
      className="ob-key"
      data-login-code={attempt.key}
      onSubmit={(e) => {
        e.preventDefault();
        onComplete();
      }}
    >
      <input
        className="cli-field cli-mono"
        autoComplete="off"
        spellCheck={false}
        maxLength={4096}
        placeholder={t(attempt.provider === "antigravity" ? "settings.setup.login.codeGoogle" : "settings.setup.login.code")}
        aria-label={t("settings.providers.login.code")}
        value={code}
        onChange={(e) => onCode(e.target.value)}
      />
      <button type="submit" className="st-button is-secondary is-small" disabled={busy || !code.trim()}>
        {t("settings.setup.login.complete")}
      </button>
    </form>
  );
}
/** Under a row: an Anthropic API key, typed and saved. */
export function KeyField({ busy, onSave, onCancel }: { busy?: boolean; onSave: (key: string) => void; onCancel?: () => void }) {
  const t = useT();
  const [key, setKey] = useState("");
  return (
    <form
      className="ob-key"
      onSubmit={(e) => {
        e.preventDefault();
        if (key.trim()) onSave(key);
      }}
    >
      <input
        className="cli-field cli-mono"
        type="password"
        autoComplete="off"
        spellCheck={false}
        maxLength={4096}
        autoFocus
        placeholder={t("settings.onboarding.key.placeholder")}
        aria-label={t("settings.providers.apiKey.anthropic")}
        value={key}
        onChange={(e) => setKey(e.target.value)}
      />
      <button type="submit" className="st-button is-secondary is-small" disabled={busy || !key.trim()}>
        {t("settings.onboarding.key.connect")}
      </button>
      {onCancel && (
        <button type="button" className="st-button is-ghost is-small" disabled={busy} onClick={onCancel}>
          {t("common.cancel")}
        </button>
      )}
    </form>
  );
}
/** What a row could not do, where it was asked: the reason, the command that does it by hand, and another try. */
export function LineError({ error, command, onRetry }: { error: string; command?: string | null; onRetry?: () => void }) {
  const t = useT();
  return (
    <div className="ob-failed" role="alert">
      <p className="cli-error">{error}</p>
      {(command || onRetry) && (
        <div className="cli-adv-line">
          {command && (
            <>
              <span>{t("settings.cli.advanced.terminal")}</span>
              <CommandPill command={command} />
            </>
          )}
          {onRetry && (
            <button type="button" className="st-button is-secondary is-small" data-line-act="retry" onClick={onRetry}>
              <Icon name="stRefresh" />
              {t("common.retry")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
/** «Aggiornato», and «+2 modelli» when the list grew: said for a moment after a change of command. */
export function DoneTags({ done }: { done: { added: number } | undefined }) {
  const t = useT();
  if (!done) return null;
  return (
    <>
      <span className="st-tag is-ok">{t("settings.onboarding.tag.updated")}</span>
      {done.added > 0 && <span className="st-tag is-ok">{tPlural("settings.setup.tag.models", done.added)}</span>}
    </>
  );
}
