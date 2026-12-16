import { visibleGoal } from "./Goal";
import { t, useLocale, useT } from "./i18n";
import { useRef, type CSSProperties, type ReactNode } from "react";
import type { Conversation, PullRequest } from "@cadrega/contracts";
import { startChatDrag } from "./chatDrag";
import { MarqueeText } from "./MarqueeText";
import type { CxItem } from "./CxMenu";
import { CC, hoverCards, toggleRowMenu } from "./SidebarCards";
import { RowEnd, fitGiveWay, titleShort, useFit, type LaterMark } from "./SidebarEnd";
import { CHEVRON_INK, SideIcon } from "./sidebarIcons";
import { PROJECTS_GIVE_WAY, type OrchestraIndicator, type sidebarDeck } from "./sidebarView";

/** What a chat's row needs from the sidebar that holds it. */
export interface RowHost {
  selected: string;
  /** A project is being dragged: no hover cards then. */
  dragging: boolean;
  onSelect: (id: string) => void;
  /** The chat's menu (ChatMenu.tsx `chatRowMenuItems`); `archives`: what Archivia takes, the row's own
   * chat or, on a folded family's original, the whole family. */
  menuFor: (c: Conversation, archives: readonly string[]) => CxItem[];
}

const menuLabel = () => t("chat.shared.chatActions");

/** Opens the chat's menu from its «⋯», or at the pointer for a right click. */
function openMenu(host: RowHost, c: Conversation, archives: readonly string[], anchor: HTMLElement, point?: { x: number; y: number }) {
  toggleRowMenu({ anchor, items: host.menuFor(c, archives), label: menuLabel(), ...(point ? { point } : {}) });
}

/** The row's one action under the pointer: «⋯», the projects' own button, which opens the chat's
 * menu (lit while it is open). `archives`: see `RowHost.menuFor`. */
export function RowMenuButton({ c, host, archives = [c.id] }: { c: Conversation; host: RowHost; archives?: readonly string[] }) {
  const t = useT();
  return (
    <span className="sb-hover-actions">
      <button
        type="button"
        className="sb-icon-button cc-row-more"
        aria-label={menuLabel()}
        aria-haspopup="menu"
        data-tip={t("chat.shared.moreLabel")}
        data-tip-style="cc"
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          openMenu(host, c, archives, e.currentTarget);
        }}
      >
        {CC.dots}
      </button>
    </span>
  );
}

/**
 * The row's frame every chat shares: the whole row selects the chat and drags it to a composer;
 * its button (the title, for keyboards, screen readers and the moveset's `[data-chat]`) leads;
 * the end follows. `className` says the row's kind (a card of a deck, a row of Activity).
 */
export function RowFrame({
  c,
  host,
  archives = [c.id],
  className,
  level,
  rowRef,
  flip,
  style,
  button,
  children,
}: {
  c: Conversation;
  host: RowHost;
  /** What the menu's Archivia takes (see `RowHost.menuFor`). */
  archives?: readonly string[];
  className: string;
  level: string;
  rowRef: React.RefObject<HTMLDivElement | null>;
  flip?: boolean;
  style?: CSSProperties;
  button: ReactNode;
  children: ReactNode;
}) {
  useLocale();
  const active = c.id === host.selected;
  return (
    <div
      ref={rowRef}
      className={`sb-thread-row sb-chat ${className} ${active ? "is-active" : ""}`}
      data-level={level}
      data-flip={flip ? c.id : undefined}
      style={style}
      // Dropped on a composer, the chat is attached to the message.
      draggable
      onDragStart={(e) => {
        hoverCards.remove();
        startChatDrag(e, { id: c.id, title: c.title });
      }}
      onMouseEnter={(e) => !host.dragging && hoverCards.enter({ kind: "thread", id: c.id, anchor: e.currentTarget })}
      onMouseLeave={(e) => hoverCards.leave(e.relatedTarget)}
      onClick={() => host.onSelect(c.id)}
      // A right click opens the same menu as the «⋯», at the pointer.
      onContextMenu={(e) => {
        e.preventDefault();
        const button = e.currentTarget.querySelector<HTMLElement>(".cc-row-more") ?? e.currentTarget;
        openMenu(host, c, archives, button, { x: e.clientX, y: e.clientY });
      }}
    >
      <button
        type="button"
        className={`sb-thread ${active ? "is-active" : ""}`}
        aria-label={c.title}
        aria-current={active ? "page" : undefined}
        // The moveset reads the chats in the order they are shown here.
        data-chat={c.id}
      >
        {button}
      </button>
      {children}
    </div>
  );
}

/**
 * A row of Projects (and of Pinned and the other groupings): a chat alone, the original on top of
 * a deck, or a fork, with the end the guideline gives each (pull request · actions · tail).
 */
