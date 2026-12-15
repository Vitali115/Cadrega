import { appearanceSchema, type Appearance } from "@cadrega/contracts";

/**
 * A new page of the native shell (a panel's «Nuova scheda», a chat's Immagini, a Bot's page) is
 * on screen from its first frame (shell-host.ts `ready-to-show`), but the person's look reached it
 * only once its core answered `appearance.get`: until then it painted in Cadrega's own greys and in
 * dark, #141414 over a #050505 palette, dark over a light window, for a quarter of a second.
 *
 * Two things make its first frame the window's:
 * - The look it last had is kept on this Mac (`rememberLook`, in the pages' shared storage of
 *   this core) and put on a new page before React mounts (`rememberedLook`, main.tsx): language, light or
 *   dark, palette, font and glass are there at its first frame. The core's answer then replaces it,
 *   so a look changed elsewhere is never kept.
 * - Until a look is on it, the page is clear (index.html, `LOOKED`): the shell's own ground, which
 *   GPUI already paints in the window's palette, shows under it instead of the stylesheets' grey.
 *   The look opens it (`showLook`): the one remembered at once, else the core's answer, else a
 *   bounded moment (`LOOK_WITHIN_MS`), so a page whose core does not answer is never kept unseen.
 */
export const LOOK_KEY = "cadrega.surface.look";
/** On `<html>` once a look is on the page: index.html keeps the page clear without it. */
export const LOOKED = "cadrega-looked";
/** How long a page with no look remembered waits for its core's before it shows anyway. */
export const LOOK_WITHIN_MS = 1200;

type LookStorage = Pick<Storage, "getItem" | "setItem">;
const storage = (): LookStorage | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null; // storage refused (a sandboxed page): nothing kept, nothing read
  }
};

/** The look on screen, for the next page to open in it. */
export function rememberLook(look: Appearance, kept: LookStorage | null = storage()) {
  try {
    kept?.setItem(LOOK_KEY, JSON.stringify(look));
  } catch {
    // Storage full or refused: the next page waits for its core, as before.
  }
}

/** The look a page last had on this Mac, or none (never one kept, or one no longer readable). */
export function rememberedLook(kept: LookStorage | null = storage()): Appearance | null {
  try {
    const text = kept?.getItem(LOOK_KEY);
    if (!text) return null;
    const parsed = appearanceSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The page has its look: index.html's clear ground goes, and its content shows. */
export function showLook(root: { classList?: Pick<DOMTokenList, "add"> } | null | undefined = typeof document === "undefined" ? null : document.documentElement) {
  root?.classList?.add(LOOKED);
}

/**
 * Before a page mounts (main.tsx). A page that is not one of the shell's own drawn surfaces (the
 * app's window, a clear piece the shell draws under) is shown at once, as before. One of them takes
 * the look remembered, if any, and shows; with none it waits for its core's (`AppearanceStore`
 * calls `showLook`) at most `LOOK_WITHIN_MS`. `apply` puts a look on the page (appearance.ts
 * `applyAppearance`), given here so this module stays free of the page's stores.
 */
export function firstLook(
  gated: boolean,
  apply: (look: Appearance) => unknown,
  options: { kept?: LookStorage | null; show?: () => void; later?: (run: () => void, ms: number) => unknown } = {},
): "shown" | "remembered" | "waiting" {
  const show = options.show ?? (() => showLook());
  if (!gated) {
    show();
    return "shown";
  }
  const look = rememberedLook(options.kept === undefined ? storage() : options.kept);
  if (look) {
    apply(look);
    show();
    return "remembered";
  }
  (options.later ?? ((run, ms) => setTimeout(run, ms)))(show, LOOK_WITHIN_MS);
  return "waiting";
}
