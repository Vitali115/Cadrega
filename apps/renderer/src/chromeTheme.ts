import { CADREGA_THEMES, DEFAULT_THEMES, type ChromeTheme } from "@cadrega/contracts";

/**
 * Colour themes, after Codex's: a mode is a surface, the ink written on it, an
 * accent and a contrast. Cadrega's stylesheets are written in greys, so a theme
 * repaints them in place: every neutral grey is placed on the line from surface
 * to ink where it sat between Cadrega's own, and the blues take the accent. The
 * rules themselves are rewritten (CSSOM), so the cascade is untouched; dark
 * rules take the dark theme, `body.synara-light` rules the light one. Shadows
 * and scrims stay black, and every other hue (status, providers, diffs) keeps
 * its colour. With Cadrega's own values nothing is rewritten at all.
 */

type Lab = [number, number, number];
type Mode = "dark" | "light";
export type ChromeThemes = { dark: ChromeTheme; light: ChromeTheme };

/** Codex's presets and the classic editor palettes, as surface/ink/accent. */
export const PRESETS: {
  id: string;
  label: string;
  dark?: Omit<ChromeTheme, "preset">;
  light?: Omit<ChromeTheme, "preset">;
}[] = [
  { id: "cadrega-dark-pro", label: "Cadrega Dark Pro", ...DEFAULT_THEMES },
  { id: "cadrega", label: "Cadrega", ...CADREGA_THEMES },
  {
    id: "codex",
    label: "Codex",
    dark: { accent: "#339cff", surface: "#181818", ink: "#ffffff", contrast: 60 },
    light: { accent: "#339cff", surface: "#ffffff", ink: "#1a1c1f", contrast: 45 },
  },
  {
    id: "linear",
    label: "Linear",
    dark: { accent: "#606acc", surface: "#0f0f11", ink: "#e3e4e6", contrast: 50 },
    light: { accent: "#5e6ad2", surface: "#fcfcfd", ink: "#1b1b1f", contrast: 45 },
  },
  {
    id: "vercel",
    label: "Vercel",
    dark: { accent: "#006efe", surface: "#000000", ink: "#ededed", contrast: 50 },
    light: { accent: "#006aff", surface: "#ffffff", ink: "#171717", contrast: 40 },
  },
  {
    id: "raycast",
    label: "Raycast",
    dark: { accent: "#ff6363", surface: "#101010", ink: "#fefefe", contrast: 50 },
    light: { accent: "#ff6363", surface: "#ffffff", ink: "#030303", contrast: 50 },
  },
  {
    id: "xcode",
    label: "Xcode",
    dark: { accent: "#5482ff", surface: "#1f1f24", ink: "#ffffff", contrast: 50 },
    light: { accent: "#0e0eff", surface: "#ffffff", ink: "#000000", contrast: 50 },
  },
  {
    id: "notion",
    label: "Notion",
    dark: { accent: "#2383e2", surface: "#191919", ink: "#d4d4d4", contrast: 50 },
    light: { accent: "#2383e2", surface: "#ffffff", ink: "#37352f", contrast: 45 },
  },
  {
    id: "github",
    label: "GitHub",
    dark: { accent: "#2f81f7", surface: "#0d1117", ink: "#e6edf3", contrast: 50 },
    light: { accent: "#0969da", surface: "#ffffff", ink: "#1f2328", contrast: 50 },
  },
  {
    id: "catppuccin",
    label: "Catppuccin",
    dark: { accent: "#cba6f7", surface: "#1e1e2e", ink: "#cdd6f4", contrast: 50 },
    light: { accent: "#8839ef", surface: "#eff1f5", ink: "#4c4f69", contrast: 50 },
  },
  {
    id: "rose-pine",
    label: "Rosé Pine",
    dark: { accent: "#c4a7e7", surface: "#191724", ink: "#e0def4", contrast: 50 },
    light: { accent: "#907aa9", surface: "#faf4ed", ink: "#575279", contrast: 50 },
  },
  {
    id: "tokyo-night",
    label: "Tokyo Night",
    dark: { accent: "#7aa2f7", surface: "#1a1b26", ink: "#c0caf5", contrast: 50 },
  },
  {
    id: "nord",
    label: "Nord",
    dark: { accent: "#88c0d0", surface: "#2e3440", ink: "#eceff4", contrast: 45 },
  },
  {
    id: "dracula",
    label: "Dracula",
    dark: { accent: "#bd93f9", surface: "#282a36", ink: "#f8f8f2", contrast: 50 },
  },
  {
    id: "one",
    label: "One",
    dark: { accent: "#61afef", surface: "#282c34", ink: "#abb2bf", contrast: 50 },
    light: { accent: "#4078f2", surface: "#fafafa", ink: "#383a42", contrast: 50 },
  },
  {
    id: "gruvbox",
    label: "Gruvbox",
    dark: { accent: "#fe8019", surface: "#282828", ink: "#ebdbb2", contrast: 50 },
    light: { accent: "#af3a03", surface: "#fbf1c7", ink: "#3c3836", contrast: 50 },
  },
  {
    id: "everforest",
    label: "Everforest",
    dark: { accent: "#a7c080", surface: "#2d353b", ink: "#d3c6aa", contrast: 50 },
    light: { accent: "#8da101", surface: "#fdf6e3", ink: "#5c6a72", contrast: 50 },
  },
  {
    id: "solarized",
    label: "Solarized",
    dark: { accent: "#268bd2", surface: "#002b36", ink: "#93a1a1", contrast: 50 },
    light: { accent: "#268bd2", surface: "#fdf6e3", ink: "#586e75", contrast: 50 },
  },
];

