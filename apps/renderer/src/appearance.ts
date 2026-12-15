import { Cell, Client } from "@cadrega/client";
import { DEFAULT_THEMES, PANORAMICA_PRESETS, type Appearance, type WindowAppearance } from "@cadrega/contracts";
import { applyLanguagePreference, getLanguagePreference, getLocale } from "@cadrega/i18n";
import { applyChromeThemes } from "./chromeTheme";
import { inOtherWindow } from "./inWindow";
import { rememberLook, rememberedLook, showLook } from "./surfaces/firstLook";

export type GlassRegion = "sidebar" | "center" | "panels";
export const DEFAULT_APPEARANCE: Appearance = {
  theme: "dark",
  sidebar: { enabled: false, intensity: 40 },
  center: { enabled: false, intensity: 40 },
  panels: { enabled: false, intensity: 40 },
  menus: { enabled: true, intensity: 50 },
  font: "inter",
  themes: DEFAULT_THEMES,
  timelineIcons: false,
  canvasToolbar: "fancy",
  doubleCommand: true,
  movesetWalk: "sidebar",
  panoramica: { preset: "max", ...PANORAMICA_PRESETS.max },
  transcriptView: "reasoning",
  transcriptViews: {},
  planPlacement: "chat",
  providers: { order: [], colors: {}, hidden: [], subagentTint: false },
};
/** True where the window is backed by a native blur for glass surfaces to show. */
export const canShowGlass = () => !!window.cadregaDesktop?.translucent;

// None outside a page (a test's server render reads a store's state only).
const dark = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
/**
 * Writes the choice onto the page. A glass surface is its own colour at a lower
 * opacity plus a light CSS blur: intensity 0 is nearly solid, 100 is mostly the
 * desktop behind the window. Without a translucent window everything stays solid.
 */
export function applyAppearance(value: Appearance): "light" | "dark" {
  applyLanguagePreference(value.language);
  document.documentElement.lang = getLocale();
  const body = document.body,
    light =
      value.theme === "light" || (value.theme === "system" && !dark?.matches);
  body.classList.toggle("synara-light", light);
  document.documentElement.style.colorScheme = light ? "light" : "dark";
  void window.cadregaDesktop?.setTheme?.(value.theme);
  const glass = canShowGlass();
  let any = false;
  for (const region of ["sidebar", "center", "panels"] as const) {
    const on = glass && value[region].enabled,
      t = value[region].intensity / 100;
    any ||= on;
    body.classList.toggle(`glass-${region}`, on);
    body.style.setProperty(
      `--glass-${region}-fill`,
      `${Math.round(95 - 60 * t)}%`,
    );
    body.style.setProperty(
      `--glass-${region}-blur`,
      `${Math.round(2 + 22 * t)}px`,
    );
  }
  body.classList.toggle("is-translucent", any);
  // Menus blur the app beneath them, so they need no translucent window.
  const menus = value.menus.intensity / 100;
  body.classList.toggle("glass-menus", value.menus.enabled);
  body.style.setProperty("--glass-menus-fill", `${Math.round(96 - 24 * menus)}%`);
  body.style.setProperty("--glass-menus-blur", `${Math.round(8 + 32 * menus)}px`);
  body.dataset.font = value.font;
  applyChromeThemes(value.themes);
  body.classList.toggle("timeline-icons", value.timelineIcons);
  return light ? "light" : "dark";
}

/**
 * A page of another Computer hosted in this Mac's window (inWindow.ts `inOtherWindow`): THIS WINDOW'S
 * THEME IS THE ONLY AUTHORITY for its light and dark, told by the shell's context (surfaces/windowLook.ts
 * `thisWindowLook`, `useWindowLook`, which put this window's style on it too). No appearance store of such a page applies a look
 * of its own: not on the system's light or dark (which the window's own look moves: `applyAppearance`
 * sets the helper's theme, and every store's listener used to put Cadrega's default dark back), not on
 * that Computer's pushes, not on a load (that Computer's saved appearance is not asked). Each store's
 * `theme` follows the window's. This Mac's pages and the «Apri» window: as before.
 *
 * Its palette, font and glass are this window's too (the context's `appearance`, contracts look.ts
 * `windowAppearanceSchema`), over Cadrega's own for what is not said: the page paints as this Mac's
 * pages paint, never in Cadrega's default greys beside them. The stores' saved state stays Cadrega's
 * own: nothing of this Mac's appearance is ever written to that Computer's core.
 */
let windowTheme: "light" | "dark" | null = null;
const hostedStores = new Set<AppearanceStore>();
/** The appearance a page of another Computer paints itself with: this window's look over Cadrega's own. */
export function windowAppearance(theme: string | undefined, look?: WindowAppearance | null): Appearance {
  return {
    ...DEFAULT_APPEARANCE,
    ...look,
    themes: { ...DEFAULT_APPEARANCE.themes, ...look?.themes },
    theme: theme === "light" || theme === "dark" ? theme : DEFAULT_APPEARANCE.theme,
  };
}
export function applyWindowLook(theme: string | undefined, look?: WindowAppearance | null): "light" | "dark" {
  const appearance = windowAppearance(theme, look);
  const shown = applyAppearance(appearance);
  // This window's look, as the shell says it: the next page opens in it (surfaces/firstLook.ts).
  rememberLook(appearance);
  showLook();
  windowTheme = shown;
  for (const store of hostedStores) store.theme.set(shown);
  return shown;
}

