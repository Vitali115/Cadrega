import { EmptyGlyph, IllustratedEmpty } from "./EmptyState";
import { agentArrow } from "./inlineIcons";
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { Client } from "@cadrega/client";
import { StripDrag } from "./moveset/stripDrag";
import { exposeTabs, keptTabs, readyTabs } from "./moveset/expose";
import type { Conversation } from "@cadrega/contracts";
import type { CanvasApi, mountCanvas } from "./canvas/canvasApp";
import { createCanvasBackend } from "./canvas/backend";
import { createDictation } from "./canvas/dictation";
import { modelStore } from "./models";
import { Icon, basename, useCell } from "./ui";
import { ChatMenuButton } from "./ChatMenu";
import { SideChatView, createSideChat } from "./WorkspaceTools";
import { draftText } from "./Composer";
import {
  CHAT_TAB,
  NEW_CHAT,
  TOOLS,
  tabCount,
  tabTitle,
  panelChatPlace,
  sideConversation,
  workspaceStore,
  type WorkspaceTab,
  type WorkspaceView,
  isNewTab,
  isDraft,
} from "./workspaceState";
export { tabTitle } from "./workspaceState";
import { PanelMotion } from "./workspaceMotion";
import { fileTabIcon } from "./code/fileKinds";
import { TabPreview, type PreviewAnchor } from "./TabPreview";
import { AppView } from "./AppView";
import { capturesStill } from "./tabPreviews";
import {
  captureStill,
  forgetStill,
  getStill,
  pageStill,
  rememberStill,
  tabStill,
  useStill,
} from "./tabStills";
import { appearanceStore } from "./appearance";
import { TabInFront, TabParked } from "./tabParked";
import "./workspace-panel.css";
import { BrowserView } from "./BrowserView";
import { AgentsView } from "./AgentsView";
import { MediaTab } from "./media/MediaTab";
import { WidgetsTab } from "./widgets/WidgetsTab";
import { ArtifactsView, openCollection } from "./artifacts/ArtifactsView";
import { inOtherWindow } from "./inWindow";
import {
  ActivityCard,
  toggleActivityPanel,
  useActivityOpen,
} from "./ActivityPanel";
import { Popover } from "./Popover";
import { CxMenu } from "./CxMenu";
const TerminalPanel = lazy(() => import("./TerminalPanel"));
// Pierre's diff and tree surfaces are heavy: loaded with the first such tab.
const ReviewTab = lazy(() => import("./code/ReviewTab"));
const FilesTab = lazy(() => import("./code/FilesTab"));
// Its stream and its decoder load the first time a Dispositivo tab is shown.
const DevicePanel = lazy(() => import("./device/DevicePanel"));
import type {
  BrowserOwner,
  BrowserTab,
} from "../../../packages/contracts/src/browser";
import type { Push } from "@cadrega/contracts";
import { PageTab } from "./spazio/PageTab";
import { VoiceCallTab } from "./voice/VoiceCallTab";
import { spazioStore } from "./spazio/store";
import { tPlural, useT } from "./i18n";

