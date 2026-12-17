import { useT } from "./i18n";
import { voiceSettings } from "./voice/settings";
import { watchAgentTint } from "./agentTintWatch";
import { NO_PROJECT, realDirectory } from "./projectless";
import { BotPanel, OPEN_KEY as BOT_PANEL_KEY } from "./bots/BotPanel";
import { BotPill } from "./bots/BotPill";
import { CreateBotDialog } from "./bots/CreateBotDialog";
import { RingFilters } from "./bots/CharacterPicker";
import { photoURL } from "./bots/BotMark";
import { BotDialogs } from "./bots/BotDialogs";
import { BotThreadHeader, botThread } from "./bots/BotThread";
import { lazy, Suspense, useCallback, useState, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { startedUnder } from "./pip/deck";
import type { PipChat } from "./pip/bridge";
import { Client, httpTransport } from "@cadrega/client";
import { useCell, Icon } from "./ui";
import { appsOff, appsStore } from "./settings/appsStore";
import { Settings } from "./CatalogSurface";
import type { SettingsSection } from "./settings/sections";
import { messageQueue } from "./queue";
import { fillComposer } from "./Composer";
import { TabParked } from "./tabParked";
import { ChatColumn, chatProjects } from "./ChatColumn";
import { ChatFindPill } from "./ChatFindPill";
import { ChatHud } from "./ChatHud";
import { SURFACE } from "./surfaces/bridge";
import { ARTIFACTS_HINT, isArtifactsShortcut } from "./artifacts/shortcut";
import { BrandName, Sidebar } from "./Sidebar";
import { TabsBox, WorkspacePanel } from "./WorkspacePanel";
import { ActivityToggle, toggleActivityPanel, useActivityOpen } from "./ActivityPanel";
import { CHAT_TAB, NEW_CHAT, isNewTab, panelChatPlace, workspaceStore, type PanelState } from "./workspaceState";
import { requestFilesFilterFocus } from "./code/fileSession";
import { TooltipLayer } from "./Tooltip";
import { ImageViewerLayer } from "./media/ImageViewer";
import { WidgetViewerLayer } from "./widgets/WidgetViewer";
import { useLocateMailbox } from "./widgets/locate";
import { chatActions, titleRename } from "./ChatMenu";
import { ChatTitle, RenameDialog } from "./RenameDialog";
import { LaterDialogs } from "./LaterDialog";
import { useLaterFront } from "./laterFront";
import { createSideChat } from "./WorkspaceTools";
import { appearanceStore } from "./appearance";
import { styleStore } from "./styles/store";
import { createPortal } from "react-dom";
import { NotchIsland } from "./notch/NotchIsland";
import { notchActions } from "./notch/actions";
import { followOwnCall, ownCall } from "./notch/ownCall";
import { useNotchYields } from "./notch/quiet";
import { followBrowserTheme } from "./browserTheme";
import { useVisualTheme } from "./visual/followTheme";
import { FloatingChat, type FloatingViewAction } from "./FloatingChat";
import { DEFAULT_GEOMETRY } from "./floatingGeometry";
import { ChatOverlaySlot } from "./ChatOverlaySlot";
import { Moveset } from "./moveset/Moveset";
import { exposeTabs, keepLeaving } from "./moveset/expose";
import type { ChatOverlayBridge, ChatOverlayEvent } from "./chatOverlay";
import { SearchPalette } from "./SearchPalette";
import { searchItems } from "./searchItems";
import { CodePoolProvider } from "./code/CodePoolProvider";
import { chromeMotion, chromeState } from "./chromeMotion";
import { BotRail } from "./BotRail";
import { CC, HoverCardLayer, RowMenuLayer, rowMenu } from "./SidebarCards";
import { embeddedChromeClasses, followEmbeddedLook, followHostLook, isEmbeddedComputer, lookRound, returnHere, shownPin, unifiedBridge, useEmbeddedComputer, useUnifiedOverlay, useUnifiedWindow } from "./unifiedWindow";
import { thisWindowLook } from "./surfaces/windowLook";
import { UnifiedPane } from "./UnifiedPane";
import { sidebarStore } from "./sidebarState";
import { UsageButton, UsageMenu, visibleUsageButton } from "./UsageMenu";
import "./chrome.css";
import { cycleChatView } from "./transcriptView";
import { setChatOpener } from "./orchestraChats";
import { FloatingCallPill } from "./voice/FloatingCallPill";
import { setCallNav } from "./voice/callNav";
import { installComputerScene } from "./settings/computersFake";
import { computersSceneWants } from "./settings/computersScene";
import { setSettingsOpener } from "./settings/settingsOpener";
import { setOnboardingOpener } from "./onboarding/onboardingOpener";
import { remoteComputer } from "./settings/workWhere";
import type { OnboardingStatus } from "@cadrega/contracts";
/** The welcome, loaded when it first opens: a first run, or asked for (onboarding/OnboardingSheet.tsx). */
const OnboardingSheet = lazy(() => import("./onboarding/OnboardingSheet").then((m) => ({ default: m.OnboardingSheet })));
/** For pictures and checks only (notch/scenes.ts): `?notch-scene=call`, read before the transport
 * takes the address's query and hash away. */
const NOTCH_SCENE = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("notch-scene");
/** For pictures and checks only (settings/computersFake.ts): `?computer-scene=offer-words` puts the
 * fake helper under Settings › Computer, at that state, and opens it there. */
const COMPUTER_SCENE = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("computer-scene");
const COMPUTER_SCENE_ON = !!COMPUTER_SCENE && installComputerScene(COMPUTER_SCENE);
interface DesktopUpdates {
  capabilities(): Promise<{ mode: "external" | "self" | "installer" }>;
  apply(stagedPath: string, version: string): Promise<void>;
}
declare global {
  interface Window {
    cadrega?: { appUpdate?: DesktopUpdates };
    cadregaDesktop?: {
      appUpdate?: DesktopUpdates;
      systemLocales?: readonly string[];
      language?: string;
      browser?: import("../../../packages/contracts/src/browser").BrowserBridge;
      /** Settings › Computer, through this window's helper only (packages/contracts/src/computers.ts). */
      computers?: import("../../../packages/contracts/src/computers").ComputersBridge;
      chat?: ChatOverlayBridge;
      pill?: import("./pill/bridge").PillBridge;
      pip?: import("./pip/bridge").PipBridge;
      /** The native shell, when Electron runs as its helper (surfaces/bridge.ts). */
      shell?: import("./surfaces/protocol").DesktopShell;
      openCodexLogin?(url: string): Promise<void>;
      openClaudeLogin?(url: string): Promise<void>;
      openAntigravityLogin?(url: string): Promise<void>;
      chooseDirectory(): Promise<string | null>;
      translucent?: boolean;
      /** The system the desktop runs on (apps/desktop/preload.ts). */
      platform?: string;
      /** The window's own controls: traffic lights, the system's overlay, or its frame (windowChrome.ts). */
      windowControls?: import("./windowChrome").WindowControls;
      setTheme?(theme: "system" | "light" | "dark"): Promise<void>;
      pathForFile?(file: File): string;
      /** The Computer the core runs on, when it is not this Mac (apps/desktop/preload.ts): files go as bytes. */
      computer?: string | null;
      /** That Computer's pin (D3 consent; never displayed on screen). */
      computerPin?: string | null;
      /**
       * The standalone ONE window on every paired Computer (Windows and Linux; packages/contracts/src/unified-window.ts):
       * its host page alone. Absent on macOS, in a window on one Computer, in every embedded page.
       */
      unified?: import("../../../packages/contracts/src/unified-window").UnifiedBridge;
      /** Inside an embedded Computer's page of that window alone: where to go, what it shows. */
      embeddedComputer?: import("../../../packages/contracts/src/unified-window").UnifiedEmbeddedBridge;
      /** Another Computer's page inside this Mac's window (P1a, inWindow.ts). */
      inWindow?: boolean;
      /** The key such a page keeps its drafts under, the same at every start of its helper (R1; surfaces/memory.ts). */
      draftsKey?: string | null;
      /** A still of a region of this page (CSS pixels): a JPEG data URL, or
       * null when nothing could be captured. */
      capture?(rect: { x: number; y: number; width: number; height: number }): Promise<string | null>;
      /** Three-finger swipes (the moveset's commands); returns the unsubscribe. */
      moveset?: {
        onSwipe(listener: (direction: string) => void): () => void;
        onFingers?(listener: (phase: number, momentum: number, dx: number, dy: number, t: number) => void): () => void;
        fingersHello?(): void;
        /** Whether this window lists paired Computers' chats, as its shell says, and its changes. */
        pairedComputers?(): Promise<boolean>;
        onPairedComputers?(listener: (paired: boolean) => void): () => void;
      };
      /** The apps that can open a chat's folder ("Apri con"), Finder first. */
      openers?(): Promise<{ id: string; name: string; icon?: string }[]>;
      openWith?(id: string, path: string): Promise<void>;
      /** A file of a chat's folder, for the File tab's «Apri» menu. */
      /** The chat's images: open with an app, reveal, save, download, path. */
      media?: import("./media/mediaActions").MediaBridge;
      appZoom?: import("./appZoom").AppZoom;
      /** While the image viewer is open, Cmd+= / Cmd+− / Cmd+0 zoom the image, not the app. */
      imageViewer?: {
        setOpen(open: boolean): void;
        onZoom(listener: (command: 1 | -1 | 0) => void): () => void;
      };
      files?: {
        openLocal?(cwd: string, path: string): Promise<void>;
        onOpenLocal?(listener: (file: { cwd: string; path: string }) => void): () => void;
        openWith(id: string, cwd: string, path: string): Promise<void>;
        reveal(cwd: string, path: string): Promise<void>;
        /** The chosen path, or null when cancelled. */
        saveAs(cwd: string, path: string, text: string): Promise<string | null>;
        /** A page on github.com (from files.remoteUrl) in the browser. */
        openGitHub(url: string): Promise<void>;
        /** Files with edits not on disk yet (code/fileSession.ts). */
        owner?(id:string, open:boolean): void;
        admitEdit?(): boolean;
        sealed?(): boolean;
        onSealChanged?(listener: () => void): () => void;
        setUnsaved?(files: string[], documents: import("../../../packages/contracts/src/shell").DirtyDocument[]): void;
        saved?(path: string, version: string, owner:string, revision:number, source:"read" | "write"): void;
        /** Main asks for the pending writes before a close, quit or reload. */
        onFlush?(flush: () => Promise<import("../../../packages/contracts/src/shell").DirtySnapshot>): void;
      };
    };
  }
}
/**
 * What the app's frame reads of the panel on screen. As one string, compared by
 * value: a tab's title changing is not its business, and nothing above the panel
 * renders for it.
 */
function usePanelFrame(client: Client, parent: string, conversations: readonly { id: string }[]) {
  const store = workspaceStore(client);
  const frame = useSyncExternalStore(store.state.subscribe, () => {
    const s = store.state.get(),
      front = s.tabs.find((tab) => tab.id === s.active);
    return JSON.stringify({
      open: s.open,
      view: s.view,
      active: s.active,
      swapped: s.swapped,
      floating: s.floating,
      chatPlace: panelChatPlace(s, parent, conversations),
      sideFront: front?.chat?.conversationId,
      frontPage: front?.browser?.conversationId,
      frontPageId: front?.browser?.tabId,
      frontIsPage: front?.type === "browser" && !isNewTab(front),
      sideChats: s.tabs.filter((tab) => tab.type === "chat" && tab.chat).map((tab) => ({ id: tab.chat!.conversationId, title: tab.title })),
    });
  });
  return useMemo(
    () =>
      JSON.parse(frame) as Pick<PanelState, "open" | "view" | "active" | "swapped" | "floating"> & {
        chatPlace: ReturnType<typeof panelChatPlace>;
        sideFront?: string;
        frontPage?: string;
        frontPageId?: string;
        frontIsPage: boolean;
        sideChats: { id: string; title: string }[];
      },
    [frame],
  );
}
/** The window's code surfaces share one highlighting pool (code/CodePool.tsx). */
export function App() {
  return (
    <CodePoolProvider>
      <ChatHud surface={!!SURFACE}>
        <AppShell />
      </ChatHud>
    </CodePoolProvider>
  );
}
function AppShell() {
  const t = useT();
  const [client] = useState(() => new Client(httpTransport()));
  useEffect(() => {
    const open = (file: { cwd: string; path: string }) => workspaceStore(client).openFile(file.path, { cwd: file.cwd, preview: true });
    const remove = window.cadregaDesktop?.files?.onOpenLocal?.(open);
    const onLink = (event: Event) => { if (event instanceof CustomEvent) open(event.detail); };
    window.addEventListener("cadrega:open-local-file", onLink);
    return () => { remove?.(); window.removeEventListener("cadrega:open-local-file", onLink); };
  }, [client]);
  const off = useCell(appsOff);
  useEffect(() => {
    void appsStore(client).refresh().catch(() => {});
  }, [client]);
  const boot = useCell(client.bootstrap),
    conversations = useCell(client.conversations),
    connected = useCell(client.connected);
  const [selected, setSelected] = useState(""),
    // The Immagini page in place of the chat (docs/immagini.md).
    [imagine, setImagine] = useState(false),
    // Artefatti in place of the chat (Artefatti v3): every canvas, page and widget.
    [artifacts, setArtifacts] = useState(false),
    [searching, setSearching] = useState(false),
    /** The account Settings › Providers opens at (the island's «Apri» on an account). */
    [settingsAccount, setSettingsAccount] = useState<string | undefined>(undefined),
    [catalog, setCatalog] = useState<
      false | SettingsSection
    >(COMPUTER_SCENE_ON && !computersSceneWants().menu && !computersSceneWants().projectless && computersSceneWants().remote === undefined ? "computer" : false),
    [directory, setDirectory] = useState(""),
    [directoryOpen, setDirectoryOpen] = useState(false);
  // A chat the person brings to the front, and stays on, takes its reminder if it has come (laterFront.ts).
  const chose = useLaterFront(client, selected);
  // The usage menu, anchored on whichever usage button is on screen.
  const [usageAnchor, setUsageAnchor] = useState<HTMLElement | null>(null);
  const toggleUsage = (anchor: HTMLElement) => setUsageAnchor((open) => (open ? null : anchor));
  // The Bot's panel stays as it was left, open or closed, from one chat to the next.
  const [botSettings, setBotSettingsState] = useState(() => localStorage.getItem(BOT_PANEL_KEY) === "1"),
    [creatingBot, setCreatingBot] = useState(false);
  const setBotSettings = (value: boolean | ((open: boolean) => boolean)) =>
    setBotSettingsState((open) => {
      const next = typeof value === "function" ? value(open) : value;
      localStorage.setItem(BOT_PANEL_KEY, next ? "1" : "0");
      return next;
    });
  useEffect(() => photoURL.set((id) => client.transport.attachmentURL?.(id)), [client]);
  // A control far from Settings opens it at a section (the context bar's «Lavora in»: settingsOpener.ts).
  useEffect(() => setSettingsOpener((section) => setCatalog(section)), []);
  // The welcome: by itself on a first run, or asked for (Settings' «Benvenuto», the new chat's
  // «Collega un provider»: onboardingOpener.ts). Settings makes way for it, and it for Settings.
  const [onboarding, setOnboarding] = useState<{ manual: boolean; provider?: string; visit: number } | null>(null);
  useEffect(
    () =>
      setOnboardingOpener((options) => {
        setCatalog(false);
        setOnboarding((now) => ({ manual: options?.manual ?? true, provider: options?.provider, visit: (now?.visit ?? 0) + 1 }));
      }),
    [],
  );
  // A read-only exchange between Bots covers its own chat only, and closes with it.
  const openThread = useCell(botThread(client));
  const thread = openThread && openThread.conversationId === selected ? openThread : null;
  useEffect(() => { if (openThread && openThread.conversationId !== selected) botThread(client).set(null); }, [selected, openThread, client]);
  const conversation = conversations.find((c) => c.id === selected);
  useEffect(() => { if (conversation?.botDeletedAt) void show(""); }, [conversation?.botDeletedAt]);
  // "+" opens "Crea nuovo Bot"; nothing exists until its Crea.
  const newBot = async () => setCreatingBot(true);
  useEffect(() => messageQueue(client).start(), [client]);
  useEffect(() => {
    void client.refresh();
    return () => client.dispose();
  }, [client]);
  useEffect(() => {
    if (boot && !directory) setDirectory(isEmbeddedComputer() && !computersSceneWants().projectless ? boot.defaultCwd : NO_PROJECT);
  }, [boot, directory]);
  // The window's frame: where the Bots live, whether the sidebar is open, and the
  // motion between (chromeMotion.ts). The place is saved with the sidebar's arrangement.
  const chrome = useCell(chromeState),
    sidebar = !chrome.collapsed,
    arrangement = useCell(sidebarStore(client).state);
  const shell = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    chromeMotion.attach(shell.current!);
    return () => chromeMotion.detach();
  }, []);
  // The sidebar's width and whether it is put away are kept there too; the CSS
  // variable and chromeState still draw them.
  const draggingSidebar = useRef(false);
  useEffect(() => {
    const store = sidebarStore(client);
    chromeMotion.onPlace = (mode) => store.setBots(mode);
    chromeMotion.onCollapse = (collapsed) => store.setHidden(collapsed);
    let restored = false;
    const follow = () => {
      if (!store.ready.get()) return;
      const saved = store.state.get(),
        chrome = chromeState.get(),
        // Never put away nor shown on purpose: the window's width decides.
        collapsed = saved.hidden ?? chrome.collapsed;
      if (saved.width !== undefined && !draggingSidebar.current)
        document.documentElement.style.setProperty("--sidebar-width", `${saved.width}px`);
      // Restored without motion; changed by another page, with it.
      if (!restored) {
        restored = true;
        chromeMotion.jump({ mode: saved.bots, collapsed });
      } else if (saved.bots !== chrome.mode || collapsed !== chrome.collapsed)
        chromeMotion.transitionTo(saved.bots, collapsed);
    };
    follow();
    const ready = store.ready.subscribe(follow),
      state = store.state.subscribe(follow);
    return () => {
      ready();
      state();
    };
  }, [client]);
  // A removed project comes back with a chat opened or started in it.
  useEffect(() => {
    if (conversation && !conversation.bot && !conversation.projectless) sidebarStore(client).showProject(conversation.cwd);
  }, [client, conversation?.cwd, conversation?.bot, conversation?.projectless]);
  // A card of the pill opens its chat here.
  const selectFromPill = useRef<(id: string) => void>(() => {});
  selectFromPill.current = (id) => void choose(id);
  useEffect(() => window.cadregaDesktop?.pill?.on("open", (id) => typeof id === "string" && selectFromPill.current(id)), []);
  // Whether the pill over every app is on (Settings → Voice), for the palette.
  const pillShown = useCell(voiceSettings(client).state).pill;
  useEffect(() => void voiceSettings(client).load(), [client]);
  const newChat = (cwd?: string) => {
    if (cwd) setDirectory(cwd);
    else if (conversation) setDirectory(conversation.projectless || conversation.bot || conversation.group
      ? NO_PROJECT : conversation.projectCwd || conversation.cwd);
    void select("");
  };
  // A chat without a project, which goes to Recents (⌥⌘N, Recents' + button).
  const newRecent = () => {
    setDirectory(NO_PROJECT);
    void select("");
  };
  /** A chat in front, by a road of the person's own on this machine's pages: in the one window, back to them first. */
  const select = (id: string) => {
    returnHere();
    return show(id);
  };
  /** A chat in front without leaving another Computer shown (a deleted Bot's page closing, a late first answer). */
  const show = async (id: string) => {
    chromeMotion.finish();
    // Each chat has its own tabs: the panel changes with the chat in front. The
    // tabs the last one had mounted stay so, out of sight: back there, nothing
    // mounts again (moveset/expose.ts).
    const store = workspaceStore(client),
      from = store.scope.get();
    keepLeaving(from, store.panel(from).tabs, id || NEW_CHAT);
    store.focus(id || NEW_CHAT);
    setSelected(id);
    setImagine(false);
    setArtifacts(false);
    try {
      await client.select(id);
    } catch (e) {
      client.error.set(String(e));
    }
  };
  /** A chat the person brings to the front by one of their roads: `select`, and «Per dopo»'s take (laterFront.ts). */
  const choose = (id: string) => {
    chose(id);
    return select(id);
  };
  const openImagine = () => {
    if (appsOff.get().has("media")) return;
    void select("");
    setImagine(true);
  };
  /** Artefatti in front, as Immagini is: the new chat's tabs beside it. */
  const openArtifacts = () => {
    setCatalog(false);
    void select("");
    setArtifacts(true);
  };
  /** ⌥⌘A: Artefatti, or back to the new chat from it. */
  const toggleArtifacts = () => (inFront.current.artifacts ? void select("") : openArtifacts());
  // A started chat's «open», from the summary or the Subagenti: this window's own way in.
  const selecting = useRef(choose);
  selecting.current = choose;
  useEffect(() => setChatOpener((id) => void selecting.current(id)), []);
  // The call's pill brings the call's chat in front.
  useEffect(() => setCallNav({ openChat: (id) => void selecting.current(id) }), []);
  // The new chat's first message started this chat: the tabs opened on its
  // page go with it.
  // The standalone one window (Windows and Linux): the snapshot of every paired Computer, null elsewhere.
  const unified = useUnifiedWindow();
  const away = shownPin(unified) !== null;
  // Which page is in front now, for an answer that comes late (Sol's note on stage 3); in the one
  // window, another Computer shown is somewhere else the person went.
  const inFront = useRef({ selected, imagine, artifacts, away });
  inFront.current = { selected, imagine, artifacts, away };
  const created = async (id: string) => {
    workspaceStore(client).adoptDraft(id);
    // A late answer leaves the person where they went: only the new chat's page, still in front,
    // goes to the chat its first message made (the chat is in the sidebar either way).
    if (inFront.current.selected !== "" || inFront.current.imagine || inFront.current.artifacts || inFront.current.away) return;
    await select(id);
  };
  // A deleted Bot's tabs go with it.
  useEffect(() => {
    const gone = conversations.filter((c) => c.botDeletedAt).map((c) => c.id);
    if (gone.length) workspaceStore(client).forget(gone);
  }, [client, conversations]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (document.querySelector(".runtime-catalog")) return;
      // Codex's keys: ^` the terminal, ^⇧G "Revisione", ⌘P "File", ⌥⌘S a side
      // chat, ⇧⌘B the tabs beside the chat, ⇧⌘F the full view.
      if (event.ctrlKey && !event.metaKey && event.key === "`") {
        event.preventDefault();
        workspaceStore(client).showTool("terminal");
        return;
      }
      // ⌃O, as in Claude's app: the chat's next transcript view.
      if (
        event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !event.altKey &&
        event.code === "KeyO" &&
        conversation
      ) {
        event.preventDefault();
        cycleChatView(client, conversation.id);
        return;
      }
      if (!event.defaultPrevented && event.ctrlKey && event.shiftKey && !event.metaKey && event.code === "KeyG") {
        event.preventDefault();
        workspaceStore(client).showTool("review");
        return;
      }
      if (event.metaKey && !event.shiftKey && !event.altKey && !event.ctrlKey && event.code === "KeyP") {
        event.preventDefault();
        // Codex turns the new tab in front into «Apri file»; elsewhere the
        // latest File tab comes forward. Either way its filter takes the cursor.
        const store = workspaceStore(client),
          s = store.state.get(),
          front = s.open ? s.tabs.find((tab) => tab.id === s.active) : undefined;
        if (front && isNewTab(front)) store.openTool("files", front.id);
        else store.showTool("files");
        requestFilesFilterFocus();
        return;
      }
      if (event.metaKey && event.altKey && !event.shiftKey && event.code === "KeyS") {
        event.preventDefault();
        if (conversation && !conversation.bot) void createSideChat(client, conversation);
        return;
      }
      if (!event.metaKey && !event.ctrlKey) return;
      // ⌘, opens Settings, as in every Mac app and in Codex.
      if (event.metaKey && !event.shiftKey && !event.altKey && event.key === ",") {
        event.preventDefault();
        setCatalog("appearance");
        return;
      }
      // The chat's menu: ⌥⌘R rename, ⌥⌘P pin, ⇧⌘A archive (by key position: ⌥ changes the letter).
      if (
        event.metaKey &&
        conversation &&
        !conversation.bot &&
        ((event.altKey && !event.shiftKey && (event.code === "KeyR" || event.code === "KeyP")) ||
          (event.shiftKey && !event.altKey && event.code === "KeyA"))
      ) {
        event.preventDefault();
        const act = chatActions(client, conversation, (id) => void select(id));
        // In the title itself where the header shows it; the dialog where it does not (the full
        // view's chat tab, a Bot's thread, the chat as a card).
        if (event.code === "KeyR") {
          if (thread || chatTab || covered) act.rename();
          else titleRename.set(conversation.id);
        }
        else if (event.code === "KeyP") act.pin();
        else act.archive();
        return;
      }
      // ⌥⌘A: Artefatti, or back to the new chat from it (artifacts/shortcut.ts). Text being written
      // keeps its place, as ⌘I.
      if (isArtifactsShortcut(event)) {
        const field = event.target as HTMLElement | null;
        const writing = !!field?.isContentEditable || ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && field.value !== "");
        if (writing) return;
        event.preventDefault();
        toggleArtifacts();
        return;
      }
      const key = event.key.toLowerCase();
      if (event.metaKey && event.shiftKey && !event.altKey && event.code === "KeyU") {
        event.preventDefault();
        const button = visibleUsageButton();
        if (button) toggleUsage(button);
        return;
      }
      if (event.shiftKey && key === "b") {
        event.preventDefault();
        workspaceStore(client).toggle();
        return;
      }
      if (event.shiftKey && key === "f") {
        event.preventDefault();
        workspaceStore(client).toggleView();
        return;
      }
      if (event.altKey && !event.shiftKey && event.code === "KeyN") {
        event.preventDefault();
        newRecent();
        return;
      }
      if (event.key === "n") {
        event.preventDefault();
        newChat();
      }
      if (event.key === "b") {
        event.preventDefault();
        chromeMotion.toggleSidebar();
      }
      if (event.key === "k" && !event.altKey) {
        event.preventDefault();
        setSearching((x) => !x);
      }
      // Rich text keeps its own ⌘I, and text being written does not lose its place.
      const field = event.target as HTMLElement | null;
      const writing = !!field?.isContentEditable || ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && field.value !== "");
      if (event.key === "i" && !event.altKey && !writing) {
        event.preventDefault();
        openImagine();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const workspace = usePanelFrame(client, selected, conversations),
    composerHidden = useCell(workspaceStore(client).composerHidden);
  // The full view: the tools have the window and the chat is their first tab. A
  // tool in front takes the parent card. A side chat supplies its own composer;
  // the built-in Chat tab shows the parent under the strip.
  // The deck of the agent's pages over the chat (pip/): which chat is in front,
  // where it is drawn, and whether its pages already show in the panel.
  const activityOpen = useActivityOpen(client, selected);
  // In the Panoramica the agents' pages are windows of their own tabs: the
  // picture-in-picture over the chat steps aside until it closes.
  const panorama = useCell(exposeTabs) !== null;
  // The chats started under this one, whose pages the deck shows too (pip/deck.ts).
  const treeKey = JSON.stringify(startedUnder(conversations, selected ?? ""));
  const tree = useMemo(() => JSON.parse(treeKey) as PipChat[], [treeKey]);
  // The panel shows a page of this chat's, or of its tree's (one a card gave this panel).
  const presented =
    !!selected &&
    workspace.open &&
    (workspace.frontPage === selected || (!!workspace.frontPage && tree.some((c) => c.id === workspace.frontPage)));
  const presentedPage = presented ? (workspace.frontPageId ?? null) : null;
  useEffect(() => {
    const pip = window.cadregaDesktop?.pip;
    if (!pip) return;
    const pane = () => document.querySelector(".split-root .only-pane");
    const rect = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    };
    let last = "";
    const send = () => {
      const body = pane()?.querySelector(".chat-body");
      const area = body ? rect(body) : null;
      // What floats over the chat (the activity panel): the deck keeps clear of it.
      const obstacles = [...(pane()?.querySelectorAll("[data-pip-obstacle]") ?? [])]
        .map(rect)
        .filter((o) => o.width > 0 && o.height > 0);
      const value = {
        conversationId: selected || "",
        area: !panorama && area && area.width > 0 && area.height > 0 ? area : null,
        obstacles,
        presented,
        presentedPage,
        chats: tree,
      };
      const key = JSON.stringify(value);
      if (key === last) return false;
      last = key;
      void pip.context(value);
      return true;
    };
    // A panel opening or closing moves for a moment: followed frame by frame until it rests.
    let frame = 0,
      still = 0;
    const tick = () => {
      frame = 0;
      still = send() ? 0 : still + 1;
      if (still < 20) frame = requestAnimationFrame(tick);
    };
    const wake = () => {
      still = 0;
      if (!frame) frame = requestAnimationFrame(tick);
    };
    send();
    const observer = new ResizeObserver(wake);
    const body = pane()?.querySelector(".chat-body");
    if (body) observer.observe(body);
    const mutations = new MutationObserver(wake);
    const hud = pane()?.querySelector(".chat-hud");
    if (hud) mutations.observe(hud, { subtree: true, childList: true });
    const clip = pane()?.querySelector(".activity-clip");
    if (clip) mutations.observe(clip, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "class", "data-moving"] });
    window.addEventListener("resize", wake);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", wake);
    };
  }, [selected, presented, presentedPage, tree, workspace.open, workspace.view, conversation?.bot, !!conversation, activityOpen, panorama]);
  // A card of the deck opens its page in the panel, in its chat.
  // A page of a chat started under this one (`place`) opens here, and this chat stays.
  const openFromPip = useRef<(value: { tabId: string; conversationId: string; place?: string }) => void>(() => {});
  openFromPip.current = ({ tabId, conversationId, place }) => {
    const show = () => workspaceStore(client).showPage(tabId, !!place);
    const home = place ?? conversationId;
    if (home === selected) show();
    else void Promise.resolve(choose(home)).then(() => requestAnimationFrame(show));
  };
  useEffect(
    () =>
      window.cadregaDesktop?.pip?.on("open", (v) => {
        const value = v as { tabId?: unknown; conversationId?: unknown; place?: unknown };
        if (typeof value?.tabId === "string" && typeof value.conversationId === "string")
          openFromPip.current({ tabId: value.tabId, conversationId: value.conversationId, place: typeof value.place === "string" ? value.place : undefined });
      }),
    [],
  );
  const full = workspace.open && workspace.view === "full",
    chatTab = full && workspace.active === CHAT_TAB,
    covered = !conversation?.bot && workspace.chatPlace !== "column",
    floats = covered && workspace.chatPlace === "card";
  // Over a browser tab the chat cannot be an element of this page: a native page
  // paints above it. The desktop app draws it in a view stacked over the page.
  const overPage = floats && !!window.cadregaDesktop?.chat && workspace.frontIsPage;
  // The floating chat: where it rests, what "Cambia chat" lists, what its "⋯" does.
  const floatingGeometry = { ...DEFAULT_GEOMETRY, ...workspace.floating };
  const floatingChats = conversation && !conversation.bot
    ? [
        { id: conversation.id, title: conversation.title },
        ...workspace.sideChats
          .filter((chat: { id: string }) => chat.id !== conversation.id)
          .map((chat: { id: string; title: string }) => ({
            id: chat.id,
            title: conversations.find((c) => c.id === chat.id)?.title ?? chat.title,
          })),
      ]
    : [];
  const floatingView = (action: FloatingViewAction) =>
    action === "full"
      ? workspaceStore(client).select(CHAT_TAB)
      : workspaceStore(client).dockChat(action);
  const sideChat = () => {
    if (conversation && !conversation.bot) void createSideChat(client, conversation);
  };
  const projects = chatProjects(directory, conversations, arrangement.hiddenProjects);
  useEffect(() => void appearanceStore(client).load(), [client]);
  // The sub-agents' marks follow Settings › Providers › Sub-agents in this window.
  useEffect(() => watchAgentTint(client), [client]);
  useEffect(() => styleStore(client).load(), [client]);
  // Cadrega's own page for a failed load is drawn in the window's theme and style.
  useEffect(() => followBrowserTheme(client), [client]);
  useVisualTheme(client);
  // «Vai alla chat» from the Widget panel: the chat in front scrolls to the widget's message.
  useLocateMailbox(client, selected || undefined);
  const chooseDirectory = async () => {
    if (window.cadregaDesktop) {
      const path = await window.cadregaDesktop.chooseDirectory();
      if (path) {
        sidebarStore(client).showProject(path);
        setDirectory(path);
      }
    } else setDirectoryOpen(true);
  };
  // What the chat does while it is drawn over a page, by the other view.
  const overlayEvent = useRef<(event: ChatOverlayEvent) => void>(undefined);
  overlayEvent.current = (event) => {
    if (event.type === "created") void created(event.id);
    if (event.type === "directory") setDirectory(event.cwd);
    if (event.type === "newProject") void chooseDirectory();
    if (event.type === "shortcut") {
      if (event.key === "n") newChat();
      if (event.key === "b") chromeMotion.toggleSidebar();
      if (event.key === "k") setSearching((x) => !x);
      if (event.key === "i") openImagine();
      if (event.key === "a") toggleArtifacts();
    }
    if (event.type === "geometry") workspaceStore(client).setFloating(event.geometry);
    if (event.type === "selectChat") void choose(event.id);
    if (event.type === "sideChat") sideChat();
    if (event.type === "view") floatingView(event.action);
  };
  useEffect(
    () =>
      window.cadregaDesktop?.chat?.on("event", (event) =>
        overlayEvent.current?.(event as ChatOverlayEvent),
      ),
    [],
  );
  const palette = searchItems({
    conversations,
    media: !off.has("media"),
    pillShown,
    actions: {
      select: (id) => void choose(id),
      openImagine,
      openArtifacts,
      togglePill: () => {
        const next = !pillShown;
        void voiceSettings(client).save({ pill: next });
        void window.cadregaDesktop?.pill?.setVisible(next);
      },
      newRecent,
      chooseDirectory: () => void chooseDirectory(),
      toggleSidebar: () => chromeMotion.toggleSidebar(),
      toggleActivity: () => toggleActivityPanel(client, selected),
      settings: setCatalog,
      workspace: workspaceStore(client),
    },
  });
  // The island re-reads its call when this window's own voice session changes (mute, speaker).
  const followCall = useCallback((_queue: unknown, binder: { refreshCall(): void }) => followOwnCall(client, () => binder.refreshCall()), [client]);
  // A menu or a modal confirmation open in this window: the island makes way (notch/quiet.ts).
  const notchQuiet = useNotchYields();
  const notch = notchActions(client, {
    open: (id) => void selecting.current(id),
    // At the account's card when the notice is about one (docs/notch.md).
    openProviders: (account?: string) => {
      setSettingsAccount(account);
      setCatalog("providers");
    },
    ownCall: ownCall(client),
  });
  const openBotSettings = (id: string) => {
    setBotSettings(true);
    void choose(id);
  };
  const inRail = chrome.mode === "rail";
  // Settings, Connect and the Apps Store are this machine's: the window comes back to its pages.
  useEffect(() => {
    if (catalog) returnHere();
  }, [catalog]);
  // The welcome is this machine's too.
  useEffect(() => {
    if (onboarding) returnHere();
  }, [onboarding]);
  // The host's overlays hide the embedded view while open: a native view paints over the page.
  const menuOpen = !!useCell(rowMenu);
  useUnifiedOverlay("settings", away && !!catalog);
  useUnifiedOverlay("onboarding", away && !!onboarding);
  useUnifiedOverlay("palette", away && searching);
  useUnifiedOverlay("row-menu", away && menuOpen);
  useUnifiedOverlay("usage", away && !!usageAnchor);
  useUnifiedOverlay("bot-create", away && creatingBot);
  useUnifiedOverlay("directory", away && directoryOpen);
  useEffect(() => {
    if (!unified) return;
    document.documentElement.classList.toggle("unified-away", away);
    return () => document.documentElement.classList.remove("unified-away");
  }, [unified, away]);
  // The host's look to the Computers' pages it shows (theme, palette, style: theirs never cross),
  // said again from the start each time one of their views comes ready.
  const round = lookRound(unified);
  useEffect(() => {
    const bridge = unifiedBridge();
    if (round === null || !bridge) return;
    const appearance = appearanceStore(client),
      style = styleStore(client);
    return followHostLook(bridge, { theme: appearance.theme, appearance: appearance.state, style: style.active });
  }, [client, round]);
  // Another Computer's page inside the one window: its sidebar is the host's, and the host says
  // where to go (held until this page's bootstrap has come) and hears what this page shows.
  const [embedded] = useState(isEmbeddedComputer);
  // A first run on this computer: the core says once whether the welcome is still owed. Never in
  // another Computer's page or window (its providers are that Computer's), nor in a scene for pictures.
  const askedWelcome = useRef(false);
  useEffect(() => {
    if (!connected || embedded || askedWelcome.current || remoteComputer() || NOTCH_SCENE || COMPUTER_SCENE_ON) return;
    askedWelcome.current = true;
    void client
      .request<OnboardingStatus | null>({ method: "onboarding.status" })
      .then((status) => {
        if (status?.shouldShow) setOnboarding((now) => now ?? { manual: false, visit: 1 });
      })
      // An older core knows no welcome: nothing to show.
      .catch(() => {});
  }, [client, connected, embedded]);
  useLayoutEffect(() => {
    if (!embedded) return;
    shell.current?.classList.add("embedded-computer");
    // Its header keeps clear of the system's controls over the window's top right (runtime.css).
    const chrome = embeddedChromeClasses(window.cadregaDesktop);
    if (chrome.length) document.documentElement.classList.add(...chrome);
  }, [embedded]);
  // Its look is the host window's, as the host says it: never its own Computer's appearance or style.
  useEffect(() => (embedded ? followEmbeddedLook((look) => thisWindowLook(look.theme, look.style, look.appearance)) : undefined), [embedded]);
  useEmbeddedComputer(
    !!boot,
    {
      chat: (id) => void choose(id),
      bot: (id) => void choose(id),
      newChat: () => void select(""),
      newBot: () => setCreatingBot(true),
    },
    selected,
    conversation,
  );
  return (
    <div id="shell" ref={shell}>
      <div className="cc-drag" aria-hidden="true" />
      {/* The island: what needs the person's eye, at the top centre of the window (docs/notch.md). */}
      {/* Just under the titlebar band (50): its tools, tabs and dragging are never covered. In a
          layer of its own on the body, over every overlay the window has (notch.css). */}
      {createPortal(
        <div className="notch-layer">
          <NotchIsland web sideFront={workspace.sideFront} fallback={!!catalog || imagine || artifacts} client={client} front={catalog || imagine || artifacts ? "" : selected} actions={notch} onQueue={followCall} scene={NOTCH_SCENE} top={56} quiet={notchQuiet} />
        </div>,
        document.body,
      )}
      {/* The window's call (Voce & Chiamate 3.5): its floating pill, held by this page, under the island
          (it first rests below the island's place, 56 + 38) and over everything else. */}
      {createPortal(<FloatingCallPill client={client} onChat={(id) => void selecting.current(id)} top={104} />, document.body)}
      <div className="cc-titletools">
        <BrandName />
        <UsageButton
          className="cc-tbtn"
          open={!!usageAnchor}
          onToggle={toggleUsage}
          tabIndex={!inRail && sidebar ? -1 : undefined}
        />
        <button
          type="button"
          className="cc-tbtn cc-toggle"
          aria-label={t("chat.app.toggleSidebar")}
          aria-expanded={sidebar}
          aria-controls="sidebar"
          data-tip={t("chat.app.toggleSidebar")}
          data-tip-keys="⌘B"
          tabIndex={!inRail && sidebar ? -1 : undefined}
          onClick={() => chromeMotion.toggleSidebar()}
        >
          <Icon name="sidebar" />
        </button>
        <button
          type="button"
          className="cc-tbtn cc-compose"
          aria-label={t("chat.shared.newChat")}
          data-tip={t("chat.shared.newChat")}
          data-tip-keys="⌘N"
          tabIndex={sidebar ? -1 : undefined}
          onClick={() => newChat()}
        >
          {CC.compose}
        </button>
        <span className="cc-tsep" aria-hidden="true" />
      </div>
      {!embedded && <BotRail
        client={client}
        conversations={conversations}
        selected={selected}
        pinned={arrangement.pinned}
        creating={creatingBot}
        onSelect={(id) => void choose(id)}
        onNewBot={() => void newBot()}
        onTogglePin={(id) => sidebarStore(client).togglePin(id)}
        onBotSettings={openBotSettings}
        onSettings={() => setCatalog("appearance")}
        onDeletedBots={() => setCatalog("deleted-bots")}
        imagine={imagine}
        {...(off.has("media") ? {} : { onImagine: openImagine })}
      />}
      {!embedded && <div className="cc-card">
        <Sidebar
          client={client}
          conversations={conversations}
          selected={selected}
          open={sidebar}
          directory={directory}
          connected={connected}
          onSelect={(id) => void choose(id)}
          creatingBot={creatingBot}
          onNewBot={() => void newBot()}
          onBotSettings={openBotSettings}
          onNewChat={newChat}
          onNewRecent={newRecent}
          onToggle={() => chromeMotion.toggleSidebar()}
          usageOpen={!!usageAnchor}
          onUsage={toggleUsage}
          onAddProject={() => void chooseDirectory()}
          onSettings={() => setCatalog("appearance")}
          onConnect={() => setCatalog("connect")}
          onSearch={() => setSearching(true)}
          imagine={imagine}
          {...(off.has("media") ? {} : { onImagine: openImagine })}
          artifacts={artifacts}
        />
      </div>}
      {sidebar && !embedded && (
        <div
          className="cc-resizer"
          role="separator"
          aria-label={t("chat.app.resizeSidebar")}
          onPointerDown={(e) => {
            const el = e.currentTarget;
            el.setPointerCapture(e.pointerId);
            const offset = inRail ? 64 : 0;
            document.body.classList.add("resizing");
            // The sidebar follows the pointer here; its width is kept once let go.
            draggingSidebar.current = true;
            let width: number | undefined;
            const move = (ev: PointerEvent) => {
              width = Math.max(240, Math.min(460, ev.clientX - offset));
              document.documentElement.style.setProperty("--sidebar-width", `${width}px`);
            };
            const end = () => {
              draggingSidebar.current = false;
              if (width !== undefined) sidebarStore(client).setWidth(width);
              document.body.classList.remove("resizing");
              el.removeEventListener("pointermove", move);
              el.removeEventListener("pointerup", end);
            };
            el.addEventListener("pointermove", move);
            el.addEventListener("pointerup", end);
          }}
        />
      )}
      <div className="cc-main">
      <main
        id="workspace"
        className={workspace.swapped && !conversation?.bot ? "is-swapped" : ""}
        aria-label={t("chat.shared.workspace")}
      >
        <section
          id="agents"
          className={`agent-area full ${covered ? "is-covered" : ""} ${!conversation?.bot && chatTab ? "is-chat-tab" : ""}`}
        >
          <div className="split-root">
            <section className={`leaf only-pane ${conversation?.bot ? "bot-chat" : ""}`}>
              {conversation?.bot && !thread ? (
                <header className="pane-header bot-pill-header">
                  <BotPill
                    conversation={conversation}
                    conversations={conversations}
                    open={botSettings}
                    onToggle={() => setBotSettings((v) => !v)}
                  />
                </header>
              ) : (
              <header className="pane-header">
                {thread ? (
                  <BotThreadHeader client={client} thread={thread} />
                ) : (
                  <>
                    <div className={`pane-title ${conversation ? "is-chat" : ""}`}>
                      {conversation ? (
                        // The title is the chat's menu, and the field it is renamed in (RenameDialog.tsx).
                        <ChatTitle
                          client={client}
                          conversation={conversation}
                          onSelect={(id) => void select(id)}
                        />
                      ) : (
                        <div className="pane-title-choice" role="group" aria-label={t("chat.app.newChatImagesOrArtifacts")}>
                          <button type="button" aria-pressed={!imagine && !artifacts} onClick={() => void select("")}>
                            {t("chat.shared.newChatAlt")}
                          </button>
                          {!off.has("media") && (
                            <button type="button" aria-pressed={imagine} onClick={openImagine}>
                              {t("chat.shared.images")}
                            </button>
                          )}
                          <button type="button" aria-pressed={artifacts} data-tip={t("chat.shared.artifacts")} data-tip-keys={ARTIFACTS_HINT} data-tip-place="below" onClick={openArtifacts}>
                            {t("chat.shared.artifacts")}
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                )}
                <div className="pane-actions">
                  {!conversation?.bot && (
                    // The chat's controls: the summary, then the tabs' box (its menu is its title's).
                    <div className="chat-actions">
                      {conversation && <ActivityToggle client={client} conversationId={conversation.id} />}
                      {conversation && !workspace.open && (
                        <span className="chat-actions-sep" aria-hidden="true" />
                      )}
                      {!workspace.open && (
                        <TabsBox client={client} chat={!!conversation} />
                      )}
                    </div>
                  )}
                </div>
              </header>
              )}
              <ChatFindPill conversationId={imagine ? undefined : thread ? [thread.conversationId, ...thread.peers].join() : conversation?.id}>
                <TabParked.Provider value={covered}>
                  <ChatColumn
                    client={client}
                    conversation={conversation}
                    imagine={imagine}
                    artifacts={artifacts}
                    thread={thread}
                    covered={covered}
                    directory={directory}
                    projects={projects}
                    onDirectory={setDirectory}
                    onNewProject={() => void chooseDirectory()}
                    onSelect={choose}
                    onCreated={created}
                  />
                </TabParked.Provider>
              </ChatFindPill>
            </section>
          </div>
        </section>
        {conversation?.bot ? <BotPanel client={client} conversation={conversation} open={botSettings && !thread} onClose={() => setBotSettings(false)} onSelect={(id) => void choose(id)} /> : <WorkspacePanel
          client={client}
          conversation={conversation}
          panelOwner={selected}
          conversations={conversations}
          onSelectConversation={(id) => void choose(id)}
          directory={realDirectory(directory)}
          browserOwner={conversation ? { conversationId: conversation.id, cwd: conversation.cwd } : undefined}
          overlay={
            composerHidden ? null : overPage ? (
              <ChatOverlaySlot
                client={client}
                context={{
                  conversationId: conversation?.id ?? "",
                  directory,
                  projects,
                  geometry: floatingGeometry,
                  chats: floatingChats,
                }}
              />
            ) : floats && (
              <FloatingChat
                client={client}
                conversation={selected ? conversation : undefined}
                directory={directory}
                projects={projects}
                onDirectory={setDirectory}
                onNewProject={() => void chooseDirectory()}
                onCreated={created}
                geometry={floatingGeometry}
                onGeometry={(geometry) => workspaceStore(client).setFloating(geometry)}
                chats={floatingChats}
                onSelectChat={(id) => void choose(id)}
                onSideChat={sideChat}
                onView={floatingView}
              />
            )
          }
        />}
      </main>
      <Moveset client={client} selected={selected} conversations={conversations} onSelect={choose} />
      {/* Another Computer shown in this window: the bed its view is placed over (the one window only). */}
      {away && unified && <UnifiedPane snap={unified} />}
      </div>
      <HoverCardLayer client={client} conversations={conversations} />
      <RingFilters />
      <BotDialogs client={client} conversations={conversations} />
      {creatingBot && (
        <CreateBotDialog client={client} onClose={() => setCreatingBot(false)} onCreated={(id) => void select(id)} />
      )}
      <RowMenuLayer />
      <ImageViewerLayer client={client} />
      <WidgetViewerLayer client={client} onOpenChat={(id) => void choose(id)} />
      <TooltipLayer />
      {usageAnchor && (
        <UsageMenu client={client} anchor={usageAnchor} onClose={() => setUsageAnchor(null)} />
      )}
      <RenameDialog client={client} conversations={conversations} />
      <LaterDialogs client={client} conversations={conversations} />
      {searching && (
        <SearchPalette
          items={palette}
          onClose={() => setSearching(false)}
        />
      )}
      {catalog && (
        <Settings
          client={client}
          initialSection={catalog}
          initialAccount={catalog === "providers" ? settingsAccount : undefined}
          onClose={() => setCatalog(false)}
          onAskAgent={(request) => {
            // A new chat with the request written: the person finishes the sentence.
            setCatalog(false);
            void select("");
            fillComposer("new", { text: request, files: [] });
          }}
        />
      )}
      {onboarding && (
        <Suspense fallback={null}>
          <OnboardingSheet
            key={onboarding.visit}
            client={client}
            manual={onboarding.manual}
            initialProvider={onboarding.provider}
            onClose={() => setOnboarding(null)}
          />
        </Suspense>
      )}
      {directoryOpen && (
        <div className="modal-backdrop">
          <form
            className="runtime-dialog"
            onSubmit={(e) => {
              e.preventDefault();
              setDirectoryOpen(false);
            }}
          >
            <h2>{t("chat.app.projectDirectory")}</h2>
            <p>{t("chat.app.chooseTheFolderWhereYourProvidersWill")}</p>
            <input
              autoFocus
              aria-label={t("chat.app.absoluteProjectDirectory")}
              value={realDirectory(directory)}
              onChange={(e) => setDirectory(e.target.value || NO_PROJECT)}
              placeholder={t("chat.app.usersYouProject")}
            />
            <div className="dialog-actions">
              <button type="button" onClick={() => setDirectoryOpen(false)}>
                {t("chat.shared.cancel")}
              </button>
              <button type="submit" className="primary-button">
                {t("chat.app.useDirectory")}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
