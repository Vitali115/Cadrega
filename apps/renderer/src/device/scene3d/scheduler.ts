/**
 * When the 3D view draws: once for every reason to (a new frame of video, the hand moving it, a
 * spring still settling), and never otherwise. Nothing here runs by itself: with no reason there
 * is no frame asked of the page, and while the view is hidden a reason is remembered, not drawn.
 */

export interface RenderLoopOptions {
  /**
   * Moves what moves by `seconds` and draws one frame. Returns true while something is still
   * moving (a spring): the next frame is then asked for without anyone invalidating.
   */
  readonly frame: (seconds: number, now: number) => boolean;
  readonly request?: (callback: (now: number) => void) => number;
  readonly cancel?: (handle: number) => void;
  readonly now?: () => number;
}

export interface RenderLoop {
  /** Something changed: one frame, at the page's next one. Any number of calls before it are one frame. */
  invalidate(): void;
  /** Hidden or parked: no frame is drawn, the one pending is dropped; shown again, one frame is drawn. */
  setActive(active: boolean): void;
  dispose(): void;
  /** Frames drawn since the start. */
  readonly draws: number;
  /** A frame is asked of the page and not drawn yet. */
  readonly pending: boolean;
  readonly active: boolean;
}

export function createRenderLoop(options: RenderLoopOptions): RenderLoop {
  const request = options.request ?? ((callback) => requestAnimationFrame(callback));
  const cancel = options.cancel ?? ((handle) => cancelAnimationFrame(handle));
  const now = options.now ?? (() => performance.now());
  let handle: number | null = null;
  let active = true;
  let disposed = false;
  let dirty = false;
  let draws = 0;
  /** When the last frame was drawn, while the frames follow one another. */
  let last: number | null = null;

  const tick = (stamp: number) => {
    handle = null;
    if (disposed || !active) return;
    const at = Number.isFinite(stamp) ? stamp : now();
    // After a pause the first frame moves nothing by more than one frame's worth.
    const seconds = last === null ? 1 / 60 : Math.max(0, (at - last) / 1000);
    dirty = false;
    draws++;
    let moving = false;
    try {
      moving = options.frame(seconds, at);
    } finally {
      last = moving || dirty ? at : null;
      if ((moving || dirty) && !disposed && active && handle === null) handle = request(tick);
    }
  };

  return {
    invalidate() {
      if (disposed) return;
      dirty = true;
      if (!active || handle !== null) return;
      handle = request(tick);
    },
    setActive(next) {
      if (disposed || active === next) return;
      active = next;
      if (!active) {
        if (handle !== null) cancel(handle);
        handle = null;
        last = null;
        return;
      }
      // What happened while it was away is drawn once.
      dirty = true;
      handle = request(tick);
    },
    dispose() {
      disposed = true;
      if (handle !== null) cancel(handle);
      handle = null;
    },
    get draws() {
      return draws;
    },
    get pending() {
      return handle !== null;
    },
    get active() {
      return active;
    },
  };
}
