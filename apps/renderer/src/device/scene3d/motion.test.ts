import { describe, expect, it } from "vitest";
import { foldYaw, Hinge, HINGE_CATCH, HINGE_STOPS, hingeStopFor, Orbit, ORBIT_GAIN, PITCH_GIVE, PITCH_LIMIT, Spring, UPRIGHT_CATCH, ZOOM_MAX, ZOOM_MIN } from "./motion";

/** Steps `thing` at 60 frames a second until it says it rests; the seconds it took (at most `limit`). */
function settle(thing: { step(seconds: number): boolean }, limit = 10, watch?: () => void): number {
  let seconds = 0;
  while (seconds < limit) {
    const moving = thing.step(1 / 60);
    seconds += 1 / 60;
    watch?.();
    if (!moving) return seconds;
  }
  return Infinity;
}

describe("a spring", () => {
  it("comes to rest on its target, says so, and then moves no more", () => {
    const spring = new Spring(0, { frequency: 2, damping: 0.75 });
    spring.target = 90;
    expect(spring.resting).toBe(false);
    const seconds = settle(spring);
    expect(seconds).toBeLessThan(2.5);
    expect(spring.value).toBe(90);
    expect(spring.velocity).toBe(0);
    expect(spring.resting).toBe(true);
    expect(spring.step(1 / 60)).toBe(false);
  });

  it("passes its target and comes back when lightly damped, never passes it when critically damped", () => {
    const lively = new Spring(0, { frequency: 2, damping: 0.5 });
    lively.target = 1;
    let highest = 0;
    settle(lively, 10, () => (highest = Math.max(highest, lively.value)));
    expect(highest).toBeGreaterThan(1.05);
    const firm = new Spring(0, { frequency: 2, damping: 1 });
    firm.target = 1;
    highest = 0;
    settle(firm, 10, () => (highest = Math.max(highest, firm.value)));
    expect(highest).toBeLessThanOrEqual(1 + 1e-6);
  });

  it("moves the same whatever the frame rate, and a frame that took seconds moves as one short frame", () => {
    const at = (fps: number) => {
      const spring = new Spring(0, { frequency: 2, damping: 0.7 });
      spring.target = 1;
      for (let i = 0; i < fps / 4; i++) spring.step(1 / fps);
      return spring.value;
    };
    expect(at(60)).toBeCloseTo(at(120), 4);
    const away = new Spring(0, { frequency: 2, damping: 0.7 });
    away.target = 1;
    away.step(30);
    expect(away.value).toBeLessThan(0.5);
  });
});

describe("turning the body", () => {
  it("follows a drag exactly, and stays where it is left", () => {
    const orbit = new Orbit();
    orbit.grab(0);
    orbit.dragBy(100, 0, 16);
    orbit.dragBy(0, -40, 400);
    expect(orbit.yaw).toBeCloseTo(100 * ORBIT_GAIN, 9);
    expect(orbit.pitch).toBeCloseTo(-40 * ORBIT_GAIN, 9);
    expect(orbit.moving).toBe(false);
    // Let go after the hand had stopped: nothing is thrown.
    orbit.release(1000);
    expect(settle(orbit)).toBeLessThan(0.1);
    expect(orbit.yaw).toBeCloseTo(100 * ORBIT_GAIN, 6);
    expect(orbit.pitch).toBeCloseTo(-40 * ORBIT_GAIN, 6);
  });

  it("thrown, it keeps turning, slows, and stops", () => {
    const orbit = new Orbit();
    orbit.grab(0);
    for (let i = 1; i <= 6; i++) orbit.dragBy(30, 0, i * 16);
    const let_go = orbit.yaw;
    orbit.release(6 * 16 + 4);
    expect(orbit.moving).toBe(true);
    const seconds = settle(orbit);
    expect(seconds).toBeLessThan(4);
    expect(orbit.yaw).toBeGreaterThan(let_go + 0.5);
    expect(orbit.moving).toBe(false);
  });

  it("tipped past its limit it resists the hand and is brought back to the limit when let go", () => {
    const orbit = new Orbit();
    orbit.grab(0);
    for (let i = 1; i <= 80; i++) orbit.dragBy(0, 10, i * 16);
    expect(orbit.pitch).toBeGreaterThan(PITCH_LIMIT);
    expect(orbit.pitch).toBeLessThan(PITCH_LIMIT + PITCH_GIVE);
    orbit.release(80 * 16 + 500);
    expect(settle(orbit)).toBeLessThan(3);
    expect(orbit.pitch).toBeCloseTo(PITCH_LIMIT, 2);
  });

  it("«Raddrizza»: upright again by the shortest way round, with a spring that ends", () => {
    const orbit = new Orbit();
    orbit.grab(0);
    orbit.dragBy((2 * Math.PI + 1) / ORBIT_GAIN, 0.4 / ORBIT_GAIN, 16);
    orbit.release(1000);
    orbit.reset();
    expect(orbit.moving).toBe(true);
    expect(settle(orbit)).toBeLessThan(3);
    // One whole turn away is upright too: it does not unwind it.
    expect(orbit.yaw).toBeCloseTo(2 * Math.PI, 6);
    expect(orbit.pitch).toBeCloseTo(0, 6);
    expect(orbit.zoom).toBeCloseTo(1, 4);
    expect(orbit.moving).toBe(false);
  });

  it("left almost upright it comes to rest exactly upright; left further it stays", () => {
    const near = new Orbit();
    near.grab(0);
    near.dragBy((UPRIGHT_CATCH * 0.6) / ORBIT_GAIN, 0, 16);
    near.release(1000);
    settle(near);
    expect(near.yaw).toBeCloseTo(0, 6);
    const far = new Orbit();
    far.grab(0);
    far.dragBy((UPRIGHT_CATCH * 2) / ORBIT_GAIN, 0, 16);
    far.release(1000);
    settle(far);
    expect(far.yaw).toBeCloseTo(UPRIGHT_CATCH * 2, 6);
  });

  it("a pinch comes closer with a spring, gives a little past its ends and comes back inside them", () => {
    const orbit = new Orbit();
    for (let i = 0; i < 60; i++) orbit.zoomBy(1.2);
    settle(orbit);
    expect(orbit.zoom).toBeGreaterThan(ZOOM_MAX);
    orbit.zoomEnd();
    settle(orbit);
    expect(orbit.zoom).toBeCloseTo(ZOOM_MAX, 3);
    for (let i = 0; i < 60; i++) orbit.zoomBy(0.8);
    orbit.zoomEnd();
    settle(orbit);
    expect(orbit.zoom).toBeCloseTo(ZOOM_MIN, 3);
  });
});

