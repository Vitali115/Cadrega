import {
  notificationDndActive,
  type Approval, type Conversation, type Event, type ItemDetail, type MobileActiveInvite,
  type MobilePushCategory, type MobilePushEnvironment, type NotificationCategory, type NotificationSettings, type TurnFailure,
} from "@cadrega/contracts";
import type { MobileRegistration } from "./mobile-push-settings";

/** Internal, content-free references. The run groups events locally only. */
export interface MobileEvent {
  kind: MobilePushCategory;
  conversationId: string;
  subjectId: string;
  runId?: string;
  at: number;
  expiresAt?: number;
  allowIncomingCalls?: boolean;
}

export const deliveryRules = {
  replyDone:     { desktop: "background", priority: 1, ttlSec: 600 },
  blockingError: { desktop: "errors",     priority: 1, ttlSec: 600 },
  question:      { desktop: "ask",        priority: 2, ttlSec: 300 },
  approval:      { desktop: "ask",        priority: 2, ttlSec: 300 },
  botRing:       { desktop: null,         priority: 3, ttlSec: 0 },
  callback:      { desktop: null,         priority: 3, ttlSec: 0 },
  botMessage:    { desktop: "background", priority: 1, ttlSec: 600 },
  scoreDone:     { desktop: "orchestra",  priority: 1, ttlSec: 600 },
  scoreFailed:   { desktop: "orchestra",  priority: 1, ttlSec: 600 },
} as const satisfies Record<MobilePushCategory, { desktop: NotificationCategory | null; priority: number; ttlSec: number }>;

export function eventIdentity(event: MobileEvent): string {
  const { conversationId, runId, subjectId, kind } = event;
  // A repeated snapshot, even with a different set of options, is still one request.
  if (kind === "question" || kind === "approval") return JSON.stringify(["ask", conversationId, runId, subjectId]);
  if (kind === "botRing" || kind === "callback") return JSON.stringify(["call", subjectId]);
  return JSON.stringify([kind, conversationId, subjectId]);
}

export function eligible(
  device: MobileRegistration, event: MobileEvent, desktop: NotificationSettings, trust: ReadonlyMap<string, number>,
  environments: readonly MobilePushEnvironment[], now: number,
): boolean {
  const { kind } = event;
  if (trust.get(device.peerPin) !== device.trustAddedAt || device.state !== "verified" ||
      (device.validUntilMs != null && device.validUntilMs <= now) || !environments.includes(device.env) ||
      !device.settings.enabled || !device.settings.categories[kind] || !desktop.enabled ||
      // A slow read may straddle the end of Quiete. Events from inside it stay silent.
      notificationDndActive(desktop, event.at) || notificationDndActive(desktop, now)) return false;
  const { desktop: category, ttlSec } = deliveryRules[kind];
  if (category && !desktop.categories[category]) return false;
  if (kind === "botRing" || kind === "callback")
    return event.expiresAt != null && event.expiresAt > now &&
      (kind === "botRing" ? event.allowIncomingCalls === true : !!event.runId && event.allowIncomingCalls !== false);
  if ((kind === "scoreDone" || kind === "scoreFailed") && desktop.orchestraFinished !== "end") return false;
  return now < event.at + ttlSec * 1000;
}

export function approvalEvent(a: Approval, now: number): MobileEvent | undefined {
  if (a.recovery) return;
  return {
    kind: a.questions?.length ? "question" : "approval", conversationId: a.conversationId,
    subjectId: a.id, runId: a.runId, at: a.createdAt ?? now,
  };
}

export function inviteEvent(invite: MobileActiveInvite, chat: Conversation): MobileEvent {
  const { kind, conversationId, callId, at, expiresAt, runId } = invite;
  return {
    kind, conversationId, subjectId: callId, at, expiresAt,
    ...(runId ? { runId } : {}), ...(chat.bot ? { allowIncomingCalls: chat.bot.voice?.allowIncomingCalls === true } : {}),
  };
}

export function turnOutcome(
  chat: Conversation, status: Conversation["state"], counted: boolean, visible: boolean, failure?: TurnFailure,
): "replyDone" | "blockingError" | undefined {
  if (!counted || chat.bot || chat.botDeletedAt || chat.group || chat.orchestra || chat.jobOrigin || chat.voiceLinkOf) return;
  if (status === "completed" && visible) return "replyDone";
  if (status === "failed" && !failure?.retryable && failure?.class !== "transport" && failure?.class !== "rate_limit")
    return "blockingError";
}

/** One bit for the presence of text, never a second copy of the answer.
 * A replacement can retract the whole body. An item can also change lanes. */
export interface ReplyItem {
  text: boolean;
  commentary: boolean;
}
function excluded(item: ItemDetail) {
  return item.agent || item.parentItemId || item.call || item.voice || item.voiceCallId || item.botMessage;
}
export function replyItem(previous: ReplyItem | undefined, event: Event): ReplyItem | undefined {
  if (event.type === "item.start") {
    const item = event.item;
    if (item.kind !== "assistant" || excluded(item) || item.status === "failed" || item.status === "interrupted") return;
    return { text: /\S/.test(item.text), commentary: item.responsePhase === "commentary" };
  }
  if (!previous) return;
  if (event.type === "item.update") {
    if (excluded(event.patch)) return;
    if (event.patch.responsePhase) return { ...previous, commentary: event.patch.responsePhase === "commentary" };
  }
  if (event.type === "item.complete" && event.status !== "completed") return;
  if (event.type === "item.delta" || (event.type === "item.part" && event.part.id === "body")) {
    const append = event.type === "item.delta" || event.operation === "append";
    return { ...previous, text: (append && previous.text) || /\S/.test(event.text) };
  }
  return previous;
}
