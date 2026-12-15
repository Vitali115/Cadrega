import { describe, expect, it } from "vitest";
import type { UsageLimits } from "@cadrega/contracts";
import { bindingWindow, headroomOf, isUltra, leftPercent, planLabel } from "@cadrega/contracts";
import {
  afterRead,
  applyUpdate,
  claudeLimits,
  claudeUpdate,
  codexLimits,
  codexUpdate,
  codexWindows,
  grokLimits,
  grokPlan,
  settle,
} from "./usage";

// The shape `account/rateLimits/read` answered on 2026-09-28 (codex-cli 0.156.0), a Pro Lite account.
const proLite = {
  rateLimits: {
    limitId: "codex",
    primary: { usedPercent: 17, windowDurationMins: 10080, resetsAt: 1791128355 },
    secondary: null,
    credits: { hasCredits: true, unlimited: false, balance: "499.8542690000" },
    planType: "prolite",
  },
  rateLimitsByLimitId: {
    codex: {
      limitId: "codex",
      primary: { usedPercent: 17, windowDurationMins: 10080, resetsAt: 1791128355 },
      secondary: null,
      credits: { hasCredits: true, unlimited: false, balance: "499.8542690000" },
      planType: "prolite",
    },
    base_model_inference: {
      limitId: "base_model_inference",
      primary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: 1791204901 },
      planType: "prolite",
    },
  },
  rateLimitResetCredits: { availableCount: 0, credits: [] },
};

describe("Codex", () => {
  it("reads the main allowance by duration, not by position", () => {
    const limits = codexLimits(proLite, 1);
    expect(limits.windows).toEqual([
      { id: "primary", kind: "weekly", usedPercent: 17, windowMinutes: 10080, resetsAt: 1791128355000 },
    ]);
    expect(limits.plan).toBe("prolite");
    expect(limits.credits).toEqual({ balance: 499.854269 });
    expect(limits.resetCredits).toBeUndefined();
    expect(limits.unavailable).toBeUndefined();
  });
  it("gives a Plus account its five hours and its week", () => {
    const windows = codexWindows({
      planType: "plus",
      primary: { usedPercent: 64, windowDurationMins: 300, resetsAt: 1790619808 },
      secondary: { usedPercent: 41, windowDurationMins: 10080, resetsAt: 1791161124 },
    });
    expect(windows.map((w) => [w.id, w.kind, w.usedPercent])).toEqual([
      ["primary", "session", 64],
      ["secondary", "weekly", 41],
    ]);
  });
  it("falls back to the plan when a duration is missing: Free and Go have a month", () => {
    expect(codexWindows({ planType: "free", primary: { usedPercent: 5 } })[0]!.kind).toBe("monthly");
    expect(codexWindows({ planType: "plus", primary: { usedPercent: 5 } })[0]!.kind).toBe("session");
  });
  it("keeps model quotas (Spark) out of the account's rows", () => {
    expect(codexWindows({ limitId: "codex_bengalfox", primary: { usedPercent: 90, windowDurationMins: 300 } })).toEqual([]);
    expect(codexUpdate({ limitId: "codex_bengalfox", primary: { usedPercent: 90 } })).toBeUndefined();
  });
  it("reads the rollouts' snake_case copy the same way", () => {
    expect(codexWindows({ limit_id: "codex", primary: { used_percent: 17, window_minutes: 10080, resets_at: 1791128355 } })).toEqual([
      { id: "primary", kind: "weekly", usedPercent: 17, windowMinutes: 10080, resetsAt: 1791128355000 },
    ]);
  });
  it("says so when an account has no windows at all", () => {
    expect(codexLimits({ rateLimits: { limitId: "codex", primary: null, secondary: null } }).unavailable?.reason).toBe("unsupported");
  });
});

