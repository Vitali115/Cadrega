import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Cell, type Client } from "@cadrega/client";
import type { Conversation, Item, Reaction, ReplyRef } from "@cadrega/contracts";
import emojiItUrl from "emojibase-data/it/compact.json?url";
import emojiEnUrl from "emojibase-data/en/compact.json?url";
import { Icon, useConversationsIn } from "../ui";
import { inOtherWindow } from "../inWindow";
import { armAnchor, armControl, armedFor } from "../surfaces/arming";
import { t, useLocale, useT, type ActiveLocale } from "../i18n";

/**
 * Reactions and answers on the messages of a Bot chat (reference recording
 * 2026-09-26 01.30.00 and its photos): three actions beside a bubble on hover,
 * a bar of six emoji under them, the whole set behind the last button.
 */
export const QUICK_REACTIONS = ["👍", "👎", "❤️", "😂", "🎉", "😮"];

/** The message the person is answering, per window: the composer shows it and sends it. */
export type PendingReply = { conversationId: string; ref: ReplyRef };
const replies = new WeakMap<Client, Cell<PendingReply | null>>();
export function botReply(client: Client) {
  let cell = replies.get(client);
  if (!cell) replies.set(client, (cell = new Cell<PendingReply | null>(null)));
  return cell;
}

/**
 * bot-remoto (REVISION 1 of rule 4): on a paired Computer's Bot chat the timeline and the composer are
 * two pages of that Computer, each with its own client. «Rispondi» on a bubble of the timeline page is
 * handed to the composer page on this channel (pages of one Computer's helper share their origin, as
 * the panel's suggestions reach it on FILL_CHANNEL); the composer page shows the quote and sends it.
 * This Mac's pages keep the reply in their own page, as before.
 */
export const REPLY_CHANNEL = "cadrega-surface-replies";

/** The reply the person asked, in this page and, on another Computer's page, for its composer page. */
export function askReply(client: Client, pending: PendingReply) {
  botReply(client).set(pending);
  if (!inOtherWindow() || typeof BroadcastChannel !== "function") return;
  const channel = new BroadcastChannel(REPLY_CHANNEL);
  channel.postMessage(pending);
  channel.close();
}

const isPendingReply = (value: unknown): value is PendingReply => {
  const v = value as { conversationId?: unknown; ref?: { itemId?: unknown; text?: unknown; author?: unknown } } | null;
  return !!v && typeof v.conversationId === "string" && !!v.ref && typeof v.ref.itemId === "string" && typeof v.ref.text === "string" && typeof v.ref.author === "string";
};

/** The composer page of another Computer: the replies its timeline page hands over. */
export function useHandedReplies(client: Client) {
  useEffect(() => {
    if (!inOtherWindow() || typeof BroadcastChannel !== "function") return;
    const channel = new BroadcastChannel(REPLY_CHANNEL);
    channel.onmessage = (event: MessageEvent<unknown>) => {
      if (isPendingReply(event.data)) botReply(client).set({ conversationId: event.data.conversationId, ref: { itemId: event.data.ref.itemId, text: event.data.ref.text, author: event.data.ref.author } });
    };
    return () => channel.close();
  }, [client]);
}

/** Who wrote a message of this chat: the person, or the Bot or chat whose words it is. */
export function authorOf(conversation: Conversation, item: Item) {
  const m = item.botMessage;
  if (m) return m.author ?? (m.direction === "out" ? conversation.id : m.peers[0]!);
  return item.kind === "user" ? "person" : conversation.id;
}

const excerpt = (text: string, max = 280) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

export async function toggleReaction(client: Client, item: Item, emoji: string) {
  const on = !(item.reactions ?? []).some((r) => r.by === "person" && r.emoji === emoji);
  try {
    await client.request({ method: "item.react", conversationId: item.conversationId, itemId: item.id, emoji, on });
  } catch (error) {
    client.error.set(String(error));
  }
}

/** Reactions grouped by emoji, in the order they first arrived. */
function grouped(reactions: Reaction[]) {
  const map = new Map<string, Reaction[]>();
  for (const r of reactions) map.set(r.emoji, [...(map.get(r.emoji) ?? []), r]);
  return [...map].map(([emoji, all]) => ({ emoji, all, mine: all.some((r) => r.by === "person") }));
}

