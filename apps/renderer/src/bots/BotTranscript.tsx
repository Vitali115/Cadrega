import { ChatMention } from "../ChatMention";
import { CallSummaryPill } from "../voice/CallSummaryPill";
import { withCallCards } from "../voice/callTimeline";
import { RoutineLine, silentRoutineTurns } from "./routines/RoutineLine";
import { useVirtualizer } from "@tanstack/react-virtual";
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, lazy, Suspense } from "react";
import { Client, type Cell } from "@cadrega/client";
import { botColor, botShape, chatReferenceKey, type Conversation, type Item } from "@cadrega/contracts";
import { inOtherWindow } from "../inWindow";
import {
  botActivity,
  botDate,
  botItems,
  botRows,
  type BotRow,
} from "../../../../packages/client/src/bot-timeline";
import { useCell, useConversationsIn } from "../ui";
import { SearchingChat } from "../chatFind";
import { cardText } from "../../../../packages/client/src/work-log";
import { HistoryEdge, useTimelinePaging } from "../timelinePaging";
import { Attachments } from "../Attachments";
import { BotQuestionCard } from "./BotQuestionCard";
import { BotLive, BotMark, lookOf } from "./BotMark";
import { botsSettingsStore } from "./BotsSettings";
import { BOT_BUBBLE, isLight, paletteHue } from "./palette";
import { PeerFaces, peerName } from "./BotPeers";
import { Post } from "./BotPost";
import { botThread } from "./BotThread";
import { MessageActions, Reactions, ReplyQuote } from "./BotReactions";
import { useT } from "../i18n";
const Markdown = lazy(() => import("../MarkdownContent"));

/**
 * bot-remoto (REVISION 1 of rule 4): the Bot's question still waiting is drawn by the composer page,
 * over the composer, where the keyboard is (letters, a typed answer); this timeline then leaves it
 * out until it is answered, and keeps the answered card as the trace of the exchange. The Bot chat
 * page of a paired Computer says so; every other timeline draws its questions as before.
 */
export const BotQuestionsInFooter = createContext(false);

function Message({ cell, client, conversation, onOpen }: { cell: Cell<Item>; client: Client; conversation: Conversation; onOpen?: (id: string) => void }) {
  const t = useT();
  const item = useCell(cell);
  const questionsBelow = useContext(BotQuestionsInFooter);
  if (questionsBelow && item.questionnaire?.state === "pending" && item.kind !== "user") return null;
  // A finished call: its card, where it happened among the messages.
  if (item.call)
    return (
      <div className="bot-item bot-item-call" data-message-id={item.id}>
        <CallSummaryPill client={client} call={item.call} speaker={conversation.bot?.name} />
      </div>
    );
  // A question is a card, not a message: it has no reactions and no answers.
  const talk = !item.questionnaire;
  return (
    <div className={`bot-item bot-item-${item.kind} ${talk ? "" : "is-question"}`} data-message-id={item.id}>
      {item.replyTo && <ReplyQuote reply={item.replyTo} />}
      <div className="bot-bubble-row">
        <article
          className={`bot-message bot-message-${item.questionnaire ? "question" : item.kind}`}
        >
          {item.questionnaire ? (
            <BotQuestionCard item={item} client={client} />
          ) : item.kind === "user" ? (
            <div className="bot-user-text">
              {item.chats?.map((chat) => <ChatMention key={chatReferenceKey(chat)} chat={chat} source={conversation.id} place="message" onOpen={onOpen} />)}
              {item.text}
            </div>
          ) : (
            <Suspense fallback={<div>{item.text}</div>}>
              <div className="markdown">
                <Markdown text={item.text || item.title} />
              </div>
            </Suspense>
          )}
          {!!item.attachments?.length && (
            <Attachments client={client} files={item.attachments} />
          )}
          {item.length > Array.from(item.text).length && (
            <p className="bot-hint">
              {t("bots.transcript.longReply")}
            </p>
          )}
        </article>
        {talk && item.status !== "running" && <MessageActions client={client} conversation={conversation} item={item} />}
      </div>
      {talk && <Reactions client={client} item={item} />}
    </div>
  );
}