describe("Claude", () => {
  it("maps get_usage, per-model weeklies apart", () => {
    const limits = claudeLimits(
      {
        subscription_type: "max",
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: 38, resets_at: "2026-09-28T17:34:00Z" },
          seven_day: { utilization: 61, resets_at: "2026-10-01T19:20:00Z" },
          model_scoped: [{ display_name: "Fable", utilization: 22, resets_at: "2026-10-01T19:20:00Z" }],
        },
      },
      1,
    );
    expect(limits.plan).toBe("max");
    expect(limits.windows.map((w) => [w.id, w.kind, w.usedPercent, w.model])).toEqual([
      ["five_hour", "session", 38, undefined],
      ["seven_day", "weekly", 61, undefined],
      ["model:fable", "weekly", 22, "Fable"],
    ]);
  });
  it("marks API-key sign-ins as without limits", () => {
    expect(claudeLimits({ rate_limits_available: false, rate_limits: null }).unavailable?.reason).toBe("unsupported");
  });
  // The Max profile answered this on 2026-10-31 (bundled CLI 2.1.311): subscription, no rows.
  it("treats available limits without values as a failed read, not as an account without limits", () => {
    const limits = claudeLimits({ subscription_type: "max", rate_limits_available: true, rate_limits: null });
    expect(limits.unavailable?.reason).toBe("failed");
    expect(limits.plan).toBe("max");
  });
  it("draws no session window when a verified Ultra account reports none", () => {
    const limits = claudeLimits({
      subscription_type: "max",
      rate_limits_available: true,
      rate_limits: { five_hour: null, seven_day: { utilization: 32, resets_at: "2026-11-02T09:00:00Z" } },
    });
    expect(limits.windows.map((w) => w.id)).toEqual(["seven_day"]);
    expect(limits.unavailable).toBeUndefined();
  });
  // A Fable turn of an Ultra account on 2026-10-31 (CLI 2.1.311): no `utilization` of its own,
  // and the read before it said 2 %, 33 % and 0 %, resetting at 15:00:00.937 and 09:00:00.293.
  const liveEvent = {
    status: "allowed",
    resetsAt: 1793458800,
    rateLimitType: "five_hour",
    overageStatus: "rejected",
    isUsingOverage: false,
    unifiedWindows: {
      five_hour: { utilization: 0.01, resetsAt: 1793458800, status: "allowed" },
      seven_day: { utilization: 0.32, resetsAt: 1793610000, status: "allowed" },
      seven_day_overage_included: { utilization: 0.07, resetsAt: 1793610000, status: "allowed" },
    },
  };
  const liveRead = claudeLimits({
    subscription_type: "max",
    rate_limits_available: true,
    rate_limits: {
      five_hour: { utilization: 2, resets_at: "2026-10-31T15:00:00.937395+00:00" },
      seven_day: { utilization: 33, resets_at: "2026-11-02T09:00:00.293615+00:00" },
      model_scoped: [{ display_name: "Fable", utilization: 0, resets_at: "2026-11-02T09:00:00+00:00" }],
    },
  });
  it("reads every window from unifiedWindows", () => {
    expect(claudeUpdate(liveEvent)).toEqual({
      windows: [
        { id: "five_hour", kind: "session", usedPercent: 1, windowMinutes: 300, resetsAt: 1793458800000 },
        { id: "seven_day", kind: "weekly", usedPercent: 32, windowMinutes: 10080, resetsAt: 1793610000000 },
        { id: "model:*", kind: "weekly", usedPercent: 7, windowMinutes: 10080, resetsAt: 1793610000000 },
      ],
    });
  });
  it("gives a read and an event the same reset, to the second", () => {
    expect(liveRead.windows.map((w) => w.resetsAt)).toEqual([1793458800000, 1793610000000, 1793610000000]);
    expect(claudeLimits({ rate_limits_available: true, rate_limits: { seven_day: { utilization: 1, resets_at: null } } }).windows[0]).not.toHaveProperty("resetsAt");
  });
  it("does not walk back the read's rounding, and still moves forward and refills", () => {
    const merged = applyUpdate(liveRead, claudeUpdate(liveEvent)!, "live")!;
    expect(merged.windows.map((w) => [w.id, w.usedPercent])).toEqual([["five_hour", 2], ["seven_day", 33], ["model:fable", 7]]);
    const same = claudeUpdate({ unifiedWindows: { five_hour: liveEvent.unifiedWindows.five_hour, seven_day: liveEvent.unifiedWindows.seven_day } })!;
    expect(applyUpdate(liveRead, same, "live")).toBe(liveRead);
    const on = claudeUpdate({ unifiedWindows: { seven_day: { utilization: 0.34, resetsAt: 1793610000 } } })!;
    expect(applyUpdate(liveRead, on, "live")!.windows.find((w) => w.id === "seven_day")?.usedPercent).toBe(34);
    // More than a point down at the same reset is not rounding: it goes through.
    const refilled = claudeUpdate({ unifiedWindows: { seven_day: { utilization: 0, resetsAt: 1793610000 } } })!;
    expect(applyUpdate(liveRead, refilled, "live")!.windows.find((w) => w.id === "seven_day")?.usedPercent).toBe(0);
  });
  it("keeps the per-model event alongside the general windows", () => {
    const event = claudeUpdate({
      rateLimitType: "seven_day_overage_included",
      utilization: 0.4,
      unifiedWindows: { seven_day: { utilization: 0.32 } },
    })!;
    expect(event.windows.map((w) => [w.id, w.usedPercent])).toEqual([["model:*", 40], ["seven_day", 32]]);
  });
  it("does not bring back the session window a verified Ultra read left out", () => {
    const read: UsageLimits = { checkedAt: 1, source: "probe", plan: "Claude Ultra", windows: [{ id: "seven_day", kind: "weekly", usedPercent: 30 }] };
    const event = claudeUpdate({ unifiedWindows: { five_hour: { utilization: 0 }, seven_day: { utilization: 0.31 } } })!;
    expect(applyUpdate(read, event, "live")!.windows.map((w) => [w.id, w.usedPercent])).toEqual([["seven_day", 31]]);
    // Temporary limit: the read has it, and the event moves it.
    const temporary: UsageLimits = { ...read, windows: [...read.windows, { id: "five_hour", kind: "session", usedPercent: 0 }] };
    expect(applyUpdate(temporary, claudeUpdate({ unifiedWindows: { five_hour: { utilization: 0.2 } } })!, "live")!.windows.find((w) => w.id === "five_hour")?.usedPercent).toBe(20);
    // Other plans take a session window from an event, as before.
    expect(applyUpdate({ ...read, plan: "Claude Max" }, event, "live")!.windows.map((w) => w.id)).toContain("five_hour");
  });
  it("turns a 0–1 rate_limit_event into the same row", () => {
    expect(claudeUpdate({ rateLimitType: "five_hour", utilization: 0.5, resetsAt: 1790606399 })).toEqual({
      windows: [{ id: "five_hour", kind: "session", usedPercent: 50, windowMinutes: 300, resetsAt: 1790606399000 }],
    });
    expect(claudeUpdate({ rateLimitType: "overage", utilization: 1 })).toBeUndefined();
  });
  it("lands a per-model event on the window a read named, and drops it otherwise", () => {
    const read = claudeLimits({
      rate_limits_available: true,
      rate_limits: { model_scoped: [{ display_name: "Fable", utilization: 10, resets_at: null }] },
    });
    const event = claudeUpdate({ rateLimitType: "seven_day_overage_included", utilization: 0.3 })!;
    expect(applyUpdate(read, event, "live")!.windows).toEqual([
      { id: "model:fable", kind: "weekly", usedPercent: 30, windowMinutes: 10080, model: "Fable" },
    ]);
    const nothing: UsageLimits = { checkedAt: 1, source: "probe", windows: [] };
    expect(applyUpdate(nothing, event, "live")).toBe(nothing);
  });
});

