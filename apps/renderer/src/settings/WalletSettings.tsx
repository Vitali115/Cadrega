import { useEffect, useState, type CSSProperties } from "react";
import type { Client } from "@cadrega/client";
import {
  APP_PROVIDERS,
  WALLET_CATALOG,
  type Command,
  type Conversation,
  type WalletActivity,
  type WalletCandidate,
  type WalletCatalogEntry,
  type WalletConnection,
  type WalletImportResult,
  type WalletProbe,
} from "@cadrega/contracts";
import { formatDate, t, tPlural, useT } from "../i18n";
import { sameItems, useCell, useCellSelector } from "../ui";
import { Advanced, Button, Dialog, Field, Group, Page, Row, Status, Switch } from "./controls";
import { walletStore } from "./walletStore";
import "./wallet.css";

const FALLBACK_COLORS = ["#4f5d75", "#5b6c8f", "#3f6c6b", "#6d5d8f", "#7a5c4f", "#4d6b4f"];
function cardColor(connection: Pick<WalletConnection, "color" | "catalogId" | "slug">) {
  if (connection.color) return connection.color;
  const known = WALLET_CATALOG.find((entry) => entry.id === connection.catalogId);
  if (known) return known.color;
  let hash = 0;
  for (const char of connection.slug) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return FALLBACK_COLORS[hash % FALLBACK_COLORS.length]!;
}
const initial = (label: string) => [...label.trim()][0]?.toUpperCase() ?? "?";
const when = (at: number) => formatDate(at, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
/** A card's state in a few words, in the language in use. */
const statusWords = (status: WalletConnection["status"]) => t(`settings.wallet.status.${status}`);
const STATUS_TONE: Record<WalletConnection["status"], "on" | "pending" | "off" | "warn"> = {
  ready: "on",
  "signing-in": "pending",
  "needs-login": "warn",
  "needs-secret": "warn",
  paused: "off",
};
const accessWords = (access: WalletCatalogEntry["access"]) => t(`settings.wallet.access.${access}`);
const failure = (error: unknown) => String(error).replace(/^Error: /, "");
const secretLabel = (name: string) => {
  const [kind, ...rest] = name.split(":");
  const what = rest.join(":");
  return kind === "header" ? t("settings.wallet.secret.header", { name: what }) : kind === "env" ? what : kind === "arg" ? t("settings.wallet.secret.arg", { n: Number(what) + 1 }) : t("settings.wallet.secret.address", { name: what });
};
const addressOf = (connection: Pick<WalletConnection, "transport">) =>
  connection.transport.kind === "http" ? connection.transport.url.replace(/\{\{secret:[^}]+\}\}/g, "•••") : [connection.transport.command, ...connection.transport.args].join(" ").replace(/\{\{secret:[^}]+\}\}/g, "•••");

/**
 * Connect (docs/wallet.md). One card per sign-in, on top because that is
 * what the page is for. No value ever comes back here: a key goes in through a field
 * and is only ever named again.
 */
/** The folders of the chats with a project, each once, sorted: the roots a connection can be given. */
const walletRoots = (conversations: readonly Conversation[]) =>
  [...new Set(conversations.filter((c) => !c.bot && !c.projectless).map((c) => c.cwd))].sort();

