import { useT } from "./i18n";
import type { KeyboardEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./ui";

/**
 * A yes/no question in Cadrega's dialog (`cx-dialog`): the Bots' deletions, an Artefatti canvas's
 * «Elimina». Its own module so a page that asks one does not load the Bot panel.
 *
 * One grammar for every confirmation (cx.css `.cx-confirm`): the signal in the margin, a glyph in
 * the colour of what is asked (red for what cannot be taken back, neutral for a choice); the title
 * and the words; two capsules, «Annulla» raised and holding the focus when the sheet opens, so
 * Return alone never does what cannot be undone, then the one answer (red only when it destroys).
 * Esc cancels, Tab and the arrows move between the two.
 */
export function Confirm({
  title,
  body,
  action,
  busy,
  danger = true,
  icon,
  onCancel,
  onConfirm,
}: {
  title: string;
  body?: ReactNode;
  action: string;
  busy?: boolean;
  danger?: boolean;
  /** The signal's glyph (an `Icon` name): that of the control that asked. Absent, a warning or a note. */
  icon?: string;
  onCancel(): void;
  onConfirm(): void;
}) {
  const t = useT();
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" && !busy) {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
      return;
    }
    if (e.key !== "Tab" && e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    // A modal sheet: the focus stays on its two capsules.
    const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(".cx-dialog-actions button:not(:disabled)")];
    if (!buttons.length) return;
    e.preventDefault();
    e.stopPropagation();
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const back = e.key === "ArrowLeft" || (e.key === "Tab" && e.shiftKey);
    buttons[(at + (back ? buttons.length - 1 : 1)) % buttons.length]?.focus();
  };
  return createPortal(
    <div
      className="cx-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div className="cx-dialog cx-confirm bp-confirm" data-tone={danger ? "danger" : "neutral"} role="alertdialog" aria-modal="true" aria-label={title} onKeyDown={onKeyDown}>
        <span className="cx-confirm-signal" aria-hidden="true">
          <Icon name={icon ?? (danger ? "alert" : "info")} />
        </span>
        <h2>{title}</h2>
        {body && <p className="cx-confirm-body bp-confirm-body">{body}</p>}
        <div className="cx-dialog-actions">
          <button type="button" autoFocus onClick={onCancel} disabled={busy}>
            {t("chat.shared.cancel")}
          </button>
          <button type="button" className={danger ? "is-danger" : "is-primary"} disabled={busy} onClick={onConfirm}>
            {action}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
