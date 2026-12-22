import type { Client } from "@cadrega/client";
import type { ModelCatalog, ProviderVersion, VersionedProvider } from "@cadrega/contracts";
import { useState, type ReactNode } from "react";
import { useT } from "../i18n";
import { providerUpdates } from "../notch/updates";
import { ProviderRelief } from "../ProviderRelief";
import { Icon } from "../ui";
import {
  CliAdvanced,
  CliProgress,
  CommandPill,
  DoneTags,
  Fold,
  KeyField,
  LineError,
  LineLive,
  LoginActions,
  LoginCode,
  SIGN_IN,
  attemptOf,
  cliCommand,
  cliPresent,
  cliUsable,
  installCommandOf,
  isBinaryProvider,
  loginCommandOf,
  methodLabel,
  newerCopy,
  phaseLabel,
  providerName,
  rowState,
  sourceLabel,
  useProviderSetup,
} from "./cliParts";

/**
 * The two rows of Settings › Provider e modelli that are a provider's own, not an account's: under
 * «Altri provider» (Account) the providers nobody connected yet, each with the one thing to do
 * about it; under Versioni its command, with what is waiting and where it runs from. Both read the
 * one engine (cliParts.tsx `useProviderSetup`): what a press does is said on its own row, phase by
 * phase, and a refusal stays there with the command that does it by hand and another try.
 */

type Pid = VersionedProvider;
type Catalog = Pick<ModelCatalog, "models"> & Partial<Pick<ModelCatalog, "accounts" | "errors">>;

/** A row's small raised button: its word, then the mark of what it does. */
function Act({ icon, children, ...props }: { icon?: string; children: ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className="pvx-act" {...props}>
      <span>{children}</span>
      {icon && <Icon name={icon} />}
    </button>
  );
}

/**
 * A provider nobody connected yet, in one line: its badge and name, how it stands on this computer
 * (its command there or not, a sign-in only its own command can do), and the one press: «Accedi»
 * (the provider's own page, a code to paste back where it ends with one), «Installa» (then the
 * sign-in, where Cadrega can), or «Configura», which opens the command to run in the Terminal.
 */