export function WalletSettings({ client }: { client: Client }) {
  useT();
  const store = walletStore(client);
  const snapshot = useCell(store.state);
  // The chats' project folders, sorted: drawn again when one comes or goes, not at every chat's change.
  const roots = useCellSelector(client.conversations, walletRoots, sameItems);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [candidates, setCandidates] = useState<WalletCandidate[] | null>(null);
  const request = <T,>(command: Command) => client.request<T>(command);
  const guarded = async <T,>(work: () => Promise<T>) => {
    setError("");
    try {
      return await work();
    } catch (e) {
      setError(failure(e));
      return undefined;
    }
  };
  const scan = () => guarded(async () => setCandidates(await request<WalletCandidate[]>({ method: "wallet.scan" })));

  useEffect(() => {
    void store.refresh().catch((e) => setError(failure(e)));
    void scan();
  }, [store]);

  const connections = snapshot?.connections ?? [];
  const opened = connections.find((connection) => connection.id === open);

  const addFromCatalog = (entry: WalletCatalogEntry) =>
    guarded(async () => {
      // A card still waiting is the one to finish: a second click must not make another.
      const waiting = connections.find((connection) => connection.catalogId === entry.id && connection.status !== "ready" && connection.status !== "paused");
      if (waiting) {
        setOpen(waiting.id);
        return;
      }
      const added = await request<WalletConnection>({
        method: "wallet.add",
        connection: { label: entry.label, transport: { kind: "http", url: entry.url }, auth: "oauth", catalogId: entry.id, color: entry.color },
      });
      setOpen(added.id);
      if (entry.access === "signin") await request({ method: "wallet.signIn", id: added.id });
    });
  const shown = WALLET_CATALOG.filter((entry) => entry.label.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <Page title="Wallet" description={t("settings.wallet.description")}>
      {snapshot && !snapshot.available && (
        <p className="wl-note is-warn">{t("settings.wallet.noVault")}</p>
      )}
      <div className="wl-deck" data-setting="wallet-cards">
        {connections.map((connection) => (
          <button key={connection.id} type="button" className={`wl-card is-${connection.status}`} style={{ "--wl-color": cardColor(connection) } as CSSProperties} onClick={() => setOpen(connection.id)}>
            <span className="wl-card-mark">{initial(connection.label)}</span>
            <span className="wl-card-state">
              <i />
              {statusWords(connection.status)}
            </span>
            <span className="wl-card-name">
              {connection.label}
              {connection.identity && <em>{connection.identity}</em>}
            </span>
            <span className="wl-card-meta">
              {connection.tools.length ? tPlural("settings.wallet.card.tools", connection.tools.length) : t(connection.transport.kind === "stdio" ? "settings.wallet.card.local" : "settings.wallet.card.service")}
              {connection.blockedTools.length ? ` · ${t("settings.wallet.card.blocked", { count: connection.blockedTools.length })}` : ""}
              {connection.source ? ` · ${t("settings.wallet.card.from", { source: connection.source })}` : ""}
            </span>
          </button>
        ))}
        {!connections.length && snapshot && (
          <div className="wl-card is-empty">
            <span className="wl-card-name">{t("settings.wallet.first.title")}</span>
            <span className="wl-card-meta">{t("settings.wallet.first.text")}</span>
          </div>
        )}
      </div>

      {error && <p className="wl-note is-warn">{error}</p>}

      <ImportGroup client={client} candidates={candidates} onDone={scan} onError={setError} />

      <Group
        title={t("settings.wallet.add.title")}
        actions={<input className="st-input wl-search" placeholder={t("settings.wallet.search.placeholder")} aria-label={t("settings.wallet.search.aria")} value={query} onChange={(e) => setQuery(e.target.value)} />}
        plain
      >
        <div className="wl-catalog" data-setting="wallet-catalog">
          {shown.map((entry) => {
            const count = connections.filter((connection) => connection.catalogId === entry.id).length;
            return (
              <button key={entry.id} type="button" className="wl-tile" title={entry.hint} onClick={() => void addFromCatalog(entry)}>
                <span className="wl-tile-mark" style={{ background: entry.color }}>{initial(entry.label)}</span>
                <span className="wl-tile-copy">
                  <span>{entry.label}</span>
                  <small>{count ? (count === 1 ? t("settings.wallet.catalog.inWallet") : t("settings.wallet.catalog.count", { count })) : accessWords(entry.access)}</small>
                </span>
              </button>
            );
          })}
        </div>
      </Group>

      <Advanced title={t("settings.wallet.byHand.title")} hint={t("settings.wallet.byHand.hint")}>
        <ByHand client={client} onAdded={(id) => setOpen(id)} onError={setError} />
      </Advanced>

      {opened && <CardSheet client={client} connection={opened} roots={roots} onClose={() => setOpen(null)} onRemoved={(unconfirmed) => { setOpen(null); void scan(); if (unconfirmed) setError(t("settings.wallet.removedUnconfirmed")); }} />}
    </Page>
  );
}