/** One canvas tab: the artifact editor, saving through the core's artifact folders. */
function CanvasView({
  client,
  tab,
  hidden,
}: {
  client: Client;
  tab: WorkspaceTab;
  hidden: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const store = workspaceStore(client);
  // The canvas follows the app's theme and the toolbar chosen in Appearance.
  const appearance = useCell(appearanceStore(client).state),
    theme = useCell(appearanceStore(client).theme),
    api = useRef<CanvasApi>(undefined);
  useEffect(() => api.current?.setTheme(theme), [theme]);
  useEffect(
    () => api.current?.setToolbar(appearance.canvasToolbar),
    [appearance.canvasToolbar],
  );
  useEffect(() => {
    let disposed = false,
      mounted: ReturnType<typeof mountCanvas> | undefined;
    void (async () => {
      const [{ mountCanvas }, backend] = await Promise.all([
        import("./canvas/canvasApp"),
        createCanvasBackend(client),
      ]);
      if (disposed || !host.current) return;
      void modelStore(client).load();
      // From all the tabs, not the panel in front: another chat's canvas read ahead in
      // the Panoramica mounts here too, and without its artifact it would open the latest
      // one and point its tab there for good.
      const opened = store.tabs.get().find((t) => t.id === tab.id)?.canvas;
      mounted = mountCanvas(host.current, {
        backend,
        artifactId: opened?.artifactId,
        page: opened?.page,
        theme: appearanceStore(client).theme.get(),
        toolbar: appearanceStore(client).state.get().canvasToolbar,
        // Dictation as in the chat: the core transcribes through the Codex session.
        dictation: {
          available: () =>
            !!modelStore(client).catalog.get().voice &&
            !!client.transport.transcribe,
          create: (handlers) => createDictation(client, "", handlers),
        },
        onTitle: (title) => store.rename(tab.id, title),
        onArtifact: (id, page) => store.setCanvas(tab.id, id, page),
        onOpenArtifacts: inOtherWindow() ? undefined : (kind) => openCollection(store, kind),
      });
      api.current = mounted.api;
    })().catch((error) => {
      if (!disposed) client.error.set(String(error));
    });
    return () => {
      disposed = true;
      api.current = undefined;
      mounted?.destroy();
    };
  }, [client, store, tab.id]);
  // An agent's canvas_open, or the palette, points this tab somewhere else.
  const wanted = tab.canvas;
  useEffect(() => {
    const current = api.current;
    if (!current || !wanted) return;
    const state = current.getState();
    if (
      state.artifactId !== wanted.artifactId ||
      (wanted.page && state.pageId !== wanted.page)
    )
      void current.showArtifact(wanted.artifactId, wanted.page);
  }, [wanted]);
  return <div ref={host} className="canvas-host" data-not-empty hidden={hidden} />;
}

const tabIcon = (tab: WorkspaceTab) =>
  // A File tab's glyph follows its document's type, in one colour (14.26.05).
  tab.type === "files"
    ? fileTabIcon(tab.file?.path)
    : // A new tab is Codex's "Nuova scheda" (plus-lg); a page without a favicon, Codex's globe.
      isNewTab(tab)
      ? "codexPlusLg"
      : tab.type === "browser"
        ? "codexGlobeTab"
        : // A «Voce» tab saved before calls left the panel is no tool any more.
          tab.type === "voice"
          ? "wave"
          : (TOOLS.find((tool) => tool.type === tab.type)?.icon ?? "codexGlobeTab");
/** The icon of a tab in the strip and in the menus: the page's own once it has one. */
/** A page not in front, in the Panoramica: the still its native view last drew. */
function BrowserStill({ tab }: { tab: WorkspaceTab }) {
  // The last picture at once, and a fresh small one from the page's own process,
  // wherever the page is drawn (the agents' stage, the picture-in-picture).
  const page = tab.browser?.tabId,
    preview = window.cadregaDesktop?.browser?.preview;
  const still = useStill(page ? pageStill(page) : null, page && preview ? () => preview(page) : undefined);
  return (
    <div className="tool-tab-still">
      {still ? <img src={still.image} alt="" /> : <Icon name="codexGlobeTab" />}
    </div>
  );
}
export function TabGlyph({ tab, page }: { tab: WorkspaceTab; page?: BrowserTab }) {
  const glyph =
    tab.type === "browser" && page?.favicon && page.url !== "about:blank" ? (
      <img className="icon tab-favicon" src={page.favicon} alt="" />
    ) : (
      <Icon name={tabIcon(tab)} />
    );
  // The agent is using this page now (Codex's mark): the page of its latest command in a turn
  // still going, not since gone on to another tool, not held or taken by the person
  // (docs/browser.md, «Cursore dell'agente e takeover»). Not every page of a chat whose turn runs.
  if (tab.type !== "browser" || !page?.agent) return glyph;
  // The icon fades under the arrow the pointer over the page also uses.
  return (
    <span className="icon tab-agent">
      {glyph}
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d={agentArrow} />
      </svg>
    </span>
  );
}

/**
 * The box at the end of the chat header while the tabs are hidden (04.28.52
 * recording, docs/workspace.md): a rounded
 * square with "+" until there is something beyond one empty new tab, then how
 * many tabs wait behind it, with "⤢" before it. Resting on the "+" of a new chat
 * opens the two ways to open a tab; in a chat it only names the shortcut. Resting
 * on the count lists "Schede aperte" and names, on its left, the shortcut of its
 * click: the tabs beside the chat.
 */
export function TabsBox({ client, chat }: { client: Client; chat: boolean }) {
  const t = useT();
  const store = workspaceStore(client),
    state = useCell(store.state),
    pages = useCell(store.pages),
    count = tabCount(state.tabs);
  const [menu, setMenu] = useState<{ focus: boolean } | null>(null);
  const box = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hovers = count !== null || !chat;
  const enter = () => {
    clearTimeout(timer.current);
    if (!hovers || menu) return;
    timer.current = setTimeout(
      () => setMenu({ focus: false }),
      count === null ? 100 : 117,
    );
  };
  const stay = () => clearTimeout(timer.current);
  const leave = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setMenu(null), 300);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!hovers) setMenu(null);
  }, [hovers]);
  const primary = () => {
    clearTimeout(timer.current);
    setMenu(null);
    // One empty new tab at most behind a "+": showing it is opening one.
    if (count === null && !state.tabs.length) store.newTab({ view: "side" });
    else store.showTabs();
  };
  const open = (id: string, view: WorkspaceView) => {
    setMenu(null);
    store.show(id, view);
  };
  const pageOf = (tab: WorkspaceTab) =>
    tab.browser?.tabId ? pages.get(tab.browser.tabId) : undefined;
  return (
    <>
      {count !== null && (
        <button
          type="button"
          className="icon-button chat-expand"
          aria-label={t("workspace.panel.switchToFull")}
          data-tip={t("workspace.panel.switchToFull")}
          data-tip-keys="⇧⌘F"
          onClick={() => store.setView("full")}
        >
          <Icon name="expandCorners" className="corners-glyph" />
        </button>
      )}
      <button
        ref={box}
        type="button"
        className={`icon-button tabs-box ${count === null ? "is-plus" : "is-count"} ${menu ? "is-open" : ""}`}
        aria-label={
          count === null
            ? t("workspace.panel.newTab")
            : tPlural("workspace.panel.openTabsSwitchSide", count)
        }
        aria-haspopup={hovers ? "menu" : undefined}
        aria-expanded={hovers ? !!menu : undefined}
        data-tip={
          count !== null
            ? t("workspace.panel.switchToSide")
            : chat
              ? t("workspace.panel.newTab")
              : undefined
        }
        data-tip-keys="⇧⌘B"
        data-tip-place={count !== null ? "left" : undefined}
        onPointerEnter={enter}
        onPointerMove={enter}
        onPointerLeave={leave}
        onClick={primary}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && hovers) {
            event.preventDefault();
            setMenu({ focus: true });
          }
        }}
      >
        {count === null ? (
          <Icon name="tabsBox" />
        ) : (
          <span className="tabs-box-glyph">
            <Icon name="tabsBoxEmpty" />
            <span
              className="tabs-box-count"
              data-digits={count >= 100 ? "3" : count >= 10 ? "2" : "1"}
            >
              {count >= 100 ? "99+" : count}
            </span>
          </span>
        )}
      </button>
      {menu && box.current && count === null && (
        <CxMenu
          anchor={box.current}
          align="end"
          width={274}
          className="is-compact"
          label={t("workspace.panel.newTab")}
          focusFirst={menu.focus}
          onPointerEnter={stay}
          onPointerLeave={leave}
          onClose={() => setMenu(null)}
          items={[
            {
              label: t("workspace.panel.newTab"),
              icon: "cxPlus",
              shortcut: "⇧⌘B",
              onSelect: () => store.newTab({ view: "side" }),
            },
            {
              label: t("workspace.panel.newTabFull"),
              icon: "cxExpand",
              shortcut: "⇧⌘F",
              onSelect: () => store.newTab({ view: "full" }),
            },
          ]}
        />
      )}
      {menu && box.current && count !== null && (
        <CxMenu
          anchor={box.current}
          align="end"
          width={297}
          className="is-tabs"
          label={t("workspace.panel.openTabs")}
          focusFirst={menu.focus}
          onPointerEnter={stay}
          onPointerLeave={leave}
          onClose={() => setMenu(null)}
        >
          <div className="cx-heading">{t("workspace.panel.openTabs")}</div>
          {state.tabs.map((tab) => {
            const title = tabTitle(tab);
            return (
              <div
                key={tab.id}
                role="menuitem"
                tabIndex={-1}
                className="cx-tab-row"
                data-tip={t("workspace.panel.openTabSide", { title })}
                data-tip-place="above"
                onClick={() => open(tab.id, "side")}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    open(tab.id, "side");
                  }
                }}
              >
                <span className="cx-tab-glyph">
                  <TabGlyph tab={tab} page={pageOf(tab)} />
                </span>
                <span className="cx-item-label">{title}</span>
                {tab.pinned && <Icon name="cxPinFilled" className="cx-tab-pinned" />}
                <button
                  type="button"
                  tabIndex={-1}
                  className="cx-tab-full"
                  aria-label={t("workspace.panel.openTabFull", { title })}
                  data-tip={t("workspace.panel.openTabFull", { title })}
                  data-tip-place="above"
                  onClick={(event) => {
                    event.stopPropagation();
                    open(tab.id, "full");
                  }}
                >
                  <Icon name="expandCorners" className="corners-glyph" />
                </button>
              </div>
            );
          })}
        </CxMenu>
      )}
    </>
  );
}

