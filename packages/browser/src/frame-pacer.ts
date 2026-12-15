/**
 * Delivery 3, THE PICTURE OF ONE TAB FOR ITS VIEWERS, paced by their acknowledgements (the shell's
 * contract §5). Pure: it knows the frames the source gives (Chromium's screencast), what each viewer
 * acknowledged and when (an injected clock).
 *
 * - Each viewer has a small WINDOW of frames in flight, in order, and only the NEWEST frame waiting
 *   behind them: a frame that arrives while one waits replaces it, and the one replaced is never sent
 *   (`superseded`).
 * - The window follows the viewer's road: its BASE round trip is the SMALLEST time from a frame sent
 *   to its acknowledgement seen in the stream's whole life for that viewer (a stream lives on one
 *   road: a new road is a new session, a new stream, a new viewer here; the distance cannot shrink
 *   below what was once measured), none yet: the window is 1. The window is
 *   `ceil(PACE.TARGET_FPS × base)`, from 1 to `PACE.WINDOW_MAX`. On a fast road (a base under about
 *   67 ms) it is 1: one frame in flight, as before. On the relay's road (200 ms) it is 3 or 4: the
 *   pace is no longer one frame per round trip. The base is a minimum, never an average, and never
 *   raised: a road that gets congested (its round trips growing) does not open the window further.
 * - THE LAG GATE: no further frame goes while the OLDEST frame in flight has been out longer than
 *   `base × PACE.LAG_FACTOR + PACE.LAG_SLACK_MS` (a frame alone always goes). On a road far but wide
 *   every acknowledgement comes about `base` after its frame and the window fills; on a NARROW road
 *   (the bandwidth the limit: a hotel's network, a phone's tethering) the frames would only queue
 *   behind one another, the same frames a second as one in flight but the picture behind the page:
 *   there a late acknowledgement holds the next frame back, and the queue stays near one frame.
 * - The BYTES in flight stay within `PACE.BYTES_MAX` (a frame goes while they and its own stay within
 *   it; always when nothing is in flight): a heavy page falls back towards one in flight instead of
 *   filling the road.
 * - An acknowledgement of frame N acknowledges every frame in flight for that viewer up to N
 *   (cumulative); an id unknown or older changes nothing. What waits then goes, if the window allows.
 * - THE SOURCE is acknowledged (Chromium then makes the next frame, when the page changes) as soon as
 *   some viewer can take a frame; while none can, its acknowledgement is owed and given at the next
 *   viewer's acknowledgement. So the source runs at the pace of the FASTEST viewer, a slow viewer
 *   never holds another back (it only ever gets the newest frame), and nobody watching, or a page that
 *   does not change, costs nothing.
 * - No viewer at all: nothing is kept, and the source is told to stop (`idle`).
 */
export const PACE = {
  /** The pace the window is sized for, frames a second. */
  TARGET_FPS: 15,
  /** The most frames in flight for one viewer. */
  WINDOW_MAX: 6,
  /** The most bytes in flight for one viewer (a frame goes alone whatever its size). */
  BYTES_MAX: 768 * 1024,
  /** The lag gate: the oldest frame in flight may be out at most `base × LAG_FACTOR + LAG_SLACK_MS` for another to go. */
  LAG_FACTOR: 1.3,
  LAG_SLACK_MS: 40,
  /** Round trips kept for the measures (p50, p95). */
  TRIPS_KEPT: 64,
  /** The window over which bytes a second are measured. */
  RATE_MS: 2_000,
} as const;

export interface PacerOptions<F> {
  /** Sends a frame to one viewer (it is then in flight for that viewer). */
  send(viewer: string, frame: F): void;
  /** Acknowledges a frame to the source, so that it makes the next one. */
  ackSource(frame: F): void;
  /** The last viewer went: the source may stop. */
  idle?(): void;
  /** A frame's id, for the viewers' acks: it only grows. */
  idOf(frame: F): number;
  /** A frame's size in bytes, for the bound on bytes in flight (none: 0). */
  bytesOf?(frame: F): number;
  /** The clock, in milliseconds (tests give a fake one). */
  now?(): number;
}

