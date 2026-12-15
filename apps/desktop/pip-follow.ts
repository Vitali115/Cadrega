/**
 * The deck's window over the native shell's (pip.ts, helper mode): a panel of another process,
 * which cannot be a child of the shell's window and so cannot move with it. It hears where the
 * shell's window is from `shell.window`, a message sent once the shell has drawn a frame at the
 * new place: followed frame by frame, the deck lagged behind a window being dragged and caught
 * up in jerks. So it steps aside instead: at the first change of the frame (or when the shell
 * says a live resize or a full-screen change has begun, `moving`) it goes at once, stays away
 * while frames keep changing, and comes back at the last one once the window has been still
 * for `SETTLE_MS`. A `moving` that never ends (a full-screen change that failed) gives way
 * after `HINT_MS` of a still window.
 */
export const SETTLE_MS = 180;
export const HINT_MS = 2500;

export interface ShellFrame {
  x: number;
  y: number;
  width: number;
  height: number;
  /** A live resize or a full-screen change of the shell's window is in course. */
  moving?: boolean;
}

/** What the follower does to the window. */
export interface FollowTarget {
  /** The window at the shell's frame (whole points). */
  place(frame: { x: number; y: number; width: number; height: number }): void;
  /** Stepped aside (true): unseen and letting every click through; back (false): seen again. */
  aside(on: boolean): void;
}

const whole = (f: ShellFrame) => ({ x: Math.round(f.x), y: Math.round(f.y), width: Math.round(f.width), height: Math.round(f.height) });
const same = (a: ShellFrame, b: ShellFrame) => {
  const p = whole(a),
    q = whole(b);
  return p.x === q.x && p.y === q.y && p.width === q.width && p.height === q.height;
};

export class ShellFollower {
  private last?: ShellFrame;
  private timer?: ReturnType<typeof setTimeout>;
  /** Stepped aside now. */
  aside = false;
  constructor(
    private target: FollowTarget,
    private settle = SETTLE_MS,
    private hint = HINT_MS,
  ) {}

  /** The frame last heard, in whole points, for a window made after it. */
  get current() {
    return this.last && whole(this.last);
  }

  /** A `shell.window` heard: the first places the window, a change steps it aside. */
  follow(next: ShellFrame) {
    const before = this.last;
    this.last = next;
    if (!before) return this.target.place(whole(next));
    const changed = !same(before, next);
    if (!changed && !next.moving && !this.aside) return;
    if (changed || next.moving) {
      if (!this.aside) {
        this.aside = true;
        this.target.aside(true);
      }
    }
    // Back once the window has been still this long; a hint that the motion goes on waits longer.
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.rest(), next.moving ? this.hint : this.settle);
  }

  private rest() {
    this.timer = undefined;
    if (!this.last) return;
    this.target.place(whole(this.last));
    if (this.aside) {
      this.aside = false;
      this.target.aside(false);
    }
  }

  dispose() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