describe("plans", () => {
  it("names a plan the same way whichever source reports it", () => {
    expect(["Claude Ultra", "Claude Max", "max", "Claude Pro", "Claude Team"].map(planLabel)).toEqual(["Ultra", "Max", "Max", "Pro", "Team"]);
    expect(["free", "go", "plus", "pro", "prolite", "promax", "team", "business"].map(planLabel)).toEqual(["Free", "Go", "Plus", "Pro", "Pro 5x", "Pro Max", "Team", "Business"]);
    expect(["self_serve_business_prolite", "ent26", "edu_plus", "unknown"].map(planLabel)).toEqual(["Business", "Enterprise", "Edu Plus", ""]);
    expect([undefined, null, "", "  "].map(planLabel)).toEqual(["", "", "", ""]);
    expect(planLabel("some_new_plan")).toBe("Some New Plan");
  });
  it("recognises Ultra only by its name: the type alone says max", () => {
    expect(isUltra("Claude Ultra")).toBe(true);
    expect(isUltra("max")).toBe(false);
    expect(isUltra(undefined)).toBe(false);
  });
});

describe("Grok", () => {
  it("reads the weekly credits", () => {
    const limits = grokLimits({ config: { creditUsagePercent: 18, currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end: "2026-10-04T16:20:00Z" } } });
    expect(limits.windows).toEqual([
      { id: "credits", kind: "weekly", usedPercent: 18, windowMinutes: 10080, resetsAt: Date.parse("2026-10-04T16:20:00Z") },
    ]);
    expect(grokLimits({}).unavailable?.reason).toBe("unsupported");
  });
  it("names the tier from the settings the CLI caches", () => {
    expect(grokPlan(JSON.stringify({ payload: JSON.stringify({ settings: { subscription_tier: null, subscription_tier_display: "Free" } }), signature: "x" }))).toBe("Free");
    expect(grokPlan(JSON.stringify({ payload: { settings: { subscription_tier_display: "SuperGrok" } } }))).toBe("SuperGrok");
    expect(grokPlan("")).toBeUndefined();
    expect(grokPlan(JSON.stringify({ payload: "not json" }))).toBeUndefined();
  });
});

