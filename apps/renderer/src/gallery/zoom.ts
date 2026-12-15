/**
 * The detail stage's arithmetic (GalleryStage.tsx), as pure functions: no DOM, so it is tested in
 * Node. Every box is in the stage's own CSS px, its origin at the stage's top left corner.
 *
 * The content box is laid out at the fitted box; a view moves it with `translate(x, y) scale(scale)`
 * and `transform-origin: 0 0`, so on the screen it covers `left + x`, `top + y`, `width × scale`,
 * `height × scale`. Scale 1 is fitted.
 */

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

/** The space around the fitted content, in px: the toolbar floats over the top. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const DEFAULT_INSETS: Insets = { top: 64, right: 20, bottom: 20, left: 20 };

/** How the content is moved from its fitted box. */
export interface View {
  scale: number;
  x: number;
  y: number;
}

export const FITTED: View = { scale: 1, x: 0, y: 0 };

/** How far a zoomed content may leave a gap between its edge and the frame's. */
export const PAN_SLACK = 24;
/** The least a pinch shows, under fitted, and how much further it may overshoot the maximum. */
export const PINCH_FLOOR = 0.6;
export const PINCH_CEILING = 1.4;
/** Let go under this, the detail closes; between it and 1, it springs back to fitted. */
export const DISMISS_UNDER = 0.85;
/** A pinch is over when no pinch event came for so long. */
export const PINCH_END_MS = 120;
/** A wheel's pinch: `scale × exp(−deltaY × PINCH_RATE)`, Chromium's ctrl+wheel convention. */
export const PINCH_RATE = 0.01;
/** A sideways swipe on a fitted content steps once its horizontal travel passes this. */
export const SWIPE_PX = 60;
/** After a step, wheel input is ignored until it has been quiet for so long. */
export const SWIPE_QUIET_MS = 300;

/** The frame the content is fitted in: the stage less its insets. */
export function frameOf(stage: Size, insets: Insets = DEFAULT_INSETS): Box {
  return {
    left: insets.left,
    top: insets.top,
    width: Math.max(0, stage.width - insets.left - insets.right),
    height: Math.max(0, stage.height - insets.top - insets.bottom),
  };
}

/**
 * The fitted box: the largest of the natural proportions inside the frame, never larger than the
 * natural size (a small picture sits at its own size), centred. Whole pixels, so that a live page in
 * it sits on the pixel grid.
 */
export function fitBox(stage: Size, natural: Size, insets: Insets = DEFAULT_INSETS): Box {
  const frame = frameOf(stage, insets);
  const nw = Math.max(1, natural.width),
    nh = Math.max(1, natural.height);
  const ratio = Math.min(frame.width / nw, frame.height / nh, 1);
  const width = Math.max(1, Math.round(nw * ratio)),
    height = Math.max(1, Math.round(nh * ratio));
  return {
    left: Math.round(frame.left + (frame.width - width) / 2),
    top: Math.round(frame.top + (frame.height - height) / 2),
    width,
    height,
  };
}

/** How many natural pixels a fitted pixel shows: 1 when the content sits at its own size. */
export const naturalRatio = (fitted: Size, natural: Size) => Math.max(1, natural.width / Math.max(1, fitted.width));

/** The zoom's limits, relative to fitted: 1, and 5 or 200 % of the real pixels, whichever is larger. */
export function limits(fitted: Size, natural: Size): { min: number; max: number } {
  return { min: 1, max: Math.max(5, 2 * naturalRatio(fitted, natural)) };
}

/** Where the content is on the screen under `view`. */
export function shownBox(fitted: Box, view: View): Box {
  return {
    left: fitted.left + view.x,
    top: fitted.top + view.y,
    width: fitted.width * view.scale,
    height: fitted.height * view.scale,
  };
}

/** `view` zoomed to `scale` around the stage point `(px, py)`: the content's point there stays there. */
export function zoomAround(fitted: Box, view: View, scale: number, px: number, py: number): View {
  const ratio = scale / view.scale;
  return {
    scale,
    x: px - fitted.left - (px - fitted.left - view.x) * ratio,
    y: py - fitted.top - (py - fitted.top - view.y) * ratio,
  };
}

