import { atRest, stepSpring, type SpringConfig, type SpringState } from "./spring";

/** Longest step a frame may take: after a hidden tab or a stall the spring does not jump. */
const MAX_DT = 1 / 30;

export interface FrameClock {
  request: (cb: (now: number) => void) => number;
  cancel: (id: number) => void;
}

const browserClock: FrameClock = {
  request: (cb) => requestAnimationFrame(cb),
  cancel: (id) => cancelAnimationFrame(id),
};

/**
 * A handful of named values, each on its own spring, written out through
 * `apply` once per frame while any of them moves. Nothing runs at rest: the
 * frame loop starts on `to` and stops when every value has landed. React does
 * not re-render for any of this; `apply` writes styles directly.
 */
export class SpringDriver<K extends string> {
  private state: Record<K, SpringState>;
  private target: Record<K, number>;
  private config: Record<K, SpringConfig>;
  private frame = 0;
  private last = 0;
  private running = false;
  /** Called once when every value has landed (and after a jump). */
  onRest: (() => void) | null = null;

  constructor(
    initial: Record<K, number>,
    private readonly apply: (values: Readonly<Record<K, number>>) => void,
    private readonly clock: FrameClock = browserClock,
  ) {
    const keys = Object.keys(initial) as K[];
    this.state = {} as Record<K, SpringState>;
    this.target = {} as Record<K, number>;
    this.config = {} as Record<K, SpringConfig>;
    for (const k of keys) {
      this.state[k] = { x: initial[k], v: 0 };
      this.target[k] = initial[k];
      this.config[k] = { mass: 1, stiffness: 500, damping: 32 };
    }
    this.apply(this.values());
  }

  /** Sends some values toward new targets; `immediate` jumps there (reduced motion, first layout). */
  to(targets: Partial<Record<K, number>>, config: SpringConfig, immediate = false) {
    let moved = false;
    for (const k of Object.keys(targets) as K[]) {
      const t = targets[k];
      if (t === undefined || !Number.isFinite(t)) continue;
      if (immediate) {
        this.config[k] = config;
        this.state[k] = { x: t, v: 0 };
        this.target[k] = t;
        moved = true;
        continue;
      }
      // A new target takes the new spring; the same target keeps the spring it is on
      // (a re-measure mid-flight must not turn the alert's bounce into a plain open).
      if (this.target[k] !== t) {
        this.config[k] = config;
        this.target[k] = t;
        moved = true;
      } else if (!atRest(this.state[k], t)) moved = true;
    }
    if (immediate) {
      this.apply(this.values());
      if (!this.running) this.onRest?.();
      return;
    }
    if (moved && !this.running) {
      this.running = true;
      this.last = 0;
      this.frame = this.clock.request(this.tick);
    }
  }

  /** Where every value is now. */
  values(): Record<K, number> {
    const out = {} as Record<K, number>;
    for (const k of Object.keys(this.state) as K[]) out[k] = this.state[k].x;
    return out;
  }

  get moving() {
    return this.running;
  }

  dispose() {
    if (this.running) this.clock.cancel(this.frame);
    this.running = false;
  }

  private tick = (now: number) => {
    const dt = this.last ? Math.min((now - this.last) / 1000, MAX_DT) : 1 / 60;
    this.last = now;
    let busy = false;
    for (const k of Object.keys(this.state) as K[]) {
      const target = this.target[k];
      const s = this.state[k];
      if (atRest(s, target)) {
        this.state[k] = { x: target, v: 0 };
        continue;
      }
      const next = stepSpring(s.x, s.v, target, this.config[k], dt);
      this.state[k] = atRest(next, target) ? { x: target, v: 0 } : next;
      busy ||= this.state[k].x !== target;
    }
    this.apply(this.values());
    if (busy) this.frame = this.clock.request(this.tick);
    else {
      this.running = false;
      this.onRest?.();
    }
  };
}

/** Whether the system asks for less motion; follows the setting as it changes. */
export function watchReducedMotion(onChange: (reduced: boolean) => void): () => void {
  if (typeof matchMedia !== "function") {
    onChange(false);
    return () => {};
  }
  const query = matchMedia("(prefers-reduced-motion: reduce)");
  const update = () => onChange(query.matches);
  update();
  query.addEventListener("change", update);
  return () => query.removeEventListener("change", update);
}