export function ImportGroup({ client, candidates, onDone, onError }: { client: Client; candidates: WalletCandidate[] | null; onDone: () => void; onError: (message: string) => void }) {
  const t = useT();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [cleanUp, setCleanUp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<WalletImportResult | null>(null);
  if (!candidates) return null;
  const fresh = candidates.filter((candidate) => !candidate.duplicateOf);
  if (!fresh.length && !done) return null;
  const toggle = (key: string) => {
    const next = new Set(picked);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setPicked(next);
  };
  const removable = fresh.filter((candidate) => picked.has(candidate.key) && candidate.removable);
  const run = async () => {
    setBusy(true);
    try {
      const result = await client.request<WalletImportResult>({
        method: "wallet.import",
        keys: [...picked],
        remove: cleanUp ? removable.map((candidate) => candidate.key) : [],
      });
      setDone(result);
      setPicked(new Set());
      setCleanUp(false);
      onDone();
    } catch (e) {
      onError(failure(e));
    } finally {
      setBusy(false);
    }
  };
  const inClear = fresh.filter((candidate) => candidate.secretsInClear.length).length;
  return (
    <Group
      title={t("settings.wallet.import.title")}
      description={inClear ? tPlural("settings.wallet.import.inClear", inClear) : t("settings.wallet.import.description")}
      actions={fresh.length ? <Button variant="primary" disabled={!picked.size || busy} onClick={() => void run()}>{busy ? t("settings.wallet.import.busy") : picked.size ? t("settings.wallet.import.count", { count: picked.size }) : t("settings.wallet.import.label")}</Button> : undefined}
    >
      {fresh.map((candidate) => (
        <Row
          key={candidate.key}
          leading={<input type="checkbox" className="wl-check" aria-label={t("settings.wallet.import.aria", { name: candidate.name })} checked={picked.has(candidate.key)} onChange={() => toggle(candidate.key)} />}
          title={candidate.name}
          description={<span className="wl-candidate">{candidate.source} · {addressOf(candidate)}</span>}
          control={
            // Sending a variable of this computer to a server outranks a key already in a file.
            candidate.fromEnv.length ? (
              <Status tone="warn" title={candidate.secretsInClear.length
                ? t("settings.wallet.import.env.tipClear", { vars: candidate.fromEnv.join(", "), secrets: candidate.secretsInClear.map(secretLabel).join(", ") })
                : t("settings.wallet.import.env.tip", { vars: candidate.fromEnv.join(", ") })}>{t("settings.wallet.import.env.label", { name: candidate.fromEnv[0]! })}</Status>
            ) : candidate.secretsInClear.length ? (
              <Status tone="warn" title={candidate.secretsInClear.map(secretLabel).join(", ")}>{t("settings.wallet.import.inClearLabel")}</Status>
            ) : candidate.missing.length ? (
              <Status tone="off" title={candidate.missing.map(secretLabel).join(", ")}>{t("settings.wallet.import.missing")}</Status>
            ) : candidate.disabled ? (
              <Status tone="off">{t("settings.wallet.import.disabled")}</Status>
            ) : undefined
          }
        />
      ))}
      {!!removable.length && (
        <Row
          id="wallet-clean"
          title={t("settings.wallet.import.clean.title")}
          description={t("settings.wallet.import.clean.description")}
          control={<Switch label={t("settings.wallet.import.clean.title")} checked={cleanUp} onChange={setCleanUp} />}
        />
      )}
      {done && (
        <p className="wl-note">
          {t("settings.wallet.import.done.imported", { count: done.imported.length })}
          {done.cleaned.map((entry) => ` ${t("settings.wallet.import.done.cleaned", { path: entry.path, backup: entry.backup })}`).join("")}
          {done.failed.length ? ` ${t("settings.wallet.import.done.failed", { count: done.failed.length, error: done.failed[0]!.error })}` : ""}
        </p>
      )}
    </Group>
  );
}

export function ByHand({ client, onAdded, onError }: { client: Client; onAdded: (id: string) => void; onError: (message: string) => void }) {
  const t = useT();
  const [url, setUrl] = useState("");
  const [probe, setProbe] = useState<WalletProbe | null>(null);
  const [label, setLabel] = useState("");
  const [command, setCommand] = useState("");
  const [env, setEnv] = useState("");
  const [busy, setBusy] = useState(false);
  const guarded = async (work: () => Promise<void>) => {
    setBusy(true);
    onError("");
    try {
      await work();
    } catch (e) {
      onError(failure(e));
    } finally {
      setBusy(false);
    }
  };
  const probeWords = probe && (probe.reachable ? (probe.access === "unknown" && probe.detail) || t(`settings.wallet.probe.${probe.access}`) : probe.detail);
  const addRemote = () =>
    guarded(async () => {
      const seen = probe?.url === url ? probe : await client.request<WalletProbe>({ method: "wallet.probe", url });
      setProbe(seen);
      if (!seen.reachable) return;
      const auth = seen.access === "none" ? "none" : seen.access === "token" ? "secrets" : "oauth";
      const added = await client.request<WalletConnection>({
        method: "wallet.add",
        connection: { label: label.trim() || new URL(url).hostname.replace(/^mcp\./, "").split(".")[0]!, transport: { kind: "http", url }, auth },
      });
      if (seen.access === "signin") await client.request({ method: "wallet.signIn", id: added.id });
      setUrl("");
      setLabel("");
      setProbe(null);
      onAdded(added.id);
    });
  const addLocal = () =>
    guarded(async () => {
      const [program, ...args] = command.trim().split(/\s+/);
      if (!program) return;
      const secrets = Object.fromEntries(
        env
          .split("\n")
          .map((line) => /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line))
          .filter((match): match is RegExpExecArray => !!match)
          .map((match) => [`env:${match[1]}`, match[2]!.trim()]),
      );
      const hasSecrets = Object.keys(secrets).length > 0;
      const added = await client.request<WalletConnection>({
        method: "wallet.add",
        connection: { label: label.trim() || program.split("/").pop()!, transport: { kind: "stdio", command: program, args }, auth: hasSecrets ? "secrets" : "none", ...(hasSecrets ? { secrets } : {}) },
      });
      setCommand("");
      setEnv("");
      setLabel("");
      onAdded(added.id);
    });
  return (
    <div className="wl-byhand">
      <Field label={t("settings.wallet.byHand.name")}>
        <input className="st-input" placeholder={t("settings.wallet.byHand.optional")} maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} />
      </Field>
      <Field label={t("settings.wallet.byHand.address")} hint={probeWords ?? undefined}>
        <div className="wl-inline">
          <input className="st-input" placeholder="https://mcp.example.com/mcp" spellCheck={false} value={url} onChange={(e) => { setUrl(e.target.value); setProbe(null); }} />
          <Button disabled={!url || busy} onClick={() => void addRemote()}>{t("settings.wallet.byHand.add")}</Button>
        </div>
      </Field>
      <Field label={t("settings.wallet.byHand.program")} hint={t("settings.wallet.byHand.programHint")}>
        <div className="wl-inline">
          <input className="st-input" placeholder="npx -y some-mcp-server" spellCheck={false} value={command} onChange={(e) => setCommand(e.target.value)} />
          <Button disabled={!command.trim() || busy} onClick={() => void addLocal()}>{t("settings.wallet.byHand.add")}</Button>
        </div>
      </Field>
      <Field label={t("settings.wallet.byHand.variables")} hint={t("settings.wallet.byHand.variablesHint")}>
        <textarea className="st-input wl-area" rows={2} spellCheck={false} value={env} onChange={(e) => setEnv(e.target.value)} />
      </Field>
    </div>
  );
}