/** The activity summary of the full view, opened from the icon at the strip's right.
 * While the chat tab is in front the chat already shows the card docked in its
 * corner: the same button then shows or hides that one, never a second copy. */
function ActivityButton({
  client,
  conversation,
  docked,
}: {
  client: Client;
  conversation: Conversation;
  docked: boolean;
}) {
  const t = useT();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const card = useRef<HTMLElement>(null);
  const open = useActivityOpen(client, conversation.id);
  // Where the docked card stands in the chat (activity-panel.css .activity-slot:
  // 58 px down, 8 px in from the right), so the card keeps its place whichever
  // tab is in front.
  const place = (() => {
    const panel = anchor?.closest(".workspace-panel")?.getBoundingClientRect();
    return panel
      ? { top: panel.top + 58, left: panel.right - 8 - 361, bottom: "auto" }
      : undefined;
  })();
  useEffect(() => {
    if (docked) setAnchor(null);
  }, [docked]);
  return (
    <>
      <button
        type="button"
        className={`icon-button tools-env ${anchor || (docked && open) ? "is-on" : ""}`}
        aria-label={t("workspace.panel.toggleSummary")}
        aria-haspopup={docked ? undefined : "dialog"}
        aria-expanded={docked ? undefined : !!anchor}
        aria-pressed={docked ? open : undefined}
        data-tip={t("workspace.panel.toggleSummary")}
        onClick={(event) =>
          docked
            ? toggleActivityPanel(client, conversation.id)
            : setAnchor(anchor ? null : event.currentTarget)
        }
      >
        <Icon name="environmentList" />
      </button>
      {anchor && !docked && (
        <Popover
          anchor={anchor}
          onClose={() => setAnchor(null)}
          width={361}
          label={t("workspace.panel.activitySummary")}
          className="activity-popover"
          placement="below"
          style={place}
        >
          <ActivityCard
            client={client}
            conversation={conversation}
            cardRef={card}
            onReady={() => {}}
          />
        </Popover>
      )}
    </>
  );
}

interface StripActions {
  hover: (tab: WorkspaceTab | null, element?: HTMLElement) => void;
  menu: (id: string, anchor: HTMLElement, point: { x: number; y: number }) => void;
  close: (id: string) => void;
}
/** A page's own record: its tab renders when that page changes, not any other. */
const usePage = (store: ReturnType<typeof workspaceStore>, id?: string) =>
  useSyncExternalStore(store.pages.subscribe, () => (id ? store.pages.get().get(id) : undefined));
/** One tab of the strip: rendered when it changes, not when another one does. */
const StripTab = memo(function StripTab({
  tab,
  active,
  pinLabel,
  store,
  actions,
}: {
  tab: WorkspaceTab;
  active: boolean;
  pinLabel: string;
  store: ReturnType<typeof workspaceStore>;
  actions: RefObject<StripActions>;
}) {
  const t = useT();
  const page = usePage(store, tab.browser?.tabId),
    title = tabTitle(tab);
  return (
    <div
      className={`tool-tab ${active ? "active" : ""} ${tab.pinned ? "is-pinned" : ""}`}
      role="tab"
      tabIndex={0}
      aria-selected={active}
      data-tab-id={tab.id}
      onClick={() => {
        actions.current.hover(null);
        store.select(tab.id);
      }}
      // As in VS Code, a double click keeps a preview tab.
      onDoubleClick={() => store.keepTab(tab.id)}
      onContextMenu={(event) => {
        event.preventDefault();
        actions.current.hover(null);
        actions.current.menu(tab.id, event.currentTarget, { x: event.clientX, y: event.clientY });
      }}
      onPointerEnter={(event) => actions.current.hover(tab, event.currentTarget)}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          store.select(tab.id);
        }
      }}
    >
      <TabGlyph tab={tab} page={page} />
      <span
        className="tab-title"
        // A preview tab (the next file from the tree replaces it) reads in italics.
        style={tab.file?.preview ? { fontStyle: "italic" } : undefined}
      >
        {title}
      </span>
      <span
        className="tab-close"
        role="button"
        tabIndex={0}
        aria-label={t("workspace.panel.closeTabAria", { title })}
        onClick={(event) => {
          event.stopPropagation();
          actions.current.hover(null);
          actions.current.close(tab.id);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            actions.current.close(tab.id);
          }
        }}
      >
        <Icon name="close" />
      </span>
      {/* A pinned tab shows its pin at its end, where it stays: the
          "×" comes before it. Only a mark: pinning and unpinning
          are in the tab's menu (right click), so a click on the
          pin shows the tab. */}
      {tab.pinned && (
        <span className="tab-pin" role="img" aria-label={pinLabel} data-tip={pinLabel}>
          <Icon name="cxPinFilled" />
        </span>
      )}
    </div>
  );
});