/**
 * Messages with other Bots between two bubbles, as one line (reference
 * recording 2026-09-23 03.06.20): "Messaggio da ◉ Bot3", "Messaggio a ◉◉ 2 Bot",
 * "2 messaggi con ◉ Bot1". What was written shows on hover.
 */
function BotNotice({ items, client, onOpen }: { items: Item[]; client: Client; onOpen?: (id: string) => void }) {
  const t = useT();
  const peers = [...new Set(items.flatMap((i) => i.botMessage!.peers))];
  // The peers and the authors it names: the only records the line reads.
  const conversations = useConversationsIn(client, [...peers, ...items.map((i) => i.botMessage!.author)]);
  const name = (id: string) =>
    peerName(
      conversations,
      id,
      items.find((i) => i.botMessage!.direction === "in" && i.botMessage!.peers[0] === id)?.title,
    );
  const first = items[0]!.botMessage!;
  const lead =
    items.length > 1
      ? t("bots.transcript.messagesWith", { count: items.length })
      : first.direction === "in"
        ? t("bots.message.from")
        : t("bots.message.to");
  const who = peers.length === 1 ? name(peers[0]!) : t("bots.transcript.botCount", { count: peers.length });
  const detail = items
    .map((i) => {
      const m = i.botMessage!;
      const where = m.peers.map(name).join(", ");
      const by = m.direction === "in" ? (m.author ? t("bots.transcript.fromAuthorIn", { author: name(m.author), where }) : t("bots.transcript.fromWhere", { where })) : t("bots.transcript.toWhere", { where });
      return `${by}: ${cardText(i).text}`;
    })
    .join("\n\n");
  const self = items[0]!.conversationId;
  // A group opens as itself; anyone else opens the exchange, read only.
  const group = peers.length === 1 ? conversations.find((c) => c.id === peers[0] && c.group) : undefined;
  return (
    <div className="bot-notice" title={detail}>
      <span>{lead}</span>
      <button
        type="button"
        className="bot-notice-chip"
        aria-label={group ? t("bots.transcript.openGroupAria", { who }) : t("bots.transcript.readMessagesAria", { who })}
        onClick={() =>
          group ? onOpen?.(group.id) : botThread(client).set({ conversationId: self, peers })
        }
      >
        <PeerFaces ids={peers} client={client} self={self} />
        <span>{who}</span>
      </button>
    </div>
  );
}

/** Under the last bubble while the Bot works: its avatar, the very frame the sidebar shows. */
function BotIndicator({
  client,
  conversation,
  activity,
}: {
  client: Client;
  conversation: Conversation;
  activity: string;
}) {
  const t = useT();
  const running = !!conversation.runId;
  // It fades out with the turn instead of vanishing: kept until its exit ends.
  const [present, setPresent] = useState(running);
  useEffect(() => {
    if (running) {
      setPresent(true);
      return;
    }
    const timer = setTimeout(() => setPresent(false), 120);
    return () => clearTimeout(timer);
  }, [running]);
  if (!present && !running) return null;
  const bot = conversation.bot!;
  // The recording has no words here; a screen reader still hears what the Bot does.
  const label =
    conversation.state === "cancelling"
      ? t("bots.status.stopping")
      : conversation.state === "approval"
        ? t("bots.status.awaitingReply")
        : activity || t("bots.status.botWorking", { name: bot.name || t("bots.defaultBotSubject") });
  return (
    <div
      className={`bot-indicator ${running ? "" : "is-leaving"}`}
      role="status"
      aria-live="polite"
      aria-label={running ? label : undefined}
    >
      <BotLive client={client} conversation={conversation} size={34} />
    </div>
  );
}