export function ProviderSetupRow({ client, provider, v, catalog }: { client: Client; provider: Pid; v: ProviderVersion | undefined; catalog: Catalog }) {
  const t = useT();
  const { setup, doing, errors, logins, codes, keys, done } = useProviderSetup(client);
  const store = providerUpdates(client);
  const [open, setOpen] = useState(false);
  const name = providerName(provider),
    state = rowState(provider, v, catalog),
    usable = !!v && cliUsable(v),
    canSign = SIGN_IN.includes(provider),
    busy = doing[provider],
    working = !!v?.updating || busy === "install" || busy === "update" || busy === "copy" || busy === "refresh" || busy === "check",
    mine = attemptOf(logins, provider),
    signing = mine?.status === "pending",
    failed = !working && v?.updatePhase === "error" ? v.updateError : undefined,
    error = errors[provider] ?? mine?.notice ?? (mine?.status === "failed" ? mine.error || t("settings.providers.error.loginFailed") : undefined) ?? (failed ? t("settings.providers.versions.updateFailed", { error: failed }) : undefined),
    connected = state === "ready" || state === "old",
    keyOpen = provider === "claude" && !!keys[provider] && !signing && !connected,
    advanced = !!v && isBinaryProvider(provider) && (cliPresent(v) || !!v.alternateBinaries?.length || !!v.customBinaryPath),
    // What only the person can do, from the Terminal: sign in from the command itself, or install it by hand
    // (Mistral Vibe's own installer and `vibe-acp --setup` where the core names none).
    byHand = !connected && (state === "auth" ? !canSign : !v?.canInstall),
    command = byHand ? (state === "auth" ? loginCommandOf(provider, v) : installCommandOf(provider, v)) ?? null : null;

  let say: string;
  if (working) say = phaseLabel(v, busy, t);
  else if (signing) say = t(mine!.requiresCode ? "settings.setup.say.signingCode" : "settings.setup.say.signing");
  else if (connected) say = t("settings.setup.tag.connected");
  else if (state === "auth") say = !canSign ? t("settings.providers.others.terminal") : provider === "claude" && v?.via === "cadrega" ? t("settings.providers.others.bundled") : t("settings.providers.others.installed");
  else say = v?.canInstall ? t("settings.providers.others.toInstall") : t("settings.providers.others.terminalInstall");

  let control: ReactNode = null;
  if (working) control = <LineLive>{phaseLabel(v, busy, t)}</LineLive>;
  else if (signing && mine) control = <LoginActions attempt={mine} busy={!!busy} onReopen={() => setup.reopen(mine.key)} onCancel={() => void setup.cancelSignIn(mine.key, provider)} />;
  else if (mine?.status === "completed" || busy === "signin" || busy === "key") control = <LineLive>{busy === "signin" && !mine ? t("settings.setup.live.opening") : t("settings.onboarding.live.connecting")}</LineLive>;
  else if (connected) control = <Icon name="check" className="pvx-ok" />;
  else if (byHand)
    control = (
      <Act icon="right" aria-expanded={open} aria-label={`${t("settings.providers.act.configure")} · ${name}`} data-cli-act="configure" onClick={() => setOpen((on) => !on)}>
        {t("settings.providers.act.configure")}
      </Act>
    );
  else if (state === "auth")
    control = (
      <Act icon="forward" aria-label={`${t("settings.providers.row.signIn")} · ${name}`} data-cli-act="signin" onClick={() => void setup.signIn(provider)}>
        {t("settings.providers.row.signIn")}
      </Act>
    );
  else
    control = (
      <Act icon="download" aria-label={`${t("settings.onboarding.act.install")} · ${name}`} data-cli-act="install" onClick={() => void setup.install(provider)}>
        {t("settings.onboarding.act.install")}
      </Act>
    );
  // Claude's other way in, beside its button.
  const keyLink = provider === "claude" && !connected && !working && !signing && !busy && !keyOpen && (state === "auth" || !!v?.canInstall) && (
    <button type="button" className="cli-link" data-cli-act="key" onClick={() => setup.keyField(provider, true)}>
      {t("settings.onboarding.key.use")}
    </button>
  );
  const retry = mine?.status === "failed" ? () => void setup.signIn(provider) : failed || errors[provider] ? () => void (usable ? setup.recheck(provider) : v?.canInstall ? setup.retryInstall(provider) : setup.recheck(provider)) : undefined;
  return (
    <div className="pvx-prow" data-cli-row={provider} data-state={working ? "updating" : signing ? "signing" : state}>
      <div className="pvx-prow-main">
        <ProviderRelief provider={provider} size={31} />
        <div className="pvx-prow-info">
          <b>{name}</b>
          {/* What the catalog said of a command that lists nothing is the state's own tip. */}
          <span className="pvx-prow-say" title={(!canSign && state === "auth" ? catalog.errors?.[provider] : undefined) ?? (v?.installed ? `v${v.installed}` : undefined)}>
            {say}
          </span>
          <DoneTags done={done[provider]} />
        </div>
        <div className="pvx-prow-tools">
          {keyLink}
          {control}
        </div>
      </div>
      <Fold open={open && byHand} className="pvx-fold">
        {byHand && (
          <div className="pvx-byhand" data-cli-configure={provider}>
            <p>{state === "auth" ? t("settings.providers.others.terminalSay", { name }) : t("settings.providers.others.terminalInstallSay", { name })}</p>
            <div className="cli-adv-line">
              {command && <CommandPill command={command} />}
              <button type="button" className="st-button is-secondary is-small" data-cli-act="retry" onClick={() => void setup.recheck(provider)}>
                <Icon name="stRefresh" />
                {t("settings.setup.recheck")}
              </button>
            </div>
            {/* Mistral Vibe signs in with an account or an API key: the key's way, once its command is there. */}
            {provider === "mistral" && state === "auth" && <p data-cli-key-way="mistral">{t("settings.providers.others.mistralKey")}</p>}
            {advanced && v && <CliAdvanced v={v} store={store} withCommand={false} />}
          </div>
        )}
      </Fold>
      {canSign && (
        <Fold open={!!signing && !!mine?.requiresCode} className="pvx-fold">
          {mine && <LoginCode attempt={mine} code={codes[mine.key] ?? ""} busy={!!busy} onCode={(code) => setup.setCode(mine.key, code)} onComplete={() => void setup.completeSignIn(mine.key, provider)} />}
        </Fold>
      )}
      {provider === "claude" && (
        <Fold open={keyOpen} className="pvx-fold">
          {keyOpen && <KeyField busy={!!busy} onSave={(key) => void setup.saveKey(key, provider)} onCancel={() => setup.keyField(provider, false)} />}
        </Fold>
      )}
      <Fold open={!!error && !working} className="pvx-fold">
        {error && <LineError error={error} command={failed || errors[provider] ? (v ? cliCommand(v) : null) : null} onRetry={retry} />}
      </Fold>
      {(working || signing) && <CliProgress />}
    </div>
  );
}

