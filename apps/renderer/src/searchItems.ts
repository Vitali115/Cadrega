import { t } from "./i18n";
import type { Conversation } from "@cadrega/contracts";
import { basename } from "./ui";
import { relativeTime } from "./Sidebar";
import type { SearchItem } from "./SearchPalette";
import type { SettingsSection } from "./settings/sections";
import type { WorkspaceStore } from "./workspaceState";
import { ARTIFACTS_KEYS } from "./artifacts/shortcut";

/** What the palette's rows do: the window's own (App.tsx), or asked of the native shell (surfaces/OverlaySurface.tsx). */
export interface SearchActions {
  /** A chat in front; "" for the new chat. */
  select(id: string): void;
  openImagine(): void;
  /** Artefatti in front (Artefatti v3). */
  openArtifacts(): void;
  togglePill(): void;
  newRecent(): void;
  chooseDirectory(): void;
  toggleSidebar(): void;
  /** The pinned summary of the chat in front, open or closed (each chat its own). */
  toggleActivity(): void;
  settings(section: SettingsSection): void;
  /** On the panel of the chat in front. */
  workspace: WorkspaceStore;
}
/** The search palette's rows (⌘K): the chats, newest first, then the actions and the settings. */
export function searchItems({
  conversations,
  media,
  pillShown,
  actions,
}: {
  conversations: Conversation[];
  /** Immagini is on (Settings › App). */
  media: boolean;
  /** The pill over every app is on (Settings › Voice). */
  pillShown: boolean;
  actions: SearchActions;
}): SearchItem[] {
  return [
    // A chat an agent started is reached from the chat that started it, unless the person put it in the sidebar.
    ...conversations.filter(c => !c.botDeletedAt && (!c.orchestra || c.orchestra.shown))
      .toSorted((a, b) => b.updatedAt - a.updatedAt)
      .map(
        (c): SearchItem => ({
          id: `agent:${c.id}`,
          category: "agents",
          label: c.title,
          project: c.bot ? "Bot" : basename(c.cwd),
          time: relativeTime(c.updatedAt),
          keywords: c.cwd,
          run: () => actions.select(c.id),
        }),
      ),
    {
      id: "new-chat",
      category: "actions",
      icon: "plus",
      label: t("chat.shared.newChatAlt"),
      shortcut: ["⌘", "N"],
      keywords: "new agent nuovo",
      run: () => actions.select(""),
    },
    ...(!media ? [] : [{
      id: "open-imagine",
      category: "actions" as const,
      icon: "image",
      label: t("chat.searchItems.openImages"),
      shortcut: ["⌘", "I"],
      keywords: "immagini immagine foto video genera grok imagine image picture",
      run: actions.openImagine,
    }]),
    {
      id: "open-artifacts",
      category: "actions",
      icon: "layers",
      label: t("chat.searchItems.openArtifacts"),
      shortcut: [...ARTIFACTS_KEYS],
      keywords: "artefatti artifacts canvas pagine pagina widget tavole galleria spazio",
      run: actions.openArtifacts,
    },
    {
      id: "toggle-pill",
      category: "actions",
      icon: "wave",
      label: pillShown ? t("chat.searchItems.hideThePill") : t("chat.searchItems.showThePill"),
      shortcut: ["⌥", "⇧", "Space"],
      keywords: "pill mini overlay voce voice fluttuante floating mostra nascondi",
      run: actions.togglePill,
    },
    {
      id: "new-chat-without-project",
      category: "actions",
      icon: "plus",
      label: t("chat.searchItems.newChatWithoutAProject"),
      shortcut: ["⌥", "⌘", "N"],
      keywords: "recents recenti senza progetto chat sandbox",
      run: actions.newRecent,
    },
    {
      id: "open-folder",
      category: "actions",
      icon: "folder",
      label: t("chat.searchItems.openFolder"),
      keywords: "project directory cartella progetto",
      run: actions.chooseDirectory,
    },
    {
      id: "open-canvas",
      category: "actions",
      icon: "codexCanvas",
      label: t("chat.searchItems.openCanvas"),
      keywords: "canvas draw disegno workspace",
      run: () => actions.workspace.showTool("canvas"),
    },
    {
      id: "open-terminal", category: "actions", icon: "codexTerminal", label: t("chat.searchItems.openTerminal"),
      keywords: "shell console terminal", run: () => actions.workspace.showTool("terminal"),
    },
    {
      id: "toggle-activity", category: "actions", icon: "activity", label: t("chat.shared.activityPanel"),
      keywords: "processi background subagenti ramo modifiche activity summary", run: actions.toggleActivity,
    },
    {
      id: "new-canvas",
      category: "actions",
      icon: "codexCanvas",
      label: t("chat.searchItems.newCanvas"),
      keywords: "canvas draw disegno tab",
      run: () => actions.workspace.openTool("canvas"),
    },
    {
      id: "toggle-sidebar",
      category: "actions",
      icon: "sidebar",
      label: t("chat.searchItems.toggleSidebar"),
      shortcut: ["⌘", "B"],
      keywords: "navigation barra laterale",
      run: actions.toggleSidebar,
    },
    {
      id: "toggle-workspace",
      category: "actions",
      icon: "panel",
      label: t("chat.searchItems.toggleWorkspacePanel"),
      keywords: "tools tabs pannello",
      run: () => actions.workspace.toggle(),
    },
    {
      id: "connect-settings",
      category: "settings",
      icon: "layers",
      label: "Connect",
      project: t("chat.searchItems.servicesYourAgentsCanReach"),
      keywords: "wallet mcp services connect connettori accessi servizi",
      run: () => actions.settings("connect"),
    },
    {
      id: "appearance",
      category: "settings",
      icon: "stAppearance",
      label: t("chat.searchItems.appearance"),
      project: t("chat.searchItems.themeAndBlur"),
      keywords: "theme light dark blur glass trasparenza tema chiaro scuro",
      run: () => actions.settings("appearance"),
    },
    {
      id: "bots-settings",
      category: "settings",
      icon: "stBots",
      label: "Bots",
      project: t("chat.searchItems.chatsAndBots"),
      keywords: "bot messaggi chat agenti scrivere impostazioni",
      run: () => actions.settings("bots"),
    },
    {
      id: "orchestra-settings",
      category: "settings",
      icon: "codexSideChat",
      label: "Orchestra",
      project: t("chat.searchItems.chatsYourAgentsStart"),
      keywords: "orchestra agenti avviano chat subagenti provider limiti impostazioni",
      run: () => actions.settings("orchestra"),
    },
    {
      id: "notifications-settings",
      category: "settings",
      icon: "bell",
      label: t("chat.searchItems.notifications"),
      project: t("chat.searchItems.whatTheCapsuleSaysAndWhenIt"),
      keywords: "notifications notifiche notifica capsula isola island notch avvisi limiti non disturbare do not disturb silenzia durata impostazioni",
      run: () => actions.settings("notifications"),
    },
    {
      id: "providers",
      category: "settings",
      icon: "stProviders",
      label: t("chat.searchItems.providers"),
      project: t("chat.searchItems.codexAccountsOrderAndColors"),
      keywords: "provider account codex chatgpt login colore ordine impostazioni",
      run: () => actions.settings("providers"),
    },
    {
      id: "default-models",
      category: "settings",
      icon: "stModels",
      label: t("chat.searchItems.defaultModels"),
      project: t("chat.shared.models"),
      keywords: "model loadout effort impostazioni",
      run: () => actions.settings("models"),
    },
    {
      id: "voice-settings",
      category: "settings",
      icon: "stVoice",
      label: t("chat.searchItems.voice"),
      project: t("chat.searchItems.voiceChatAndThePill"),
      keywords: "voice voce pill pillola realtime lingua shortcut impostazioni",
      run: () => actions.settings("voice"),
    },
    {
      id: "deleted-bots",
      category: "settings",
      icon: "stTrash",
      label: t("chat.searchItems.deletedBots"),
      project: t("chat.searchItems.restoreABotOrAGroup"),
      keywords: "deleted bots restore ripristina eliminati cestino",
      run: () => actions.settings("deleted-bots"),
    },
    {
      id: "chat-history",
      category: "settings",
      icon: "clock",
      label: t("chat.searchItems.chatHistory"),
      project: t("chat.searchItems.whatAnAgentCanReadOfYour"),
      keywords: "history cronologia other chats altre chat attach allega agents",
      run: () => actions.settings("history"),
    },
    {
      id: "archived-chats",
      category: "settings",
      icon: "cxArchive",
      label: t("chat.searchItems.archivedChats"),
      project: t("chat.searchItems.restoreAnArchivedChat"),
      keywords: "archived chats archive restore unarchive archivio archiviate ripristina",
      run: () => actions.settings("archived-chats"),
    },
  ];
}
