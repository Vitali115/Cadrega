import { expect, it } from "vitest";
import {
  MOBILE_PUSH_CATEGORIES, mobilePushSettingsSchema, notificationSettingsSchema,
  type Conversation, type MobilePushCategory, type NotificationSettings, type TurnFailure,
} from "@cadrega/contracts";
import { approvalEvent, deliveryRules, eligible, eventIdentity, inviteEvent, replyItem, turnOutcome, type MobileEvent } from "./mobile-push-policy";
import type { MobileRegistration } from "./mobile-push-settings";

const now = 1_000;
const trust = new Map([["phone", 40]]);
const desktop = notificationSettingsSchema.parse({ enabled: true });
const event = (kind: MobilePushCategory): MobileEvent =>
  ({ kind, conversationId: "chat", subjectId: "subject", runId: "run", at: now, expiresAt: now + 50, allowIncomingCalls: true });
function device(kind: MobilePushCategory): MobileRegistration {
  return {
    installationId: "install", peerPin: "phone", selfPin: "mac", trustAddedAt: 40, link: "link",
    hostRevision: 7, revision: 1, env: "development", state: "verified", validUntilMs: now + 100,
    settings: mobilePushSettingsSchema.parse({ enabled: true, categories: { [kind]: true } }),
  };
}
const test = (kind: MobilePushCategory, settings: Partial<NotificationSettings> = {}, at = now) =>
  eligible(device(kind), { ...event(kind), at }, { ...desktop, ...settings }, trust, ["development"], at);

it.each(MOBILE_PUSH_CATEGORIES)("requires the exact mobile switch and Mac controls for %s", kind => {
  const d = device(kind);
  for (const other of MOBILE_PUSH_CATEGORIES)
    expect(eligible(d, event(other), desktop, trust, ["development"], now)).toBe(kind === other);
  const allow = (change: Partial<MobileRegistration>) => eligible({ ...d, ...change }, event(kind), desktop, trust, ["development"], now);
  expect(allow({ state: "pending" })).toBe(false);
  expect(allow({ state: "disabled" })).toBe(false);
  expect(allow({ validUntilMs: now })).toBe(false);
  expect(allow({ trustAddedAt: 41 })).toBe(false);
  expect(allow({ peerPin: "other" })).toBe(false);
  expect(allow({ env: "production" })).toBe(false);
  expect(allow({ settings: { ...d.settings, enabled: false } })).toBe(false);
  expect(test(kind, { enabled: false })).toBe(false);
  const category = deliveryRules[kind].desktop;
  if (category) expect(test(kind, { categories: { ...desktop.categories, [category]: false } })).toBe(false);
  expect(test(kind, { muted: [{ provider: "codex", account: "test", window: "session", resetsAt: null }] })).toBe(true);
});

it.each(["on", "morning", "hour", "off"] as const)("honors the Mac's %s interval for every event including blocking and calls", dnd => {
  for (const kind of MOBILE_PUSH_CATEGORIES) for (const dndPassBlocking of [true, false]) {
    const settings = { dnd, dndUntil: now + 1, dndPassBlocking };
    expect(test(kind, settings)).toBe(dnd === "off");
    expect(test(kind, settings, now + 1)).toBe(dnd !== "on");
    expect(eligible(device(kind), event(kind), { ...desktop, ...settings }, trust, ["development"], now + 1)).toBe(dnd === "off");
  }
});

it("requires a real invitation still actionable and bot consent, with no preview in the event", () => {
  const chat = { bot: { voice: { allowIncomingCalls: false } } } as Conversation;
  const call = inviteEvent({ kind: "botRing", conversationId: "c", callId: "id", at: now, expiresAt: now + 1, botName: "secret" }, chat);
  const allowed = (e: MobileEvent, at = now) => eligible(device(e.kind), e, desktop, trust, ["development"], at);
  expect(JSON.stringify(call)).not.toContain("secret");
  expect(allowed(call)).toBe(false);
  expect(allowed({ ...call, allowIncomingCalls: true })).toBe(true);
  expect(allowed({ ...call, allowIncomingCalls: true }, now + 1)).toBe(false);
  expect(allowed({ ...call, kind: "callback", allowIncomingCalls: true })).toBe(false);
  expect(allowed({ ...call, kind: "callback", allowIncomingCalls: undefined, runId: "r" })).toBe(true);
  expect(allowed({ ...call, kind: "callback", runId: "r" })).toBe(false);
});

