import type { Client } from "@cadrega/client";
import type { Conversation, Item } from "@cadrega/contracts";
import { useConversationsIn } from "../ui";
import { cardText } from "../../../../packages/client/src/work-log";
import { ChatFace } from "./GroupAvatar";
import { BotMark, lookOf } from "./BotMark";
import { t, useT } from "../i18n";

/** Who a message went to or came from: a Bot, a group (its members) or a chat. */
export function peerName(conversations: Conversation[], id: string, fallback = t("bots.fallbackBot")) {
  const c = conversations.find((x) => x.id === id);
  return c?.bot?.name || c?.title || fallback;
}

/** Their faces, overlapping: a Bot's avatar, a group's members, a chat's glyph. */
export function PeerFaces({ ids, client, self }: { ids: string[]; client: Client; self?: string }) {
  // These chats and their groups' members: the only records the faces read.
  const conversations = useConversationsIn(client, ids, true);
  const faces = [
    ...new Set(
      ids.flatMap((id) => conversations.find((c) => c.id === id)?.group?.members.filter((m) => m !== self) ?? [id]),
    ),
  ].slice(0, 3);
  return (
    <span className="bot-notice-avatars" aria-hidden="true">
      {faces.map((id) => {
        const c = conversations.find((x) => x.id === id);
        return c?.bot ? (
          <BotMark key={id} look={lookOf(c.bot)} size={17} />
        ) : c ? (
          <span key={id} className="bot-notice-chat">
            <ChatFace provider={c.provider} size={16} />
          </span>
        ) : (
          <span key={id} className="bot-notice-gone" />
        );
      })}
    </span>
  );
}

/**
 * A message with a Bot inside an ordinary chat: the same line the Bot chats use,
 * with the words under it, since here the agent acts on them.
 */
export function BotMessageLine({ item, client }: { item: Item; client: Client }) {
  const t = useT();
  const m = item.botMessage!;
  const conversations = useConversationsIn(client, m.peers);
  const who = m.peers.map((id) => peerName(conversations, id, item.title)).join(", ");
  return (
    <div className="bot-line" data-item-id={item.id}>
      <div className="bot-notice">
        <span>{m.direction === "in" ? t("bots.message.from") : t("bots.message.to")}</span>
        <PeerFaces ids={m.peers} client={client} self={item.conversationId} />
        <span>{who}</span>
      </div>
      <blockquote className="bot-line-text">{cardText(item).text}</blockquote>
    </div>
  );
}