/** The emoji under a bubble, overlapping its foot: the person's blue, the others' dark. */
export function Reactions({ client, item }: { client: Client; item: Item }) {
  const t = useT();
  // Only who reacted: another chat's change draws nothing under the bubble.
  const conversations = useConversationsIn(client, item.reactions?.map((r) => r.by) ?? []);
  const name = (by: string) => (by === "person" ? t("bots.reactions.you") : conversations.find((c) => c.id === by)?.bot?.name || t("bots.fallbackBot"));
  if (!item.reactions?.length) return null;
  // A reaction is sent to the Bot's Computer: on another Computer's page, a press on what has been still for a moment (arming.ts).
  return (
    <div className="bot-reactions" {...armAnchor(`reactions:${item.id}`)}>
      {grouped(item.reactions).map((g) => (
        <button
          type="button"
          key={g.emoji}
          className={`bot-reaction ${g.mine ? "is-mine" : ""}`}
          title={`${g.all.map((r) => name(r.by)).join(", ")} ${g.emoji}`}
          aria-label={t(g.mine ? "bots.reactions.removeAria" : "bots.reactions.addAria", { emoji: g.emoji, names: g.all.map((r) => name(r.by)).join(", ") })}
          aria-pressed={g.mine}
          {...armControl}
          onClick={() => void toggleReaction(client, item, g.emoji)}
        >
          <span className="bot-reaction-emoji">{g.emoji}</span>
          {g.all.length > 1 && <span className="bot-reaction-count">{g.all.length}</span>}
        </button>
      ))}
    </div>
  );
}

/** Above a bubble, the message it answers; a click brings that one into view. */
export function ReplyQuote({ reply }: { reply: ReplyRef }) {
  return (
    <button
      type="button"
      className="bot-reply-quote"
      title={reply.text}
      onClick={(e) => {
        const target = e.currentTarget.closest(".chat-scroll")?.querySelector<HTMLElement>(`[data-message-id="${reply.itemId}"]`);
        if (!target) return;
        target.scrollIntoView({ block: "center", behavior: "smooth" });
        target.classList.remove("is-found");
        void target.offsetWidth;
        target.classList.add("is-found");
      }}
    >
      <Icon name="replied" />
      <span>{reply.text}</span>
    </button>
  );
}

/** Beside a bubble on hover: react, answer, more. `readOnly` keeps only "more". */
export function MessageActions({
  client,
  conversation,
  item,
  readOnly = false,
}: {
  client: Client;
  conversation?: Conversation;
  item: Item;
  readOnly?: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState<null | "bar" | "picker" | "more">(null);
  const row = useRef<HTMLDivElement>(null);
  const close = () => setOpen(null);
  const react = (emoji: string) => {
    void toggleReaction(client, item, emoji);
    close();
  };
  return (
    <div className={`bot-actions ${open ? "is-open" : ""}`} ref={row}>
      {!readOnly && (
        <button
          type="button"
          className="bot-action"
          aria-label={t("bots.reactions.addReactionAria")}
          title={t("bots.reactions.reactionTitle")}
          aria-expanded={open === "bar" || open === "picker"}
          onClick={() => setOpen((o) => (o === "bar" || o === "picker" ? null : "bar"))}
        >
          <Icon name="smile" />
        </button>
      )}
      {!readOnly && conversation && (
        <button
          type="button"
          className="bot-action"
          aria-label={t("bots.reactions.replyAria")}
          title={t("bots.reactions.replyTitle")}
          onClick={() => {
            askReply(client, {
              conversationId: conversation.id,
              ref: { itemId: item.id, text: excerpt(item.text || item.attachments?.[0]?.name || ""), author: authorOf(conversation, item) },
            });
            close();
          }}
        >
          <Icon name="reply" />
        </button>
      )}
      <button
        type="button"
        className="bot-action"
        aria-label={t("bots.reactions.moreActionsAria")}
        title={t("bots.reactions.moreTitle")}
        aria-expanded={open === "more"}
        onClick={() => setOpen((o) => (o === "more" ? null : "more"))}
      >
        <Icon name="more" />
      </button>
      {open === "bar" && row.current && (
        <Floating anchor={row.current} onClose={close} gap={9} offset={-6} className="bot-quick" label={t("bots.reactions.quickLabel")} arm={`react:${item.id}`}>
          {QUICK_REACTIONS.map((emoji) => (
            <button
              type="button"
              key={emoji}
              className={`bot-quick-emoji ${(item.reactions ?? []).some((r) => r.by === "person" && r.emoji === emoji) ? "is-mine" : ""}`}
              aria-label={emoji}
              {...armControl}
              onClick={() => react(emoji)}
            >
              {emoji}
            </button>
          ))}
          <button type="button" className="bot-quick-more" aria-label={t("bots.reactions.allEmojiAria")} onClick={() => setOpen("picker")}>
            <Icon name="smilePlus" />
          </button>
        </Floating>
      )}
      {open === "picker" && row.current && (
        <Floating anchor={row.current} onClose={close} gap={9} offset={-6} className="bot-picker" label={t("bots.reactions.emojiLabel")}>
          <EmojiPicker subject={`emoji:${item.id}`} mine={(item.reactions ?? []).filter((r) => r.by === "person").map((r) => r.emoji)} onPick={react} />
        </Floating>
      )}
      {open === "more" && row.current && (
        <Floating anchor={row.current} onClose={close} gap={6} offset={-6} className="bot-more-menu" label={t("bots.reactions.messageActionsLabel")}>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              void navigator.clipboard.writeText(item.text).catch((e) => client.error.set(String(e)));
              close();
            }}
          >
            <Icon name="copy" />
            <span className="menu-label">{t("bots.reactions.copyText")}</span>
          </button>
        </Floating>
      )}
    </div>
  );
}

