import { afterEach, expect, it, vi } from "vitest";

// A page of another Computer hosted in this Mac's window: THIS window's theme is the only authority
// for its light and dark (appearance.ts `applyWindowLook`). The cause found on the composer page: the
// window's look set the helper's theme (`setTheme`), the system's light or dark changed with it, and
// every appearance store of the page put Cadrega's default dark back on that change. Stand-ins: the
// page's body, the system's preference, and the helper's `setTheme`, which moves that preference as
// Electron's nativeTheme does.
// The palettes the page's stylesheets are repainted with (chromeTheme.ts), as the page was told them.
const painted: unknown[] = [];
vi.mock("../chromeTheme", () => ({ applyChromeThemes: (themes: unknown) => void painted.push(themes) }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  painted.length = 0;
});

async function page(inWindow: boolean) {
  const classes = new Set<string>();
  const properties = new Map<string, string>();
  const dataset: Record<string, string> = {};
  const listeners = new Set<() => void>();
  let systemLight = false;
  const query = {
    get matches() {
      return !systemLight;
    },
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
  };
  const setTheme = vi.fn(async (theme: string) => {
    const light = theme === "light";
    if (light === systemLight) return;
    systemLight = light;
    for (const listener of [...listeners]) listener();
  });
  vi.stubGlobal("matchMedia", () => query);
  vi.stubGlobal("window", { cadregaDesktop: { inWindow, setTheme } });
  vi.stubGlobal("document", {
    body: { classList: { toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)) }, style: { setProperty: (name: string, value: string) => void properties.set(name, value) }, dataset },
    documentElement: { style: {} },
  });
  const appearance = await import("../appearance");
  const pushes = new Set<(push: unknown) => void>();
  const request = vi.fn(async () => ({ ...appearance.DEFAULT_APPEARANCE, theme: "dark" }));
  const client = { pushes, transport: { clientId: "page" }, request, error: { set() {} } } as never;
  return { appearance, client, classes, properties, dataset, pushes, request, setTheme, listeners };
}

it("a page of another Computer hosted here: the window's light stays, whatever the page's appearance stores", async () => {
  const p = await page(true);
  // A store made before the look is told (the composer's providers, its transcript views…).
  const early = p.appearance.appearanceStore(p.client);
  expect(p.appearance.applyWindowLook("light")).toBe("light");
  // The helper's theme moved the system's preference: no store put the default dark back.
  expect(p.setTheme).toHaveBeenLastCalledWith("light");
  expect(p.classes.has("synara-light")).toBe(true);
  expect(early.theme.get(), "a store's theme follows the window's").toBe("light");
  // A store made after the look is told starts from it.
  const late = p.appearance.appearanceStore({ ...(p.client as object), pushes: new Set() } as never);
  expect(late.theme.get()).toBe("light");
  // That Computer's saved appearance is not asked, nor taken when it pushes one.
  await early.load();
  expect(p.request).not.toHaveBeenCalled();
  for (const push of p.pushes) push({ type: "appearance", clientId: "elsewhere", appearance: { ...p.appearance.DEFAULT_APPEARANCE, theme: "dark" } });
  expect(p.classes.has("synara-light")).toBe(true);
  // Back to dark when the window says so.
  expect(p.appearance.applyWindowLook("dark")).toBe("dark");
  expect(p.classes.has("synara-light")).toBe(false);
  expect(early.theme.get()).toBe("dark");
});

it("this Mac's pages, as before: the store follows the system and reads this Mac's appearance", async () => {
  const p = await page(false);
  const store = p.appearance.appearanceStore(p.client);
  await store.load();
  expect(p.request).toHaveBeenCalledWith({ method: "appearance.get" });
  // The system turning light: the store applies its own (dark) appearance again, as it always has.
  void (window as unknown as { cadregaDesktop: { setTheme(t: string): Promise<void> } }).cadregaDesktop.setTheme("light");
  expect(p.classes.has("synara-light")).toBe(false);
  expect(store.theme.get()).toBe("dark");
});

/** This Mac's palette of the dark mode, as the person set it by hand (Settings › Appearance › Theme). */
const notte = { preset: "custom", accent: "#339cff", surface: "#0d0d0d", ink: "#dedede", contrast: 50 };

it("a page of another Computer hosted here paints with this window's palette, font and glass; nothing is written to that Computer", async () => {
  const p = await page(true);
  const store = p.appearance.appearanceStore(p.client);
  const { DEFAULT_THEMES } = await import("@cadrega/contracts");
  // The window's appearance as the shell tells it (contracts look.ts `windowAppearanceSchema`).
  p.appearance.applyWindowLook("dark", { themes: { dark: notte }, font: "system", menus: { enabled: true, intensity: 100 }, timelineIcons: true });
  // Its stylesheets repainted with this Mac's dark palette; the light mode not said: Cadrega's own.
  expect(painted.at(-1)).toEqual({ dark: notte, light: DEFAULT_THEMES.light });
  expect(p.dataset.font).toBe("system");
  expect(p.properties.get("--glass-menus-blur")).toBe("40px");
  expect(p.classes.has("timeline-icons")).toBe(true);
  expect(p.classes.has("synara-light")).toBe(false);
  // The store's saved state stays Cadrega's own: a write from this page could never carry this Mac's palette there.
  expect(store.state.get()).toEqual(p.appearance.DEFAULT_APPEARANCE);
  expect(p.request).not.toHaveBeenCalled();
  // None said (a shell older than the word) or none saved (null): Cadrega's own again.
  p.appearance.applyWindowLook("dark", null);
  expect(painted.at(-1)).toEqual(DEFAULT_THEMES);
  expect(p.dataset.font).toBe("inter");
  expect(p.classes.has("timeline-icons")).toBe(false);
  p.appearance.applyWindowLook("light");
  expect(painted.at(-1)).toEqual(DEFAULT_THEMES);
});

it("the appearance a page of another Computer paints with: this window's look over Cadrega's own, its light or dark the window's", async () => {
  const p = await page(true);
  const { DEFAULT_APPEARANCE, windowAppearance } = p.appearance;
  expect(windowAppearance("light", undefined)).toEqual({ ...DEFAULT_APPEARANCE, theme: "light" });
  expect(windowAppearance(undefined, null)).toEqual({ ...DEFAULT_APPEARANCE, theme: DEFAULT_APPEARANCE.theme });
  const told = windowAppearance("dark", { themes: { dark: notte }, sidebar: { enabled: false, intensity: 100 } });
  expect(told.themes).toEqual({ ...DEFAULT_APPEARANCE.themes, dark: notte });
  expect(told.sidebar).toEqual({ enabled: false, intensity: 100 });
  // What the look never carries stays Cadrega's own: the views, the providers, the moveset.
  expect(told.transcriptView).toBe(DEFAULT_APPEARANCE.transcriptView);
  expect(told.providers).toEqual(DEFAULT_APPEARANCE.providers);
  expect(told.doubleCommand).toBe(DEFAULT_APPEARANCE.doubleCommand);
});
