/**
 * Twelve shades of an account's colour for its sub-agents' marks (Settings ›
 * Providers, «Sub-agents in their account's colour»): the shapes stay as their
 * ids draw them, only the colour follows the account. Lightness and a little hue
 * step apart, so the agents of one chat stay apart; each shade keeps at least
 * 3:1 against the page it sits on (non-text contrast, WCAG 1.4.11), in the dark
 * theme and in the light one. No DOM: the tests read it in Node.
 */
export interface Shade {
  /** A pixel creature's colour (Claude's agents). */
  fill: string;
  /** A shape's gradient, from its light corner to its deep one (every other provider). */
  from: string;
  to: string;
}

/** The grounds the marks sit on: the chats' and Settings' pages. */
export const PAGE = { dark: "#141414", light: "#ffffff" } as const;
export const MIN_CONTRAST = 3;

const clamp = (l: number) => Math.min(0.97, Math.max(0.03, l));

function hexToHsl(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1, 7), 16),
    r = ((n >> 16) & 255) / 255,
    g = ((n >> 8) & 255) / 255,
    b = (n & 255) / 255;
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b),
    l = (max + min) / 2,
    d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  const h = d === 0 ? 0 : max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}

function hslToHex(h: number, s: number, l: number) {
  const k = (n: number) => (n + h / 30) % 12,
    a = s * Math.min(l, 1 - l),
    f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return `#${[f(0), f(8), f(4)].map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, "0")).join("")}`;
}

/** Relative luminance (WCAG 2). */
export function luminance(hex: string) {
  const n = parseInt(hex.slice(1, 7), 16);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

/**
 * The centre of a shape in its account's shades: white as ever, but dark where white is under
 * `contrast` against the shade (the middle of its gradient, where the centre sits): Graphite
 * always, and the lightest shades of the others in the dark theme. One rule for the web and the
 * native timeline: agent-shades.json carries it, and the Rust tests hold its values to it.
 */
export const DOT = { contrast: 1.6, dark: "#141414", light: "#fff" } as const;

/** The centre a shape in `shade` wears (`DOT`). */
export function dotInk(shade: Shade): string {
  const middle = (luminance(shade.from) + luminance(shade.to)) / 2;
  return 1.05 / (middle + 0.05) < DOT.contrast ? DOT.dark : DOT.light;
}

/** The contrast ratio of two colours, 1 to 21. */
export function contrast(a: string, b: string) {
  const x = luminance(a),
    y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** A colour in OKLab (Björn Ottosson's), whose distances follow how far apart colours look. */
function oklab(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1, 7), 16);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const r = lin((n >> 16) & 255),
    g = lin((n >> 8) & 255),
    b = lin(n & 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b),
    m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
    s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/**
 * How far apart two colours look: their distance in OKLab, 0 for one colour, about 0.02 where a
 * difference starts to show, past 0.1 for two plainly different ones. A Mistral cat's bell keeps
 * its gold only on a coat this far from it (AgentAvatar.tsx `mistralBell`); the native timeline's
 * port (tint.rs `apart`) is held to it through agent-shades.json.
 */
export function apart(a: string, b: string) {
  const [x0, x1, x2] = oklab(a),
    [y0, y1, y2] = oklab(b);
  return Math.hypot(x0 - y0, x1 - y1, x2 - y2);
}

/** Each shade's step from the account's colour: lightness, and hue in degrees. */
const LIGHTNESS = [0, 0.1, -0.08, 0.16, -0.14, 0.05, 0.2, -0.04, 0.12, -0.11, 0.08, -0.16];
const HUE = [0, 8, -8, 14, -6, -14, 4, 10, -10, 6, -4, 12];

/**
 * The twelve shades of `base` (the account's mark colour in that theme). A shade
 * too close to the page is lightened (dark theme) or deepened (light theme) until
 * its colour and both ends of its gradient reach 3:1.
 */
export function shades(base: string, mode: "dark" | "light"): Shade[] {
  const [h, s, l] = hexToHsl(base),
    page = PAGE[mode],
    step = mode === "dark" ? 0.02 : -0.02;
  return LIGHTNESS.map((dl, i) => {
    const hue = (h + HUE[i]! + 360) % 360;
    const make = (lightness: number): Shade => ({
      fill: hslToHex(hue, s, clamp(lightness)),
      from: hslToHex(hue, s, clamp(lightness + (mode === "dark" ? 0.07 : 0.05))),
      to: hslToHex(hue, Math.min(1, s * 1.05), clamp(lightness - 0.06)),
    });
    let lightness = clamp(l + dl),
      shade = make(lightness);
    const low = (x: Shade) => Math.min(contrast(x.fill, page), contrast(x.from, page), contrast(x.to, page)) < MIN_CONTRAST;
    for (let k = 0; k < 60 && low(shade); k++) {
      lightness = clamp(lightness + step);
      shade = make(lightness);
    }
    return shade;
  });
}
