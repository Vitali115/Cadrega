import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  BrowserClearData,
  BrowserTab,
  BrowserVisit,
} from "../../../packages/contracts/src/browser";
import { CxMenu, type CxItem } from "./CxMenu";
import { displayUrl } from "./BrowserAddress";
import { formatDate, formatTime, t, useT } from "./i18n";
import { Icon } from "./ui";

/**
 * The browser's "⋯" (04.28.52 recording, docs/workspace.md, and the "Browser · pannello di destra" canvas): words only, 274 px,
 * under the button and aligned to its right edge.
 *
 *   Trova nella pagina · Stampa | Zoom [− 100% +] ⟳ | (Nascondi composer) |
 *   Mostra la barra degli strumenti del dispositivo · Fai uno screenshot |
 *   Importa cookie e password… · Password e compilazione automatica › · Download ·
 *   Cronologia · Cancella cronologia di navigazione · Cancella dati di navigazione | Impostazioni browser
 *
 * Without a page the page's own items are dimmed, as Codex dims them.
 */
export const ZOOM_LEVELS = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5,
];
export const zoomStep = (current: number, direction: 1 | -1) => {
  if (direction > 0)
    return ZOOM_LEVELS.find((z) => z > current + 0.001) ?? ZOOM_LEVELS.at(-1)!;
  return ZOOM_LEVELS.findLast((z) => z < current - 0.001) ?? ZOOM_LEVELS[0]!;
};

export interface BrowserMenuActions {
  find(): void;
  print(): void;
  zoom(factor: number): void;
  toggleDevice(): void;
  screenshot(): void;
  downloads(): void;
  history(): void;
  clearData(): void;
  /** «Cancella cronologia di navigazione»: the history only, at once. */
  clearHistory?: () => void;
  fillPassword(): void;
  savePassword(): void;
  forgetPasswords(): void;
  /** The page belongs to another chat: bring it to this one. */
  assign?: () => void;
  /** An agent drives the page: take it back. */
  takeControl?: () => void;
  handBack?: () => void;
  /** «Tienila»: the person keeps a page they hold. */
  keep?: () => void;
  /**
   * «Mostra nel Picture-in-Picture» / «Togli dal Picture-in-Picture»: any page in the deck by the
   * person's choice, as the agents' pages are (docs/browser.md, «Picture-in-Picture delle pagine»).
   */
  pin?: () => void;
  /** «Video in PiP»: the page's playing video in Chromium's own floating window. */
  videoPip?: () => void;
  /** The full view: the chat's composer floats over the page. */
  toggleComposer?: () => void;
}

