/**
 * The moveset's motion, measured frame by frame on the reference recordings
 * (docs/moveset.md): macOS Spaces and Mission Control (2026-10-27 14.56.48) and
 * Safari's tab overview (16.48.02).
 *
 *   Spaces       pitch = width + gap (66 pt of 1728 = 3.8 %); release: spring
 *                ω 15.8 rad/s, ζ 1.24 carrying the finger's speed (rms 0.5 px)
 *   edge         rubber band, back with a critically damped spring ω 13
 *   Panoramica   follows the fingers; released, it settles with τ ≈ 50 ms (ω 20)
 */
export const SPACES = { w: 15.8, z: 1.24 } as const;
export const EDGE = { w: 13, z: 1 } as const;
export const PANORAMA = { w: 20, z: 1 } as const;
export const PANORAMA_KEY = { w: 18, z: 1 } as const;

/**
 * A value that follows its target: x'' = −ω²(x − target) − 2ζωx', integrated in
 * 1/960 s substeps, so any frame rate gives the same curve and nothing drifts.
 * Interruptible: a new target keeps the speed it has.
 */
export class Spring {
  x: number;
  v = 0;
  target: number;
  w = 15;
  z = 1;
  live = false;
  private done: (() => void) | null = null;
  constructor(
    x: number,
    readonly eps: number,
  ) {
    this.x = x;
    this.target = x;
  }
  to(target: number, motion: { w: number; z: number }, v?: number): Promise<void> {
    this.target = target;
    this.w = motion.w;
    this.z = motion.z;
    if (v !== undefined) this.v = v;
    this.live = true;
    // A target replaced before it is reached never resolves: what waited for it
    // (a commit) belongs to the motion that was interrupted.
    return new Promise((resolve) => (this.done = resolve));
  }
  set(x: number) {
    this.x = this.target = x;
    this.v = 0;
    this.live = false;
    const done = this.done;
    this.done = null;
    done?.();
  }
  /** A copy to run ahead of time: what it reaches resolves nothing. */
  ghost() {
    const g = new Spring(this.x, this.eps);
    g.v = this.v;
    g.target = this.target;
    g.w = this.w;
    g.z = this.z;
    g.live = this.live;
    return g;
  }
  /** Where a motion played ahead of time has got to; its target stays. */
  place(x: number, v: number) {
    this.x = x;
    this.v = v;
  }
  /** Holds the value where a finger puts it: no motion of its own. */
  hold(x: number) {
    this.x = x;
    this.live = false;
    this.done = null;
  }
  step(dt: number) {
    if (!this.live) return;
    const n = Math.max(1, Math.ceil(dt * 960)),
      h = dt / n;
    for (let i = 0; i < n; i++) {
      const a = -this.w * this.w * (this.x - this.target) - 2 * this.z * this.w * this.v;
      this.v += a * h;
      this.x += this.v * h;
    }
    if (Math.abs(this.x - this.target) < this.eps && Math.abs(this.v) < this.eps * 20) this.set(this.target);
  }
}

/** UIScrollView's rubber band: the further past the edge, the less it gives. */
export function rubber(over: number, dimension: number) {
  const o = Math.abs(over);
  return Math.sign(over) * (1 - 1 / ((o * 0.55) / dimension + 1)) * dimension;
}

export interface Sample {
  t: number;
  v: number;
}
/** Keeps the last 80 ms of positions. */
export function pushSample(list: Sample[], t: number, v: number) {
  list.push({ t, v });
  while (list.length > 2 && t - list[0]!.t > 80) list.shift();
}
/** Speed over the samples kept (units per second). */
export function velocity(list: Sample[]) {
  if (list.length < 2) return 0;
  const a = list[0]!,
    b = list[list.length - 1]!,
    dt = (b.t - a.t) / 1000;
  return dt > 0.004 ? (b.v - a.v) / dt : 0;
}

/**
 * One loop for every motion of the moveset: it runs while something moves and
 * stops when nothing does, so an idle window costs no frame at all.
 */
export class Loop {
  private raf = 0;
  private last = 0;
  constructor(private frame: (dt: number) => boolean) {}
  wake() {
    if (this.raf) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.tick);
  }
  private tick = (now: number) => {
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.raf = this.frame(dt) ? requestAnimationFrame(this.tick) : 0;
  };
  stop() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }
}