/**
 * A panel under an anchor, or over it when the window has no room below;
 * outside the chat's scroll so nothing clips it. Escape or a click elsewhere
 * closes it.
 */
function Floating({
  anchor,
  onClose,
  children,
  className,
  label,
  gap,
  offset,
  arm,
}: {
  anchor: HTMLElement;
  onClose: () => void;
  children: ReactNode;
  className: string;
  label: string;
  gap: number;
  offset: number;
  /** The panel as an anchor of the presses inside it (arming.ts), with this subject. */
  arm?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  // Fixed from the start, so the first measure is the panel's own width.
  const [style, setStyle] = useState<CSSProperties>({ position: "fixed", left: 0, top: 0, visibility: "hidden" });
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const place = () => {
      if (!anchor.isConnected || !panel.current) return close.current();
      const a = anchor.getBoundingClientRect(),
        p = panel.current.getBoundingClientRect();
      const below = a.bottom + gap + p.height <= innerHeight - 8;
      setStyle({
        position: "fixed",
        left: Math.max(8, Math.min(a.left + offset, innerWidth - p.width - 8)),
        top: below ? a.bottom + gap : Math.max(8, a.top - gap - p.height),
      });
    };
    place();
    const scroller = anchor.closest(".chat-scroll");
    scroller?.addEventListener("scroll", place, { passive: true });
    addEventListener("resize", place);
    const away = (e: PointerEvent) => {
      if (!panel.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) close.current();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close.current();
      }
    };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", key, true);
    return () => {
      scroller?.removeEventListener("scroll", place);
      removeEventListener("resize", place);
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("keydown", key, true);
    };
  }, [anchor, gap, offset]);
  return createPortal(
    <div ref={panel} className={`bot-floating ${className}`} style={style} role="dialog" aria-label={label} {...(arm ? armAnchor(arm) : {})}>
      {children}
    </div>,
    document.body,
  );
}

type Emoji = { unicode: string; label: string; group?: number; order?: number; tags?: string[] };
/** CLDR group names, keyed by group id. */
const GROUP_KEYS = [
  "bots.emoji.group.0",
  "bots.emoji.group.1",
  "bots.emoji.group.2",
  "bots.emoji.group.3",
  "bots.emoji.group.4",
  "bots.emoji.group.5",
  "bots.emoji.group.6",
  "bots.emoji.group.7",
  "bots.emoji.group.8",
  "bots.emoji.group.9",
] as const;
const emojiData = new Map<ActiveLocale, Promise<Emoji[]>>();
/** Unicode's emoji with localized names and keywords (emojibase-data), read the first time the set opens. */
function loadEmoji(locale: ActiveLocale) {
  let pending = emojiData.get(locale);
  if (!pending) {
    const url = locale === "en" ? emojiEnUrl : emojiItUrl;
    pending = fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(t("bots.emoji.unavailable", { status: r.status }));
        return r.json() as Promise<Emoji[]>;
      })
      .then((all) =>
        all.filter((e) => e.group !== undefined && e.group !== 2).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
      )
      .catch((error) => {
        emojiData.delete(locale);
        throw error;
      });
    emojiData.set(locale, pending);
  }
  return pending;
}
const fold = (text: string) =>
  text
    .toLocaleLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");

