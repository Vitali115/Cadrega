import { describe, expect, it } from "vitest";
import { FramePacer, PACE } from "./frame-pacer";

/**
 * Delivery 3, the picture of one tab paced by its viewers: one frame in flight per viewer and only
 * the newest waiting, a superseded frame never sent, the source acknowledged at the pace of the
 * fastest viewer, a slow viewer never holding another back, nothing kept with no viewer.
 */
type F = { id: number };
function fixture() {
  const sent: [string, number][] = [];
  const acked: number[] = [];
  let idle = 0;
  const pacer = new FramePacer<F>({
    send: (viewer, frame) => sent.push([viewer, frame.id]),
    ackSource: (frame) => acked.push(frame.id),
    idle: () => idle++,
    idOf: (frame) => frame.id,
  });
  return { pacer, sent, acked, idle: () => idle };
}

describe("frames for one viewer", () => {
  it("one in flight, the newest waiting, a superseded frame never sent; the source waits while the viewer is busy", () => {
    const t = fixture();
    t.pacer.add("a");
    t.pacer.offer({ id: 1 });
    expect(t.sent).toEqual([["a", 1]]);
    expect(t.acked).toEqual([1]);
    t.pacer.offer({ id: 2 });
    t.pacer.offer({ id: 3 });
    // Busy: 2 waited and was replaced by 3; the source got its ack for 2 (only the newest is owed), not for 3.
    expect(t.sent).toEqual([["a", 1]]);
    expect(t.acked).toEqual([1, 2]);
    expect(t.pacer.of("a")).toEqual({ inFlight: [1], waiting: 3 });
    t.pacer.ack("a", 1);
    expect(t.sent).toEqual([["a", 1], ["a", 3]]);
    expect(t.acked).toEqual([1, 2, 3]);
    expect(t.pacer.superseded).toBe(1);
    // An ack for a frame not in flight changes nothing.
    t.pacer.ack("a", 1);
    t.pacer.ack("b", 3);
    expect(t.sent).toHaveLength(2);
  });
});