export interface TabBodyProps {
  client: Client;
  tab: WorkspaceTab;
  /** The chat it belongs to, and the folder it reads. */
  chat?: Conversation;
  sideChat?: Conversation;
  cwd: string;
  /** In front of its panel, on screen. */
  front: boolean;
  focusInput?: boolean;
  /** Its component is mounted. */
  shown: boolean;
  /** In the panel on screen, not a tab kept for another chat. */
  own: boolean;
  /** Mounted out of sight. */
  parked: boolean;
  /** Parked and drawn already, in place: showing it costs the compositor only. */
  ready: boolean;
  /** A window of the Panoramica. */
  windowed: boolean;
  /** Its chat's panel: parked, a tab keeps the size it has there. */
  view: WorkspaceView;
  full: boolean;
  composerHidden: boolean;
  browserOwner?: BrowserOwner;
  onOpenChat: (id: string) => void;
  /** A browser tab's address bar and menus: the native shell draws its own. */
  browserChrome?: boolean;
}
/**
 * Parked, a tab is frozen: what happens around it (its chat, a title, another
 * tab) is read when it comes back, and only a different thing to show renders
 * it. Thirty tabs kept mounted cost nothing while nothing happens in them.
 */
function sameTabBody(a: TabBodyProps, b: TabBodyProps) {
  if (a.focusInput !== b.focusInput || a.parked !== b.parked || a.shown !== b.shown || a.front !== b.front || a.own !== b.own || a.ready !== b.ready || a.windowed !== b.windowed || a.view !== b.view) return false;
  if (a.parked) return a.tab === b.tab || JSON.stringify({ ...a.tab, title: "" }) === JSON.stringify({ ...b.tab, title: "" });
  return a.tab === b.tab && a.chat === b.chat && a.sideChat === b.sideChat && a.cwd === b.cwd && a.full === b.full && a.composerHidden === b.composerHidden && a.browserOwner?.conversationId === b.browserOwner?.conversationId;
}
/** What a tab's components read of where it is. */
const TabPlace = ({ front, parked, children }: { front: boolean; parked: boolean; children: ReactNode }) => (
  <TabInFront.Provider value={front}>
    <TabParked.Provider value={parked}>{children}</TabParked.Provider>
  </TabInFront.Provider>
);
/**
 * Each tab in a box of its own, of the one size it ever has: in front of its panel,
 * parked out of sight or as a window of the Panoramica (moveset/expose.ts). A tab
 * surface of the native shell is one of these alone (surfaces/TabSurface.tsx).
 */