/**
 * A provider's command in one line of Versioni: its badge, its name over the version in use, how it
 * stands («v0.178.0 disponibile», «Aggiornata», «Non installata», «Dal Terminale»), and the press
 * that changes it; «›» opens where it runs from, the copies found on this computer (for the
 * commands Cadrega can be pointed at: `provider.cli.binary.set`) and the command for the Terminal.
 */
export function ProviderVersionRow({ client, v, checking = false }: { client: Client; v: ProviderVersion; checking?: boolean }) {
  const t = useT();
  const { setup, doing, errors, done } = useProviderSetup(client);
  const store = providerUpdates(client);
  const [open, setOpen] = useState(false);
  const provider = v.provider,
    name = providerName(provider),
    usable = cliUsable(v),
    busy = doing[provider],
    working = !!v.updating || busy === "install" || busy === "update" || busy === "copy" || busy === "refresh" || busy === "check",
    copy = isBinaryProvider(provider) ? newerCopy(v) : undefined,
    command = cliCommand(v),
    binary = isBinaryProvider(provider) && (cliPresent(v) || !!v.alternateBinaries?.length || !!v.customBinaryPath),
    failed = !working && v.updatePhase === "error" ? v.updateError : undefined,
    error = errors[provider] ?? (failed ? t("settings.providers.versions.updateFailed", { error: failed }) : undefined),
    method = usable ? methodLabel(v, t) : null,
    // What nobody here can press: the copy comes with its app, with Cadrega, or by itself.
    waits = usable && v.newer && !v.canUpdate && !copy ? (v.installMethod === "app" ? t("settings.cli.advanced.withApp") : v.via === "cadrega" ? t("settings.providers.versions.viaCadrega") : v.via === "self" ? t("settings.providers.versions.viaSelf", { name }) : null) : null,
    state = !usable ? "missing" : v.newer ? "old" : "ready";

  const say = working
    ? phaseLabel(v, busy, t)
    : checking
      ? t("settings.providers.versions.checking")
      : !usable
        ? v.canInstall || !v.installCommand
          ? t("settings.providers.versions.notInstalled")
          : t("settings.cli.advanced.terminal")
        : v.newer
          ? v.latest
            ? t("settings.providers.versions.available", { version: v.latest })
            : t("settings.providers.versions.updateAvailable")
          : v.error
            ? t("settings.setup.say.checkFailed", { error: v.error })
            : v.latest
              ? t("settings.providers.versions.upToDate")
              : t("settings.providers.versions.notChecked");

  let action: ReactNode = null;
  if (working) action = <span className="cli-spin" role="status" aria-label={phaseLabel(v, busy, t)} />;
  else if (checking) action = null;
  else if (!usable)
    action = v.canInstall ? (
      <Act aria-label={`${t("settings.onboarding.act.install")} ${name}`} data-cli-act="install" onClick={() => void setup.install(provider, provider, false)}>
        {t("settings.onboarding.act.install")}
      </Act>
    ) : (
      <Act aria-expanded={open} aria-label={`${t("settings.providers.act.configure")} ${name}`} data-cli-act="configure" onClick={() => setOpen((on) => !on)}>
        {t("settings.providers.act.configure")}
      </Act>
    );
  else if (v.newer && v.canUpdate)
    action = (
      <Act title={`${v.installed ?? ""} → ${v.latest ?? ""}`} aria-label={`${t("settings.providers.versions.update")} ${name}`} data-cli-act="update" onClick={() => void setup.update(provider)}>
        {t("settings.providers.versions.update")}
      </Act>
    );
  else if (copy)
    action = (
      <Act title={sourceLabel(copy.source, t)} data-cli-act="copy" onClick={() => void setup.switchCopy(provider, copy.path)}>
        {t("settings.setup.act.useCopy", { version: copy.version ?? "" })}
      </Act>
    );
  else if (!v.newer && v.latest && !v.error) action = <Icon name="check" className="pvx-ok" />;

  const retry = failed || errors[provider] ? () => void (usable ? (v.newer && v.canUpdate ? setup.update(provider) : setup.recheck(provider)) : v.canInstall ? setup.retryInstall(provider, provider, false) : setup.recheck(provider)) : undefined;
  return (
    <div className="pvx-vrow" data-cli-row={provider} data-state={working ? "updating" : state}>
      <div className="pvx-vrow-main">
        <button type="button" className="pvx-vrow-open" aria-expanded={open} data-cli-act="expand" onClick={() => setOpen((on) => !on)}>
          <ProviderRelief provider={provider} size={31} />
          <span className="pvx-vrow-copy">
            <b>{name}</b>
            {v.installed && <small>v{v.installed}</small>}
          </span>
          <span className="pvx-vrow-state">
            {say}
            <DoneTags done={done[provider]} />
          </span>
        </button>
        <span className="pvx-vrow-tools">
          {action}
          <button type="button" className="pvx-vrow-more" aria-expanded={open} aria-label={t("settings.providers.versions.binaries", { name })} title={t("settings.providers.versions.binariesTip")} onClick={() => setOpen((on) => !on)}>
            <Icon name="right" />
          </button>
        </span>
      </div>
      <Fold open={open} className="pvx-fold">
        <div className="pvx-vmore" data-cli-details={provider}>
          {usable && (
            <div className="cli-adv-line">
              <span>{t("settings.providers.versions.path")}</span>
              {v.binaryPath ? <span className="cli-mono cli-row-path">{v.binaryPath}</span> : !method && <span>{t("settings.providers.versions.unreadable")}</span>}
              {method && <span className="st-tag">{method}</span>}
            </div>
          )}
          {waits && (
            <div className="cli-adv-line">
              <span>{waits}</span>
            </div>
          )}
          {binary ? (
            <CliAdvanced v={v} store={store} />
          ) : (
            command && (
              <div className="cli-adv-line">
                <span>{t("settings.cli.advanced.terminal")}</span>
                <CommandPill command={command} />
              </div>
            )
          )}
          {!usable && !command && !binary && (
            <div className="cli-adv-line">
              <span>{t("settings.setup.say.missingUnknown")}</span>
            </div>
          )}
        </div>
      </Fold>
      <Fold open={!!error && !working} className="pvx-fold">
        {error && <LineError error={error} command={command} onRetry={retry} />}
      </Fold>
      {working && <CliProgress />}
    </div>
  );
}
