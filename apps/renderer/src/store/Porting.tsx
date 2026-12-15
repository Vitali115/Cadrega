import { t, useT } from "../i18n";
import { useEffect, useMemo, useState } from "react";
import type { Client } from "@cadrega/client";
import { APP_PROVIDERS, WALLET_CATALOG, type WalletCandidate, type WalletCatalogEntry, type WalletConnection, type WalletConnector, type WalletImportResult } from "@cadrega/contracts";
import { Button, Dialog, Status } from "../settings/controls";
import { WALLET_LOGOS } from "../wallet/logos";
import { PROVIDER_NAMES, Tile } from "./parts";

const failure = (error: unknown) => String(error).replace(/^Error: /, "");
const addressOf = (candidate: WalletCandidate) => (candidate.transport.kind === "http" ? candidate.transport.url : [candidate.transport.command, ...candidate.transport.args].join(" "));
const shownAddress = (address: string) => address.replace(/\{\{secret:[^}]+\}\}/g, "•••");
const list = (words: readonly string[]) => (words.length < 2 ? words.join("") : t("chat.store.porting.and", { slice: words.slice(0, -1).join(", "), at: words.at(-1)! }));
const unique = <T,>(values: readonly T[]) => [...new Set(values)];
const nameOf = (provider: string) => PROVIDER_NAMES[provider as keyof typeof PROVIDER_NAMES] ?? provider;

function ServiceTile({ name, entry }: { name: string; entry?: WalletCatalogEntry | undefined }) {
  const logo = entry ? WALLET_LOGOS[entry.id] : undefined;
  return (
    <Tile color={entry?.color ?? "#6b6f76"}>
      {logo ? <svg viewBox={logo.viewBox} width="1em" height="1em" fill="currentColor" aria-hidden="true">{logo.paths.map((d, index) => <path key={index} d={d} />)}</svg> : [...name][0]?.toUpperCase()}
    </Tile>
  );
}

/**
 * What the person already has connected somewhere else. Port leaves it there and gives it to the other agents
 * through the wallet, so the one that has it isn't given it twice; Move here takes it out of its app, and every
 * agent gets it from Connect. A key comes along; a sign-in can't, because a token belongs to the app that got it.
 */
