import { useT } from "../i18n";
import { useArming } from "./arming";
import { useEffect, useRef, useState } from "react";
import { useCell, useConversation, useConversationSelector } from "../ui";
import { CodePoolProvider } from "../code/CodePoolProvider";
import { TabBody } from "../WorkspacePanel";
import { NEW_CHAT, isNewTab, workspaceStore, type WorkspaceTab } from "../workspaceState";
import { TooltipLayer } from "../Tooltip";
import { flushFileSessions } from "../code/fileSession";
import { isTabHome } from "./tabHome";
import {
  scopeWorkspace,
  selectChat,
  useFollowedChat,
  useHomeReport,
  useOccludedReport,
  useScrollerReport,
  useShellShortcuts,
  useSurfaceClient,
  useSurfaceContext,
  useSurfaceLook,
} from "./hooks";
import { useViewerInOverlay } from "./viewerInOverlay";
import { useWidgetViewerInOverlay } from "../widgets/overlay";
import { inOtherWindow, otherComputer } from "../inWindow";
import { ComputerMediaGrid } from "../media/MediaTab";
import { ComputerAgentsView } from "../AgentsView";
import { TabParked } from "../tabParked";
import { RemoteTabPage, useFollowedLanes, useWindowLook } from "./computerPage";
import { COMPUTER_BROWSER_VIEW, ComputerBrowserSurface } from "./BrowserViewer";
import { BotPanelBody } from "../bots/BotPanel";
import { useBotPanelState } from "./BotSurface";
import { ComputerBotChatSurface } from "./BotChatPage";
import { RingFilters } from "../bots/CharacterPicker";
import "../bots/panel.css";
import { computerMediaSource, type MediaView } from "../media/computerMediaSource";
import { Cell } from "@cadrega/client";
import { appsStore } from "../settings/appsStore";
import { COMPUTER_MEDIA_VIEW, mediaViewSaid } from "../../../../packages/contracts/src/computer-media";
import { CHAT_ID, REMOTE_BOT_CHAT_TAB, REMOTE_BOT_TAB } from "@cadrega/contracts";
import "./surfaces.css";

/** Tabs that read the timeline of their chat, so need the client on it: Revisione's turns and diffs, the Subagenti. */
const READS_CHAT = new Set<WorkspaceTab["type"]>(["review", "agents"]);

/**
 * One tab's body, alone in its page (`/?surface=tab&tab=<id>&conversation=<id>`), for
 * the chat in front, `conversation`. A browser tab is one only while it is a new tab:
 * its page is the browser host's, shown by the shell as a surface of its own, and the
 * address bar and its menus are the shell's.
 */