/** Every emoji by group, with a search over their localized names and keywords. */
function EmojiPicker({ subject, mine, onPick }: { subject: string; mine: string[]; onPick: (emoji: string) => void }) {
  const t = useT();
  const locale = useLocale();
  const [all, setAll] = useState<Emoji[] | null>(null),
    [error, setError] = useState(""),
    [query, setQuery] = useState(""),
    [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null),
    grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    input.current?.focus();
    let live = true;
    loadEmoji(locale).then(
      (data) => live && setAll(data),
      (e) => live && setError(String(e instanceof Error ? e.message : e)),
    );
    return () => {
      live = false;
    };
  }, [locale]);
  const found = useMemo(() => {
    if (!all) return [];
    const words = fold(query.trim()).split(/\s+/).filter(Boolean);
    if (!words.length) return all;
    return all.filter((e) => {
      const hay = fold(`${e.label} ${(e.tags ?? []).join(" ")}`);
      return words.every((w) => hay.includes(w));
    });
  }, [all, query]);
  useEffect(() => setActive(0), [query]);
  const sections = useMemo(() => {
    if (query.trim()) return [{ title: found.length ? t("bots.emoji.results") : t("bots.emoji.none"), items: found }];
    const by = new Map<number, Emoji[]>();
    for (const e of found) by.set(e.group!, [...(by.get(e.group!) ?? []), e]);
    return [...by].map(([g, items]) => ({ title: GROUP_KEYS[g] ? t(GROUP_KEYS[g]!) : t("bots.emoji.group.other"), items }));
  }, [found, query, t]);
  const flat = useMemo(() => sections.flatMap((s) => s.items), [sections]);
  const move = (delta: number) => {
    const next = Math.max(0, Math.min(flat.length - 1, active + delta));
    setActive(next);
    grid.current?.querySelector(`[data-index="${next}"]`)?.scrollIntoView({ block: "nearest" });
  };
  let index = 0;
  return (
    <div className="bot-picker-body">
      <label className="bot-picker-search">
        <Icon name="search" />
        <input
          ref={input}
          value={query}
          placeholder={t("bots.emoji.search")}
          aria-label={t("bots.emoji.search")}
          spellCheck={false}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight") move(1);
            else if (e.key === "ArrowLeft") move(-1);
            else if (e.key === "ArrowDown") move(8);
            else if (e.key === "ArrowUp") move(-8);
            else if (e.key === "Enter" && flat[active]) {
              // Enter picks as a press on the emoji would: on another Computer's page only once the list is still.
              if (armedFor(grid.current?.querySelector(`[data-index="${active}"]`) ?? null)) onPick(flat[active]!.unicode);
            }
            else return;
            e.preventDefault();
          }}
        />
      </label>
      <div className="bot-picker-grid" ref={grid} role="listbox" aria-label={t("bots.reactions.emojiLabel")} {...armAnchor(`${subject}:${query}`)}>
        {!all && <p className="bot-picker-note">{error || t("common.loading")}</p>}
        {all &&
          sections.map((section) => (
            <section key={section.title} className="bot-picker-section">
              <h3>{section.title}</h3>
              <div className="bot-picker-cells">
                {section.items.map((e) => {
                  const i = index++;
                  return (
                    <button
                      type="button"
                      key={e.unicode}
                      data-index={i}
                      role="option"
                      aria-selected={i === active}
                      className={`bot-picker-emoji ${i === active ? "is-active" : ""} ${mine.includes(e.unicode) ? "is-mine" : ""}`}
                      title={e.label}
                      onMouseEnter={() => setActive(i)}
                      {...armControl}
                      onClick={() => onPick(e.unicode)}
                    >
                      {e.unicode}
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
      </div>
    </div>
  );
}
