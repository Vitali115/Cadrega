import { describe, expect, it } from "vitest";
import { createRenderLoop } from "./scheduler";

/** The page's frames, by hand: `run` gives the next one its time. */
function frames() {
  let next = 1;
  const queue = new Map<number, (now: number) => void>();
  let clock = 0;
  return {
    request(callback: (now: number) => void) {
      const id = next++;
      queue.set(id, callback);
      return id;
    },
    cancel(id: number) {
      queue.delete(id);
    },
    now: () => clock,
    get waiting() {
      return queue.size;
    },
    /** Lets `seconds` pass at 60 frames a second, running whatever was asked for each frame. */
    pass(seconds: number) {
      const count = Math.round(seconds * 60);
      for (let i = 0; i < count; i++) {
        clock += 1000 / 60;
        const due = [...queue.entries()];
        queue.clear();
        for (const [, callback] of due) callback(clock);
      }
    },
  };
}

describe("when the 3D view draws", () => {
  it("nothing to draw: no frame, however long it waits", () => {
    const page = frames();
    const loop = createRenderLoop({ frame: () => false, ...page });
    page.pass(10);
    expect(loop.draws).toBe(0);
    expect(page.waiting).toBe(0);
    expect(loop.pending).toBe(false);
  });

  it("one reason, one frame: a frame of video draws once, and ten reasons before the page's next frame are one frame", () => {
    const page = frames();
    const loop = createRenderLoop({ frame: () => false, ...page });
    loop.invalidate();
    page.pass(1);
    expect(loop.draws).toBe(1);
    for (let i = 0; i < 10; i++) loop.invalidate();
    expect(page.waiting).toBe(1);
    page.pass(1);
    expect(loop.draws).toBe(2);
    // Sixty seconds idle after it: not one more.
    page.pass(60);
    expect(loop.draws).toBe(2);
    expect(page.waiting).toBe(0);
  });

  it("thirty frames of video a second are thirty draws a second, not sixty", () => {
    const page = frames();
    const loop = createRenderLoop({ frame: () => false, ...page });
    for (let i = 0; i < 30; i++) {
      loop.invalidate();
      page.pass(2 / 60);
    }
    expect(loop.draws).toBe(30);
  });

  it("a spring still settling asks for its own frames, and the last one is the last", () => {
    const page = frames();
    let left = 45;
    const steps: number[] = [];
    const loop = createRenderLoop({
      frame: (seconds) => {
        steps.push(seconds);
        return --left > 0;
      },
      ...page,
    });
    loop.invalidate();
    page.pass(5);
    expect(loop.draws).toBe(45);
    expect(page.waiting).toBe(0);
    // Each frame is told how long the one before took; the first after a rest, one frame's worth.
    expect(steps[0]).toBeCloseTo(1 / 60, 6);
    expect(steps[10]).toBeCloseTo(1 / 60, 3);
    page.pass(30);
    expect(loop.draws).toBe(45);
  });

  it("hidden or parked: no frame at all, the one asked for is dropped; shown again, one frame", () => {
    const page = frames();
    let moving = true;
    const loop = createRenderLoop({ frame: () => moving, ...page });
    loop.invalidate();
    page.pass(0.5);
    expect(loop.draws).toBe(30);
    loop.setActive(false);
    expect(page.waiting).toBe(0);
    for (let i = 0; i < 100; i++) loop.invalidate();
    page.pass(20);
    expect(loop.draws).toBe(30);
    expect(page.waiting).toBe(0);
    moving = false;
    loop.setActive(true);
    page.pass(5);
    expect(loop.draws).toBe(31);
  });

  it("after a pause the first frame moves nothing by more than a frame's worth", () => {
    const page = frames();
    const steps: number[] = [];
    const loop = createRenderLoop({ frame: (seconds) => (steps.push(seconds), false), ...page });
    loop.invalidate();
    page.pass(1);
    page.pass(120);
    loop.invalidate();
    page.pass(1);
    expect(steps).toHaveLength(2);
    expect(steps[1]).toBeCloseTo(1 / 60, 6);
  });

  it("disposed: the frame asked for is cancelled and nothing is asked again", () => {
    const page = frames();
    const loop = createRenderLoop({ frame: () => true, ...page });
    loop.invalidate();
    page.pass(0.1);
    const drawn = loop.draws;
    loop.dispose();
    expect(page.waiting).toBe(0);
    loop.invalidate();
    loop.setActive(true);
    page.pass(5);
    expect(loop.draws).toBe(drawn);
  });

  it("a frame that throws does not leave the loop asking for frames for ever", () => {
    const page = frames();
    let fail = true;
    const loop = createRenderLoop({
      frame: () => {
        if (fail) throw new Error("the GPU went away");
        return false;
      },
      ...page,
    });
    loop.invalidate();
    expect(() => page.pass(1)).toThrow("the GPU went away");
    expect(page.waiting).toBe(0);
    fail = false;
    loop.invalidate();
    page.pass(1);
    expect(loop.draws).toBe(2);
  });
});
