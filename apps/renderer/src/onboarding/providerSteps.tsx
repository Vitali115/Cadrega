import { useEffect, useId, useState, type ReactNode } from "react";
import type { Client } from "@cadrega/client";
import type { ModelCatalog, ProviderVersion, VersionedProvider } from "@cadrega/contracts";
import { t as translate, useT } from "../i18n";
import { ProviderRelief } from "../ProviderRelief";
import { Icon } from "../ui";
import {
  CliProgress,
  CommandPill,
  CopyCommand,
  LineError,
  LoginCode,
  MISTRAL_SETUP,
  PLAN_NAMES,
  SIGN_IN,
  attemptOf,
  cliCommand,
  deviceName,
  installCommandOf,
  loginCommandOf,
  phaseLabel,
  providerName,
  rowState,
  useProviderSetup,
  type RowState,
} from "../settings/cliParts";

/**
 * The welcome's second step: the providers one row each, and the view that connects one of them.
 * Both read the engine every page shares (settings/cliParts.tsx `useProviderSetup`): an install is
 * the core's own `provider.cli.update`, a sign-in the provider's own page (and the code it ends
 * with), a key is saved as Claude's account. Nothing here is timed or pretended: a row says
 * «Collegato» when the catalog lists its models.
 */

type Pid = VersionedProvider;
/** The three Cadrega signs in with the person's own account, in the order the welcome shows them. */
export const MAIN: readonly Pid[] = ["codex", "claude", "antigravity"];
/** The ones that sign in from their own command (Mistral Vibe's: `vibe-acp --setup`, an account or an API key). */
export const OTHERS: readonly Pid[] = ["opencode", "mistral", "grok", "meta"];
export const ORDER: readonly Pid[] = [...MAIN, ...OTHERS];

/** Whose account a provider signs in with, as its row says it under its name. */
export function vendorName(provider: Pid, t: typeof translate = translate) {
  switch (provider) {
    case "codex":
      return "ChatGPT";
    case "claude":
      return "Anthropic";
    case "antigravity":
      return "Google";
    case "grok":
      return "xAI";
    case "meta":
      return "Meta";
    case "mistral":
      return "Mistral AI";
    default:
      return t("settings.welcome.vendor.terminal");
  }
}
/** Claude's runtime is Cadrega's own where the core carries it: there, but no command on this computer. */
export const builtIn = (v: ProviderVersion | undefined) => v?.via === "cadrega" && v.runtimeAvailable !== false;

export const Check = ({ label }: { label: string }) => (
  <span className="wel-ok" role="img" aria-label={label}>
    <Icon name="check" />
  </span>
);

/** What a row is doing now, where its action was: a command being changed, a sign-in waiting for its page. */
function useRowLive(client: Client, provider: Pid, v: ProviderVersion | undefined) {
  const { doing, errors, logins } = useProviderSetup(client);
  const busy = doing[provider],
    working = !!v?.updating || busy === "install" || busy === "update" || busy === "copy" || busy === "refresh" || busy === "check",
    mine = attemptOf(logins, provider),
    signing = mine?.status === "pending",
    // Between a press and what follows it (a page being opened, an account read again, a sign-in being called off).
    connecting = !working && !signing && (busy === "signin" || busy === "key" || busy === "work" || mine?.status === "completed"),
    failed = !working && !signing && (!!errors[provider] || mine?.status === "failed" || v?.updatePhase === "error");
  return { busy, working, mine, signing, connecting, failed };
}

