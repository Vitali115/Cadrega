/**
 * A media query's width and height features answered for a window of this size, in CSS
 * pixels: each replaced by a feature that is always true or never, whatever the page's own
 * viewport is; the rest of the query left as it is (surfaces/media.ts).
 */
const FEATURE = /\((min|max)-(width|height)\s*:\s*([\d.]+)px\s*\)/g;

/**
 * Viewport lengths that mean the window in the app (`16vh`, `38dvh`, `95vw`), as lengths of
 * the window the shell says (`--cc-window-vh`, `--cc-window-vw`): in a surface the page's own
 * viewport is one piece of the window.
 */
const UNIT = /(-?\d*\.?\d+)[dsl]?v(h|w)\b/g;

export function windowUnits(value: string) {
  return value.replace(UNIT, (_, n: string, axis: string) => `calc(${n} * var(--cc-window-v${axis}, 1v${axis}))`);
}

export function answer(text: string, [width, height]: readonly [number, number]) {
  return text.replace(FEATURE, (_, bound: string, axis: string, value: string) => {
    const have = axis === "width" ? width : height,
      limit = Number(value);
    const holds = bound === "min" ? have >= limit : have <= limit;
    return holds ? "(min-width: 0px)" : "(max-width: 0px)";
  });
}
