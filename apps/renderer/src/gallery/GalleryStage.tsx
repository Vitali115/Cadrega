import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";
import { reducedMotion, spring } from "./motion";
import {
  clampView,
  DEFAULT_INSETS,
  doubleClickScale,
  fitBox,
  FITTED,
  frameOf,
  isFitted,
  limits,
  mixView,
  PINCH_END_MS,
  pinchEnd,
  pinchStep,
  swipeStep,
  SWIPE_QUIET_MS,
  zoomAround,
  type Box,
  type Insets,
  type Size,
  type View,
} from "./zoom";
import "./gallery-detail.css";

/**
 * The detail's stage: the opened item's content, fitted in the pane, zoomed and panned by the
 * person. The gallery mounts it under the detail's toolbar and drives the toolbar's slider from
 * what it tells.
 *
 * It fills its positioned parent (`position: absolute; inset: 0`). The content box is the largest
 * box of the item's proportions inside the stage less its insets, never larger than the item's own
 * size, centred; the insets are the custom properties `--gl-stage-inset-top` (64px),
 * `--gl-stage-inset-right`, `--gl-stage-inset-bottom` and `--gl-stage-inset-left` (20px), which the
 * container may set on the stage or any ancestor. The arithmetic is in zoom.ts.
 *
 * A pinch (a `wheel` with `ctrlKey`, Chromium's and the native shell's way) follows the fingers
 * around the pointer, under fitted with resistance; let go under 0.85 it asks to close, under 1 or
 * over the maximum it springs back. A plain wheel pans a zoomed content; on a fitted one a sideways
 * swipe steps once. A drag pans, a double click goes to the real pixels and back. The keys are the
 * container's: it calls `zoomTo` and `panBy`.
 */

/** How the content is zoomed: `scale` is relative to fitted (1), between `min` and `max`. */
export interface StageView {
  scale: number;
  min: number;
  max: number;
}

export interface GalleryStageHandle {
  /** Where the content sits when fitted, in viewport coordinates: where an opening item lands. */
  fittedRect(): DOMRect | null;
  /** Where the content is now, zoomed and panned or not: where a closing item leaves from. */
  contentRect(): DOMRect | null;
  /** Zooms to `scale` around the stage's centre, animated: the slider's and the keys' way. */
  zoomTo(scale: number): void;
  /** Moves the zoomed content by so many px, within its limits: the arrow keys' way. */
  panBy(dx: number, dy: number): void;
}

export interface GalleryStageProps {
  ref?: Ref<GalleryStageHandle>;
  /** The content's natural size: its proportions when fitted, and what 100 % of its pixels is. */
  width: number;
  height: number;
  /** Whether the person can zoom and pan. False: the content stays fitted and keeps its own gestures. */
  zoomable: boolean;
  /** Drawn but not seen: while a flight shows the item on its way in or out. */
  hidden?: boolean;
  /** Told as the zoom changes, and once when mounted. */
  onView?: (view: StageView) => void;
  /** Pinched smaller than fitted and let go: the person wants the grid back. */
  onDismiss?: () => void;
  /** A sideways swipe with the content fitted: the next (1) or the previous (-1) item. */
  onStep?: (step: 1 | -1) => void;
  children: ReactNode;
}

/** How long a change that no finger drives takes: the spring of motion.ts, cut where it is within 5 % of rest. */
const SETTLE_MS = 400;
/** A wheel's pan is over when no wheel came for so long: `will-change` goes then. */
const WHEEL_IDLE_MS = 150;
/** A swipe's travel is summed until the wheel is quiet for so long. */
const SWIPE_GESTURE_MS = 200;

const INSET_PROPS = ["--gl-stage-inset-top", "--gl-stage-inset-right", "--gl-stage-inset-bottom", "--gl-stage-inset-left"] as const;

function readInsets(el: HTMLElement): Insets {
  const style = getComputedStyle(el);
  const read = (name: string, fallback: number) => {
    const value = parseFloat(style.getPropertyValue(name));
    return Number.isFinite(value) ? value : fallback;
  };
  return {
    top: read(INSET_PROPS[0], DEFAULT_INSETS.top),
    right: read(INSET_PROPS[1], DEFAULT_INSETS.right),
    bottom: read(INSET_PROPS[2], DEFAULT_INSETS.bottom),
    left: read(INSET_PROPS[3], DEFAULT_INSETS.left),
  };
}

interface Geometry {
  stage: Size;
  frame: Box;
  fitted: Box;
  min: number;
  max: number;
}

