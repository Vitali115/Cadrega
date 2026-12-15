import { useT } from "./i18n";
import { cardGlyphs } from "./inlineIcons";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Cell, type Client } from "@cadrega/client";
import { currentPullRequest, type Conversation } from "@cadrega/contracts";
import { basename, useCell } from "./ui";
import { SideIcon } from "./sidebarIcons";
import { sidebarStore } from "./sidebarState";
import { GroupAvatar } from "./bots/GroupAvatar";
import { BotLive } from "./bots/BotMark";
import { botStatus } from "./bots/BotSidebar";
import { chromeMoving } from "./chromeMotion";
import { CxMenu, type CxItem } from "./CxMenu";
import { homePath, relativeTime } from "./Sidebar";
import { openOnGitHub, PullRequestGlyph } from "./pullRequests";

function cardGlyph(name: keyof typeof cardGlyphs, size?: number, className?: string) {
  return (
    <svg
      className={className}
      data-icon={name}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: cardGlyphs[name] }}
    />
  );
}

export const CC = {
  laptop: cardGlyph("laptop"),
  chat: cardGlyph("chat"),
  archive: cardGlyph("archive", 17),
  dots: cardGlyph("dots", 17),
  left: cardGlyph("left", 17),
  right: cardGlyph("right", undefined, "cc-glyph"),
  plus: cardGlyph("plus", undefined, "cc-glyph"),
  railDots: cardGlyph("railDots", undefined, "cc-glyph"),
  compose: cardGlyph("compose"),
};

/** A Bot's face at any size (Grok Bot's rows: 36): its 3D avatar showing what it
 *  does, or a group's faces in their square. */
export function BotFace({ client, conversation, conversations, size = 36, paused = false }: { client: Client; conversation: Conversation; conversations: Conversation[]; size?: number; paused?: boolean }) {
  return conversation.group ? (
    <span className="sb-bot-group">
      <GroupAvatar conversations={conversations} members={conversation.group.members} size={size} />
    </span>
  ) : (
    <BotLive client={client} conversation={conversation} size={size} paused={paused} />
  );
}

export type CardRequest =
  | { kind: "thread"; id: string; anchor: HTMLElement }
  | { kind: "project"; cwd: string; anchor: HTMLElement }
  | { kind: "bot"; id: string; anchor: HTMLElement; place: "side" | "rail" | "tile" };

/**
 * The board's timing: a card waits 350 ms on a row (300 in the rail, like
 * Cadrega's tips), then follows the pointer from row to row at once while one is
 * up or has just gone (400 ms). Leaving the row hides it after 140 ms, unless the
 * pointer went onto the card, which a project's card keeps open.
 */
class HoverCards {
  readonly current = new Cell<CardRequest | null>(null);
  element: HTMLElement | null = null;
  /** A row's menu is open: no cards meanwhile. */
  blocked = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private hideTimer: ReturnType<typeof setTimeout> | undefined;
  private until = 0;
  enter(request: CardRequest, delay = 350) {
    if (this.blocked || chromeMoving.get()) return;
    const shown = this.current.get();
    clearTimeout(this.hideTimer);
    if (shown?.anchor === request.anchor) return;
    clearTimeout(this.timer);
    const quick = !!shown || performance.now() < this.until;
    this.timer = setTimeout(() => {
      if (this.blocked || chromeMoving.get() || !request.anchor.isConnected) return;
      this.current.set(request);
    }, quick ? 0 : delay);
  }
  leave(related?: EventTarget | null) {
    clearTimeout(this.timer);
    if (this.current.get() && related instanceof Node && this.element?.contains(related)) return;
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => this.remove(), 140);
  }
  keep() {
    clearTimeout(this.hideTimer);
  }
  remove() {
    clearTimeout(this.timer);
    clearTimeout(this.hideTimer);
    if (this.current.get()) {
      this.current.set(null);
      this.until = performance.now() + 400;
    }
  }
}
export const hoverCards = new HoverCards();
chromeMoving.subscribe(() => {
  if (chromeMoving.get()) hoverCards.remove();
});

