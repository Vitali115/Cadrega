import { describe, expect, it } from "vitest";
import { LiveQuestions, type LiveKey } from "./orchestra-questions";

const key = (requestId = "q1", childRunId = "run-1", childId = "child"): LiveKey => ({ childId, childRunId, requestId });
const ask = (live: LiveQuestions, k: LiveKey = key(), kind: "question" | "permission" = "question") =>
  live.ask({ ...k, parentId: "parent", kind });

describe("live questions", () => {
  it("keeps one record per (child, run, request): asking again is the same", () => {
    const live = new LiveQuestions(() => 1);
    expect(ask(live).fresh).toBe(true);
    expect(ask(live).fresh).toBe(false);
    expect(live.ofChat("child")).toHaveLength(1);
    expect(live.get(key())?.state).toBe("pending");
  });

  it("marks told only once the provider confirmed, never during the await", async () => {
    const live = new LiveQuestions();
    ask(live);
    const attempt = live.begin(key())!;
    // In flight: sending, not acknowledged, and no second forward.
    expect(live.get(key())?.state).toBe("sending");
    expect(live.begin(key())).toBeUndefined();
    let confirm!: (v: boolean) => void;
    const steer = new Promise<boolean>((r) => (confirm = r));
    const sent = (async () => {
      expect(attempt.current()).toBe(true);
      const ok = await steer;
      return live.settle(attempt, ok ? "confirmed" : "refused");
    })();
    expect(live.get(key())?.state).toBe("sending");
    confirm(true);
    expect(await sent).toBe("acknowledged");
    expect(live.get(key())).toMatchObject({ state: "acknowledged", via: "forward" });
    // Delivered: no new forward, no new wake.
    expect(live.begin(key())).toBeUndefined();
  });

  it("goes back to pending when the provider refuses, to be tried at the next change", () => {
    const live = new LiveQuestions();
    ask(live);
    const attempt = live.begin(key())!;
    expect(live.settle(attempt, "refused")).toBe("pending");
    expect(live.get(key())?.state).toBe("pending");
    expect(live.changed("parent").map((q) => q.requestId)).toEqual(["q1"]);
  });

  it("retries at the release when the turn ended during the await, even past the first check", () => {
    const live = new LiveQuestions();
    ask(live);
    const attempt = live.begin(key())!;
    // The turn-end check runs while the attempt is in flight: nothing pending to try yet.
    expect(live.changed("parent")).toEqual([]);
    expect(live.settle(attempt, "failed")).toBe("retry");
    expect(live.get(key())?.state).toBe("pending");
  });

  it("stops an attempt the person's answer or a close overtook, right before steer or openTurn", () => {
    const live = new LiveQuestions();
    ask(live);
    live.wakeFor(key(), "wake-q1");
    const attempt = live.begin(key())!;
    const closed = live.close("child", "q1", "human");
    expect(closed.cancelWakes).toEqual(["wake-q1"]);
    expect(closed.delivered).toBe(false);
    // The host's guard, checked right before run.steer / openTurn.
    expect(attempt.current()).toBe(false);
    expect(attempt.signal.aborted).toBe(true);
    // A confirmation that comes after changes nothing.
    expect(live.settle(attempt, "confirmed")).toBe("stale");
    expect(live.get(key())).toMatchObject({ state: "closed", closed: "human" });
  });

  it("cancels only the wake made for the question closed", () => {
    const live = new LiveQuestions();
    ask(live, key("q1"));
    ask(live, key("q2"));
    live.wakeFor(key("q1"), "wake-1");
    live.wakeFor(key("q2"), "wake-2");
    expect(live.close("child", "q1", "answered").cancelWakes).toEqual(["wake-1"]);
    expect(live.get(key("q2"))).toMatchObject({ state: "pending", wake: "wake-2" });
  });

  it("takes a question a wait returned as delivered, and shuts the forward in flight out", () => {
    const live = new LiveQuestions();
    ask(live);
    const attempt = live.begin(key())!;
    expect(live.delivered(key(), "wait")).toBe(true);
    expect(attempt.current()).toBe(false);
    expect(live.settle(attempt, "confirmed")).toBe("stale");
    expect(live.get(key())).toMatchObject({ state: "acknowledged", via: "wait" });
    expect(live.delivered(key(), "wait")).toBe(false);
  });

  it("closes a delivered question without a new wake, and refuses a stale answer to it", () => {
    const live = new LiveQuestions();
    ask(live);
    const attempt = live.begin(key())!;
    live.settle(attempt, "confirmed");
    const closed = live.close("child", "q1", "human");
    expect(closed).toMatchObject({ delivered: true, cancelWakes: [] });
    expect(live.target("child", "q1")).toMatchObject({ ok: false, code: "closed" });
    expect(live.target("child")).toMatchObject({ ok: false, code: "no_question" });
  });

  it("needs request_id when a chat asks two questions, not when it asks one", () => {
    let now = 0;
    const timed = new LiveQuestions(() => ++now);
    timed.ask({ ...key("q1"), parentId: "parent", kind: "question" });
    expect(timed.target("child")).toMatchObject({ ok: true, question: { requestId: "q1" } });
    timed.ask({ ...key("q2"), parentId: "parent", kind: "question" });
    expect(timed.target("child")).toMatchObject({ ok: false, code: "ambiguous", open: ["q1", "q2"] });
    expect(timed.target("child", "q2")).toMatchObject({ ok: true, question: { requestId: "q2" } });
    expect(timed.target("child", "nope")).toMatchObject({ ok: false, code: "no_question" });
  });

  it("never forwards nor lets an agent answer a permission", () => {
    const live = new LiveQuestions();
    ask(live, key("perm"), "permission");
    expect(live.begin(key("perm"))).toBeUndefined();
    expect(live.delivered(key("perm"))).toBe(false);
    expect(live.target("child")).toMatchObject({ ok: false, code: "permission" });
    expect(live.target("child", "perm")).toMatchObject({ ok: false, code: "permission" });
    // Its row still shows it.
    expect(live.ofParent("parent").map((q) => q.kind)).toEqual(["permission"]);
    expect(live.changed("parent")).toEqual([]);
  });

  it("closes an older run's questions when the chat asks in a newer run, their wakes given back", () => {
    const live = new LiveQuestions();
    ask(live, key("q1", "run-1"));
    live.wakeFor(key("q1", "run-1"), "w1");
    const newer = ask(live, key("q2", "run-2"));
    expect(newer.cancelWakes).toEqual(["w1"]);
    expect(live.get(key("q1", "run-1"))).toMatchObject({ state: "closed", closed: "replaced" });
    expect(live.target("child")).toMatchObject({ ok: true, question: { requestId: "q2" } });
  });

  it("restores after a restart only what is still open there, never a permission gone, never twice delivered", () => {
    const live = new LiveQuestions();
    const kept = [
      { ...key("q1"), parentId: "parent", kind: "question" as const },
      { ...key("q2"), parentId: "parent", kind: "question" as const, delivered: true },
      { ...key("p-gone"), parentId: "parent", kind: "permission" as const },
      { ...key("q-gone"), parentId: "parent", kind: "question" as const },
    ];
    const open = new Set(["q1", "q2"]);
    const restored = live.restore(kept, (k) => open.has(k.requestId));
    expect(restored.map((q) => [q.requestId, q.state])).toEqual([
      ["q1", "pending"],
      ["q2", "acknowledged"],
    ]);
    expect(live.get(key("p-gone"))).toBeUndefined();
    expect(live.begin(key("q2"))).toBeUndefined();
    expect(live.begin(key("q1"))).toBeDefined();
  });

  it("closes a chat's questions with it, and forgets old closed records", () => {
    const live = new LiveQuestions();
    for (let i = 0; i < 12; i++) ask(live, key(`q${i}`));
    live.wakeFor(key("q3"), "w3");
    expect(live.closeChat("child", "dropped")).toEqual(["w3"]);
    expect(live.ofParent("parent")).toEqual([]);
    live.prune(4);
    expect(live.ofChat("child")).toHaveLength(4);
  });
});