it("distinguishes questions and permissions without reclassifying the same request or recovery", () => {
  const a = { id: "request", conversationId: "c", runId: "r", title: "secret", detail: "secret" };
  const permission = approvalEvent({ ...a, questions: [] }, now)!;
  const question = approvalEvent({ ...a, questions: [{ id: "q", question: "secret", options: ["a"] }] }, now)!;
  expect(permission.kind).toBe("approval");
  expect(question.kind).toBe("question");
  expect(eventIdentity(permission)).toBe(eventIdentity(question));
  expect(eventIdentity(permission)).not.toBe(eventIdentity({ ...question, runId: "different" }));
  expect(JSON.stringify(question)).not.toContain("secret");
  expect(approvalEvent({ ...a, recovery: "new_turn" }, now)).toBeUndefined();
});

it("admits only counted visible answers or definitive failures, independently of inactivity", () => {
  const ordinary = { silent: true } as unknown as Conversation;
  expect(turnOutcome(ordinary, "completed", true, true)).toBe("replyDone");
  expect(turnOutcome(ordinary, "completed", true, false)).toBeUndefined();
  expect(turnOutcome(ordinary, "completed", false, true)).toBeUndefined();
  expect(turnOutcome(ordinary, "interrupted", true, true)).toBeUndefined();
  expect(turnOutcome(ordinary, "failed", true, false)).toBe("blockingError");
  const failure: TurnFailure = { class: "auth", message: "private", evidence: "structured", retryable: false };
  expect(turnOutcome(ordinary, "failed", true, false, failure)).toBe("blockingError");
  expect(turnOutcome(ordinary, "failed", true, false, { ...failure, retryable: true })).toBeUndefined();
  for (const cls of ["transport", "rate_limit"] as const)
    expect(turnOutcome(ordinary, "failed", true, false, { ...failure, class: cls })).toBeUndefined();
  for (const flag of ["bot", "group", "orchestra", "jobOrigin", "voiceLinkOf", "botDeletedAt"]) {
    const c = { ...ordinary, [flag]: true };
    expect(turnOutcome(c, "completed", true, true)).toBeUndefined();
    expect(turnOutcome(c, "failed", true, true)).toBeUndefined();
  }
  expect(test("scoreDone", { orchestraFinished: "each" })).toBe(false);
});

it("tracks only presence of root assistant text, including replacement, final phase and withdrawn items", () => {
  const item = { id: "item", conversationId: "c", runId: "r", title: "", text: " ", kind: "assistant", status: "running", provider: "codex" } as const;
  const ref = { conversationId: "c", itemId: "item" };
  const initial = replyItem(undefined, { type: "item.start", item: { ...item, responsePhase: "commentary" } });
  expect(initial).toEqual({ text: false, commentary: true });
  const streamed = replyItem(initial, { type: "item.delta", ...ref, text: "very private" });
  expect(streamed).toEqual({ text: true, commentary: true });
  const final = replyItem(streamed, { type: "item.update", ...ref, patch: { responsePhase: "final" } });
  expect(final).toEqual({ text: true, commentary: false });
  expect(replyItem(final, { type: "item.part", ...ref, part: { id: "body", kind: "text", format: "text" },
    operation: "replace", baseRevision: 1, revision: 2, text: "" })?.text).toBe(false);
  expect(replyItem(final, { type: "item.complete", ...ref, status: "failed" })).toBeUndefined();
  for (const extra of [{ voice: true }, { parentItemId: "parent" }, { agent: { id: "child" } }, { voiceCallId: "call" }])
    expect(replyItem(undefined, { type: "item.start", item: { ...item, ...extra } })).toBeUndefined();
});
