import { describe, expect, it } from "vitest";
import { DEFAULT_TTL_MS, IslandQueue } from "./queue";
import { PRIORITY, type ActivityInput } from "./types";

const render = { expanded: () => null };

function clock(start = 1000) {
  let t = start;
  return { now: () => t, set: (v: number) => (t = v), add: (ms: number) => (t += ms) };
}

function input(id: string, priority: number, extra: Partial<ActivityInput> = {}): ActivityInput {
  return { id, kind: "test", priority, label: id, data: null, render, ...extra };
}

describe("IslandQueue: ranking", () => {
  it("puts the highest priority first", () => {
    const q = new IslandQueue();
    q.push(input("info", PRIORITY.info));
    q.push(input("call", PRIORITY.call));
    q.push(input("live", PRIORITY.live));
    expect(q.snapshot().activities.map((a) => a.id)).toEqual(["call", "live", "info"]);
  });

  it("gives ties to the newest, then to the last pushed in the same millisecond", () => {
    const c = clock();
    const q = new IslandQueue({ now: c.now });
    q.push(input("a", 50));
    c.add(10);
    q.push(input("b", 50));
    q.push(input("c", 50));
    expect(q.snapshot().activities.map((a) => a.id)).toEqual(["c", "b", "a"]);
  });

  it("keeps an activity's place in time when it is pushed again", () => {
    const c = clock();
    const q = new IslandQueue({ now: c.now });
    q.push(input("a", 50, { data: 1 }));
    c.add(10);
    q.push(input("b", 50));
    c.add(10);
    q.push(input("a", 50, { data: 2 }));
    const list = q.snapshot().activities;
    expect(list.map((a) => a.id)).toEqual(["b", "a"]);
    expect(list[1]!.data).toBe(2);
  });

  it("re-ranks when an update changes the priority", () => {
    const q = new IslandQueue();
    q.push(input("a", 10));
    q.push(input("b", 20));
    expect(q.update("a", { priority: 90 })).toBe(true);
    expect(q.snapshot().activities[0]!.id).toBe("a");
    expect(q.update("missing", { priority: 1 })).toBe(false);
  });

  it("replaces the others of a group", () => {
    const q = new IslandQueue();
    q.push(input("login-1", 60, { group: "login:codex" }));
    q.push(input("other", 10));
    q.push(input("login-2", 60, { group: "login:codex" }));
    expect(q.snapshot().activities.map((a) => a.id)).toEqual(["login-2", "other"]);
  });
});

describe("IslandQueue: life and dismissal", () => {
  it("expires what is not persistent, after its ttl or the default", () => {
    const c = clock();
    const q = new IslandQueue({ now: c.now });
    q.push(input("short", 10, { ttlMs: 500 }));
    q.push(input("default", 10));
    q.push(input("stays", 10, { persistent: true }));
    expect(q.nextExpiry()).toBe(1500);
    c.add(500);
    expect(q.prune()).toEqual(["short"]);
    expect(q.nextExpiry()).toBe(1000 + DEFAULT_TTL_MS);
    c.set(1000 + DEFAULT_TTL_MS);
    expect(q.prune()).toEqual(["default"]);
    expect(q.nextExpiry()).toBe(null);
    expect(q.snapshot().activities.map((a) => a.id)).toEqual(["stays"]);
  });

  it("starts the time to live again when pushed again", () => {
    const c = clock();
    const q = new IslandQueue({ now: c.now });
    q.push(input("n", 10, { ttlMs: 1000 }));
    c.add(800);
    q.push(input("n", 10, { ttlMs: 1000 }));
    c.add(800);
    expect(q.prune()).toEqual([]);
  });

  it("turns persistent into timed and back with update", () => {
    const c = clock();
    const q = new IslandQueue({ now: c.now });
    q.push(input("call", 100, { persistent: true }));
    q.update("call", { persistent: false, ttlMs: 2000 });
    expect(q.get("call")!.expiresAt).toBe(3000);
    q.update("call", { persistent: true });
    expect(q.get("call")!.expiresAt).toBe(null);
  });

  it("lets the person dismiss only what is dismissible", () => {
    const q = new IslandQueue();
    q.push(input("call", 100, { persistent: true }));
    q.push(input("notice", 60, { dismissible: true }));
    expect(q.dismiss("call")).toBe(false);
    expect(q.dismiss("notice")).toBe(true);
    expect(q.snapshot().activities.map((a) => a.id)).toEqual(["call"]);
  });

  it("drops the lowest timed activities past its limit, never the persistent", () => {
    const q = new IslandQueue({ limit: 3 });
    q.push(input("p-low", 1, { persistent: true }));
    q.push(input("t-low", 2));
    q.push(input("t-mid", 30));
    q.push(input("t-high", 50));
    expect(q.snapshot().activities.map((a) => a.id)).toEqual(["t-high", "t-mid", "p-low"]);
  });
});