export function TabSurface({ tabId, conversationId }: { tabId: string; conversationId: string }) {
  // Another Computer's page inside this Mac's window: a tab there is one of the registry's kinds (`ComputerTabSurface`).
  if (inOtherWindow()) return <ComputerTabSurface view={tabId} chat={conversationId} />;
  return (
    <CodePoolProvider>
      <TabSurfaceView tabId={tabId} conversationId={conversationId} />
    </CodePoolProvider>
  );
}
function TabSurfaceView({ tabId, conversationId }: { tabId: string; conversationId: string }) {
  const t = useT();
  const client = useSurfaceClient(),
    context = useSurfaceContext(),
    visible = context.visible ?? true,
    store = workspaceStore(client);
  const boot = useCell(client.bootstrap),
    tabs = useCell(store.tabs),
    composerHidden = useCell(store.composerHidden),
    home = useCell(store.state).browserHome;
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    void scopeWorkspace(client, conversationId).then(() => setLoaded(true));
  }, [client, conversationId]);
  // A page prepared under the pointer can finish workspace.get before the shell's
  // tab.new arrives. Lay out the sheet, inert and without browser reads, until the
  // real row arrives via the workspace subscription. Never put it in the store,
  // report it as replaceable, or substitute it for a tab that was removed.
  const row = tabs.find((t) => t.id === tabId);
  const known = useRef(false);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    if (row) known.current = true;
    if (row || !loaded || !visible || known.current) return;
    const timer = setTimeout(() => setMissing(true), 1000);
    return () => clearTimeout(timer);
  }, [row, loaded, visible]);
  const preparing = loaded && !row && !known.current && !missing;
  const tab: WorkspaceTab | undefined = preparing
    ? { id: tabId, owner: conversationId, type: "browser", title: "" }
    : row;
  const newTab = !!tab && isNewTab(tab),
    owner = tab?.owner && tab.owner !== NEW_CHAT ? tab.owner : undefined,
    // The chats this tab reads, each alone: another chat at work draws nothing here.
    chat = useConversation(client, owner),
    sideChat = useConversation(client, tab?.chat?.conversationId),
    // Of the chat in front, its folder only (a new chat's tab reads the history with it).
    frontCwd = useConversationSelector(client, conversationId !== NEW_CHAT ? conversationId : undefined, (c) => c?.cwd),
    directory = context.directory ?? boot?.defaultCwd ?? "",
    cwd = owner ? (chat?.cwd ?? directory) : directory;
  // Only Nuova scheda lists the apps' pages. The workspace may still be loading on first render.
  useEffect(() => {
    if (newTab) void appsStore(client).refresh().catch(() => {});
  }, [client, newTab]);
  useSurfaceLook(client, visible, context.theme);
  useFollowedChat(client, tab && READS_CHAT.has(tab.type) && owner ? owner : "", visible);
  useShellShortcuts();
  useViewerInOverlay();
  useWidgetViewerInOverlay(context);
  useOccludedReport();
  useScrollerReport();
  // Native Riepilogo picks a specific terminal before showing the Terminale tab.
  useEffect(() => {
    const pick = context.terminalSelection;
    if (pick?.conversationId && pick.id) store.selectTerminal(pick.conversationId, pick.id);
  }, [store, context.terminalSelection?.conversationId, context.terminalSelection?.id]);
  // Parked, a File tab writes what it still holds: the shell may close the page next.
  useEffect(() => {
    if (!visible) void flushFileSessions();
  }, [visible]);
  // A Browser or Launcher home, said to the helper: the shell may replace it by a site at once (tabHome.ts).
  useHomeReport(isTabHome(row));
  const shown = !!tab && (tab.type !== "browser" || newTab);
  return (
    <div id="shell" className="surface surface-tab">
      <main id="workspace" aria-label={t("chat.shared.workspace")}>
        <aside id="tools-panel" className="workspace-panel is-open is-maximized" aria-label={t("chat.tabSurface.workspaceTools")}>
          <div className="workspace-panel-frame">
            <div className="tools-body">
              {shown ? (
                <TabBody
                  client={client}
                  tab={tab}
                  chat={chat}
                  // The shell places this page only for a resolved side tab. The URL can
                  // still name its original owner after a pinned tab follows another parent.
                  sideChat={sideChat}
                  cwd={cwd}
                  front={visible && !preparing}
                  focusInput={visible && !!context.focusComposer && context.focusComposer === tab.chat?.conversationId}
                  shown
                  own
                  parked={!visible || preparing}
                  ready={false}
                  windowed={false}
                  view={store.panel(tab.owner ?? NEW_CHAT).view}
                  full={false}
                  composerHidden={composerHidden}
                  // A new chat's tab reads the browser's history (one profile for every chat)
                  // under the browser's own home, which its pages open under.
                  browserOwner={
                    frontCwd !== undefined ? { conversationId, cwd: frontCwd } : home ? { conversationId: home, cwd: "" } : undefined
                  }
                  onOpenChat={selectChat}
                  browserChrome={false}
                />
              ) : (
                loaded && !tab && <div className="tool-view-empty">{t("chat.tabSurface.thisTabIsGone")}</div>
              )}
            </div>
          </div>
        </aside>
      </main>
      <TooltipLayer />
    </div>
  );
}


/** The Subagenti / Orchestra tab of a chat of another Computer (contract T1: `tab@<pin>/<owner>/agents`). */
export const COMPUTER_AGENTS_VIEW = "agents";

/**
 * A tab of a chat of another Computer, by its kind (contract T1; the helper's registry,
 * apps/desktop/computer-media.ts, made the page only for one of its kinds): the Media view, the
 * Subagenti tab, the browser viewer, a Bot's panel and (bot-remoto) a Bot's chat. Any other kind is
 * not a page here: it draws nothing of a chat.
 */
function ComputerTabSurface({ view, chat }: { view: string; chat: string }) {
  const t = useT();
  if (view === COMPUTER_MEDIA_VIEW) return <ComputerMediaSurface view={view} chat={chat} />;
  if (view === COMPUTER_AGENTS_VIEW) return <ComputerAgentsSurface chat={chat} />;
  if (view === REMOTE_BOT_TAB) return <ComputerBotSurface chat={chat} />;
  // bot-remoto (rule 4): the timeline of a Bot's chat of that Computer, drawn as this Mac draws its own.
  if (view === REMOTE_BOT_CHAT_TAB) return <ComputerBotChatSurface chat={chat} />;
  // Delivery 3: the viewer of a browser tab of that Computer (the helper's registry checked its row).
  const browser = COMPUTER_BROWSER_VIEW.exec(view);
  if (browser) return <ComputerBrowserSurface row={browser[1]!} />;
  return (
    <div id="shell" className="surface surface-tab">
      <div className="tool-view-empty" role="status" data-remote-kind-refused="">
        {t("chat.tabSurface.thisTabCantOpenHere")}
      </div>
    </div>
  );
}