function PickRow({
  client,
  provider,
  v,
  catalog,
  chosen,
  named,
  waiting,
  onPick,
  onOpen,
}: {
  client: Client;
  provider: Pid;
  v: ProviderVersion | undefined;
  catalog: Pick<ModelCatalog, "models">;
  chosen: boolean;
  /** The provider the person named on the way here, not connected yet: its row is pointed out. */
  named: boolean;
  waiting: boolean;
  onPick: (provider: Pid) => void;
  onOpen: (provider: Pid) => void;
}) {
  const t = useT();
  const state = rowState(provider, v, catalog),
    ready = state === "ready" || state === "old",
    live = useRowLive(client, provider, v);
  const vendor = vendorName(provider, t);
  const status = ready
    ? t("settings.welcome.pick.connected")
    : live.failed
      ? t("settings.welcome.pick.failed")
      : state === "auth"
        ? builtIn(v)
          ? t("settings.welcome.pick.builtIn")
          : t("settings.welcome.pick.installed")
        : "";
  // The one word of what a press does: sign in where the command is there, install where the core can, else the way by hand.
  const action = state === "auth" ? (SIGN_IN.includes(provider) ? t("settings.welcome.pick.signIn") : t("settings.welcome.pick.configure")) : v?.canInstall ? t("settings.welcome.pick.install") : t("settings.welcome.pick.configure");
  let end: ReactNode;
  if (waiting) end = <span className="cli-spin" />;
  else if (ready) end = chosen ? <Check label={t("settings.welcome.pick.connected")} /> : t("settings.welcome.pick.choose");
  else if (live.working)
    end = (
      <>
        <span className="cli-spin" />
        {phaseLabel(v, live.busy, t)}
      </>
    );
  else if (live.signing || live.connecting)
    end = (
      <>
        <span className="cli-spin" />
        {t("settings.welcome.pick.signing")}
      </>
    );
  else
    end = (
      <>
        {action}
        <Icon name="right" />
      </>
    );
  return (
    <button
      type="button"
      className={`wel-row${named && !chosen ? " is-named" : ""}`}
      data-wel-provider={provider}
      data-state={live.working ? "updating" : live.signing ? "signing" : state}
      aria-pressed={chosen}
      disabled={waiting}
      onClick={() => (ready ? onPick(provider) : onOpen(provider))}
    >
      <ProviderRelief provider={provider} size={32} />
      <span className="wel-info">
        <b>{providerName(provider)}</b>
        <small>{waiting ? t("settings.setup.phase.checking") : [vendor, status].filter(Boolean).join(" · ")}</small>
      </span>
      <span className="wel-end">{end}</span>
    </button>
  );
}

/** «Scegli un provider»: Codex, Claude and Gemini, then the others one row away. */
export function ProviderPick({
  client,
  versions,
  catalog,
  chosen,
  named,
  expanded,
  waiting,
  onExpanded,
  onPick,
  onOpen,
}: {
  client: Client;
  versions: readonly ProviderVersion[];
  catalog: Pick<ModelCatalog, "models">;
  /** The provider new chats start with: its row is the one pressed. */
  chosen: Pid | undefined;
  named?: Pid;
  expanded: boolean;
  /** The computer is being looked at: nothing is said of a row yet. */
  waiting: boolean;
  onExpanded: (open: boolean) => void;
  onPick: (provider: Pid) => void;
  onOpen: (provider: Pid) => void;
}) {
  const t = useT();
  const row = (id: Pid) => (
    <PickRow key={id} client={client} provider={id} v={versions.find((v) => v.provider === id)} catalog={catalog} chosen={id === chosen} named={id === named} waiting={waiting} onPick={onPick} onOpen={onOpen} />
  );
  return (
    <div className={`wel-stack wel-picker${expanded ? " is-extra" : ""}`} data-wel-list="providers">
      {MAIN.map(row)}
      <button type="button" className="wel-more" aria-expanded={expanded} data-wel-act="others" onClick={() => onExpanded(!expanded)}>
        {t("settings.welcome.pick.others")}
        <span className="wel-marks" aria-hidden="true">
          {!expanded && OTHERS.map((id) => <ProviderRelief key={id} provider={id} size={19} />)}
        </span>
        <Icon name="down" />
      </button>
      {expanded && OTHERS.map(row)}
    </div>
  );
}

/** A step of the way in: done, under way, or its number. */
function Method({ n, title, status, done, busy, children }: { n: number; title: string; status: ReactNode; done: boolean; busy: boolean; children?: ReactNode }) {
  const t = useT();
  return (
    <div className="wel-method" data-wel-method={n} data-state={done ? "done" : busy ? "busy" : "todo"}>
      {done ? <Check label={t("settings.welcome.state.ready")} /> : busy ? <span className="cli-spin" /> : <span className="wel-number">{n}</span>}
      <span className="wel-method-title">{title}</span>
      <span className="wel-method-status">{status}</span>
      {children}
      {busy && <CliProgress />}
    </div>
  );
}

/**
 * «Collega Codex»: the two things between a provider and its models (what runs it, the sign-in),
 * each done from here by the engine, with the code to paste, Claude's key and what the core
 * refused said where they belong. `onBack` goes back to the list; the sheet leaves this view by
 * itself once the catalog lists the provider's models.
 */
