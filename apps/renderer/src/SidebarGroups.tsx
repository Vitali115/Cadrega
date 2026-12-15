import { useT } from "./i18n";
import { Fragment, type ReactNode, type RefObject } from "react";
import type { Conversation, SidebarState } from "@cadrega/contracts";
import { familyOf, type SidebarGroup } from "./sidebarView";
import type { SidebarStore } from "./sidebarState";
import type { CxItem } from "./CxMenu";
import { CC, hoverCards, toggleRowMenu } from "./SidebarCards";
import { SideIcon } from "./sidebarIcons";
import { MarqueeText } from "./MarqueeText";
import { SidebarRows } from "./SidebarRows";

/** A row of Projects: 37, and the 1px after it. */
const ROW = 37;

/**
 * Projects: the folders (and Recents), each with its chats. A fork family is one item of its
 * list, drawn by `family` as a deck; a chat alone by `chat`.
 */
export function SidebarGroups({
  groups,
  state,
  store,
  selected,
  pages,
  setPage,
  showAll,
  dragging,
  dropEdge,
  beginDrag,
  suppressClick,
  projectMenu,
  onNewChat,
  onNewRecent,
  chat,
  family,
  familySize,
  renderRun,
  scrollElement,
}: {
  groups: SidebarGroup[];
  state: SidebarState;
  store: SidebarStore;
  selected: string;
  pages: Record<string, number>;
  setPage: (id: string, page: number) => void;
  showAll: boolean;
  dragging: { cwd: string; dy: number } | null;
  dropEdge: (index: number) => "before" | "after" | null;
  beginDrag: (event: React.PointerEvent, cwd: string) => void;
  suppressClick: () => boolean;
  projectMenu: (cwd: string) => CxItem[];
  onNewChat: (cwd: string) => void;
  onNewRecent: () => void;
  chat: (c: Conversation) => ReactNode;
  family: (head: Conversation, forks: Conversation[], open: boolean) => ReactNode;
  /** The height a family takes at rest, with the gap after it. */
  familySize: (head: Conversation, forks: Conversation[], open: boolean) => number;
  renderRun: (runId: string) => ReactNode;
  scrollElement: RefObject<HTMLDivElement | null>;
}) {
  const t = useT();
  const collapsed = new Set(state.collapsed),
    collapsedGroups = new Set(state.collapsedGroups),
    openFamilies = new Set(state.openFamilies);
  let folderIndex = -1;
  return groups.map((group) => {
    const cwd = group.cwd,
      index = cwd ? ++folderIndex : -1;
    const expanded = !(cwd
      ? collapsed.has(cwd)
      : collapsedGroups.has(group.id));
    const page = pages[group.id] ?? 0,
      limit = showAll ? Infinity : 5 + page * 5;
    // A family counts as one row; a fork in front brings its original along.
    const holds = (c: Conversation) => c.id === selected || !!group.forks[c.id]?.some((f) => f.id === selected);
    const shown = group.chats.filter((c, i) => i < limit || holds(c));
    const members = group.chats.flatMap((c) => [c, ...(group.forks[c.id] ?? [])]);
    const moving = dragging?.cwd === cwd && !!cwd;
    const running = members.find((c) => c.runId)?.runId;
    const edge = cwd ? dropEdge(index) : null;
    const isOpen = (c: Conversation) => openFamilies.has(familyOf(c));
    return (
      <div
        key={group.id}
        data-group={group.id}
        data-project={cwd ? "" : undefined}
        className={`sb-project ${cwd ? "" : "sb-chat-group"} ${moving ? "is-dragging" : ""}`}
        style={
          moving
            ? { transform: `translate3d(0,${dragging!.dy}px,0)` }
            : undefined
        }
      >
        {edge && (
          <div className="sb-drop-line" data-edge={edge} aria-hidden="true" />
        )}
        <div
          className="sb-project-header"
          onMouseEnter={
            cwd
              ? (e) =>
                  !dragging &&
                  hoverCards.enter({
                    kind: "project",
                    cwd,
                    anchor: e.currentTarget,
                  })
              : undefined
          }
          onMouseLeave={
            cwd ? (e) => hoverCards.leave(e.relatedTarget) : undefined
          }
        >
          <button
            type="button"
            className={`sb-row ${cwd ? "sb-project-row" : "sb-group-toggle"}`}
            aria-expanded={expanded}
            onPointerDown={cwd ? (e) => beginDrag(e, cwd) : undefined}
            onClick={() => {
              if (!suppressClick())
                cwd ? store.toggleCollapsed(cwd) : store.toggleGroup(group.id);
            }}
          >
            {cwd && (
              <span className="sb-leading sb-folder">
                <SideIcon
                  name={expanded ? "folderOpen" : "folderClosed"}
                  size={18}
                />
              </span>
            )}
            {cwd ? (
              <MarqueeText className="sb-project-name" text={group.label} />
            ) : (
              <span className="sb-project-name sb-group-label">
                {group.label}
              </span>
            )}
            {!cwd && (
              <span className="sb-group-chevron" data-open={expanded}>
                <SideIcon name="chevronRight" size={12} />
              </span>
            )}
            {state.view.metadata && (
              <span className="sb-group-count">{members.length}</span>
            )}
            {running && !expanded && (
              <span className="sb-status-slot sb-reveal-hide">
                {renderRun(running)}
              </span>
            )}
          </button>
          {(cwd || group.id === "recent") && (
            <div className="sb-toolbar">
              {cwd && (
                <button
                  type="button"
                  className="sb-icon-button cc-row-more"
                  aria-label={t("chat.shared.actionsForWithValue", { label: group.label })}
                  aria-haspopup="menu"
                  data-tip={t("chat.shared.moreLabel")}
                  data-tip-style="cc"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleRowMenu({
                      anchor: e.currentTarget,
                      label: t("chat.shared.actionsForWithValue", { label: group.label }),
                      items: projectMenu(cwd),
                    });
                  }}
                >
                  {CC.dots}
                </button>
              )}
              <button
                type="button"
                className="sb-icon-button"
                aria-label={
                  cwd
                    ? t("sidebar.sidebarGroups.createNewChatIn", { label: group.label })
                    : t("sidebar.sidebarGroups.newChatWithoutAProject")
                }
                data-tip={t("chat.shared.newChat")}
                data-tip-style="cc"
                onClick={() => (cwd ? onNewChat(cwd) : onNewRecent())}
              >
                <SideIcon name="newThread" size={17} />
              </button>
            </div>
          )}
        </div>
        <div
          className={`sb-disclosure ${expanded ? "is-open" : ""}`}
          inert={!expanded}
        >
          <div className="sb-disclosure-inner">
            <div className="sb-list sb-disclosure-content">
              <SidebarRows
                items={shown}
                keyOf={(c) => c.id}
                sizeOf={(c) => {
                  const forks = group.forks[c.id];
                  return forks ? familySize(c, forks, isOpen(c)) : ROW + 1;
                }}
                holdsSelected={holds}
                scrollElement={scrollElement}
                renderItem={(c) => {
                  const forks = group.forks[c.id];
                  return (
                    <Fragment key={c.id}>{forks ? family(c, forks, isOpen(c)) : chat(c)}</Fragment>
                  );
                }}
              />
              {!group.chats.length && (
                <div className={`sb-empty-row ${cwd ? "" : "is-flat"}`}>
                  {t("chat.shared.noChats")}
                </div>
              )}
              {!showAll && (group.chats.length > limit || page > 0) && (
                <div className="sb-more">
                  {group.chats.length > limit && (
                    <button
                      type="button"
                      className="sb-more-button is-wide"
                      onClick={() => setPage(group.id, page + 1)}
                    >
                      {t("sidebar.navigation.showMore")}
                    </button>
                  )}
                  {page > 0 && (
                    <button
                      type="button"
                      className={`sb-more-button ${group.chats.length > limit ? "" : "is-wide"}`}
                      onClick={() => setPage(group.id, page - 1)}
                    >
                      {t("sidebar.navigation.showLess")}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  });
}