export function BrowserMenu({
  anchor,
  onClose,
  tab,
  live,
  deviceBar,
  passwords,
  composerHidden,
  actions,
}: {
  anchor: HTMLElement;
  onClose: () => void;
  tab?: BrowserTab;
  live: boolean;
  deviceBar: boolean;
  passwords: boolean;
  composerHidden: boolean;
  actions: BrowserMenuActions;
}) {
  const t = useT();
  const zoom = tab?.zoom ?? 1;
  const items: CxItem[] = [
    { label: t("browser.menu.findInPage"), disabled: !live, onSelect: actions.find },
    { label: t("browser.menu.print"), disabled: !live, onSelect: actions.print },
    {
      label: tab?.pinned ? t("browser.menu.removeFromPip") : t("browser.menu.showInPip"),
      disabled: !live || !actions.pin,
      onSelect: actions.pin,
    },
    ...(tab?.video && actions.videoPip ? ([{ label: t("browser.menu.videoInPip"), onSelect: actions.videoPip }] satisfies CxItem[]) : []),
    { kind: "separator" },
    {
      kind: "custom",
      key: "zoom",
      render: () => (
        <div className="cx-zoom" role="group" aria-label={t("browser.menu.zoom")}>
          <span className="cx-zoom-label">{t("browser.menu.zoom")}</span>
          <span className="cx-zoom-control">
            <button
              type="button"
              role="menuitem"
              aria-label={t("browser.menu.zoomOut")}
              disabled={!live || zoom <= ZOOM_LEVELS[0]! + 0.001}
              onClick={() => actions.zoom(zoomStep(zoom, -1))}
            >
              <Icon name="minus" />
            </button>
            <span className="cx-zoom-value" aria-live="polite">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              role="menuitem"
              aria-label={t("browser.menu.zoomIn")}
              disabled={!live || zoom >= ZOOM_LEVELS.at(-1)! - 0.001}
              onClick={() => actions.zoom(zoomStep(zoom, 1))}
            >
              <Icon name="plus" />
            </button>
          </span>
          <button
            type="button"
            role="menuitem"
            className="cx-zoom-reset"
            aria-label={t("browser.menu.zoomReset")}
            disabled={!live || Math.abs(zoom - 1) < 0.001}
            onClick={() => actions.zoom(1)}
          >
            <Icon name="refresh" />
          </button>
        </div>
      ),
    },
    { kind: "separator" },
    ...(actions.toggleComposer
      ? ([
          {
            label: composerHidden ? t("browser.menu.showComposer") : t("browser.menu.hideComposer"),
            onSelect: actions.toggleComposer,
          },
          { kind: "separator" },
        ] satisfies CxItem[])
      : []),
    {
      key: "device",
      label: deviceBar ? t("browser.menu.hideDeviceToolbar") : t("browser.menu.showDeviceToolbar"),
      disabled: !live,
      onSelect: actions.toggleDevice,
    },
    { label: t("browser.menu.takeScreenshot"), disabled: !live, onSelect: actions.screenshot },
    { kind: "separator" },
    { label: t("browser.menu.importCookiesAndPasswords"), disabled: true },
    {
      label: t("browser.menu.passwordsAndAutofill"),
      submenu: [
        {
          label: t("browser.menu.fillSavedPassword"),
          disabled: !live || !passwords,
          onSelect: actions.fillPassword,
        },
        {
          label: t("browser.menu.saveSitePassword"),
          disabled: !live || !passwords,
          onSelect: actions.savePassword,
        },
        {
          label: t("browser.menu.forgetSitePasswords"),
          disabled: !live || !passwords,
          onSelect: actions.forgetPasswords,
        },
        { kind: "separator" },
        { label: t("browser.menu.passwordManager"), disabled: true },
        { label: t("browser.menu.contactInfo"), disabled: true },
      ],
    },
    { label: t("browser.downloads.title"), onSelect: actions.downloads },
    { label: t("browser.menu.history"), onSelect: actions.history },
    ...(actions.clearHistory ? [{ label: t("browser.menu.clearBrowsingHistory"), onSelect: actions.clearHistory }] : []),
    { label: t("browser.menu.clearBrowsingData"), onSelect: actions.clearData },
    ...(actions.assign || actions.takeControl || actions.handBack || actions.keep
      ? ([
          { kind: "separator" },
          ...(actions.assign
            ? [{ label: t("browser.menu.useInThisConversation"), onSelect: actions.assign }]
            : []),
          ...(actions.keep ? [{ label: t("browser.held.keep"), onSelect: actions.keep }] : []),
          ...(actions.handBack
            ? [{ label: t("browser.menu.handBackToAgent"), onSelect: actions.handBack }]
            : []),
          ...(actions.takeControl
            ? [{ label: t("browser.menu.takeBackControl"), onSelect: actions.takeControl }]
            : []),
        ] satisfies CxItem[])
      : []),
    { kind: "separator" },
    { label: t("browser.menu.browserSettings"), disabled: true },
  ];
  return (
    <CxMenu
      anchor={anchor}
      align="end"
      width={274}
      className="is-plain"
      label={t("browser.menu.optionsLabel")}
      items={items}
      onClose={onClose}
    />
  );
}

