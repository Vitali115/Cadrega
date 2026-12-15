import { useEffect } from "react";
import { flatStyle, styleSheet, visualStyleSheet, type StyleDoc, type WindowAppearance } from "@cadrega/contracts";
import { applyWindowLook, windowAppearance } from "../appearance";
import { putStyleSheet } from "../styles/store";
import { visualGate } from "../visual/visualGate";

/**
 * The look of a page of another Computer inside this Mac's window (contract T1, the product line:
 * «tema, stile e zoom restano quelli di questo Mac anche sulle chat dell'altro Computer»): the
 * composer page, the Riepilogo's popover, the tabs (Media, Subagenti, the browser viewer), the Bot's
 * pages.
 *
 * All of it is THIS window's, as the shell tells it in the page's context, and nothing else:
 * - its light or dark (`theme`), over Cadrega's own appearance (appearance.ts `applyWindowLook`,
 *   the only authority for the page's light and dark);
 * - its palette, font and glass (`appearance`, Settings › Appearance, the shell's
 *   `model.appearance`): the page's greys and accent are this Mac's (chromeTheme.ts), as on this
 *   Mac's own pages beside it. None (null) or none said (a shell older than the word): Cadrega's own;
 * - its style (`style`, Settings › Stili, the shell's `model.style`), put on the page exactly as
 *   `styleStore` puts a core's on this Mac's pages (the same element, styles/store.ts
 *   `putStyleSheet`). None (null), none said (a shell older than the word) or one that could not
 *   be read: Flat, so a sheet that came with the page from that Computer's core (server.ts writes
 *   its own style in the page) is taken away, never kept;
 * - the visual blocks' palette and font, from the same appearance (`visualStyleSheet`), as
 *   `useVisualTheme` gives them on this Mac's pages.
 * It takes no client: that Computer's appearance and style (the page's core) are never asked. The
 * zoom is this window's already: the helper sets it from the shell's `surface.zoom`.
 */
export function thisWindowLook(theme: string | undefined, style?: StyleDoc | null, appearance?: WindowAppearance | null) {
  const shown = applyWindowLook(theme, appearance);
  putStyleSheet(styleSheet(style ?? flatStyle()));
  visualGate.setTheme(visualStyleSheet(windowAppearance(shown, appearance)));
}

/** `thisWindowLook` as a page's hook: again whenever the window's theme, style or appearance changes. */
export function useWindowLook(theme: string | undefined, style?: StyleDoc | null, appearance?: WindowAppearance | null) {
  useEffect(() => thisWindowLook(theme, style, appearance), [theme, style, appearance]);
}
