import { mergeContext, parseSurface, shellBridge } from "./protocol";
import { chooseMainField } from "./chosenField";
import { watchEmptyClicks } from "./emptyClick";
import { surfaceContext } from "./context";

/** What the shell last said this surface is for (context.ts). */
export { surfaceContext };

/**
 * This page as a surface of the native shell (docs/shell.md): what it mounts, null
 * for the app's whole window. Read before the client starts: it takes the token and
 * tidies the address, query and all; loaded again, the page has it from what the helper
 * made its window for (preload.ts `query`).
 */
export const SIDE_COMPOSER = new URLSearchParams(window.cadregaDesktop?.shell?.query ?? location.search).get("side") === "1";
export const SURFACE = parseSurface(location.search) ?? parseSurface(window.cadregaDesktop?.shell?.query ?? "");

/** The window, through Electron's helper; with no shell, a stand-in that logs. */
export const shell = shellBridge(window.cadregaDesktop?.shell);

const choose = SURFACE && shell.present && !SIDE_COMPOSER && (SURFACE.surface === "composer" || SURFACE.surface === "chat")
  ? chooseMainField(document, SURFACE, (choice, focused) => void shell.request({ action: "composer.chosen", ...choice, focused }).catch(() => {}))
  : undefined;
let renderedFront: string | null = null;

/** The front whose footer React just committed, including a question in place of its field. */
export function fieldRendered(front: string | null) {
  renderedFront = front;
  choose?.(surfaceContext.get().fieldChoice, front);
}

if (SURFACE) {
  shell.onContext((context) => {
    surfaceContext.set(mergeContext(surfaceContext.get(), context));
    if (context.fieldChoice) choose?.(surfaceContext.get().fieldChoice, renderedFront);
  });
}

// A click on nothing in a chat's page, its composer or a tab: the shell opens the Panoramica
// (emptyClick.ts). Window-wide layers, islands and the Bots' pages keep every click their own.
if (SURFACE && shell.present && ["chat", "composer", "tab"].includes(SURFACE.surface))
  watchEmptyClicks(() => void shell.request({ action: "empty.click" }).catch(() => {}));

/** Surfaces are pages of one origin: what one writes in another's composer goes by this channel. */
export const FILL_CHANNEL = "cadrega-surface-fills";
