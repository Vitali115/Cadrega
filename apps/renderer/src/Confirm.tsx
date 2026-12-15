import { useT } from "./i18n";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * A yes/no question in Cadrega's dialog (`cx-dialog`, the Bots' `bp-confirm` body): the Bots'
 * deletions, an Artefatti canvas's «Elimina». Its own module so a page that asks one does not load
 * the Bot panel.
 */
export function Confirm({
  title,
  body,
  action,
  busy,
  danger = true,
  onCancel,
  onConfirm,
}: {
  title: string;
  body?: ReactNode;
  action: string;
  busy?: boolean;
  danger?: boolean;
  onCancel(): void;
  onConfirm(): void;
}) {
  const t = useT();
  return createPortal(
    <div
      className="cx-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div
        className="cx-dialog bp-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !busy) {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
      >
        <h2>{title}</h2>
        {body && <p className="bp-confirm-body">{body}</p>}
        <div className="cx-dialog-actions">
          <button type="button" onClick={onCancel} disabled={busy}>
            {t("chat.shared.cancel")}
          </button>
          <button type="button" className={danger ? "is-danger" : "is-primary"} autoFocus disabled={busy} onClick={onConfirm}>
            {action}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
