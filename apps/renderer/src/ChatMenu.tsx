import { t, useT } from "./i18n";
import { useEffect, useState } from "react";
import { Cell, type Client } from "@cadrega/client";
import { readStateOf, type Conversation, type ForkOperation, type Turn } from "@cadrega/contracts";
import { CxMenu, type CxItem } from "./CxMenu";
import { Icon, useCell } from "./ui";
import { sidebarStore } from "./sidebarState";
import { laterItems } from "./laterMenu";
import { createSideChat } from "./WorkspaceTools";
import { appearanceStore } from "./appearance";
import { forkSubmenu, ownStartedChats, useForkChats, type ForkChats } from "./forkChats";
import { retitleItem, retitling } from "./retitleState";
import {
  TRANSCRIPT_VIEWS,
  TRANSCRIPT_VIEW_LABEL,
  chooseChatView,
  chooseDefaultView,
  viewOf,
} from "./transcriptView";

/**
 * The chat's menu, under its title in the header and on its tab in the full view (04.28.52
 * recording, docs/workspace.md): Rinomina, Fissa, Archivia; Condividi, Copia; Nuova chat laterale,
 * Crea un fork, Aggiungi attività programmata…; Apri con, Apri in una nuova
 * finestra. What Cadrega cannot do yet stays in its place, dimmed, as Codex dims
 * its own unavailable rows.
 */
export interface Opener {
  id: string;
  name: string;
  icon?: string;
}
let openers: Promise<Opener[]> | undefined;
export const loadOpeners = () =>
  (openers ??=
    window.cadregaDesktop?.openers?.().catch(() => []) ?? Promise.resolve([]));

/** Which chat the rename dialog is for: a sidebar row's menu, the full view's tab and ⌥⌘R there set it. */
export const renameRequest = new Cell<string | null>(null);
/**
 * Which chat's title is renamed in place, in its header's pill (RenameDialog.tsx `ChatTitle`): the
 * header's menu sets it, and ⌥⌘R while the header shows that title (App.tsx). The dialog is not
 * asked then.
 */
export const titleRename = new Cell<string | null>(null);
/**
 * The chat continues from its latest completed turn, in place or in a new worktree; with
 * `orchestra`, what comes of the chats it started (left out, the setting's way).
 */
async function forkLatest(
  client: Client,
  conversation: Conversation,
  mode: "current" | "worktree",
  orchestra?: ForkChats,
) {
  const turns = await client.request<Turn[]>({
    method: "turns.list",
    conversationId: conversation.id,
    limit: 30,
  });
  const turn = turns.findLast(
    (t) => t.status === "completed" && !!t.checkpoint,
  );
  if (!turn)
    throw new Error(
      t("chat.chatMenu.forkingRequiresACompletedTurnWithA"),
    );
  const operation = await client.request<ForkOperation>({
    method: "fork.create",
    conversationId: conversation.id,
    turnId: turn.id,
    requestId: crypto.randomUUID(),
    mode,
    ...(orchestra ? { orchestra } : {}),
  });
  await client.refresh();
  return operation.conversation.id;
}

export function chatActions(
  client: Client,
  conversation: Conversation,
  onSelect: (id: string) => void,
) {
  const sidebar = sidebarStore(client);
  const copy = (text: string) =>
    void navigator.clipboard
      .writeText(text)
      .catch((error) => client.error.set(String(error)));
  return {
    rename: () => renameRequest.set(conversation.id),
    pin: () => sidebar.togglePin(conversation.id),
    archive: () => {
      const archiving = !sidebar.state.get().archived.includes(conversation.id);
      sidebar.toggleArchived(conversation.id);
      // Codex leaves an archived chat for a new one.
      if (archiving) onSelect("");
    },
    copy,
    fork: (mode: "current" | "worktree", orchestra?: ForkChats) =>
      void forkLatest(client, conversation, mode, orchestra)
        .then(onSelect)
        .catch((error) => client.error.set(String(error).replace(/^Error: /, ""))),
    openWith: (id: string) =>
      void window.cadregaDesktop
        ?.openWith?.(id, conversation.cwd)
        .catch((error) =>
          client.error.set(String(error).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, "")),
        ),
  };
}

/** The applications that open the chat's folder (`openers`), each with its icon: the header's
 * «Apri con» and a sidebar row's «Apri in». */
