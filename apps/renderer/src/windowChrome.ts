/**
 * The window's own controls, as the desktop says them (apps/desktop/preload.ts `windowControls`,
 * apps/desktop/window-chrome.ts): macOS's traffic lights over the page's top left (`mac`), the
 * system's minimize, maximize and close over its top right (`overlay`, Windows and Linux), or the
 * system's own frame and titlebar (`native`). macOS's page is left exactly as it always was; on
 * Windows and Linux the root says which, and runtime.css keeps no room for traffic lights that are
 * not there and keeps the corner under the overlay clear.
 */
export type WindowControls = "mac" | "overlay" | "native";

export interface DesktopChrome {
  platform?: string;
  windowControls?: WindowControls;
}

/** The controls of the window this page is in: none said for a window that has no titlebar of the page's (the pill, the deck). */
export function windowControlsOf(desktop: DesktopChrome | undefined): WindowControls | undefined {
  if (!desktop) return undefined;
  if (desktop.windowControls) return desktop.windowControls;
  // A desktop that says no platform is the macOS one it always was.
  return !desktop.platform || desktop.platform === "darwin" ? "mac" : undefined;
}

/** The class the root takes on Windows and Linux (`window-controls-overlay`, `window-controls-native`); on macOS none. */
export function windowChromeClass(desktop: DesktopChrome | undefined): string | undefined {
  const controls = windowControlsOf(desktop);
  return controls && controls !== "mac" ? `window-controls-${controls}` : undefined;
}

/** Puts the class on the page's root, once, as the page starts (main.tsx). */
export function applyWindowChrome(root: { classList: { add(name: string): void } }, desktop: DesktopChrome | undefined) {
  const name = windowChromeClass(desktop);
  if (name) root.classList.add(name);
  return name;
}
