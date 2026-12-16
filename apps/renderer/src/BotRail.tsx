import { useLayoutEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import type { Conversation } from "@cadrega/contracts";
import { useCell } from "./ui";
import { SideIcon } from "./sidebarIcons";
import type { CxItem } from "./CxMenu";
import { chromeMotion, chromeState } from "./chromeMotion";
import { BotFace, CC, hoverCards, rowMenu, toggleRowMenu } from "./SidebarCards";
import { botMenuItems, orderedBots, unread, type BotActions } from "./bots/BotSidebar";
import { EmptyGlyph } from "./EmptyState";
import { useT } from "./i18n";

/* Codex's rail (recording 16.31.59): squares of 43 from 10 px under the
   titlebar on a 53 px pitch, "+" after the last Bot; Immagini, the move arrow and
   Settings where Codex keeps "?" and the account (apps/shell rail.rs). What does
   not fit goes under "⋯". */
const PITCH = 53,
  TOP = 10;

export function BotRail({
  client,
  conversations,
  selected,
  pinned,
  creating,
  onSelect,
  onNewBot,
  onTogglePin,
  onBotSettings,
  onSettings,
  onDeletedBots,
  imagine = false,
  onImagine,
}: {
  client: Client;
  conversations: Conversation[];
  selected: string;
  pinned: string[];
  creating: boolean;
  onSelect: (id: string) => void;
  onNewBot: () => void;
  onTogglePin: (id: string) => void;
  onBotSettings: (id: string) => void;
  onSettings: () => void;
  /** Settings › Deleted Bots, where deleted Bots are restored. */
  onDeletedBots: () => void;
  /** The Immagini page is in front. */
  imagine?: boolean;
  /** Immagini, a square over the move arrow (the sidebar's footer has it in the other layout); none while Media is off. */
  onImagine?: () => void;
}) {
  const t = useT();
  const inRail = useCell(chromeState).mode === "rail";
  const menu = useCell(rowMenu);
  const rail = useRef<HTMLElement>(null);
  const [h, setH] = useState(0);
  useLayoutEffect(() => {
    const el = rail.current;
    if (!el) return;
    const update = () => setH(el.clientHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const { tiles, rows } = orderedBots(conversations, pinned),
    bots = [...tiles, ...rows];
  // Immagini takes one more step of the rail's foot, as in the native rail (rail.rs `room`).
  const bottomTop = h - 90 - 21.5 - (onImagine ? PITCH : 0);
  const room = Math.floor((bottomTop - TOP) / PITCH);
  const fits = bots.length + 1 <= room ? bots.length : Math.max(0, room - 2);
  const shown = bots.slice(0, fits),
    more = bots.slice(fits);
  const actions: BotActions = { client, pinned, onSelect, onTogglePin, onBotSettings };
  const addLabel = bots.length ? t("bots.newBot") : t("bots.sidebar.createFirst");
  const deletedItem: CxItem = { label: t("bots.rail.deletedBots"), onSelect: onDeletedBots };
  const moveToSidebar = () => chromeMotion.setMode("sidebar");

  return (
    <nav
      ref={rail}
      className="cc-rail"
      aria-label={t("bots.sectionTitle")}
      inert={!inRail}
      aria-hidden={!inRail}
      onContextMenu={(event) => {
        event.preventDefault();
        const square = (event.target as Element).closest<HTMLElement>(".cc-bot");
        const c = square && bots.find((b) => b.id === square.dataset.bot);
        const items: CxItem[] = [];
        if (c) items.push(...botMenuItems(c, actions), { kind: "separator" });
        items.push(
          { label: t("bots.newBot"), disabled: creating, onSelect: onNewBot },
          deletedItem,
          { kind: "separator" },
          { label: t("bots.rail.moveToSidebar"), onSelect: moveToSidebar },
        );
        toggleRowMenu({
          anchor: square ?? event.currentTarget,
          items,
          label: t("bots.sectionTitle"),
          point: { x: event.clientX, y: event.clientY },
          owner: c?.id ?? "rail",
        });
      }}
    >
      {h > 0 &&
        shown.map((c, k) => (
          <button
            key={c.id}
            type="button"
            className={`cc-ri cc-bot ${selected === c.id ? "is-active" : ""} ${menu?.owner === c.id ? "is-open" : ""}`}
            data-bot={c.id}
            style={{ top: TOP + k * PITCH }}
            aria-label={c.bot!.name || c.title}
            aria-current={selected === c.id ? "true" : "false"}
            onClick={() => onSelect(c.id)}
            onMouseEnter={(e) => hoverCards.enter({ kind: "bot", id: c.id, anchor: e.currentTarget, place: "rail" }, 300)}
            onMouseLeave={(e) => hoverCards.leave(e.relatedTarget)}
            onPointerDown={() => hoverCards.remove()}
          >
            <span className="cc-av">
              <BotFace client={client} conversation={c} conversations={conversations} paused={!inRail} />
              {c.runId && <i className="cc-dot live" />}
              {unread(c, selected) && <i className="cc-dot unread" />}
            </span>
          </button>
        ))}
      {h > 0 && more.length > 0 && (
        <button
          type="button"
          className="cc-ri cc-more"
          style={{ top: TOP + fits * PITCH }}
          aria-label={t("bots.rail.moreBots")}
          aria-haspopup="menu"
          data-tip={t("bots.rail.moreBots")}
          data-tip-style="cc"
          data-tip-place="right"
          data-tip-gap="2"
          onClick={(e) =>
            toggleRowMenu({
              anchor: e.currentTarget,
              label: t("bots.rail.moreBots"),
              items: [
                ...more.map(
                  (c): CxItem => ({
                    key: c.id,
                    label: c.bot!.name || c.title,
                    glyph: (
                      <span className="cc-mi-av">
                        <BotFace client={client} conversation={c} conversations={conversations} size={22} />
                      </span>
                    ),
                    active: selected === c.id,
                    onSelect: () => onSelect(c.id),
                  }),
                ),
                { kind: "separator" },
                deletedItem,
              ],
            })
          }
        >
          {CC.railDots}
        </button>
      )}
      {h > 0 && (
        <button
          type="button"
          className="cc-ri cc-add"
          style={{ top: TOP + (fits + (more.length ? 1 : 0)) * PITCH }}
          aria-label={addLabel}
          data-tip={addLabel}
          data-tip-style="cc"
          data-tip-place="right"
          data-tip-gap="2"
          disabled={creating}
          onClick={onNewBot}
        >
          {bots.length ? CC.plus : <EmptyGlyph kind="bot" size={34} />}
        </button>
      )}
      {h > 0 && onImagine && (
        <button
          type="button"
          className={`cc-ri cc-images ${imagine ? "is-active" : ""}`}
          style={{ top: h - 143 - 21.5 }}
          aria-label={t("bots.rail.images")}
          aria-current={imagine ? "page" : undefined}
          data-tip={t("bots.rail.images")}
          data-tip-keys="⌘I"
          data-tip-style="cc"
          data-tip-place="right"
          data-tip-gap="2"
          onClick={onImagine}
        >
          <SideIcon name="imagine" size={20} className="cc-glyph" />
        </button>
      )}
      {h > 0 && (
        <button
          type="button"
          className="cc-ri cc-move-right"
          style={{ top: h - 90 - 21.5 }}
          aria-label={t("bots.rail.moveToSidebar")}
          data-tip={t("bots.rail.moveToSidebar")}
          data-tip-style="cc"
          data-tip-place="right"
          data-tip-gap="2"
          onClick={moveToSidebar}
        >
          {CC.right}
        </button>
      )}
      {h > 0 && (
        <button
          type="button"
          className="cc-ri cc-settings"
          style={{ top: h - 37 - 21.5 }}
          aria-label={t("common.settings")}
          data-tip={t("common.settings")}
          data-tip-style="cc"
          data-tip-place="right"
          data-tip-gap="2"
          onClick={onSettings}
        >
          <SideIcon name="settings" size={20} className="cc-glyph" />
        </button>
      )}
    </nav>
  );
}