export function openerItems(apps: readonly Opener[], openWith: (id: string) => void): CxItem[] {
  return apps.map((app) => ({
    key: app.id,
    label: app.name,
    image: app.icon,
    icon: app.icon ? undefined : "folder",
    onSelect: () => openWith(app.id),
  }));
}

/**
 * A chat's «⋯» on its sidebar row, and its right click (the reference's menu, with what Cadrega
 * can do): Apri in › | Fissa, Segna come da leggere / letta, Rinomina, Rigenera titolo, Crea fork › | Archivia, or
 * Archivia la famiglia on a folded family's original (`archives`: what the row stands for). The
 * pieces it shares with the header's menu are the same functions (`chatActions`, `openerItems`,
 * `forkSubmenu`); `archive` is the sidebar's own rule (one op per chat, the chat in front).
 */
export function chatRowMenuItems({
  client,
  conversation,
  apps,
  forkChats,
  pinned,
  archives,
  archive,
  onSelect,
}: {
  client: Client;
  conversation: Conversation;
  apps: readonly Opener[];
  forkChats: ForkChats;
  pinned: boolean;
  archives: readonly string[];
  archive: (ids: readonly string[]) => void;
  onSelect: (id: string) => void;
}): CxItem[] {
  const act = chatActions(client, conversation, onSelect);
  const read = readStateOf(conversation);
  const mark = (unread: boolean) =>
    void client
      .request({ method: "conversation.read", conversationId: conversation.id, ...(unread ? { unread: true as const } : { through: read.outcome }) })
      .then(() => client.refresh())
      .catch((error) => client.error.set(String(error).replace(/^Error: /, "")));
  const chats = ownStartedChats(client.conversations.get(), conversation.id);
  const openIn = window.cadregaDesktop?.openWith && apps.length ? openerItems(apps, act.openWith) : [];
  return [
    ...(openIn.length
      ? [{ label: t("chat.chatMenu.openIn"), icon: "cxArrowUpRight", submenu: openIn }, { kind: "separator" as const, key: "after-open" }]
      : []),
    { label: pinned ? t("chat.shared.unpin") : t("chat.chatMenu.pin"), icon: pinned ? "cxPinFilled" : "cxPin", onSelect: act.pin },
    ...laterItems(client, conversation),
    // Only a chat with an ending to read can be marked: «letta» is `outcome > seen`.
    ...(read.outcome > 0
      ? [read.outcome > read.seen ? { label: t("chat.chatMenu.markAsRead"), icon: "check", onSelect: () => mark(false) } : { label: t("chat.chatMenu.markAsUnread"), icon: "bell", onSelect: () => mark(true) }]
      : []),
    { label: t("chat.chatMenu.rename"), icon: "cxPencil", onSelect: act.rename },
    // Read as the menu opens: a menu shows what was true when it opened.
    retitleItem(conversation.id, retitling.get().has(conversation.id)),
    { label: t("chat.chatMenu.createFork"), icon: "cxBranch", submenu: forkSubmenu(chats, forkChats, act.fork) },
    { kind: "separator", key: "before-archive" },
    { label: archives.length > 1 ? t("chat.chatMenu.archiveFamily") : t("chat.chatMenu.archive"), icon: "cxArchive", onSelect: () => archive(archives) },
  ];
}