/**
 * The Subagenti / Orchestra tab of a chat of another Computer, served by that Computer's helper,
 * which made this page only for a chat that Computer serves (`executions.list`). The chat's own
 * subagents and processes, then the chats it started through Orchestra, as on this Mac
 * (AgentsView.tsx `ComputerAgentsView`). The client follows the chat for its subagents and lanes
 * only. Every window fact is this Mac's shell's (remoteWindow.ts): the lane shown is
 * `remotePanel.executionId`, a chat it started opens beside its mother through `remote.panel`, with
 * the panel as drawn; nothing of that Computer's layout is read or written. The body is for the
 * chat the page was opened for, as Media's.
 */
/**
 * The panel of a Bot living on a paired Computer (`tab@<pin>/<botChat>/bot`, query
 * `{ surface: "tab", tab: "bot", conversation: <botChat> }`): bot-remoto (rule 2), the SAME panel as
 * a Bot of this Mac (`bot:<id>`, BotSurface.tsx), BotPanelBody in its paired mode (delivery 4's
 * rules: its edits through the remote editor, armed, revision-checked; see BotPanel.tsx), a group of
 * Bots too (rule 6).
 *
 * - Locked to the chat it opened for (`openedFor`).
 * - Window theme and style come solely from THIS window's shell (`useWindowLook`).
 * - Obeys `surface.sight` / `visible`: rests when away (nothing it shows takes a press), refreshes when shown again.
 * - Consequential controls obey delivery 1's arming rule (`useArming`).
 * - Its open state and width are the window's, one for every Bot panel (`useBotPanelState`):
 *   Chiudi and Escape ask `bot.panel` to close, as BotSurface does.
 */
function ComputerBotSurface({ chat }: { chat: string }) {
  const t = useT();
  const client = useSurfaceClient(),
    context = useSurfaceContext(),
    sight = context.sight ?? ((context.visible ?? true) ? "shown" : "away"),
    shown = sight === "shown" && (context.visible ?? true);
  const openedFor = useRef(chat);
  const valid = CHAT_ID.test(chat) && chat === openedFor.current;
  useWindowLook(context.theme, context.style, context.appearance);
  useArming(shown);
  useShellShortcuts();
  useOccludedReport();
  useScrollerReport();
  const close = useBotPanelState(context.botPanel, shown);

  const wasShown = useRef(shown);
  useEffect(() => {
    if (shown && !wasShown.current && valid) void client.refresh().catch(() => {});
    wasShown.current = shown;
  }, [shown, valid, client]);

  const record = useConversation(client, valid ? chat : undefined);
  const loaded = useCell(client.bootstrap) !== null;
  const conversation = record?.bot && !record.botDeletedAt ? record : undefined;
  const computerName = otherComputer();

  return (
    <div id="shell" className="surface surface-tab surface-bot" data-content-ready={conversation || loaded ? "" : undefined} data-bot-surface-sight={sight}>
      <aside id="bot-panel" className="bp" data-phase="open" aria-label={t("chat.shared.details")} inert={!shown || undefined}>
        <div className="bp-inner">
          {conversation ? (
            <BotPanelBody key={conversation.id} client={client} conversation={conversation} onClose={close} onSelect={selectChat} shown={shown} />
          ) : loaded ? (
            <div className="tool-view-empty" role="status" data-bot-panel-missing="">
              {t("chat.tabSurface.thisBotIsNoLongerAvailableOn")} {computerName}.
            </div>
          ) : (
            <div className="tool-view-empty" role="status" data-bot-panel-loading="">
              {t("chat.tabSurface.loadingProfileFrom")} {computerName}…
            </div>
          )}
        </div>
      </aside>
      <RingFilters />
      <TooltipLayer />
    </div>
  );
}

