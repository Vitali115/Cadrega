/**
 * How the 3D body moves: springs with mass, nothing eased by a clock. A spring is stepped in
 * fixed slices, so the motion is the same at 60 or 120 frames a second, and it says when it has
 * come to rest: the stage draws while anything here is still moving and not one frame more.
 */

const STEP = 1 / 240;
/** A frame that took longer than this (the tab was away) moves as if it took this. */
const MAX_FRAME = 1 / 20;

export interface SpringOptions {
  /** Undamped oscillations per second: how quick. */
  readonly frequency: number;
  /** 1 comes to rest without passing its target, less passes it and comes back. */
  readonly damping: number;
  /** Closer than this and slower than `restSpeed`: at rest. */
  readonly restDistance?: number;
  readonly restSpeed?: number;
}

export class Spring {
  value: number;
  velocity = 0;
  target: number;
  private readonly omega: number;
  private readonly zeta: number;
  private readonly restDistance: number;
  private readonly restSpeed: number;

  constructor(value: number, options: SpringOptions) {
    this.value = value;
    this.target = value;
    this.omega = 2 * Math.PI * options.frequency;
    this.zeta = options.damping;
    this.restDistance = options.restDistance ?? 1e-4;
    this.restSpeed = options.restSpeed ?? 1e-3;
  }

  get resting() {
    return Math.abs(this.value - this.target) <= this.restDistance && Math.abs(this.velocity) <= this.restSpeed;
  }

  /** There at once (reduced motion, a first pose). */
  snap(value = this.target) {
    this.value = value;
    this.target = value;
    this.velocity = 0;
  }

  /** Moves by `seconds`; true while it is still moving after it. */
  step(seconds: number): boolean {
    if (this.resting) {
      this.value = this.target;
      this.velocity = 0;
      return false;
    }
    let left = Math.min(MAX_FRAME, Math.max(0, seconds));
    while (left > 1e-9) {
      const dt = Math.min(STEP, left);
      left -= dt;
      const acceleration = -this.omega * this.omega * (this.value - this.target) - 2 * this.zeta * this.omega * this.velocity;
      this.velocity += acceleration * dt;
      this.value += this.velocity * dt;
    }
    if (this.resting) {
      this.value = this.target;
      this.velocity = 0;
      return false;
    }
    return true;
  }
}

// ── turning the body ──────────────────────────────────────────────────────────

/** Radians of turn per pixel dragged. */
export const ORBIT_GAIN = 0.0062;
/** How far it tips forwards or back before the pull-back starts. */
export const PITCH_LIMIT = (72 * Math.PI) / 180;
/** Nearer than this to upright when let go, it comes to rest exactly upright. */
export const UPRIGHT_CATCH = (7 * Math.PI) / 180;
/** The most it gives past that limit under the hand, however far the hand goes. */
export const PITCH_GIVE = (20 * Math.PI) / 180;
export const ZOOM_MIN = 0.55;
export const ZOOM_MAX = 2.6;

/**
 * The body's turn under the hand: it follows a drag exactly, keeps going when thrown and slows as
 * a thing with weight does, stays where it is left (a button puts it upright again), and is pulled
 * back when tipped past its limit.
 */
export class Orbit {
  yaw = 0;
  pitch = 0;
  zoom = 1;
  private yawVelocity = 0;
  private pitchVelocity = 0;
  private dragging = false;
  private lastDragAt = 0;
  /** Where the hand has taken the tip, before the limit's resistance. */
  private handPitch = 0;
  /** Set while a spring carries it home (the button, the catch near upright). */
  private home: { yaw: Spring; pitch: Spring } | null = null;
  private readonly zoomSpring = new Spring(1, { frequency: 3.2, damping: 1, restDistance: 5e-4, restSpeed: 5e-3 });

  constructor(private readonly rest: { yaw: number; pitch: number } = { yaw: 0, pitch: 0 }) {
    this.yaw = rest.yaw;
    this.pitch = rest.pitch;
  }

