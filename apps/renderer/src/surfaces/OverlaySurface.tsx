import { useLocale, useT } from "../i18n";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { toggleActivityPanel } from "../ActivityPanel";
import type { Cell, Client } from "@cadrega/client";
import type { BotCreateDraft, BotHomesContext, SurfaceOverlay } from "@cadrega/contracts";
import { useCell, useConversation } from "../ui";
import { CodePoolProvider } from "../code/CodePoolProvider";
import { SearchPalette } from "../SearchPalette";
import { searchItems } from "../searchItems";
import { renameRequest } from "../ChatMenu";
import { noteRequest, remindRequest } from "../laterMenu";
import { RenameDialog } from "../RenameDialog";
import { NoteDialog, RemindDialog } from "../LaterDialog";
import { BotDialogs, botDelete, botRename } from "../bots/BotDialogs";
import { CreateBotDialog } from "../bots/CreateBotDialog";
import { RingFilters } from "../bots/CharacterPicker";
import { ImageViewerLayer } from "../media/ImageViewer";
import { WidgetOverlayLayer } from "../widgets/overlay";
import { ClearDataDialog, HistoryPanel } from "../BrowserMenu";
import { DownloadsPanel } from "../BrowserDownloads";
import { UsageMenu } from "../UsageMenu";
import type { BrowserDownload, BrowserVisit } from "../../../../packages/contracts/src/browser";
import { viewer, type ViewerImage } from "../media/viewer";
import { TooltipLayer } from "../Tooltip";
import { ForkTurnDialog } from "../ForkTurnAction";
import { forkFromMessage } from "../UserMessageActions";
import { FILL_CHANNEL } from "./bridge";
import type { Attachment, Item, Turn } from "@cadrega/contracts";
import { appsOff, appsStore } from "../settings/appsStore";
import { voiceSettings } from "../voice/settings";
import { modelStore } from "../models";
import { sidebarStore } from "../sidebarState";
import { NEW_CHAT, workspaceStore } from "../workspaceState";
import { shell } from "./bridge";
import { viewerGrants } from "./viewerGrants";
import { scopeWorkspace, selectChat, useObstacleReport, useScrollerReport, useShellShortcuts, useSurfaceClient, useSurfaceContext, useSurfaceLook } from "./hooks";
import "./surfaces.css";

/** The welcome, loaded with its first opening (onboarding/OnboardingSheet.tsx). */
const OnboardingSheet = lazy(() => import("../onboarding/OnboardingSheet").then((m) => ({ default: m.OnboardingSheet })));

/**
 * The window's layers, alone in a clear page over the whole window
 * (`/?surface=overlay`): the search palette, the dialogs, the image viewer, the welcome. The shell
 * says which by the context's `overlay`; when the layer here is done, the page asks it
 * to close and draws nothing until the next one.
 */
