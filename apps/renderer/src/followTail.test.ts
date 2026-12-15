/**
 * The follow glide of a live turn (followTail.ts, Transcript.tsx): it glides to
 * the end while something lands, and rests (no frame asked for, no layout read)
 * once settled, until it is woken.
 */
import { describe, expect, it } from "vitest";
import { followTail } from "./followTail";

function harness() {
  const view = { scrollHeight: 1000, clientHeight: 400, scrollTop: 600 };
  let pinned = true;
  let drawingTop: number | undefined;
  let clock = 0;
  let queued: ((now: number) => void) | undefined;
  let reads = 0;
  const follow = followTail({
    element: () => view,
    pinned: () => pinned,
    limit: (e) => {
      reads++;
      const end = e.scrollHeight - e.clientHeight;
      return drawingTop === undefined ? end : Math.min(end, Math.max(e.scrollTop, drawingTop));
    },
    moved: () => {},
    frame: (step) => {
      queued = step;
      return 1;
    },
    cancel: () => (queued = undefined),
    now: () => clock,
  });
  /** Runs frames 16 ms apart while one is asked for, at most `max`; how many ran. */
  const frames = (max = 1000) => {
    let ran = 0;
    while (queued && ran < max) {
      const step = queued;
      queued = undefined;
      clock += 16;
      step(clock);
      ran++;
    }
    return ran;
  };
  return {
    view,
    follow,
    frames,
    get reads() { return reads; },
    set pinned(value: boolean) { pinned = value; },
    set drawingTop(value: number | undefined) { drawingTop = value; },
    idle(ms: number) { clock += ms; },
  };
}

describe("followTail", () => {
  it("rests once settled at the end of an open, silent turn", () => {
    const h = harness();
    expect(h.frames()).toBe(1);
    expect(h.follow.resting).toBe(true);
    const reads = h.reads;
    h.idle(5000);
    expect(h.frames()).toBe(0);
    expect(h.reads).toBe(reads);
  });

  it("glides through intermittent tokens to the end, then rests again", () => {
    const h = harness();
    h.frames();
    for (const grow of [40, 200, 15]) {
      h.view.scrollHeight += grow;
      h.follow.wake();
      const ran = h.frames();
      expect(ran).toBeGreaterThan(1);
      expect(ran).toBeLessThan(200);
      expect(h.view.scrollTop).toBeCloseTo(h.view.scrollHeight - h.view.clientHeight, 0);
      expect(h.follow.resting).toBe(true);
      h.idle(300);
    }
  });

  it("keeps a frame going every frame while the turn grows", () => {
    const h = harness();
    h.frames();
    h.follow.wake();
    for (let i = 0; i < 30; i++) {
      h.view.scrollHeight += 12;
      expect(h.frames(1)).toBe(1);
      expect(h.follow.resting).toBe(false);
    }
    // A long jump lands at once: more than a screen away.
    h.view.scrollHeight += 5000;
    h.frames(1);
    expect(h.view.scrollTop).toBe(h.view.scrollHeight - h.view.clientHeight);
  });

  it("stops at the top of a visual being drawn, and follows on once it is drawn", () => {
    const h = harness();
    h.frames();
    h.drawingTop = 700;
    h.view.scrollHeight += 600;
    h.follow.wake();
    h.frames();
    expect(h.view.scrollTop).toBeCloseTo(700, 0);
    expect(h.follow.resting).toBe(true);
    // Drawn: the attribute's change wakes it.
    h.drawingTop = undefined;
    h.follow.wake();
    h.frames();
    expect(h.view.scrollTop).toBeCloseTo(h.view.scrollHeight - h.view.clientHeight, 0);
  });

  it("leaves a reader who scrolled up where they are, and follows again when they return", () => {
    const h = harness();
    h.frames();
    h.pinned = false;
    h.view.scrollTop = 100;
    h.view.scrollHeight += 300;
    h.follow.wake();
    expect(h.frames()).toBe(1);
    expect(h.view.scrollTop).toBe(100);
    expect(h.follow.resting).toBe(true);
    h.pinned = true;
    h.follow.wake();
    h.frames();
    expect(h.view.scrollTop).toBeCloseTo(h.view.scrollHeight - h.view.clientHeight, 0);
    expect(h.follow.resting).toBe(true);
  });

  it("asks for nothing once stopped", () => {
    const h = harness();
    h.follow.stop();
    expect(h.frames()).toBe(0);
    h.view.scrollHeight += 100;
    h.follow.wake();
    expect(h.frames()).toBe(0);
  });
});
