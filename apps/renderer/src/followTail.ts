/**
 * The glide that follows a streaming turn to its end (Transcript.tsx). It moves at
 * the stream's own pace and glides only through what lands at once: easing alone
 * stays behind a growing turn by its speed times 90 ms, a few lines on a fast
 * stream. It stops at the top of a visual still being drawn (`limit`).
 *
 * It runs a frame at a time only while there is something to do. Settled at the
 * end with nothing landing, or with the reader away from the end, it rests, and
 * asks for no frame (no layout reads and no `followLimit` query while a turn is
 * open but silent) until `wake` (the content grows or resizes, a visual's drawing
 * changes, the reader returns to the end).
 */
export interface FollowScroller {
  readonly scrollHeight: number;
  readonly clientHeight: number;
  scrollTop: number;
}

export interface FollowOptions<E extends FollowScroller> {
  element: () => E | null | undefined;
  pinned: () => boolean;
  /** The furthest it follows (visualGate.ts `followLimit`). */
  limit: (element: E) => number;
  /** Where it left the view. */
  moved: (top: number) => void;
  frame?: (step: (now: number) => void) => number;
  cancel?: (frame: number) => void;
  now?: () => number;
}

/** About one frame: what the first step after a rest counts as elapsed. */
const FRAME_MS = 16;

export function followTail<E extends FollowScroller>(options: FollowOptions<E>) {
  const frameOf = options.frame ?? ((step) => requestAnimationFrame(step));
  const cancel = options.cancel ?? ((frame) => cancelAnimationFrame(frame));
  const clock = options.now ?? (() => performance.now());
  let frame = 0,
    armed = false,
    stopped = false,
    last = clock(),
    height = -1,
    speed = 0;
  const step = (now: number) => {
    armed = false;
    const e = options.element();
    const elapsed = Math.min(now - last, 64);
    last = now;
    if (e && options.pinned()) {
      const grown = height < 0 ? 0 : Math.max(0, e.scrollHeight - height);
      height = e.scrollHeight;
      // px/s, over the last quarter second.
      speed +=
        ((grown * 1000) / Math.max(elapsed, 1) - speed) *
        (1 - Math.exp(-elapsed / 250));
      const gap = options.limit(e) - e.scrollTop;
      if (gap > 0.5) {
        e.scrollTop +=
          gap > e.clientHeight
            ? gap
            : Math.min(
                gap,
                (speed * elapsed) / 1000 +
                  Math.max(gap * (1 - Math.exp(-elapsed / 90)), elapsed * 0.06),
              );
        options.moved(e.scrollTop);
      } else if (grown === 0) return; // At the end, nothing landing: rest.
    } else {
      height = -1;
      return; // Away from the end: rest until the reader comes back.
    }
    arm();
  };
  const arm = () => {
    armed = true;
    frame = frameOf(step);
  };
  arm();
  return {
    /** Something may have moved: one more frame, if none is asked for yet. */
    wake() {
      if (armed || stopped) return;
      // The speed decays over the rest as the frames it skipped would have decayed it.
      const now = clock();
      speed *= Math.exp(-Math.max(0, now - last) / 250);
      last = now - FRAME_MS;
      arm();
    },
    stop() {
      if (armed) cancel(frame);
      armed = false;
      stopped = true;
    },
    get resting() {
      return !armed;
    },
  };
}