export function ProviderConnect({ client, provider, v, catalog, onBack }: { client: Client; provider: Pid; v: ProviderVersion | undefined; catalog: Pick<ModelCatalog, "models">; onBack: () => void }) {
  const t = useT();
  const { setup, errors, codes, keys } = useProviderSetup(client);
  const live = useRowLive(client, provider, v);
  const { busy, working, mine, signing, connecting } = live;
  /** What is going on between a press and what follows it, in a word. */
  const between = mine?.status === "cancelled" ? t("settings.welcome.detail.access.wait") : busy === "signin" && !mine ? t("settings.welcome.detail.access.opening") : t("settings.welcome.detail.access.connecting");
  const state: RowState = rowState(provider, v, catalog),
    ready = state === "ready" || state === "old",
    has = state !== "missing",
    canSign = SIGN_IN.includes(provider),
    name = providerName(provider),
    plan = PLAN_NAMES[provider] ?? name,
    device = deviceName(t),
    integrated = builtIn(v);
  const keyOpen = provider === "claude" && !!keys[provider] && !signing && !ready;
  const [key, setKey] = useState("");
  const form = useId();
  // The key's field is put away with the view: opened again, it is empty.
  useEffect(() => () => setup.keyField(provider, false), [setup, provider]);
  const refused = !working && v?.updatePhase === "error" ? v.updateError : undefined;
  const error =
    errors[provider] ?? mine?.notice ?? (mine?.status === "failed" ? mine.error || t("settings.welcome.error.signIn") : undefined) ?? (refused ? t("settings.welcome.error.install", { error: refused }) : undefined);
  const install = () => void setup.install(provider);
  const retryInstall = () => void setup.retryInstall(provider);
  const signIn = () => void setup.signIn(provider);
  const recheck = () => void setup.recheck(provider);
  const retry = mine?.status === "failed" ? signIn : has ? (canSign ? signIn : recheck) : v?.canInstall ? retryInstall : recheck;

  const say = keyOpen
    ? t("settings.welcome.detail.say.key")
    : !canSign
      ? has
        ? t("settings.welcome.detail.say.terminal", { name })
        : v?.canInstall
          ? t("settings.welcome.detail.say.terminalInstall", { name, device })
          : t("settings.welcome.detail.say.byHand", { name })
      : integrated
        ? t("settings.welcome.detail.say.builtIn", { name, plan })
        : has
          ? t("settings.welcome.detail.say.signIn", { name, plan, device })
          : v?.canInstall
            ? t("settings.welcome.detail.say.install", { name, plan, device })
            : t("settings.welcome.detail.say.byHand", { name });

  const cliStatus = has
    ? integrated
      ? t("settings.welcome.pick.builtIn")
      : v?.installed
        ? t("settings.welcome.detail.cli.installedAt", { version: v.installed })
        : t("settings.welcome.detail.cli.installed")
    : working
      ? phaseLabel(v, busy, t)
      : v?.canInstall
        ? t("settings.welcome.detail.cli.toInstall")
        : t("settings.welcome.detail.cli.toDetect");
  const accessStatus = ready
    ? t("settings.welcome.pick.connected")
    : signing
      ? t(mine?.requiresCode ? "settings.welcome.detail.access.code" : "settings.welcome.detail.access.browser")
      : connecting
        ? between
        : has && working
          ? phaseLabel(v, busy, t)
          : has
            ? t("settings.welcome.detail.access.todo")
            : t("settings.welcome.detail.access.afterInstall");

  // By hand: the command that installs it, or the one that signs it in, to copy into the Terminal
  // (Mistral Vibe's own installer and `vibe-acp --setup` where the core names none).
  const byHand = !has ? (v?.canInstall ? null : (installCommandOf(provider, v) ?? null)) : !canSign ? (loginCommandOf(provider, v) ?? null) : null;
  // Mistral Vibe signs in with an account or an API key: the key's way is said beside its command.
  const keyWay = provider === "mistral" && has && !ready && !working;

  let primary: ReactNode;
  const pearl = "wel-button is-pearl";
  if (keyOpen)
    primary = (
      <button type="submit" form={form} className={pearl} disabled={!!busy || !key.trim()} data-wel-act="key-save">
        {busy === "key" ? t("settings.welcome.detail.access.connecting") : t("settings.welcome.detail.act.connect", { name })}
      </button>
    );
  else if (ready)
    primary = (
      <button type="button" className={pearl} data-wel-act="done" onClick={onBack}>
        {t("settings.welcome.act.continue")}
        <Icon name="forward" className="wel-arrow" />
      </button>
    );
  else if (working)
    primary = (
      <button type="button" className={pearl} disabled>
        {phaseLabel(v, busy, t)}
      </button>
    );
  else if (signing && mine)
    primary = (
      <button type="button" className={pearl} disabled={!mine.authUrl} data-login-act="reopen" onClick={() => setup.reopen(mine.key)}>
        {t("settings.welcome.detail.act.reopen")}
        <Icon name="external" />
      </button>
    );
  else if (connecting)
    primary = (
      <button type="button" className={pearl} disabled>
        {between}
      </button>
    );
  else if (!has)
    primary = v?.canInstall ? (
      <button type="button" className={pearl} data-wel-act="install" onClick={install}>
        {t("settings.welcome.detail.act.install", { name })}
      </button>
    ) : (
      <button type="button" className={pearl} data-wel-act="recheck" onClick={recheck}>
        {t("settings.welcome.detail.act.detect")}
      </button>
    );
  else
    primary = canSign ? (
      <button type="button" className={pearl} data-wel-act="signin" onClick={signIn}>
        {t("settings.welcome.detail.act.signInWith", { plan })}
        <Icon name="external" />
      </button>
    ) : (
      <button type="button" className={pearl} data-wel-act="recheck" onClick={recheck}>
        {t("settings.welcome.detail.act.verify")}
      </button>
    );

  const quiet =
    signing && mine ? (
      <button type="button" className="wel-quiet" disabled={!!busy} data-login-act="cancel" onClick={() => void setup.cancelSignIn(mine.key, provider)}>
        {t("common.cancel")}
      </button>
    ) : provider === "claude" && !working && !connecting && !ready ? (
      <button type="button" className="wel-quiet" data-wel-act="key" onClick={() => setup.keyField(provider, !keyOpen)}>
        {keyOpen ? t("settings.welcome.detail.act.useAccount") : t("settings.welcome.detail.act.useKey")}
      </button>
    ) : (
      <button type="button" className="wel-quiet" data-wel-act="list" onClick={onBack}>
        {t("settings.welcome.detail.act.backToList")}
      </button>
    );

  return (
    <>
      <div className="wel-step">
        <section className="wel-page is-detail" data-wel-page="connect" data-wel-connect={provider} data-state={working ? "updating" : signing ? "signing" : state}>
          <div className="wel-mark-large">
            <ProviderRelief provider={provider} size={78} />
          </div>
          <h1 id="wel-title" tabIndex={-1}>
            {keyOpen ? t("settings.welcome.detail.keyTitle") : t("settings.welcome.detail.title", { name })}
          </h1>
          <p className="wel-deck">{say}</p>
          {keyOpen ? (
            <form
              id={form}
              className="wel-key"
              onSubmit={(event) => {
                event.preventDefault();
                if (key.trim() && !busy) void setup.saveKey(key, provider);
              }}
            >
              <Icon name="lock" />
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                maxLength={4096}
                autoFocus
                placeholder={t("settings.welcome.detail.keyPlaceholder")}
                aria-label={t("settings.welcome.detail.keyAria")}
                value={key}
                disabled={!!busy}
                onChange={(event) => setKey(event.target.value)}
              />
            </form>
          ) : (
            <div className="wel-stack wel-methods">
              <Method n={1} title={integrated ? name : t("settings.welcome.row.cli", { name })} status={cliStatus} done={has} busy={!has && working} />
              <Method
                n={2}
                title={canSign ? t("settings.welcome.detail.step.access", { plan }) : t("settings.welcome.detail.step.terminal")}
                status={
                  <>
                    {accessStatus}
                    {signing && mine?.authUrl && <CopyCommand command={mine.authUrl} className="wel-copy" say={t("settings.welcome.detail.copyLink")} />}
                  </>
                }
                done={ready}
                busy={signing || connecting || (has && working)}
              />
            </div>
          )}
          {!keyOpen && signing && mine?.requiresCode && (
            <div className="wel-under">
              <LoginCode attempt={mine} code={codes[mine.key] ?? ""} busy={!!busy} onCode={(code) => setup.setCode(mine.key, code)} onComplete={() => void setup.completeSignIn(mine.key, provider)} />
            </div>
          )}
          {!keyOpen && byHand && !working && (
            <div className="wel-under wel-terminal">
              <span>{t(has ? "settings.welcome.detail.terminal.signIn" : "settings.welcome.detail.terminal.install")}</span>
              <CommandPill command={byHand} />
            </div>
          )}
          {!keyOpen && keyWay && (
            <p className="wel-under wel-note" data-wel-key-way={MISTRAL_SETUP.apiKey}>
              {t("settings.providers.others.mistralKey")}
            </p>
          )}
          {error && !working && (
            <div className="wel-under">
              <LineError error={error} command={refused || (errors[provider] && !has) ? (v ? cliCommand(v) : null) : null} onRetry={keyOpen ? undefined : retry} />
            </div>
          )}
        </section>
      </div>
      <footer className="wel-actions">
        {primary}
        {quiet}
      </footer>
    </>
  );
}