/** Placed as the board places it: beside the rail's square or a pinned tile
 *  (Grok Bot's, 2026-10-24), centred on it, or 7 px over the sidebar's edge with
 *  its top on the row's; kept 8 px inside. */
function Placed({ request, className, interactive = false, children }: { request: CardRequest; className: string; interactive?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const h = el.offsetHeight,
      r = request.anchor.getBoundingClientRect();
    let left: number, top: number;
    if (request.kind === "bot" && request.place !== "side") {
      left = r.right + 8.5;
      top = r.top + r.height / 2 - h / 2;
    } else {
      left = (document.querySelector(".cc-card")?.getBoundingClientRect().right ?? r.right) - 7;
      top = r.top;
    }
    setAt({ left: Math.round(left), top: Math.round(Math.max(8, Math.min(innerHeight - h - 8, top))) });
  }, [request]);
  useEffect(() => {
    hoverCards.element = ref.current;
    return () => {
      if (hoverCards.element === ref.current) hoverCards.element = null;
    };
  });
  return createPortal(
    <div
      ref={ref}
      className={className}
      role="tooltip"
      style={{ ...(at ?? { left: -9999, top: -9999, visibility: "hidden" as const }), pointerEvents: interactive ? undefined : "none" }}
      onPointerEnter={interactive ? () => hoverCards.keep() : undefined}
      onPointerLeave={interactive ? (e) => hoverCards.leave(e.relatedTarget) : undefined}
    >
      {children}
    </div>,
    document.body,
  );
}