const PROVIDER_LABELS: Record<string, string> = { claude: "Claude", codex: "Codex", grok: "Grok", meta: "Meta", antigravity: "Antigravity", opencode: "OpenCode", mistral: "Mistral Vibe" };

export function CardSheet({ client, connection, roots, onClose, onRemoved }: { client: Client; connection: WalletConnection; roots: string[]; onClose: () => void; onRemoved: (unconfirmed: boolean) => void }) {
  const t = useT();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [ownClient, setOwnClient] = useState({ id: "", secret: "" });
  const [activity, setActivity] = useState<WalletActivity[]>([]);
  const [removing, setRemoving] = useState(false);
  const entry = WALLET_CATALOG.find((item) => item.id === connection.catalogId);
  const remote = connection.transport.kind === "http";
  const request = async <T,>(command: Command) => {
    setBusy(true);
    setError("");
    try {
      return await client.request<T>(command);
    } catch (e) {
      setError(failure(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  const update = (patch: Extract<Command, { method: "wallet.update" }>["patch"]) => request({ method: "wallet.update", id: connection.id, patch });
  const signIn = async (client_?: { clientId: string; clientSecret?: string }) => {
    const answer = await request<{ error?: string; message?: string }>({ method: "wallet.signIn", id: connection.id, ...(client_ ? { client: client_ } : {}) });
    if (answer?.error && answer.message) setError(answer.message);
  };
  const saveSecret = async (changes: Record<string, string | null>) => {
    await request({ method: "wallet.secrets", id: connection.id, secrets: changes });
    setToken("");
    setValues({});
  };
  useEffect(() => {
    void client.request<WalletActivity[]>({ method: "wallet.activity", id: connection.id, limit: 20 }).then(setActivity, () => {});
  }, [client, connection.id, connection.calls]);
  const blocked = new Set(connection.blockedTools);
  // Measured on the live servers: where one click cannot work, the card does not offer it.
  const selfServe = !entry || entry.access === "signin";
  const needsClient = !selfServe || /OAuth client of yours/.test(connection.lastError ?? "");
  const named = [...new Set([...connection.missingSecrets, ...connection.secretNames])];
  const keepsToken = connection.auth !== "oauth" || connection.status !== "ready";

  return (
    <Dialog title={connection.identity ? `${connection.label} · ${connection.identity}` : connection.label} onCancel={onClose} onSubmit={onClose} actions={<Button variant="primary" type="submit">{t("settings.wallet.sheet.done")}</Button>}>
      <div className="wl-sheet">
        <p className="wl-address" title={addressOf(connection)}>{addressOf(connection)}</p>
        <div className="wl-line">
          <Status tone={STATUS_TONE[connection.status]}>{connection.status === "ready" && connection.issuer ? t("settings.wallet.sheet.signedInWith", { issuer: connection.issuer }) : statusWords(connection.status)}</Status>
          <span className="wl-line-actions">
            {connection.status === "signing-in" && <Button variant="ghost" onClick={() => void request({ method: "wallet.cancelSignIn", id: connection.id })}>{t("settings.wallet.sheet.cancel")}</Button>}
            {remote && connection.auth === "oauth" && connection.status !== "signing-in" && (selfServe || connection.status === "ready") && (
              <Button variant={connection.status === "ready" ? "secondary" : "primary"} icon="stSignIn" disabled={busy} onClick={() => void signIn()}>{t(connection.status === "ready" ? "settings.wallet.sheet.signInAgain" : "settings.wallet.sheet.signIn")}</Button>
            )}
            {remote && connection.auth === "oauth" && connection.status === "ready" && <Button variant="ghost" icon="stSignOut" disabled={busy} onClick={() => void request({ method: "wallet.signOut", id: connection.id })}>{t("settings.wallet.sheet.signOut")}</Button>}
          </span>
        </div>
        {(error || connection.lastError) && <p className="wl-note is-warn">{error || connection.lastError}</p>}
        {entry?.hint && connection.status !== "ready" && <p className="wl-note">{entry.hint}</p>}

        {remote && keepsToken && (
          <Field label={t(connection.auth === "oauth" && selfServe ? "settings.wallet.sheet.orToken" : "settings.wallet.sheet.token")} hint={t("settings.wallet.sheet.tokenHint")}>
            <div className="wl-inline">
              <input className="st-input" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
              <Button disabled={!token.trim() || busy} onClick={() => void saveSecret({ "header:Authorization": `Bearer ${token.trim()}` })}>{t("settings.wallet.sheet.save")}</Button>
            </div>
          </Field>
        )}
        {remote && needsClient && connection.status !== "ready" && (
          <Advanced title={t("settings.wallet.sheet.ownClient.title")} hint={t("settings.wallet.sheet.ownClient.hint", { url: "http://127.0.0.1:47318/callback" })}>
            <div className="wl-byhand">
              <Field label={t("settings.wallet.sheet.ownClient.id")}><input className="st-input" spellCheck={false} value={ownClient.id} onChange={(e) => setOwnClient({ ...ownClient, id: e.target.value })} /></Field>
              <Field label={t("settings.wallet.sheet.ownClient.secret")} hint={t("settings.wallet.sheet.ownClient.optional")}><input className="st-input" type="password" autoComplete="off" value={ownClient.secret} onChange={(e) => setOwnClient({ ...ownClient, secret: e.target.value })} /></Field>
              <Button disabled={!ownClient.id.trim() || busy} onClick={() => void signIn({ clientId: ownClient.id.trim(), ...(ownClient.secret.trim() ? { clientSecret: ownClient.secret.trim() } : {}) })}>{t("settings.wallet.sheet.ownClient.signIn")}</Button>
            </div>
          </Advanced>
        )}
        {!!named.length && (
          <Field label={t("settings.wallet.sheet.keys.label")} hint={t("settings.wallet.sheet.keys.hint")}>
            <div className="wl-secrets">
              {named.map((name) => (
                <div className="wl-inline" key={name}>
                  <span className={`wl-secret-name${connection.missingSecrets.includes(name) ? " is-missing" : ""}`}>{secretLabel(name)}</span>
                  <input className="st-input" type="password" autoComplete="off" placeholder={connection.missingSecrets.includes(name) ? t("settings.wallet.sheet.keys.missing") : "••••••••"} value={values[name] ?? ""} onChange={(e) => setValues({ ...values, [name]: e.target.value })} />
                  <Button disabled={!values[name]?.trim() || busy} onClick={() => void saveSecret({ [name]: values[name]!.trim() })}>{t("settings.wallet.sheet.save")}</Button>
                </div>
              ))}
            </div>
          </Field>
        )}

        <div className="st-card wl-rules">
          <Row title={t("settings.wallet.sheet.on.title")} description={t("settings.wallet.sheet.on.description")} control={<Switch label={t("settings.wallet.sheet.on.title")} checked={connection.enabled} onChange={(enabled) => void update({ enabled })} />} />
          <Row
            title={t("settings.wallet.sheet.account.title")}
            description={t("settings.wallet.sheet.account.description")}
            control={
              <input
                key={connection.identity ?? ""}
                className="st-input wl-identity"
                aria-label={t("settings.wallet.sheet.account.title")}
                placeholder={t("settings.wallet.sheet.account.placeholder")}
                maxLength={80}
                defaultValue={connection.identity ?? ""}
                onBlur={(e) => {
                  const identity = e.target.value.trim();
                  if (identity !== (connection.identity ?? "")) void update({ identity: identity || null });
                }}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  e.currentTarget.blur();
                }}
              />
            }
          />
          {!connection.appId && <Row
            title={t("settings.wallet.sheet.agents.title")}
            description={t(connection.providers?.length ? "settings.wallet.sheet.agents.some" : "settings.wallet.sheet.agents.all")}
            control={
              <span className="wl-providers">
                {APP_PROVIDERS.map((provider) => {
                  const on = !connection.providers?.length || connection.providers.includes(provider);
                  return (
                    <button
                      key={provider}
                      type="button"
                      className={on ? "is-on" : ""}
                      aria-pressed={on}
                      onClick={() => {
                        const current = connection.providers?.length ? connection.providers : APP_PROVIDERS;
                        const next = on ? current.filter((entry) => entry !== provider) : [...current, provider];
                        if (next.length) void update({ providers: next.length === APP_PROVIDERS.length ? null : [...next] });
                      }}
                    >
                      {PROVIDER_LABELS[provider]}
                    </button>
                  );
                })}
              </span>
            }
          />}
          <Row title={t("settings.wallet.sheet.bots.title")} description={t("settings.wallet.sheet.bots.description")} control={<Switch label={t("settings.wallet.sheet.bots.title")} checked={connection.bots} onChange={(bots) => void update({ bots })} />} />
          <Row title={t("settings.wallet.sheet.roots.title")} description={connection.roots.length ? t("settings.wallet.sheet.roots.selected", { count: connection.roots.length }) : t("settings.wallet.sheet.roots.all")}>
            <div className="wl-roots">
              {roots.map((root) => (
                <label key={root} title={root}>
                  <input
                    type="checkbox"
                    className="wl-check"
                    checked={connection.roots.includes(root)}
                    onChange={(e) => void update({ roots: e.target.checked ? [...connection.roots, root] : connection.roots.filter((other) => other !== root) })}
                  />
                  {root.split("/").pop()}
                </label>
              ))}
              {connection.roots.filter((root) => !roots.includes(root)).map((root) => (
                <label key={root} title={root}>
                  <input type="checkbox" className="wl-check" checked onChange={() => void update({ roots: connection.roots.filter((other) => other !== root) })} />
                  {root.split("/").pop()}
                </label>
              ))}
            </div>
          </Row>
        </div>

        {!!connection.tools.length && (
          <Advanced title={t("settings.wallet.sheet.tools.title", { count: connection.tools.length })} hint={connection.onlyRead ? t("settings.wallet.sheet.tools.readOnly") : connection.blockedTools.length ? t("settings.wallet.sheet.tools.blocked", { count: connection.blockedTools.length }) : t("settings.wallet.sheet.tools.allAllowed")} lazy>
            <div className="wl-tool-actions">
              <Button variant={connection.onlyRead ? "secondary" : "ghost"} aria-pressed={connection.onlyRead} onClick={() => void update({ onlyRead: !connection.onlyRead })}>{t("settings.wallet.sheet.tools.onlyRead")}</Button>
              <Button variant="ghost" onClick={() => void update({ blockedTools: [], onlyRead: false })}>{t("settings.wallet.sheet.tools.allowAll")}</Button>
              <Button variant="ghost" icon="stRefresh" disabled={busy} onClick={() => void request({ method: "wallet.tools", id: connection.id })}>{t("settings.wallet.sheet.tools.readAgain")}</Button>
            </div>
            <p className="wl-note">{t("settings.wallet.sheet.tools.note")}</p>
            <div className="st-card">
              {connection.tools.map((tool) => (
                <Row
                  key={tool.name}
                  title={<>{tool.title ?? tool.name}{tool.readOnly && <small className="wl-read">{t("settings.wallet.sheet.tools.read")}</small>}</>}
                  {...(tool.description ? { description: <span className="wl-tool-description">{tool.description}</span> } : {})}
                  control={<Switch label={t("settings.wallet.sheet.tools.allow", { name: tool.name })} disabled={connection.onlyRead && !tool.readOnly} checked={!blocked.has(tool.name) && (!connection.onlyRead || tool.readOnly)} onChange={(allowed) => void update({ blockedTools: allowed ? connection.blockedTools.filter((name) => name !== tool.name) : [...connection.blockedTools, tool.name] })} />}
                />
              ))}
            </div>
          </Advanced>
        )}
        {!!activity.length && (
          <Advanced title={t("settings.wallet.sheet.calls.title")} hint={t("settings.wallet.sheet.calls.hint", { count: connection.calls })} lazy>
            <div className="wl-activity">
              {activity.filter((entry_) => !entry_.event).map((entry_, index) => (
                <div key={index}>
                  <span>{entry_.tool}</span>
                  <small>{entry_.outcome === "ok" ? "" : t(`settings.wallet.sheet.outcome.${entry_.outcome}`)}</small>
                  <time>{when(entry_.at)}</time>
                </div>
              ))}
            </div>
          </Advanced>
        )}
        <div className="wl-remove">
          {removing ? (
            <>
              <span>{t("settings.wallet.sheet.remove.confirm")}</span>
              <Button variant="ghost" onClick={() => setRemoving(false)}>{t("settings.wallet.sheet.remove.keep")}</Button>
              <Button variant="danger" disabled={busy} onClick={() => void request<{ unconfirmed?: boolean }>({ method: "wallet.remove", id: connection.id }).then((answer) => onRemoved(!!answer?.unconfirmed))}>{t("settings.wallet.sheet.remove.remove")}</Button>
            </>
          ) : (
            <Button variant="ghost" icon="stTrash" onClick={() => setRemoving(true)}>{t("settings.wallet.sheet.remove.button")}</Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
