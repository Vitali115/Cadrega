import { describe, expect, it } from "vitest";
import {
  claudeFailure,
  claudeTextReset,
  codexFailure,
  codexTextReset,
  mergeCodexLimits,
  nextLocalTime,
} from "./failure";
import type { CodexRateLimitSnapshot } from "./usage";

// 2026-10-24 22:42:40 Europe/Rome (UTC+2): the Grok/Bot turn's failure.
const failedAt = Date.UTC(2026, 9, 24, 20, 42, 40);
// Its five-hour window, from the transcript's quotaLimits: 2026-10-25 01:20 Rome.
const resetsAt = 1792884000;
const text = "You've hit your session limit · resets 1:20am (Europe/Rome)";
const result = {
  type: "result",
  subtype: "success",
  is_error: true,
  api_error_status: 429,
  terminal_reason: "api_error",
  result: text,
};

describe("Claude", () => {
  it("does not take a plain 429 for a quota stop because of a window that has refilled", () => {
    const failure = claudeFailure(
      { ...result, result: "Too many requests" },
      { assistantError: "rate_limit", limits: [{ status: "rejected", resetsAt, rateLimitType: "five_hour", overageStatus: "rejected", isUsingOverage: false }] },
      (resetsAt + 3600) * 1000,
    );
    expect(failure.class).toBe("rate_limit");
    expect(failure.retryable).toBe(true);
  });
  it.each(["Fable limit", "Opus limit", "Sonnet limit", "usage credit limit", "weekly limit", "session limit"])(
    "recognises the CLI's wording for the %s without an event",
    (limit) => {
      const failure = claudeFailure({ type: "result", is_error: true, result: `You've hit your ${limit} · resets 1:20am (Europe/Rome)` }, { limits: [] }, failedAt);
      expect(failure.class).toBe("usage_limit");
    },
  );
  it("classifies the quota stop from the rejected window, with its reset", () => {
    expect(
      claudeFailure(
        result,
        {
          assistantError: "rate_limit",
          synthetic: true,
          limits: [
            { status: "rejected", resetsAt, rateLimitType: "five_hour", overageStatus: "rejected", isUsingOverage: false },
            { status: "allowed", resetsAt: resetsAt + 86400, rateLimitType: "seven_day" },
          ],
        },
        failedAt,
      ),
    ).toEqual({
      class: "usage_limit",
      message: text,
      code: "rate_limit",
      resetAt: resetsAt * 1000,
      windows: ["five_hour"],
      evidence: "structured",
      retryable: false,
    });
  });
  it("waits for every exhausted window", () => {
    const failure = claudeFailure(
      result,
      {
        limits: [
          { status: "rejected", resetsAt, rateLimitType: "five_hour" },
          { status: "rejected", resetsAt: resetsAt + 3 * 86400, rateLimitType: "seven_day" },
        ],
      },
      failedAt,
    );
    expect(failure.resetAt).toBe((resetsAt + 3 * 86400) * 1000);
    expect(failure.windows).toEqual(["five_hour", "seven_day"]);
  });
  it("reads the reset from the synthetic message when no window event reached the turn", () => {
    const failure = claudeFailure(result, { assistantError: "rate_limit", synthetic: true, limits: [] }, failedAt);
    expect(failure).toMatchObject({ class: "usage_limit", resetAt: resetsAt * 1000, evidence: "text" });
  });
  it("does not call a covered or warned window a stop", () => {
    const covered = claudeFailure(
      { ...result, result: "API Error: 429 Too Many Requests" },
      { limits: [{ status: "rejected", resetsAt, overageStatus: "allowed" }] },
      failedAt,
    );
    expect(covered).toMatchObject({ class: "rate_limit", retryable: true });
    expect(covered.resetAt).toBeUndefined();
    const warned = claudeFailure(
      { ...result, result: "API Error: 429" },
      { limits: [{ status: "allowed_warning", resetsAt }] },
      failedAt,
    );
    expect(warned.class).toBe("rate_limit");
  });
  it("tells the context window, authentication and other errors apart", () => {
    expect(
      claudeFailure({ ...result, api_error_status: null, terminal_reason: "prompt_too_long", result: "Prompt is too long" }, { limits: [] }, failedAt).class,
    ).toBe("context_limit");
    expect(
      claudeFailure({ ...result, api_error_status: 401, result: "Invalid API key" }, { assistantError: "authentication_failed", limits: [] }, failedAt),
    ).toMatchObject({ class: "auth", code: "authentication_failed", retryable: false });
    expect(
      claudeFailure({ subtype: "error_during_execution", is_error: true, errors: ["boom"] }, { limits: [] }, failedAt),
    ).toEqual({ class: "provider", message: "boom", evidence: "structured", retryable: false });
    expect(
      claudeFailure({ ...result, api_error_status: 529, result: "Overloaded" }, { assistantError: "overloaded", limits: [] }, failedAt),
    ).toMatchObject({ class: "rate_limit", retryable: true });
  });
  it("ignores reset times that are past or absurd", () => {
    const failure = claudeFailure(
      result,
      { limits: [{ status: "rejected", resetsAt: failedAt / 1000 - 3600, rateLimitType: "five_hour" }] },
      failedAt,
    );
    // The window's time is unusable; the text still names the next 1:20am.
    expect(failure).toMatchObject({ class: "usage_limit", resetAt: resetsAt * 1000, evidence: "text" });
  });
  it("finds the next wall-clock reset across the date line and a DST change", () => {
    expect(claudeTextReset(text, failedAt)).toBe(resetsAt * 1000);
    // 2026-10-25 08:19 Rome (UTC+1 after the change): "resets 10:10am" is 09:10 UTC the same day.
    expect(
      claudeTextReset("You've hit your session limit · resets 10:10am (Europe/Rome)", Date.UTC(2026, 9, 25, 7, 19, 53)),
    ).toBe(Date.UTC(2026, 9, 25, 9, 10));
    expect(claudeTextReset("resets 1:20am (Mars/Olympus)", failedAt)).toBeUndefined();
    expect(nextLocalTime(failedAt, 22, 42, "Europe/Rome")).toBe(Date.UTC(2026, 9, 24, 20, 42));
  });
});

