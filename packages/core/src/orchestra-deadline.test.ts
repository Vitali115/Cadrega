import { expect, it } from "vitest";
import { admitDeadline, deadlineCallback, effectiveLimit, planDeadline, planDeadlineChanges, type DeadlineState } from "./orchestra-deadline";

const origin = 100;
const now = origin + 17.5 * 60_000;
const live = Object.freeze({ state: "live", origin, minutes: 20 } as const);

it("refuses past or equal absolute deadlines without mutating an existing timer", () => {
  expect(planDeadline({ minutes: 10 }, live, now)).toEqual({
    ok: false, code: "deadline_in_past", elapsed: now - origin, currentDeadline: origin + 20 * 60_000,
    suggestion: expect.stringMatching(/add_minutes.*stop/),
  });
  expect(planDeadline({ minutes: 10 }, live, origin + 600_000)).toMatchObject({ code: "deadline_in_past" });
  expect(planDeadline({ minutes: 600 }, live, now)).toMatchObject({
    ok: true, effective_deadline: origin + 36_000_000, default_minutes: 600, applies_to: "current_and_default",
  });
  for (const invalid of [-1, 0.1, 601, Infinity, NaN]) {
    for (const change of [{ minutes: invalid }, { add_minutes: invalid }])
      expect(planDeadline(change, live, now)).toMatchObject({ code: "invalid_minutes" });
  }
  expect(planDeadline({ add_minutes: 0 }, live, now)).toMatchObject({ code: "invalid_minutes" });
  expect(planDeadline({ minutes: 0, add_minutes: 1 }, live, now)).toMatchObject({ code: "exclusive_minutes" });
  expect(planDeadline({ minutes: 1 }, live, now, 0)).toMatchObject({ code: "invalid_clock" });
});

it("guarantees residual time from now without rounding or shortening, including held and resumed turns", () => {
  for (const state of ["live", "held", "resume", "queued"] as const) {
    const before = { ...live, state };
    const plan = planDeadline({ add_minutes: 10 }, before, now);
    expect(plan).toMatchObject({ ok: true, unchanged: false, default_minutes: 20, remaining_seconds: 600,
      effective_deadline: origin + 27.5 * 60_000, applies_to: "current_turn",
      patch: { turnLimit: { origin, deadlineAt: origin + 27.5 * 60_000, revision: 1 } } });
    if (!plan.ok) throw new Error(plan.code);
    const after = Object.freeze({ ...before, ...plan.patch });
    expect(planDeadline({ add_minutes: 5 }, after, now)).toMatchObject({ unchanged: true, remaining_seconds: 600 });
    expect(planDeadline({ add_minutes: 11 }, after, now)).toMatchObject({ patch: { turnLimit: { revision: 2 } } });
    expect(planDeadline({ minutes: 0 }, after, now)).toMatchObject({
      patch: { minutes: undefined, turnLimit: undefined }, effective_deadline: null,
    });
    expect(effectiveLimit({ ...after, origin: now })?.deadlineAt).toBe(now + 20 * 60_000);
    expect(effectiveLimit(after)).toEqual(plan.patch.turnLimit);
  }
  expect(planDeadline({ add_minutes: 1 }, live, now)).toMatchObject({ unchanged: true });
  expect(planDeadline({ add_minutes: 600 }, live, now)).toMatchObject({
    code: "limit_exceeded", suggestion: expect.stringContaining("minutes:0"),
  });
  expect(planDeadline({ add_minutes: 600 }, { origin: 0, state: "live" }, 0, 7)).toMatchObject({
    effective_deadline: 4200, default_minutes: null, applies_to: "current_turn",
  });
});

it("queues one override from first admission, preserving a larger default, and refuses closed turns", () => {
  for (const state of ["blocked", "queued"] as const) {
    const before: DeadlineState = { state, minutes: 8 };
    const result = planDeadline({ add_minutes: 10 }, before, now);
    expect(result).toMatchObject({ applies_to: "next_turn", remaining_seconds: 600, effective_deadline: null, default_minutes: 8 });
    if (!result.ok) throw new Error(result.code);
    expect(admitDeadline(result.patch, now + 5_000)).toMatchObject({
      turnLimit: { origin: now + 5_000, deadlineAt: now + 605_000 }, nextMinutes: undefined,
    });
    expect(planDeadline({ add_minutes: 2 }, before, now)).toMatchObject({ unchanged: true, remaining_seconds: 480 });
    expect(planDeadline({ minutes: 5 }, before, now)).toMatchObject({ default_minutes: 5, applies_to: "default" });
  }
  expect(planDeadline({ add_minutes: 1 }, { state: "closed" }, now)).toMatchObject({ code: "no_open_turn" });
});

it("preflights all unique targets again on transition from blocked to running, exposing no partial patch", () => {
  const change = { of: ["a", "s:b", "a"], minutes: 10 };
  const a = { id: "a", state: "blocked" as const };
  expect(planDeadlineChanges({ add_minutes: 1 }, [a], now)).toMatchObject({ code: "missing_of" });
  const result = planDeadlineChanges(change, [a, { ...a, id: "b" }, a], now);
  expect(result.ok && result.changes.size).toBe(2);
  const updated = planDeadlineChanges(change, [a, { id: "b", ...live }], now);
  expect(updated).toMatchObject({ ok: false, id: "b", code: "deadline_in_past" });
  expect(updated).not.toHaveProperty("changes");
});

it("fences stale timer callbacks, re-arms early callbacks and recognizes real expiry after restart", () => {
  const expected = { runId: "r", turnId: "t", origin, deadlineAt: now, revision: 3 };
  for (const change of [{ runId: "x" }, { turnId: "x" }, { origin: 2 }, { deadlineAt: now + 1 }, { revision: 4 }])
    expect(deadlineCallback(expected, { ...expected, ...change }, now).action).toBe("ignore");
  expect(deadlineCallback(expected, undefined, now).action).toBe("ignore");
  expect(deadlineCallback(expected, expected, now - 7)).toEqual({ action: "rearm", delayMs: 7 });
  expect(deadlineCallback(expected, expected, now + 800).action).toBe("expire");
});
