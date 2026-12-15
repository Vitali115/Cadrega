import { formatDate, formatTime, t, tPlural, useT } from "../i18n";
import { useEffect, useMemo, useState } from "react";
import type { Client } from "@cadrega/client";
import { APP_PROVIDERS, isConnectCard, WALLET_CATALOG, WALLET_CATEGORIES, type AppEntry, type Command, type WalletActivity, type WalletCandidate, type WalletCatalogEntry, type WalletConnection } from "@cadrega/contracts";
import { CadregaMcpActivityGlyph } from "../EventIcons";
import { Icon, useCell } from "../ui";
import { walletStore } from "../settings/walletStore";
import { Advanced, Button, SubViewHeader, Switch } from "../settings/controls";
import { appsStore } from "../settings/appsStore";
import { ByHand, CardSheet } from "../settings/WalletSettings";
import { ADD_CARD, CADREGA_CARD, cardOfConnection, cardOfEntry } from "../wallet/cardFace";
import { CardDeck, MiniCard } from "../wallet/CardDeck";
import { PROVIDER_NAMES, Tile } from "./parts";
import { Porting } from "./Porting";

const failure = (error: unknown) => String(error).replace(/^Error: /, "");
const when = (at: number) => {
  const date = new Date(at);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  const day = date.toDateString() === today.toDateString() ? t("chat.shared.today") : date.toDateString() === yesterday.toDateString() ? t("chat.shared.yesterday") : formatDate(date, { day: "numeric", month: "short" });
  return `${day}, ${formatTime(date)}`;
};
const EVENT_WORDS: Record<NonNullable<WalletActivity["event"]>, string> = { get added() { return t("chat.store.walletScreen.added"); }, get "signed-in"() { return t("chat.store.walletScreen.signedIn"); }, "signed-out": "Signed out", get paused() { return t("chat.store.walletScreen.paused"); }, get resumed() { return t("chat.store.walletScreen.backOn"); } };
const EVENT_ICONS: Record<NonNullable<WalletActivity["event"]>, string> = { added: "stPlus", "signed-in": "stSignIn", "signed-out": "stSignOut", paused: "stDisable", resumed: "stCheck" };
const OUTCOME_WORDS: Record<WalletActivity["outcome"], string> = { ok: "", get blocked() { return t("chat.store.walletScreen.blocked"); }, get "needs-login"() { return t("chat.store.walletScreen.neededASignIn"); }, get error() { return t("chat.shared.failedLabel"); } };

/** `port`: the service came from a provider's account, which keeps its own and isn't given it again. */
type View = { name: "deck" } | { name: "catalog" } | { name: "choose"; entry: WalletCatalogEntry; port?: { id: string; except: readonly string[] } };
/** What the Cadrega card lists, each with the icon the app already draws for it. Wallet isn't one: it is this screen. */
const INCLUDED_ICONS: Readonly<Record<string, string>> = { canvas: "codexCanvas", pages: "codexPage", media: "codexPhotos", browser: "codexGlobe", terminal: "codexTerminal", bots: "codexRobot", memory: "cxClock", visual: "chatBubble", styles: "stPalette", "pull-requests": "cxBranch", voice: "stVoice", plan: "list" };
/**
 * The apps whose switch is on their row here. Only the turn plan for now (docs/piano-di-turno.md):
 * the other certified apps stay without one while the apps' concept is open (docs/apps.md). A
 * change holds from a chat's next session: a session at work keeps what it started with.
 */
const SWITCHED_HERE = new Set(["plan"]);

type WalletScreenProps = {
  client: Client;
  apps: readonly AppEntry[];
  /** To the App section, at one of its pages (`included`, `detail/<id>`): Settings does it, so no App code is in this bundle. */
  onOpenApps?: (path?: string) => void;
  /** The card to show at once (App's «Apri in Connect»). */
  initialConnectionId?: string;
  /** A service of the catalog to offer at once, chosen in its deck (App's «Collega in Connect»). */
  initialCatalogId?: string;
};