export const TabBody = memo(function TabBody({
  client,
  tab,
  chat,
  sideChat,
  cwd,
  front,
  focusInput,
  shown,
  own,
  parked,
  ready,
  windowed,
  view,
  full,
  composerHidden,
  browserOwner,
  onOpenChat,
  browserChrome = true,
}: TabBodyProps) {
  const t = typeof useT === "function" ? useT() : (((key: string) => key) as ReturnType<typeof useT>);
  const store = workspaceStore(client),
    chatId = tab.owner && tab.owner !== NEW_CHAT ? tab.owner : undefined,
    pageOwner: BrowserOwner | undefined = chat ? { conversationId: chat.id, cwd: chat.cwd } : undefined;
  // Parked and not ready, it gets a first layout, then the browser skips it altogether.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!parked || ready || !el) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => el.setAttribute("data-skipped", ""));
    });
    return () => {
      cancelAnimationFrame(frame);
      el.removeAttribute("data-skipped");
    };
  }, [parked, ready]);
  return (
    <div
      ref={box}
      className="tool-tab-body"
      data-tab-body={tab.id}
      data-front={front ? "" : undefined}
      data-parked={parked ? "" : undefined}
      data-ready={ready ? "" : undefined}
      data-view={view}
      // What is not in front is not reachable, by the keyboard either.
      inert={!front}
    >
      <TabPlace front={front} parked={parked}>
        {tab.type === "browser" ? (
          <BrowserView
            key={tab.id}
            client={client}
            tabId={tab.browser?.tabId}
            keepKey={tab.id}
            restoreUrl={tab.browser?.tabId ? undefined : tab.browser?.url}
            acquireOwner={() => store.browserOwner(tab.id, pageOwner)}
            conversationOwner={browserOwner}
            owner={
              tab.browser
                ? { conversationId: tab.browser.conversationId, cwd: "" }
                : pageOwner
            }
            onApp={(card) => store.showApp(card.target, card.label, { tabId: tab.id, ...(!card.entrypoints.includes("thread") ? { full: true } : {}) })}
            onTool={(type) => {
              if (type !== "chat") store.openTool(type, tab.id);
              else if (chat && !chat.bot) void createSideChat(client, chat, tab.id);
            }}
            sideChat={!!chat && !chat!.bot}
            hidden={!front && !(windowed && isNewTab(tab))}
            full={full}
            composerHidden={composerHidden}
            onToggleComposer={() =>
              store.composerHidden.set(!store.composerHidden.get())
            }
            chrome={browserChrome}
            onSwitchTab={(browserTabId) => {
              const other = store.state.get().tabs.find((t) => t.browser?.tabId === browserTabId);
              if (other) store.select(other.id);
            }}
          />
        ) : tab.type === "canvas" ? (
          <CanvasView
            key={tab.id}
            client={client}
            tab={tab}
            // Parked and not ready, its boards go too: each is a sandboxed frame in a process
            // of its own, which a hidden or skipped page does not stop (2026-11-08, the bench's
            // fixture: parked canvases' boards drew every frame, 13 % of a core). Not shown,
            // a frame stops drawing; the canvas keeps its camera (no size, no layout).
            hidden={!shown || (parked && !ready)}
          />
        ) : tab.type === "app" ? (
          // Kept while in the background, so a page keeps what it holds, in a process of its own.
          tab.app ? (
            <div className="workspace-app" hidden={!shown}>
              <AppView
                client={client}
                target={tab.app}
                mode="tab"
                {...(chatId ? { conversationId: chatId } : {})}
                onFullscreen={(full) => store.setView(full ? "full" : "side")}
              />
            </div>
          ) : null
        ) : tab.type === "page" ? (
          // Read when in front, like Revisione: what was typed is saved on the way out.
          shown ? <PageTab key={tab.id} client={client} tab={tab} conversation={chat} /> : null
        ) : tab.type === "terminal" ? (
          shown ? (
            chatId ? (
              <Suspense
                key={`${tab.id}:${chatId}`}
                fallback={<div className="tool-view-empty">{t("workspace.panel.loadingTerminal")}</div>}
              >
                <TerminalPanel client={client} conversationId={chatId!} />
              </Suspense>
            ) : (
              <div key={tab.id} className="tool-view-empty tool-empty-state">
                <EmptyGlyph kind="terminal" size={44} />
                <span>{t("workspace.panel.emptyTerminal")}</span>
              </div>
            )
          ) : null
        ) : tab.type === "review" || tab.type === "files" ? (
          // Read when in front: a hidden tab polls nothing.
          shown ? (
            cwd ? (
              <Suspense
                key={`${tab.id}:${cwd}`}
                // Blank, not a message: the chunk is usually there in a frame.
                fallback={<div className="tool-view-empty" />}
              >
                {tab.type === "review" ? (
                  <ReviewTab
                    client={client}
                    conversation={chat}
                    cwd={cwd}
                    tab={tab}
                  />
                ) : (
                  <FilesTab
                    client={client}
                    conversation={chat}
                    cwd={cwd}
                    tab={tab}
                  />
                )}
              </Suspense>
            ) : (
              <div key={tab.id} className="tool-view-empty tool-empty-state">
                <IllustratedEmpty kind="files" text={t("workspace.panel.emptyFiles")} />
              </div>
            )
          ) : null
        ) : tab.type === "chat" ? (
          shown && sideChat ? (
            <SideChatView
              key={`${tab.id}:${sideChat.id}`}
              conversationId={sideChat.id}
              initialConversation={sideChat}
              focusInput={focusInput}
              onTitle={(title) => store.rename(tab.id, title)}
              onOpen={(id) => onOpenChat(id)}
            />
          ) : null
        ) : tab.type === "voice" ? (
          // A «Voce» tab an older workspace saved: nothing opens one any more (voice/VoiceCallTab.tsx).
          shown ? <VoiceCallTab key={tab.id} client={client} tab={tab} onClose={() => store.close(tab.id)} /> : null
        ) : tab.type === "media" ? (
          shown ? (
            chatId ? (
              <MediaTab key={`${tab.id}:${chatId}`} client={client} conversationId={chatId!} viewKey={`${tab.id}:${chatId}`} />
            ) : (
              <div key={tab.id} className="tool-view-empty tool-empty-state">
                <IllustratedEmpty kind="media" text={t("workspace.panel.emptyMedia")} />
              </div>
            )
          ) : null
        ) : tab.type === "widgets" ? (
          // Every chat's widgets: the panel of any chat, or of a new chat's page, shows them all.
          shown ? (
            <WidgetsTab key={tab.id} client={client} owner={tab.owner && !isDraft(tab.owner) ? tab.owner : undefined} onOpenChat={onOpenChat} viewKey={tab.id} />
          ) : null
        ) : tab.type === "artifacts" ? (
          // Every canvas, page and widget (Artefatti v3), from any chat's panel or a new chat's page.
          shown ? (
            <ArtifactsView key={tab.id} client={client} mode="panel" conversationId={tab.owner && !isDraft(tab.owner) ? tab.owner : undefined} onOpenChat={onOpenChat} viewKey={tab.id} />
          ) : null
        ) : tab.type === "device" ? (
          // This Mac's simulators, from any chat's panel. Parked, its stream stops (no socket,
          // no decoder); the simulator itself stays as it is, and comes back live when shown.
          shown ? (
            <Suspense key={tab.id} fallback={<div className="tool-view-empty" />}>
              <DevicePanel client={client} active={!parked} />
            </Suspense>
          ) : null
        ) : tab.type === "agents" ? (
          // Mounted only while in front: a closed lane loads nothing. Each
          // tab shows its own agent, so the Panoramica can show two. The
          // client holds the front chat's agents only: another chat's tab
          // waits for its chat. On a new chat (no conversation yet), show the
          // empty Subagenti illustration instead of a blank panel.
          shown && own ? (
            chatId && !isDraft(chatId) ? (
              <AgentsView
                key={`${tab.id}:${chatId}`}
                client={client}
                tab={tab}
              />
            ) : (
              <div key={tab.id} className="sa-view">
                <IllustratedEmpty
                  kind="agents"
                  title={t("orchestra.agentsView.noSubagentsTitle")}
                  text={t("orchestra.agentsView.noSubagentsOrBackgroundProcessesInThis")}
                />
              </div>
            )
          ) : null
        ) : null}
        {/* A page not in front is a native view it cannot be: its last still. A new
            tab is no page, its "Strumenti" show as they are. */}
        {(windowed || ready) && tab.type === "browser" && !front && !isNewTab(tab) && <BrowserStill tab={tab} />}
      </TabPlace>
    </div>
  );
}, sameTabBody);

