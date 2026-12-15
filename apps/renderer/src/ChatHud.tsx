import { useT } from "./i18n";
import { useEffect, useState, type ContextType, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FindPanes } from "./ChatFindPill";
import { zoomCommand, zoomPercent, type ZoomCommand } from "./appZoom";

type Panes = NonNullable<ContextType<typeof FindPanes>>;
type Notice = { percent: number; host: HTMLElement; reset(): void };
const OVERLAY = '.runtime-catalog,.modal-backdrop,.glass-search,dialog[open],[aria-modal="true"],[role="alertdialog"]';
const TOOL = ".browser-view,.browser-stage,.browser-find,.terminal-panel,.terminal-surface,.xterm";
const PLACE = ".leaf,.side-chat,.tool-tab," + TOOL;
const inactive = (el: Element) => el.closest('[hidden],[inert],.is-covered,.workspace-panel:not(.is-open)');

/** Only the full application owns window shortcuts. A surface keeps its shortcutRequest path. */
export function ChatHud({ surface, children }: { surface: boolean; children: ReactNode }) {
  const [panes] = useState<Panes>(() => new Map());
  const [notice, setNotice] = useState<Notice | null>(null);
  useEffect(() => {
    if (!surface) return listen(panes, setNotice);
  }, [panes, surface]);
  if (surface) return children;
  return (
    <FindPanes.Provider value={panes}>
      {children}
      {notice && createPortal(<ZoomPill notice={notice} dismiss={setNotice} />, notice.host)}
    </FindPanes.Provider>
  );
}

function listen(panes: Panes, notify: (notice: Notice) => void) {
  const bridge = window.cadregaDesktop?.appZoom;
  const root = document.documentElement;
  const initialZoom = root.style.getPropertyValue("--app-zoom");
  let webPercent = 100;
  let last: Element | null = null;
  const remember = (event: Event) => {
    if (!(event.target instanceof Element)) return;
    const place = event.target.closest(PLACE);
    if (place || last?.matches(TOOL)) last = place;
  };
  const visiblePane = () => {
    for (const [pane, entry] of panes) if (!inactive(pane)) return entry;
  };
  const active = (target: Element | null) => {
    const place = last?.isConnected && !inactive(last) ? last : target?.closest(PLACE);
    if (place?.matches(TOOL)) return;
    if (place?.matches(".tool-tab.active:not(.is-chat)")) {
      const tab = document.querySelector(".tool-tab-body[data-front]");
      if (tab?.querySelector(TOOL)) return;
      const side = tab?.querySelector<HTMLElement>(".side-chat");
      if (side && panes.has(side)) return panes.get(side);
    }
    if (place instanceof HTMLElement && panes.has(place) && !inactive(place)) return panes.get(place);
    return visiblePane();
  };
  const show = (percent: number) => {
    if (document.querySelector(".iv")) return;
    const pane = !document.querySelector(OVERLAY) && (active(document.activeElement) ?? visiblePane());
    notify({ percent, host: pane ? pane.slot : document.body, reset: () => zoom(0) });
  };
  const zoom = (command: ZoomCommand) => {
    if (bridge) {
      void (command ? bridge.step(command) : bridge.reset());
    } else {
      webPercent = zoomPercent(webPercent, command);
      root.style.setProperty("--app-zoom", webPercent === 100 ? initialZoom : String(webPercent / 100));
      show(webPercent);
    }
  };
  const unsubscribe = bridge?.onChange(show);
  const key = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.metaKey === event.ctrlKey) return;
    const command = zoomCommand(event.key);
    if (command !== null) {
      if (document.querySelector(".iv") || (!bridge && !globalThis.CSS?.supports?.("zoom", "1.1"))) return;
      event.preventDefault();
      zoom(command);
      return;
    }
    const letter = event.key.toLowerCase();
    if (letter !== "g" && (letter !== "f" || event.shiftKey)) return;
    const target = event.target instanceof Element ? event.target : document.activeElement;
    if (document.querySelector(OVERLAY) || target?.closest('[role="dialog"],[role="menu"],' + TOOL)) return;
    if (active(target)?.find(letter === "f" ? 0 : event.shiftKey ? -1 : 1)) event.preventDefault();
  };
  document.addEventListener("focusin", remember, true);
  document.addEventListener("pointerdown", remember, true);
  document.addEventListener("keydown", key);
  return () => {
    unsubscribe?.();
    if (!bridge) root.style.setProperty("--app-zoom", initialZoom);
    document.removeEventListener("focusin", remember, true);
    document.removeEventListener("pointerdown", remember, true);
    document.removeEventListener("keydown", key);
  };
}

function ZoomPill({ notice, dismiss }: { notice: Notice; dismiss(value: null): void }) {
  const t = useT();
  const [hover, setHover] = useState(false);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    setLeaving(false);
    if (hover) return;
    const fade = window.setTimeout(() => setLeaving(true), 2000);
    const remove = window.setTimeout(() => dismiss(null), 2160);
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(remove);
    };
  }, [notice, hover, dismiss]);

  return (
    <div className="activity-pill zoom-pill" data-leaving={leaving} data-pip-obstacle
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <span role="status" aria-label="Zoom">{notice.percent}%</span>
      {notice.percent !== 100 && <button type="button" onClick={notice.reset}>{t("chat.shared.reset")}</button>}
    </div>
  );
}