/**
 * The Wallet: every card at once, or the deck with below it what the card in the middle is and has
 * done; the catalog of services; one service, large. It is a view inside Settings' sheet («Connect e
 * App» › Wallet), so it has no head of its own: each of its places says where it is on the sheet's
 * bar (controls.tsx `SubViewHeader`, «‹ where it came from / where it is»), and «‹» and Escape go
 * back a step: a service, the catalog, a card's details, all the cards, then «Connect e App».
 */
export function WalletScreen({ client, apps, onOpenApps, initialConnectionId, initialCatalogId }: WalletScreenProps) {
  const t = useT();
  const store = walletStore(client);
  const snapshot = useCell(store.state);
  const conversations = useCell(client.conversations);
  const [view, setView] = useState<View>(() => {
    const entry = initialCatalogId ? WALLET_CATALOG.find((item) => item.id === initialCatalogId) : undefined;
    return entry ? { name: "choose", entry } : { name: "deck" };
  });
  const [active, setActive] = useState(0);
  /** All the cards, or one in the deck with its details. */
  const [detail, setDetail] = useState(false);
  const [flipped, setFlipped] = useState<string | null>(null);
  const [more, setMore] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [activity, setActivity] = useState<WalletActivity[]>([]);
  // Only what needs a sign-in or a key is a card: an app's own local server lives in App (contracts `isConnectCard`).
  const connections = useMemo(() => (snapshot?.connections ?? []).filter((connection) => isConnectCard(connection)), [snapshot?.connections]);
  const cards = useMemo(() => [...connections.map(cardOfConnection), CADREGA_CARD, ADD_CARD], [connections]);
  const current = connections[active];
  const [candidates, setCandidates] = useState<WalletCandidate[] | null>(null);
  const scan = () => void client.request<WalletCandidate[]>({ method: "wallet.scan" }).then(setCandidates, () => {});
  // What is already a card isn't offered, and a card removed is offered again.
  useEffect(scan, [client, view.name, connections.length]);
  const elsewhere = new Set(candidates?.filter((candidate) => !candidate.duplicateOf).map((candidate) => candidate.name)).size;
  const included = apps.filter((app) => app.tier === "certified" && INCLUDED_ICONS[app.id]);
  const indexes = connections.map((_, index) => index);
  const ready = indexes.filter((index) => connections[index]!.status === "ready");
  const off = indexes.filter((index) => connections[index]!.status === "paused");
  const waiting = indexes.filter((index) => !ready.includes(index) && !off.includes(index));
  const opened = connections.find((connection) => connection.id === more);
  const roots = useMemo(() => [...new Set(conversations.filter((c) => !c.bot && !c.projectless).map((c) => c.cwd))].sort(), [conversations]);

  useEffect(() => {
    void store.refresh().catch((e) => setError(failure(e)));
  }, [store]);
  // Sent here for one card: it opens on it once the cards are known.
  const [shownAsked, setShownAsked] = useState(!initialConnectionId);
  useEffect(() => {
    if (shownAsked || !snapshot) return;
    const index = connections.findIndex((connection) => connection.id === initialConnectionId);
    if (index >= 0) {
      setActive(index);
      setDetail(true);
    }
    setShownAsked(true);
  }, [shownAsked, snapshot, connections, initialConnectionId]);
  // Escape goes back a step at a time before it leaves this screen.
  useEffect(() => {
    if (view.name === "deck" && !detail) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector(".st-dialog") || document.querySelector<HTMLInputElement>(".st-search input")?.value) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      if (view.name === "choose") return setView({ name: "catalog" });
      if (view.name === "catalog") return setView({ name: "deck" });
      setFlipped(null);
      setDetail(false);
    };
    // In capture, before Settings hears it: Settings would leave the Wallet.
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [detail, view.name]);
  useEffect(() => {
    if (active >= cards.length) setActive(cards.length - 1);
  }, [active, cards.length]);
  useEffect(() => setFlipped(null), [current?.id]);
  useEffect(() => {
    if (!current) {
      setActivity([]);
      return;
    }
    let stale = false;
    void client.request<WalletActivity[]>({ method: "wallet.activity", id: current.id, limit: 40 }).then((list) => { if (!stale) setActivity(list); }, () => { if (!stale) setActivity([]); });
    return () => {
      stale = true;
    };
  }, [client, current?.id, current?.calls, current?.status]);

  const request = async <T,>(command: Command) => {
    setError("");
    try {
      return await client.request<T>(command);
    } catch (e) {
      setError(failure(e));
      return undefined;
    }
  };
  const take = async (entry: WalletCatalogEntry, except: readonly string[] = []) => {
    const waiting = connections.find((connection) => connection.catalogId === entry.id && connection.status !== "ready" && connection.status !== "paused");
    const added = waiting ?? (await request<WalletConnection>({ method: "wallet.add", connection: { label: entry.label, transport: { kind: "http", url: entry.url }, auth: "oauth", catalogId: entry.id, color: entry.color } }));
    if (!added) return;
    // A provider that has this service on its own, in its account, isn't given it a second time.
    if (except.length) await request({ method: "wallet.update", id: added.id, patch: { providers: APP_PROVIDERS.filter((provider) => !except.includes(provider)) } });
    await store.refresh().catch(() => {});
    if (entry.access === "signin") await request({ method: "wallet.signIn", id: added.id });
    setView({ name: "deck" });
    const after = store.state.get()?.connections.findIndex((connection) => connection.id === added.id) ?? -1;
    if (after >= 0) {
      setActive(after);
      setDetail(true);
    }
    if (entry.access !== "signin") setMore(added.id);
  };

  const allCards = () => {
    setFlipped(null);
    setDetail(false);
  };

  if (view.name === "catalog") return <WalletCatalog client={client} connections={connections} candidates={candidates} onScan={scan} onBack={() => setView({ name: "deck" })} onPick={(entry, except) => setView({ name: "choose", entry, ...(except?.length ? { port: { id: entry.id, except } } : {}) })} onOpen={(id) => { void store.refresh().catch(() => {}).then(() => { setView({ name: "deck" }); const index = store.state.get()?.connections.findIndex((connection) => connection.id === id) ?? -1; if (index >= 0) { setActive(index); setDetail(true); } }); }} onAdded={(id) => { setView({ name: "deck" }); setMore(id); }} />;
  if (view.name === "choose") return <ChooseCard entry={view.entry} onBack={() => setView({ name: "catalog" })} onTake={(entry) => void take(entry, view.port?.id === entry.id ? view.port.except : [])} onEntry={(entry) => setView({ ...view, entry })} error={error} />;

  return (
    <div className="wz">
      {/* The same bar in both views: the stage under it doesn't change size, so neither do the cards in flight. */}
      <SubViewHeader
        {...(detail ? { title: cards[active]?.label ?? t("chat.store.walletScreen.card"), section: "Wallet", onBack: allCards } : { title: "Wallet" })}
        actions={
          <>
            {onOpenApps && !detail && (
              <button type="button" className="wz-apps-link" title={t("chat.store.walletScreen.appsWithLocalToolsAndTabsDont")} onClick={() => onOpenApps()}>
                <Icon name="stApps" /> {t("chat.store.walletScreen.openApps")}
              </button>
            )}
            <button type="button" className="wz-add-button" onClick={() => setView({ name: "catalog" })}><Icon name="stPlus" /> {t("chat.store.walletScreen.addAService")}</button>
          </>
        }
      />
      {snapshot && !snapshot.available && <p className="wz-note is-warn">{t("chat.store.walletScreen.thisComputerHasNoSecurePlaceFor")}</p>}
      <div className="wz-stage">
        <CardDeck
          cards={cards}
          active={active}
          onActive={setActive}
          flipped={flipped}
          label={t("chat.store.walletScreen.yourCards")}
          overview={{
            open: !detail,
            groups: [
              ...(ready.length ? [{ title: t("chat.shared.connected"), items: ready }] : []),
              ...(waiting.length ? [{ title: t("chat.store.walletScreen.waitingForYou"), items: waiting }] : []),
              ...(off.length ? [{ title: t("chat.store.walletScreen.paused"), items: off }] : []),
              { items: [connections.length, connections.length + 1] },
            ],
            caption: (index) => {
              const connection = connections[index];
              if (index === connections.length) {
                return <b>{included.length} {t("chat.shared.included")}</b>;
              }
              // What the other apps on this computer already have is the first thing the catalog offers.
              if (!connection) return <b>{elsewhere ? t("chat.store.walletScreen.alreadyInYourOtherApps", { elsewhere }) : t("chat.store.walletScreen.fromTheCatalogOrYourOtherApps")}</b>;
              if (!connection.calls && !connection.lastUsedAt) return <span>{t("chat.store.walletScreen.notUsedYet")}</span>;
              return (
                <>
                  <b>{connection.calls === 1 ? t("chat.store.walletScreen.1Call") : t("chat.store.walletScreen.calls", { calls: connection.calls })}</b>
                  {!!connection.lastUsedAt && <span>{when(connection.lastUsedAt)}</span>}
                </>
              );
            },
            onOpen: (index) => {
              if (index === connections.length + 1) {
                setView({ name: "catalog" });
                return;
              }
              setActive(index);
              setDetail(true);
            },
          }}
          onPress={(index) => {
            const card = cards[index]!;
            if (card === ADD_CARD) setView({ name: "catalog" });
            else if (card !== CADREGA_CARD) setFlipped(flipped === card.key ? null : card.key);
          }}
        />
        <section className={`wz-sheet${detail ? "" : " is-away"}`} aria-hidden={!detail} style={{ "--wz-left": edgeOf(cards[active - 1]), "--wz-right": edgeOf(cards[active + 1]) } as React.CSSProperties}>
          {error && <p className="wz-note is-warn">{error}</p>}
          {current ? (
            <CardDetail
              connection={current}
              activity={activity}
              conversations={conversations}
              flipped={flipped === current.id}
              onFlip={() => setFlipped(flipped === current.id ? null : current.id)}
              onMore={() => setMore(current.id)}
              request={request}
              {...(current.appId && onOpenApps ? { onOpenApp: () => onOpenApps(`detail/${current.appId}`) } : {})}
            />
          ) : active === connections.length ? (
            <div className="wz-included">
              <p className="sx-note">{t("chat.store.walletScreen.whatComesWithCadregaItNeedsNo")}</p>
              {([[t("chat.store.walletScreen.withAWindow"), included.filter((app) => app.surfaces.tab || app.surfaces.page)], [t("chat.store.walletScreen.insideTheChat"), included.filter((app) => !app.surfaces.tab && !app.surfaces.page)]] as const).map(([title, list]) => (
                <section key={title}>
                  <h3>{title}</h3>
                  <div className="sx-rows">
                    {list.map((app) => (
                      <div key={app.id} className="sx-row" {...(SWITCHED_HERE.has(app.id) ? { "data-setting": `app-${app.id}` } : {})}>
                        <Tile><Icon name={INCLUDED_ICONS[app.id] as never} /></Tile>
                        <span className="sx-row-copy">
                          <strong>{app.name}</strong>
                          <small>{app.description}</small>
                        </span>
                        {SWITCHED_HERE.has(app.id) && app.off && (
                          <Switch
                            checked={app.enabled}
                            label={`${app.name}: ${app.enabled ? "on" : "off"}`}
                            onChange={(next) => void appsStore(client).setEnabled(app.id, next).catch((e) => setError(e instanceof Error ? e.message : String(e)))}
                          />
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              ))}
              {onOpenApps && (
                <footer className="wz-included-foot">
                  <span>{t("chat.store.walletScreen.findAppPagesStatusAndUpdatesIn")}</span>
                  <button type="button" className="wz-port-link" onClick={() => onOpenApps(t("chat.shared.included"))}>{t("chat.store.walletScreen.openApps")}</button>
                </footer>
              )}
            </div>
          ) : (
            <div className="wz-add">
              <h2>{connections.length ? t("chat.store.walletScreen.addAnotherService") : t("chat.store.walletScreen.yourFirstCard")}</h2>
              <p>{t("chat.store.walletScreen.pickAServiceOrBringInWhat")}</p>
              <Button variant="primary" onClick={() => setView({ name: "catalog" })}>{t("chat.store.walletScreen.browseServices")}</Button>
              {onOpenApps && (
                <p className="wz-apps-line">
                  {t("chat.store.walletScreen.lookingForTabsAndToolsThatDont")} <button type="button" className="wz-port-link" onClick={() => onOpenApps()}>{t("chat.store.walletScreen.openApps")}</button>
                </p>
              )}
            </div>
          )}
        </section>
      </div>
      {opened && <CardSheet client={client} connection={opened} roots={roots} onClose={() => setMore(null)} onRemoved={(unconfirmed) => { setMore(null); setActive(0); if (unconfirmed) setError(t("chat.store.walletScreen.removedHereButTheServiceDidNot")); }} />}
    </div>
  );
}

/** The sheet's edge catches the colour of the card beside it. */
const edgeOf = (card: { tint: string; finish: string } | undefined) => (card && card.finish !== "glass" && card.finish !== "metal" ? card.tint : "rgba(255, 255, 255, 0.16)");

function CardDetail({ connection, activity, conversations, flipped, onFlip, onMore, request, onOpenApp }: {
  connection: WalletConnection;
  activity: WalletActivity[];
  conversations: readonly { id: string; title?: string | null }[];
  flipped: boolean;
  onFlip: () => void;
  onMore: () => void;
  request: <T>(command: Command) => Promise<T | undefined>;
  /** The card belongs to an app that also has a page, tools or skills: its page in App. */
  onOpenApp?: () => void;
}) {
  const t = useT();
  const remote = connection.transport.kind === "http";
  const entry = WALLET_CATALOG.find((item) => item.id === connection.catalogId);
  const signInHere = remote && connection.auth === "oauth" && (!entry || entry.access === "signin" || connection.status === "ready");
  const titleOf = (id: string) => conversations.find((conversation) => conversation.id === id)?.title ?? t("chat.store.walletScreen.aChat");
  const reach = connection.roots.length ? tPlural("chat.store.walletScreen.onlyIn", connection.roots.length) : t("chat.store.walletScreen.everyChat");
  const lastSignIn = activity.find((item) => item.event === "signed-in");
  const used = connection.lastUsedAt ? t("chat.store.walletScreen.lastUsed", { when: when(connection.lastUsedAt).toLowerCase() }) : t("chat.store.walletScreen.notUsedYet");
  const calls = connection.calls === 1 ? t("chat.store.walletScreen.1Call") : t("chat.store.walletScreen.calls", { calls: connection.calls });
  return (
    <>
      <div className="wz-actions">
        <RoundAction icon={flipped ? "stEyeOff" : "stEye"} label={flipped ? t("chat.store.walletScreen.hideDetails") : t("chat.store.walletScreen.showDetails")} onClick={onFlip} />
        {connection.status === "signing-in" ? (
          <RoundAction icon="stClear" label={t("chat.store.walletScreen.cancelSignIn")} onClick={() => void request({ method: "wallet.cancelSignIn", id: connection.id })} />
        ) : connection.status === "needs-login" && signInHere ? (
          <RoundAction icon="stSignIn" label={t("chat.store.walletScreen.signIn")} strong onClick={() => void request({ method: "wallet.signIn", id: connection.id })} />
        ) : connection.status === "needs-login" || connection.status === "needs-secret" ? (
          <RoundAction icon="stSignIn" label={t("chat.store.walletScreen.setItUp")} strong onClick={onMore} />
        ) : (
          <RoundAction icon={connection.enabled ? "stDisable" : "stCheck"} label={connection.enabled ? t("chat.store.walletScreen.pause") : t("chat.store.walletScreen.turnOn")} onClick={() => void request({ method: "wallet.update", id: connection.id, patch: { enabled: !connection.enabled } })} />
        )}
        <RoundAction icon="stDots" label={t("chat.store.walletScreen.more")} onClick={onMore} />
        {onOpenApp && <RoundAction icon="stApps" label={t("chat.store.walletScreen.openApp")} onClick={onOpenApp} />}
      </div>
      {connection.lastError && <p className="wz-note is-warn">{connection.lastError}</p>}
      <div className="wz-columns">
        <div className="wz-list">
          <h3>{t("chat.store.walletScreen.aboutThisCard")}</h3>
          <InfoRow icon="clock" title={calls} text={used} />
          <InfoRow icon={remote ? "stExternal" : "stCapabilities"} title={remote ? t("chat.store.walletScreen.remoteService") : t("chat.store.walletScreen.onThisComputer")} text={connection.issuer ? t("chat.store.walletScreen.signedInWith", { issuer: connection.issuer, detail: lastSignIn ? `, ${when(lastSignIn.at).toLowerCase()}` : "" }) : connection.source ? t("chat.store.walletScreen.cameFrom", { source: connection.source }) : t("chat.store.walletScreen.reachedThroughCadregasProxy")} />
          <InfoRow icon="stBots" title={reach} text={connection.bots ? t("chat.store.walletScreen.botsCanUseItToo") : t("chat.store.walletScreen.botsCantUseIt")} />
          {!!connection.providers?.length && (
            <InfoRow icon="stProviders" title={t("chat.store.walletScreen.for", { map: connection.providers.map((provider) => PROVIDER_NAMES[provider as keyof typeof PROVIDER_NAMES] ?? provider).join(", ") })} text={t("chat.store.walletScreen.keepsItsOwnChangeItUnderMore", { filter: APP_PROVIDERS.filter((provider) => !connection.providers!.includes(provider)).map((provider) => PROVIDER_NAMES[provider]).join(", ") })} />
          )}
          <InfoRow icon="stCheck" title={connection.onlyRead ? t("chat.store.walletScreen.readOnly") : connection.blockedTools.length ? t("chat.store.walletScreen.ofToolsBlocked", { length: connection.blockedTools.length, length2: connection.tools.length }) : connection.tools.length ? t("chat.store.walletScreen.allToolsAllowed", { length: connection.tools.length }) : t("chat.store.walletScreen.noToolsReadYet")} text={connection.onlyRead ? t("chat.store.walletScreen.agentsCanLookNotChange") : t("chat.store.walletScreen.whatYouBlockStaysBlockedForEvery")} />
        </div>
        <div className="wz-list wz-history">
          <h3>{t("chat.store.walletScreen.history")}</h3>
          {activity.length ? (
            activity.map((item, index) => (
              <div className="wz-row" key={index}>
                <span className={`wz-row-mark${item.event ? " is-event" : ""}`}>{item.event ? <Icon name={EVENT_ICONS[item.event] as never} /> : <CadregaMcpActivityGlyph size={18} />}</span>
                <span className="wz-row-copy">
                  <span>{item.event ? EVENT_WORDS[item.event] : item.tool}</span>
                  {!item.event && <small>{titleOf(item.conversationId)}</small>}
                </span>
                <span className="wz-row-when">
                  {!!OUTCOME_WORDS[item.outcome] && <em>{OUTCOME_WORDS[item.outcome]}</em>}
                  <time>{when(item.at)}</time>
                </span>
              </div>
            ))
          ) : (
            <p className="wz-empty">{t("chat.store.walletScreen.nothingYetWhatAgentsDoWithIt")}</p>
          )}
        </div>
      </div>
    </>
  );
}

function RoundAction({ icon, label, onClick, strong }: { icon: string; label: string; onClick: () => void; strong?: boolean }) {
  return (
    <button type="button" className={`wz-action${strong ? " is-strong" : ""}`} onClick={onClick}>
      <span><Icon name={icon as never} /></span>
      {label}
    </button>
  );
}
function InfoRow({ icon, title, text }: { icon: string; title: string; text: string }) {
  return (
    <div className="wz-row">
      <span className="wz-row-icon"><Icon name={icon as never} /></span>
      <span className="wz-row-copy">
        <span>{title}</span>
        <small>{text}</small>
      </span>
    </div>
  );
}

/** Adding a card: what you already have elsewhere, then every service not connected yet, by what it is for. */
function WalletCatalog({ client, connections, candidates, onScan, onBack, onPick, onOpen, onAdded }: { client: Client; connections: readonly WalletConnection[]; candidates: readonly WalletCandidate[] | null; onScan: () => void; onBack: () => void; onPick: (entry: WalletCatalogEntry, except?: readonly string[]) => void; onOpen: (id: string) => void; onAdded: (id: string) => void }) {
  const t = useT();
  const [error, setError] = useState("");
  const left = WALLET_CATALOG.filter((entry) => entry.access === "signin" && !connections.some((connection) => connection.catalogId === entry.id));
  return (
    <div className="wz wz-catalog" data-setting="wallet-catalog">
      <SubViewHeader title={t("chat.store.walletScreen.addAService")} section="Wallet" onBack={onBack} />
      <p className="wz-lead">{t("chat.store.walletScreen.agentsReachItThroughYourWalletSign")}</p>
      {error && <p className="wz-note is-warn">{error}</p>}
      <Porting client={client} candidates={candidates} connections={connections} onChanged={onScan} onPick={onPick} onOpen={onOpen} />
      {WALLET_CATEGORIES.map((category) => {
        const entries = left.filter((entry) => entry.category === category.id);
        if (!entries.length) return null;
        return (
          <section key={category.id} className="wz-shelf">
            <h3>{category.label}</h3>
            <div className="wz-shelf-row">
              {entries.map((entry) => (
                <div key={entry.id} className="wz-shelf-item">
                  <MiniCard spec={cardOfEntry(entry)} onClick={() => onPick(entry)} {...(entry.hint ? { caption: entry.hint } : {})} />
                  <strong>{entry.label}</strong>
                  <small>{entry.blurb}</small>
                </div>
              ))}
            </div>
          </section>
        );
      })}
      {!left.length && <p className="wz-note">{t("chat.store.walletScreen.everyServiceInTheCatalogIsAlready")}</p>}
      <Advanced title={t("chat.store.walletScreen.addAServerByHand")} hint={t("chat.store.walletScreen.anAddressOrAProgramOnThis")}>
        <ByHand client={client} onAdded={onAdded} onError={setError} />
      </Advanced>
    </div>
  );
}

/** One service, large, with its neighbours beside it and the one thing to do with it. */
function ChooseCard({ entry, onBack, onTake, onEntry, error }: { entry: WalletCatalogEntry; onBack: () => void; onTake: (entry: WalletCatalogEntry) => void; onEntry: (entry: WalletCatalogEntry) => void; error: string }) {
  const t = useT();
  const entries = useMemo(() => WALLET_CATALOG.filter((item) => item.category === entry.category && (item.access === "signin" || item.id === entry.id)), [entry.category, entry.id]);
  const cards = useMemo(() => entries.map(cardOfEntry), [entries]);
  const category = WALLET_CATEGORIES.find((item) => item.id === entry.category)?.label ?? "";
  const index = Math.max(0, entries.findIndex((item) => item.id === entry.id));
  const words = entry.access === "signin" ? t("chat.store.walletScreen.signInTo", { label: entry.label }) : entry.access === "own-client" ? t("chat.store.walletScreen.add", { label: entry.label }) : t("chat.store.walletScreen.add", { label: entry.label });
  return (
    <div className="wz wz-choose">
      <SubViewHeader title={category} section={t("chat.store.walletScreen.addAService")} onBack={onBack} />
      <div className="wz-choose-copy">
        <h1>{entry.label}</h1>
        <p>{entry.blurb}. {entry.hint ?? t("chat.store.walletScreen.oneClickYouSignInOnceAnd")}</p>
      </div>
      <div className="wz-choose-deck">
        <CardDeck cards={cards} active={index} onActive={(next) => onEntry(entries[next]!)} label={category} onPress={() => onTake(entry)} />
      </div>
      {error && <p className="wz-note is-warn">{error}</p>}
      <div className="wz-choose-action">
        <button type="button" className="wz-cta" onClick={() => onTake(entry)}>{words}</button>
      </div>
    </div>
  );
}