function ComputerAgentsSurface({ chat }: { chat: string }) {
  const t = useT();
  const client = useSurfaceClient(),
    context = useSurfaceContext(),
    visible = context.visible ?? true;
  const openedFor = useRef(chat);
  const shows = CHAT_ID.test(chat) && chat === openedFor.current;
  useWindowLook(context.theme, context.style, context.appearance);
  // A consequential control acts only on what has been still for a moment (arming.ts).
  useArming(visible);
  useFollowedLanes(client, shows ? chat : "", visible);
  useShellShortcuts();
  useOccludedReport();
  useScrollerReport();
  return (
    <CodePoolProvider>
      <div id="shell" className="surface surface-tab">
        <main id="workspace" aria-label={t("chat.shared.workspace")}>
          <aside id="tools-panel" className="workspace-panel is-open is-maximized" aria-label={t("chat.tabSurface.workspaceTools")}>
            <div className="workspace-panel-frame">
              <div className="tools-body">
                <RemoteTabPage>
                  {shows && (
                    <div className="tool-tab-body" data-tab-body={`agents:${chat}`} data-agents-chat={chat} data-front="" data-view="side">
                      <TabParked.Provider value={!visible}>
                        <ComputerAgentsView client={client} />
                      </TabParked.Provider>
                    </div>
                  )}
                </RemoteTabPage>
              </div>
            </div>
          </aside>
        </main>
        <TooltipLayer />
      </div>
    </CodePoolProvider>
  );
}

/**
 * The Media of a chat of another Computer, a view this window opens (docs/media-studio.md), served by
 * that Computer's helper, which made this page only for a chat that Computer has. The page has no
 * general client: its ONE client (media/computerMediaSource.ts), made for the chat it was opened
 * for, asks that chat's list and binds its images, and nothing else; it opens no socket, so nothing
 * of that Computer's workspace, settings, catalog or other chats reaches it. The look is the
 * window's theme, as the shell says it. Its first form is the grid: a tile enlarges nothing (the
 * enlarged image is a piece of its own, and no part of it is on this page).
 *
 * It reads when it is on screen: at its opening, and each time it comes back (unfolded); and when
 * the person asks («Riprova»). What it knows of the link is what its last read said: not answered,
 * it keeps what it shows and says so, and asks nothing new; refused, it keeps what it shows and
 * says this read did not succeed; and only when that Computer says there is no such chat, the
 * chat's images go and it says so.
 */
function ComputerMediaSurface({ view, chat }: { view: string; chat: string }) {
  const t = useT();
  const context = useSurfaceContext(),
    visible = context.visible ?? true;
  const openedFor = useRef(chat);
  // A chat of that Computer by its id alone, the catalog's own rule (`CHAT_ID`).
  const shows = view === COMPUTER_MEDIA_VIEW && CHAT_ID.test(chat) && chat === openedFor.current;
  // Its one client, for the chat the page was opened for; none for a page that is not that view.
  const [source] = useState(() => (shows ? computerMediaSource(chat) : null));
  useEffect(() => () => source?.dispose(), [source]);
  const { state } = useCell(source?.view ?? NO_VIEW);
  useWindowLook(context.theme, context.style, context.appearance);
  useShellShortcuts();
  useOccludedReport();
  useScrollerReport();
  useEffect(() => {
    if (shows && visible) source?.read();
  }, [source, shows, visible]);
  const name = otherComputer();
  const line =
    !source || !shows ? null
    : state === "offline" ? mediaViewSaid.offline(name)
    : state === "failed" ? mediaViewSaid.failed(name)
    : state === "gone" ? mediaViewSaid.chat(name)
    : null;
  return (
    <div id="shell" className="surface surface-tab">
      <main id="workspace" aria-label={t("chat.shared.workspace")}>
        <aside id="tools-panel" className="workspace-panel is-open is-maximized" aria-label={t("chat.tabSurface.workspaceTools")}>
          <div className="workspace-panel-frame">
            <div className="tools-body">
              {/* This page's own column (media.css `.media-view-page`): the state line takes its
                  own height, and the grid's body the room left below it, in flow. The body is no
                  direct child of .tools-body, so the shared rule that lays every tab's body over
                  the whole panel does not reach it: nothing can lie over the line. */}
              <div className="media-view-page">
                {line && (
                  <div
                    className="tool-view-empty media-view-state"
                    role="status"
                    data-media-offline={state === "offline" ? "" : undefined}
                    data-media-gone={state === "gone" ? "" : undefined}
                    data-media-failed={state === "failed" ? "" : undefined}
                  >
                    <span>{line}</span>
                    <button type="button" className="media-retry" onClick={() => source?.read()}>
                      {t("chat.shared.retry")}
                    </button>
                  </div>
                )}
                {shows && source && state !== "gone" && (
                  <div className="tool-tab-body" data-tab-body={`media:${chat}`} data-media-chat={chat} data-front="" data-view="side">
                    <ComputerMediaGrid key={chat} source={source} />
                  </div>
                )}
              </div>
            </div>
          </div>
        </aside>
      </main>
      <TooltipLayer />
    </div>
  );
}

/** The page of a view no one opened for a chat: no reads. */
const NO_VIEW = new Cell<MediaView>({ state: "online", list: null });