  get moving() {
    return !this.dragging && (this.home !== null || Math.abs(this.yawVelocity) > 0.02 || Math.abs(this.pitchVelocity) > 0.02 || this.outOfBounds() || !this.zoomSpring.resting);
  }

  get held() {
    return this.dragging;
  }

  private outOfBounds() {
    return Math.abs(this.pitch - this.rest.pitch) > PITCH_LIMIT + 1e-4;
  }

  /** Past the limit the body gives less and less: a band that never stretches beyond `PITCH_GIVE`. */
  private banded(hand: number) {
    const off = hand - this.rest.pitch;
    const over = Math.abs(off) - PITCH_LIMIT;
    if (over <= 0) return hand;
    return this.rest.pitch + Math.sign(off) * (PITCH_LIMIT + PITCH_GIVE * (1 - 1 / ((over * 0.55) / PITCH_GIVE + 1)));
  }

  /** The hand's place that shows as this tip (the other way of `banded`). */
  private unbanded(pitch: number) {
    const off = pitch - this.rest.pitch;
    const shown = Math.min(Math.abs(off) - PITCH_LIMIT, PITCH_GIVE * 0.98);
    if (shown <= 0) return pitch;
    return this.rest.pitch + Math.sign(off) * (PITCH_LIMIT + (PITCH_GIVE / 0.55) * (1 / (1 - shown / PITCH_GIVE) - 1));
  }

  grab(now: number) {
    this.dragging = true;
    this.home = null;
    this.yawVelocity = 0;
    this.pitchVelocity = 0;
    this.lastDragAt = now;
    this.handPitch = this.unbanded(this.pitch);
  }

  /** A drag of `dx`, `dy` pixels: the body turns with it at once. Past its limit it resists. */
  dragBy(dx: number, dy: number, now: number) {
    if (!this.dragging) this.grab(now);
    const seconds = Math.max(1 / 240, Math.min(0.1, (now - this.lastDragAt) / 1000));
    this.lastDragAt = now;
    const dYaw = dx * ORBIT_GAIN;
    this.handPitch += dy * ORBIT_GAIN;
    const pitch = this.banded(this.handPitch);
    const dPitch = pitch - this.pitch;
    this.yaw += dYaw;
    this.pitch = pitch;
    // The hand's speed, smoothed: what it is thrown with when let go.
    const blend = 0.35;
    this.yawVelocity += (dYaw / seconds - this.yawVelocity) * blend;
    this.pitchVelocity += (dPitch / seconds - this.pitchVelocity) * blend;
  }

  release(now: number) {
    if (!this.dragging) return;
    this.dragging = false;
    // A hand that stopped before letting go throws nothing.
    if (now - this.lastDragAt > 90) {
      this.yawVelocity = 0;
      this.pitchVelocity = 0;
    }
    const cap = 14;
    this.yawVelocity = Math.max(-cap, Math.min(cap, this.yawVelocity));
    this.pitchVelocity = Math.max(-cap, Math.min(cap, this.pitchVelocity));
  }

  /** Two fingers on the trackpad, away from the screen: a turn without a hold. */
  nudge(dx: number, dy: number) {
    this.home = null;
    this.yaw += dx * ORBIT_GAIN;
    this.pitch = Math.max(this.rest.pitch - PITCH_LIMIT, Math.min(this.rest.pitch + PITCH_LIMIT, this.pitch + dy * ORBIT_GAIN));
  }

  /** A pinch: `factor` above 1 comes closer. */
  zoomBy(factor: number) {
    if (!Number.isFinite(factor) || factor <= 0) return;
    const next = this.zoomSpring.target * factor;
    // Past its ends it gives a little, and comes back when the pinch ends.
    this.zoomSpring.target = Math.max(ZOOM_MIN * 0.85, Math.min(ZOOM_MAX * 1.12, next));
  }

