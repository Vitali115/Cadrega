import { z } from "zod";

/**
 * The look of Settings › Appearance that a page paints itself with: the glass of each region, the
 * font and the chrome's own colours. Kept apart from index.ts, which re-exports it, so the shell's
 * contract (shell.ts) can read it too: index.ts re-exports shell.ts, and its own body runs after it.
 */

/** One glass surface: whether the window's blur shows through, and how much. */
export const glassSchema = z.object({
  enabled: z.boolean().default(false),
  intensity: z.number().min(0).max(100).default(40),
});
const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
/** One mode's colours, as Codex keeps them: the surface, the ink written on it,
 * the accent, and how far apart the surfaces sit. Every grey of the interface
 * is placed between surface and ink; the blues take the accent. */
export const chromeThemeSchema = z.object({
  /** The preset it started from ("custom" once a colour is changed by hand). */
  preset: z.string().max(40).default("cadrega"),
  accent: hexColorSchema,
  surface: hexColorSchema,
  ink: hexColorSchema,
  contrast: z.number().min(0).max(100).default(50),
});
export type ChromeTheme = z.infer<typeof chromeThemeSchema>;
/** Cadrega's own colours, the dark stylesheets and the light theme derived from
 * them: with these the interface paints exactly as written. */
export const CADREGA_THEMES: { dark: ChromeTheme; light: ChromeTheme } = {
  dark: { preset: "cadrega", accent: "#339cff", surface: "#141414", ink: "#dedede", contrast: 50 },
  light: { preset: "cadrega", accent: "#339cff", surface: "#f9f9f9", ink: "#212121", contrast: 50 },
};
/** First-run colours. CADREGA_THEMES remains the stylesheet baseline. */
export const CADREGA_DARK_PRO: ChromeTheme = { ...CADREGA_THEMES.dark, preset: "cadrega-dark-pro", surface: "#0a0a0a" };
export const DEFAULT_THEMES = { dark: CADREGA_DARK_PRO, light: CADREGA_THEMES.light };
/** The interface font. Inter is bundled; "system" is the Mac's own, SF Pro. */
export const uiFontSchema = z.enum(["inter", "system"]);
export type UiFont = z.infer<typeof uiFontSchema>;

export const languagePreferenceSchema = z.enum(["system", "it", "en", "es", "zh-CN", "pt-BR", "fr", "de", "ja", "ko", "pl", "ru", "sv"]);
export type LanguagePreference = z.infer<typeof languagePreferenceSchema>;

/**
 * Contract T1, the appearance part: what of THIS Mac's Settings › Appearance a page of another
 * Computer drawn in this window paints itself with (renderer surfaces/windowLook.ts), as this Mac's
 * own pages paint themselves with it (appearance.ts `applyAppearance`): the palette of each mode
 * (`themes`, Settings › Appearance › Theme), the font, the glass of each region and of the menus, the
 * timeline's icons. Never that Computer's: its appearance is not asked. Its light or dark is the
 * context's `theme`, its style the context's `style`. What is left out keeps Cadrega's own.
 */
export const windowAppearanceSchema = z
  .object({
    language: languagePreferenceSchema.optional().catch(undefined),
    sidebar: glassSchema,
    center: glassSchema,
    panels: glassSchema,
    menus: glassSchema,
    font: uiFontSchema,
    themes: z.object({ dark: chromeThemeSchema, light: chromeThemeSchema }).partial(),
    timelineIcons: z.boolean(),
  })
  .partial();
export type WindowAppearance = z.infer<typeof windowAppearanceSchema>;