describe("frames for two viewers", () => {
  it("a slow viewer never holds a fast one back: the fast one gets every frame at its pace, the slow one only the newest", () => {
    const t = fixture();
    t.pacer.add("fast");
    t.pacer.add("slow");
    for (let id = 1; id <= 6; id++) {
      t.pacer.offer({ id });
      // The fast viewer draws each frame at once; the slow one never acks.
      t.pacer.ack("fast", id);
    }
    expect(t.sent.filter(([v]) => v === "fast").map(([, id]) => id)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(t.sent.filter(([v]) => v === "slow").map(([, id]) => id)).toEqual([1]);
    expect(t.pacer.of("slow")).toEqual({ inFlight: [1], waiting: 6 });
    // The source went on at the fast viewer's pace: every frame acknowledged.
    expect(t.acked).toEqual([1, 2, 3, 4, 5, 6]);
    // The slow one draws at last: it gets the newest, never the ones in between.
    t.pacer.ack("slow", 1);
    expect(t.sent.at(-1)).toEqual(["slow", 6]);
  });

  it("when both are busy the source waits, and the first ack lets it go on", () => {
    const t = fixture();
    t.pacer.add("a");
    t.pacer.add("b");
    t.pacer.offer({ id: 1 });
    t.pacer.offer({ id: 2 });
    expect(t.acked).toEqual([1]);
    t.pacer.ack("b", 1);
    expect(t.sent.at(-1)).toEqual(["b", 2]);
    expect(t.acked).toEqual([1, 2]);
  });
});

describe("nobody watching", () => {
  it("nothing is sent or kept, the source is acknowledged at once, and told to stop when the last viewer goes", () => {
    const t = fixture();
    t.pacer.offer({ id: 1 });
    expect(t.sent).toEqual([]);
    expect(t.acked).toEqual([1]);
    t.pacer.add("a");
    t.pacer.offer({ id: 2 });
    t.pacer.offer({ id: 3 });
    t.pacer.remove("a");
    expect(t.idle()).toBe(1);
    // The owed ack was paid: the source never waits for nobody.
    expect(t.acked).toEqual([1, 2, 3]);
    expect(t.pacer.watched).toBe(false);
  });
});

/**
 * The pace on a road with a round trip (the real Macs, 24 Nov: 3.5 frames a second through the relay
 * with one frame in flight). A fake clock, a source that makes a frame every 33 ms once its last one was
 * acknowledged (Chromium's screencast), viewers that acknowledge each frame a round trip after it went.
 */
type G = { id: number; bytes: number };
/** `trip(at, ahead)`: the round trip of a frame sent at `at` with `ahead` frames in flight before it (null: never acknowledged). */
function road(options: { viewers: Record<string, (at: number, ahead: number) => number | null>; ms: number; bytes?: number; settle?: number }) {
  let now = 0;
  const due: Array<{ at: number; viewer: string; id: number; sent: number }> = [];
  const got: Record<string, Array<{ at: number; id: number }>> = {};
  const most: Record<string, { inFlight: number; bytes: number; window: number }> = {};
  /** Round trips seen after `settle`, and the most in flight then. */
  const lags: Record<string, number[]> = {};
  const settled: Record<string, number> = {};
  let sourceFree = true,
    next = 1;
  const pacer: FramePacer<G> = new FramePacer<G>({
    now: () => now,
    idOf: (f) => f.id,
    bytesOf: (f) => f.bytes,
    send: (viewer, frame) => {
      (got[viewer] ??= []).push({ at: now, id: frame.id });
      const trip = options.viewers[viewer]!(now, pacer.of(viewer)!.inFlight.length - 1);
      if (trip !== null) due.push({ at: now + trip, viewer, id: frame.id, sent: now });
    },
    ackSource: () => void (sourceFree = true),
  });
  for (const viewer of Object.keys(options.viewers)) pacer.add(viewer);
  for (now = 0; now <= options.ms; now++) {
    for (const d of due.filter((d) => d.at <= now)) {
      due.splice(due.indexOf(d), 1);
      if (now >= (options.settle ?? 0)) (lags[d.viewer] ??= []).push(now - d.sent);
      pacer.ack(d.viewer, d.id);
    }
    if (now % 33 === 0 && sourceFree) {
      sourceFree = false;
      pacer.offer({ id: next++, bytes: options.bytes ?? 40_000 });
    }
    for (const viewer of Object.keys(options.viewers)) {
      const m = pacer.measures(viewer)!;
      const was = (most[viewer] ??= { inFlight: 0, bytes: 0, window: 0 });
      if (m.inFlight > m.window && m.inFlight > 1) throw new Error(`${viewer}: ${m.inFlight} in flight over a window of ${m.window}`);
      most[viewer] = { inFlight: Math.max(was.inFlight, m.inFlight), bytes: Math.max(was.bytes, m.bytesInFlight), window: Math.max(was.window, m.window) };
      if (now >= (options.settle ?? 0)) settled[viewer] = Math.max(settled[viewer] ?? 0, m.inFlight);
    }
  }
  const rate = (viewer: string, from: number, to: number) => (got[viewer] ?? []).filter((g) => g.at >= from && g.at < to).length / ((to - from) / 1000);
  return { pacer, got, most, rate, lags, settled };
}
/** A seeded sequence in [0, 1): the same jitter at every run. */
function seeded(seed: number) {
  let x = seed;
  return () => (x = (x * 1103515245 + 12345) % 2147483648) / 2147483648;
}

describe("the pace on a road with a round trip", () => {
  it("a viewer 200 ms away gets at least 12 frames a second from a page making 30, never more in flight than its window", () => {
    const r = road({ viewers: { far: () => 200 }, ms: 4000 });
    expect(r.rate("far", 1000, 4000)).toBeGreaterThanOrEqual(12);
    expect(r.most.far).toMatchObject({ inFlight: 3, window: 3 });
    expect(r.pacer.measures("far")).toMatchObject({ baseMs: 200, window: 3, rttP50: 200 });
  });

  it("a viewer 20 ms away keeps exactly one frame in flight, as before (window 1)", () => {
    const r = road({ viewers: { near: () => 20 }, ms: 3000 });
    expect(r.most.near).toMatchObject({ inFlight: 1, window: 1 });
    expect(r.rate("near", 1000, 3000)).toBeGreaterThanOrEqual(20);
  });

  it("the bytes in flight stay within 768 KiB (a heavy page falls back towards one in flight); a frame alone always goes", () => {
    const heavy = road({ viewers: { far: () => 200 }, ms: 3000, bytes: 300 * 1024 });
    expect(heavy.most.far.window).toBe(3);
    expect(heavy.most.far.inFlight).toBe(2);
    expect(heavy.most.far.bytes).toBeLessThanOrEqual(PACE.BYTES_MAX);
    const huge = road({ viewers: { far: () => 200 }, ms: 2000, bytes: 900 * 1024 });
    expect(huge.most.far.inFlight).toBe(1);
    expect(huge.rate("far", 500, 2000)).toBeGreaterThan(0);
  });

  it("a NARROW road (each frame queued behind those ahead: 200 ms and 200 more for every one ahead) settles at 2 in flight at most, the picture at most 400 ms behind", () => {
    const r = road({ viewers: { narrow: (_at, ahead) => 200 + 200 * ahead }, ms: 8000, settle: 2000 });
    expect(r.settled.narrow).toBeLessThanOrEqual(2);
    // The lag: the base and one frame through the bottleneck, never a queue growing.
    expect(Math.max(...r.lags.narrow!)).toBeLessThanOrEqual(400);
    // As many frames a second as the bottleneck carries (one each 200 ms).
    expect(r.rate("narrow", 2000, 8000)).toBeGreaterThanOrEqual(4.5);
  });

  it("the far but wide road with every round trip jittered by up to a quarter either way still gives at least 10 frames a second", () => {
    const jitter = seeded(7);
    const r = road({ viewers: { far: () => Math.round(200 * (0.75 + 0.5 * jitter())) }, ms: 8000, settle: 2000 });
    expect(r.rate("far", 2000, 8000)).toBeGreaterThanOrEqual(10);
    expect(Math.max(...r.lags.far!)).toBeLessThanOrEqual(250);
  });

  it("a base learnt low is never raised by 30 s of longer round trips: the window does not open", () => {
    const r = road({ viewers: { far: (at) => (at < 2000 ? 200 : 400) }, ms: 32_000 });
    expect(r.pacer.measures("far")).toMatchObject({ baseMs: 200 });
    expect(r.most.far.window).toBeLessThanOrEqual(3);
    // Late round trips: fewer in flight, never a queue.
    expect(r.pacer.measures("far")!.window).toBeLessThanOrEqual(2);
  });

  it("a round trip that doubles after the base was learnt does not open the window further", () => {
    const r = road({ viewers: { far: (at) => (at < 2000 ? 200 : 400) }, ms: 6000 });
    // Never above the 3 the base gave; the late round trips narrow it (the lag rule).
    expect(r.pacer.measures("far")!.baseMs).toBe(200);
    expect(r.most.far.window).toBe(3);
    expect(r.pacer.measures("far")!.window).toBeLessThanOrEqual(2);
    // The acknowledgements slow the pace by themselves: about 3 frames per 400 ms.
    expect(r.rate("far", 3000, 6000)).toBeLessThan(9);
  });

  it("a viewer that stops acknowledging holds only its window, the newest waiting; a fast one beside it is not held back", () => {
    const r = road({ viewers: { stuck: (at) => (at < 1000 ? 200 : null), fast: () => 10 }, ms: 4000 });
    expect(r.pacer.of("stuck")!.inFlight.length).toBe(3);
    expect(r.pacer.of("stuck")!.waiting).not.toBeNull();
    expect(r.rate("fast", 1500, 4000)).toBeGreaterThanOrEqual(25);
    expect(r.pacer.measures("stuck")!.superseded).toBeGreaterThan(0);
  });

  it("acknowledgements are cumulative; an older or unknown id changes nothing", () => {
    let now = 0;
    const sent: number[] = [];
    const pacer = new FramePacer<G>({ now: () => now, idOf: (f) => f.id, send: (_v, f) => sent.push(f.id), ackSource: () => {} });
    pacer.add("a");
    // A base of 300 ms learnt (a window of 5), the road carrying 2 so far (the cap starts there).
    pacer.offer({ id: 1, bytes: 0 });
    now = 300;
    pacer.ack("a", 1);
    for (let id = 2; id <= 4; id++) pacer.offer({ id, bytes: 0 });
    expect(pacer.of("a")).toEqual({ inFlight: [2, 3], waiting: 4 });
    // On time (300 ms) with none ahead: the base stays, the cap stays 2; 4 goes in 2's place.
    now = 600;
    pacer.ack("a", 2);
    expect(pacer.of("a")).toEqual({ inFlight: [3, 4], waiting: null });
    for (let id = 5; id <= 7; id++) pacer.offer({ id, bytes: 0 });
    expect(pacer.of("a")).toEqual({ inFlight: [3, 4], waiting: 7 });
    // Unknown (never sent) and older ids: nothing.
    pacer.ack("a", 9);
    pacer.ack("a", 1);
    expect(pacer.of("a")!.inFlight).toEqual([3, 4]);
    // 4 acknowledges 3 and 4 at once (on time: 300 ms with one ahead, so the road carries 3); 7 goes,
    // 5 and 6 were superseded and never went.
    now = 900;
    pacer.ack("a", 4);
    expect(pacer.of("a")).toEqual({ inFlight: [7], waiting: null });
    expect(sent).toEqual([1, 2, 3, 4, 7]);
    expect(pacer.measures("a")).toMatchObject({ baseMs: 300, superseded: 2, window: 3 });
  });
});
