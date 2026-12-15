import { useLayoutEffect, useRef, type RefObject } from "react";
import type { Client } from "@cadrega/client";
import type { BotPulse, Conversation } from "@cadrega/contracts";
import { SideIcon } from "../sidebarIcons";
import { BotLive, BotMark } from "./BotMark";
import { avatarStateOf } from "./botState";
import type { RemoteBot } from "../mergedSidebar";
import { GroupAvatar } from "./GroupAvatar";
import { providerLabel, useCell } from "../ui";
import type { CxItem } from "../CxMenu";
import { chromeMotion, chromeState } from "../chromeMotion";
import { CC, hoverCards, toggleRowMenu } from "../SidebarCards";
import { previewText } from "./previewText";
import { orderedBots, unread } from "./botOrder";
import { botDelete, botRename } from "./BotDialogs";
import { t, useT } from "../i18n";

/* Pinning, as the reference recording has it (2026-09-22 00.38.41): the row leaves
   at once, what stays slides to its new place on an exponential ease-out, and the
   tile arrives once the rows have nearly settled. Unpinning runs it backwards: the
   tile fades where it stood and the row fades in, carried by its neighbours. */
const SLIDE = { duration: 350, easing: "cubic-bezier(0.16, 1, 0.3, 1)" };
const TILE_IN = { duration: 160, delay: 250, easing: "ease-out" };
const TILE_OUT = { duration: 110, easing: "ease-out" };
const ROW_IN = { duration: 150, easing: "ease-out" };
const MOTION_ID = "bot-pin";
/* A Bot that speaks moves up the list: measured on the 2026-09-23 03.06.20
   recording, every row slides to its place in 220 ms on an ease-out cubic. */
const REORDER = { duration: 220, easing: "cubic-bezier(0.33, 1, 0.68, 1)" };

type Box = { x: number; y: number; w: number; h: number };

export { orderedBots, unread };

/** The second line: what the Bot last said, as in the reference, without its
 *  Markdown; before that, its label. A group that has said nothing yet has only
 *  its name, on one line. */
export const botStatus = (c: Conversation, all: Conversation[] = []) => {
  const author = c.preview?.author && all.find((x) => x.id === c.preview!.author)?.bot?.name;
  return c.preview
    ? author
      ? `${author}: ${previewText(c.preview.text)}`
      : previewText(c.preview.text)
    : c.group
      ? ""
      : c.state === "approval"
        ? t("bots.status.waitingForYou")
        : c.bot!.label || providerLabel(c.provider);
};

export interface BotActions {
  client: Client;
  pinned: string[];
  onSelect: (id: string) => void;
  onTogglePin: (id: string) => void;
  onBotSettings: (id: string) => void;
}
/** A Bot's "⋯" and right click, as Grok Bot's (2026-10): Fissa, Segna come non
 *  letto; Rinomina; Copia ID conversazione; Elimina, which Settings › Deleted
 *  Bots can undo. Grok's sections and hiding have no Cadrega counterpart yet. */
export function botMenuItems(c: Conversation, a: BotActions): CxItem[] {
  const pinned = a.pinned.includes(c.id);
  const isUnread = !!c.preview && c.preview.at > (c.readAt ?? 0);
  const read = (unread: boolean) =>
    void a.client
      .request({ method: "conversation.read", conversationId: c.id, ...(unread ? { unread: true } : {}) })
      .then(() => a.client.refresh())
      .catch((e) => a.client.error.set(String(e)));
  return [
    { label: pinned ? t("bots.menu.unpin") : t("bots.menu.pin"), icon: "pin", onSelect: () => a.onTogglePin(c.id) },
    ...(c.preview
      ? [
          isUnread
            ? { label: t("bots.menu.markRead"), icon: "check", onSelect: () => read(false) }
            : { label: t("bots.menu.markUnread"), icon: "bell", onSelect: () => read(true) },
        ]
      : []),
    { kind: "separator" },
    { label: c.group ? t("bots.rename.chatTitle") : t("bots.rename.botTitle"), icon: "edit", onSelect: () => botRename.set(c.id) },
    { kind: "separator" },
    {
      label: t("bots.menu.copyConversationId"),
      icon: "copy",
      onSelect: () => void navigator.clipboard.writeText(c.id).catch((e) => a.client.error.set(String(e))),
    },
    { kind: "separator" },
    {
      label: t("common.delete"),
      icon: "trash",
      disabled: !!c.runId,
      tip: c.runId ? t("bots.menu.stopBeforeDelete") : undefined,
      tipPlace: "right",
      onSelect: () => botDelete.set(c.id),
    },
  ];
}

