import { useEffect, useMemo, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import type {
  BrowserAction,
  BrowserDownload,
  BrowserDownloadAction,
  BrowserOwner,
  BrowserState,
  BrowserVisit,
} from "../../../packages/contracts/src/browser";
import { Icon, useCell } from "./ui";
import { useT } from "./i18n";
import { appsOff, appViewCards, offTools } from "./settings/appsStore";
import type { AppViewCard } from "@cadrega/contracts";
import { domOccluded, pageCover, panelMoving, trackLayout } from "./chatOverlay";
import { TOOL_CARDS, type ToolType } from "./workspaceState";
import { AddressField, searchQuery, searchUrl } from "./BrowserAddress";
import { fold } from "../../../packages/browser/src/omnibox";
import { HeldNotice } from "./BrowserHeld";
import { MostViewed } from "./BrowserMostViewed";
import {
  BrowserMenu,
  ClearDataDialog,
  DeviceBar,
  FindBar,
  HistoryPanel,
} from "./BrowserMenu";
import { DownloadsPanel } from "./BrowserDownloads";
import { readKept, writeKept } from "./newTabKept";
import "./browser.css";

export function BrowserView({
  owner,
  acquireOwner,
  conversationOwner,
  tabId,
  hidden,
  onTool,
  full = false,
  composerHidden = false,
  onToggleComposer,
  sideChat = false,
  onApp,
  restoreUrl,
  chrome: withChrome = true,
  onSwitchTab,
  keepKey,
}: {
  client?: Client;
  owner?: BrowserOwner;
  acquireOwner: () => BrowserOwner;
  conversationOwner?: BrowserOwner;
  tabId?: string;
  hidden: boolean;
  /** The "Strumenti" cards of a new tab turn it into one of the tools. */
  onTool?: (type: ToolType) => void;
  /** A chat is open: "Chat laterale" is one of the tools. */
  onApp?: (card: AppViewCard) => void;
  sideChat?: boolean;
  /** The address a tab had before the app restarted: opened when it is shown. */
  restoreUrl?: string;
  /** The full view: the menu can hide the chat's composer floating over the page. */
  full?: boolean;
  composerHidden?: boolean;
  onToggleComposer?: () => void;
  /** The address bar, its buttons and its menus. In a surface of the native shell they
   * are the shell's, and only a new tab's page is drawn here. */
  chrome?: boolean;
  /** «Passa alla scheda»: the browser tab of this ID, in front. */
  onSwitchTab?: (browserTabId: string) => void;
  /** The workspace tab's id: what a new tab's view (its open site, its scroll) is kept by
   *  (newTabKept.ts). A new tab has no browser tab yet: its browser id cannot keep anything. */
  keepKey?: string;
}) {
  const t = typeof useT === "function" ? useT() : (((key: string) => key) as ReturnType<typeof useT>);
  const off = useCell(appsOff);
  const appCards = useCell(appViewCards);
  const bridge = window.cadregaDesktop?.browser;
  const [state, setState] = useState<BrowserState>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [panel, setPanel] = useState<"downloads" | "history" | null>(null);
  const [clearing, setClearing] = useState(false);
  const [finding, setFinding] = useState(false);
  /** The person asked for the address while the page is held: the notice gives it its place back. */
  const [addressing, setAddressing] = useState(false);
  const [deviceBar, setDeviceBar] = useState(false);
  const [recent, setRecent] = useState<BrowserVisit[]>([]);
  /** The site "Più viste" has open, on an empty tab; as left, in a page opened again (newTabKept.ts). */
  const [viewedHost, setViewedHost] = useState<string | null>(() => readKept(keepKey)?.host ?? null);
  /** The visits have been read once: until then a kept site is not judged gone (`MostViewed`). */
  const [historyRead, setHistoryRead] = useState(false);
  const newTab = useRef<HTMLDivElement>(null);
  const keptTop = useRef(readKept(keepKey)?.top ?? 0);
  const keepTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const keepView = () => {
    clearTimeout(keepTimer.current);
    keepTimer.current = setTimeout(() => writeKept(keepKey, { host: viewedHost, top: newTab.current?.scrollTop ?? 0 }), 150);
  };
  // The site chosen is kept as it changes, once the view left has been put back (`keptTop` < 0).
  useEffect(() => {
    if (keptTop.current < 0) writeKept(keepKey, { host: viewedHost, top: newTab.current?.scrollTop ?? 0 });
  }, [keepKey, viewedHost]);
  const [historyTick, setHistoryTick] = useState(0);
  // The column scrolled back where it was left, once what it lists is there to scroll (its visits).
  useEffect(() => {
    const el = newTab.current;
    if (keptTop.current < 0 || !el) return;
    if (keptTop.current === 0 || el.scrollHeight - el.clientHeight >= keptTop.current || historyRead) {
      el.scrollTop = keptTop.current;
      keptTop.current = -1;
    }
  }, [recent, viewedHost, historyRead]);
  const [downloads, setDownloads] = useState<BrowserDownload[]>([]);
  /** A still of the page, behind an app menu that had to hide the native view. */
  const [still, setStill] = useState<{
    src: string;
    width: number;
    height: number;
  }>();
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const host = useRef<HTMLDivElement>(null);
  const chrome = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const tab = state?.tabs.find((t) => t.id === tabId);
  const run = async (fn: () => Promise<unknown>) => {
    setError("");
    setBusy(true);
    try {
      return await fn();
    } catch (error) {
      setError(
        String(error).replace(
          /^Error: (Error invoking remote method '[^']+': )?(Error: )?/,
          "",
        ),
      );
    } finally {
      setBusy(false);
    }
  };
  const action = (value: BrowserAction) =>
    bridge && owner
      ? run(() => bridge.action(owner, value))
      : Promise.resolve();
  /** `typed`: what the person typed in the field, when the address comes from there. */
  const navigate = (raw: string, typed?: string) => {
    const value = raw.trim();
    if (!value) return;
    if (!bridge) {
      setError(t("browser.view.openDesktopToBrowse"));
      return;
    }
    let url = value;
    if (!/^https?:\/\//i.test(value)) {
      if (
        /^[a-z][a-z0-9+.-]*:/i.test(value) &&
        !/^(localhost|[\d.]+):\d+/i.test(value)
      ) {
        setError(t("browser.view.httpUrlRequired"));
        return;
      }
      const local = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(
        value,
      );
      url = local
        ? "http://" + value
        : !/\s/.test(value) && value.includes(".")
          ? "https://" + value
          : searchUrl(value);
    }
    setPanel(null);
    const currentOwner = acquireOwner();
    void run(() =>
      bridge.action(
        currentOwner,
        // `typed` rides along: the host counts the visit as typed (the schema drops it for agents).
        (tab
          ? { action: "navigate", tabId: tab.id, url, ...(typed !== undefined ? { typed } : {}) }
          : { action: "open", newTab: true, url, ...(typed !== undefined ? { typed } : {}) }) as BrowserAction,
      ),
    );
  };
  // Parked tabs follow nothing. Each page's title would otherwise render all of them.
  useEffect(() => {
    if (!bridge || hidden) return;
    let live = true;
    // Refused in a window on another Computer, where this Mac's browser is not for its pages
    // (apps/desktop/computer.ts): then this view follows nothing, and the refusal is taken here
    // (it was left unhandled, a line of noise in the window's log at every new tab's page).
    void bridge.state().then(
      (s) => {
        if (live) setState(s);
      },
      () => {},
    );
    // A push tells every page: only this one's changes render it.
    const own = (s: BrowserState) => JSON.stringify(s.tabs.find((t) => t.id === tabId));
    const off = bridge.subscribe((next) =>
      setState((was) =>
        was && was.available === next.available && was.passwordStorage === next.passwordStorage && own(was) === own(next) ? was : next,
      ),
    );
    return () => {
      live = false;
      off();
    };
  }, [bridge, hidden, tabId]);
  // A tab saved with a page reopens it the first time it is shown, not at
  // start: every restored tab loading at once would cost memory for nothing.
  const restoring = useRef(false);
  useEffect(() => {
    if (!bridge || hidden || tabId || !restoreUrl || restoring.current) return;
    restoring.current = true;
    void run(() =>
      bridge.action(acquireOwner(), { action: "open", newTab: true, url: restoreUrl }),
    );
  }, [bridge, hidden, tabId, restoreUrl]);
  // The history behind the address field's suggestions, "Cronologia" and "Più viste".
  const historyOwner =
    owner?.conversationId ?? conversationOwner?.conversationId;
  const live = !!tab && tab.url !== "about:blank";
  // The person holds the page an agent drives (docs/browser.md): the row says so for the moment.
  const held = live && tab.controlled ? tab.held : undefined;
  useEffect(() => {
    if (!held) setAddressing(false);
  }, [!!held]);
  useEffect(() => {
    if (!bridge || !historyOwner || hidden) return;
    let stale = false;
    void bridge
      .history(historyOwner)
      .then((visits) => {
        if (stale) return;
        setRecent(visits);
        setHistoryRead(true);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [bridge, historyOwner, hidden, tab?.document, historyTick]);
  const forget = (url: string) => {
    if (!bridge || !historyOwner) return;
    setRecent((visits) => visits.filter((v) => v.url !== url));
    void bridge
      .forgetVisit(historyOwner, url)
      .catch((e) => setError(String(e)))
      .finally(() => setHistoryTick((n) => n + 1));
  };
  /** A past search forgotten: every page of the engine's for it. */
  const forgetSearch = (query: string) => {
    const key = fold(query.trim()).text;
    const pages = recent.filter((v) => {
      const q = searchQuery(v.url);
      return q !== null && fold(q).text === key;
    });
    for (const page of pages) forget(page.url);
  };
  /** «Cancella cronologia di navigazione»: the history only; sign-ins and cache stay. */
  const clearHistory = () => {
    if (!bridge || !historyOwner) return;
    setRecent([]);
    void run(() => bridge.clearData(historyOwner, { history: true, cookies: false, cache: false })).finally(() =>
      setHistoryTick((n) => n + 1),
    );
  };
  // The chat's open tabs, for «Passa alla scheda».
  const openTabs = useMemo(
    () =>
      (state?.tabs ?? [])
        .filter((t) => t.conversationId === tab?.conversationId && t.url !== "about:blank")
        .map((t) => ({ id: t.id, url: t.url, title: t.title })),
    [state?.tabs, tab?.conversationId],
  );
  // The downloads of this browser: listed once the popover opens, then kept current.
  const downloadOwner = historyOwner;
  useEffect(() => {
    if (!bridge || !downloadOwner || panel !== "downloads") return;
    let stale = false;
    const fetch = () =>
      void bridge
        .downloads(downloadOwner)
        .then((list) => {
          if (!stale) setDownloads(list);
        })
        .catch(() => {});
    fetch();
    const off = bridge.subscribeDownloads(() => fetch());
    return () => {
      stale = true;
      off();
    };
  }, [bridge, downloadOwner, panel]);
  useEffect(() => {
    if (hidden) {
      setMenu(null);
      setPanel(null);
    }
  }, [hidden]);
  // A page gone: its find bar and device bar go with it.
  useEffect(() => {
    if (!live) {
      setFinding(false);
      setDeviceBar(false);
    }
  }, [live]);
  useEffect(() => {
    if (tab?.viewport.mode === "fixed") setDeviceBar(true);
  }, [tab?.viewport.mode]);
  useEffect(() => {
    if (!panel) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (
        !target?.closest(".browser-popover") &&
        !target?.closest("[data-popover-keep]") &&
        !target?.closest(".menu")
      )
        setPanel(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPanel(null);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape);
    };
  }, [panel]);
  // The page fills the panel to its bottom edge; the chat floats over it in a view
  // of its own. A change of address is not a change of surface: the view stays
  // where it is while the page navigates, with no blink between two addresses.
  const liveId = live ? tab.id : undefined;
  useEffect(() => {
    if (!bridge || hidden || !liveId) return;
    let previous = "",
      covered = false,
      covering: Promise<void> | null = null,
      disposed = false,
      clear: ReturnType<typeof setTimeout> | undefined;
    const send = (value: Parameters<typeof bridge.surface>[0]) => {
      const key = JSON.stringify(value);
      if (key === previous) return;
      previous = key;
      void bridge.surface(value).catch((error) => setError(String(error)));
    };
    const cover = (value: Parameters<typeof bridge.surface>[0], width: number, height: number) => {
      covered = true;
      clearTimeout(clear);
      clear = undefined;
      return (covering = bridge
        .freeze(liveId)
        .catch(() => null)
        .then(
          (image) =>
            new Promise<void>((done) => {
              if (disposed || !covered) return done();
              if (image) setStill({ src: image, width, height });
              requestAnimationFrame(() => {
                if (!disposed && covered) send(value);
                done();
              });
            }),
        ));
    };
    const stop = trackLayout([host.current], () => {
      const rect = host.current?.getBoundingClientRect();
      const panel = host.current?.closest(".workspace-panel");
      const width = rect
        ? Math.floor(Math.min(rect.right, innerWidth) - Math.max(0, rect.x))
        : 0;
      const height = rect
        ? Math.floor(Math.min(rect.bottom, innerHeight) - Math.max(0, rect.y))
        : 0;
      const occluded =
        domOccluded() ||
        panelMoving(panel) ||
        !panel?.classList.contains("is-open") ||
        width < 60 ||
        height < 50;
      // Moving, its rectangle is the motion's: what it measures comes when it rests.
      if (!occluded)
        setStage((s) =>
          s.width === width && s.height === height ? s : { width, height },
        );
      const value = {
        tabId: liveId,
        bounds: rect
          ? {
              x: Math.max(0, Math.round(rect.x)),
              y: Math.max(0, Math.round(rect.y)),
              width: Math.max(1, width),
              height: Math.max(1, height),
            }
          : null,
        occluded,
      };
      if (!occluded) {
        covered = false;
        send(value);
        // The still stays under the view until the view is surely back on top.
        clear ??= setTimeout(() => {
          clear = undefined;
          if (!disposed && !covered) setStill(undefined);
        }, 200);
        return;
      }
      if (covered) return;
      // One of the app's menus opens over the page, or the panel starts to move:
      // the native view has to go, or it would paint over the menu and tear on
      // the way. A still of the page takes its place first.
      void cover(value, width, height);
    });
    // A chat leaving asks for it ahead of its motion (moveset/Moveset.tsx).
    const now = () => {
      if (covered) return covering ?? Promise.resolve();
      const rect = host.current?.getBoundingClientRect();
      if (!rect) return Promise.resolve();
      const width = Math.floor(rect.width),
        height = Math.floor(rect.height);
      return cover({ tabId: liveId, bounds: { x: Math.max(0, Math.round(rect.x)), y: Math.max(0, Math.round(rect.y)), width: Math.max(1, width), height: Math.max(1, height) }, occluded: true }, width, height);
    };
    pageCover.now = now;
    return () => {
      disposed = true;
      clearTimeout(clear);
      stop();
      if (pageCover.now === now) pageCover.now = null;
      setStill(undefined);
      void bridge.surface({ tabId: null, bounds: null });
    };
  }, [bridge, hidden, liveId]);

  // The native shell can expose a parked surface before React hears it is in front.
  // Keep the new tab's page laid out in its inert TabBody, with its own scroll position.
  const nativeHome = !withChrome && !tabId && !restoreUrl;
  if (hidden && !nativeHome) return null;
  /**
   * Several pages: the first takes this empty tab, the others get their own. One at
   * a time, because the host lets go of a chat's pages at the end of each action,
   * and that would cut off one still opening.
   */
  const openAll = async (urls: string[]) => {
    if (!bridge) return;
    setViewedHost(null);
    for (const url of urls) await run(() => bridge.action(acquireOwner(), { action: "open", newTab: true, url }));
  };
  const download = (value: BrowserDownloadAction) => {
    if (bridge) void run(() => bridge.download(value));
  };
  const resize = (value: { width: number; height: number } | null) =>
    tab &&
    void action({
      action: "resize",
      tabId: tab.id,
      viewport: value ? { mode: "fixed", ...value } : { mode: "fit" },
    });
  return (
    <div
      className={`browser-view ${live ? "is-live" : "is-new"} ${full ? "is-full" : ""}`}
    >
      <div className="browser-chrome" ref={chrome} hidden={!withChrome}>
        <div className="browser-navigation">
          <div className="browser-pill browser-nav">
            <button
              type="button"
              aria-label={t("common.back")}
              data-tip={t("common.back")}
              data-tip-place="above"
              disabled={!tab?.canBack || busy}
              onClick={() => void action({ action: "back", tabId: tab!.id })}
            >
              <Icon name="back" />
            </button>
            <button
              type="button"
              aria-label={t("browser.view.forward")}
              data-tip={t("browser.view.forward")}
              data-tip-place="above"
              disabled={!tab?.canForward || busy}
              onClick={() => void action({ action: "forward", tabId: tab!.id })}
            >
              <Icon name="forward" />
            </button>
            <span className="browser-pill-sep" aria-hidden="true" />
            <button
              type="button"
              aria-label={t("browser.view.reload")}
              data-tip={t("browser.view.reload")}
              data-tip-place="above"
              disabled={!tab || busy}
              onClick={() => void action({ action: "reload", tabId: tab!.id })}
            >
              <Icon
                name="refresh"
                className={tab?.loading ? "browser-loading" : ""}
              />
            </button>
          </div>
          {held && !addressing ? (
            <HeldNotice
              held={held}
              onKeep={bridge?.keep && tab ? () => void run(() => bridge.keep!(tab.id)) : undefined}
              onAddress={() => setAddressing(true)}
            />
          ) : (
            <AddressField
              url={live ? tab.url : ""}
              visits={recent}
              tabs={onSwitchTab ? openTabs : undefined}
              selfId={tab?.id}
              failure={live ? tab.failure : undefined}
              onSwitch={onSwitchTab}
              onForgetSearch={forgetSearch}
              onRetry={tab ? () => void action({ action: "reload", tabId: tab.id }) : undefined}
              autoFocus={!live || addressing}
              busy={busy}
              onFocus={() => {
                acquireOwner();
                setMenu(null);
                setPanel(null);
              }}
              onOpenList={() => setHistoryTick((n) => n + 1)}
              onNavigate={navigate}
              onForget={forget}
            />
          )}
          <div className="browser-pill browser-tools">
            <button
              type="button"
              className={panel === "downloads" ? "is-open" : ""}
              aria-label={t("browser.downloads.title")}
              aria-haspopup="dialog"
              aria-expanded={panel === "downloads"}
              data-tip={t("browser.downloads.title")}
              data-tip-place="above"
              disabled={!bridge || !downloadOwner}
              data-popover-keep=""
              onClick={() => {
                setMenu(null);
                setPanel((p) => (p === "downloads" ? null : "downloads"));
              }}
            >
              <Icon name="download" />
            </button>
          </div>
          <button
            ref={more}
            type="button"
            className={`browser-more ${menu ? "is-open" : ""}`}
            aria-label={t("browser.menu.optionsLabel")}
            aria-expanded={!!menu}
            aria-haspopup="menu"
            data-tip={t("browser.menu.optionsLabel")}
            data-tip-place="above"
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              const el = event.currentTarget;
              setPanel(null);
              setMenu((m) => (m ? null : el));
            }}
            onClick={(event) => {
              if (event.detail === 0) setMenu(menu ? null : event.currentTarget);
            }}
          >
            <Icon name="more" />
          </button>
        </div>
        {finding && tab && live && (
          <FindBar
            tab={tab}
            onFind={(text, forward, again) => {
              // Electron's findNext starts a new search: true for new text, false to step.
              if (bridge)
                void bridge.find(tab.id, text, { forward, findNext: !again });
            }}
            onStop={() => {
              setFinding(false);
              if (bridge) void bridge.stopFind(tab.id);
            }}
          />
        )}
        {deviceBar && tab && live && (
          <DeviceBar
            tab={tab}
            stage={stage}
            onViewport={resize}
            onClose={() => {
              setDeviceBar(false);
              if (tab.viewport.mode === "fixed") resize(null);
            }}
          />
        )}
        {panel === "downloads" && <DownloadsPanel downloads={downloads} onAction={download} />}
        {panel === "history" && (
          <HistoryPanel
            visits={recent}
            onOpen={(url) => {
              setPanel(null);
              navigate(url);
            }}
            onForget={forget}
            onClear={() => {
              setPanel(null);
              setClearing(true);
            }}
            onClose={() => setPanel(null)}
          />
        )}
      </div>
      {menu && (
        <BrowserMenu
          anchor={menu}
          onClose={() => setMenu(null)}
          tab={tab}
          live={live}
          deviceBar={deviceBar}
          passwords={!!state?.passwordStorage}
          composerHidden={composerHidden}
          actions={{
            find: () => setFinding(true),
            print: () => tab && bridge && void run(() => bridge.print(tab.id)),
            zoom: (factor) =>
              tab && bridge && void run(() => bridge.zoom(tab.id, factor)),
            toggleDevice: () => {
              if (deviceBar) {
                setDeviceBar(false);
                if (tab?.viewport.mode === "fixed") resize(null);
              } else setDeviceBar(true);
            },
            screenshot: () =>
              tab &&
              bridge &&
              owner &&
              void run(async () => {
                await bridge.action(owner, {
                  action: "screenshot",
                  tabId: tab.id,
                });
                await bridge.evidence(tab.id);
              }),
            downloads: () => setPanel("downloads"),
            history: () => {
              setHistoryTick((n) => n + 1);
              setPanel("history");
            },
            clearData: () => setClearing(true),
            clearHistory,
            fillPassword: () =>
              tab && bridge && void run(() => bridge.fillPassword(tab.id)),
            savePassword: () =>
              tab && bridge && void run(() => bridge.savePassword(tab.id)),
            forgetPasswords: () =>
              tab && bridge && void run(() => bridge.forgetPasswords(tab.id)),
            assign:
              tab &&
              bridge &&
              conversationOwner &&
              tab.conversationId !== conversationOwner.conversationId
                ? () => void run(() => bridge.assign(tab.id, conversationOwner))
                : undefined,
            handBack:
              (tab?.takenOver || tab?.held) && tab.controlled && bridge
                ? () => void run(() => bridge.handBack(tab.id))
                : undefined,
            keep:
              tab?.held && tab.controlled && bridge?.keep
                ? () => void run(() => bridge.keep!(tab.id))
                : undefined,
            pin: tab && bridge?.pin ? () => void run(() => bridge.pin!(tab.id, !tab.pinned)) : undefined,
            videoPip: tab?.video && bridge?.videoPip ? () => void run(async () => void (await bridge.videoPip!(tab.id))) : undefined,
            takeControl:
              tab?.controlled && bridge && owner
                ? () => void run(() => bridge.takeControl(owner.conversationId))
                : undefined,
            toggleComposer: full ? onToggleComposer : undefined,
          }}
        />
      )}
      {clearing && (
        <ClearDataDialog
          onClose={() => setClearing(false)}
          onClear={async (what) => {
            if (!bridge || !historyOwner) return;
            await run(() => bridge.clearData(historyOwner, what));
            setHistoryTick((n) => n + 1);
            setClearing(false);
          }}
        />
      )}
      {(error || tab?.error || tab?.notice) && (
        <div className="browser-error" role="status">
          {error || tab?.error || tab?.notice}
          <button aria-label={t("browser.view.dismissNotice")} onClick={() => setError("")}>
            ×
          </button>
        </div>
      )}
      <div
        ref={host}
        className={`browser-native-host ${deviceBar && live ? "is-device" : ""}`}
      >
        {!live ? (
          <div className="newtab" ref={newTab} onScroll={() => keptTop.current < 0 && keepView()}>
            <div className="newtab-column">
              {onTool && !viewedHost && (
                <>
                  <h3 className="newtab-heading">{t("browser.view.toolsHeading")}</h3>
                  <div className="newtab-tools">
                    {TOOL_CARDS.filter((card) => (!card.chat || sideChat) && !offTools(off).has(card.type)).map((card) => (
                      <button
                        key={card.type}
                        type="button"
                        className="newtab-card"
                        data-tool={card.type}
                        onClick={() => onTool(card.type)}
                      >
                        <Icon name={card.icon} />
                        <span className="newtab-card-label">{card.label}</span>
                        {card.keys && (
                          <kbd className="newtab-keys">{card.keys.join("")}</kbd>
                        )}
                      </button>
                    ))}
                  </div>
                  {onApp && !!appCards.length && (
                    <>
                      <h3 className="newtab-heading">{t("browser.view.appsHeading")}</h3>
                      <div className="newtab-tools">
                        {appCards.map((card) => (
                          <button key={JSON.stringify(card.target)} type="button" className="newtab-card" data-app={card.label} onClick={() => onApp(card)}>
                            <Icon name="layers" />
                            <span className="newtab-card-label">{card.label}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </>
              )}
              <MostViewed
                visits={recent}
                host={viewedHost}
                loading={!historyRead}
                onHost={setViewedHost}
                onOpen={(url) => navigate(url)}
                onOpenAll={openAll}
                onForget={(urls) => urls.forEach(forget)}
              />
              {!bridge && (
                <p className="browser-desktop-note">
                  {t("browser.view.desktopNote")}
                </p>
              )}
            </div>
          </div>
        ) : still ? (
          <img
            className="browser-still"
            src={still.src}
            width={still.width}
            height={still.height}
            alt=""
          />
        ) : null}
      </div>
    </div>
  );
}
