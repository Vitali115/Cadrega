import { useContext, useEffect, useRef } from "react";
import { TabParked } from "./tabParked";
import { useCell } from "./ui";
import { surfaceContext } from "./surfaces/context";

/**
 * Orchestra's mark, as the person drew it (Cadrega 1.0's OrchestraIcon): a ring that is a
 * squircle at rest and, at each beat, breathes into a circle and back while it turns half
 * a turn. Stroke 2 on a 24 grid, round caps, the current text colour.
 *
 * It beats only while `working`, in sight and with motion allowed. There is no interval:
 * each beat is one finite animation (3 s: the turn in its first 1.5 s, the breath in its
 * first 1.6 s, then rest), and the next beat is started by the end of the one before, only
 * if something still works and the mark is still seen. When that stops being true no beat
 * follows: the chain ends by itself, and nothing is left running. A page parked or hidden,
 * a mark scrolled out of view, reduced motion: the next beat is not started, and the mark
 * starts again on its own when it is back in sight.
 *
 * A beat is drawn by hand, thirty times a second, as the native marks are paced
 * (`drawBeat`). As a Web Animation with a SMIL breath it was drawn at the display's rate:
 * with ten chats at work under it the Subagenti tab's page and the helper's GPU process
 * spent 1.9 s of CPU in 15 s on this ring alone (2026-11-13), four times what the ten chats'
 * own windows cost in the Panoramica. Between the breath's end and the next beat nothing
 * runs but one timer.
 */
export const ORCHESTRA_PATHS = {
  squircle: "M12 3c7.2 0 9 1.8 9 9s-1.8 9-9 9-9-1.8-9-9 1.8-9 9-9",
  circle: "M12 3c4.97 0 9 4.03 9 9s-4.03 9-9 9-9-4.03-9-9 4.03-9 9-9",
} as const;
/** One beat: the next starts when this one ends. */
export const BEAT_MS = 3000;
const TURN_MS = 1500;
const BREATH_MS = 1600;
/** Between two frames of a beat: thirty a second. */
const FRAME_MS = 33;

/** A cubic Bézier easing as CSS has it: the curve's y where its x is `t`. */
function bezier(x1: number, y1: number, x2: number, y2: number) {
  const at = (a: number, b: number, s: number) => 3 * a * s * (1 - s) * (1 - s) + 3 * b * s * s * (1 - s) + s * s * s;
  return (t: number) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let lo = 0,
      hi = 1;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (at(x1, x2, mid) < t) lo = mid;
      else hi = mid;
    }
    return at(y1, y2, (lo + hi) / 2);
  };
}
/** The turn's spring past its end and back (Cadrega 1.0's), and the breath's ease. */
const overshoot = bezier(0.34, 1.56, 0.64, 1);
const ease = bezier(0.42, 0, 0.58, 1);

/** The ring `k` of the way from the person's squircle (0) to their circle (1). */
export function ringPath(k: number) {
  const n = (v: number) => String(Math.round(v * 1000) / 1000);
  const a = n(7.2 + (4.97 - 7.2) * k),
    b = n(1.8 + (4.03 - 1.8) * k);
  return `M12 3c${a} 0 9 ${b} 9 9s-${b} 9-9 9-9-${b}-9-9 ${b}-9 9-9`;
}

/**
 * The mark `ms` into a beat that turns by `turn` degrees: how far it has breathed into the
 * circle (0 to 1 and back over the breath) and how far it has turned. Past the turn it is
 * half a turn round, which a ring that is the same upside down shows as no turn at all.
 */
export function beatAt(ms: number, turn: number) {
  const q = ms / BREATH_MS;
  const k = q >= 1 || q <= 0 ? 0 : q < 0.5 ? ease(q * 2) : 1 - ease((q - 0.5) * 2);
  const angle = ms >= TURN_MS || ms <= 0 ? 0 : turn * overshoot(ms / TURN_MS);
  return { k, angle };
}

/** What a beat under way gives the chain: its end, said once, and a way to stop it. */
export interface Beat {
  onfinish: (() => void) | null;
  oncancel: (() => void) | null;
  cancel(): void;
}

/**
 * One beat drawn by hand on the mark: its turn and its breath set a frame every `FRAME_MS`,
 * then nothing until the beat's end (one timer), then `onfinish`. Cancelled, the mark is at
 * rest at once.
 */
