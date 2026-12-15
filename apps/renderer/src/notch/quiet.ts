import { useEffect, useState } from "react";
import { trackLayout } from "../chatOverlay";

/**
 * What the island makes way for (docs/notch.md, «Layers»): a menu, a list that drops down, a
 * popover menu, a modal confirmation — never the Settings page, which is a page, not a question
 * (`.runtime-catalog`). Measured in the real web window on 18 November: the pill alone covered
 * the Usage menu's first row, and an alert card opened by itself over «Eliminare…?».
 */
export const NOTCH_YIELDS =
  '[role="menu"], [role="listbox"], [role="alertdialog"], [role="dialog"][aria-modal="true"]:not(.runtime-catalog), dialog[open], .menu[role], [data-occludes]';

/** Whether this page shows something the island makes way for. */
export const notchYields = () => typeof document !== "undefined" && !!document.querySelector(NOTCH_YIELDS);

/**
 * The web window's own answer, kept as the page changes (the same watch the native pages run for
 * their `occluded` report, chatOverlay.ts `trackLayout`: nothing at rest, one look per frame that
 * changed the page).
 */
export function useNotchYields() {
  const [yields, setYields] = useState(false);
  useEffect(() => trackLayout([], () => setYields(notchYields())), []);
  return yields;
}