export function BotSidebar({
  client,
  conversations,
  selected,
  pinned,
  creating,
  onSelect,
  onNewBot,
  onTogglePin,
  onBotSettings,
  remote = NO_REMOTE,
  onRemote,
}: {
  client: Client;
  conversations: Conversation[];
  selected: string;
  /** Sidebar pins, newest first; the ones that are Bots become tiles. */
  pinned: string[];
  creating: boolean;
  onSelect: (id: string) => void;
  onNewBot: () => void;
  onTogglePin: (id: string) => void;
  onBotSettings: (id: string) => void;
  /**
   * The standalone one window (Windows and Linux): the paired Computers' Bots after this machine's
   * (mergedSidebar.ts `mergedBots`), each shown in this window on a click. Never pinned nor changed
   * here: this machine's arrangement names its own Bots only.
   */
  remote?: readonly RemoteBot[];
  onRemote?: (bot: RemoteBot) => void;
}) {
  const t = useT();
  // Out of sight while the Bots are in the rail or the sidebar is closed.
  const chrome = useCell(chromeState),
    hidden = chrome.mode === "rail" || chrome.collapsed;
  // A new pin joins the grid at its end, so the tiles already there keep their order.
  const { tiles, rows } = orderedBots(conversations, pinned),
    bots = [...tiles, ...rows];

  const root = useRef<HTMLElement>(null),
    boxes = useRef(new Map<HTMLElement, Box>()),
    armed = useRef<false | "pin" | "order">(false),
    order = useRef(rows.map((c) => c.id).join("|")),
    rowRefs = useRef(new Map<string, RefObject<HTMLDivElement | null>>());
  // One stable ref per row: like a pinned tile, a row's Bot looks at the pointer while it is on the row.
  const rowRef = (id: string) => {
    let ref = rowRefs.current.get(id);
    if (!ref) rowRefs.current.set(id, (ref = { current: null }));
    return ref;
  };
  // Rows change places when a Bot speaks: the same slide, on its own timing.
  const nextOrder = rows.map((c) => c.id).join("|");
  if (nextOrder !== order.current) {
    if (!armed.current) armed.current = "order";
    order.current = nextOrder;
  }
  const togglePin = (id: string) => {
    armed.current = "pin";
    onTogglePin(id);
  };

  useLayoutEffect(() => {
    const section = root.current;
    if (!section) return;
    // Whatever follows the section rides along when its height changes.
    const tracked = [
      ...section.querySelectorAll<HTMLElement>("[data-bot-flip]"),
    ];
    for (let el = section.nextElementSibling; el; el = el.nextElementSibling)
      tracked.push(el as HTMLElement);
    const animate = armed.current;
    armed.current = false;
    if (animate)
      for (const el of tracked)
        for (const a of el.getAnimations()) if (a.id === MOTION_ID) a.cancel();
    const origin = section.getBoundingClientRect();
    const measure = (el: HTMLElement): Box => {
      const r = el.getBoundingClientRect();
      return {
        x: r.left - origin.left,
        y: r.top - origin.top,
        w: r.width,
        h: r.height,
      };
    };
    const before = boxes.current,
      after = new Map(tracked.map((el) => [el, measure(el)]));
    boxes.current = after;
    if (
      !animate ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    )
      return;
    const run = (
      el: HTMLElement,
      frames: Keyframe[],
      options: KeyframeAnimationOptions,
    ) => {
      const a = el.animate(frames, { ...options, fill: "backwards" });
      a.id = MOTION_ID;
      return a;
    };
    const shift = (el: HTMLElement | null | undefined) => {
      const from = el && before.get(el),
        to = el && after.get(el);
      return from && to ? { dx: from.x - to.x, dy: from.y - to.y } : null;
    };
    for (const el of tracked) {
      const moved = shift(el);
      if (moved) {
        if (moved.dx || moved.dy)
          run(
            el,
            [
              { transform: `translate(${moved.dx}px, ${moved.dy}px)` },
              { transform: "none" },
            ],
            animate === "order" ? REORDER : SLIDE,
          );
      } else if (el.dataset.botFlip === "tile")
        run(
          el,
          [
            { opacity: 0, transform: "scale(0.85)" },
            { opacity: 1, transform: "none" },
          ],
          TILE_IN,
        );
      else if (el.dataset.botFlip === "row") {
        // A row coming back takes the path of the row beside it.
        const beside =
          shift(el.previousElementSibling as HTMLElement | null) ??
          shift(el.nextElementSibling as HTMLElement | null);
        if (beside?.dy)
          run(
            el,
            [
              { transform: `translateY(${beside.dy}px)` },
              { transform: "none" },
            ],
            SLIDE,
          );
        const fade = el.animate([{ opacity: 0 }, { opacity: 1 }], ROW_IN);
        fade.id = MOTION_ID;
      }
    }
    // A tile that left fades out where it stood.
    for (const [el, box] of before) {
      if (el.isConnected || el.dataset.botFlip !== "tile") continue;
      const ghost = el.cloneNode(true) as HTMLElement;
      ghost.removeAttribute("data-bot-flip");
      ghost.setAttribute("aria-hidden", "true");
      ghost.inert = true;
      Object.assign(ghost.style, {
        position: "absolute",
        left: `${box.x}px`,
        top: `${box.y}px`,
        width: `${box.w}px`,
        height: `${box.h}px`,
        margin: "0",
        pointerEvents: "none",
      });
      section.append(ghost);
      const done = () => ghost.remove();
      const a = ghost.animate(
        [
          { opacity: 1, transform: "none" },
          { opacity: 0, transform: "scale(0.85)" },
        ],
        { ...TILE_OUT, fill: "forwards" },
      );
      a.onfinish = done;
      a.oncancel = done;
    }
  });

  const actions: BotActions = { client, pinned, onSelect, onTogglePin: togglePin, onBotSettings };
  const openMenu = (event: React.MouseEvent<HTMLElement>, c: Conversation) => {
    event.preventDefault();
    toggleRowMenu({
      anchor: event.currentTarget,
      items: botMenuItems(c, actions),
      label: t("bots.menu.actionsLabel"),
      point: { x: event.clientX, y: event.clientY },
    });
  };

  return (
    <section className="sb-bots" aria-label={t("bots.sectionTitle")} ref={root}>
      <div className="sb-section-header">
        <div className="sb-section-label">
          <span>{t("bots.sectionTitle")}</span>
        </div>
        <div className="cc-hdr-tools">
          <button
            type="button"
            className="sb-icon-button cc-move-left"
            aria-label={t("bots.sidebar.moveLeft")}
            data-tip={t("bots.sidebar.moveLeft")}
            data-tip-style="cc"
            onClick={() => chromeMotion.setMode("rail")}
          >
            {CC.left}
          </button>
          <button
            type="button"
            className="sb-icon-button"
            aria-label={t("bots.newBot")}
            data-tip={t("bots.newBot")}
            data-tip-style="cc"
            disabled={creating}
            onClick={onNewBot}
          >
            <SideIcon name="plus" size={18} />
          </button>
        </div>
      </div>
      {tiles.length > 0 && (
        <div className="sb-bot-grid" role="group" aria-label={t("bots.sidebar.pinnedGroup")}>
          {tiles.map((c) => (
            <PinnedTile
              key={c.id}
              client={client}
              conversation={c}
              conversations={conversations}
              active={selected === c.id}
              unread={unread(c, selected)}
              paused={hidden}
              onSelect={onSelect}
              onMenu={openMenu}
            />
          ))}
        </div>
      )}
      <div className="sb-list">
        {rows.map((c) => (
          <div
            key={c.id}
            ref={rowRef(c.id)}
            className="sb-thread-row sb-bot-row"
            data-bot-flip="row"
            onContextMenu={(e) => openMenu(e, c)}
            onMouseEnter={(e) => hoverCards.enter({ kind: "bot", id: c.id, anchor: e.currentTarget, place: "side" })}
            onMouseLeave={(e) => hoverCards.leave(e.relatedTarget)}
          >
            <button
              type="button"
              className={`sb-row sb-bot ${selected === c.id ? "is-active" : ""}`}
              aria-current={selected === c.id ? "page" : undefined}
              onClick={() => onSelect(c.id)}
            >
              <span className="sb-bot-avatar" data-bot-avatar={c.id}>
                {c.group ? (
                  <span className="sb-bot-group"><GroupAvatar conversations={conversations} members={c.group.members} size={36} /></span>
                ) : (
                  <BotLive client={client} conversation={c} paused={hidden} size={36} hover={rowRef(c.id)} />
                )}
                {c.runId && (
                  <span className="sb-bot-live" aria-label={t("bots.status.working")} />
                )}
              </span>
              <span className="sb-bot-text">
                <span>{c.bot!.name || c.title}</span>
                {botStatus(c, conversations) && <small>{botStatus(c, conversations)}</small>}
              </span>
              {unread(c, selected) && (
                <span className="sb-bot-unread" aria-label={t("bots.status.unread")} />
              )}
            </button>
            <div className="sb-trailing">
              <div className="sb-hover-actions">
                <button
                  type="button"
                  className="sb-icon-button cc-row-more"
                  aria-label={t("bots.reactions.moreTitle")}
                  aria-haspopup="menu"
                  data-tip={t("bots.reactions.moreTitle")}
                  data-tip-style="cc"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleRowMenu({ anchor: e.currentTarget, items: botMenuItems(c, actions), label: t("bots.menu.actionsLabel") });
                  }}
                >
                  {CC.dots}
                </button>
                <button
                  type="button"
                  className="sb-icon-button"
                  aria-label={t("bots.sidebar.pinBotAria")}
                  data-tip={t("bots.menu.pin")}
                  data-tip-style="cc"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => togglePin(c.id)}
                >
                  <SideIcon name="pin" size={17} />
                </button>
              </div>
            </div>
          </div>
        ))}
        {remote.map((bot) => (
          <RemoteBotRow key={bot.text} bot={bot} paused={hidden} onOpen={onRemote} />
        ))}
        {!bots.length && !remote.length && (
          <div className="sb-thread-row sb-bot-row">
            <button
              type="button"
              className="sb-row sb-bot bot-create-empty"
              disabled={creating}
              onClick={onNewBot}
            >
              <span className="sb-bot-avatar bot-create-empty-icon" aria-hidden="true">
                <BotEmptyIcon />
              </span>
              <span className="sb-bot-text">
                <span>{t("bots.sidebar.createFirst")}</span>
              </span>
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

const NO_REMOTE: readonly RemoteBot[] = [];

/** Stylized Bot Cubo wireframe shown when the user has no Bots yet (matches apps/shell/assets/inline/bot-empty.svg). */
function BotEmptyIcon() {
  return (
    <svg viewBox="0 0 36 36" width={36} height={36} fill="none" aria-hidden="true">
      <path d="M4.58 7.63A3.39 3.39 0 0 0 2.15 11.64L5.83 28.41A3.39 3.39 0 0 0 8.03 30.89L13.22 32.67A3.39 3.39 0 0 0 15.19 32.73L31.42 28.37A3.39 3.39 0 0 0 33.85 24.36L30.17 7.59A3.39 3.39 0 0 0 27.97 5.11L22.78 3.33A3.39 3.39 0 0 0 20.81 3.27Z" fill="currentColor" fillOpacity="0.09" />
      <path d="M9.0 11.49L3.15 9.45A3.39 3.39 0 0 1 4.58 7.63L20.81 3.27A3.39 3.39 0 0 1 22.78 3.33L27.97 5.11A3.39 3.39 0 0 1 29.45 6.0Z" fill="currentColor" fillOpacity="0.12" />
      <path d="M9.0 11.49L3.15 9.45A3.39 3.39 0 0 0 2.15 11.64L5.83 28.41A3.39 3.39 0 0 0 8.03 30.89L13.22 32.67A3.39 3.39 0 0 0 13.65 32.7Z" fill="currentColor" fillOpacity="0.05" />
      <path d="M3.15 9.45L9.0 11.49L29.45 6.0M9.0 11.49L13.65 32.7" stroke="currentColor" strokeOpacity="0.28" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4.58 7.63A3.39 3.39 0 0 0 2.15 11.64L5.83 28.41A3.39 3.39 0 0 0 8.03 30.89L13.22 32.67A3.39 3.39 0 0 0 15.19 32.73L31.42 28.37A3.39 3.39 0 0 0 33.85 24.36L30.17 7.59A3.39 3.39 0 0 0 27.97 5.11L22.78 3.33A3.39 3.39 0 0 0 20.81 3.27Z" stroke="currentColor" strokeOpacity="0.58" strokeWidth="1.35" strokeLinejoin="round" />
      <g transform="matrix(11.265 -3.025 -2.553 -11.652 21.606 19.234)" fill="currentColor" fillOpacity="0.76">
        <rect x="-0.518" y="-0.193" width="0.365" height="0.527" rx="0.075" />
        <rect x="0.154" y="-0.193" width="0.365" height="0.527" rx="0.075" />
      </g>
    </svg>
  );
}

/**
 * A Bot of a paired Computer (the one window): its face as its Computer draws it (shape and colour;
 * a photo is not shown from afar), live while it works, what waits for the person, and its
 * Computer's name under its own. Muted, and no button, while its Computer cannot be shown.
 */
function RemoteBotRow({ bot, paused, onOpen }: { bot: RemoteBot; paused: boolean; onOpen?: (bot: RemoteBot) => void }) {
  const t = useT();
  const state = avatarStateOf({ state: bot.state, runId: bot.runId } as Conversation, bot.pulse as BotPulse | undefined);
  const line = bot.waiting ? t("bots.status.waitingForYou") : bot.line;
  return (
    <div className={`sb-thread-row sb-bot-row sb-remote-bot ${bot.readable ? "" : "is-muted"}`} data-remote-bot={bot.text}>
      <button
        type="button"
        className={`sb-row sb-bot ${bot.active ? "is-active" : ""}`}
        aria-current={bot.active ? "page" : undefined}
        aria-disabled={bot.readable ? undefined : true}
        title={`${bot.name} · ${bot.computer}`}
        onClick={() => bot.readable && onOpen?.(bot)}
      >
        <span className="sb-bot-avatar">
          <BotMark look={{ shape: bot.shape ?? "", color: bot.color ?? "" }} size={36} state={state} paused={paused} seed={bot.text} />
          {bot.running && <span className="sb-bot-live" aria-label={t("bots.status.working")} />}
        </span>
        <span className="sb-bot-text">
          <span>{bot.name}</span>
          <small>
            <span className="sb-computer-chip">{bot.computer}</span>
            {line && ` ${line}`}
          </small>
        </span>
        {(bot.unread || bot.waiting) && <span className={`sb-bot-unread ${bot.waiting ? "is-waiting" : ""}`} aria-label={bot.waiting ? t("bots.status.waitingForYou") : t("bots.status.unread")} />}
      </button>
    </div>
  );
}

/**
 * A pinned Bot (Grok Bot's tile): its 60 px face over its name. While the
 * pointer is on the tile the Bot turns to look at it; the card beside it
 * shows what it last said.
 */
function PinnedTile({
  client,
  conversation: c,
  conversations,
  active,
  unread: isUnread,
  paused,
  onSelect,
  onMenu,
}: {
  client: Client;
  conversation: Conversation;
  conversations: Conversation[];
  active: boolean;
  unread: boolean;
  paused: boolean;
  onSelect: (id: string) => void;
  onMenu: (event: React.MouseEvent<HTMLElement>, c: Conversation) => void;
}) {
  const t = useT();
  const tile = useRef<HTMLButtonElement>(null);
  return (
    <button
      ref={tile}
      type="button"
      data-bot-flip="tile"
      className={`sb-bot-tile ${active ? "is-active" : ""}`}
      aria-current={active ? "page" : undefined}
      aria-label={c.bot!.name || c.title}
      onClick={() => onSelect(c.id)}
      onContextMenu={(e) => onMenu(e, c)}
      onMouseEnter={(e) => hoverCards.enter({ kind: "bot", id: c.id, anchor: e.currentTarget, place: "tile" }, 250)}
      onMouseLeave={(e) => hoverCards.leave(e.relatedTarget)}
      onPointerDown={() => hoverCards.remove()}
    >
      <span className="sb-bot-tile-avatar" data-bot-avatar={c.id}>
        {c.group ? (
          <GroupAvatar conversations={conversations} members={c.group.members} size={60} />
        ) : (
          <BotLive client={client} conversation={c} paused={paused} size={60} hover={tile} />
        )}
        {c.runId && <span className="sb-bot-live" aria-label={t("bots.status.working")} />}
      </span>
      {isUnread && <span className="sb-bot-unread" aria-label={t("bots.status.unread")} />}
      <span className="sb-bot-tile-name">{c.bot!.name || c.title}</span>
    </button>
  );
}