function Row({
  row,
  next,
  previous,
  client,
  conversation,
  arriving,
  onOpen,
}: {
  row: BotRow;
  next?: BotRow;
  previous?: BotRow;
  client: Client;
  conversation: Conversation;
  arriving: boolean;
  onOpen?: (id: string) => void;
}) {
  const t = useT();
  if (row.type === "date")
    return (
      <div className={`bot-date ${next?.type === "notice" ? "before-notice" : ""}`}>
        {botDate(row.at)}
      </div>
    );
  if (row.type === "new")
    return (
      <div className="bot-new" role="separator" aria-label={t("bots.transcript.newMessagesAria")}>
        <span>{t("bots.transcript.newDivider")}</span>
      </div>
    );
  if (row.type === "notice") return <BotNotice items={row.items} client={client} onOpen={onOpen} />;
  if (row.type === "routine") return <RoutineLine item={row.item} />;
  const cell = client.items.get(row.item.id);
  const authorOf = (r?: BotRow) =>
    r?.type === "item" && r.item.kind === "assistant" ? r.item.botMessage?.author : undefined;
  const author = authorOf(row);
  return cell ? (
    <div className={arriving ? "bot-arriving" : undefined}>
      {author ? (
        <Post author={author} first={authorOf(previous) !== author} last={authorOf(next) !== author} client={client}>
          <Message cell={cell} client={client} conversation={conversation} onOpen={onOpen} />
        </Post>
      ) : (
        <Message cell={cell} client={client} conversation={conversation} onOpen={onOpen} />
      )}
    </div>
  ) : null;
}

/** In a group, the members at work, each with the avatar its sidebar row shows. */
function GroupIndicator({ client, conversation }: { client: Client; conversation: Conversation }) {
  const t = useT();
  const conversations = useConversationsIn(client, conversation.group!.members);
  const working = conversation.group!.members.flatMap((id) => {
    const c = conversations.find((x) => x.id === id);
    return c?.bot && c.runId ? [c] : [];
  });
  if (!working.length) return null;
  return (
    <div className="bot-indicator bot-group-indicator" role="status" aria-label={t("bots.transcript.groupWorkingAria", { names: working.map((c) => c.bot!.name).join(", ") })}>
      {working.map((c) => (
        <BotLive key={c.id} client={client} conversation={c} size={34} />
      ))}
    </div>
  );
}

/** The top of a group chat: who is in it. */
function GroupHeader({ client, conversation }: { client: Client; conversation: Conversation }) {
  const t = useT();
  const { members, createdBy } = conversation.group!;
  const conversations = useConversationsIn(client, [...members, createdBy]);
  const name = (id: string) => conversations.find((c) => c.id === id)?.bot?.name || t("bots.fallbackBot");
  const creator = conversations.some((c) => c.id === createdBy) ? name(createdBy) : undefined;
  const names = members.filter((id) => !creator || id !== createdBy).map(name);
  const list = names.length > 1 ? t("bots.listAnd", { items: names.slice(0, -1).join(", "), last: names.at(-1)! }) : (names[0] ?? "");
  return (
    <div className="bot-date bot-group-header">
      {creator ? t("bots.transcript.groupCreatedBy", { creator, members: list }) : t("bots.transcript.groupOf", { members: list })}
    </div>
  );
}