/** One axis of the clamp: the offset of a content of `size` laid out at `start`, in `[frameStart, frameStart + frameSize]`. */
function clampAxis(start: number, size: number, offset: number, frameStart: number, frameSize: number) {
  if (size <= frameSize) return frameStart + (frameSize - size) / 2 - start;
  const most = frameStart + PAN_SLACK - start,
    least = frameStart + frameSize - PAN_SLACK - size - start;
  return Math.min(most, Math.max(least, offset));
}

/**
 * `view` with the content kept in the frame: on an axis where it is smaller than the frame it is
 * centred there; where it is larger its edges stop at the frame's plus `PAN_SLACK`.
 */
export function clampView(fitted: Box, frame: Box, view: View): View {
  const w = fitted.width * view.scale,
    h = fitted.height * view.scale;
  return {
    scale: view.scale,
    x: clampAxis(fitted.left, w, view.x, frame.left, frame.width),
    y: clampAxis(fitted.top, h, view.y, frame.top, frame.height),
  };
}

/*
 * A pinch moves a "raw" scale, the fingers' own, and shows it through `resist`: the same above 1
 * and up to the maximum, and beyond them less and less, so that it never shows under
 * `PINCH_FLOOR` nor over `max × PINCH_CEILING`. In log space, each side is an exponential that
 * leaves the identity with the same slope, so there is no kink where the resistance begins.
 */
const FLOOR_SPAN = 1 - PINCH_FLOOR;
const CEILING_SPAN = Math.log(PINCH_CEILING);

/** What a raw pinched scale shows. */
export function resist(raw: number, max: number): number {
  const l = Math.log(Math.max(raw, 1e-6));
  if (l < 0) return PINCH_FLOOR + FLOOR_SPAN * Math.exp(l / FLOOR_SPAN);
  const top = Math.log(max);
  if (l > top) return max * Math.exp(CEILING_SPAN * (1 - Math.exp(-(l - top) / CEILING_SPAN)));
  return raw;
}

/** The raw scale that shows `scale`: `resist`'s inverse, so that a pinch resumes where it is. */
export function unresist(scale: number, max: number): number {
  if (scale < 1) return Math.exp(FLOOR_SPAN * Math.log(Math.max(1e-6, (scale - PINCH_FLOOR) / FLOOR_SPAN)));
  if (scale > max) {
    const t = Math.log(scale / max) / CEILING_SPAN;
    return max * Math.exp(-CEILING_SPAN * Math.log(Math.max(1e-6, 1 - t)));
  }
  return scale;
}

/** One pinch event: the scale it shows, from the one shown before and the wheel's `deltaY`. */
export function pinchStep(scale: number, deltaY: number, max: number): number {
  return resist(unresist(scale, max) * Math.exp(-deltaY * PINCH_RATE), max);
}

/** What the end of a pinch decides: close the detail, spring back to a scale, or stay. */
export type PinchEnd = { kind: "dismiss" } | { kind: "spring"; to: number } | { kind: "stay" };

export function pinchEnd(scale: number, max: number): PinchEnd {
  if (scale < DISMISS_UNDER) return { kind: "dismiss" };
  if (scale < 1) return { kind: "spring", to: 1 };
  if (scale > max) return { kind: "spring", to: max };
  return { kind: "stay" };
}

/** A double click's target: from fitted, 100 % of the real pixels (2× when they are not more than fitted); otherwise fitted. */
export function doubleClickScale(scale: number, fitted: Size, natural: Size): number {
  if (Math.abs(scale - 1) > 1e-3) return 1;
  const real = naturalRatio(fitted, natural);
  return real > 1.01 ? real : 2;
}

/** A view on its way from `a` to `b`, `t` from 0 to 1. Linear in scale and offset: a zoom's anchor stays put all the way. */
export function mixView(a: View, b: View, t: number): View {
  return { scale: a.scale + (b.scale - a.scale) * t, x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** Whether a view is fitted and at rest: no transform is left on the content then. */
export const isFitted = (view: View) => Math.abs(view.scale - 1) < 1e-4 && Math.abs(view.x) < 0.01 && Math.abs(view.y) < 0.01;

/**
 * A sideways swipe on fitted content: the travel of one gesture, summed. A step (+1 for a swipe to
 * the left, the next item) once the horizontal travel dominates and passes `SWIPE_PX`.
 */
export function swipeStep(dx: number, dy: number): 1 | -1 | 0 {
  if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) <= Math.abs(dy)) return 0;
  return dx > 0 ? 1 : -1;
}
