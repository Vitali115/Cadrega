import { describe, expect, it, vi } from "vitest";
import { named } from "../notch/review-source";
import { DISMISS } from "./parts";
import { IslandQueue } from "./queue";
import { actionFace, PRIORITY, type ActivityAction, type ActivityInput } from "./types";

const render = { expanded: () => null };
/** The island's real `makeCtx` (Island.tsx), read by the AST as the review reads it. */
const ctxFor = (q: IslandQueue, dispatch = vi.fn()) =>
  named("apps/renderer/src/island/Island.tsx", "makeCtx", { queue: q, reduced: false, onAction: undefined, dispatch, actionFace, DISMISS });
const notice = (id: string, actions: ActivityAction[], patch: Partial<ActivityInput> = {}): ActivityInput => ({
  id,
  kind: "notice",
  priority: PRIORITY.info,
  label: id,
  data: {},
  render,
  actions,
  persistent: true,
  dismissible: true,
  ...patch,
});

describe("a press acts on what was drawn", () => {
  it("runs the action as drawn while it still shows the same", () => {
    const q = new IslandQueue();
    const run = vi.fn();
    q.push(notice("n", [{ id: "go", label: "Concedi altri $15", key: "budget:15", run }]));
    const ctx = ctxFor(q)(q.get("n")!, "expanded");
    ctx.act("go");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("does nothing when the action changed since it was drawn (another amount, other words)", () => {
    const q = new IslandQueue();
    const old = vi.fn();
    const now = vi.fn();
    q.push(notice("n", [{ id: "go", label: "Concedi altri $15", key: "budget:15", run: old }]));
    const ctx = ctxFor(q)(q.get("n")!, "expanded");
    q.update("n", { actions: [{ id: "go", label: "Concedi altri $100", key: "budget:100", run: now }] });
    ctx.act("go");
    expect(old).not.toHaveBeenCalled();
    expect(now).not.toHaveBeenCalled();
  });

  it("does nothing for another occurrence of the same id, nor for one gone", () => {
    const q = new IslandQueue();
    const run = vi.fn();
    const action = { id: "go", label: "Apri", run };
    q.push(notice("n", [action]));
    const ctx = ctxFor(q)(q.get("n")!, "expanded");
    q.remove("n");
    ctx.act("go");
    q.push(notice("n", [action]));
    ctx.act("go");
    ctx.dismiss();
    expect(run).not.toHaveBeenCalled();
    expect(q.get("n")).toBeTruthy();
  });

  it("an action that dismisses is the person closing it; the × too", () => {
    const q = new IslandQueue();
    q.push(notice("a", [{ id: "ok", label: "Ok", dismisses: true }]));
    q.push(notice("b", []));
    const make = ctxFor(q);
    make(q.get("a")!, "expanded").act("ok");
    make(q.get("b")!, "expanded").dismiss();
    expect([q.ending("a"), q.ending("b")]).toEqual(["closed", "closed"]);
  });
});

describe("how an activity ended", () => {
  it("closed by the person, expired by its time, nothing when replaced or removed by its owner", () => {
    let t = 0;
    const q = new IslandQueue({ now: () => t });
    q.push(notice("x", [], { persistent: false, ttlMs: 10 }));
    q.push(notice("g1", [], { group: "g" }));
    q.push(notice("g2", [], { group: "g" }));
    q.push(notice("r", []));
    q.remove("r");
    t = 20;
    q.prune();
    expect([q.ending("x"), q.ending("g1"), q.ending("r")]).toEqual(["expired", undefined, undefined]);
    q.push(notice("x", []));
    expect(q.ending("x")).toBeUndefined();
  });
});
