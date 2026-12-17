import { useEffect, useState } from "react";
import { Client, httpTransport } from "@cadrega/client";
import type { Conversation } from "@cadrega/contracts";
import { Icon, basename, useConversation } from "./ui";
import { Transcript } from "./Transcript";
import { ChatFindPill } from "./ChatFindPill";
import { Composer } from "./Composer";
import { Approvals } from "./Approvals";
import { messageQueue } from "./queue";
import { workspaceStore } from "./workspaceState";
import { t, useT } from "./i18n";
import "./workspace-tools.css";

/**
 * "Chat laterale", the one tool of the "Strumenti" cards that lives here: a
 * second chat in a tab, beside the one in front. "Revisione" and "File" are
 * the code module's tabs (code/ReviewTab.tsx, code/FilesTab.tsx).
 */

/** "Nuova chat laterale": a new chat in the same folder with the same model, in a tab. */
export async function createSideChat(
  client: Client,
  conversation: Conversation,
  tabId?: string,
) {
  try {
    const created = await client.request<Conversation>({
      method: "conversation.create",
      cwd: conversation.cwd,
      provider: conversation.provider,
      providerInstanceId: conversation.providerInstanceId,
    });
    if (conversation.model)
      await client.request({
        method: "conversation.configure",
        conversationId: created.id,
        provider: conversation.provider,
      providerInstanceId: conversation.providerInstanceId,
        model: conversation.model,
        effort: conversation.effort ?? "",
        fast: conversation.fast ?? false,
      });
    await client.refresh();
    workspaceStore(client).openChat(created.id, t("workspace.state.tool.chat"), tabId);
  } catch (error) {
    client.error.set(String(error).replace(/^Error: /, ""));
  }
}
/**
 * A second chat in a tab: its own connection to the core, so it streams while
 * the chat in front streams too, with the same transcript and composer.
 */
export function SideChatView({
  conversationId,
  initialConversation,
  focusInput,
  onTitle,
  onOpen,
}: {
  conversationId: string;
  initialConversation?: Conversation;
  focusInput?: boolean;
  onTitle: (title: string) => void;
  /** Open this chat in front, from its header. */
  onOpen: (id: string) => void;
}) {
  const t = useT();
  const [client] = useState(() => new Client(httpTransport()));
  const conversation = useConversation(client, conversationId) ?? initialConversation;
  useEffect(() => {
    void client.refresh();
    const stop = messageQueue(client).start();
    return () => {
      stop();
      client.dispose();
    };
  }, [client]);
  useEffect(() => {
    void client.select(conversationId).catch(() => {});
  }, [client, conversationId]);
  // The tab takes the chat's title once its first message has given it one.
  const title = conversation?.title;
  useEffect(() => {
    if (title && title !== "New chat") onTitle(title);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title]);
  if (!conversation)
    return <div className="tool-view-empty side-chat-empty">{t("workspace.tools.loadingChat")}</div>;
  return (
    <div className="side-chat">
      <div className="side-chat-head">
        <Icon name="cxChatPlus" />
        <span className="side-chat-title">{conversation.title}</span>
        <span className="side-chat-where">{basename(conversation.cwd)}</span>
        <button
          type="button"
          className="tool-view-button"
          aria-label={t("workspace.tools.openInCenterAria")}
          data-tip={t("workspace.tools.openInCenter")}
          onClick={() => onOpen(conversation.id)}
        >
          <Icon name="cxArrowUpRight" />
        </button>
      </div>
      <ChatFindPill conversationId={conversation.id}>
        <div className="chat-body">
          <Transcript
            key={conversation.id}
            client={client}
            conversation={conversation}
            onFork={(id) => onOpen(id)}
          />
          <div className="followup-wrap">
            <Approvals client={client} conversationId={conversation.id} deferred={conversation.deferredQuestions} questions />
            <Composer
              key={conversation.id}
              focusInput={focusInput}
              client={client}
              conversation={conversation as Conversation}
              cwd={conversation.cwd}
              onCreated={async (id) => onOpen(id)}
            />
          </div>
        </div>
      </ChatFindPill>
    </div>
  );
}
