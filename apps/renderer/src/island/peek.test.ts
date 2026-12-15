import { describe, expect, it } from "vitest";
import { DEFAULT_PEEK_MS, MAX_WAITING_PEEKS, QUEUED_PEEK_MS, initialIslandState, islandReducer, islandView, type IslandEvent, type IslandState } from "./machine";
import { IslandQueue, RESUME_FLOOR_MS } from "./queue";
import { PRIORITY, type ActivityInput } from "./types";

const render = { expanded: () => null };

function rig() {
  let t = 1000;
  const q = new IslandQueue({ now: () => t });
  let s: IslandState = initialIslandState();
  const send = (e: IslandEvent) => (s = islandReducer(s, e));
  const sync = () => send({ type: "sync", activities: q.snapshot().activities, now: t });
  return {
    q,
    get s() {
      return s;
    },
    get view() {
      return islandView(s);
    },
    advance(ms: number) {
      t += ms;
      q.prune(t);
      sync();
      send({ type: "tick", now: t });
    },
    push(input: Partial<ActivityInput> & { id: string }) {
      q.push({ kind: "notice", priority: PRIORITY.info, label: input.id, data: {}, render, ...input });
      sync();
    },
    send: (e: IslandEvent) => send(e),
    now: () => t,
  };
}

describe("peeks", () => {
  it("come to the front compact for their time and never open the card", () => {
    const r = rig();
    r.push({ id: "low", priority: PRIORITY.live, persistent: true });
    r.push({ id: "news", alert: { mode: "peek" }, persistent: true });
    expect(r.view.mode).toBe("compact");
    expect(r.view.main?.id).toBe("news");
    expect(r.s.expandedBy).toBe("alert");
    r.advance(DEFAULT_PEEK_MS + 1);
    // Back to the order: the higher one in front, the news as the second dot.
    expect(r.view.main?.id).toBe("low");
    expect(r.view.secondary?.id).toBe("news");
  });

  it("wait quietly while the person reads a card, and show in its pager", () => {
    const r = rig();
    r.push({ id: "a", persistent: true });
    r.send({ type: "expand", now: r.now() });
    r.push({ id: "b", alert: { mode: "peek" }, persistent: true });
    expect(r.view.mode).toBe("expanded");
    expect(r.view.main?.id).toBe("a");
    expect(r.view.total).toBe(2);
  });

  it("in a burst only three take their turn, briefly; the rest wait in the queue", () => {
    const r = rig();
    for (let i = 0; i < 8; i++) r.push({ id: `n${i}`, alert: { mode: "peek" }, persistent: true });
    expect(r.s.pendingAlerts.length).toBeLessThanOrEqual(MAX_WAITING_PEEKS);
    expect(r.s.alertUntil! - r.now()).toBeLessThanOrEqual(QUEUED_PEEK_MS);
  });

  it("over a call: what wants a look peeks, news only waits in the dot", () => {
    const r = rig();
    r.push({ id: "call", kind: "call", priority: PRIORITY.call, persistent: true });
    r.advance(10_000);
    r.push({ id: "news", priority: PRIORITY.info, alert: { mode: "peek" }, persistent: true });
    expect(r.view.main?.id).toBe("call");
    expect(r.view.secondary?.id).toBe("news");
    r.push({ id: "failed", priority: PRIORITY.attention, alert: { mode: "peek" }, persistent: true });
    expect(r.view.main?.id).toBe("failed");
    expect(r.view.mode).toBe("compact");
    // Even what opens a card by itself only peeks over a call.
    r.advance(10_000);
    r.push({ id: "blocking", priority: PRIORITY.blocking, alert: { mode: "open" }, persistent: true });
    expect(r.view.main?.id).toBe("blocking");
    expect(r.view.mode).toBe("compact");
  });
});

describe("time standing still", () => {
  it("nothing leaves while held; each gets back the time it stood still, at least the floor", () => {
    let t = 0;
    const q = new IslandQueue({ now: () => t });
    q.push({ id: "a", kind: "x", priority: 1, label: "a", data: {}, render, ttlMs: 3000 });
    t = 1000;
    q.hold("pointer");
    expect(q.nextExpiry()).toBeNull();
    t = 10_000;
    expect(q.prune()).toEqual([]);
    q.release("pointer");
    expect(q.get("a")!.expiresAt).toBe(3000 + 9000);
    // Two reasons: time runs again only when both are gone.
    q.hold("pointer");
    q.hold("hidden");
    q.release("pointer");
    expect(q.held).toBe(true);
    t = 11_900;
    q.release("hidden");
    expect(q.get("a")!.expiresAt).toBeGreaterThanOrEqual(t + RESUME_FLOOR_MS);
  });

  it("what waits for a look leaves only after it is seen", () => {
    let t = 0;
    const q = new IslandQueue({ now: () => t });
    q.push({ id: "e", kind: "x", priority: 1, label: "e", data: {}, render, untilSeenMs: 6000 });
    t = 60_000;
    expect(q.prune()).toEqual([]);
    expect(q.markSeen("e")).toBe(true);
    expect(q.markSeen("e")).toBe(false);
    t = 66_001;
    expect(q.prune()).toEqual(["e"]);
  });

  it("«Chiudi tutte» removes only what may be dismissed", () => {
    const q = new IslandQueue();
    q.push({ id: "a", kind: "x", priority: 1, label: "a", data: {}, render, dismissible: true });
    q.push({ id: "b", kind: "x", priority: 1, label: "b", data: {}, render, dismissible: false });
    expect(q.dismissAll()).toBe(1);
    expect(q.snapshot().activities.map((a) => a.id)).toEqual(["b"]);
  });
});

describe("making way for a menu or a confirmation", () => {
  it("arrivals only peek, an open card goes back to its pill, and it opens again once the way is clear", () => {
    const r = rig();
    r.push({ id: "low", priority: PRIORITY.live, persistent: true });
    r.send({ type: "expand", now: r.now() });
    expect(r.view.mode).toBe("expanded");
    r.send({ type: "quiet", on: true, now: r.now() });
    expect(r.view.mode).toBe("hidden");
    // Something that blocks arrives: it comes to the front as a pill, the card stays shut.
    r.push({ id: "ask", priority: PRIORITY.blocking, alert: { mode: "open", ms: 6000 }, persistent: true });
    expect(r.view.main).toBeNull();
    expect(r.view.mode).toBe("hidden");
    r.send({ type: "quiet", on: false, now: r.now() });
    r.push({ id: "ask2", priority: PRIORITY.blocking, alert: { mode: "open", ms: 6000 }, persistent: true });
    // It waits for the pill showing to finish its turn, then opens its card: the way is clear.
    r.advance(QUEUED_PEEK_MS + 10);
    expect(r.view.main?.id).toBe("ask2");
    expect(r.view.mode).toBe("expanded");
  });
});
