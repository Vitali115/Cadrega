import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HINT_MS, SETTLE_MS, ShellFollower } from "./pip-follow";

/** The follower's window as a log of what was done to it. */
function window() {
  const done: string[] = [];
  const follower = new ShellFollower({
    place: (f) => done.push(`place ${f.x},${f.y} ${f.width}x${f.height}`),
    aside: (on) => done.push(on ? "aside" : "back"),
  });
  return { done, follower };
}
const frame = (x: number, y: number, width = 1450, height = 950, moving = false) => ({ x, y, width, height, moving });

describe("the deck's window over the shell's (ShellFollower)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is placed at the first frame, and not moved for a frame that says nothing new", () => {
    const { done, follower } = window();
    follower.follow(frame(100, 80));
    follower.follow(frame(100.2, 79.9));
    vi.advanceTimersByTime(1000);
    expect(done).toEqual(["place 100,80 1450x950"]);
    expect(follower.current).toEqual({ x: 100, y: 80, width: 1450, height: 950 });
  });

  it("steps aside at the window's first move, does not trail it, and comes back once at its last frame", () => {
    const { done, follower } = window();
    follower.follow(frame(100, 80));
    // A window dragged: a frame every 8 ms for 700 ms.
    for (let i = 1; i <= 88; i++) {
      follower.follow(frame(100 + i * 3, 80 + i));
      vi.advanceTimersByTime(8);
    }
    expect(done).toEqual(["place 100,80 1450x950", "aside"]);
    expect(follower.aside).toBe(true);
    // Still for less than the settle: still aside.
    vi.advanceTimersByTime(SETTLE_MS - 20);
    expect(done.at(-1)).toBe("aside");
    vi.advanceTimersByTime(20);
    expect(done).toEqual(["place 100,80 1450x950", "aside", "place 364,168 1450x950", "back"]);
    expect(follower.aside).toBe(false);
  });

  it("stays aside through a pause while the window is held (a live resize), until its end", () => {
    const { done, follower } = window();
    follower.follow(frame(100, 80));
    follower.follow(frame(100, 80, 1450, 950, true));
    follower.follow(frame(100, 80, 1400, 900, true));
    // The edge held still well past the settle: the resize goes on.
    vi.advanceTimersByTime(SETTLE_MS * 4);
    expect(done).toEqual(["place 100,80 1450x950", "aside"]);
    // Let go: back at the window's size once it is still.
    follower.follow(frame(100, 80, 1400, 900, false));
    vi.advanceTimersByTime(SETTLE_MS);
    expect(done).toEqual(["place 100,80 1450x950", "aside", "place 100,80 1400x900", "back"]);
  });

  it("does not wait forever for a motion said to go on (a full-screen change that failed)", () => {
    const { done, follower } = window();
    follower.follow(frame(0, 0));
    follower.follow(frame(0, 0, 1450, 950, true));
    vi.advanceTimersByTime(HINT_MS);
    expect(done).toEqual(["place 0,0 1450x950", "aside", "place 0,0 1450x950", "back"]);
  });

  it("goes aside for a window moved at once, and back after the settle", () => {
    const { done, follower } = window();
    follower.follow(frame(0, 0));
    follower.follow(frame(-240, -90));
    expect(done).toEqual(["place 0,0 1450x950", "aside"]);
    vi.advanceTimersByTime(SETTLE_MS);
    expect(done.slice(2)).toEqual(["place -240,-90 1450x950", "back"]);
    follower.dispose();
  });
});