  /** The pinch ended: back inside its ends. */
  zoomEnd() {
    this.zoomSpring.target = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, this.zoomSpring.target));
  }

  /** Upright again, the shortest way round, with a spring. */
  reset() {
    this.dragging = false;
    const turns = Math.round((this.yaw - this.rest.yaw) / (2 * Math.PI));
    const yaw = new Spring(this.yaw, { frequency: 1.9, damping: 0.74 });
    yaw.velocity = this.yawVelocity;
    yaw.target = this.rest.yaw + turns * 2 * Math.PI;
    const pitch = new Spring(this.pitch, { frequency: 1.9, damping: 0.74 });
    pitch.velocity = this.pitchVelocity;
    pitch.target = this.rest.pitch;
    this.home = { yaw, pitch };
    this.zoomSpring.target = 1;
  }

  /** There at once: the first pose, reduced motion. */
  settle() {
    if (this.home) {
      this.yaw = this.home.yaw.target;
      this.pitch = this.home.pitch.target;
      this.home = null;
    }
    this.yawVelocity = 0;
    this.pitchVelocity = 0;
    this.pitch = Math.max(this.rest.pitch - PITCH_LIMIT, Math.min(this.rest.pitch + PITCH_LIMIT, this.pitch));
    this.zoomEnd();
    this.zoomSpring.snap();
    this.zoom = this.zoomSpring.value;
  }

  /** Moves by `seconds`; true while anything is still moving. */
  step(seconds: number): boolean {
    const zooming = this.zoomSpring.step(seconds);
    this.zoom = this.zoomSpring.value;
    if (this.dragging) return zooming;
    if (this.home) {
      const a = this.home.yaw.step(seconds),
        b = this.home.pitch.step(seconds);
      this.yaw = this.home.yaw.value;
      this.pitch = this.home.pitch.value;
      this.yawVelocity = this.home.yaw.velocity;
      this.pitchVelocity = this.home.pitch.velocity;
      if (!a && !b) {
        this.home = null;
        this.yawVelocity = 0;
        this.pitchVelocity = 0;
      }
      return true;
    }
    let left = Math.min(MAX_FRAME, Math.max(0, seconds));
    while (left > 1e-9) {
      const dt = Math.min(STEP, left);
      left -= dt;
      // Friction that takes most of a throw's speed in half a second.
      const friction = Math.exp(-4.2 * dt);
      this.yawVelocity *= friction;
      this.pitchVelocity *= friction;
      const over = this.pitch - this.rest.pitch;
      if (Math.abs(over) > PITCH_LIMIT) {
        // Past the limit a spring brings it back to the limit.
        const edge = Math.sign(over) * PITCH_LIMIT;
        const k = 2 * Math.PI * 2.4;
        this.pitchVelocity += (-k * k * (over - edge) - 2 * k * this.pitchVelocity) * dt;
      }
      this.yaw += this.yawVelocity * dt;
      this.pitch += this.pitchVelocity * dt;
    }
    const slow = Math.abs(this.yawVelocity) <= 0.02 && Math.abs(this.pitchVelocity) <= 0.02 && !this.outOfBounds();
    if (slow) {
      this.yawVelocity = 0;
      this.pitchVelocity = 0;
      // Left almost upright, it comes to rest exactly upright.
      const turns = Math.round((this.yaw - this.rest.yaw) / (2 * Math.PI));
      const offYaw = this.yaw - this.rest.yaw - turns * 2 * Math.PI,
        offPitch = this.pitch - this.rest.pitch;
      if ((Math.abs(offYaw) > 1e-4 || Math.abs(offPitch) > 1e-4) && Math.hypot(offYaw, offPitch) < UPRIGHT_CATCH) {
        this.reset();
        this.zoomSpring.target = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, this.zoom));
        return true;
      }
      return zooming;
    }
    return true;
  }
}

// ── the Duo's hinge ───────────────────────────────────────────────────────────

/** Where the fold rests: closed, half open, flat. */
export const HINGE_STOPS = [0, 90, 180] as const;
export type HingeStop = (typeof HINGE_STOPS)[number];
/** Closer than this to closed or to flat, the magnets take it. */
export const HINGE_CATCH = 32;

/** The stop a fold let go at `angle` and moving at `velocity` (degrees a second) comes to rest in. */
export function hingeStopFor(angle: number, velocity = 0): HingeStop {
  // Where its own speed would carry it.
  const carried = angle + velocity * 0.16;
  if (carried <= HINGE_CATCH) return 0;
  if (carried >= 180 - HINGE_CATCH) return 180;
  return 90;
}

