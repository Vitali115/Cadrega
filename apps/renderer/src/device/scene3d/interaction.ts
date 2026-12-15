import type { TouchPhase } from "../deviceInputProtocol";
import type { BodyId } from "./bodies";
import { hingeStopFor, type Hinge, type HingeStop, type Orbit } from "./motion";
import type { PanelHit } from "./touch";

/**
 * What the hand does to the 3D body, decided here and nowhere else:
 * - a press on the lit screen is a finger on the simulator, and stays one until it is lifted, even
 *   past the screen's edge; the body does not move meanwhile;
 * - a press anywhere else (or with ⌥) turns the body;
 * - two fingers on the trackpad scroll the simulator over its screen, and turn the body off it;
 * - a pinch comes closer or goes away; over the Duo's body it opens and closes the fold.
 *
 * The stage answers where a pointer is; the session takes the touches. Both are given as the few
 * calls used, so the tests drive this with a body of numbers.
 */

export interface InteractionStage {
  readonly bodyId: BodyId;
  readonly orbit: Orbit;
  readonly hinge: Hinge;
  /** The point of the lit screen under a point of the view (0..1), or null; `held` continues a drag. */
  screenPoint(x: number, y: number, held?: PanelHit | null): { x: number; y: number; hit: PanelHit } | null;
  overBody(x: number, y: number): boolean;
  /** Something moved: draw. */
  touch(): void;
}

export interface InteractionInput {
  /** Whether the simulator takes input now. */
  ready(): boolean;
  /** A finger on the picture the person sees (0..1). */
  touch(phase: TouchPhase, x: number, y: number): void;
  /** A scroll at a point of the picture, by fractions of it. */
  wheel(at: { x: number; y: number }, dx: number, dy: number): void;
  /** The fold came to rest at a stop by the person's hand. */
  folded?(stop: HingeStop): void;
}

export interface WheelInput {
  /** The pointer in the view, 0..1 from its top-left. */
  readonly x: number;
  readonly y: number;
  readonly deltaX: number;
  readonly deltaY: number;
  /** 0 pixels, 1 lines, 2 pages. */
  readonly deltaMode: number;
  /** A pinch on the trackpad arrives as a wheel with ctrl. */
  readonly ctrlKey: boolean;
  /** The view's size in pixels. */
  readonly width: number;
  readonly height: number;
}

export type PressKind = "touch" | "orbit";

export function createInteraction(stage: () => InteractionStage | null, input: InteractionInput, now: () => number = () => performance.now()) {
  let press: { id: number; kind: PressKind; x: number; y: number; point: { x: number; y: number } | null; hit: PanelHit | null } | null = null;
  let pinch: "zoom" | "fold" | null = null;
  let scrolling = false;

  const endPinch = () => {
    const s = stage();
    if (pinch === "fold" && s) {
      s.hinge.release(now());
      input.folded?.(s.hinge.target);
    } else if (pinch === "zoom" && s) s.orbit.zoomEnd();
    pinch = null;
    s?.touch();
  };

  return {
    get pressed(): PressKind | null {
      return press?.kind ?? null;
    },
    /** `px`, `py` are the pointer in pixels (the turn is by distance, whatever the view's size). */
    down(id: number, x: number, y: number, px: number, py: number, options: { alt?: boolean } = {}): PressKind | null {
      const s = stage();
      if (!s || press) return null;
      if (pinch) endPinch();
      const at = !options.alt && input.ready() ? s.screenPoint(x, y) : null;
      if (at) {
        press = { id, kind: "touch", x: px, y: py, point: { x: at.x, y: at.y }, hit: at.hit };
        input.touch("begin", at.x, at.y);
        return "touch";
      }
      press = { id, kind: "orbit", x: px, y: py, point: null, hit: null };
      s.orbit.grab(now());
      s.touch();
      return "orbit";
    },
    move(id: number, x: number, y: number, px: number, py: number) {
      const s = stage();
      if (!s || press?.id !== id) return;
      if (press.kind === "touch") {
        const at = s.screenPoint(x, y, press.hit);
        if (!at) return;
        press.point = { x: at.x, y: at.y };
        press.hit = at.hit;
        input.touch("move", at.x, at.y);
        return;
      }
      s.orbit.dragBy(px - press.x, py - press.y, now());
      press.x = px;
      press.y = py;
      s.touch();
    },
    /** Lifted, cancelled, or the capture lost: a finger down is always lifted where it last was. */
    up(id?: number) {
      if (!press || (id !== undefined && press.id !== id)) return;
      const ended = press;
      press = null;
      if (ended.kind === "touch") {
        if (ended.point) input.touch("end", ended.point.x, ended.point.y);
        return;
      }
      const s = stage();
      s?.orbit.release(now());
      s?.touch();
    },
    /** True when the wheel was taken (the page must not scroll with it). */
    wheel(event: WheelInput): boolean {
      const s = stage();
      if (!s || press) return !!press;
      if (![event.deltaX, event.deltaY, event.width, event.height].every(Number.isFinite) || !(event.width > 0) || !(event.height > 0)) return false;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? event.height : 1;
      const dx = event.deltaX * unit,
        dy = event.deltaY * unit;
      if (event.ctrlKey) {
        scrolling = false;
        if (!pinch) {
          pinch = s.bodyId === "duo" && s.overBody(event.x, event.y) ? "fold" : "zoom";
          if (pinch === "fold") s.hinge.grab(now());
        }
        // Fingers apart (a negative delta) open the fold, or come closer.
        if (pinch === "fold") s.hinge.moveTo(s.hinge.angle - dy * 1.2, now());
        else s.orbit.zoomBy(Math.exp(Math.max(-0.5, Math.min(0.5, -dy * 0.01))));
        s.touch();
        return true;
      }
      if (pinch) endPinch();
      const at = input.ready() ? s.screenPoint(event.x, event.y) : null;
      if (at) {
        // How the picture runs under the pointer: a scroll follows the picture as it stands, however the body is turned.
        const ex = 6 / event.width,
          ey = 6 / event.height;
        const right = s.screenPoint(event.x + ex, event.y, at.hit),
          below = s.screenPoint(event.x, event.y + ey, at.hit);
        if (right && below) {
          const ax = (right.x - at.x) / 6,
            ay = (right.y - at.y) / 6,
            bx = (below.x - at.x) / 6,
            by = (below.y - at.y) / 6;
          scrolling = true;
          input.wheel({ x: at.x, y: at.y }, ax * dx + bx * dy, ay * dx + by * dy);
          return true;
        }
      }
      // A scroll that began on the screen and slid off it does not start turning the body.
      if (scrolling) return true;
      s.orbit.nudge(-dx, -dy);
      s.touch();
      return true;
    },
    /** The trackpad went quiet: a pinch ends, a scroll may become a turn again. */
    wheelEnd() {
      scrolling = false;
      if (pinch) endPinch();
    },
    /** The window lost its focus, the view goes: nothing stays held. */
    cancel() {
      this.up();
      this.wheelEnd();
    },
  };
}

export type Interaction = ReturnType<typeof createInteraction>;

/** The stop the fold's control shows as chosen. */
export const hingeStopShown = (angle: number): HingeStop => hingeStopFor(angle);
