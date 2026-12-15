import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { Client } from "@cadrega/client";
import { isConnectCard, WALLET_CATALOG, type WalletCandidate, type WalletConnection, type WalletStatus } from "@cadrega/contracts";
import { CadregaMcpActivityGlyph } from "../EventIcons";
import { buildStoreCatalog, SWITCHED_HERE, type StoreApp } from "../store/apps/appsCatalog";
import { t, tPlural, useT } from "../i18n";
import { Icon, useCell } from "../ui";
import { cardOfConnection, inkOf } from "../wallet/cardFace";
import { WALLET_LOGOS } from "../wallet/logos";
import { appsStore } from "./appsStore";
import { Button, Group, ModalHero, Row, SectionTabs, Status, SubViewHeader, Switch, useSettingsNav } from "./controls";
import { WALLET_VIEW, appsAt, type WalletTarget } from "./sections";
import { walletStore } from "./walletStore";
import "./apps.css";

const AppsSection = lazy(() => import("../store/sections").then((m) => ({ default: m.AppsSection })));
// The cards' 3D loads the first time the Wallet opens, and nowhere else.
const ConnectSection = lazy(() => import("../store/sections").then((m) => ({ default: m.ConnectSection })));

/** How long the Wallet takes to leave (apps.css `cn-wallet-out`): it stays drawn over the page meanwhile. */
const WALLET_LEAVES = 190;

const TONE: Record<WalletStatus, "on" | "pending" | "off" | "warn"> = {
  ready: "on",
  paused: "off",
  "signing-in": "pending",
  "needs-login": "warn",
  "needs-secret": "warn",
};
/** A card's state in a word, in the language in use. */
const statusLabel = (status: WalletStatus) => t(`settings.connect.status.${status}`);
const failure = (e: unknown) => e instanceof Error ? e.message : String(e);

/**
 * An app drawn as itself: its own picture (appsCatalog.ts `iconUrl`; an included app's PNG brings
 * its squircle and its rim), else its glyph, also when the picture does not load. What holds it
 * (a row's tile, a button of the hero) is styled by whether it holds a picture (apps.css).
 */
export function AppArt({ app }: { app: Pick<StoreApp, "iconUrl" | "glyph"> }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [app.iconUrl]);
  return app.iconUrl && !broken ? <img src={app.iconUrl} alt="" draggable={false} onError={() => setBroken(true)} /> : <Icon name={app.glyph} />;
}

function colors(connection: WalletConnection) {
  const card = cardOfConnection(connection);
  return { "--cn-tint": card.tint, "--cn-ink": inkOf(card) } as CSSProperties;
}

/** One button for the entire pocket: the way into the Wallet, whose 3D deck takes the panel's place. */
function WalletPocket({ connections }: { connections: WalletConnection[] }) {
  const { openWalletScreen } = useSettingsNav();
  const t = useT();
  const front = connections.slice(0, 3).reverse();
  const ready = connections.filter((c) => c.status === "ready").length;
  return (
    <button className="cn-wallet" type="button" aria-label={t("settings.connect.openWallet")} onClick={() => openWalletScreen()}>
      <span className="cn-fan" aria-hidden="true">
        <span className="cn-preview is-add" style={{ "--cn-layer": front.length } as CSSProperties}>
          <b><Icon name="stPlus" /> {t("settings.connect.addService")}</b>
        </span>
        {front.map((c, i) => (
          <span key={c.id} className={`cn-preview${c.status === "ready" ? "" : " is-dim"}`} style={{ ...colors(c), "--cn-layer": front.length - i - 1 } as CSSProperties}>
            <b><span>{c.label}</span><small>{c.status === "ready" ? t(c.transport.kind === "http" ? "settings.connect.remote" : "settings.connect.local") : statusLabel(c.status)}</small></b>
            <span>{tPlural("settings.connect.tools", c.tools.length)}</span>
          </span>
        ))}
      </span>
      <span className="cn-pocket">
        <b><CadregaMcpActivityGlyph size={15} /> {t("settings.connect.openWallet")} <Icon name="stChevronRight" /></b>
        {!!connections.length && <small>{tPlural("settings.connect.pocket.connected", ready, { total: connections.length })}</small>}
      </span>
    </button>
  );
}

