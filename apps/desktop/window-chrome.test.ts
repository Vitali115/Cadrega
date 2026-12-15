import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TITLEBAR_HEIGHT, titleBarOverlay, windowChrome, windowControlsArguments, windowControlsFor, windowControlsOf } from "./window-chrome";
import { applyWindowChrome, windowChromeClass, windowControlsOf as pageControls } from "../renderer/src/windowChrome";

describe("the app's window's frame", () => {
  it("is macOS's exactly as it was: vibrancy, a clear ground, the hidden titlebar, the traffic lights at 18, 18", () => {
    expect(windowChrome("darwin", { CADREGA_WINDOW_FRAME: "native" }, true)).toEqual({
      vibrancy: "under-window",
      visualEffectState: "followWindow",
      backgroundColor: "#00000000",
      titleBarStyle: "hidden",
      trafficLightPosition: { x: 18, y: 18 },
    });
    expect(windowControlsFor("darwin", { CADREGA_WINDOW_FRAME: "native" })).toBe("mac");
  });

  it("on Windows and Linux draws the system's controls over the page's titlebar, in the theme's colours", () => {
    for (const platform of ["win32", "linux"] as const) {
      const dark = windowChrome(platform, {}, true);
      expect(dark).toEqual({ backgroundColor: "#141414", autoHideMenuBar: true, titleBarStyle: "hidden", titleBarOverlay: { color: "#00000000", symbolColor: "#e6e6e6", height: TITLEBAR_HEIGHT } });
      // Nothing of macOS's alone, and no transparent window.
      for (const mac of ["vibrancy", "visualEffectState", "trafficLightPosition", "transparent"]) expect(dark).not.toHaveProperty(mac);
      const light = windowChrome(platform, {}, false);
      expect(light.backgroundColor).toBe("#f9f9f9");
      expect(light.titleBarOverlay).toEqual(titleBarOverlay(false));
      expect(titleBarOverlay(false).symbolColor).toBe("#1f1f1f");
      expect(windowControlsFor(platform, {})).toBe("overlay");
    }
  });

  it("takes the system's own frame when asked (CADREGA_WINDOW_FRAME=native), for a window manager that draws no overlay", () => {
    const native = windowChrome("linux", { CADREGA_WINDOW_FRAME: "native" }, true);
    expect(native).toEqual({ backgroundColor: "#141414", autoHideMenuBar: true, frame: true });
    expect(native).not.toHaveProperty("titleBarStyle");
    expect(windowControlsFor("win32", { CADREGA_WINDOW_FRAME: "native" })).toBe("native");
    expect(windowControlsFor("linux", { CADREGA_WINDOW_FRAME: "other" })).toBe("overlay");
  });

  it("tells the page which controls it has, and the preload reads them back", () => {
    expect(windowControlsArguments("win32", {})).toEqual(["--cadrega-window-controls=overlay"]);
    expect(windowControlsArguments("linux", { CADREGA_WINDOW_FRAME: "native" })).toEqual(["--cadrega-window-controls=native"]);
    expect(windowControlsOf(["/electron", "--type=renderer", "--cadrega-window-controls=overlay"])).toBe("overlay");
    expect(windowControlsOf(["--cadrega-window-controls=native"])).toBe("native");
    expect(windowControlsOf(["--cadrega-window-controls=other"])).toBeUndefined();
    expect(windowControlsOf([])).toBeUndefined();
  });
});

describe("the page's titlebar (renderer windowChrome.ts)", () => {
  it("leaves macOS's page as it was, and marks Windows' and Linux's", () => {
    expect(windowChromeClass({ platform: "darwin", windowControls: "mac" })).toBeUndefined();
    // A desktop that says no platform is the macOS one, and a browser page has no desktop.
    expect(windowChromeClass({})).toBeUndefined();
    expect(windowChromeClass(undefined)).toBeUndefined();
    expect(pageControls({ platform: "darwin" })).toBe("mac");
    expect(windowChromeClass({ platform: "win32", windowControls: "overlay" })).toBe("window-controls-overlay");
    expect(windowChromeClass({ platform: "linux", windowControls: "native" })).toBe("window-controls-native");
    // A window of the desktop without a titlebar of the page's (the pill, the deck): nothing.
    expect(windowChromeClass({ platform: "linux" })).toBeUndefined();
    const added: string[] = [];
    expect(applyWindowChrome({ classList: { add: (name) => added.push(name) } }, { platform: "win32", windowControls: "overlay" })).toBe("window-controls-overlay");
    expect(applyWindowChrome({ classList: { add: (name) => added.push(name) } }, { platform: "darwin", windowControls: "mac" })).toBeUndefined();
    expect(added).toEqual(["window-controls-overlay"]);
  });

  it("hides the traffic lights' room and keeps the overlay's corner clear only under those classes", () => {
    const css = readFileSync(join(__dirname, "../renderer/src/runtime.css"), "utf8");
    const rules = css.slice(css.indexOf("html.window-controls-overlay .traffic-lights"));
    expect(rules).toMatch(/html\.window-controls-overlay \.traffic-lights,\s*html\.window-controls-native \.traffic-lights \{\s*display: none;/);
    expect(rules).toContain("env(titlebar-area-x, 0px)");
    expect(rules).toContain("env(titlebar-area-width, 100vw)");
    // Every rule of the block is scoped to one of the two classes: macOS's page takes none.
    for (const selector of rules.match(/^[^\s{}][^{}]*\{/gm) ?? []) expect(selector, selector).toMatch(/^html\.window-controls-(overlay|native)/);
  });
});