interface Flight {
  id: number;
  bytes: number;
  at: number;
  /** Frames in flight ahead of it when it went (what its round trip tells of the road's width). */
  ahead: number;
}
interface Viewer<F> {
  flight: Flight[];
  waiting: F | null;
  /** Round trips seen, oldest first: when, and how long (the last `TRIPS_KEPT`, for the measures). */
  trips: Array<{ at: number; ms: number }>;
  /** The smallest round trip of this viewer's whole stream (the base), or null before the first. */
  base: number | null;
  /**
   * The frames in flight the road has shown it carries without falling behind: an acknowledgement on
   * time for a frame that went with `k` ahead raises it to `k + 2` (up to the window); a LATE one
   * lowers it to `k` (at least 1). Starts at 2.
   */
  cap: number;
  /** Frames sent: when, and their bytes (the last `RATE_MS`, and the last 64 for the median). */
  sentLog: Array<{ at: number; bytes: number }>;
  sent: number;
  superseded: number;
}

/** What one viewer's pace is now, read without changing anything (the measures). */
export interface PaceMeasures {
  /** The base round trip (ms): the smallest of the stream's life, or null before the first acknowledgement. */
  baseMs: number | null;
  /** How long the oldest frame in flight has been out (ms), or null with none in flight. */
  oldestMs: number | null;
  /** The last round trips' median and 95th percentile (ms), or null. */
  rttP50: number | null;
  rttP95: number | null;
  /** The window now, and the frames and bytes in flight. */
  window: number;
  inFlight: number;
  bytesInFlight: number;
  sent: number;
  superseded: number;
  /** A frame's bytes (median of the last 64 sent), and bytes sent a second (the last `RATE_MS`). */
  frameBytesP50: number | null;
  bytesPerSecond: number;
}

const quantile = (values: number[], q: number) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
};

export class FramePacer<F> {
  private viewers = new Map<string, Viewer<F>>();
  /** A frame of the source not acknowledged yet, because no viewer could take it when it came. */
  private owed: F | null = null;
  /** How many frames were replaced while waiting, never sent (for the measures), and sent, all viewers. */
  superseded = 0;
  sent = 0;
  private now: () => number;
  constructor(private options: PacerOptions<F>) {
    this.now = options.now ?? (() => Date.now());
  }

