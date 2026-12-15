import { useT } from "../../i18n";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import { isConnectCard, type Command } from "@cadrega/contracts";
import { Icon, useCell } from "../../ui";
import { appsStore } from "../../settings/appsStore";
import { walletStore } from "../../settings/walletStore";
import { workspaceStore } from "../../workspaceState";
import { parseStorePath } from "./storePath";
import { INCLUDED_TABS, buildStoreCatalog, versionLabel, type StoreApp, type StoreMedia, type StoreStory } from "./appsCatalog";
import type { CtaState } from "./CtaPill";
import { AppDetail } from "./AppDetail";
import { AppUpdates } from "./AppUpdates";
import { InstallSheet, MyApps } from "./MyApps";
import { PrepSpinner } from "./InstallRing";
import { StoreContext, Deck, useEscape, viewKey, type ConnectTarget, type StoreApi, type StoreView } from "./parts";
import { IncludedView } from "./StoreHome";
import { StoryModal } from "./StoryModal";
import "./apps-store.css";

const failure = (error: unknown) => String(error).replace(/^Error: /, "");

/** A screenshot, large, over the Store; ← and → go through the others. */
function Lightbox({ items, index, onClose }: { items: StoreMedia[]; index: number; onClose: () => void }) {
  const t = useT();
  const [at, setAt] = useState(index);
  const item = items[at];
  useEscape(() => onClose());
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "ArrowRight") setAt((value) => Math.min(items.length - 1, value + 1));
      if (event.key === "ArrowLeft") setAt((value) => Math.max(0, value - 1));
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [items.length]);
  if (!item) return null;
  return (
    <div className="ax-lb" role="dialog" aria-modal="true" aria-label={t("chat.store.appsScreen.screenshot")} onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div className="ax-lb-frame">
        <img src={item.url} alt={item.caption ?? ""} draggable={false} />
        <button type="button" className="ax-circ ax-lb-x" aria-label={t("chat.shared.close")} onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      {items.length > 1 && (
        <>
          <button type="button" className={`ax-chev is-l${at === 0 ? " is-hidden" : ""}`} aria-label={t("chat.store.appsScreen.previousScreenshot")} onClick={() => setAt(at - 1)}>
            <Icon name="back" />
          </button>
          <button type="button" className={`ax-chev is-r${at === items.length - 1 ? " is-hidden" : ""}`} aria-label={t("chat.store.appsScreen.nextScreenshot")} onClick={() => setAt(at + 1)}>
            <Icon name="right" />
          </button>
        </>
      )}
      {item.caption && <div className="ax-lb-cap">{item.caption}</div>}
    </div>
  );
}