// ── Colour maths: sRGB ⇄ OKLab ────────────────────────────────────────────────
const toLinear = (c: number) => {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const toByte = (c: number) => {
  const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.cbrt(c) ** (3 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, v)) * 255);
};
function oklab([r, g, b]: number[]): Lab {
  const R = toLinear(r!), G = toLinear(g!), B = toLinear(b!);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B),
    m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B),
    s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
function srgb([L, a, b]: Lab): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3,
    m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3,
    s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    toByte(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    toByte(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    toByte(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}
export const hexRgb = (hex: string) =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
export const rgbHex = (rgb: number[]) =>
  "#" + rgb.map((c) => c.toString(16).padStart(2, "0")).join("");
const chroma = (c: Lab) => Math.hypot(c[1], c[2]);
const hue = (c: Lab) => Math.atan2(c[2], c[1]);

// ── One mode's mapping ───────────────────────────────────────────────────────
interface Mapping {
  from: { surface: Lab; ink: Lab; accent: Lab };
  to: { surface: Lab; ink: Lab; accent: Lab };
  /** Contrast as a factor on the surfaces' distance from the surface: 50 → 1. */
  k: number;
}
const sameAs = (a: ChromeTheme, b: ChromeTheme) =>
  a.accent.toLowerCase() === b.accent.toLowerCase() &&
  a.surface.toLowerCase() === b.surface.toLowerCase() &&
  a.ink.toLowerCase() === b.ink.toLowerCase() &&
  a.contrast === b.contrast;
function mapping(mode: Mode, theme: ChromeTheme): Mapping | null {
  const base = CADREGA_THEMES[mode];
  if (sameAs(theme, base)) return null;
  const lab = (t: ChromeTheme) => ({
    surface: oklab(hexRgb(t.surface)),
    ink: oklab(hexRgb(t.ink)),
    accent: oklab(hexRgb(t.accent)),
  });
  return { from: lab(base), to: lab(theme), k: 0.5 + theme.contrast / 100 };
}
/** Spreads the surfaces (raised, hover, borders) without moving the ink. */
function stretch(t: number, k: number) {
  const knee = 0.4;
  if (k === 1 || t >= 1) return t;
  if (t <= knee) return t * k;
  return knee * k + ((t - knee) * (1 - knee * k)) / (1 - knee);
}
const ACCENT_SPREAD = (32 / 180) * Math.PI;
/** The colour in the theme, or null when it keeps its own. */
function remap(
  rgb: number[],
  alpha: number,
  shadow: boolean,
  m: Mapping,
): [number, number, number] | null {
  const c = oklab(rgb);
  if (chroma(c) < 0.035) {
    // Shadows and scrims are darkness, not a surface.
    if (Math.max(...rgb) < 14 && (alpha < 1 || shadow)) return null;
    const t = stretch((c[0] - m.from.surface[0]) / (m.from.ink[0] - m.from.surface[0]), m.k);
    const { surface: s, ink: i } = m.to;
    return srgb([s[0] + t * (i[0] - s[0]), s[1] + t * (i[1] - s[1]), s[2] + t * (i[2] - s[2])]);
  }
  const a = m.from.accent;
  let dh = Math.abs(hue(c) - hue(a));
  if (dh > Math.PI) dh = 2 * Math.PI - dh;
  if (chroma(c) > 0.06 && dh < ACCENT_SPREAD) {
    const to = m.to.accent,
      L = c[0] + to[0] - a[0],
      C = (chroma(c) * chroma(to)) / chroma(a),
      h = hue(to);
    return srgb([L, C * Math.cos(h), C * Math.sin(h)]);
  }
  return null;
}

const COLOUR =
  /#([0-9a-fA-F]{3,8})\b|rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[,/]\s*([\d.]+%?))?\s*\)|(?<![\w-])(white|black)(?![\w-])/g;
/** Rewrites every colour literal in a declaration's value. */
export function themeValue(value: string, property: string, m: Mapping) {
  const shadow = /shadow/.test(property);
  return value.replace(COLOUR, (all, hex: string, r, g, b, a: string | undefined, word) => {
    let rgb: number[], alpha = 1, suffix = "";
    if (hex) {
      if (![3, 4, 6, 8].includes(hex.length)) return all;
      const full = hex.length < 6 ? [...hex].map((ch) => ch + ch).join("") : hex;
      rgb = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
      if (full.length === 8) {
        suffix = full.slice(6);
        alpha = parseInt(suffix, 16) / 255;
      }
      const next = remap(rgb, alpha, shadow, m);
      return next ? rgbHex(next) + suffix : all;
    }
    if (word) rgb = word === "white" ? [255, 255, 255] : [0, 0, 0];
    else rgb = [r, g, b].map(Number);
    if (a !== undefined) alpha = a.endsWith("%") ? parseFloat(a) / 100 : parseFloat(a);
    const next = remap(rgb, alpha, shadow, m);
    if (!next) return all;
    return a === undefined ? rgbHex(next) : `rgb(${next.join(" ")} / ${a})`;
  });
}

/** One colour in a mode's theme: the swatches and previews in Settings. */
export function themeColor(hex: string, mode: Mode, theme: ChromeTheme) {
  const m = mapping(mode, theme);
  return m ? themeValue(hex, "color", m) : hex;
}

// ── Rewriting the stylesheets ────────────────────────────────────────────────
const PAINT =
  /^(color|background|background-color|background-image|border|border-(top|right|bottom|left|color|block|inline)(-color)?|border-(block|inline)-(start|end)(-color)?|outline|outline-color|box-shadow|text-shadow|fill|stroke|caret-color|accent-color|scrollbar-color|text-decoration-color|column-rule(-color)?|--[\w-]+)$/;
const HAS_COLOUR = /#[0-9a-fA-F]{3,8}\b|rgba?\(|(?<![\w-])(white|black)(?![\w-])/;
/** A declaration block's text split into its declarations, `;` inside
 * brackets and strings kept. */
function declarations(text: string) {
  const out: [string, string][] = [];
  let depth = 0, quote = "", start = 0;
  const push = (end: number) => {
    const part = text.slice(start, end), colon = part.indexOf(":");
    if (colon > 0) out.push([part.slice(0, colon).trim(), part.slice(colon + 1).trim()]);
    start = end + 1;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote && text[i - 1] !== "\\") quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === ";" && depth === 0) push(i);
  }
  push(text.length);
  return out;
}
/**
 * Each rule's declarations as the stylesheet wrote them, or null when none
 * paints with a colour. A rule is rewritten whole (cssText) from this text:
 * changing one property at a time breaks the shorthands that use var().
 */