export function BotTranscript({
  client,
  conversation,
  hidden = false,
  onOpen,
  inset,
  onTailReturn,
}: {
  client: Client;
  conversation: Conversation;
  /** Kept in place, scroll and all, while a read-only exchange covers it. */
  hidden?: boolean;
  onOpen?: (id: string) => void;
  /**
   * bot-remoto (REVISION 1 of rule 4): the room under the last message for what lies over the
   * timeline's bottom (a paired Computer's composer band), in CSS pixels; absent, as before.
   */
  inset?: number;
  /** bot-remoto: the reader scrolled back to the tail (from earlier messages). */
  onTailReturn?: () => void;
}) {
  const t = useT();
  const ids = useCell(client.ids),
    layout = useCell(client.layout),
    before = useCell(client.before);
  const scroll = useRef<HTMLDivElement>(null),
    pinned = useRef(true);
  // What was unread when the chat opened keeps its line while the chat stays open;
  // what arrives while the person watches is not news.
  const [unread] = useState(() =>
    conversation.preview && conversation.preview.at > (conversation.readAt ?? 0)
      ? { after: conversation.readAt ?? 0, until: Date.now() }
      : undefined,
  );
  const [rows, activity] = useMemo(() => {
    const all = ids.flatMap((id) => {
      const item = client.items.get(id)?.get();
      return item ? [item] : [];
    });
    const turns = new Map([...client.turns].map(([id, cell]) => [id, cell.get()]));
    // A routine's run that ended with nothing to say keeps only its opening line here (its Activity has the rest).
    const quiet = silentRoutineTurns(conversation);
    const shown = withCallCards(all, botItems(quiet.size ? all.filter((i) => !!i.routine || !quiet.has(i.turnId ?? turns.get(i.runId)?.id ?? "")) : all, turns, conversation.bot?.display === "final" ? "final" : "messages"));
    // Older journals have no item times: the turn's start stands in.
    const rows = botRows(shown, unread, (i) => i.createdAt ?? turns.get(i.runId)?.startedAt);
    return [rows, botActivity(all, conversation.runId, turns.get(conversation.runId ?? "")?.phase)] as const;
  }, [ids, layout, client, conversation.bot?.display, conversation.runId, unread]);
  // Rows present at the first paint never animate; later ones arrive.
  const known = useRef<Set<string> | null>(null);
  if (!known.current) known.current = new Set(rows.map((r) => r.id));
  const searching = useContext(SearchingChat) && !hidden;
  useEffect(() => {
    const el = scroll.current;
    if (searching) pinned.current = client.followTail = false;
    else if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 100) pinned.current = client.followTail = true;
  }, [searching, client]);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    getItemKey: (i) => rows[i]!.id,
    estimateSize: (i) => (rows[i]!.type === "item" ? 72 : 40),
    overscan: searching ? rows.length : 6,
  });
  const total = virtual.getTotalSize();
  // Earlier messages arrive by themselves as the reader nears the top, as in
  // every chat; the message being read holds still while they land.
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const paging = useTimelinePaging({
    scroller: scroll,
    store: client,
    anchors: "[data-anchor-id]",
    holdsPosition: () => !pinned.current,
    virtual: {
      list: ".bot-rows",
      start: (id) =>
        virtual.measurementsCache[
          rowsRef.current.findIndex((row) => row.id === id)
        ]?.start,
    },
  });
  useLayoutEffect(() => {
    if (pinned.current)
      scroll.current?.scrollTo({ top: scroll.current.scrollHeight });
  }, [rows, total, conversation.state, conversation.runId, inset]);
  // A composer that grows (an answer's quote, a long draft) keeps the last message in view.
  useEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) el.scrollTo({ top: el.scrollHeight });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // The person has seen what the Bot said: its row stops being unread. On a page of another
  // Computer, never from here (bot-remoto, REVISION 3): its read marks are the shell's alone, after
  // the page said what it drew (`chat.presented`, BotChatPage.tsx), through the shell's own gate.
  const said = conversation.preview?.at;
  useEffect(() => {
    if (inOtherWindow()) return;
    const mark = () => {
      const c = client.conversations.get().find((x) => x.id === conversation.id);
      if (!c?.preview || c.preview.at <= (c.readAt ?? 0)) return;
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      void client
        .request({ method: "conversation.read", conversationId: conversation.id })
        .catch(() => {});
    };
    mark();
    window.addEventListener("focus", mark);
    document.addEventListener("visibilitychange", mark);
    return () => {
      window.removeEventListener("focus", mark);
      document.removeEventListener("visibilitychange", mark);
    };
  }, [client, conversation.id, said]);
  const bot = conversation.bot!;
  const last = client.items.get(ids.at(-1) ?? "")?.get();
  // Your bubbles in the Bot's colour, Grok Bot's way: one-to-one chats only, never black, gray or a photo.
  const colors = botsSettingsStore(client);
  const colorOn = useCell(colors.state).botColor;
  // A page of another Computer reads none of that Computer's settings (its door refuses them): the bubbles keep the default, the Bot's colour.
  useEffect(() => void (inOtherWindow() ? undefined : colors.load()), [colors]);
  const hue = paletteHue(botShape(bot.shape), botColor(bot.color));
  const tint = colorOn && !conversation.group && !bot.photo ? BOT_BUBBLE[isLight() ? "light" : "dark"][hue] : undefined;
  // Coming back from a read-only exchange, the chat fades in where it was.
  const wasHidden = useRef(hidden);
  const reveal = wasHidden.current && !hidden;
  useEffect(() => {
    wasHidden.current = hidden;
  });
  return (
    <div
      className={`chat-scroll bot-scroll ${reveal ? "bot-reveal" : ""}`}
      ref={scroll}
      style={{
        ...(hidden ? { display: "none" } : {}),
        ...(tint ? { ["--bot-bubble-own" as string]: tint, ["--bot-bubble-own-text" as string]: isLight() ? "#ffffff" : "#f5f5f5" } : {}),
      }}
      aria-label={t("bots.transcript.chatAria")}
      tabIndex={0}
      onScroll={() => {
        const el = scroll.current!;
        const was = client.followTail;
        pinned.current = !searching && el.scrollHeight - el.scrollTop - el.clientHeight < 100;
        client.followTail = pinned.current;
        if (pinned.current && !was) onTailReturn?.();
        paging.onScroll();
      }}
      onWheel={(event) => paging.onWheel(event.deltaY)}
      onPointerDownCapture={(event) => {
        // A dragged scrollbar reports no wheel: stop holding the message.
        if (event.target === scroll.current) paging.release();
      }}
    >
      <div className="bot-messages" style={inset !== undefined ? { paddingBottom: 12 + Math.max(0, inset) } : undefined}>
        {before !== null && (
          <HistoryEdge
            loading={paging.loading === "older"}
            label={t("bots.transcript.loadingOlder")}
          />
        )}
        {!ids.length && !conversation.group && (
          <div className="bot-welcome">
            <BotMark look={lookOf(bot)} size={94} follow seed={conversation.id} />
            <h2>{bot.name || t("bots.newBot")}</h2>
            <p>{bot.label || t("bots.transcript.welcomePrompt")}</p>
          </div>
        )}
        {conversation.group && !before && <GroupHeader client={client} conversation={conversation} />}
        <div
          className="bot-rows"
          style={{ height: total, width: "100%", position: "relative" }}
        >
          {virtual.getVirtualItems().map((row) => {
            const data = rows[row.index]!;
            const arriving = !known.current!.has(data.id);
            if (arriving) known.current!.add(data.id);
            return (
              <div
                key={row.key}
                data-anchor-id={row.key}
                data-index={row.index}
                ref={virtual.measureElement}
                style={{
                  position: "absolute",
                  top: 0,
                  width: "100%",
                  transform: `translateY(${row.start}px)`,
                }}
              >
                <Row
                  row={data}
                  next={rows[row.index + 1]}
                  previous={rows[row.index - 1]}
                  client={client}
                  conversation={conversation}
                  arriving={arriving}
                  onOpen={onOpen}
                />
              </div>
            );
          })}
        </div>
        {conversation.group ? (
          <GroupIndicator client={client} conversation={conversation} />
        ) : (
          <BotIndicator client={client} conversation={conversation} activity={activity} />
        )}
        {!conversation.runId &&
          conversation.state === "completed" &&
          ids.length > 0 &&
          !last?.botMessage &&
          !rows.some(
            (r) => r.type === "item" && r.item.kind === "assistant" && r.item.runId === last?.runId,
          ) && (
            <p className="bot-hint" role="status">
              {t("bots.transcript.noFinalReply")}
            </p>
          )}
        {!conversation.runId &&
          ["interrupted", "failed"].includes(conversation.state) && (
            <p className="bot-hint" role="status">
              {conversation.state === "failed"
                ? t("bots.transcript.failed")
                : t("bots.transcript.interrupted")}{" "}
              {t("bots.transcript.resumeHint")}
            </p>
          )}
      </div>
    </div>
  );
}