export class AppearanceStore {
  /**
   * The look a page of this Mac last had (surfaces/firstLook.ts), until the core answers: the first
   * `apply` of `load` puts it back rather than Cadrega's default greys and dark (the grey flash of
   * a new tab). Nothing is saved from it: only the person's changes are written.
   */
  readonly state = new Cell<Appearance>(rememberedLook() ?? DEFAULT_APPEARANCE);
  /** The look applied is the person's (remembered, read from the core or changed here), not the default. */
  private known = this.state.get() !== DEFAULT_APPEARANCE;
  /** The theme actually on screen, with "system" resolved. Tools follow this. */
  readonly theme = new Cell<"light" | "dark">(windowTheme ?? "dark");
  /** A page of another Computer hosted here: it takes this window's look alone (`applyWindowLook`). */
  private readonly hosted = inOtherWindow();
  private loaded = false;
  private writing = Promise.resolve();
  private timer?: ReturnType<typeof setTimeout>;
  /** Saves on their way, and whether another page saved meanwhile. */
  private saving = 0;
  private stale = false;
  constructor(private client: Client) {
    if (this.hosted) {
      hostedStores.add(this);
      return;
    }
    dark?.addEventListener("change", () => this.apply());
    // Saved by another page (Settings in the window, the shell): this one takes
    // it. Its own save comes back too, and is already here.
    client.pushes.add((push) => {
      if (push.type !== "appearance" || push.clientId === client.transport.clientId) return;
      // A change of this page still waiting to be written wins: it is newer.
      if (this.timer !== undefined) return;
      // One on its way may have reached the core before or after it: read
      // which once it has.
      if (this.saving) this.stale = true;
      else this.take(push.appearance);
    });
  }
  /** A saved choice on the page. A core older than the renderer returns fewer
   * fields: the defaults stay for those. */
  private take(saved: Appearance) {
    this.state.set({
      ...DEFAULT_APPEARANCE,
      ...saved,
      providers: { ...DEFAULT_APPEARANCE.providers, ...saved.providers },
      themes: { ...DEFAULT_APPEARANCE.themes, ...saved.themes },
    });
    this.known = true;
    this.apply();
  }
  async load() {
    if (this.loaded || this.hosted) return;
    this.loaded = true;
    const before = this.state.get();
    this.apply();
    try {
      const saved = await this.client.request<Appearance | null>({
        method: "appearance.get",
      });
      // A newer push or a local edit can arrive while appearance.get is in flight.
      if (saved && this.state.get() === before) this.take(saved);
    } catch (error) {
      this.loaded = false;
      this.client.error.set(String(error));
      // No look to wait for: the page shows in what it has (surfaces/firstLook.ts).
      showLook();
    }
  }
  /** Reads the saved choice again: another view of the app may have changed it. */
  async reload() {
    await this.writing;
    this.loaded = false;
    await this.load();
  }
  private apply() {
    if (this.hosted) return;
    const state = this.state.get();
    // The preload already knows the language even when no palette was cached.
    this.theme.set(applyAppearance(this.known ? state : { ...state, language: getLanguagePreference() }));
    // The person's look on the page: kept for the next page to open in, and this one shows.
    if (this.known) {
      rememberLook(state);
      showLook();
    }
  }
  /** Sliders change many times a second: apply at once, write a moment later. */
  update(change: Partial<Appearance>) {
    // A page of another Computer hosted here (the one window's embedded view, a helper's page): its
    // look is this window's, and nothing is written to that Computer's core from it. Its store holds
    // this Mac's remembered look or Cadrega's own, never that Computer's: a save would put it there.
    if (this.hosted) return;
    const next = { ...this.state.get(), ...change };
    this.state.set(next);
    this.known = true;
    this.apply();
    clearTimeout(this.timer);
    const save = () => {
      this.timer = undefined;
      const appearance = this.state.get(),
        clientId = this.client.transport.clientId;
      this.saving++;
      this.writing = this.writing
        .then(async () => {
          await this.client.request({ method: "appearance.save", appearance, ...(clientId ? { clientId } : {}) });
        })
        .catch((error) => this.client.error.set(String(error)))
        .finally(() => {
          if (--this.saving || !this.stale || this.timer !== undefined) return;
          this.stale = false;
          void this.reload();
        });
    };
    // Persist a discrete language choice before Settings can close. Sliders still coalesce.
    if ("language" in change) save();
    else this.timer = setTimeout(save, 250);
  }
}
const stores = new WeakMap<Client, AppearanceStore>();
export function appearanceStore(client: Client) {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new AppearanceStore(client)));
  return store;
}
