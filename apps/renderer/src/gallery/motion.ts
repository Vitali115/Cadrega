/**
 * The gallery's motion, measured frame by frame on Photos for macOS (docs/galleria.md,
 * «Movimento»). Two curves: a spring with no bounce for the grid changing size, and an
 * ease-in-out for an item opening and closing.
 */

/** The grid's spring: critically damped, angular frequency in rad/s (SwiftUI's response 0.52, damping 1). */
export const SPRING_OMEGA = 12;
/** When the spring is within half a pixel of rest on any distance the grid moves: its animations end here. */
export const SPRING_MS = 620;

/** How far the spring has gone `seconds` after it started, 0 to 1: `1 − (1 + ωt)·e^(−ωt)`. */
export function spring(seconds: number, omega = SPRING_OMEGA) {
  if (seconds <= 0) return 0;
  const x = omega * seconds;
  return 1 - (1 + x) * Math.exp(-x);
}

/** The spring as a CSS `linear()` easing over `SPRING_MS`, for animations the compositor runs. */
export function springEasing(points = 40, ms = SPRING_MS, omega = SPRING_OMEGA) {
  const end = spring(ms / 1000, omega);
  const stops = Array.from({ length: points + 1 }, (_, i) => +(spring((ms / 1000) * (i / points), omega) / end).toFixed(4));
  return `linear(${stops.join(", ")})`;
}

/** An item opening into the detail and closing back into its cell. */
export const HERO_MS = 250;
/**
 * Its curve, fitted to 23 points read off the opening and the closing: 16 % of the way at a
 * quarter of the time, 54 % at half, 87 % at three quarters. A little quicker off the mark than
 * the standard ease-in-out, which the points miss by four times as much.
 */
export const HERO_BEZIER = [0.34, 0, 0.6, 1] as const;
export const HERO_EASING = `cubic-bezier(${HERO_BEZIER.join(", ")})`;
/** The toolbar's pieces changing between grid and detail, and the grid fading under a flying item. */
export const SWAP_MS = 100;
/** Pictures going between fitted and square. */
export const PROPORTIONS_MS = 220;

/** Whether the person asked for less motion: every animation above becomes an instant change. */
export const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
