import type { BotColor, BotShape } from "@cadrega/contracts";
import { t } from "../i18n";

/** The eleven palette colours; "original" is a character's official look instead. */
export type PaletteColor = Exclude<BotColor, "original">;

const swatch = (light: string, dark: string) => ({ ink: { light, dark } });
/** A Bot's body colour in each theme: the front face's; the other faces are its tones (cubo/). */
export const COLOR_BY_ID = {
  black: swatch("#233039", "#dce6ea"),
  brown: swatch("#8f654b", "#bb9475"),
  red: swatch("#bc4754", "#e27179"),
  orange: swatch("#bd6132", "#e9915e"),
  yellow: swatch("#a07c20", "#e6bf60"),
  green: swatch("#398162", "#72b18c"),
  cyan: swatch("#25868c", "#67bcc5"),
  blue: swatch("#397ba9", "#75acd2"),
  violet: swatch("#795da2", "#ae91d6"),
  magenta: swatch("#ac537e", "#d18cad"),
  gray: swatch("#727d83", "#acb6bd"),
} satisfies Record<PaletteColor, ReturnType<typeof swatch>>;

export const BOT_INK = Object.fromEntries(
  (["dark", "light"] as const).map(theme => [theme,
    Object.fromEntries(Object.entries(COLOR_BY_ID).map(([id, color]) => [id, color.ink[theme]])),
  ]),
) as Record<"dark" | "light", Record<PaletteColor, string>>;

export const isLight = () => typeof document !== "undefined" && document.body.classList.contains("synara-light");
/**
 * Calls `onChange` each time the theme turns (`body.synara-light` comes or goes, appearance.ts),
 * once per turn; the answer stops watching. What CSS draws follows the class by itself
 * (`light-dark()`); what is baked into pixels (the GPU faces) is told here.
 */
export function watchLight(onChange: (light: boolean) => void): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined" || !document.body) return () => {};
  let last = isLight();
  const observer = new MutationObserver(() => {
    const now = isLight();
    if (now === last) return;
    last = now;
    onChange(now);
  });
  observer.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}
export const botInk = (color: PaletteColor) => BOT_INK[isLight() ? "light" : "dark"][color];

export const COLOR_NAMES: Record<BotColor, string> = {
  get black() { return t("bots.color.black"); },
  get brown() { return t("bots.color.brown"); },
  get red() { return t("bots.color.red"); },
  get orange() { return t("bots.color.orange"); },
  get yellow() { return t("bots.color.yellow"); },
  get green() { return t("bots.color.green"); },
  get cyan() { return t("bots.color.cyan"); },
  get blue() { return t("bots.color.blue"); },
  get violet() { return t("bots.color.violet"); },
  get magenta() { return t("bots.color.magenta"); },
  get gray() { return t("bots.color.gray"); },
  get original() { return t("bots.color.original"); },
};
/** Bodies that come in one colour of their own: the pumpkin is orange, its palette hidden. */
export const FIXED_COLOR: Partial<Record<BotShape, BotColor>> = { pumpkin: "orange" };

/**
 * Characters with an official look ("original"), which they wear when picked; the
 * palette stays available. The hue stands for the look in text and bubbles, and is
 * what "original" becomes on a body that has none.
 */
export const ORIGINAL_HUE: Partial<Record<BotShape, PaletteColor>> = {
  "claude-code": "orange", codex: "blue",
  spark: "green", nova: "gray", squint: "blue", doze: "orange", "orbital-pebble": "blue",
};
export const hasOriginal = (shape: BotShape) => ORIGINAL_HUE[shape] != null;
/** A Bot's colour as a palette hue (an official look reads as its character's hue). */
export const paletteHue = (shape: BotShape, color: BotColor): PaletteColor =>
  color === "original" ? (ORIGINAL_HUE[shape] ?? "blue") : color;
/** The swatch of a character's official look. */
export function originalSwatch(shape: BotShape, theme: "dark" | "light") {
  const hue = ORIGINAL_HUE[shape];
  return hue && COLOR_BY_ID[hue].ink[theme];
}

/** A Bot's name as text in a group (Grok's `--sand-text-<hue>-primary`); black and gray read as text. */
export const BOT_TEXT: Record<"dark" | "light", Partial<Record<BotColor, string>>> = {
  dark: {
    brown: "#c59e7d",
    red: "#ff6463",
    orange: "#fe6600",
    yellow: "#e28600",
    green: "#00ba69",
    cyan: "#00b7a2",
    blue: "#4d9bff",
    violet: "#a582ff",
    magenta: "#ff55a4",
  },
  light: {
    brown: "#996b42",
    red: "#cd2834",
    orange: "#c14c00",
    yellow: "#aa6300",
    green: "#00854a",
    cyan: "#008273",
    blue: "#0b6dd3",
    violet: "#7547d0",
    magenta: "#c62378",
  },
};
/** Your bubbles in a Bot's colour (Grok's `--sand-fill-<hue>-bubble-user`): a darker step than the body,
 *  so white text reads on every hue; black and gray keep the neutral bubble. */
export const BOT_BUBBLE: Record<"dark" | "light", Partial<Record<BotColor, string>>> = {
  dark: {
    brown: "#8c5d31",
    red: "#cf2b35",
    orange: "#cd5309",
    yellow: "#c8770c",
    green: "#0e9f5a",
    cyan: "#0e9886",
    blue: "#116dd2",
    violet: "#7845d7",
    magenta: "#cf297e",
  },
  light: {
    brown: "#86592e",
    red: "#c82532",
    orange: "#d2550a",
    yellow: "#c2730b",
    green: "#0d9655",
    cyan: "#0d9381",
    blue: "#126fd4",
    violet: "#7442d1",
    magenta: "#c82779",
  },
};