  get watched() {
    return this.viewers.size > 0;
  }
  has(viewer: string) {
    return this.viewers.has(viewer);
  }
  add(viewer: string) {
    if (!this.viewers.has(viewer)) this.viewers.set(viewer, { flight: [], waiting: null, trips: [], base: null, cap: 2, sentLog: [], sent: 0, superseded: 0 });
    // A free viewer now: the source's next frame may come.
    this.payOwed();
  }
  remove(viewer: string) {
    if (!this.viewers.delete(viewer)) return;
    if (!this.viewers.size) {
      // Nobody watches: what was kept goes; the source is still acknowledged (it must not wait for nobody), then told to stop.
      this.payOwed(true);
      this.options.idle?.();
    } else this.payOwed();
  }
  /** A frame of the source. */
  offer(frame: F) {
    if (!this.viewers.size) {
      this.options.ackSource(frame);
      return;
    }
    let taken = false;
    for (const [id, viewer] of this.viewers) {
      if (this.room(viewer, frame)) {
        this.deliver(id, viewer, frame);
        taken = true;
      } else {
        if (viewer.waiting) {
          this.superseded++;
          viewer.superseded++;
        }
        viewer.waiting = frame;
      }
    }
    // An earlier frame still owed to the source is acknowledged now: only the newest is ever owed.
    if (this.owed) this.options.ackSource(this.owed);
    this.owed = null;
    if (taken) this.options.ackSource(frame);
    else this.owed = frame;
  }
  /**
   * A viewer acknowledged frame `frameId`: every frame in flight up to it is acknowledged (cumulative),
   * its round trip is learnt, what waits goes if the window allows, and the source may go on. An id
   * unknown, or older than every frame in flight, changes nothing.
   */
  ack(viewer: string, frameId: number) {
    const v = this.viewers.get(viewer);
    // Older than every frame in flight, or beyond the last one sent (never sent): nothing.
    if (!v || !v.flight.length || frameId < v.flight[0]!.id || frameId > v.flight[v.flight.length - 1]!.id) return;
    const now = this.now();
    const exact = v.flight.find((f) => f.id === frameId);
    const before = v.flight.length;
    v.flight = v.flight.filter((f) => f.id > frameId);
    if (v.flight.length === before) return;
    if (exact) {
      const ms = now - exact.at;
      v.trips.push({ at: now, ms });
      if (v.trips.length > PACE.TRIPS_KEPT) v.trips.shift();
      if (v.base === null || ms < v.base) v.base = ms;
      // Late (a queue on a narrow road): fewer in flight; on time: one more than it went with, and one to try.
      if (ms > this.lagLimit(v)) v.cap = Math.max(1, exact.ahead);
      else v.cap = Math.min(PACE.WINDOW_MAX, Math.max(v.cap, exact.ahead + 2));
    }
    if (v.waiting && this.room(v, v.waiting)) {
      const next = v.waiting;
      v.waiting = null;
      this.deliver(viewer, v, next);
    }
    this.payOwed(true);
  }
  /** What one viewer has: its frames in flight and the one waiting (for tests and the measures). */
  of(viewer: string) {
    const v = this.viewers.get(viewer);
    return v ? { inFlight: v.flight.map((f) => f.id), waiting: v.waiting ? this.options.idOf(v.waiting) : null } : undefined;
  }
  /** One viewer's pace now (nothing changes). */
  measures(viewer: string): PaceMeasures | undefined {
    const v = this.viewers.get(viewer);
    if (!v) return undefined;
    const now = this.now();
    const rates = v.sentLog.filter((s) => s.at >= now - PACE.RATE_MS);
    return {
      baseMs: v.base,
      oldestMs: v.flight.length ? now - v.flight[0]!.at : null,
      rttP50: quantile(v.trips.map((t) => t.ms), 0.5),
      rttP95: quantile(v.trips.map((t) => t.ms), 0.95),
      window: this.window(v),
      inFlight: v.flight.length,
      bytesInFlight: v.flight.reduce((n, f) => n + f.bytes, 0),
      sent: v.sent,
      superseded: v.superseded,
      frameBytesP50: quantile(v.sentLog.map((s) => s.bytes), 0.5),
      bytesPerSecond: Math.round((rates.reduce((n, s) => n + s.bytes, 0) * 1000) / PACE.RATE_MS),
    };
  }
  /** How many frames may be in flight for this viewer now: its window, within what the road showed it carries. */
  private window(v: Viewer<F>) {
    if (v.base === null) return 1;
    return Math.min(v.cap, PACE.WINDOW_MAX, Math.max(1, Math.ceil((PACE.TARGET_FPS * v.base) / 1000)));
  }
  /** How long a frame may be out before it is late: `base × LAG_FACTOR + LAG_SLACK_MS`. */
  private lagLimit(v: Viewer<F>) {
    return (v.base ?? 0) * PACE.LAG_FACTOR + PACE.LAG_SLACK_MS;
  }
  /**
   * Whether `frame` may go to this viewer now: alone always; else within its window, while the oldest
   * frame in flight is not late (the lag gate), and within the bytes in flight.
   */
  private room(v: Viewer<F>, frame: F) {
    if (!v.flight.length) return true;
    if (v.flight.length >= this.window(v)) return false;
    if (v.base !== null && this.now() - v.flight[0]!.at > this.lagLimit(v)) return false;
    const bytes = v.flight.reduce((n, f) => n + f.bytes, 0);
    return bytes + (this.options.bytesOf?.(frame) ?? 0) <= PACE.BYTES_MAX;
  }
  private deliver(id: string, viewer: Viewer<F>, frame: F) {
    const at = this.now();
    const bytes = this.options.bytesOf?.(frame) ?? 0;
    viewer.flight.push({ id: this.options.idOf(frame), bytes, at, ahead: viewer.flight.length });
    viewer.sent++;
    viewer.sentLog.push({ at, bytes });
    // The rate's window and the median's last 64, whichever keeps more.
    while (viewer.sentLog.length > PACE.TRIPS_KEPT && viewer.sentLog[0]!.at < at - PACE.RATE_MS) viewer.sentLog.shift();
    this.sent++;
    this.options.send(id, frame);
  }
  /** The source's owed ack, once a viewer can take a frame (or at once with `always`). */
  private payOwed(always = false) {
    if (!this.owed) return;
    const owed = this.owed;
    if (!always && ![...this.viewers.values()].some((v) => this.room(v, owed))) return;
    this.owed = null;
    this.options.ackSource(owed);
  }
}
