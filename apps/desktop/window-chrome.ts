import type { BrowserWindowConstructorOptions, TitleBarOverlay } from "electron";

/**
 * The app's window's frame by platform (main.ts `openWindow`). macOS: as it always was, the
 * translucent window under its own traffic lights. Windows and Linux: the page still draws its own
 * titlebar (`titleBarStyle: "hidden"`), and the system's minimize, maximize and close are drawn
 * over its top right (Window Controls Overlay) in the theme's colours; or, asked with
 * CADREGA_WINDOW_FRAME=native (a Linux window manager or Wayland compositor that draws no overlay),
 * the system's own frame and titlebar. The page is told which (preload.ts `windowControls`), and
 * leaves no room for traffic lights that are not there (renderer windowChrome.ts, runtime.css).
 */
export type WindowControls = "mac" | "overlay" | "native";

/** The window's own controls on this platform: CADREGA_WINDOW_FRAME=native asks for the system's frame off macOS. */
export function windowControlsFor(platform: NodeJS.Platform, env: NodeJS.ProcessEnv = {}): WindowControls {
  if (platform === "darwin") return "mac";
  return env.CADREGA_WINDOW_FRAME === "native" ? "native" : "overlay";
}

/** The titlebar's height in the page (chrome.css: the rows under the titlebar are 50 px). */
export const TITLEBAR_HEIGHT = 50;
/** The page's ground in each theme, before its first frame (design.css's dark ground, theme-light's). */
const GROUND = { dark: "#141414", light: "#f9f9f9" };

/** The overlay's colours: on the page's own ground (transparent), its symbols in the theme's ink. */
export function titleBarOverlay(dark: boolean): TitleBarOverlay {
  return { color: "#00000000", symbolColor: dark ? "#e6e6e6" : "#1f1f1f", height: TITLEBAR_HEIGHT };
}

/** The switch that tells the window's preload which controls it has (additionalArguments). */
export const WINDOW_CONTROLS_SWITCH = "--cadrega-window-controls";

/** The controls a page's process was told (preload.ts), from its command line; none when not told. */
export function windowControlsOf(argv: readonly string[]): WindowControls | undefined {
  const value = argv.find((arg) => arg.startsWith(WINDOW_CONTROLS_SWITCH + "="))?.slice(WINDOW_CONTROLS_SWITCH.length + 1);
  return value === "mac" || value === "overlay" || value === "native" ? value : undefined;
}

/**
 * What the app's window takes by platform, beside its size and its page's preferences. On macOS
 * exactly what main.ts always gave it (vibrancy, a clear ground, the hidden titlebar, the traffic
 * lights at 18, 18). Elsewhere no transparency (a transparent window only bleeds there), the
 * theme's ground, no menu bar but on Alt, and the frame `windowControlsFor` chose.
 */
export function windowChrome(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, dark: boolean): Partial<BrowserWindowConstructorOptions> {
  const controls = windowControlsFor(platform, env);
  if (controls === "mac")
    return {
      vibrancy: "under-window" as const,
      visualEffectState: "followWindow" as const,
      backgroundColor: "#00000000",
      titleBarStyle: "hidden",
      trafficLightPosition: { x: 18, y: 18 },
    };
  const common = { backgroundColor: dark ? GROUND.dark : GROUND.light, autoHideMenuBar: true };
  if (controls === "native") return { ...common, frame: true };
  return { ...common, titleBarStyle: "hidden", titleBarOverlay: titleBarOverlay(dark) };
}

/** The window's page's process arguments: which controls it has (`windowControlsOf` reads them back). */
export function windowControlsArguments(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  return [`${WINDOW_CONTROLS_SWITCH}=${windowControlsFor(platform, env)}`];
}