export function ChatRow({
  c,
  host,
  lead,
  level,
  later,
  pr,
  orchestra,
  tail,
  tailRest = true,
  suffix,
  archives,
}: {
  c: Conversation;
  host: RowHost;
  /** The state column and what it holds (null: kept empty, so the title never moves). */
  lead: ReactNode | false;
  level: "solo" | "originale" | "fork";
  /** Saved «Per dopo», and whether its reminder has come: the bookmark, the end's first sign. */
  later?: LaterMark | undefined;
  pr?: PullRequest | undefined;
  /** The chats it started (`sidebarOrchestras`), when it started any. */
  orchestra?: OrchestraIndicator | undefined;
  tail?: ReactNode;
  tailRest?: boolean;
  /** Pinned rows name their project after the title. */
  suffix?: string;
  /** What Archivia archives: the row's own chat unless said (a folded family's original: all of it). */
  archives?: readonly string[];
}) {
  const goal = visibleGoal(c.goal);
  const row = useRef<HTMLDivElement>(null);
  useFit(
    row,
    () => {
      const el = row.current,
        end = el?.querySelector<HTMLElement>(":scope > .fr");
      if (el && end) fitGiveWay(end, PROJECTS_GIVE_WAY, titleShort(el.querySelector<HTMLElement>(".sb-title")));
    },
    `${c.title}|${later ?? ""}|${pr?.number ?? ""}|${orchestra?.number ?? ""}|${!!goal}|${tailRest}|${suffix ?? ""}`,
  );
  const card = level === "originale" ? "sb-card is-top" : level === "fork" ? "sb-card is-fork" : "";
  return (
    <RowFrame
      c={c}
      host={host}
      archives={archives}
      className={`sb-row-solo ${card}`}
      level={level}
      rowRef={row}
      button={
        <>
          {lead !== false && <span className="sb-leading sb-status-lead">{lead}</span>}
          <MarqueeText className="sb-title" text={c.title} />
          {suffix && <span className="sb-project-suffix">{suffix}</span>}
        </>
      }
    >
      <RowEnd goal={goal} level={level} later={later} pr={pr} orchestra={orchestra} actions={<RowMenuButton c={c} host={host} archives={archives} />} tail={tail} rest={tailRest} />
    </RowFrame>
  );
}

/** An original's tail: «+N» while the deck holds forks; otherwise, under the pointer, how many
 * forks and the chevron. Pressed, it opens or closes the family. */
export function DeckCount({ forks, plus, open, onToggle }: { forks: number; plus: number | null; open: boolean; onToggle: () => void }) {
  const t = useT();
  return (
    <button
      type="button"
      className="fr-count"
      aria-expanded={open}
      aria-label={open ? t("sidebar.sidebarChatRow.hideForks") : t("sidebar.sidebarChatRow.showForks", { forks })}
      data-tip={open ? t("sidebar.sidebarChatRow.hideForks") : t("sidebar.sidebarChatRow.showForksLabel")}
      data-tip-style="cc"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      <span className="fr-count-n">{plus !== null ? `+${plus}` : forks}</span>
      <SideIcon name="chevronRight" ink={CHEVRON_INK} className="fr-chev" />
    </button>
  );
}

type Deck = ReturnType<typeof sidebarDeck>;

/** The tallest a closed deck's edges stack under the last card in sight (--sb-step each). */
const STEP = 5;
/** A family's own air: 2 above, 3 below (r9-sidebar/mazzo.css `.fam`). */
const FAMILY_AIR = 5;

/** The height a family takes at rest, with the gap after it: what the virtualizer lays out. */
export function familyHeight(row: number, deck: Deck) {
  return FAMILY_AIR + row * (1 + deck.out.length) + deck.edges * STEP + 1;
}

/**
 * A fork family as a deck (the guideline's «Il mazzo»): the original's card on top, 4 wider on
 * each side; its forks as cards of the same deck under it, each starting 8 behind the card
 * above; closed, the forks still in the deck are at most three edges, each 4 narrower per side,
 * and the original says «+N». A fork in front, at work, asking or failed is out by itself.
 * Opening and closing moves only what changes (sidebar.css, 220 ms on the sidebar's curve).
 */
export function DeckFamily({
  head,
  forks,
  deck,
  open,
  onToggle,
  card,
}: {
  head: Conversation;
  forks: readonly Conversation[];
  deck: Deck;
  open: boolean;
  onToggle: () => void;
  /** A card: the original or a fork, with its tail. */
  card: (c: Conversation, level: "originale" | "fork", tail: ReactNode, tailRest: boolean) => ReactNode;
}) {
  const t = useT();
  const out = new Set(deck.out);
  const count = <DeckCount forks={forks.length} plus={deck.plus} open={open} onToggle={onToggle} />;
  return (
    <div className="sb-deck" data-open={open || undefined} data-family={head.id}>
      {card(head, "originale", count, deck.plus !== null)}
      {forks.map((f, i) => (
        <div
          key={f.id}
          className="sb-slot"
          data-out={out.has(f.id) || undefined}
          inert={!out.has(f.id)}
          aria-hidden={!out.has(f.id) || undefined}
          // Each card lies over the one under it, so the tuck hides under the card above.
          style={{ zIndex: 40 - Math.min(i, 39) }}
        >
          {card(f, "fork", null, true)}
        </div>
      ))}
      <div className="sb-deck-edges" data-under-fork={deck.underFork || undefined} style={{ "--m": deck.edges } as CSSProperties}>
        {[3, 2, 1].map((n) => (
          <span key={n} className={`sb-deck-edge e${n}`} data-on={n <= deck.edges || undefined} aria-hidden="true" />
        ))}
        {deck.edges > 0 && (
          <button
            type="button"
            className="sb-deck-hit"
            aria-expanded={open}
            aria-label={t("sidebar.sidebarChatRow.showForks", { forks: deck.hidden })}
            onClick={onToggle}
          />
        )}
      </div>
    </div>
  );
}