export function useChatMenuItems(
  client: Client,
  conversation: Conversation,
  onSelect: (id: string) => void,
  /** The menu is open: the fork's way for the chats this chat started is read then. */
  open = true,
  /** «Rinomina» done another way than the dialog: the header's, in the title itself. */
  rename?: () => void,
): CxItem[] {
  const arrangement = useCell(sidebarStore(client).state);
  const appearance = useCell(appearanceStore(client).state),
    view = viewOf(appearance, conversation.id);
  const [apps, setApps] = useState<Opener[]>([]);
  useEffect(() => {
    let live = true;
    void loadOpeners().then((list) => {
      if (live) setApps(list);
    });
    return () => {
      live = false;
    };
  }, []);
  const act = chatActions(client, conversation, onSelect),
    pinned = arrangement.pinned.includes(conversation.id),
    archived = arrangement.archived.includes(conversation.id);
  // Read as the menu opens, not followed: a menu shows what was true when it opened.
  const chats = open ? ownStartedChats(client.conversations.get(), conversation.id) : 0;
  const forkChats = useForkChats(client, chats > 0);
  const busy = useCell(retitling).has(conversation.id);
  return [
    { label: t("chat.chatMenu.rename"), icon: "cxPencil", shortcut: "⌥⌘R", onSelect: rename ?? act.rename },
    retitleItem(conversation.id, busy),
    {
      label: pinned ? t("chat.shared.unpin") : t("chat.chatMenu.pin"),
      icon: "cxPin",
      shortcut: "⌥⌘P",
      onSelect: act.pin,
    },
    ...laterItems(client, conversation),
    {
      label: archived ? t("chat.chatMenu.unarchive") : t("chat.chatMenu.archive"),
      icon: "cxArchive",
      shortcut: "⇧⌘A",
      onSelect: act.archive,
    },
    { kind: "separator" },
    { label: t("chat.chatMenu.share"), icon: "cxShare", disabled: true },
    {
      label: t("chat.shared.copy"),
      icon: "cxCopy",
      submenu: [
        { label: t("chat.chatMenu.copyTitle"), onSelect: () => act.copy(conversation.title) },
        {
          label: t("chat.chatMenu.copyFolderPath"),
          onSelect: () => act.copy(conversation.cwd),
        },
        {
          label: t("chat.chatMenu.copyConversationID"),
          onSelect: () => act.copy(conversation.id),
        },
      ],
    },
    { kind: "separator" },
    // Claude's "Vista trascrizione": this chat only; the default is in Settings.
    {
      key: "transcript-view",
      label: t("chat.chatMenu.transcriptView"),
      icon: "cxPageLines",
      submenu: [
        ...TRANSCRIPT_VIEWS.map((option) => ({
          key: option,
          label: TRANSCRIPT_VIEW_LABEL[option],
          radio: true,
          checked: view === option,
          onSelect: () => chooseChatView(client, conversation.id, option),
        })),
        ...(view !== appearance.transcriptView
          ? [
              { kind: "separator" as const },
              {
                key: "default",
                label: t("chat.chatMenu.setAsDefault", { value: TRANSCRIPT_VIEW_LABEL[view] }),
                onSelect: () => chooseDefaultView(client, view),
              },
            ]
          : []),
      ],
    },
    { kind: "separator" },
    {
      key: "side-chat",
      label: t("chat.shared.newSideChat"),
      icon: "codexSideChat",
      shortcut: "⌥⌘S",
      onSelect: () => void createSideChat(client, conversation),
    },
    {
      label: t("chat.chatMenu.forkChat"),
      icon: "cxBranch",
      submenu: forkSubmenu(chats, forkChats, act.fork),
    },
    { label: t("chat.chatMenu.addScheduledTask"), icon: "cxClock", disabled: true },
    { kind: "separator" },
    {
      label: t("chat.chatMenu.openWith"),
      icon: "cxArrowUpRight",
      disabled: !window.cadregaDesktop?.openWith || !apps.length,
      submenu: openerItems(apps, act.openWith),
    },
    { label: t("chat.chatMenu.openInANewWindow"), icon: "cxWindow", disabled: true },
  ];
}

/**
 * The "⋯" on the chat's tab in the full view, 20 px. Like Codex's it opens on the press, not
 * the release.
 */
export function ChatMenuButton({
  client,
  conversation,
  onSelect,
  className = "",
  align = "start",
}: {
  client: Client;
  conversation: Conversation;
  onSelect: (id: string) => void;
  className?: string;
  align?: "start" | "end";
}) {
  const t = useT();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const items = useChatMenuItems(client, conversation, onSelect, !!anchor);
  return (
    <>
      <button
        type="button"
        className={`icon-button chat-more ${anchor ? "is-open" : ""} ${className}`}
        aria-label={t("chat.shared.chatActions")}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onPointerDown={(event) => {
          if (event.button !== 0 || event.ctrlKey) return;
          event.stopPropagation();
          const el = event.currentTarget;
          setAnchor((a) => (a ? null : el));
        }}
        onClick={(event) => {
          event.stopPropagation();
          // A click from the keyboard: the pointer already opened it otherwise.
          if (event.detail === 0) setAnchor(anchor ? null : event.currentTarget);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setAnchor(event.currentTarget);
          }
        }}
      >
        <Icon name="dots" />
      </button>
      {anchor && (
        <CxMenu
          anchor={anchor}
          items={items}
          width={280}
          align={align}
          label={t("chat.shared.chatActions")}
          onClose={() => setAnchor(null)}
        />
      )}
    </>
  );
}