describe("the Duo's fold", () => {
  it("rests in three positions: shut, half open, flat", () => {
    expect([...HINGE_STOPS]).toEqual([0, 90, 180]);
    expect(hingeStopFor(0)).toBe(0);
    expect(hingeStopFor(HINGE_CATCH - 1)).toBe(0);
    expect(hingeStopFor(HINGE_CATCH + 1)).toBe(90);
    expect(hingeStopFor(90)).toBe(90);
    expect(hingeStopFor(180 - HINGE_CATCH - 1)).toBe(90);
    expect(hingeStopFor(180 - HINGE_CATCH + 1)).toBe(180);
    expect(hingeStopFor(180)).toBe(180);
  });

  it("where it is let go and how fast decide the stop: a push towards flat from the middle carries it there", () => {
    expect(hingeStopFor(100, 0)).toBe(90);
    expect(hingeStopFor(100, 400)).toBe(180);
    expect(hingeStopFor(100, -500)).toBe(0);
    expect(hingeStopFor(150, -200)).toBe(90);
  });

  it("let go, it comes to rest at its stop and never goes through shut or past flat", () => {
    for (const [from, velocity, stop] of [
      [20, 0, 0],
      [70, 0, 90],
      [120, 0, 90],
      [165, 0, 180],
      [100, 700, 180],
      [60, -600, 0],
    ] as const) {
      const hinge = new Hinge(180);
      hinge.grab(0);
      hinge.moveTo(from, 16);
      hinge.velocity = velocity;
      hinge.release(20);
      expect(hinge.target).toBe(stop);
      let lowest = Infinity,
        highest = -Infinity;
      const seconds = settle(hinge, 6, () => {
        lowest = Math.min(lowest, hinge.angle);
        highest = Math.max(highest, hinge.angle);
      });
      expect(seconds, `from ${from}`).toBeLessThan(2.5);
      expect(hinge.angle).toBe(stop);
      expect(hinge.velocity).toBe(0);
      expect(lowest).toBeGreaterThanOrEqual(0);
      expect(highest).toBeLessThanOrEqual(180);
      expect(hinge.step(1 / 60)).toBe(false);
    }
  });

  it("shutting, the leaves meet and give back only a little: one small rebound, then still", () => {
    const hinge = new Hinge(180);
    hinge.grab(0);
    hinge.moveTo(40, 16);
    hinge.velocity = -700;
    hinge.release(20);
    let met = false,
      rebound = 0;
    settle(hinge, 6, () => {
      if (hinge.angle === 0) met = true;
      else if (met) rebound = Math.max(rebound, hinge.angle);
    });
    expect(met).toBe(true);
    expect(rebound).toBeLessThan(6);
    expect(hinge.angle).toBe(0);
  });

  it("the half-open stop is friction's: it arrives without swinging past it by much", () => {
    const hinge = new Hinge(180);
    hinge.goTo(90);
    let lowest = Infinity;
    settle(hinge, 6, () => (lowest = Math.min(lowest, hinge.angle)));
    expect(hinge.angle).toBe(90);
    expect(lowest).toBeGreaterThan(88.5);
  });

  it("under the hand it is where the hand puts it, and does not move by itself", () => {
    const hinge = new Hinge(180);
    hinge.grab(0);
    hinge.moveTo(133, 16);
    expect(hinge.angle).toBe(133);
    expect(hinge.step(1 / 60)).toBe(false);
    expect(hinge.angle).toBe(133);
    hinge.moveTo(400, 32);
    expect(hinge.angle).toBe(180);
    hinge.moveTo(-9, 48);
    expect(hinge.angle).toBe(0);
  });

  it("folded, the body turns to keep what is lit towards the person: nothing when flat, a quarter turn when shut", () => {
    expect(foldYaw(180)).toBe(0);
    expect(foldYaw(0)).toBeCloseTo(Math.PI / 2, 9);
    expect(foldYaw(90)).toBeGreaterThan(0);
    expect(foldYaw(90)).toBeLessThan(0.3);
  });
});