const DAY = 86_400_000;
function dayLabel(at: number) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  if (at >= start.getTime()) return t("browser.day.today");
  if (at >= start.getTime() - DAY) return t("browser.day.yesterday");
  return formatDate(at, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

/** "Cronologia": this chat's browser history by day, searchable; × forgets a page. */
export function HistoryPanel({
  visits,
  onOpen,
  onForget,
  onClear,
  onClose,
}: {
  visits: BrowserVisit[];
  onOpen: (url: string) => void;
  onForget: (url: string) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out: { day: string; visits: BrowserVisit[] }[] = [];
    for (const visit of visits) {
      if (q && !`${visit.title} ${visit.url}`.toLowerCase().includes(q)) continue;
      const day = dayLabel(visit.visitedAt);
      const group = out.at(-1);
      if (group?.day === day) group.visits.push(visit);
      else out.push({ day, visits: [visit] });
    }
    return out;
  }, [visits, query, t]);
  return (
    <div
      className="browser-popover browser-history"
      role="dialog"
      aria-label={t("browser.menu.history")}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="browser-popover-head">
        <span>{t("browser.menu.history")}</span>
        <button
          type="button"
          aria-label={t("browser.menu.clearBrowsingData")}
          data-tip={t("browser.menu.clearBrowsingData")}
          onClick={onClear}
        >
          <Icon name="trash" />
        </button>
      </div>
      <label className="browser-history-search">
        <Icon name="cxSearch" />
        <input
          ref={input}
          type="text"
          placeholder={t("browser.history.searchPlaceholder")}
          aria-label={t("browser.history.searchPlaceholder")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <div className="browser-history-list">
        {groups.length === 0 && (
          <div className="browser-popover-empty">
            {visits.length
              ? t("browser.history.noMatches")
              : t("browser.history.empty")}
          </div>
        )}
        {groups.map((group) => (
          <div key={group.day} className="browser-history-day">
            <div className="browser-history-day-label">{group.day}</div>
            {group.visits.map((visit) => (
              <div
                key={visit.url + visit.visitedAt}
                className="browser-history-row"
                role="button"
                tabIndex={0}
                title={visit.url}
                onClick={() => onOpen(visit.url)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") onOpen(visit.url);
                }}
              >
                <span className="browser-history-icon">
                  {visit.favicon ? (
                    <img src={visit.favicon} alt="" />
                  ) : (
                    <Icon name="globe" />
                  )}
                </span>
                <span className="browser-history-text">
                  <span className="browser-history-title">
                    {visit.title || displayUrl(visit.url)}
                  </span>
                  <span className="browser-history-url">
                    {displayUrl(visit.url)}
                  </span>
                </span>
                <span className="browser-history-time">
                  {(visit.visits ?? 1) > 1 && <span className="browser-history-count">{visit.visits}×</span>}
                  {formatTime(visit.visitedAt, {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </span>
                <button
                  type="button"
                  className="browser-history-remove"
                  aria-label={t("browser.history.removeItem", { label: visit.title || visit.url })}
                  onClick={(event) => {
                    event.stopPropagation();
                    onForget(visit.url);
                  }}
                >
                  <Icon name="close" />
                </button>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/** "Cancella dati di navigazione": what goes, for this chat's browser only. */
export function ClearDataDialog({
  onClear,
  onClose,
}: {
  onClear: (what: BrowserClearData) => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const [what, setWhat] = useState<BrowserClearData>({
    history: true,
    cookies: true,
    cache: true,
  });
  const [busy, setBusy] = useState(false);
  const rows: [keyof BrowserClearData, string][] = [
    ["history", t("browser.clearData.history")],
    ["cookies", t("browser.clearData.cookies")],
    ["cache", t("browser.clearData.cache")],
  ];
  return createPortal(
    <div
      className="cx-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form
        className="cx-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("browser.menu.clearBrowsingData")}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          void onClear(what).finally(() => setBusy(false));
        }}
      >
        <h2>{t("browser.menu.clearBrowsingData")}</h2>
        <p>{t("browser.clearData.description")}</p>
        {rows.map(([key, label]) => (
          <label key={key} className="cx-check">
            <input
              type="checkbox"
              checked={what[key]}
              onChange={(event) =>
                setWhat((w) => ({ ...w, [key]: event.target.checked }))
              }
            />
            {label}
          </label>
        ))}
        <div className="cx-dialog-actions">
          <button type="button" onClick={onClose} autoFocus>
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            className="is-primary"
            disabled={busy || (!what.history && !what.cookies && !what.cache)}
          >
            {t("browser.clearData.confirm")}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}

/** "Trova nella pagina": under the toolbar, Invio for the next match, ⇧Invio the previous. */
export function FindBar({
  tab,
  onFind,
  onStop,
}: {
  tab: BrowserTab;
  /** `again`: the next or previous match of the same text. */
  onFind: (text: string, forward: boolean, again: boolean) => void;
  onStop: () => void;
}) {
  const t = useT();
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const found = tab.find;
  return (
    <div className="browser-find" role="search" aria-label={t("browser.menu.findInPage")}>
      <div className="browser-find-box">
        <Icon name="cxSearch" />
        <input
          ref={input}
          type="text"
          aria-label={t("browser.menu.findInPage")}
          placeholder={t("browser.menu.findInPage")}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            onFind(event.target.value, true, false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              if (text) onFind(text, !event.shiftKey, true);
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onStop();
            }
          }}
        />
        <span className="browser-find-count" aria-live="polite">
          {text && found ? `${found.matches ? found.active : 0}/${found.matches}` : ""}
        </span>
        <span className="browser-find-sep" aria-hidden="true" />
        <button
          type="button"
          aria-label={t("browser.find.previous")}
          disabled={!text || !found?.matches}
          onClick={() => onFind(text, false, true)}
        >
          <Icon name="up" />
        </button>
        <button
          type="button"
          aria-label={t("browser.find.next")}
          disabled={!text || !found?.matches}
          onClick={() => onFind(text, true, true)}
        >
          <Icon name="down" />
        </button>
        <button type="button" aria-label={t("browser.find.close")} onClick={onStop}>
          <Icon name="close" />
        </button>
      </div>
    </div>
  );
}

/**
 * "Mostra la barra degli strumenti del dispositivo" (the canvas' board 04): the
 * preset, width × height, rotate, the scale the page is drawn at, and × to close
 * it. "Reattivo" lets the page fill the panel.
 */
export const DEVICE_PRESETS: { name: string; width: number; height: number }[] = [
  { name: "4K", width: 2560, height: 1440 },
  { name: "Laptop L", width: 1440, height: 900 },
  { name: "Laptop", width: 1024, height: 768 },
  { name: "Surface Pro 7", width: 912, height: 1368 },
  { name: "iPad Air", width: 820, height: 1180 },
  { name: "iPad Mini", width: 768, height: 1024 },
  { name: "Surface Duo", width: 540, height: 720 },
  { name: "iPhone 15 Pro Max", width: 430, height: 932 },
  { name: "Pixel 8", width: 412, height: 915 },
  { name: "iPhone 15 Pro", width: 393, height: 852 },
  { name: "Samsung Galaxy S24 Ultra", width: 384, height: 824 },
  { name: "iPhone SE", width: 375, height: 667 },
];
const clampSize = (n: number, min: number, max: number) =>
  Math.max(min, Math.min(max, Math.round(n)));

export function DeviceBar({
  tab,
  stage,
  onViewport,
  onClose,
}: {
  tab: BrowserTab;
  /** The room the page has, in CSS pixels: what "Reattivo" shows. */
  stage: { width: number; height: number };
  onViewport: (value: { width: number; height: number } | null) => void;
  onClose: () => void;
}) {
  const t = useT();
  const fixed = tab.viewport.mode === "fixed" ? tab.viewport : null;
  const width = fixed?.width ?? Math.round(stage.width),
    height = fixed?.height ?? Math.round(stage.height);
  const preset = fixed
    ? (DEVICE_PRESETS.find(
        (p) =>
          (p.width === fixed.width && p.height === fixed.height) ||
          (p.width === fixed.height && p.height === fixed.width),
      )?.name ?? "custom")
    : "responsive";
  const [draft, setDraft] = useState({ width: String(width), height: String(height) });
  useEffect(() => {
    setDraft({ width: String(width), height: String(height) });
  }, [width, height]);
  const commit = () => {
    const w = clampSize(Number(draft.width) || width, 320, 3840),
      h = clampSize(Number(draft.height) || height, 240, 2160);
    if (w !== width || h !== height || !fixed) onViewport({ width: w, height: h });
  };
  const scale =
    fixed && stage.width > 0 && stage.height > 0
      ? Math.min(1, stage.width / fixed.width, stage.height / fixed.height)
      : 1;
  const field = (key: "width" | "height", label: string) => (
    <input
      type="text"
      inputMode="numeric"
      aria-label={label}
      className="browser-device-field"
      value={draft[key]}
      onChange={(event) =>
        setDraft((d) => ({ ...d, [key]: event.target.value.replace(/\D/g, "") }))
      }
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        } else if (event.key === "Escape") {
          setDraft({ width: String(width), height: String(height) });
        }
      }}
    />
  );
  return (
    <div className="browser-device" role="toolbar" aria-label={t("browser.device.toolbar")}>
      <span className="browser-device-label">{t("browser.device.dimensions")}</span>
      <select
        className="browser-device-preset"
        aria-label={t("browser.device.preset")}
        value={preset}
        onChange={(event) => {
          const value = event.target.value;
          if (value === "responsive") onViewport(null);
          const p = DEVICE_PRESETS.find((d) => d.name === value);
          if (p) onViewport({ width: p.width, height: p.height });
        }}
      >
        <option value="responsive">{t("browser.device.responsive")}</option>
        {preset === "custom" && <option value="custom">{t("browser.device.custom")}</option>}
        {DEVICE_PRESETS.map((p) => (
          <option key={p.name} value={p.name}>
            {p.name}
          </option>
        ))}
      </select>
      {field("width", t("browser.device.width"))}
      <span className="browser-device-times">×</span>
      {field("height", t("browser.device.height"))}
      <button
        type="button"
        className="browser-device-button"
        aria-label={t("browser.device.rotate")}
        data-tip={t("browser.device.rotate")}
        onClick={() => onViewport({ width: clampSize(height, 320, 3840), height: clampSize(width, 240, 2160) })}
      >
        <Icon name="refresh" />
      </button>
      <span className="browser-device-zoom">{Math.round(scale * 100)}%</span>
      <span className="browser-device-spacer" />
      <button
        type="button"
        className="browser-device-button"
        aria-label={t("browser.device.close")}
        data-tip={t("common.close")}
        onClick={onClose}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}
