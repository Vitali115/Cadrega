import { useEffect, useMemo } from "react";
import { Cell, type Client } from "@cadrega/client";
import type { Conversation, Item } from "@cadrega/contracts";
import { botDate } from "../../../../packages/client/src/bot-timeline";
import { cardText } from "../../../../packages/client/src/work-log";
import { Icon, useCell, useConversationsIn } from "../ui";
import { BotMark, boxFor, lookOf } from "./BotMark";
import { ChatFace, GroupAvatar } from "./GroupAvatar";
import { peerName } from "./BotPeers";
import { Post } from "./BotPost";
import { MessageActions } from "./BotReactions";
import { useT } from "../i18n";

/**
 * What a Bot said with others, opened from a line between its bubbles
 * (reference recording 2026-09-26 01.30.00): the exchange as a chat of its
 * own, which nobody can write in. One per window; it closes with its chat.
 */
export type BotThread = { conversationId: string; peers: string[] };
const threads = new WeakMap<Client, Cell<BotThread | null>>();
export function botThread(client: Client) {
  let cell = threads.get(client);
  if (!cell) threads.set(client, (cell = new Cell<BotThread | null>(null)));
  return cell;
}

/** A face for anyone a Bot talks with: a Bot, a group, a chat. */
export function PeerFace({ c, size, conversations }: { c?: Conversation; size: number; conversations: Conversation[] }) {
  if (!c) return <span className="bot-notice-gone" style={{ width: size, height: size }} />;
  if (c.group)
    return <GroupAvatar conversations={conversations} members={c.group.members} size={size} />;
  if (c.bot) return <BotMark look={lookOf(c.bot)} size={boxFor(size)} />;
  return <ChatFace provider={c.provider} size={size} />;
}

/** The exchange's messages, in order: what this Bot sent them and what they sent back. */
function threadItems(items: Item[], thread: BotThread) {
  return items.filter((i) => {
    const m = i.botMessage;
    return !!m && !m.group && m.peers.some((p) => thread.peers.includes(p));
  });
}

export function BotThreadHeader({ client, thread }: { client: Client; thread: BotThread }) {
  const t = useT();
  // The Bot, its peers and their groups' members: the only records the header draws.
  const conversations = useConversationsIn(client, [thread.conversationId, ...thread.peers], true);
  const self = conversations.find((c) => c.id === thread.conversationId);
  return (
    <div className="bot-thread-title">
      <PeerFace c={self} size={21} conversations={conversations} />
      <span>{self ? peerName(conversations, self.id) : t("bots.fallbackBot")}</span>
      <span className="bot-thread-swap" aria-label={t("bots.thread.withAria")}>
        <Icon name="swap" />
      </span>
      {thread.peers.slice(0, 3).map((id) => (
        <PeerFace key={id} c={conversations.find((c) => c.id === id)} size={21} conversations={conversations} />
      ))}
      <span>{thread.peers.map((id) => peerName(conversations, id)).join(", ")}</span>
    </div>
  );
}

export function BotThreadView({ client, thread, inset }: { client: Client; thread: BotThread; /** bot-remoto: the room under its last message for the composer band laid over it. */ inset?: number }) {
  const t = useT();
  const ids = useCell(client.ids),
    layout = useCell(client.layout);
  const items = useMemo(
    () =>
      threadItems(
        ids.flatMap((id) => {
          const item = client.items.get(id)?.get();
          return item ? [item] : [];
        }),
        thread,
      ),
    [ids, layout, client, thread],
  );
  const close = () => botThread(client).set(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) close();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const author = (i: Item) => (i.botMessage!.direction === "out" ? thread.conversationId : i.botMessage!.peers[0]!);
  return (
    <div className="chat-scroll bot-scroll bot-thread" aria-label={t("bots.thread.ariaLabel")} tabIndex={0}>
      <div className="bot-messages" style={inset !== undefined ? { paddingBottom: 12 + Math.max(0, inset) } : undefined}>
        {items.map((item, index) => {
          const previous = items[index - 1],
            next = items[index + 1];
          const at = item.createdAt,
            before = previous?.createdAt;
          const dated = at !== undefined && (before === undefined || at - before >= 60 * 60 * 1000);
          return (
            <div key={item.id}>
              {dated && <div className="bot-date">{botDate(at)}</div>}
              <Post
                author={author(item)}
                first={!previous || author(previous) !== author(item) || dated}
                last={!next || author(next) !== author(item)}
                client={client}
              >
                <div className="bot-item bot-item-assistant">
                  <div className="bot-bubble-row">
                    <article className="bot-message bot-message-assistant">
                      <div className="bot-user-text">{cardText(item).text}</div>
                    </article>
                    <MessageActions client={client} item={{ ...item, text: cardText(item).text }} readOnly />
                  </div>
                </div>
              </Post>
            </div>
          );
        })}
        {!items.length && <p className="bot-hint">{t("bots.thread.notLoaded")}</p>}
      </div>
    </div>
  );
}

export function BotThreadFooter({ client, onClose }: { client: Client; onClose?: () => void }) {
  const t = useT();
  return (
    <div className="bot-thread-footer">
      <Icon name="lock" />
      <span>{t("bots.thread.readOnly")}</span>
      <button type="button" onClick={() => (onClose ? onClose() : botThread(client).set(null))}>
        {t("bots.thread.closeChat")}
      </button>
    </div>
  );
}