export function OverlaySurface() {
  return (
    <CodePoolProvider>
      <OverlaySurfaceView />
    </CodePoolProvider>
  );
}
let layers = 0;
/** The viewer's places taken back from this page, each said once its frame is gone (viewerGrants.ts). */
const grants = viewerGrants((id) => void shell.request({ action: "surface.closed", surface: id }).catch(() => {}));
function OverlaySurfaceView() {
  const client = useSurfaceClient(),
    context = useSurfaceContext(),
    overlay = context.overlay ?? null,
    // The layer's identity, as the shell gave it: its close names it.
    layer = context.layer ?? null;
  useSurfaceLook(client, !!overlay, context.theme);
  useShellShortcuts();
  useScrollerReport();
  // The Usage panel and its lists: the agents' pages stay up beside it (shell/deck.rs).
  useObstacleReport(".usage-menu, .uw-menu");
  // The accounts the Usage panel lists, read before it first opens: it opens with them.
  useEffect(() => void modelStore(client).load(), [client]);
  useEffect(() => {
    document.body.classList.add("surface-overlay");
  }, []);
  // The layer this page let go of, until the shell names another.
  const [done, setDone] = useState<SurfaceOverlay | null>(null),
    shown = overlay && overlay !== done ? overlay : null;
  const close = () => {
    setDone(overlay);
    // Only that layer: one the shell put in its place meanwhile stays (shell.rs `overlay_closes`).
    if (layer !== null) void shell.request({ action: "overlay.close", layer }).catch(() => {});
  };
  // Each layer the shell names is a new mount: one closed a moment ago does not linger in the next.
  const key = useMemo(() => ++layers, [shown]);
  // The viewer's place, as the helper gave it: for this layer only (one for a layer replaced
  // since is refused here too). Its frame mounts only while it holds.
  const grant = context.viewer ?? null,
    live = grant !== null && grant.layer === layer;
  // After each commit with a new context, the places taken back it draws no frame for are said.
  useEffect(() => grants.drawn(context), [context]);
  return (
    <>
      {shown?.kind === "search" && <SearchLayer key={key} client={client} conversationId={shown.args?.conversationId} onClose={close} />}
      {shown?.kind === "rename" && <CellLayer key={key} client={client} cell={renameRequest} id={shown.args.conversationId} onClose={close} />}
      {shown?.kind === "later.when" && <CellLayer key={key} client={client} cell={remindRequest} id={shown.args.conversationId} onClose={close} />}
      {shown?.kind === "later.note" && <CellLayer key={key} client={client} cell={noteRequest} id={shown.args.conversationId} onClose={close} />}
      {shown?.kind === "bot.rename" && <CellLayer key={key} client={client} cell={botRename} id={shown.args.conversationId} onClose={close} />}
      {shown?.kind === "bot.delete" && <CellLayer key={key} client={client} cell={botDelete} id={shown.args.conversationId} onClose={close} />}
      {shown?.kind === "bot.create" && <CreateBotLayer key={key} client={client} botHomes={context.botHomes ?? null} onClose={close} />}
      {shown?.kind === "image" && (
        <ImageLayer
          key={key}
          client={client}
          conversationId={shown.args.conversationId}
          images={shown.args.images as ViewerImage[]}
          index={shown.args.index}
          onClose={close}
        />
      )}
      {shown?.kind === "widget" && <WidgetOverlayLayer key={key} client={client} args={shown.args} live={live} onOpenChat={selectChat} onClose={close} />}
      {shown?.kind === "usage" && <UsageLayer key={key} client={client} at={shown.args.at} onClose={close} />}
      {shown?.kind === "browser" && <BrowserLayer key={key} panel={shown.args.panel} owner={shown.args.owner} row={shown.args.row} onClose={close} />}
      {shown?.kind === "fork" && (
        <ForkLayer key={key} client={client} conversationId={shown.args.conversationId} turn={shown.args.turn as Turn | undefined} item={shown.args.item as Item | undefined} onClose={close} />
      )}
      {shown?.kind === "onboarding" && (
        <Suspense fallback={null}>
          <OnboardingSheet
            key={key}
            client={client}
            initialProvider={shown.args?.provider}
            manual={!!shown.args?.manual}
            onClose={close}
          />
        </Suspense>
      )}
      <RingFilters />
      <TooltipLayer />
    </>
  );
}

/**
 * The usage's menu (`usage`) under the shell's usage button: the menu hangs from a box where
 * the button is, as App.tsx's hangs from the button itself.
 */
