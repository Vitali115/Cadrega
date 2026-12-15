import { describe, expect, it } from "vitest";
import {
  DEFAULT_ALERT_MS,
  QUEUED_ALERT_MS,
  RELEASE_GRACE_MS,
  initialIslandState,
  islandReducer,
  islandView,
  nextWake,
  type IslandEvent,
  type IslandState,
} from "./machine";
import { IslandQueue } from "./queue";
import { PRIORITY, type ActivityInput } from "./types";

const render = { expanded: () => null };
type Gesture<E> = E extends unknown ? Omit<E, "now"> & { now?: number } : never;

/** A queue and a machine wired as the host wires them, on a hand-held clock. */
function rig() {
  let t = 1000;
  const q = new IslandQueue({ now: () => t });
  let s: IslandState = initialIslandState();
  const send = (e: IslandEvent) => {
    s = islandReducer(s, e);
    q.present(islandView(s).main?.seq ?? null);
    return s;
  };
  const sync = () => send({ type: "sync", activities: q.snapshot().activities, now: t });
  return {
    q,
    get s() {
      return s;
    },
    get view() {
      return islandView(s);
    },
    now: () => t,
    advance(ms: number) {
      t += ms;
      q.prune(t);
      sync();
      send({ type: "tick", now: t });
    },
    push(id: string, priority: number, extra: Partial<ActivityInput> = {}) {
      q.push({ id, kind: "test", priority, label: id, data: null, render, ...extra });
      sync();
    },
    remove(id: string) {
      q.remove(id);
      sync();
    },
    send: (e: Gesture<IslandEvent>) => send({ now: t, ...e } as IslandEvent),
  };
}

describe("island machine: rest states", () => {
  it("is hidden with nothing, compact with one, and hidden again when it leaves", () => {
    const r = rig();
    expect(r.view.mode).toBe("hidden");
    r.push("live", PRIORITY.live, { persistent: true });
    expect(r.view.mode).toBe("compact");
    expect(r.view.main?.id).toBe("live");
    r.remove("live");
    expect(r.view.mode).toBe("hidden");
    expect(r.view.main).toBe(null);
  });

  it("rests minimal when the main activity asks for it", () => {
    const r = rig();
    r.push("quiet", PRIORITY.live, { persistent: true, rest: "minimal" });
    expect(r.view.mode).toBe("minimal");
  });

  it("shows the second activity as a dot and counts the rest", () => {
    const r = rig();
    r.push("a", 10, { persistent: true });
    r.push("b", 20, { persistent: true });
    r.push("c", 30, { persistent: true });
    expect(r.view.main?.id).toBe("c");
    expect(r.view.secondary?.id).toBe("b");
    expect(r.view.more).toBe(1);
    expect(r.view.total).toBe(3);
  });

  it("follows the ranking when a higher activity arrives without an alert", () => {
    const r = rig();
    r.push("live", PRIORITY.live, { persistent: true });
    r.push("call", PRIORITY.call, { persistent: true });
    expect(r.view.mode).toBe("compact");
    expect(r.view.main?.id).toBe("call");
    expect(r.view.secondary?.id).toBe("live");
  });
});

describe("island machine: the person's gestures", () => {
  it("expands, toggles and collapses", () => {
    const r = rig();
    r.push("a", 10, { persistent: true });
    r.send({ type: "toggle" });
    expect(r.view.mode).toBe("expanded");
    expect(r.s.expandedBy).toBe("user");
    expect(r.view.secondary).toBe(null);
    r.send({ type: "toggle" });
    expect(r.view.mode).toBe("compact");
    r.send({ type: "expand" });
    r.send({ type: "collapse" });
    expect(r.view.mode).toBe("compact");
  });

  it("does nothing on expand when there is nothing", () => {
    const r = rig();
    r.send({ type: "expand" });
    expect(r.view.mode).toBe("hidden");
  });

  it("opens the second activity when its dot is chosen, and pages between activities", () => {
    const r = rig();
    r.push("low", 10, { persistent: true });
    r.push("high", 50, { persistent: true });
    r.send({ type: "expand", id: "low" });
    expect(r.view.main?.id).toBe("low");
    expect(r.view.index).toBe(1);
    r.send({ type: "focus", id: "high" });
    expect(r.view.main?.id).toBe("high");
    expect(r.view.mode).toBe("expanded");
  });

  it("keeps a chosen activity in front at rest until the island closes or it leaves", () => {
    const r = rig();
    r.push("low", 10, { persistent: true });
    r.push("high", 50, { persistent: true });
    r.send({ type: "focus", id: "low" });
    expect(r.view.main?.id).toBe("low");
    expect(r.view.secondary?.id).toBe("high");
    r.remove("low");
    expect(r.view.main?.id).toBe("high");
  });

  it("goes back to rest when the opened activity leaves", () => {
    const r = rig();
    r.push("a", 10, { persistent: true });
    r.push("b", 20, { persistent: true });
    r.send({ type: "expand", id: "b" });
    r.remove("b");
    expect(r.view.mode).toBe("compact");
    expect(r.view.main?.id).toBe("a");
  });

  it("keeps the card open while its activity updates", () => {
    const r = rig();
    r.push("call", PRIORITY.call, { persistent: true, data: 1 });
    r.send({ type: "expand" });
    r.q.update("call", { data: 2 });
    r.send({ type: "sync", activities: r.q.snapshot().activities });
    expect(r.view.mode).toBe("expanded");
    expect(r.view.main?.data).toBe(2);
  });
});

