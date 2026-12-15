import { useState } from "react";
import type {
  BrowserDownload,
  BrowserDownloadAction,
} from "../../../packages/contracts/src/browser";
import { formatNumber, formatTime, t, useT } from "./i18n";
import { Popover } from "./Popover";
import { Icon } from "./ui";

const formatBytes = (n: number) =>
  n >= 1e9
    ? `${formatNumber(n / 1e9, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false })} GB`
    : n >= 1e6
      ? `${formatNumber(n / 1e6, n >= 1e7 ? { maximumFractionDigits: 0, useGrouping: false } : { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false })} MB`
      : n >= 1e3
        ? `${formatNumber(n / 1e3, n >= 1e4 ? { maximumFractionDigits: 0, useGrouping: false } : { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false })} kB`
        : `${n} B`;
const formatDownloadTime = (at: number) =>
  formatTime(at, {
    hour: "numeric",
    minute: "2-digit",
  });
/** One line under the file's name, as Codex writes it. */
export function downloadStatus(d: BrowserDownload) {
  const time = formatDownloadTime(d.endedAt ?? d.startedAt);
  if (d.state === "progressing")
    return d.total
      ? t("browser.downloads.status.progressingOf", {
          received: formatBytes(d.received),
          total: formatBytes(d.total),
          time,
        })
      : t("browser.downloads.status.progressing", {
          received: formatBytes(d.received),
          time,
        });
  if (d.state === "completed" && d.failed)
    return d.present
      ? t("browser.downloads.status.keptElsewhere", {
          path: d.kept ?? t("browser.downloads.status.hiddenFolder"),
          time,
        })
      : t("browser.downloads.status.keptMissing", { time });
  if (d.state === "completed")
    return d.present
      ? t("browser.downloads.status.completed", {
          size: formatBytes(d.received || d.total),
          time,
        })
      : t("browser.downloads.status.missing", {
          size: formatBytes(d.received || d.total),
          time,
        });
  if (d.state === "cancelled") return t("browser.downloads.status.cancelled", { time });
  return t("browser.downloads.status.interrupted", { time });
}

/**
 * «Download» under its button (BrowserView.tsx's popover): the files this browser saved, one
 * row each with what can be done to it, the folder at the top right. Shown by the browser's
 * view, and by the native shell's overlay under its own row (OverlaySurface.tsx).
 */
export function DownloadsPanel({
  downloads,
  onAction,
}: {
  downloads: BrowserDownload[];
  onAction: (value: BrowserDownloadAction) => void;
}) {
  const t = useT();
  const [downloadMenu, setDownloadMenu] = useState<{
    id: string;
    anchor: HTMLElement;
  } | null>(null);
  const download = (value: BrowserDownloadAction) => {
    setDownloadMenu(null);
    onAction(value);
  };
  return (
    <div
      className="browser-popover browser-downloads"
      role="dialog"
      aria-label={t("browser.downloads.title")}
    >
      <div className="browser-popover-head">
        <span>{t("browser.downloads.title")}</span>
        <button
          type="button"
          aria-label={t("browser.downloads.openFolder")}
          data-tip={t("browser.downloads.openFolder")}
          onClick={() => download({ action: "folder" })}
        >
          <Icon name="folderOpen" />
        </button>
      </div>
      {downloads.length === 0 && (
        <div className="browser-popover-empty">
          {t("browser.downloads.empty")}
        </div>
      )}
      {downloads.map((d) => (
        <div
          key={d.id}
          className={`browser-download ${d.state === "completed" && d.present ? "is-ready" : ""}`}
          onDoubleClick={() =>
            d.state === "completed" &&
            d.present &&
            download({ action: "open", id: d.id })
          }
        >
          <span className="browser-download-icon">
            <Icon name="file" />
          </span>
          <span className="browser-download-body">
            <span className="browser-download-name">{d.filename}</span>
            <span className="browser-download-status" title={d.failed}>{downloadStatus(d)}</span>
            {d.state === "progressing" && d.total > 0 && (
              <span className="browser-download-bar">
                <span
                  style={{
                    width: `${Math.min(100, (d.received / d.total) * 100)}%`,
                  }}
                />
              </span>
            )}
          </span>
          <span className="browser-download-more">
            <button
              type="button"
              aria-label={t("browser.downloads.moreActions")}
              aria-haspopup="menu"
              aria-expanded={downloadMenu?.id === d.id}
              onClick={(event) => {
                // Read now: React clears currentTarget once the handler returns.
                const anchor = event.currentTarget;
                setDownloadMenu((m) =>
                  m?.id === d.id ? null : { id: d.id, anchor },
                );
              }}
            >
              <Icon name="more" />
            </button>
            {downloadMenu?.id === d.id && (
              <Popover
                anchor={downloadMenu.anchor}
                onClose={() => setDownloadMenu(null)}
                width={210}
                label={t("browser.downloads.actionsMenu")}
                role="menu"
                placement="below"
                className="browser-download-menu"
              >
                {d.state === "completed" && d.present && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className="menu-item"
                      onClick={() => download({ action: "open", id: d.id })}
                    >
                      <span className="menu-label">{t("common.open")}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="menu-item"
                      onClick={() => download({ action: "show", id: d.id })}
                    >
                      <span className="menu-label">{t("browser.downloads.showInFinder")}</span>
                    </button>
                  </>
                )}
                {d.state === "progressing" && (
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    onClick={() => download({ action: "cancel", id: d.id })}
                  >
                    <span className="menu-label">{t("common.cancel")}</span>
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => download({ action: "remove", id: d.id })}
                >
                  <span className="menu-label">{t("browser.downloads.removeFromList")}</span>
                </button>
              </Popover>
            )}
          </span>
        </div>
      ))}
    </div>
  );
}