export function Porting({ client, candidates, connections, onChanged, onPick, onOpen }: {
  client: Client;
  candidates: readonly WalletCandidate[] | null;
  connections: readonly WalletConnection[];
  onChanged: () => void;
  /** A connector of a provider's account: nothing to copy, only the same service to sign in to, for the others. */
  onPick: (entry: WalletCatalogEntry, except: readonly string[]) => void;
  onOpen: (id: string) => void;
}) {
  const t = useT();
  const [connectors, setConnectors] = useState<WalletConnector[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ text: string; id?: string } | null>(null);
  useEffect(() => {
    void client.request<WalletConnector[]>({ method: "wallet.connectors" }).then(setConnectors, () => {});
  }, [client]);
  const connected = useMemo(() => new Set(connectors.filter((entry) => entry.connected).map((entry) => entry.name)), [connectors]);
  const groups = useMemo(() => {
    const byAddress = new Map<string, WalletCandidate[]>();
    for (const candidate of candidates ?? []) {
      if (candidate.duplicateOf) continue;
      const address = addressOf(candidate);
      byAddress.set(address, [...(byAddress.get(address) ?? []), candidate]);
    }
    return [...byAddress.entries()].map(([address, entries]) => ({ address, entries, name: entries[0]!.name, entry: WALLET_CATALOG.find((item) => item.url === address) }));
  }, [candidates]);
  /** A program written in someone else's repository: it runs only after the person has read it. */
  const [asking, setAsking] = useState<{ group: (typeof groups)[number]; move: boolean } | null>(null);
  const accounts = connectors
    .filter((connector) => connector.account)
    .map((connector) => ({ connector, entry: WALLET_CATALOG.find((item) => item.label.toLowerCase() === connector.name.toLowerCase()) }))
    .filter(({ entry }) => !entry || !connections.some((connection) => connection.catalogId === entry.id));
  if (!groups.length && !accounts.length && !done && !error) return null;

  const run = async (group: (typeof groups)[number], move: boolean) => {
    setBusy(group.address);
    setError("");
    setDone(null);
    const removable = group.entries.filter((entry) => entry.removable && !entry.missing.length);
    // Whoever still has it on its own isn't given it a second time.
    const stays = group.entries.filter((entry) => !move || !removable.includes(entry));
    const except = unique(stays.flatMap((entry) => (entry.provider ? [entry.provider] : [])));
    try {
      const result = await client.request<WalletImportResult>({ method: "wallet.import", keys: group.entries.map((entry) => entry.key), remove: move ? removable.map((entry) => entry.key) : [], except });
      if (result.failed.length) setError(result.failed[0]!.error);
      const card = result.imported[0];
      if (card) {
        const reached = card.providers?.length ? card.providers : APP_PROVIDERS;
        const keeps = APP_PROVIDERS.filter((provider) => !reached.includes(provider)).map(nameOf);
        const after = card.status === "needs-login" ? t("chat.store.porting.itNeedsOneSignInHereThe") : card.status === "needs-secret" ? t("chat.store.porting.itStillNeedsItsValueAndIt") : "";
        setDone({ text: t("chat.store.porting.isReadyFor", { name: group.name, list: list(reached.map(nameOf)), extra: keeps.length ? t("chat.store.porting.keepsItsOwn", { list: list(keeps) }) : "", after }), id: card.id });
      }
      onChanged();
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy("");
    }
  };

  const go = (group: (typeof groups)[number], move: boolean) => {
    if (group.entries.some((entry) => entry.untrusted) && group.entries[0]!.transport.kind === "stdio") setAsking({ group, move });
    else void run(group, move);
  };

  return (
    <section className="wz-port" data-setting="wallet-import">
      <h3>{t("chat.store.porting.alreadyInYourOtherApps")}</h3>
      <p><b>{t("chat.store.porting.port")}</b> {t("chat.store.porting.givesItToYourOtherAgentsAnd")} <b>{t("chat.store.porting.moveHere")}</b> {t("chat.store.porting.takesItOutOfItsAppAnd")}</p>
      {error && <p className="wz-note is-warn">{error}</p>}
      {done && (
        <p className="wz-note">
          {done.text} {done.id && <button type="button" className="wz-port-link" onClick={() => onOpen(done.id!)}>{t("chat.store.porting.openItsCard")}</button>}
        </p>
      )}
      {groups.map((group) => {
        const sources = unique(group.entries.map((entry) => entry.source));
        const fromEnv = unique(group.entries.flatMap((entry) => entry.fromEnv));
        const inClear = group.entries.some((entry) => entry.secretsInClear.length);
        const missing = group.entries.every((entry) => entry.missing.length > 0);
        const keyed = group.entries.some((entry) => entry.secretsInClear.length || entry.fromEnv.length);
        const local = group.entries[0]!.transport.kind === "stdio";
        const live = group.entries.some((entry) => entry.source === "Claude Code" && connected.has(entry.name));
        const movable = group.entries.some((entry) => entry.removable && !entry.missing.length);
        return (
          <div key={group.address} className="wz-port-row">
            <ServiceTile name={group.name} entry={group.entry} />
            <div className="wz-port-copy">
              <strong>{group.name}</strong>
              <small>
                {live ? t("chat.shared.connected") : "In"} {live ? "in " : ""}{list(sources)} · {local ? t("chat.store.porting.runsFromHereOnThisComputer") : keyed ? t("chat.store.porting.itsKeyComesAlongSealed") : t("chat.store.porting.aSignInHereIfItAsks")}
              </small>
              <small className="wz-port-address" title={shownAddress(group.address)}>{shownAddress(group.address)}</small>
            </div>
            {fromEnv.length ? <Status tone="warn" title={t("chat.store.porting.takesFromThisComputersEnvironmentAndSends", { join: fromEnv.join(", ") })}>{t("chat.store.porting.usesYourEnvironment")}</Status> : inClear ? <Status tone="warn" title={t("chat.store.porting.writtenOutInItsFileHereIt")}>{t("chat.store.porting.keyInClear")}</Status> : missing ? <Status tone="off">{t("chat.store.porting.needsAValue")}</Status> : group.entries.every((entry) => entry.disabled) ? <Status tone="off">{t("chat.store.porting.offInItsApp")}</Status> : null}
            <span className="wz-port-actions">
              <Button variant="ghost" disabled={!!busy || !movable} title={movable ? t("chat.store.porting.aCopyOfItsFileStaysIn") : missing ? t("chat.store.porting.itStillNeedsAValueSoIt") : t("chat.store.porting.itsFileCantBeRewrittenSafelySo")} onClick={() => go(group, true)}>{t("chat.store.porting.moveHere")}</Button>
              <Button disabled={!!busy} onClick={() => go(group, false)}>{busy === group.address ? t("chat.store.porting.porting") : t("chat.store.porting.port")}</Button>
            </span>
          </div>
        );
      })}
      {accounts.map(({ connector, entry }) => (
        <div key={connector.name} className="wz-port-row">
          <ServiceTile name={connector.name} entry={entry} />
          <div className="wz-port-copy">
            <strong>{connector.name}</strong>
            <small>{connector.connected ? t("chat.store.porting.connectedIn") : "In"} {t("chat.store.porting.yourClaudeAccount")} {entry ? t("chat.store.porting.oneSignInHereForTheOthers") : t("chat.store.porting.itStaysThereItIsntInThe")}</small>
          </div>
          {entry && <span className="wz-port-actions"><Button onClick={() => onPick(entry, connector.everywhere ? ["claude"] : [])}>{t("chat.store.porting.port")}</Button></span>}
        </div>
      ))}
      {asking && (
        <Dialog
          title={t("chat.store.porting.run", { name: asking.group.name })}
          description={t("chat.store.porting.itComesFromAFileInA")}
          onCancel={() => setAsking(null)}
          onSubmit={() => { const { group, move } = asking; setAsking(null); void run(group, move); }}
          actions={
            <>
              <Button variant="ghost" onClick={() => setAsking(null)}>{t("chat.shared.cancel")}</Button>
              <Button variant="primary" type="submit">{t("chat.store.porting.runIt")}</Button>
            </>
          }
        >
          <p className="ap-address"><code>{shownAddress(asking.group.address)}</code></p>
        </Dialog>
      )}
    </section>
  );
}
