import { HERO_EASING, HERO_MS, reducedMotion } from "./motion";
import "./gallery-detail.css";

/**
 * An item flying between its cell in the grid and its place in the detail (docs/galleria.md,
 * «Movimento»): a copy of its picture drawn over the pane, moved from one box to the other.
 *
 * One element flies: a wrapper with `overflow: hidden` whose box and corner radius are animated
 * (Web Animations, `HERO_MS` on `HERO_EASING`); the picture fills it, an `img` in it covering it.
 * So a picture cropped square in its cell opens up to its whole self as the wrapper reaches the
 * picture's own proportions, and closes back into the square on its way home.
 */
export interface Flight {
  /** The element the copy is drawn in: it covers the pane, and the boxes below are told in the viewport's coordinates. */
  layer: HTMLElement;
  /** What flies: a node the flight may take and resize freely (a clone of the tile's picture). It fills its box, cropped to it when their proportions differ. */
  picture: HTMLElement;
  from: DOMRect;
  to: DOMRect;
  /** The corner radius at each end, in px. */
  radius: { from: number; to: number };
}

export interface FlightRun {
  /** Settles when the picture has landed (or at once with reduced motion); the copy is then removed. */
  finished: Promise<void>;
  /** Ends it now where it is and removes the copy; `finished` still settles. */
  cancel(): void;
}

export interface FlightFrame {
  left: string;
  top: string;
  width: string;
  height: string;
  borderRadius: string;
}

type Rect = { left: number; top: number; width: number; height: number };

/** The flight's two keyframes, in the layer's own px: `layer` is the layer's viewport box (its padding box's origin). */
export function flightKeyframes(layer: { left: number; top: number }, from: Rect, to: Rect, radius: Flight["radius"]): [FlightFrame, FlightFrame] {
  const frame = (box: Rect, r: number): FlightFrame => ({
    left: `${box.left - layer.left}px`,
    top: `${box.top - layer.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
    borderRadius: `${r}px`,
  });
  return [frame(from, radius.from), frame(to, radius.to)];
}

/** The flight's timing: measured on Photos, an ease-in-out of a quarter of a second. */
export const FLIGHT_TIMING: KeyframeAnimationOptions = { duration: HERO_MS, easing: HERO_EASING, fill: "forwards" };

export function fly({ layer, picture, from, to, radius }: Flight): FlightRun {
  if (reducedMotion()) return { finished: Promise.resolve(), cancel() {} };

  const wrapper = document.createElement("div");
  wrapper.className = "gl-fly";
  picture.classList.add("gl-fly-picture");
  wrapper.append(picture);

  const box = layer.getBoundingClientRect();
  const origin = { left: box.left + layer.clientLeft, top: box.top + layer.clientTop };
  const frames = flightKeyframes(origin, from, to, radius);
  Object.assign(wrapper.style, frames[0]);
  layer.append(wrapper);

  let settle!: () => void;
  const finished = new Promise<void>((resolve) => (settle = resolve));
  let done = false;
  const end = () => {
    if (done) return;
    done = true;
    wrapper.remove();
    settle();
  };

  let animation: Animation | null = null;
  try {
    animation = wrapper.animate(frames as unknown as Keyframe[], FLIGHT_TIMING);
    animation.addEventListener("finish", end);
    animation.addEventListener("cancel", end);
  } catch {
    end();
  }
  return {
    finished,
    cancel() {
      // Where it is: the copy goes now, frozen in place for the last frame it is seen.
      animation?.pause();
      end();
    },
  };
}