describe("merging", () => {
  const read: UsageLimits = {
    checkedAt: 1,
    source: "probe",
    plan: "plus",
    windows: [
      { id: "primary", kind: "session", usedPercent: 10, windowMinutes: 300, resetsAt: 5_000 },
      { id: "secondary", kind: "weekly", usedPercent: 20, windowMinutes: 10080, resetsAt: 9_000 },
    ],
  };
  it("upserts by id and keeps what the update omits", () => {
    const next = applyUpdate(read, { windows: [{ id: "primary", kind: "session", usedPercent: 12 }] }, "live", 2)!;
    expect(next.source).toBe("live");
    expect(next.windows[0]).toEqual({ id: "primary", kind: "session", usedPercent: 12, windowMinutes: 300, resetsAt: 5_000 });
    expect(next.windows[1]).toBe(read.windows[1]);
    expect(next.plan).toBe("plus");
  });
  it("returns the same object when nothing moved", () => {
    expect(applyUpdate(read, { windows: [{ ...read.windows[0]! }] }, "live")).toBe(read);
  });
  it("never gives windows to an account that has none by nature", () => {
    const none: UsageLimits = { checkedAt: 1, source: "probe", windows: [], unavailable: { reason: "unsupported" } };
    expect(applyUpdate(none, { windows: [{ id: "primary", kind: "session", usedPercent: 1 }] }, "live")).toBe(none);
  });
  it("keeps the last good windows when a read fails, marked stale", () => {
    const failed: UsageLimits = { checkedAt: 2, source: "probe", windows: [], unavailable: { reason: "failed" } };
    expect(afterRead(read, failed)).toEqual({ ...read, stale: true });
    const signedOut: UsageLimits = { checkedAt: 2, source: "probe", windows: [], unavailable: { reason: "signedOut" } };
    expect(afterRead(read, signedOut)).toBe(signedOut);
  });
  it("refills a window whose reset passed, without guessing the next one", () => {
    const settled = settle(read, 6_000)!;
    expect(settled.windows[0]).toEqual({ id: "primary", kind: "session", usedPercent: 0, windowMinutes: 300 });
    expect(settled.windows[1]).toBe(read.windows[1]);
    expect(settle(read, 1_000)).toBe(read);
  });
});

describe("headroom", () => {
  it("binds on the window with the least left; a per-model one only with that model", () => {
    const limits: UsageLimits = {
      checkedAt: 1,
      source: "probe",
      windows: [
        { id: "five_hour", kind: "session", usedPercent: 38 },
        { id: "seven_day", kind: "weekly", usedPercent: 61 },
        { id: "model:fable", kind: "weekly", usedPercent: 90, model: "Fable" },
      ],
    };
    expect(bindingWindow(limits)!.id).toBe("seven_day");
    expect(bindingWindow(limits, "claude-fable-5-1")!.id).toBe("model:fable");
    expect(leftPercent(bindingWindow(limits)!)).toBe(39);
    expect([100, 26, 25, 10, 0].map(headroomOf)).toEqual(["ok", "ok", "low", "critical", "exhausted"]);
  });
});
