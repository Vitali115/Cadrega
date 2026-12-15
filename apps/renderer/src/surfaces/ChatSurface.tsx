import { useT } from "../i18n";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { Client } from "@cadrega/client";
import { useCell, useConversation } from "../ui";
import { CodePoolProvider } from "../code/CodePoolProvider";
import { ChatColumn } from "../ChatColumn";
import { projectsIn, useChatFolders } from "../NewChatBody";
import { botThread } from "../bots/BotThread";
import { RingFilters } from "../bots/CharacterPicker";
import { TooltipLayer } from "../Tooltip";
import { TabParked } from "../tabParked";
import { stashStore } from "../stashState";
import { sidebarStore } from "../sidebarState";
import { useChatKeys, useComposerFills } from "./composerEvents";
import { useViewerInOverlay } from "./viewerInOverlay";
import { useLocateMailbox } from "../widgets/locate";
import { useWidgetViewerInOverlay } from "../widgets/overlay";
import { isDraft, workspaceStore } from "../workspaceState";
import { fieldRendered, shell } from "./bridge";
import { keptPlace } from "./memory";
import {
  scopeWorkspace,
  selectChat,
  useFloatingReport,
  useFollowedChat,
  useObstacleReport,
  useOccludedReport,
  useScrollerReport,
  useShellShortcuts,
  useSurfaceClient,
  useSurfaceContext,
} from "./hooks";
import { useComposerLook } from "./composerLook";
import "./surfaces.css";

/**
 * One conversation's column, alone in its page (`/?surface=chat&conversation=<id>`):
 * the timeline and the composer, or for `new` the new chat's page. The shell draws
 * its header, and everything that takes the whole window is asked of it.
 */
export function ChatSurface({ conversationId }: { conversationId: string }) {
  return (
    <CodePoolProvider>
      <ChatSurfaceView conversationId={conversationId} />
    </CodePoolProvider>
  );
}
function ChatSurfaceView({ conversationId }: { conversationId: string }) {
  const t = useT();
  const fresh = isDraft(conversationId),
    client = useSurfaceClient(),
    context = useSurfaceContext(),
    visible = context.visible ?? true;
  const boot = useCell(client.bootstrap),
    // This chat's record and the chats' folders only: another chat at work draws nothing here.
    conversation = useConversation(client, fresh ? undefined : conversationId),
    folders = useChatFolders(client),
    arrangement = useCell(sidebarStore(client).state);
  useComposerLook(client, visible, context.theme, context.style, context.appearance);
  const bubbles = !!conversation?.bot && conversation.bot.display !== "full";
  const first = useFollowedChat(client, fresh ? "" : conversationId, visible, () => !bubbles || client.followTail);
  useEffect(() => {
    void scopeWorkspace(client, conversationId);
    void sidebarStore(client).load();
  }, [client, conversationId]);
  useShellShortcuts();
  useOccludedReport();
  useScrollerReport();
  useObstacleReport();
  useFloatingReport(!!context.floating);
  useViewerInOverlay();
  // The widget viewer covers the window too; «Vai alla chat» lands here, on this chat's message.
  useWidgetViewerInOverlay(context);
  useLocateMailbox(client, conversationId !== "new" && !isDraft(conversationId) ? conversationId : undefined);
  useComposerFills();
  // The other surfaces may have changed what this one loaded a while ago.
  useEffect(() => {
    if (visible) void stashStore(client).reload();
  }, [client, visible]);
  // The project a new chat starts in: the shell's, until one is chosen here.
  const [chosen, setChosen] = useState<string>();
  useEffect(() => setChosen(undefined), [context.directory]);
  const directory = chosen ?? context.directory ?? boot?.defaultCwd ?? "";
  const projects = projectsIn(directory, folders, arrangement.hiddenProjects);
  const chooseDirectory = async () => {
    const path = await window.cadregaDesktop?.chooseDirectory();
    if (!path) return;
    sidebarStore(client).showProject(path);
    setChosen(path);
  };
  // A read-only exchange between Bots, opened from this chat.
  const openThread = useCell(botThread(client)),
    thread = openThread && openThread.conversationId === conversationId ? openThread : null;
  // A chat this page has not heard of yet: read the list again rather than offer a new chat.
  const known = fresh || !!conversation,
    started = !!boot;
  const mounted = known && (!bubbles || first === "ready");
  useLayoutEffect(() => {
    fieldRendered(mounted ? conversationId : null);
    return () => fieldRendered(null);
  }, [conversationId, mounted]);
  useEffect(() => {
    if (!known && started) void client.refresh();
  }, [client, known, started]);
  // Closed by the shell and opened again, the timeline comes back where it was read.
  const place = useMemo(
    () => (fresh ? undefined : { initial: keptPlace.get(conversationId), onChange: (at: Parameters<typeof keptPlace.set>[1]) => keptPlace.set(conversationId, at) }),
    [fresh, conversationId],
  );
  useChatKeys(client, conversation?.id);
  useLocalFileLinks(client);
  // The new chat's first message started this chat: its tabs go with it, the shell brings it in front.
  const created = async (id: string) => {
    workspaceStore(client).adoptDraft(id, conversationId);
    await shell.request({ action: "conversation.created", conversationId: id, draft: conversationId }).catch(() => {});
  };
  return (
    <div id="shell" className="surface surface-chat" data-content-ready={mounted || (bubbles && first === "failed") ? "" : undefined}>
      <main id="workspace" aria-label={t("chat.shared.workspace")}>
        <section id="agents" className="agent-area full">
          <div className="split-root">
            <section className={`leaf only-pane ${conversation?.bot ? "bot-chat" : ""}`}>
              <TabParked.Provider value={!visible}>
                {bubbles && !mounted && (
                  <div className="tool-view-empty" role="status">{first === "failed" ? t("chat.chatSurface.couldntLoadChat") : t("chat.chatSurface.loadingChat")}</div>
                )}
                {mounted && (
                  <ChatColumn
                    client={client}
                    conversation={conversation}
                    imagine={conversationId === "new" && !!context.imagine}
                    artifacts={conversationId === "new" && !!context.artifacts}
                    draft={fresh && conversationId !== "new" ? conversationId : undefined}
                    thread={thread}
                    covered={false}
                    directory={directory}
                    projects={projects}
                    onDirectory={setChosen}
                    onNewProject={() => void chooseDirectory()}
                    onSelect={selectChat}
                    onCreated={created}
                    place={place}
                  />
                )}
              </TabParked.Provider>
            </section>
          </div>
        </section>
      </main>
      <RingFilters />
      <TooltipLayer />
    </div>
  );
}

/** A link to a file of the chat's folder opens it in a File tab of this chat's panel. */
function useLocalFileLinks(client: Client) {
  useEffect(() => {
    const open = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const file = event.detail as { cwd: string; path: string };
      workspaceStore(client).openFile(file.path, { cwd: file.cwd, preview: true });
    };
    window.addEventListener("cadrega:open-local-file", open);
    return () => window.removeEventListener("cadrega:open-local-file", open);
  }, [client]);
}