function UsageLayer({ client, at, onClose }: { client: Client; at: [number, number, number, number]; onClose: () => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [left, top, width, height] = at;
  return (
    <>
      <div ref={setAnchor} className="overlay-anchor" style={{ left, top, width, height }} aria-hidden="true" />
      {anchor && <UsageMenu client={client} anchor={anchor} onClose={onClose} />}
    </>
  );
}

/**
 * The browser's popovers under the native shell's row (`browser`), as BrowserView.tsx has them
 * under its own: «Download» and «Cronologia» hang from the row's right in a box of the row's
 * width (its container queries are the row's), a press beside them or Escape closes them; the
 * history's clearing is its dialog. A page chosen in the history goes to the tab in front.
 */
function BrowserLayer({ panel, owner, row, onClose }: { panel: "downloads" | "history" | "clear"; owner: string; row: [number, number, number]; onClose: () => void }) {
  const bridge = window.cadregaDesktop?.browser;
  const [shown, setShown] = useState(panel);
  const [visits, setVisits] = useState<BrowserVisit[]>([]);
  const [downloads, setDownloads] = useState<BrowserDownload[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!bridge || shown !== "history") return;
    let stale = false;
    void bridge
      .history(owner)
      .then((list) => {
        if (!stale) setVisits(list);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [bridge, owner, shown, tick]);
  useEffect(() => {
    if (!bridge || shown !== "downloads") return;
    let stale = false;
    const fetch = () =>
      void bridge
        .downloads(owner)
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
  }, [bridge, owner, shown]);
  useEffect(() => {
    if (shown === "clear") return;
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [shown, onClose]);
  if (shown === "clear")
    return (
      <ClearDataDialog
        onClose={onClose}
        onClear={async (what) => {
          if (bridge) await bridge.clearData(owner, what).catch(() => {});
          onClose();
        }}
      />
    );
  const [left, bottom, width] = row;
  return (
    <>
      <div className="browser-overlay-beside" onPointerDown={onClose} />
      <div className="browser-overlay-row" style={{ left, top: bottom, width }}>
        {shown === "downloads" ? (
          <DownloadsPanel downloads={downloads} onAction={(value) => bridge && void bridge.download(value).catch(() => {})} />
        ) : (
          <HistoryPanel
            visits={visits}
            onOpen={(url) => {
              onClose();
              void shell.request({ action: "browser.go", url }).catch(() => {});
            }}
            onForget={(url) => {
              setVisits((list) => list.filter((v) => v.url !== url));
              if (bridge) void bridge.forgetVisit(owner, url).catch(() => {}).finally(() => setTick((n) => n + 1));
            }}
            onClear={() => setShown("clear")}
            onClose={onClose}
          />
        )}
      </div>
    </>
  );
}

/**
 * The native timeline's fork (`fork`): the dialog of ForkTurnAction on a turn, or «Biforca da
 * qui» from a message (UserMessageActions' `forkFromMessage`), as the chat page has them. The
 * fork opened comes in front; from a message, its words wait in the fork's composer.
 */
function ForkLayer({ client, conversationId, turn, item, onClose }: { client: Client; conversationId: string; turn?: Turn; item?: Item; onClose: () => void }) {
  const [target, setTarget] = useState<Turn | null>(turn ?? null);
  // The dialog's focus goes back to what opened it: nothing here.
  const anchor = useMemo(() => document.createElement("button"), []);
  const conversation = useConversation(client, conversationId);
  const select = (id: string) => void shell.request({ action: "conversation.select", conversationId: id }).catch(() => {});
  const done = (id: string) => {
    if (item) {
      // The composer is another page's: its words go by the surfaces' channel.
      const channel = new BroadcastChannel(FILL_CHANNEL);
      channel.postMessage({ key: id, message: { text: item.text, files: (item.attachments ?? []) as Attachment[], chats: item.chats, artifacts: item.artifacts } });
      channel.close();
    }
    select(id);
  };
  useEffect(() => {
    if (!item || turn || !conversation) return;
    void forkFromMessage(client, item, conversation, setTarget, (id) => {
      done(id);
      onClose();
    })
      .catch((error) => client.error.set(String(error)))
      .finally(() => setTarget((t) => (t ? t : (onClose(), null))));
    // Once, for the message it opened on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation?.id]);
  if (!target) return null;
  return <ForkTurnDialog client={client} turn={target} anchor={anchor} onClose={onClose} onForked={done} />;
}

/** One of the window's shortcuts, for what the palette asks of the window itself. */
const shortcut = (key: string, alt = false, shift = false) =>
  void shell.request({ action: "shortcut", key, meta: true, shift, alt, ctrl: false }).catch(() => {});

/** ⌘K. Its tools open in the panel of the chat it was opened over. */
function SearchLayer({ client, conversationId, onClose }: { client: Client; conversationId?: string; onClose: () => void }) {
  useLocale();
  const conversations = useCell(client.conversations),
    off = useCell(appsOff),
    pillShown = useCell(voiceSettings(client).state).pill;
  useEffect(() => {
    void appsStore(client).refresh().catch(() => {});
    void voiceSettings(client).load();
  }, [client]);
  useEffect(() => void scopeWorkspace(client, conversationId ?? NEW_CHAT), [client, conversationId]);
  const items = searchItems({
    conversations,
    media: !off.has("media"),
    pillShown,
    actions: {
      select: selectChat,
      openImagine: () => shortcut("i"),
      // Artefatti is the shell's to bring in front, idempotently (never toggling off like ⌥⌘A).
      openArtifacts: () => void shell.request({ action: "shortcut", key: "artifacts.open", meta: false, shift: false, alt: false, ctrl: false }).catch(() => {}),
      togglePill: () => {
        const next = !pillShown;
        void voiceSettings(client).save({ pill: next });
        void window.cadregaDesktop?.pill?.setVisible(next);
      },
      newRecent: () => shortcut("n", true),
      chooseDirectory: () =>
        void (async () => {
          const path = await window.cadregaDesktop?.chooseDirectory();
          if (!path) return;
          await sidebarStore(client).load();
          sidebarStore(client).showProject(path);
        })(),
      toggleSidebar: () => shortcut("b"),
      toggleActivity: () => toggleActivityPanel(client, conversationId),
      settings: (section) => void shell.request({ action: "settings.open", section }).catch(() => {}),
      workspace: workspaceStore(client),
    },
  });
  return <SearchPalette items={items} onClose={onClose} />;
}

/**
 * A dialog that opens on a chat by a cell (renameRequest, remindRequest, noteRequest, botRename,
 * botDelete) and closes by emptying it. Set once the chat is known: the dialog lets go of a chat it
 * cannot find.
 */
function CellLayer({ client, cell, id, onClose }: { client: Client; cell: Cell<string | null>; id: string; onClose: () => void }) {
  const conversations = useCell(client.conversations),
    known = conversations.some((c) => c.id === id),
    leave = useRef(onClose);
  leave.current = onClose;
  useEffect(() => {
    if (!known) return;
    cell.set(id);
    const off = cell.subscribe(() => {
      if (cell.get() === null) leave.current();
    });
    return () => {
      off();
      if (cell.get() === id) cell.set(null);
    };
  }, [cell, id, known]);
  if (cell === renameRequest) return <RenameDialog client={client} conversations={conversations} />;
  // «Ricordamelo › Scegli…» and «Nota…» of the native menus: the pages' own forms (LaterDialog.tsx).
  if (cell === remindRequest) return <RemindDialog client={client} conversations={conversations} />;
  if (cell === noteRequest) return <NoteDialog client={client} conversations={conversations} />;
  return <BotDialogs client={client} conversations={conversations} />;
}

function CreateBotLayer({
  client,
  botHomes,
  onClose,
}: {
  client: Client;
  botHomes: BotHomesContext | null;
  onClose: () => void;
}) {
  const t = useT();
  useEffect(() => void modelStore(client).load(), [client]);
  const handleClose = () => {
    if (botHomes) void shell.request({ action: "bot.home.close", visit: botHomes.visit }).catch(() => {});
    onClose();
  };
  const handleSelectHome = botHomes
    ? (computer: string | null, draft: BotCreateDraft) => {
        void shell.request({ action: "bot.home.select", visit: botHomes.visit, computer, draft }).catch(() => {});
      }
    : undefined;
  const handleCreatedVisit = botHomes
    ? ({ visit, createId, chatId }: { visit: number; createId: string; chatId: string }) => {
        void shell.request({ action: "bot.created", visit, createId, chatId }).catch(() => {});
      }
    : undefined;
  return (
    <CreateBotDialog
      client={client}
      botHomes={botHomes}
      currentHome={null}
      computerName={t("chat.shared.thisMacLabel")}
      onClose={handleClose}
      onCreated={selectChat}
      onSelectHome={handleSelectHome}
      onCreatedVisit={handleCreatedVisit}
    />
  );
}

/** The image viewer, over the whole window; it closes by emptying its cell. */
function ImageLayer({
  client,
  conversationId,
  images,
  index,
  onClose,
}: {
  client: Client;
  conversationId?: string;
  images: ViewerImage[];
  index: number;
  onClose: () => void;
}) {
  const leave = useRef(onClose);
  leave.current = onClose;
  useEffect(() => {
    viewer.set({ ...(conversationId ? { conversationId } : {}), images, index });
    const off = viewer.subscribe(() => {
      if (!viewer.get()) leave.current();
    });
    return () => {
      off();
      viewer.set(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <ImageViewerLayer client={client} />;
}