function Service({ client, connection: c }: { client: Client; connection: WalletConnection }) {
  const { openWalletScreen } = useSettingsNav();
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const logo = c.catalogId && WALLET_LOGOS[c.catalogId];
  const entry = WALLET_CATALOG.find((item) => item.id === c.catalogId);
  const signIn = c.auth === "oauth" && c.transport.kind === "http" && (!entry || entry.access === "signin");
  const needsLogin = c.status === "needs-login" || c.status === "needs-secret";
  const open = () => openWalletScreen({ connectionId: c.id });
  const act = async () => {
    // Keys and OAuth clients are set up in the Wallet, just as on its card.
    if (needsLogin && !(signIn && c.status === "needs-login")) return open();
    setBusy(true);
    setError("");
    try {
      if (c.status === "signing-in") await client.request({ method: "wallet.cancelSignIn", id: c.id });
      else if (needsLogin) await client.request({ method: "wallet.signIn", id: c.id });
      else await client.request({ method: "wallet.update", id: c.id, patch: { enabled: !c.enabled } });
      await walletStore(client).refresh();
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Row
      leading={
        <span className="cn-tile" style={colors(c)} aria-hidden="true">
          {logo ? <svg viewBox={logo.viewBox} width="19" height="19" fill="currentColor">{logo.paths.map((d, i) => <path key={i} d={d} />)}</svg> : c.label.slice(0, 1).toUpperCase()}
        </span>
      }
      title={<>{c.label} <Status tone={TONE[c.status]}>{statusLabel(c.status)}</Status></>}
      description={[
        c.identity,
        tPlural("settings.connect.tools", c.tools.length),
        c.onlyRead && t("settings.connect.service.readOnly"),
        !!c.blockedTools.length && tPlural("settings.connect.service.blocked", c.blockedTools.length),
        tPlural("settings.connect.service.calls", c.calls),
      ].filter(Boolean).join(" · ")}
      control={
        <>
          <Button disabled={busy} onClick={() => void act()}>
            {t(c.status === "signing-in" ? "settings.connect.service.cancelSignIn" : needsLogin ? "settings.connect.service.connect" : c.enabled ? "settings.connect.service.pause" : "settings.connect.service.resume")}
          </Button>
          <Button variant="ghost" onClick={open} aria-label={t("settings.connect.service.openAria", { name: c.label })}>{t("settings.connect.service.open")} <Icon name="stChevronRight" /></Button>
        </>
      }
    >
      {error && <span className="st-alert" role="alert">{error}</span>}
    </Row>
  );
}

function Discovered({ client, cards }: { client: Client; cards: number }) {
  const { openWalletScreen } = useSettingsNav();
  const t = useT();
  const [found, setFound] = useState<WalletCandidate[]>([]);
  useEffect(() => {
    let stale = false;
    void client.request<WalletCandidate[]>({ method: "wallet.scan" }).then((items) => {
      if (!stale) setFound(items.filter((item) => !item.duplicateOf));
    }, () => { if (!stale) setFound([]); });
    return () => { stale = true; };
  }, [client, cards]);
  if (!found.length) return null;
  return (
    <Group
      title={t("settings.connect.discovered.title")}
      description={t("settings.connect.discovered.description")}
      actions={<Button onClick={() => openWalletScreen()}>{t("settings.connect.openWallet")}</Button>}
    >
      {found.map((item) => (
        <Row key={item.key} title={item.name} description={item.source} leading={<Icon name="server" />} control={t(item.transport.kind === "stdio" ? "settings.connect.local" : "settings.connect.remote")} />
      ))}
    </Group>
  );
}

function Included({ client, apps }: { client: Client; apps: StoreApp[] }) {
  const { navigate } = useSettingsNav();
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const toggle = async (id: string, enabled: boolean) => {
    setError("");
    setBusy(true);
    try {
      await appsStore(client).setEnabled(id, enabled);
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div data-setting="apps-included">
      <Group title={t("settings.connect.included.title")} description={t("settings.connect.included.description")}>
        {apps.map((app) => {
          const { id, entry, name, tagline, color } = app;
          const section = entry.managedIn ?? entry.surfaces.settings;
          return (
            <Row
              key={id}
              id={id === "plan" ? "app-plan" : `app-${id}`}
              leading={<span className={`cn-tile is-app${entry.enabled ? "" : " is-off"}`} style={{ "--cn-tint": color } as CSSProperties} aria-hidden="true"><AppArt app={app} /></span>}
              title={name}
              description={tagline}
              control={SWITCHED_HERE.has(id) && entry.off ? (
                <Switch checked={entry.enabled} label={name} disabled={busy} onChange={(on) => void toggle(id, on)} />
              ) : section ? (
                <Button variant="ghost" onClick={() => navigate(section)}>{t("common.settings")} <Icon name="stChevronRight" /></Button>
              ) : (
                <Button variant="ghost" onClick={() => navigate(`apps/detail/${id}`)}>{t("settings.connect.included.details")} <Icon name="stChevronRight" /></Button>
              )}
            />
          );
        })}
      </Group>
      {error && <p className="st-alert" role="alert">{error}</p>}
    </div>
  );
}

/**
 * Connect e App: the services the agents can use, what comes with Cadrega, and the apps. Its hero's
 * pocket, its cards' rows and «Collega un servizio» open the Wallet, a view of this section that
 * takes the panel's place inside the sheet (`subView` «wallet»): the cards in 3D, each with what it
 * is and has done, and the catalog. The page stays as it was left under it, out of sight, and comes
 * back from the left as the Wallet leaves to the right.
 */
export function ConnectAppsSettings({
  client,
  initialPath = "",
  pathKey = 0,
  walletTo,
}: {
  client: Client;
  initialPath?: string;
  pathKey?: number;
  /** The card or the service the Wallet opens on; `at` starts it again when something sends it to another. */
  walletTo?: WalletTarget & { at: number };
}) {
  const { activeTab, setActiveTab, subView, navigate, openWalletScreen, closeSettings, scroller } = useSettingsNav();
  const t = useT();
  const inWallet = subView === WALLET_VIEW;
  // The Wallet is drawn while it is the view and a moment after, as it leaves; `been` once it ever was.
  const [walletSeen, setWalletSeen] = useState({ drawn: inWallet, been: inWallet });
  if (inWallet && !walletSeen.drawn) setWalletSeen({ drawn: true, been: true });
  const leaving = walletSeen.drawn && !inWallet;
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setWalletSeen({ drawn: false, been: true }), WALLET_LEAVES);
    return () => window.clearTimeout(timer);
  }, [leaving]);
  // The keys go with the view: into the Wallet as it comes, back to what opened it as it leaves.
  const walletView = useRef<HTMLDivElement>(null),
    opener = useRef<HTMLElement | null>(null),
    wasIn = useRef(false);
  useLayoutEffect(() => {
    const entered = inWallet && !wasIn.current,
      left = !inWallet && wasIn.current;
    wasIn.current = inWallet;
    if (entered) {
      // What opened it, if it is of this page (the pocket, a card's row, «Collega un servizio»).
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active.closest(".cn-page") ? active : null;
      walletView.current?.focus({ preventScroll: true });
    } else if (left) {
      const to = opener.current;
      opener.current = null;
      if (to?.isConnected && to.getClientRects().length) to.focus({ preventScroll: true });
    }
  }, [inWallet]);
  const wallet = walletStore(client);
  const store = appsStore(client);
  const snapshot = useCell(wallet.state);
  const apps = useCell(store.apps);
  const connections = useMemo(() => snapshot?.connections.filter((c) => isConnectCard(c)) ?? [], [snapshot]);
  const { included, mine, updates } = useMemo(() => buildStoreCatalog(apps ?? []), [apps]);
  const [error, setError] = useState("");
  useEffect(() => {
    // Settings also starts these reads for its sidebar badge. Recover if either read failed.
    const fail = (e: unknown) => setError(failure(e));
    if (!wallet.state.get()) void wallet.refresh().catch(fail);
    if (!store.apps.get()) void store.refresh().catch(fail);
  }, [wallet, store]);
  // Make a destination inside the Store visible, even when the hero fills a compact window.
  useEffect(() => {
    if (activeTab !== "app" || inWallet) return;
    const frame = requestAnimationFrame(() => {
      const pane = scroller();
      const mark = pane?.querySelector<HTMLElement>(".st-tabs-mark");
      if (!pane || !mark) return;
      const offset = mark.getBoundingClientRect().top - pane.getBoundingClientRect().top;
      if (initialPath || offset > pane.clientHeight / 2) pane.scrollTop += offset;
    });
    return () => cancelAnimationFrame(frame);
  }, [activeTab, initialPath, pathKey, scroller, inWallet]);
  const connect = activeTab === "connect";
  const walletBar = <SubViewHeader title="Wallet" />;
  return (
    <>
      {walletSeen.drawn && (
        <div ref={walletView} className={`cn-wallet-view st-sub${leaving ? " is-leaving" : ""}`} data-view={WALLET_VIEW} tabIndex={-1} aria-hidden={leaving || undefined}>
          {/* The view's bar from its first frame, while the cards' code loads; then the Wallet draws its own. */}
          <Suspense fallback={walletBar}>
            <ConnectSection
              key={walletTo?.at ?? 0}
              client={client}
              fallback={walletBar}
              {...(walletTo?.connectionId ? { initialConnectionId: walletTo.connectionId } : {})}
              {...(walletTo?.catalogId ? { initialCatalogId: walletTo.catalogId } : {})}
              onOpenApps={(path) => navigate(path ? appsAt(path) : "apps")}
            />
          </Suspense>
        </div>
      )}
      <div className={`cn-page${walletSeen.been ? " st-back" : ""}`} hidden={inWallet}>
        <ModalHero
          className="cn-hero"
          title={t("settings.connect.hero.title")}
          description={t("settings.connect.hero.description")}
          height={244}
          controls={
            <>
              <button type="button" className="st-mhero-pill" onClick={() => setActiveTab("connect")}>{snapshot ? tPlural("settings.connect.hero.services", connections.length) : t("settings.connect.hero.servicesLoading")}</button>
              <button type="button" className="st-mhero-pill" onClick={() => navigate("apps/mine")}>{apps ? tPlural("settings.connect.hero.apps", mine.length) : t("settings.connect.hero.appsLoading")}</button>
              <button type="button" className="st-mhero-pill" onClick={() => navigate("apps/updates")}>{apps ? tPlural("settings.connect.hero.updates", updates.length) : t("settings.connect.hero.updatesLoading")}</button>
            </>
          }
          stage={
            <div className="cn-stage">
              <WalletPocket connections={connections} />
              <div className="cn-included">
                <button type="button" onClick={() => setActiveTab("incluse")}>{t("settings.connect.included.tab")} {apps && included.length}</button>
                <div>
                  {included.map((app) => (
                    <button
                      key={app.id} type="button" aria-label={app.name} data-tip={app.name}
                      className={app.entry.enabled ? "" : "is-off"}
                      onClick={() => {
                        setActiveTab("incluse");
                        requestAnimationFrame(() => scroller()?.querySelector<HTMLElement>(`[data-setting="app-${app.id}"]`)?.scrollIntoView({ block: "center" }));
                      }}
                    >
                      <AppArt app={app} />
                    </button>
                  ))}
                </div>
              </div>
            </div>
          }
        />
        <SectionTabs
          counts={{ connect: snapshot ? connections.length : undefined, incluse: apps ? included.length : undefined, app: apps ? mine.length : undefined }}
          actions={connect && <Button variant="ghost" icon="stPlus" onClick={() => openWalletScreen()}>{t("settings.connect.addService")}</Button>}
        />
        {error && <p className="st-alert" role="alert">{error}</p>}
        {connect && (
          <div data-setting="wallet-cards">
            <Group title={t("settings.connect.cards.title")} description={t("settings.connect.cards.description")}>
              {!snapshot ? <Row title={t("settings.connect.cards.loading")} /> : !connections.length ? (
                <Row title={t("settings.connect.cards.empty")} control={<Button onClick={() => openWalletScreen()}>{t("settings.connect.openWallet")}</Button>} />
              ) : connections.map((c) => <Service key={c.id} client={client} connection={c} />)}
            </Group>
            {snapshot && !snapshot.available && <p className="st-alert">{t("settings.connect.cards.noVault")}</p>}
            <Discovered client={client} cards={connections.length} />
          </div>
        )}
        {activeTab === "incluse" && <Included client={client} apps={included} />}
        {activeTab === "app" && (
          <div className="cn-store">
            <Suspense fallback={<p role="status">{t("settings.connect.apps.loading")}</p>}>
              <AppsSection
                key={`${pathKey}/${initialPath}`}
                client={client}
                initialPath={initialPath === "included" ? "" : initialPath}
                onOpenConnect={openWalletScreen}
                onOpenSection={navigate}
                onClose={closeSettings}
              />
            </Suspense>
          </div>
        )}
      </div>
    </>
  );
}