describe("island machine: alerts", () => {
  // 6 December 2026, found on the real web window: two arrivals, the first one showing; the
  // person clicks it open; the pointer leaves the capsule; the card was replaced by the second
  // arrival at the next change of the queue (releasing the pointer is one).
  it("a card the person opened is not taken by an arrival that was already waiting to peek", () => {
    const r = rig();
    const peek = { alert: { mode: "peek", ms: 6000 } as const, persistent: true };
    r.push("ask", PRIORITY.blocking, peek);
    r.push("news", PRIORITY.info, peek);
    expect(r.view.main?.id).toBe("ask");
    expect(r.s.pendingAlerts).toEqual(["news"]);
    r.send({ type: "hold" });
    r.send({ type: "expand" });
    expect(r.view.mode).toBe("expanded");
    // The pointer leaves: the queue changes (its time runs again), the machine hears it.
    r.send({ type: "release" });
    r.send({ type: "sync", activities: r.q.snapshot().activities });
    expect(r.view.mode).toBe("expanded");
    expect(r.view.main?.id).toBe("ask");
    expect(r.s.expandedBy).toBe("user");
    // Nor at any later change, nor when the waiting one's own time comes.
    r.q.update("news", { label: "news again" });
    r.advance(7000);
    expect(r.view.mode).toBe("expanded");
    expect(r.view.main?.id).toBe("ask");
    // Closing gives the waiting compact arrival its turn.
    r.send({ type: "collapse" });
    expect(r.view.mode).toBe("compact");
    expect(r.view.main?.id).toBe("news");
    expect(r.s.pendingAlerts).toEqual([]);
  });

  it("what blocks and opens a card of its own still takes a card the person is reading", () => {
    const r = rig();
    r.push("low", PRIORITY.info, { persistent: true });
    r.send({ type: "expand" });
    r.push("stop", PRIORITY.blocking, { alert: { mode: "open" }, persistent: true });
    expect(r.view.main?.id).toBe("stop");
    expect(r.view.mode).toBe("expanded");
    expect(r.s.expandedBy).toBe("alert");
  });

  it("pops open for its time, then settles compact", () => {
    const r = rig();
    r.push("n", PRIORITY.attention, { alert: true, persistent: true });
    expect(r.view.mode).toBe("expanded");
    expect(r.s.expandedBy).toBe("alert");
    expect(nextWake(r.s)).toBe(r.now() + DEFAULT_ALERT_MS);
    r.advance(DEFAULT_ALERT_MS - 1);
    expect(r.view.mode).toBe("expanded");
    r.advance(1);
    expect(r.view.mode).toBe("compact");
    expect(nextWake(r.s)).toBe(null);
  });

  it("uses the alert's own time", () => {
    const r = rig();
    r.push("n", PRIORITY.attention, { alert: { ms: 1500 }, persistent: true });
    r.advance(1500);
    expect(r.view.mode).toBe("compact");
  });

  it("shows alerts pushed together one after the other, best first, shorter when more wait", () => {
    const r = rig();
    r.q.push({ id: "info", kind: "t", priority: PRIORITY.info, label: "", data: null, render, alert: true, persistent: true });
    r.q.push({ id: "block", kind: "t", priority: PRIORITY.blocking, label: "", data: null, render, alert: true, persistent: true });
    r.q.push({ id: "att", kind: "t", priority: PRIORITY.attention, label: "", data: null, render, alert: true, persistent: true });
    r.send({ type: "sync", activities: r.q.snapshot().activities });
    expect(r.view.main?.id).toBe("block");
    expect(r.s.pendingAlerts).toEqual(["att", "info"]);
    r.advance(QUEUED_ALERT_MS);
    expect(r.view.main?.id).toBe("att");
    r.advance(QUEUED_ALERT_MS);
    expect(r.view.main?.id).toBe("info");
    // The last one has nobody waiting behind it: its full time.
    r.advance(QUEUED_ALERT_MS);
    expect(r.view.mode).toBe("expanded");
    r.advance(DEFAULT_ALERT_MS - QUEUED_ALERT_MS);
    expect(r.view.mode).toBe("compact");
    expect(r.view.main?.id).toBe("block");
    expect(r.view.secondary?.id).toBe("att");
    expect(r.view.more).toBe(1);
  });

  it("does not let a minor alert interrupt a call, but lets a blocking one", () => {
    const r = rig();
    r.push("call", PRIORITY.call, { persistent: true });
    r.push("done", PRIORITY.info, { alert: true, ttlMs: 6000 });
    expect(r.view.mode).toBe("compact");
    expect(r.view.main?.id).toBe("call");
    expect(r.view.secondary?.id).toBe("done");
    r.push("credits", PRIORITY.blocking, { alert: true, persistent: true });
    expect(r.view.mode).toBe("expanded");
    expect(r.view.main?.id).toBe("credits");
    r.advance(DEFAULT_ALERT_MS);
    expect(r.view.main?.id).toBe("call");
  });

  it("does not take a card the person opened, unless blocking and as important", () => {
    const r = rig();
    r.push("live", PRIORITY.live, { persistent: true });
    r.send({ type: "expand" });
    r.push("done", PRIORITY.info, { alert: true, persistent: true });
    expect(r.view.main?.id).toBe("live");
    expect(r.s.expandedBy).toBe("user");
    r.push("login", PRIORITY.blocking, { alert: true, persistent: true });
    expect(r.view.main?.id).toBe("login");
    expect(r.s.expandedBy).toBe("alert");
  });

  it("holds an alert open while the pointer is on it, with a grace after it leaves", () => {
    const r = rig();
    r.push("n", PRIORITY.attention, { alert: true, persistent: true });
    r.send({ type: "hold" });
    expect(nextWake(r.s)).toBe(null);
    r.advance(DEFAULT_ALERT_MS * 3);
    expect(r.view.mode).toBe("expanded");
    r.send({ type: "release" });
    expect(nextWake(r.s)).toBe(r.now() + RELEASE_GRACE_MS);
    r.advance(RELEASE_GRACE_MS);
    expect(r.view.mode).toBe("compact");
  });

  it("keeps alerts that arrive under the pointer for when it leaves", () => {
    const r = rig();
    r.push("live", PRIORITY.live, { persistent: true });
    r.send({ type: "hold" });
    r.push("ask", PRIORITY.blocking, { alert: true, persistent: true });
    expect(r.view.mode).toBe("compact");
    r.send({ type: "release" });
    expect(r.view.mode).toBe("expanded");
    expect(r.view.main?.id).toBe("ask");
  });

  it("restarts the time of the card showing when it alerts again", () => {
    const r = rig();
    r.push("call", PRIORITY.call, { alert: true, persistent: true });
    r.advance(3000);
    r.q.update("call", { alert: true, realert: true });
    r.send({ type: "sync", activities: r.q.snapshot().activities });
    r.advance(3000);
    expect(r.view.mode).toBe("expanded");
    r.advance(1000);
    expect(r.view.mode).toBe("compact");
  });

  it("re-alerting the main activity at rest pops it open again", () => {
    const r = rig();
    r.push("call", PRIORITY.call, { persistent: true });
    r.q.update("call", { alert: { ms: 2000 }, realert: true });
    r.send({ type: "sync", activities: r.q.snapshot().activities });
    expect(r.view.mode).toBe("expanded");
    expect(r.s.expandedBy).toBe("alert");
  });

  it("closing by hand advances to the next waiting alert", () => {
    const r = rig();
    r.q.push({ id: "a", kind: "t", priority: 60, label: "", data: null, render, alert: true, persistent: true });
    r.q.push({ id: "b", kind: "t", priority: 50, label: "", data: null, render, alert: true, persistent: true });
    r.send({ type: "sync", activities: r.q.snapshot().activities });
    r.send({ type: "collapse" });
    expect(r.view.main?.id).toBe("b");
    expect(r.s.pendingAlerts).toEqual([]);
    r.advance(10_000);
    expect(r.view.mode).toBe("compact");
    expect(r.view.secondary?.id).toBe("b");
  });

  it("moves to the next alert when the one showing is dismissed", () => {
    const r = rig();
    r.q.push({ id: "a", kind: "t", priority: 60, label: "", data: null, render, alert: true, persistent: true, dismissible: true });
    r.q.push({ id: "b", kind: "t", priority: 50, label: "", data: null, render, alert: true, persistent: true });
    r.send({ type: "sync", activities: r.q.snapshot().activities });
    r.q.dismiss("a");
    r.send({ type: "sync", activities: r.q.snapshot().activities });
    expect(r.view.mode).toBe("expanded");
    expect(r.view.main?.id).toBe("b");
  });

  it("an expired alert leaves and the island hides when nothing is left", () => {
    const r = rig();
    r.push("done", PRIORITY.info, { alert: true, ttlMs: 3000 });
    expect(r.view.mode).toBe("expanded");
    r.advance(3000);
    expect(r.view.mode).toBe("hidden");
  });
});