export function GalleryStage({ ref, width, height, zoomable, hidden, onView, onDismiss, onStep, children }: GalleryStageProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  /** The stage's size and insets as last measured: where React lays the content box. */
  const [layout, setLayout] = useState<{ stage: Size; insets: Insets } | null>(null);

  // What the handlers read: the latest props, without re-binding them.
  const props = useRef({ width, height, zoomable, onView, onDismiss, onStep });
  props.current = { width, height, zoomable, onView, onDismiss, onStep };

  const view = useRef<View>(FITTED);
  /** A gesture or an animation is running: `will-change` is on, and a fitted view keeps its transform till it ends. */
  const busy = useRef({ gesture: false, animation: 0 });
  const told = useRef<string>("");
  /** The insets as last read: reading the custom properties on every wheel event would cost a style recalculation each. */
  const insetsRef = useRef<Insets | null>(null);

  /** The geometry now, measured live: valid as soon as the stage is mounted. */
  const geometry = useCallback((): Geometry | null => {
    const el = stageRef.current;
    if (!el) return null;
    const stage = { width: el.clientWidth, height: el.clientHeight },
      insets = (insetsRef.current ??= readInsets(el)),
      natural = { width: props.current.width, height: props.current.height };
    const fitted = fitBox(stage, natural, insets);
    const { min, max } = props.current.zoomable ? limits(fitted, natural) : { min: 1, max: 1 };
    return { stage, frame: frameOf(stage, insets), fitted, min, max };
  }, []);

  const tell = useCallback(() => {
    const g = geometry();
    if (!g) return;
    const next = { scale: view.current.scale, min: g.min, max: g.max };
    const key = `${next.scale}|${next.min}|${next.max}`;
    if (key === told.current) return;
    told.current = key;
    props.current.onView?.(next);
  }, [geometry]);

  /** Shows `next` on the content box. No transform at all when fitted and at rest: a live page sits on whole pixels. */
  const apply = useCallback(
    (next: View) => {
      view.current = next;
      const el = contentRef.current,
        stage = stageRef.current;
      if (!el || !stage) return;
      const moving = busy.current.gesture || busy.current.animation !== 0;
      el.style.transform = !moving && isFitted(next) ? "" : `translate(${next.x}px, ${next.y}px) scale(${next.scale})`;
      el.style.willChange = moving ? "transform" : "";
      if (next.scale > 1.001) stage.dataset.zoomed = "";
      else delete stage.dataset.zoomed;
      tell();
    },
    [tell],
  );

  const stopAnimation = useCallback(() => {
    if (busy.current.animation) cancelAnimationFrame(busy.current.animation);
    busy.current.animation = 0;
  }, []);

  /** Goes to `target` on the spring (at once with reduced motion). */
  const animateTo = useCallback(
    (target: View) => {
      stopAnimation();
      if (reducedMotion()) return apply(target);
      const start = view.current,
        began = performance.now(),
        end = spring(SETTLE_MS / 1000);
      const frame = (now: number) => {
        const elapsed = now - began;
        if (elapsed >= SETTLE_MS) {
          busy.current.animation = 0;
          return apply(target);
        }
        busy.current.animation = requestAnimationFrame(frame);
        apply(mixView(start, target, spring(elapsed / 1000) / end));
      };
      busy.current.animation = requestAnimationFrame(frame);
      apply(start);
    },
    [apply, stopAnimation],
  );

  /** `scale` around the stage point `(px, py)`, kept in the frame. */
  const zoomedView = useCallback(
    (scale: number, px: number, py: number): View => {
      const g = geometry();
      if (!g) return view.current;
      if (Math.abs(scale - 1) < 1e-4) return FITTED;
      return clampView(g.fitted, g.frame, zoomAround(g.fitted, view.current, scale, px, py));
    },
    [geometry],
  );

  useImperativeHandle(
    ref,
    () => ({
      fittedRect() {
        const el = stageRef.current,
          g = geometry();
        if (!el || !g) return null;
        const r = el.getBoundingClientRect();
        return new DOMRect(r.left + g.fitted.left, r.top + g.fitted.top, g.fitted.width, g.fitted.height);
      },
      contentRect() {
        return contentRef.current?.getBoundingClientRect() ?? null;
      },
      zoomTo(scale) {
        const g = geometry();
        if (!g || !props.current.zoomable) return;
        const s = Math.min(g.max, Math.max(g.min, scale));
        animateTo(zoomedView(s, g.frame.left + g.frame.width / 2, g.frame.top + g.frame.height / 2));
      },
      panBy(dx, dy) {
        const g = geometry();
        if (!g || !props.current.zoomable) return;
        stopAnimation();
        const v = view.current;
        apply(clampView(g.fitted, g.frame, { scale: v.scale, x: v.x + dx, y: v.y + dy }));
      },
    }),
    [geometry, animateTo, zoomedView, stopAnimation, apply],
  );

  // The stage's size: measured before the first paint, then on every resize. A zoomed view keeps its scale and is clamped again.
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const stage = { width: el.clientWidth, height: el.clientHeight },
        insets = readInsets(el);
      insetsRef.current = insets;
      setLayout((was) => (was && JSON.stringify(was) === JSON.stringify({ stage, insets }) ? was : { stage, insets }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!layout) return;
    const g = geometry();
    if (!g) return;
    if (!busy.current.animation) apply(isFitted(view.current) ? FITTED : clampView(g.fitted, g.frame, view.current));
    tell();
  }, [layout, geometry, apply, tell]);

  // A new item (or no more zoom): back to fitted, told at once.
  useLayoutEffect(() => {
    stopAnimation();
    busy.current.gesture = false;
    apply(FITTED);
    tell();
  }, [width, height, zoomable, apply, tell, stopAnimation]);

  useEffect(() => () => stopAnimation(), [stopAnimation]);

  // The gestures, only when zoomable: otherwise every event is the content's own.
  useEffect(() => {
    const el = stageRef.current;
    if (!el || !zoomable) return;
    let pinchTimer = 0,
      idleTimer = 0,
      pointer = { x: 0, y: 0 };
    let swipe = { dx: 0, dy: 0, last: 0, locked: false };
    let drag: { id: number; x: number; y: number; view: View } | null = null;

    const point = (event: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect();
      return { x: event.clientX - r.left, y: event.clientY - r.top };
    };
    const gestureStart = () => {
      stopAnimation();
      if (busy.current.gesture) return;
      busy.current.gesture = true;
      apply(view.current);
    };
    const gestureEnd = () => {
      busy.current.gesture = false;
      apply(view.current);
    };
    const endPinch = () => {
      pinchTimer = 0;
      const g = geometry();
      busy.current.gesture = false;
      if (!g) return;
      const decision = pinchEnd(view.current.scale, g.max);
      if (decision.kind === "dismiss") {
        apply(view.current);
        props.current.onDismiss?.();
      } else if (decision.kind === "spring") animateTo(zoomedView(decision.to, pointer.x, pointer.y));
      else apply(view.current);
    };

    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const g = geometry();
      if (!g) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? g.stage.height : 1;
      if (event.ctrlKey) {
        gestureStart();
        pointer = point(event);
        const scale = pinchStep(view.current.scale, event.deltaY * unit, g.max);
        apply(clampView(g.fitted, g.frame, zoomAround(g.fitted, view.current, scale, pointer.x, pointer.y)));
        clearTimeout(pinchTimer);
        pinchTimer = window.setTimeout(endPinch, PINCH_END_MS);
        return;
      }
      if (pinchTimer) return;
      const now = performance.now();
      if (view.current.scale > 1.001) {
        gestureStart();
        const v = view.current;
        apply(clampView(g.fitted, g.frame, { scale: v.scale, x: v.x - event.deltaX * unit, y: v.y - event.deltaY * unit }));
        clearTimeout(idleTimer);
        idleTimer = window.setTimeout(gestureEnd, WHEEL_IDLE_MS);
        return;
      }
      // Fitted: a sideways swipe steps once, then the wheel is ignored until it has been quiet a while (its momentum included).
      if (swipe.locked && now - swipe.last < SWIPE_QUIET_MS) {
        swipe.last = now;
        return;
      }
      if (swipe.locked || now - swipe.last > SWIPE_GESTURE_MS) swipe = { dx: 0, dy: 0, last: now, locked: false };
      swipe.dx += event.deltaX * unit;
      swipe.dy += event.deltaY * unit;
      swipe.last = now;
      const step = swipeStep(swipe.dx, swipe.dy);
      if (step) {
        swipe.locked = true;
        props.current.onStep?.(step);
      }
    };

    const down = (event: PointerEvent) => {
      if (event.button !== 0 || view.current.scale <= 1.001 || pinchTimer) return;
      event.preventDefault();
      try {
        el.setPointerCapture(event.pointerId);
      } catch {
        // A pointer the browser no longer knows: the drag still follows it while it is over the stage.
      }
      gestureStart();
      el.dataset.dragging = "";
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, view: view.current };
    };
    const move = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      const g = geometry();
      if (!g) return;
      const v = drag.view;
      apply(clampView(g.fitted, g.frame, { scale: v.scale, x: v.x + event.clientX - drag.x, y: v.y + event.clientY - drag.y }));
    };
    const up = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      drag = null;
      delete el.dataset.dragging;
      if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId);
      gestureEnd();
    };
    const doubleClick = (event: MouseEvent) => {
      const g = geometry();
      if (!g) return;
      event.preventDefault();
      const target = doubleClickScale(view.current.scale, g.fitted, { width: props.current.width, height: props.current.height });
      const p = point(event);
      animateTo(zoomedView(Math.min(g.max, target), p.x, p.y));
    };

    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("dblclick", doubleClick);
    return () => {
      clearTimeout(pinchTimer);
      clearTimeout(idleTimer);
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("dblclick", doubleClick);
      delete el.dataset.dragging;
      busy.current.gesture = false;
    };
  }, [zoomable, geometry, apply, animateTo, zoomedView, stopAnimation]);

  const fitted = layout ? fitBox(layout.stage, { width, height }, layout.insets) : null;
  return (
    <div ref={stageRef} className="gl-stage" data-zoomable={zoomable ? "" : undefined}>
      <div
        ref={contentRef}
        className="gl-stage-content"
        style={{
          left: fitted?.left ?? 0,
          top: fitted?.top ?? 0,
          width: fitted?.width ?? 0,
          height: fitted?.height ?? 0,
          visibility: hidden || !fitted ? "hidden" : undefined,
        }}
      >
        {children}
      </div>
    </div>
  );
}