export function drawBeat(svg: SVGSVGElement, path: SVGPathElement, turn: number): Beat {
  const start = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  const rest = () => {
    svg.style.transform = "";
    path.setAttribute("d", ORCHESTRA_PATHS.squircle);
  };
  const beat: Beat = {
    onfinish: null,
    oncancel: null,
    cancel() {
      if (over) return;
      over = true;
      clearTimeout(timer);
      rest();
      beat.oncancel?.();
    },
  };
  const frame = () => {
    if (over) return;
    const ms = performance.now() - start;
    if (ms >= Math.max(TURN_MS, BREATH_MS)) {
      rest();
      timer = setTimeout(
        () => {
          if (over) return;
          over = true;
          beat.onfinish?.();
        },
        Math.max(0, BEAT_MS - ms),
      );
      return;
    }
    const { k, angle } = beatAt(ms, turn);
    svg.style.transform = `rotate(${Math.round(angle * 10) / 10}deg)`;
    path.setAttribute("d", ringPath(k));
    timer = setTimeout(frame, FRAME_MS);
  };
  frame();
  return beat;
}

/**
 * The chain of beats: one finite animation at a time, the next started by the end of the one
 * before, and only while `allowed` says so. Nothing else keeps it going, so once it is not
 * allowed no beat follows and nothing runs. A beat under way when it is paused ends as it
 * would (no jump); asked to start meanwhile, it waits for that end.
 */
export class Beats {
  private current?: Beat;
  private allowed: () => boolean = () => false;
  constructor(private beat: () => Beat | undefined) {}
  get beating() {
    return !!this.current;
  }
  /** A beat now if none is under way and it may; `allowed` is asked again before each one. */
  start(allowed?: () => boolean) {
    if (allowed) this.allowed = allowed;
    if (this.current || !this.allowed()) return;
    const animation = this.beat();
    if (!animation) return;
    this.current = animation;
    const end = () => {
      if (this.current !== animation) return;
      this.current = undefined;
      this.start();
    };
    animation.onfinish = end;
    animation.oncancel = end;
  }
  /** No beat after the one under way. */
  pause() {
    this.allowed = () => false;
  }
  /** Gone: the beat under way too. */
  cancel() {
    this.pause();
    this.current?.cancel();
  }
}

export function OrchestraMark({
  size = 16,
  working = false,
  className,
  label,
  ink = false,
}: {
  size?: number;
  /** Something under it works now: it beats. */
  working?: boolean;
  className?: string;
  /** Drawn to its ink (the ring, stroke included, in 2–22 of its 24 box: the squircle and the
   * circle it breathes into have the same bounds), as a sidebar row's end measures its signs. */
  ink?: boolean;
  /** Read aloud in its place; without it the mark is decoration. */
  label?: string;
}) {
  const svg = useRef<SVGSVGElement>(null),
    ring = useRef<SVGPathElement>(null),
    beats = useRef<Beats | null>(null);
  const parked = useContext(TabParked);
  // A surface of the native shell that is parked is out of sight even if its page is not hidden.
  const shown = useCell(surfaceContext).visible ?? true;
  useEffect(() => {
    const element = svg.current;
    if (!element || !working || parked || !shown) return;
    beats.current ??= new Beats(() => (ring.current ? drawBeat(element, ring.current, Math.random() < 0.5 ? 180 : -180) : undefined));
    const chain = beats.current;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let inView = true;
    const allowed = () => inView && !document.hidden && !reduced?.matches;
    const look = () => chain.start();
    const view =
      typeof IntersectionObserver === "function"
        ? new IntersectionObserver((entries) => {
            inView = entries.at(-1)?.isIntersecting ?? true;
            chain.start();
          })
        : undefined;
    view?.observe(element);
    // Outside the front-only rule: the page's visibility, no key and no pointer.
    document.addEventListener("visibilitychange", look);
    reduced?.addEventListener?.("change", look);
    chain.start(allowed);
    return () => {
      // The beat under way ends as it would; none follows it.
      chain.pause();
      view?.disconnect();
      document.removeEventListener("visibilitychange", look);
      reduced?.removeEventListener?.("change", look);
    };
  }, [working, parked, shown]);
  // Taken away mid-beat, nothing of it stays.
  useEffect(() => () => beats.current?.cancel(), []);
  return (
    <svg
      ref={svg}
      className={`orchestra-ring${className ? ` ${className}` : ""}`}
      data-working={working || undefined}
      width={size}
      height={size}
      viewBox={ink ? "2 2 20 20" : "0 0 24 24"}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <path ref={ring} d={ORCHESTRA_PATHS.squircle} />
    </svg>
  );
}
