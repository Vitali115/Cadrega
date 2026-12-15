import { useState } from "react";
import type { UnifiedSnapshot } from "../../../packages/contracts/src/unified-window";
import { computerReach, viewWords } from "./mergedSidebar";
import { returnHere, showTarget, unifiedBridge, useOverlayWatch, useUnifiedBounds } from "./unifiedWindow";
import { useT } from "./i18n";

/**
 * The host's main pane while the one window shows another Computer (Windows and Linux): the bed the
 * embedded `WebContentsView` is placed over, the whole pane from its top (its rectangle said once a
 * frame at most). No band of its own over it: the Computer's page has its own header, the sidebar
 * says which Computer is shown and has «Apri in nuova finestra» and «Chiudi vista» in its menus,
 * any local row or New Chat comes back here, and the Riepilogo says where the chat is (Wave 10.1:
 * a second header over the page's was one too many). The bed says what the view cannot:
 * connecting, ended (with its ways out), or hidden by an overlay of the host. Drawn only while a
 * Computer is shown; nothing of it exists otherwise.
 */
export function UnifiedPane({ snap }: { snap: UnifiedSnapshot }) {
  const t = useT();
  const pin = snap.active.kind === "computer" ? snap.active.pin : null;
  const computer = pin ? snap.computers.find((c) => c.pin === pin) : undefined;
  const [bed, setBed] = useState<HTMLDivElement | null>(null);
  useUnifiedBounds(bed, !!pin);
  // Every menu, popover and dialog of the host hides the view while it is open.
  useOverlayWatch(!!pin);
  if (!pin) return null;
  const name = computer?.name ?? t("workspace.unified.computerFallback");
  const state = computer?.viewState ?? "starting";
  const bridge = unifiedBridge();
  const reach = computer ? computerReach(computer) : null;
  const openWindow = () => void bridge?.openInNewWindow(pin).catch(() => {});
  return (
    <div className="unified-pane" data-state={snap.overlayHidden ? "covered" : state} role="region" aria-label={t("workspace.unified.paneAria", { name })}>
      <div className="unified-pane-bed" ref={setBed}>
        {snap.overlayHidden ? (
          <p className="unified-pane-note is-quiet">{name}</p>
        ) : state === "starting" || state === "closed" ? (
          <p className="unified-pane-note" role="status">
            <span className="unified-pane-spinner" aria-hidden="true" />
            {computer ? viewWords({ ...computer, viewState: "starting" }) : t("workspace.unified.connecting")}
          </p>
        ) : state === "error" ? (
          <div className="unified-pane-error" role="alert">
            <p>{computer ? viewWords(computer) : t("workspace.unified.viewClosed")}</p>
            {reach?.reason && <p className="unified-pane-reason">{reach.reason}</p>}
            <div className="unified-pane-actions">
              <button type="button" className="unified-pane-button is-primary" disabled={!computer?.readable} onClick={() => void showTarget({ kind: "computer", pin })}>
                {t("common.retry")}
              </button>
              <button type="button" className="unified-pane-button" disabled={!computer?.readable} onClick={openWindow}>
                {t("workspace.unified.openInNewWindow")}
              </button>
              <button type="button" className="unified-pane-button" onClick={returnHere}>
                {t("workspace.unified.returnLocal")}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