describe("resting requests and timed notifications", () => {
  const request = { notificationTopic: "ask", data: {} };
  const news = { notificationTopic: "update", data: {} };

  it("counts a request when its compact turn ends and gives a waiting notice its full turn", () => {
    const r = rig();
    r.push("request", PRIORITY.blocking, request);
    r.advance(1000);
    r.push("Codex 0.170.0", PRIORITY.info, news);
    r.advance(4999);
    expect(r.view).toMatchObject({ main: { id: "request" }, mode: "compact", restingCount: 0 });
    expect(r.q.nextExpiry()).toBeNull();
    r.advance(1);
    expect(r.view).toMatchObject({ main: { id: "Codex 0.170.0" }, mode: "compact", restingCount: 1 });
    expect(r.q.nextExpiry()).toBe(r.now() + 5000);
    r.advance(4999);
    expect(r.view.main?.id).toBe("Codex 0.170.0");
    r.advance(1);
    expect(r.view).toMatchObject({ main: { id: "request" }, mode: "minimal", restingCount: 1 });
  });

  it("a resting mark yields even to a timed activity without an arrival peek", () => {
    const r = rig();
    r.push("request", PRIORITY.blocking, request);
    r.advance(6000);
    r.push("news", PRIORITY.info, { ...news, alert: false });
    expect(r.view).toMatchObject({ main: { id: "news" }, mode: "compact", restingCount: 1 });
    r.advance(5000);
    expect(r.view).toMatchObject({ main: { id: "request" }, mode: "minimal", restingCount: 1 });
  });

  it("closing a resting request's card serves arrivals one by one, then restores its mark", () => {
    const r = rig();
    r.push("request", PRIORITY.blocking, request);
    r.advance(6000);
    r.send({ type: "expand" });
    r.push("stopped", PRIORITY.attention, { notificationTopic: "chat-failed", data: {} });
    r.push("Codex 0.170.0", PRIORITY.info, news);
    r.advance(30_000);
    expect(r.view).toMatchObject({ main: { id: "request" }, mode: "expanded" });
    expect(r.s.pendingAlerts).toEqual(["stopped", "Codex 0.170.0"]);
    expect(r.q.nextExpiry()).toBeNull();
    r.send({ type: "collapse" });
    expect(r.view).toMatchObject({ main: { id: "stopped" }, mode: "compact", restingCount: 1 });
    expect(r.q.nextExpiry()).toBe(r.now() + 10_000);
    r.advance(10_000);
    expect(r.view).toMatchObject({ main: { id: "Codex 0.170.0" }, mode: "compact", restingCount: 1 });
    expect(r.q.nextExpiry()).toBe(r.now() + 5000);

    // Revisit the request mid-notice, then give back the exact unspent balance.
    r.advance(1700);
    r.send({ type: "expand", id: "request" });
    r.advance(12_000);
    expect(r.q.nextExpiry()).toBeNull();
    r.send({ type: "collapse" });
    expect(r.view.main?.id).toBe("Codex 0.170.0");
    expect(r.q.nextExpiry()).toBe(r.now() + 3300);
    r.advance(3300);
    expect(r.view).toMatchObject({ main: { id: "request" }, mode: "minimal", restingCount: 1 });
  });
});