describe("IslandQueue: alerts and listeners", () => {
  it("stamps an alert on arrival, and again only on realert", () => {
    const c = clock();
    const q = new IslandQueue({ now: c.now });
    q.push(input("n", 60, { alert: true }));
    expect(q.get("n")!.alertedAt).toBe(1000);
    expect(q.get("n")!.alertSeq).toBe(1);
    c.add(100);
    q.push(input("n", 60, { alert: true }));
    expect(q.get("n")!.alertedAt).toBe(1000);
    expect(q.get("n")!.alertSeq).toBe(1);
    c.add(100);
    q.push(input("n", 60, { alert: true, realert: true }));
    expect(q.get("n")!.alertedAt).toBe(1200);
    c.add(100);
    q.update("n", { alert: true, realert: true });
    expect(q.get("n")!.alertedAt).toBe(1300);
    expect(q.get("n")!.alertSeq).toBe(3);
    // Two alerts in the same millisecond are still two alerts.
    q.push(input("m", 60, { alert: true }));
    expect(q.get("m")!.alertSeq).toBe(4);
  });

  it("notifies listeners with a new snapshot on every change, and stops after unsubscribe", () => {
    const q = new IslandQueue();
    const seen: number[] = [];
    const off = q.subscribe(() => seen.push(q.snapshot().version));
    const first = q.snapshot();
    q.push(input("a", 1));
    expect(q.snapshot()).not.toBe(first);
    q.remove("a");
    q.remove("a");
    off();
    q.push(input("b", 1));
    expect(seen).toEqual([1, 2]);
  });
});

describe("a notification's visible time", () => {
  it("starts in front and resumes its balance after preemption, with overlap between pointer and window holds", () => {
    const c = clock();
    const q = new IslandQueue({ now: c.now });
    const news = q.push(input("Codex 0.170.0", PRIORITY.info, { notificationTopic: "update", data: {} }));
    c.add(20_000);
    expect(q.prune()).toEqual([]);
    expect(q.nextExpiry()).toBeNull();

    q.present(news.seq);
    expect(q.nextExpiry()).toBe(c.now() + 5000);
    c.add(1200);
    q.hold("pointer");
    c.add(800);
    q.present(null);
    expect(q.get(news.id)?.remainingMs).toBe(3800);
    q.hold("hidden");
    q.release("pointer");
    c.add(12_000);
    q.present(news.seq);
    expect(q.nextExpiry()).toBeNull();
    c.add(5000);
    q.release("hidden");
    expect(q.nextExpiry()).toBe(c.now() + 3800);
    c.add(3799);
    expect(q.prune()).toEqual([]);
    c.add(1);
    expect(q.prune()).toEqual([news.id]);
  });

  it("does not start a replacement that reuses the visible occurrence's id until it is drawn", () => {
    const c = clock();
    const q = new IslandQueue({ now: c.now });
    const news = input("news", PRIORITY.info, { notificationTopic: "update", data: {} });
    q.present(q.push({ ...news, occurrence: "one" }).seq);
    c.add(1000);
    const replacement = q.push({ ...news, occurrence: "two" });
    c.add(10_000);
    expect(q.prune()).toEqual([]);
    q.present(replacement.seq);
    expect(q.nextExpiry()).toBe(c.now() + 5000);
    q.present(null);
    q.remove("news");
    expect(q.get("news")).toBeUndefined();
    expect(q.ending("news")).toBeUndefined();
  });
});