describe("Codex", () => {
  // 2026-10-10 15:36:56 Europe/Rome: the account was at 99 %, never 100.
  const at = Date.UTC(2026, 9, 10, 13, 36, 56);
  const message =
    "You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 6:16 PM.";
  const snapshot: CodexRateLimitSnapshot = {
    limitId: "codex",
    primary: { usedPercent: 99, windowDurationMins: 300, resetsAt: 1791649007 },
    secondary: { usedPercent: 16, windowDurationMins: 10080, resetsAt: 1791994972 },
  };
  it("classifies usageLimitExceeded and reads the reset from the message when no window shows 100 %", () => {
    const failure = codexFailure({ message, codexErrorInfo: "usageLimitExceeded", additionalDetails: null }, [snapshot], at);
    expect(failure).toMatchObject({ class: "usage_limit", code: "usageLimitExceeded", evidence: "text", retryable: false });
    // 6:16 PM Rome that day; the snapshot's own reset is 18:16:47.
    expect(failure.resetAt).toBe(Date.UTC(2026, 9, 10, 16, 16));
    expect(codexTextReset(message, at, "Europe/Rome")).toBe(Date.UTC(2026, 9, 10, 16, 16));
  });
  it("prefers the exhausted windows' reset", () => {
    const full = { ...snapshot, primary: { ...snapshot.primary, usedPercent: 100 } };
    expect(codexFailure({ message, codexErrorInfo: "usageLimitExceeded" }, [full], at)).toMatchObject({
      resetAt: 1791649007000,
      windows: ["codex:primary"],
      evidence: "structured",
    });
  });
  it("needs an exhausted window to call a 429 a quota", () => {
    expect(
      codexFailure({ message: "Too many requests", codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 429 } } }, [snapshot], at),
    ).toMatchObject({ class: "rate_limit", retryable: true });
    const full = { ...snapshot, secondary: { ...snapshot.secondary, usedPercent: 100 } };
    expect(
      codexFailure({ message: "Too many requests", codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 429 } } }, [full], at),
    ).toMatchObject({ class: "usage_limit", resetAt: 1791994972000 });
  });
  it("tells context, auth, transport and other errors apart", () => {
    expect(codexFailure({ message: "x", codexErrorInfo: "contextWindowExceeded" }, [], at).class).toBe("context_limit");
    expect(codexFailure({ message: "x", codexErrorInfo: "unauthorized" }, [], at).class).toBe("auth");
    expect(codexFailure({ message: "x", codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } } }, [], at)).toMatchObject({
      class: "transport",
      code: "responseStreamDisconnected",
      retryable: true,
    });
    expect(codexFailure({ message: "x", codexErrorInfo: "other", additionalDetails: "subscription_sharing" }, [], at).class).toBe("provider");
    expect(codexFailure(undefined, [], at)).toMatchObject({ class: "provider", message: "Codex turn failed" });
  });
  it("merges sparse snapshots per limit id", () => {
    const limits = new Map<string, CodexRateLimitSnapshot>();
    mergeCodexLimits(limits, snapshot);
    mergeCodexLimits(limits, { limitId: "codex", primary: null, secondary: { usedPercent: 100, resetsAt: 1791994972 } });
    mergeCodexLimits(limits, { limitId: "premium", primary: null, secondary: null });
    expect(limits.get("codex")).toMatchObject({ primary: snapshot.primary, secondary: { usedPercent: 100 } });
    expect([...limits.keys()]).toEqual(["codex", "premium"]);
  });
  it("reads a dated reset", () => {
    expect(
      codexTextReset("try again at Oct 12, 2026 6:16 PM.", at, "Europe/Rome"),
    ).toBe(Date.UTC(2026, 9, 12, 16, 16));
  });
});