/** Settings › App opens on My Apps, with detail and installation available by deep link. */
export function AppsScreen({
  client,
  initialPath,
  onOpenConnect,
  onOpenSection,
  onClose,
}: {
  client: Client;
  initialPath?: string;
  /** Connect at a card (`connectionId`) or at a catalog service to add (`catalogId`); absent, the deck. */
  onOpenConnect?: (to?: ConnectTarget) => void;
  onOpenSection?: (section: string) => void;
  /** After an app opened in the window: Settings gets out of the way. */
  onClose?: () => void;
}) {
  const t = useT();
  const store = appsStore(client);
  const entries = useCell(store.apps);
  const progress = useCell(store.progress);
  const wallet = useCell(walletStore(client).state);
  useEffect(() => void store.refresh().catch(() => {}), [store]);
  useEffect(() => void walletStore(client).refresh().catch(() => {}), [client]);
  const asset = useCallback((path: string) => client.transport.storeAssetURL?.(path) ?? path, [client]);
  const catalog = useMemo(() => buildStoreCatalog(entries ?? [], asset), [t, entries, asset]);

  const opening = useMemo(() => parseStorePath(initialPath), [initialPath]);
  const [stack, setStack] = useState<StoreView[]>(opening.stack);
  const [story, setStory] = useState<{ story: StoreStory; source: HTMLElement | null } | null>(null);
  const [lightbox, setLightbox] = useState<{ items: StoreMedia[]; index: number } | null>(null);
  const [install, setInstall] = useState(false);
  const [toastText, setToastText] = useState("");
  const [toastOn, setToastOn] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const scrolls = useRef(new Map<string, number>());
  const toastTimer = useRef(0);
  const view = stack[stack.length - 1] ?? { name: "mine" };
  const key = stack.map(viewKey).join(">");

  // «apps/folder»: the sheet opens over Le mie App once the page is there.
  useEffect(() => {
    if (opening.install) setInstall(true);
  }, [opening.install]);

  const toast = useCallback((text: string) => {
    setToastText(text);
    setToastOn(true);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToastOn(false), 3200);
  }, []);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  /** Where the page was, kept as it is left, so going back finds it there. */
  const remember = () => {
    if (scroller.current) scrolls.current.set(key, scroller.current.scrollTop);
  };
  const navigate = (next: StoreView[]) => {
    remember();
    setStory(null);
    setStack(next);
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTop = scrolls.current.get(key) ?? 0;
    setScrolled(el.scrollTop > (view.name === "detail" ? 150 : 40));
    // Only when the page changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const frame = useRef(0);
  const onScroll = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const el = scroller.current;
      if (el) setScrolled(el.scrollTop > (view.name === "detail" ? 150 : 40));
    });
  };

  const request = useCallback(
    async <T,>(command: Command): Promise<T | undefined> => {
      try {
        const result = await client.request<T>(command);
        void store.refresh().catch(() => {});
        return result ?? (true as unknown as T);
      } catch (error) {
        toast(failure(error));
        return undefined;
      }
    },
    [client, store, toast],
  );

  const openSection = useCallback(
    (section: string) => {
      if (section === "wallet" || section === "connect") onOpenConnect?.();
      else onOpenSection?.(section);
    },
    [onOpenConnect, onOpenSection],
  );

  const openApp = (app: StoreApp) => {
    const workspace = workspaceStore(client);
    if (app.tier === "certified") {
      const tab = INCLUDED_TABS[app.id];
      if (!tab) return;
      workspace.showTool(tab);
    } else {
      // The core's target: a package's own page, or the page a server's tool shows (`{ kind: "server" }`).
      const target = app.openTarget;
      if (!target) return;
      workspace.showApp(target, app.name);
    }
    onClose?.();
  };

  const run = async (app: StoreApp, state: CtaState, here?: boolean) => {
    switch (state.kind) {
      case "open":
        openApp(app);
        return;
      case "managed":
        openSection(state.section);
        return;
      case "enable": {
        const done = await request({ method: "apps.setEnabled", id: app.id, enabled: true });
        if (done) toast(t("chat.store.appsScreen.isEnabledAgain", { name: app.name }));
        return;
      }
      case "update":
      case "approve": {
        // What widens is approved where it is shown: on the app's page or in Aggiornamenti.
        if (state.kind === "approve" && !here) {
          navigate([...stack, { name: "detail", id: app.id }]);
          return;
        }
        const next = app.entry.next;
        if (!next) return;
        store.mark(app.id, { phase: "updating", progress: 0.18 });
        const tick = window.setTimeout(() => store.mark(app.id, { phase: "updating", progress: 0.62 }), 160);
        const done = await request({ method: "apps.publish", id: app.id, version: next });
        window.clearTimeout(tick);
        if (done) {
          store.mark(app.id, { phase: "updating", progress: 1 });
          await store.refresh().catch(() => {});
          toast(t("chat.shared.versionInUse", { name: app.name, versionLabel: versionLabel(app.entry, next) ?? "" }));
        }
        window.setTimeout(() => store.mark(app.id, undefined), done ? 420 : 0);
        return;
      }
      case "included":
        toast(t("chat.store.appsScreen.isPartOfCadregaItsAlreadyHere", { name: app.name }));
        return;
      case "get":
      case "installed":
        navigate([...stack, { name: "detail", id: app.id }]);
        return;
      default:
        return;
    }
  };

  useEscape(() => {
    if (stack.length > 1) {
      navigate(stack.slice(0, -1));
      return true;
    }
    return false;
  });

  const api: StoreApi = {
    client,
    catalog,
    progress,
    asset,
    // A page opened from another stacks over it, so «Indietro» and Escape go back to where it was opened.
    push: (next) => viewKey(next) !== viewKey(view) && navigate([...stack, next]),
    back: () => navigate(stack.length > 1 ? stack.slice(0, -1) : [{ name: "mine" }]),
    canGoBack: stack.length > 1,
    scrolled,
    openStory: (next, source) => setStory({ story: next, source }),
    openLightbox: (items, index) => items.length && setLightbox({ items, index: Math.max(0, index) }),
    openInstall: () => setInstall(true),
    openConnect: (to) => onOpenConnect?.(to),
    connections: wallet?.connections ?? [],
    openSection,
    toast,
    run,
    request,
    layer,
    root,
  };

  const cards = (wallet?.connections ?? []).filter((connection) => isConnectCard(connection));
  return (
    <StoreContext.Provider value={api}>
      <div className="ax-wrap">
        <div ref={setRoot} className="ax" aria-label={t("chat.store.appsScreen.cadregaApps")}>
          <nav className="ax-rail" aria-label={t("chat.store.appsScreen.appSections")}>
            <div className="ax-nav">
              <button
                type="button"
                className={`ax-nav-i${view.name === "mine" ? " is-on" : ""}`}
                aria-current={view.name === "mine" ? "page" : undefined}
                onClick={() => navigate([{ name: "mine" }])}
              >
                <Icon name="stApps" />
                <span>{t("chat.shared.myApps")}</span>
              </button>
            </div>
            <div className="ax-rail-end">
              <button type="button" className="ax-btn" data-setting="apps-folder" onClick={api.openInstall}>
                <Icon name="folder" /> {t("chat.store.myApps.installFolderOrGit")}
              </button>
              <button
                type="button"
                className="ax-connect"
                title={cards.length ? `${cards.slice(0, 3).map((card) => card.label).join(", ")}${cards.length > 3 ? t("chat.shared.andMore", { value: cards.length - 3 }) : ""}` : t("chat.shared.servicesRequiringSignInOrAKey")}
                onClick={() => onOpenConnect?.()}
              >
                <Deck colors={cards.slice(0, 3).flatMap((card) => (card.color ? [card.color] : []))} />
                <span className="ax-connect-copy">
                  <b>Connect</b>
                </span>
              </button>
            </div>
          </nav>
          <main className="ax-main">
            <div ref={scroller} className="ax-scroll" onScroll={onScroll}>
              {entries === null ? (
                <div className="ax-page">
                  <div className="ax-pk-read">
                    <PrepSpinner label={t("chat.store.appsScreen.loadingApps")} />
                  </div>
                </div>
              ) : view.name === "included" ? (
                <IncludedView key={key} />
              ) : view.name === "updates" ? (
                <AppUpdates key={key} />
              ) : view.name === "detail" ? (
                <AppDetail key={key} id={view.id} />
              ) : (
                <MyApps key={key} />
              )}
            </div>
          </main>
          {story && <StoryModal key={story.story.id} story={story.story} source={story.source} onClose={() => setStory(null)} />}
          {lightbox && <Lightbox items={lightbox.items} index={lightbox.index} onClose={() => setLightbox(null)} />}
          {install && <InstallSheet onClose={() => setInstall(false)} />}
          <div ref={setLayer} className="ax-layer-host" />
          <div className={`ax-toast${toastOn ? " is-on" : ""}`} role="status" aria-live="polite">
            {toastText}
          </div>
        </div>
      </div>
    </StoreContext.Provider>
  );
}
