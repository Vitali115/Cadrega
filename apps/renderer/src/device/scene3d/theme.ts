/**
 * What the 3D stage takes from Cadrega's active style: the ground the tab is painted on and the
 * style's accent. Read from the page's own computed colours (whatever style or theme is on), never
 * from a token of its own: the body stands in the room the person has chosen.
 */

export interface StageTheme {
  /** The page's ground behind the body, sRGB 0..1. */
  readonly ground: readonly [number, number, number];
  /** The style's accent, sRGB 0..1. */
  readonly accent: readonly [number, number, number];
}

export const DEFAULT_THEME: StageTheme = { ground: [0.08, 0.08, 0.09], accent: [0.45, 0.6, 1] };

export const themeLuminance = (theme: StageTheme) => 0.2126 * theme.ground[0] + 0.7152 * theme.ground[1] + 0.0722 * theme.ground[2];
export const themeIsDark = (theme: StageTheme) => themeLuminance(theme) < 0.42;
export const sameTheme = (a: StageTheme, b: StageTheme) =>
  a.ground.every((v, i) => Math.abs(v - b.ground[i]!) < 0.004) && a.accent.every((v, i) => Math.abs(v - b.accent[i]!) < 0.004);

/** A computed colour (`rgb(…)`, `rgba(…)`, `color(srgb …)`) as sRGB 0..1 and its alpha; null for anything else. */
export function parseColor(value: string): { rgb: [number, number, number]; alpha: number } | null {
  const text = value.trim();
  const numbers = (inside: string) => inside.split(/[\s,/]+/).filter(Boolean).map((part) => (part.endsWith("%") ? Number(part.slice(0, -1)) / 100 : Number(part)));
  let match = /^rgba?\(([^)]+)\)$/i.exec(text);
  if (match) {
    const n = numbers(match[1]!);
    if (n.length < 3 || n.slice(0, 3).some((v) => !Number.isFinite(v))) return null;
    return { rgb: [n[0]! / 255, n[1]! / 255, n[2]! / 255], alpha: Number.isFinite(n[3]) ? n[3]! : 1 };
  }
  match = /^color\(srgb\s+([^)]+)\)$/i.exec(text);
  if (match) {
    const n = numbers(match[1]!);
    if (n.length < 3 || n.slice(0, 3).some((v) => !Number.isFinite(v))) return null;
    return { rgb: [n[0]!, n[1]!, n[2]!], alpha: Number.isFinite(n[3]) ? n[3]! : 1 };
  }
  return null;
}

/**
 * The theme of the page round `element`: the first ground painted behind it (its own or an
 * ancestor's), and the accent the style gives (`--accent`, read through a colour the browser
 * computes, so any way of writing it holds).
 */
export function readStageTheme(element: Element): StageTheme {
  let ground: [number, number, number] | null = null;
  for (let node: Element | null = element; node && !ground; node = node.parentElement) {
    const parsed = parseColor(getComputedStyle(node).backgroundColor);
    if (parsed && parsed.alpha > 0.5) ground = parsed.rgb;
  }
  let accent: [number, number, number] | null = null;
  const probe = element.ownerDocument.createElement("span");
  probe.style.cssText = "position:absolute;width:0;height:0;visibility:hidden;color:var(--accent, rgb(115, 153, 255))";
  element.append(probe);
  try {
    accent = parseColor(getComputedStyle(probe).color)?.rgb ?? null;
  } finally {
    probe.remove();
  }
  return { ground: ground ?? [...DEFAULT_THEME.ground], accent: accent ?? [...DEFAULT_THEME.accent] };
}
