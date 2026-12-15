// The core journals streamed text in batches of about 60 ms. Shown as it
// arrives, a line jumps a dozen characters at a time; revealed frame by frame
// it rolls at the display's own rate, 120 Hz included.
export const CATCH_UP_MS = 140;
/** A burst larger than this appears at once, except for its last characters. */
export const MAX_BACKLOG = 1200;
/** A frame longer than this (a page out of sight) counts as this long. */
export const MAX_FRAME_MS = 64;

/**
 * What useSmoothText keeps between renders, with the time given rather than read: the
 * hook drives it with its renders, `performance.now()` and animation frames, the native
 * timeline with its own (crates/transcript, smooth.rs). Lengths are UTF-16 code units.
 */
export class SmoothText {
  /** Code units at the end of the text that are not shown yet. */
  hidden = 0;
  length: number;
  /** The fraction of a code unit owed to the next frame. */
  carry = 0;
  last = 0;
  /** Rolls that ran to the end: each frees the effect to start frames again. */
  rounds = 0;
  constructor(
    text: string,
    /** prefers-reduced-motion, read once: nothing rolls. */
    readonly reduced: boolean,
  ) {
    this.length = text.length;
  }
  /**
   * A render with this text: what grew is held back while `active`. Text that shrinks or
   * restarts is a replacement: nothing is pending. Answers whether anything is pending.
   */
  take(text: string, active: boolean) {
    if (text.length !== this.length) {
      const grown = text.length - this.length;
      this.hidden = active && !this.reduced && grown > 0 ? Math.min(this.hidden + grown, MAX_BACKLOG) : 0;
      this.length = text.length;
    }
    return this.hidden > 0;
  }
  /** Rolling starts: frames count from `now`. */
  start(now: number) {
    this.last = now;
  }
  /** One frame at `now`: whether more is shown, and whether another frame is wanted. */
  frame(now: number) {
    const elapsed = Math.min(now - this.last, MAX_FRAME_MS);
    this.last = now;
    // Exponential approach: fast through a burst, gentle at the writing edge.
    this.carry += this.hidden * (1 - Math.exp(-elapsed / CATCH_UP_MS)) + 0.02 * elapsed;
    const whole = Math.floor(this.carry);
    let painted = false;
    if (whole > 0) {
      this.carry -= whole;
      this.hidden = Math.max(0, this.hidden - whole);
      painted = true;
    }
    const more = this.hidden > 0;
    if (!more) {
      this.carry = 0;
      this.rounds++;
    }
    return { painted, more };
  }
  /** What is shown of `text`: all of it but what is held back, never half a surrogate pair. */
  shown(text: string) {
    if (!this.hidden) return text;
    let end = text.length - this.hidden;
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end--;
    return text.slice(0, Math.max(0, end));
  }
}

/**
 * What useSmoothText's rolling effect depends on: it runs again, stopping or starting the
 * frames, when one of these changes. The rolls ended count too: when the frame that shows the
 * last character and more text reach one render, pending was true and is true again, and
 * without them the frames would never start again.
 */
export const rollingDeps = (smooth: SmoothText, pending: boolean): unknown[] => [pending, smooth.rounds];
