/**
 * Springs for the island, solved exactly rather than stepped: a value keeps its
 * position and velocity, and each frame asks where a damped spring started from
 * there would be `dt` seconds later. Retargeting mid-flight is therefore free —
 * the new spring starts from the current position with the current velocity, as
 * the hardware island does when it is tapped while still growing.
 *
 * The presets are the ones stored in the Figma file the island was drawn from
 * («iOS17 Dynamic Island Components», see .test-data/isola/design.md): Figma
 * keeps a custom spring as [mass, stiffness, damping, initial velocity].
 * No DOM here: the tests read it in Node.
 */

export interface SpringConfig {
  mass: number;
  stiffness: number;
  damping: number;
}

export const SPRINGS = {
  /** Prototype page, compact → expanded: [1, 500, 32] (Figma: 0.476 s). Damping ratio 0.72: one soft overshoot. */
  open: { mass: 1, stiffness: 500, damping: 32 },
  /** Prototype page, expanded → compact: [1, 1174, 68.57] (Figma: 0.326 s). Critically damped: no bounce. */
  close: { mass: 1, stiffness: 1174, damping: 68.57 },
  /** Component set, compact → expanded swap (Music, AirPlay): [1, 358, 17.3] (Figma: 0.847 s). The playful one. */
  swap: { mass: 1, stiffness: 358, damping: 17.3 },
  /** Component set, Ongoing Call expanded → compact: [1, 297, 16.8] (Figma: 0.875 s). */
  settle: { mass: 1, stiffness: 297, damping: 16.8 },
} as const satisfies Record<string, SpringConfig>;

/**
 * A spring that reaches its target as fast as it can without ever passing it: damping at
 * exactly 2·√(stiffness·mass). The capsule's outline moves on these (Island.tsx): nothing bounces.
 */
export const criticallyDamped = (stiffness: number, mass = 1): SpringConfig => ({ mass, stiffness, damping: 2 * Math.sqrt(stiffness * mass) });

/** Figma's OUT_CUBIC, used by the file for plain variant swaps over 0.3 s. */
export const EASE_OUT_CUBIC = "cubic-bezier(0, 0, 0.58, 1)";
export const EASE_OUT_CUBIC_MS = 300;

export interface SpringState {
  /** Where the value is. */
  x: number;
  /** How fast it moves, in units per second. */
  v: number;
}

/** The damping ratio: below 1 it overshoots, at 1 or above it does not. */
export function dampingRatio(c: SpringConfig) {
  return c.damping / (2 * Math.sqrt(c.stiffness * c.mass));
}

/**
 * Where a spring that is at `from` with `velocity`, pulled toward `target`, is
 * after `dt` seconds — and how fast it moves then. Exact for the three regimes.
 */
export function stepSpring(from: number, velocity: number, target: number, c: SpringConfig, dt: number): SpringState {
  if (dt <= 0) return { x: from, v: velocity };
  const w0 = Math.sqrt(c.stiffness / c.mass);
  const zeta = dampingRatio(c);
  const d0 = from - target;
  const v0 = velocity;
  if (Math.abs(zeta - 1) < 1e-4) {
    const b = v0 + w0 * d0;
    const e = Math.exp(-w0 * dt);
    return { x: target + (d0 + b * dt) * e, v: (b - w0 * (d0 + b * dt)) * e };
  }
  if (zeta < 1) {
    const a = zeta * w0;
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    const b = (v0 + a * d0) / wd;
    const e = Math.exp(-a * dt);
    const cos = Math.cos(wd * dt);
    const sin = Math.sin(wd * dt);
    return {
      x: target + e * (d0 * cos + b * sin),
      v: e * ((b * wd - a * d0) * cos - (d0 * wd + a * b) * sin),
    };
  }
  const s = Math.sqrt(zeta * zeta - 1);
  const r1 = -w0 * (zeta - s);
  const r2 = -w0 * (zeta + s);
  const c2 = (v0 - r1 * d0) / (r2 - r1);
  const c1 = d0 - c2;
  const e1 = Math.exp(r1 * dt);
  const e2 = Math.exp(r2 * dt);
  return { x: target + c1 * e1 + c2 * e2, v: r1 * c1 * e1 + r2 * c2 * e2 };
}

/** At rest: closer than `delta` to the target and slower than `speed`. */
export function atRest(s: SpringState, target: number, delta = 0.01, speed = 0.05) {
  return Math.abs(s.x - target) < delta && Math.abs(s.v) < speed;
}

/**
 * How long a spring takes to come to rest over `distance`, in seconds, sampled
 * at 240 Hz. Used to time the content's crossfade against the shape, and by the
 * tests to check the presets against Figma's own durations.
 */
export function settleTime(c: SpringConfig, distance = 100, delta = 0.1, velocity = 0): number {
  let s: SpringState = { x: distance, v: velocity };
  const dt = 1 / 240;
  let restingSince = 0;
  for (let t = 0; t < 10; t += dt) {
    s = stepSpring(s.x, s.v, 0, c, dt);
    if (Math.abs(s.x) < delta && Math.abs(s.v) < delta * 10) {
      if (!restingSince) restingSince = t + dt;
    } else restingSince = 0;
    if (restingSince && t + dt - restingSince > 0.05) return restingSince;
  }
  return 10;
}

/** The largest overshoot past the target, as a fraction of the distance travelled. */
export function overshoot(c: SpringConfig, distance = 100): number {
  let s: SpringState = { x: distance, v: 0 };
  let most = 0;
  const dt = 1 / 240;
  for (let t = 0; t < 4; t += dt) {
    s = stepSpring(s.x, s.v, 0, c, dt);
    if (s.x < 0) most = Math.max(most, -s.x / distance);
  }
  return most;
}

/**
 * A spring as a CSS `linear()` easing, for the parts that are cheaper animated
 * by the compositor (the content's crossfade and scale). `points` samples over
 * the spring's own settle time; returns the easing and that duration in ms.
 */
export function springEasing(c: SpringConfig, points = 40): { easing: string; ms: number } {
  const seconds = Math.max(0.05, settleTime(c, 1, 0.001));
  const dt = seconds / points;
  const values: string[] = [];
  let s: SpringState = { x: 0, v: 0 };
  values.push("0");
  for (let i = 1; i <= points; i++) {
    s = stepSpring(s.x, s.v, 1, c, dt);
    values.push(String(Math.round((i === points ? 1 : s.x) * 1000) / 1000));
  }
  return { easing: `linear(${values.join(", ")})`, ms: Math.round(seconds * 1000) };
}
