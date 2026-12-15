import { t, useT } from "./i18n";
import { useState, type ReactNode } from "react";
import { Cell } from "@cadrega/client";
import type { UnifiedBridge, UnifiedTarget } from "../../../packages/contracts/src/unified-window";
import { SideIcon } from "./sidebarIcons";
import { useCell } from "./ui";
import type { CxItem } from "./CxMenu";
import { TONE_WORDS, type MergedComputer, type MergedGroup, type MergedSidebar, type RemoteChatRow } from "./mergedSidebar";

/**
 * The host sidebar's paired Computers in the standalone one window (mergedSidebar.ts): their
 * groups after this machine's list, or one section per Computer («Per computer»). Rows of another
 * Computer are read-only here: a click shows that chat in this window; their menu offers the
 * window's actions only (show it here, in a window of its own, close its view), never this
 * machine's arrangement (pins, archive, drag). The folds of their groups are this window's own,
 * kept on this page, never in this machine's arrangement (which reaches paired Computers).
 */

const FOLDS_KEY = "cadrega.unified.folds";
/** Rows a group shows before «Mostra tutte». */
const PREVIEW = 8;
const readFolds = (): Set<string> => {
  try {
    const saved = JSON.parse(localStorage.getItem(FOLDS_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((k): k is string => typeof k === "string").slice(0, 500) : []);
  } catch {
    return new Set();
  }
};
const folds = new Cell<Set<string>>(typeof localStorage === "undefined" ? new Set() : readFolds());
function toggleFold(key: string) {
  const next = new Set(folds.get());
  if (next.has(key)) next.delete(key);
  else next.add(key);
  folds.set(next);
  try {
    localStorage.setItem(FOLDS_KEY, JSON.stringify([...next]));
  } catch {
    /* a page without storage keeps its folds for its life */
  }
}

/** A menu at a row or a head: the sidebar's own row menu (SidebarCards.tsx `toggleRowMenu`). */
export type MenuOpener = (request: { anchor: HTMLElement; label: string; items: CxItem[]; point?: { x: number; y: number } }) => void;
export interface MergedActions {
  select(target: UnifiedTarget): void;
  openInNewWindow(pin: string): void;
  closeView(pin: string): void;
  menu?: MenuOpener;
}
/** The window's actions on paired Computers, through its bridge (errors are the main process's to say). */
export function mergedActions(bridge: UnifiedBridge | undefined, select: (target: UnifiedTarget) => void, menu?: MenuOpener): MergedActions {
  return {
    select,
    openInNewWindow: (pin) => void bridge?.openInNewWindow(pin).catch(() => {}),
    closeView: (pin) => void bridge?.closeView(pin).catch(() => {}),
    ...(menu ? { menu } : {}),
  };
}

/** The «⋯» of a row (the sidebar's own glyph, drawn here so this file stays light). */
const DOTS = (
  <svg className="cc-glyph" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <circle cx="6" cy="12" r="1.5" />
    <circle cx="12" cy="12" r="1.5" />
    <circle cx="18" cy="12" r="1.5" />
  </svg>
);

/** A remote row's menu: the window's own actions, nothing of this machine's arrangement. */
export function remoteRowMenu(row: Pick<RemoteChatRow, "pin" | "id" | "computer" | "readable">, running: boolean, actions: MergedActions): CxItem[] {
  return [
    {
      label: t("sidebar.sidebarMerged.openHere"),
      glyph: <SideIcon name="newThread" size={16} />,
      disabled: !row.readable,
      onSelect: () => actions.select({ kind: "computer", pin: row.pin, chatId: row.id, action: "chat" }),
    },
    {
      label: t("sidebar.sidebarMerged.openInNewWindow"),
      glyph: <SideIcon name="folderOpen" size={16} />,
      disabled: !row.readable,
      onSelect: () => actions.openInNewWindow(row.pin),
    },
    ...(running ? [{ kind: "separator" as const }, { label: t("sidebar.sidebarMerged.closeViewOf", { computer: row.computer }), onSelect: () => actions.closeView(row.pin) }] : []),
  ];
}

/** A Computer's menu: its new chat and new Bot here, its own window, its view closed. */
export function computerMenu(c: Pick<MergedComputer, "pin" | "name" | "readable" | "running">, actions: MergedActions): CxItem[] {
  return [
    { label: t("sidebar.sidebarMerged.openHereWithValue", { name: c.name }), disabled: !c.readable, onSelect: () => actions.select({ kind: "computer", pin: c.pin }) },
    { label: t("sidebar.sidebarMerged.newChatOn", { name: c.name }), glyph: <SideIcon name="newThread" size={16} />, disabled: !c.readable, onSelect: () => actions.select({ kind: "computer", pin: c.pin, action: "new-chat" }) },
    { label: t("sidebar.sidebarMerged.newBotOn", { name: c.name }), glyph: <SideIcon name="plus" size={16} />, disabled: !c.readable, onSelect: () => actions.select({ kind: "computer", pin: c.pin, action: "new-bot" }) },
    { kind: "separator" },
    { label: t("sidebar.sidebarMerged.openInNewWindow"), disabled: !c.readable, onSelect: () => actions.openInNewWindow(c.pin) },
    ...(c.running ? [{ label: t("sidebar.sidebarMerged.closeView"), onSelect: () => actions.closeView(c.pin) }] : []),
  ];
}

/** One row of another Computer: its state, its title, its Computer's name in the unified list. */
function RemoteRow({ row, named, running, actions }: { row: RemoteChatRow; named: boolean; running: boolean; actions: MergedActions }) {
  const t = useT();
  const words = TONE_WORDS[row.tone];
  const open = () => row.readable && actions.select({ kind: "computer", pin: row.pin, chatId: row.id, action: "chat" });
  const menu = (anchor: HTMLElement, point?: { x: number; y: number }) =>
    actions.menu?.({ anchor, label: t("chat.shared.chatActions"), items: remoteRowMenu(row, running, actions), ...(point ? { point } : {}) });
  return (
    <div
      className={`sb-thread-row sb-chat sb-row-solo sb-remote-row ${row.active ? "is-active" : ""} ${row.readable ? "" : "is-muted"}`}
      data-remote-chat={row.text}
      onContextMenu={(e) => {
        e.preventDefault();
        menu(e.currentTarget, { x: e.clientX, y: e.clientY });
      }}
    >
      <button
        type="button"
        className={`sb-thread ${row.active ? "is-active" : ""}`}
        aria-label={`${row.title} · ${row.computer}`}
        aria-current={row.active ? "page" : undefined}
        aria-disabled={row.readable ? undefined : true}
        title={row.readable ? undefined : t("sidebar.sidebarMerged.cantBeOpenedHereRightNow", { computer: row.computer })}
        onClick={open}
      >
        <span className="sb-leading sb-status-lead">
          <span className={`sb-status-dot sb-remote-tone tone-${row.tone}`} aria-label={words || undefined} />
        </span>
        <span className="sb-title sb-remote-title">{row.title}</span>
        {named && <span className="sb-computer-chip">{row.computer}</span>}
      </button>
      <div className="sb-trailing">
        <div className="sb-hover-actions">
          <button
            type="button"
            className="sb-icon-button cc-row-more"
            aria-label={t("chat.shared.moreLabel")}
            aria-haspopup="menu"
            data-tip={t("chat.shared.moreLabel")}
            data-tip-style="cc"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              menu(e.currentTarget);
            }}
          >
            {DOTS}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A group of another Computer's rows: its fold is this window's own. */
function RemoteGroup({ group, named, running, actions }: { group: MergedGroup; named: boolean; running: (pin: string) => boolean; actions: MergedActions }) {
  const t = useT();
  const folded = useCell(folds).has(group.key);
  const [all, setAll] = useState(false);
  const shown = all ? group.rows : group.rows.slice(0, PREVIEW);
  const folder = group.key.includes("/project/");
  return (
    <div className="sb-project sb-remote-group" data-remote-group={group.key}>
      <div className="sb-project-header">
        <button type="button" className={`sb-row ${folder ? "sb-project-row" : "sb-group-toggle"}`} aria-expanded={!folded} onClick={() => toggleFold(group.key)}>
          {folder && (
            <span className="sb-leading sb-folder">
              <SideIcon name={folded ? "folderClosed" : "folderOpen"} size={18} />
            </span>
          )}
          <span className="sb-project-name sb-group-label">{group.label}</span>
          {named && group.computer && <span className="sb-computer-chip">{group.computer}</span>}
          <span className="sb-group-count">{group.rows.length}</span>
        </button>
      </div>
      {!folded && (
        <div className="sb-list">
          {shown.map((row) => (
            <RemoteRow key={row.text} row={row} named={named && !group.computer} running={running(row.pin)} actions={actions} />
          ))}
          {group.rows.length > shown.length && (
            <div className="sb-more">
              <button type="button" className="sb-more-button is-wide" onClick={() => setAll(true)}>
                {t("sidebar.sidebarMerged.showAll")}{group.rows.length})
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** A Computer's head in «Per computer»: its name, whether it can be reached, and its actions. */
export function ComputerHead({ computer, actions, children }: { computer: MergedComputer | { here: true; name: string }; actions?: MergedActions; children?: ReactNode }) {
  const t = useT();
  if ("here" in computer)
    return (
      <div className="sb-computer-head is-here">
        <span className="sb-computer-dot dot-ok" aria-hidden="true" />
        <span className="sb-computer-name">{computer.name}</span>
        {children}
      </div>
    );
  const c = computer;
  return (
    <div className={`sb-computer-head ${c.shown ? "is-shown" : ""} ${c.readable ? "" : "is-muted"}`} data-computer={c.pin}>
      <span className={`sb-computer-dot dot-${c.reach.dot}`} aria-hidden="true" />
      <button
        type="button"
        className="sb-computer-name"
        aria-disabled={c.readable ? undefined : true}
        data-tip={c.reach.reason ?? t("sidebar.sidebarMerged.openInThisWindow", { name: c.name })}
        data-tip-style="cc"
        onClick={() => c.readable && actions?.select({ kind: "computer", pin: c.pin })}
      >
        {c.name}
      </button>
      <span className="sb-computer-state">{c.waiting ? t("sidebar.sidebarMerged.waiting", { waiting: c.waiting, label: c.reach.label }) : c.reach.label}</span>
      {actions && (
        <span className="sb-computer-tools">
          {c.running && (
            <button type="button" className="sb-icon-button" aria-label={t("sidebar.sidebarMerged.closeView")} data-tip={t("sidebar.sidebarMerged.closeView")} data-tip-style="cc" onClick={() => actions.closeView(c.pin)}>
              <span className="sb-computer-x" aria-hidden="true">×</span>
            </button>
          )}
          <button
            type="button"
            className="sb-icon-button cc-row-more"
            aria-label={t("chat.shared.actionsForWithValue", { label: c.name })}
            aria-haspopup="menu"
            data-tip={t("chat.shared.moreLabel")}
            data-tip-style="cc"
            onClick={(e) => actions.menu?.({ anchor: e.currentTarget, label: t("chat.shared.actionsForWithValue", { label: c.name }), items: computerMenu(c, actions) })}
          >
            {DOTS}
          </button>
        </span>
      )}
      {!c.readable && c.reach.reason && <p className="sb-computer-reason">{c.reach.reason}</p>}
    </div>
  );
}

/**
 * The paired Computers' part of the host sidebar, after this machine's list: the unified list's
 * groups (each remote folder its own group, its Computer named), or each Computer's section.
 */
export function MergedComputers({ merged, actions }: { merged: MergedSidebar; actions: MergedActions }) {
  const t = useT();
  if (!merged.on) return null;
  if (!merged.byComputer) {
    if (!merged.groups.length) return null;
    const running = () => false;
    return (
      <div className="sb-merged" aria-label={t("sidebar.sidebarMerged.chatsOnOtherComputers")}>
        {merged.groups.map((group) => (
          <RemoteGroup key={group.key} group={group} named running={running} actions={actions} />
        ))}
      </div>
    );
  }
  return (
    <div className="sb-merged is-by-computer">
      {merged.computers.map((c) => (
        <section key={c.pin} className="sb-computer" aria-label={c.name}>
          <ComputerHead computer={c} actions={actions} />
          {c.groups.map((group) => (
            <RemoteGroup key={group.key} group={group} named={false} running={() => c.running} actions={actions} />
          ))}
          {c.readable && !c.count && <p className="sb-empty sb-computer-empty">{c.live ? t("chat.shared.noChats") : t("sidebar.sidebarMerged.reading")}</p>}
        </section>
      ))}
    </div>
  );
}