/**
 * The fold as a mechanism: a hinge with friction, hard stops at closed and at flat that it meets
 * with a small rebound, and magnets that pull the last degrees shut. It is moved by hand
 * (`moveTo`) and comes to rest in one of its three positions when let go.
 */
export class Hinge {
  angle: number;
  velocity = 0;
  target: HingeStop;
  private held = false;
  private lastMoveAt = 0;

  constructor(angle: number = 180) {
    this.angle = Math.min(180, Math.max(0, angle));
    this.target = hingeStopFor(this.angle);
  }

  get resting() {
    return !this.held && Math.abs(this.angle - this.target) < 0.03 && Math.abs(this.velocity) < 0.6;
  }

  get grabbed() {
    return this.held;
  }

  grab(now: number) {
    this.held = true;
    this.velocity = 0;
    this.lastMoveAt = now;
  }

  /** Under the hand: the fold is where the hand puts it. */
  moveTo(angle: number, now: number) {
    if (!this.held) this.grab(now);
    const next = Math.min(180, Math.max(0, angle));
    const seconds = Math.max(1 / 240, Math.min(0.1, (now - this.lastMoveAt) / 1000));
    this.velocity += ((next - this.angle) / seconds - this.velocity) * 0.4;
    this.angle = next;
    this.lastMoveAt = now;
  }

  /** Let go: it goes to the stop its place and speed lead to. */
  release(now: number) {
    if (!this.held) return;
    this.held = false;
    if (now - this.lastMoveAt > 90) this.velocity = 0;
    this.velocity = Math.max(-900, Math.min(900, this.velocity));
    this.target = hingeStopFor(this.angle, this.velocity);
  }

  /** Sent to a stop (the control, the simulator saying where it is). */
  goTo(stop: HingeStop) {
    this.held = false;
    this.target = stop;
  }

  /** There at once. */
  snap(angle: number = this.target) {
    this.held = false;
    this.angle = Math.min(180, Math.max(0, angle));
    this.target = hingeStopFor(this.angle);
    this.angle = this.target;
    this.velocity = 0;
  }

  /** Moves by `seconds`; true while it is still moving. */
  step(seconds: number): boolean {
    if (this.held) return false;
    if (this.resting) {
      this.angle = this.target;
      this.velocity = 0;
      return false;
    }
    let left = Math.min(MAX_FRAME, Math.max(0, seconds));
    while (left > 1e-9) {
      const dt = Math.min(STEP, left);
      left -= dt;
      const off = this.angle - this.target;
      // The half-open stop is friction's: it arrives without swinging. The ends are sprung, and
      // the magnets pull harder the nearer the leaves are.
      const end = this.target !== 90;
      const frequency = end ? 2.6 : 2.1;
      const omega = 2 * Math.PI * frequency;
      let acceleration = -omega * omega * off - 2 * (end ? 0.62 : 1.05) * omega * this.velocity;
      if (end && Math.abs(off) < 22) acceleration += -Math.sign(off) * 5200 * (1 - Math.abs(off) / 22);
      this.velocity += acceleration * dt;
      this.angle += this.velocity * dt;
      // The leaves meet, or lie flat: they stop there and give back a little of their speed.
      if (this.angle < 0) {
        this.angle = 0;
        this.velocity = Math.abs(this.velocity) * 0.22;
        if (this.velocity < 14) this.velocity = 0;
      } else if (this.angle > 180) {
        this.angle = 180;
        this.velocity = -Math.abs(this.velocity) * 0.22;
        if (this.velocity > -14) this.velocity = 0;
      }
    }
    if (this.resting) {
      this.angle = this.target;
      this.velocity = 0;
      return false;
    }
    return true;
  }
}

/** How far the folded body turns to keep what is lit towards the person: nothing when flat, a quarter turn when shut. */
export const foldYaw = (angle: number) => (Math.PI / 2) * Math.pow(1 - Math.min(180, Math.max(0, angle)) / 180, 3);