export function HoverCardLayer({ client, conversations }: { client: Client; conversations: Conversation[] }) {
  const t = useT();
  const request = useCell(hoverCards.current);
  const store = sidebarStore(client),
    arrangement = useCell(store.state),
    pullRequests = useCell(client.pullRequests);
  useEffect(() => () => hoverCards.remove(), []);
  if (!request) return null;
  if (request.kind === "thread") {
    const c = conversations.find((c) => c.id === request.id);
    if (!c) return null;
    const pr = currentPullRequest(pullRequests[c.id])?.pullRequest;
    return (
      // With a pull request the card holds a link, so the pointer may go onto it.
      <Placed key={c.id} request={request} className="cc-hc" interactive={!!pr}>
        <div className="cc-hc-row is-title">
          <span className="cc-hc-text cc-hc-title">{c.title}</span>
          <span className="cc-hc-env" title={t("sidebar.sidebarCards.local")}>
            {CC.laptop}
          </span>
          <span className="cc-hc-time">{relativeTime(c.updatedAt)}</span>
        </div>
        <div className="cc-hc-row">
          <span className="cc-hc-ico">
            <SideIcon name="folderOpen" size={17} />
          </span>
          {/* As Codex's card says «Chat» for its chats without a project. */}
          <span className="cc-hc-text" title={c.projectless ? c.cwd : undefined}>{c.projectless ? "Recents" : basename(c.cwd)}</span>
        </div>
        {pr && (
          <button
            type="button"
            className="cc-hc-row cc-hc-act cc-hc-pr"
            title={pr.url}
            onClick={() => {
              hoverCards.remove();
              openOnGitHub(client, pr.url);
            }}
          >
            <span className="cc-hc-ico">
              <PullRequestGlyph pr={pr} />
            </span>
            <span className="cc-hc-text">{pr.title || `PR #${pr.number}`}</span>
          </button>
        )}
      </Placed>
    );
  }
  if (request.kind === "project") {
    const archived = new Set(arrangement.archived);
    const count = conversations.filter((c) => !c.bot && c.cwd === request.cwd && !archived.has(c.id)).length;
    const pinned = arrangement.pinnedProjects.includes(request.cwd);
    return (
      <Placed key={request.cwd} request={request} className="cc-hc" interactive>
        <div className="cc-hc-row is-title">
          <span className="cc-hc-ico">
            <SideIcon name="folderOpen" size={17} />
          </span>
          <span className="cc-hc-text">{basename(request.cwd)}</span>
          <button
            type="button"
            className="cc-hc-btn"
            aria-pressed={pinned}
            aria-label={pinned ? t("chat.shared.unpin") : t("chat.shared.pinProject")}
            data-tip={pinned ? t("chat.shared.unpin") : t("chat.shared.pinProject")}
            data-tip-style="cc"
            onClick={() => store.togglePinProject(request.cwd)}
          >
            <SideIcon name={pinned ? "pinFilled" : "pin"} size={17} />
          </button>
        </div>
        <div className="cc-hc-row">
          <span className="cc-hc-ico">{CC.chat}</span>
          <span className="cc-hc-text">
            {count} {count === 1 ? "chat" : "chats"}
          </span>
        </div>
        <div className="cc-hc-sep" />
        <div className="cc-hc-row">
          <span className="cc-hc-ico">
            <SideIcon name="folderOpen" size={17} />
          </span>
          <span className="cc-hc-text">{homePath(request.cwd)}</span>
        </div>
        <div className="cc-hc-sep" />
        {/* Cadrega has nothing to edit on a project yet: the row waits, dimmed. */}
        <button type="button" className="cc-hc-row cc-hc-act" disabled>
          <span className="cc-hc-ico">
            <SideIcon name="settings" size={17} />
          </span>
          <span className="cc-hc-text">{t("chat.shared.editProject")}</span>
        </button>
      </Placed>
    );
  }
  const c = conversations.find((c) => c.id === request.id);
  if (!c?.bot) return null;
  const preview = botStatus(c, conversations);
  return (
    <Placed key={`${request.place}:${c.id}`} request={request} className="cc-bc">
      <div className="cc-bc-head">
        <span className="cc-bc-faces">
          <BotFace client={client} conversation={c} conversations={conversations} size={18} />
        </span>
        <span className="cc-bc-name">{c.bot.name || c.title}</span>
      </div>
      {preview && <div className="cc-bc-msg">{preview}</div>}
    </Placed>
  );
}

/**
 * The rows' and the rail's menus: Cadrega's sheet opening to the right of its
 * "⋯" with its top on the button's, or at the pointer for a right click. One at a
 * time; hover cards wait while it is open.
 */
export interface RowMenuRequest {
  anchor: HTMLElement;
  items: CxItem[];
  label: string;
  point?: { x: number; y: number };
  /** A rail square draws its own open state; other anchors get .is-open. */
  owner?: string;
}
export const rowMenu = new Cell<RowMenuRequest | null>(null);
export function toggleRowMenu(request: RowMenuRequest) {
  hoverCards.remove();
  const open = rowMenu.get();
  rowMenu.set(open && open.anchor === request.anchor && !request.point ? null : request);
}
export function RowMenuLayer() {
  const menu = useCell(rowMenu);
  useEffect(() => {
    hoverCards.blocked = !!menu;
    if (!menu || menu.owner) return;
    menu.anchor.classList.add("is-open");
    return () => menu.anchor.classList.remove("is-open");
  }, [menu]);
  useEffect(() => chromeMoving.subscribe(() => chromeMoving.get() && rowMenu.set(null)), []);
  if (!menu) return null;
  return (
    <CxMenu
      anchor={menu.anchor}
      items={menu.items}
      side="right"
      point={menu.point}
      label={menu.label}
      className="cc-menu"
      onClose={() => rowMenu.set(null)}
    />
  );
}
/** A sidebar glyph where a menu row has its icon, at the menus' 20 px. */
export const menuGlyph = (name: string) => <SideIcon name={name} size={20} className="cx-item-icon" />;