const originals = new WeakMap<CSSStyleDeclaration, string | null>();
const applied = new WeakMap<CSSStyleDeclaration, string>();
let current: Record<Mode, Mapping | null> = { dark: null, light: null };
let touched = false;

function original(style: CSSStyleDeclaration) {
  let text = originals.get(style);
  if (text !== undefined) return text;
  text = style.cssText;
  const paints = declarations(text).some(
    ([property, value]) => PAINT.test(property) && HAS_COLOUR.test(value),
  );
  originals.set(style, paints ? text : null);
  return paints ? text : null;
}
function themeText(text: string, m: Mapping) {
  return declarations(text)
    .map(([property, value]) =>
      `${property}: ${PAINT.test(property) && HAS_COLOUR.test(value) ? themeValue(value, property, m) : value}`,
    )
    .join("; ");
}
function paintRules(rules: CSSRuleList, light: boolean) {
  for (const rule of Array.from(rules)) {
    if (rule instanceof CSSStyleRule) {
      const isLight = light || rule.selectorText.includes("synara-light");
      const text = original(rule.style);
      if (text !== null) {
        const m = current[isLight ? "light" : "dark"],
          next = m ? themeText(text, m) : text;
        if ((applied.get(rule.style) ?? text) !== next) {
          rule.style.cssText = next;
          applied.set(rule.style, next);
        }
      }
      if (rule.cssRules?.length) paintRules(rule.cssRules, isLight);
    } else if ("cssRules" in rule && !(rule instanceof CSSKeyframesRule)) {
      paintRules((rule as CSSGroupingRule).cssRules, light);
    }
  }
}
function paintSheet(sheet: CSSStyleSheet) {
  let rules: CSSRuleList;
  try {
    rules = sheet.cssRules;
  } catch {
    return; // another origin's
  }
  paintRules(rules, false);
}
let frame = 0;
function paintAll() {
  frame = 0;
  if (!touched && !current.dark && !current.light) return;
  touched = !!(current.dark || current.light);
  for (const sheet of Array.from(document.styleSheets)) paintSheet(sheet);
}
let watching = false;
/** Lazy pages bring their stylesheets later: paint them as they arrive. */
function watch() {
  if (watching) return;
  watching = true;
  new MutationObserver((records) => {
    for (const record of records)
      for (const node of Array.from(record.addedNodes)) {
        if (node instanceof HTMLLinkElement && node.rel === "stylesheet")
          node.addEventListener("load", () => node.sheet && touched && paintSheet(node.sheet), {
            once: true,
          });
        else if (node instanceof HTMLStyleElement && node.sheet && touched) paintSheet(node.sheet);
      }
  }).observe(document.head, { childList: true });
}

/** Paints the interface in these themes; a slider calls it every frame. */
export function applyChromeThemes(themes: ChromeThemes) {
  current = { dark: mapping("dark", themes.dark), light: mapping("light", themes.light) };
  watch();
  if (!frame) frame = requestAnimationFrame(paintAll);
}