export function WorkspacePanel({
  client,
  conversation,
  conversations,
  panelOwner,
  overlay,
  browserOwner,
  onSelectConversation,
  directory,
}: {
  client: Client;
  /** The new chat's project: what "Revisione" and "File" read in its tabs. */
  directory: string;
  /** The chat tab's "⋯" can open another chat: a fork, or a new one after "Archivia". */
  onSelectConversation?: (id: string) => void;
  /** The conversation in front: the chat tab of the full view, the activity summary. */
  conversation?: Conversation;
  /** Every chat: a tab shows its own chat's terminal, agents, folder and pages,
   * which for a pinned tab need not be the chat in front. */
  conversations: Conversation[];
  panelOwner: string;
  /** The chat in front, for "Usa in questa conversazione" on another chat's page. */
  browserOwner?: BrowserOwner;
  /** Floats over the tools while the panel fills the window: the chat. */
  overlay?: React.ReactNode;
}) {
  const t = useT();
  const store = workspaceStore(client),
    state = useCell(store.state),
    scope = useCell(store.scope),
    composerHidden = useCell(store.composerHidden),
    full = state.open && state.view === "full";
  const bridge = window.cadregaDesktop?.browser;
  // Each tab belongs to a chat (NEW_CHAT: the new chat's page) and shows that
  // chat's things: a pinned tab of another chat keeps showing its own.
  const chats = useMemo(() => new Map(conversations.map((c) => [c.id, c])), [conversations]);
  const chatOf = (tab: WorkspaceTab) =>
    !tab.owner || tab.owner === NEW_CHAT
      ? undefined
      : tab.owner === conversation?.id
        ? conversation
        : chats.get(tab.owner);
  const cwdOf = (tab: WorkspaceTab) =>
    tab.owner === NEW_CHAT ? directory : (chatOf(tab)?.cwd ?? directory);
  // The bodies are rendered apart: their way to the chats stays the same function.
  const opening = useRef(onSelectConversation);
  opening.current = onSelectConversation;
  const openChat = useCallback((id: string) => opening.current?.(id), []);
  // An agent asking to show a canvas, or a Spazio page, brings its tab forward
  // in its chat's panel.
  useEffect(() => {
    const listener = (push: Push) => {
      if (push.type === "canvas" && push.kind === "open")
        store.showCanvas(push.artifactId, push.page, push.conversationId);
      if (push.type === "spazio" && push.kind === "open")
        store.showSpazioPage(push.pageId, spazioStore(client).title(push.pageId) || t("spazio.untitled"), push.conversationId);
    };
    client.pushes.add(listener);
    return () => {
      client.pushes.delete(listener);
    };
  }, [client, store, t]);
  useEffect(() => {
    let disposed = false;
    let off: (() => void) | undefined;
    void store.load().then(async () => {
      if (disposed || !bridge) return;
      const sync = (value: Awaited<ReturnType<typeof bridge.state>>) =>
        store.syncBrowser(value, browserOwner?.conversationId);
      off = bridge.subscribe(sync);
      // Refused in a window on another Computer (apps/desktop/computer.ts): nothing to follow.
      const value = await bridge.state().catch(() => undefined);
      if (value && !disposed) sync(value);
    });
    return () => {
      disposed = true;
      off?.();
    };
  }, [store, bridge, browserOwner?.conversationId]);
  const closeTab = (id: string) => {
    const tab = store.state.get().tabs.find((t) => t.id === id);
    forgetStill(tabStill(id));
    if (tab?.browser?.tabId && bridge) {
      void bridge
        .action(
          { conversationId: tab.browser.conversationId, cwd: "" },
          { action: "close", tabId: tab.browser.tabId },
        )
        .then(() => store.close(id))
        .catch((error) => client.error.set(String(error)));
    } else store.close(id);
  };
  const [resizing, setResizing] = useState(false);
  // The strip scrolls once tabs outgrow it; the one in front stays in sight.
  const strip = useRef<HTMLDivElement>(null),
    panel = useRef<HTMLElement>(null),
    frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current
      ?.querySelector(".tool-tab.active")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [state.active, state.tabs.length]);
  // The Panoramica shows every tab at once: they all mount while it is open.
  const windows = useCell(exposeTabs) === scope,
    front = (tab: WorkspaceTab) => tab.id === state.active && state.open,
    sideComposer = !windows && panelChatPlace(state, panelOwner, conversations) === "side";
  // The other tabs stay mounted out of sight as the moveset keeps them (this chat's
  // read ahead, the chats left a moment ago, the Panoramica's spaces): coming in
  // front, they mount nothing. The bodies follow the store's order, so a chat coming
  // in front moves no mounted body in the page (an iframe moved would load again).
  // Gone (a Bot's chat has its own panel), it keeps nothing: back, it would mount
  // every chat's kept tabs at once.
  useEffect(
    () => () => {
      keptTabs.set(new Map());
      readyTabs.set(new Set());
    },
    [],
  );
  const kept = useCell(keptTabs);
  // Which tabs there are and what each shows, as one string: another chat's page
  // changing its title renders nothing here.
  useSyncExternalStore(store.tabs.subscribe, () =>
    store.tabs.get().map((t) => `${t.id}:${t.type}:${t.browser?.tabId ?? ""}:${t.canvas?.artifactId ?? ""}:${t.file?.path ?? ""}`).join(),
  );
  const every = store.tabs.get(),
    ownIds = new Set(state.tabs.map((t) => t.id)),
    // A file has one editor (its session's draft and undo history): a kept File
    // tab on a file a tab here shows, or another kept tab shows, waits unmounted.
    fileOf = (t: WorkspaceTab) =>
      t.type === "files" && t.file ? `${t.file.cwd ?? cwdOf(t)}\0${t.file.path}` : null,
    files = new Set(state.tabs.map(fileOf)),
    keptIds = new Set<string>();
  for (const id of [...kept.values()].flat()) {
    const tab = ownIds.has(id) ? undefined : every.find((t) => t.id === id),
      file = tab && fileOf(tab);
    if (file && files.has(file)) continue;
    if (file) files.add(file);
    keptIds.add(id);
  }
  const bodies = every.filter((t) => ownIds.has(t.id) || keptIds.has(t.id)),
    own = (tab: WorkspaceTab) => ownIds.has(tab.id),
    drawn = useCell(readyTabs),
    shown = (tab: WorkspaceTab) => windows || front(tab) || keptIds.has(tab.id),
    parked = (tab: WorkspaceTab) => !front(tab) && (!own(tab) || (!windows && keptIds.has(tab.id)));
  // Tabs dragged with the moveset's physics (moveset/stripDrag.ts); the order is the store's.
  const stripDrag = useRef<StripDrag | null>(null);
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const drag = new StripDrag(el, (from, to) => store.move(from, to), () => setHovered(null));
    stripDrag.current = drag;
    return () => {
      drag.dispose();
      stripDrag.current = null;
    };
  }, [store, state.open]);
  const order = state.tabs.map((t) => t.id).join();
  useLayoutEffect(() => stripDrag.current?.settle(), [order]);
  // ⌃⌥⌘← / →: the tab in front one place over, with the same motion.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.ctrlKey || !event.altKey || !event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const tabs = state.tabs,
        i = tabs.findIndex((t) => t.id === state.active),
        j = i + (event.key === "ArrowLeft" ? -1 : 1);
      if (!state.open || i < 0 || j < 0 || j >= tabs.length || !!tabs[i]!.pinned !== !!tabs[j]!.pinned) return;
      event.preventDefault();
      stripDrag.current?.remember(tabs[i]!.id);
      store.move(tabs[i]!.id, tabs[j]!.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store, state.tabs, state.active, state.open]);
  // Once the tabs outgrow the strip, "+" stays at its end over a fade.
  useLayoutEffect(() => {
    const el = strip.current;
    if (!el) return;
    const update = () =>
      el.classList.toggle("is-overflowing", el.scrollWidth > el.clientWidth + 1);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [state.tabs.length, full, state.open]);

  // The edge: a spring the chat follows (workspaceMotion.ts).
  const motion = useRef<PanelMotion>(undefined);
  useLayoutEffect(() => {
    const el = panel.current!,
      workspace = el.parentElement!;
    const m = new PanelMotion(workspace, el, () =>
      workspace.querySelector<HTMLElement>(":scope > .agent-area"),
    );
    motion.current = m;
    const observer = new ResizeObserver(() => m.measure());
    observer.observe(workspace);
    return () => {
      observer.disconnect();
      m.dispose();
      motion.current = undefined;
    };
  }, []);
  // Switching chats restores the panel at once so the edge stays still.
  const shownScope = useRef(scope);
  useLayoutEffect(() => {
    const jump = shownScope.current !== scope;
    shownScope.current = scope;
    motion.current?.go(
      { open: state.open, view: state.view, width: state.width },
      resizing || jump,
    );
  }, [state.open, state.view, state.width, resizing, scope]);
  // The right click on a tab: pin, then Codex's three ways to close.
  const [tabMenu, setTabMenu] = useState<{
    id: string;
    anchor: HTMLElement;
    point: { x: number; y: number };
  } | null>(null);

  // Previews: the tab under the pointer, and stills of pages that leave the front.
  const [hovered, setHovered] = useState<PreviewAnchor | null>(null);
  const pageOf = (tab: WorkspaceTab) =>
    tab.browser?.tabId ? store.pages.get().get(tab.browser.tabId) : undefined;
  const previous = useRef<string | null>(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = state.active;
    const tab = state.tabs.find((t) => t.id === before),
      page = tab && pageOf(tab),
      taken = page && getStill(pageStill(page.id));
    // A picture of a few seconds ago will do: going back and forth between chats
    // would photograph every page at every step.
    if (bridge && page && page.url !== "about:blank" && (!taken || Date.now() - taken.at > 5000))
      void bridge
        .freeze(page.id)
        .then((image) => image && rememberStill(pageStill(page.id), image))
        .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.active]);
  const freeze = bridge ? (id: string) => bridge.freeze(id) : undefined;
  const anchorOf = (
    tab: WorkspaceTab,
    element: HTMLElement,
  ): PreviewAnchor => ({
    tab,
    page: pageOf(tab),
    owner: chatOf(tab),
    cwd: cwdOf(tab),
    element,
  });
  // A tool drawn in this page is photographed as the pointer reaches the strip:
  // the tab in front is still drawn, nothing covers it yet (the card waits
  // 300 ms), and a switch made from the strip comes by here first. After a
  // switch it would be too late: the tab is hidden or unmounted.
  const captureFront = () => {
    const tab = state.open
      ? state.tabs.find((t) => t.id === state.active)
      : undefined;
    if (!tab || !capturesStill(tab) || frame.current?.querySelector(".tab-preview"))
      return;
    captureStill(tabStill(tab.id), frame.current?.querySelector(".tools-body") ?? null);
  };
  // What the pin of a pinned tab says: whose tab it is, when not this chat's.
  const pinnedLabel = (tab: WorkspaceTab) => {
    const chat = tab.owner !== scope ? chatOf(tab) : undefined;
    return chat
      ? t("workspace.panel.pinnedTabChat", { title: chat.title })
      : tab.owner !== scope && tab.owner === NEW_CHAT
        ? t("workspace.panel.pinnedTabNewChat")
        : t("workspace.panel.pinnedTab");
  };
  const menuTab = tabMenu ? state.tabs.find((t) => t.id === tabMenu.id) : undefined;
  // The strip's tabs are rendered apart: what they do stays one object.
  const stripActions = useRef<StripActions>(null!);
  stripActions.current = {
    hover: (tab, element) => setHovered(tab && element ? anchorOf(tab, element) : null),
    menu: (id, anchor, point) => setTabMenu({ id, anchor, point }),
    close: closeTab,
  };

  const side = !!conversation && !conversation.bot;
  return (
    <>
      <div
        className={`resizer vertical workspace-resizer ${resizing ? "dragging" : ""}`}
        role="separator"
        aria-orientation="vertical"
        aria-label={t("workspace.panel.resizerAria")}
        hidden={!state.open || full}
        onPointerDown={(event) => {
          if ((event.target as Element).closest(".swap-panes")) return;
          const el = event.currentTarget,
            workspace = el.parentElement!;
          el.setPointerCapture(event.pointerId);
          setResizing(true);
          // The panel follows the pointer here; the width is kept, for every
          // page, once when the pointer lets go.
          let dragged: number | undefined;
          const move = (e: PointerEvent) => {
            const r = workspace.getBoundingClientRect();
            const width = state.swapped
              ? e.clientX - r.left
              : r.right - e.clientX;
            dragged = Math.max(160, Math.min(r.width - 145, width));
            store.previewWidth(dragged);
          };
          const end = () => {
            setResizing(false);
            if (dragged !== undefined) store.setWidth(dragged);
            el.removeEventListener("pointermove", move);
            el.removeEventListener("pointerup", end);
            el.removeEventListener("pointercancel", end);
          };
          el.addEventListener("pointermove", move);
          el.addEventListener("pointerup", end);
          el.addEventListener("pointercancel", end);
        }}
      >
        <button
          type="button"
          className="swap-panes"
          aria-label={t("workspace.panel.swapPanes")}
          data-tip={t("workspace.panel.swapPanes")}
          data-tip-place="above"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => store.setSwapped(!state.swapped)}
        >
          <Icon name="swapPanes" />
        </button>
      </div>
      <aside
        id="tools-panel"
        ref={panel}
        className={`workspace-panel ${state.open ? "is-open" : ""} ${full ? "is-maximized" : ""} ${resizing ? "is-resizing" : ""} ${overlay ? "has-floating-chat" : ""}`}
        style={
          { "--workspace-width": `${state.width}px` } as React.CSSProperties
        }
        aria-label={t("workspace.panel.asideAria")}
        inert={!state.open}
      >
        <div className="workspace-panel-frame" ref={frame}>
          <header className="tools-header">
            <div
              className="tabs"
              role="tablist"
              ref={strip}
              onPointerEnter={captureFront}
              onPointerLeave={() => setHovered(null)}
            >
              {full && (
                <div
                  className={`tool-tab is-chat ${state.active === CHAT_TAB ? "active" : ""}`}
                  role="tab"
                  tabIndex={0}
                  aria-selected={state.active === CHAT_TAB}
                  onClick={() => {
                    setHovered(null);
                    store.select(CHAT_TAB);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      store.select(CHAT_TAB);
                    }
                  }}
                  onPointerEnter={(event) =>
                    setHovered({
                      element: event.currentTarget,
                      chat: {
                        title: conversation?.title ?? t("workspace.panel.newChat"),
                        subtitle: conversation ? basename(conversation.cwd) : "",
                        draft: draftText(conversation?.id ?? "new"),
                      },
                    })
                  }
                >
                  <Icon name="chatBubble" />
                  <span className="tab-title">
                    {conversation ? conversation.title : t("workspace.panel.newChat")}
                  </span>
                  {conversation && !conversation.bot && onSelectConversation && (
                    <span
                      className="tab-more-wrap"
                      onPointerEnter={() => setHovered(null)}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <ChatMenuButton
                        client={client}
                        conversation={conversation}
                        onSelect={onSelectConversation}
                        className="tab-more"
                      />
                    </span>
                  )}
                </div>
              )}
              {state.tabs.map((tab) => (
                <StripTab
                  key={tab.id}
                  tab={tab}
                  active={tab.id === state.active}
                  pinLabel={tab.pinned ? pinnedLabel(tab) : ""}
                  store={store}
                  actions={stripActions}
                />
              ))}
              {/* "+" follows the last tab while there is room, then stays at the
                  strip's end over a fade the tabs pass under (.is-overflowing). */}
              <span className="tab-add-wrap">
                <button
                  type="button"
                  className="icon-button tab-add"
                  aria-label={t("workspace.panel.newTab")}
                  data-tip={t("workspace.panel.newTab")}
                  onClick={() => store.newTab()}
                >
                  <Icon name="plus" />
                </button>
              </span>
            </div>
            <div className="tools-controls">
              <span className="tools-sep" aria-hidden="true" />
              {full && side && (
                <ActivityButton
                  client={client}
                  conversation={conversation}
                  docked={state.active === CHAT_TAB}
                />
              )}
              {full ? (
                <button
                  type="button"
                  className="icon-button is-on"
                  aria-label={t("workspace.panel.exitFull")}
                  data-tip={t("workspace.panel.exitFull")}
                  data-tip-keys="⇧⌘F"
                  onClick={() => store.setView("side")}
                >
                  <Icon name="collapseCorners" className="corners-glyph" />
                </button>
              ) : (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t("workspace.panel.switchToFull")}
                  data-tip={t("workspace.panel.switchToFull")}
                  data-tip-keys="⇧⌘F"
                  onClick={() => store.setView("full")}
                >
                  <Icon name="expandCorners" className="corners-glyph" />
                </button>
              )}
              <button
                type="button"
                className={`icon-button ${full ? "" : "is-on"}`}
                aria-label={
                  full ? t("workspace.panel.switchToSide") : t("workspace.panel.hideTabs")
                }
                data-tip={
                  full ? t("workspace.panel.switchToSide") : t("workspace.panel.hideTabs")
                }
                data-tip-keys="⇧⌘B"
                onClick={() => (full ? store.showTabs() : store.hideTabs())}
              >
                <Icon name="panelSplit" className="panel-split-glyph" />
              </button>
            </div>
          </header>
          <div className="tools-body">
            {bodies.map((tab) => (
              <TabBody
                key={tab.id}
                client={client}
                tab={tab}
                chat={chatOf(tab)}
                sideChat={sideConversation(tab, panelOwner, conversations)}
                cwd={cwdOf(tab)}
                front={front(tab)}
                focusInput={front(tab) && sideComposer}
                shown={shown(tab)}
                own={own(tab)}
                parked={parked(tab)}
                ready={parked(tab) && own(tab) && drawn.has(tab.id)}
                windowed={windows && own(tab)}
                view={own(tab) ? state.view : store.panel(tab.owner!).view}
                full={full}
                composerHidden={composerHidden}
                browserOwner={browserOwner}
                onOpenChat={openChat}
              />
            ))}
          </div>
          {overlay}
          <TabPreview
            client={client}
            hovered={hovered}
            frame={frame.current}
            freeze={freeze}
          />
          {tabMenu && menuTab && (
            <CxMenu
              anchor={tabMenu.anchor}
              point={tabMenu.point}
              width={260}
              label={t("workspace.panel.tabOptions")}
              onClose={() => setTabMenu(null)}
              items={(() => {
                const index = state.tabs.findIndex((t) => t.id === menuTab.id),
                  // The other chats' pinned tabs are theirs: closing "the others"
                  // leaves them, as a browser leaves its pinned tabs.
                  closable = (t: WorkspaceTab) => t.id !== menuTab.id && (!t.pinned || t.owner === scope),
                  others = state.tabs.filter(closable),
                  right = state.tabs.slice(index + 1).filter(closable);
                const close = (ids: string[]) => {
                  setTabMenu(null);
                  for (const id of ids) closeTab(id);
                };
                return [
                  {
                    label: menuTab.pinned ? t("workspace.panel.unpinTab") : t("workspace.panel.pinTab"),
                    icon: "cxPin",
                    onSelect: () => store.togglePinned(menuTab.id),
                  },
                  { kind: "separator" },
                  { label: t("common.close"), icon: "close", onSelect: () => close([menuTab.id]) },
                  {
                    label: t("workspace.panel.closeOtherTabs"),
                    icon: "close",
                    disabled: !others.length,
                    onSelect: () => close(others.map((t) => t.id)),
                  },
                  {
                    label: t("workspace.panel.closeTabsRight"),
                    icon: "close",
                    disabled: !right.length,
                    onSelect: () => close(right.map((t) => t.id)),
                  },
                ];
              })()}
            />
          )}
        </div>
      </aside>
    </>
  );
}
