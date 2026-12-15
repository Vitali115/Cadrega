import { lifeMs, noticeClass } from "../../notch/model";
import { segnoRender } from "../segno/layer";
import { PRIORITY, type ActivityAction, type ActivityAlert, type ActivityInput, type IslandTone } from "../types";

/**
 * Notices that need the person: Cadrega's own reasons to interrupt. Each topic
 * has its tone, priority and life; the caller gives the words and the actions.
 * They are drawn as «Segno» (segno/layer.tsx) from the engine's presentation:
 * the mark of who speaks, the subject and what happened, the one action as
 * text; open, the detail and full buttons.
 */
export type NoticeTopic =
  /* Providers and keys */
  /** A provider's credits ran out: chats on it stop. */
  | "credits-out"
  /** Credits are running low. */
  | "credits-low"
  /** A usage limit is near (Claude's 5 hours or week, Codex's windows). */
  | "limit-reset" | "orchestra-held" | "orchestra-delivery-failed" | "orchestra-paused" | "orchestra-stalled" | "orchestra-finished"
  | "limit-near"
  /** A usage limit is reached: chats on it wait until it resets. */
  | "limit-reached"
  /** A provider refused for billing (Meta's 402 Payment Required). */
  | "billing-refused"
  /** A login is gone: chats on that account cannot start. */
  | "login-expired"
  /** A login will need renewing soon. */
  | "login-renew"
  /** An API key is no longer valid (401). */
  | "key-invalid"
  /** A provider answered with another model than the one asked. */
  | "model-swapped"
  /* Errors */
  /** The network is down; `net-back` replaces it. */
  | "net-down"
  | "net-back"
  /** A provider cannot be reached (the network is fine); `provider-back` replaces it. */
  | "provider-down"
  | "provider-back"
  /** The core is disconnected; `core-back` replaces it. */
  | "core-down"
  | "core-back"
  /** A chat not in front finished, or failed. */
  | "chat-finished"
  | "chat-failed"
  /* Orchestra */
  /** The work's budget is reached; nothing new starts. */
  | "orchestra-budget"
  /** The tree reached its number of chats; nothing new starts. */
  | "orchestra-full"
  /** A started chat finished, or failed. */
  | "orchestra-done"
  | "orchestra-failed"
  /** A fork is ready, or failed. */
  | "fork-done"
  | "fork-failed"
  /* Another Computer (P1b) */
  /** A paired Computer's chat waits for the person (an approval, a question): opened here. */
  | "chat-elsewhere";

export interface NoticeSpec {
  icon: string;
  tone: IslandTone;
  priority: number;
  dismissible: boolean;
  /** One per provider or per chat: a newer one replaces the older (net-back replaces net-down). */
  group?: (d: NoticeData) => string | undefined;
}

/** One per account or provider: grouped by the stable key of what it is about (`source`), the words shown only when none is given (the widget). */
const per = (what: string) => (d: NoticeData) => {
  const of = d.source ?? d.provider;
  return of ? `${what}:${of}` : undefined;
};
const perChat = (what: string) => (d: NoticeData) => d.chat && `${what}:${d.chat}`;

/**
 * Each topic's place: icon, tone, priority, life, arrival. What stops the work
 * opens the card once and stays; what wants a look peeks and stays until seen;
 * news peeks and goes.
 */
export const NOTICE_SPECS: Record<NoticeTopic, NoticeSpec> = {
  "limit-reset": { icon: "gauge", tone: "info", priority: PRIORITY.attention, dismissible: true },
  "orchestra-held": { icon: "tree", tone: "warn", priority: PRIORITY.attention, dismissible: true },
  "orchestra-delivery-failed": { icon: "tree", tone: "danger", priority: PRIORITY.attention, dismissible: true },
  "orchestra-paused": { icon: "tree", tone: "info", priority: PRIORITY.attention, dismissible: true },
  "orchestra-stalled": { icon: "tree", tone: "warn", priority: PRIORITY.attention, dismissible: true },
  "orchestra-finished": { icon: "tree", tone: "ok", priority: PRIORITY.attention, dismissible: true },
  "credits-out": { icon: "bolt-off", tone: "danger", priority: PRIORITY.blocking, dismissible: true, group: per("credits") },
  "credits-low": { icon: "gauge", tone: "warn", priority: PRIORITY.attention, dismissible: true, group: per("credits") },
  "limit-near": { icon: "gauge", tone: "warn", priority: PRIORITY.attention, dismissible: true, group: per("limit") },
  "limit-reached": { icon: "clock", tone: "danger", priority: PRIORITY.blocking, dismissible: true, group: per("limit") },
  "billing-refused": { icon: "card", tone: "danger", priority: PRIORITY.blocking, dismissible: true, group: per("billing") },
  "login-expired": { icon: "key", tone: "warn", priority: PRIORITY.blocking, dismissible: true, group: per("login") },
  "login-renew": { icon: "key", tone: "info", priority: PRIORITY.info, dismissible: true, group: per("login") },
  "key-invalid": { icon: "key", tone: "danger", priority: PRIORITY.blocking, dismissible: true, group: per("key") },
  "model-swapped": { icon: "swap", tone: "info", priority: PRIORITY.attention, dismissible: true, group: perChat("swap") },
  "net-down": { icon: "wifi-off", tone: "danger", priority: PRIORITY.attention, dismissible: false, group: () => "net" },
  "net-back": { icon: "wifi", tone: "ok", priority: PRIORITY.info, dismissible: true, group: () => "net" },
  "provider-down": { icon: "cloud-off", tone: "danger", priority: PRIORITY.attention, dismissible: true, group: per("reach") },
  "provider-back": { icon: "cloud", tone: "ok", priority: PRIORITY.info, dismissible: true, group: per("reach") },
  "core-down": { icon: "plug-off", tone: "danger", priority: PRIORITY.blocking, dismissible: false, group: () => "core" },
  "core-back": { icon: "plug", tone: "ok", priority: PRIORITY.info, dismissible: true, group: () => "core" },
  "chat-finished": { icon: "check-circle", tone: "ok", priority: PRIORITY.info, dismissible: true, group: perChat("chat") },
  "chat-failed": { icon: "x-circle", tone: "danger", priority: PRIORITY.attention, dismissible: true, group: perChat("chat") },
  "orchestra-budget": { icon: "coins", tone: "warn", priority: PRIORITY.attention, dismissible: true, group: (d) => `orchestra-budget:${d.chat ?? ""}` },
  "orchestra-full": { icon: "tree", tone: "warn", priority: PRIORITY.attention, dismissible: true, group: (d) => `orchestra-full:${d.chat ?? ""}` },
  "orchestra-done": { icon: "check-circle", tone: "ok", priority: PRIORITY.info, dismissible: true, group: perChat("orchestra") },
  "orchestra-failed": { icon: "x-circle", tone: "danger", priority: PRIORITY.attention, dismissible: true, group: perChat("orchestra") },
  "fork-done": { icon: "fork", tone: "ok", priority: PRIORITY.info, dismissible: true, group: perChat("fork") },
  "fork-failed": { icon: "fork", tone: "danger", priority: PRIORITY.attention, dismissible: true, group: perChat("fork") },
  "chat-elsewhere": { icon: "hand", tone: "warn", priority: PRIORITY.attention, dismissible: true, group: perChat("elsewhere") },
};

export interface NoticeData {
  sender?: import("../../notch/model").NotificationPresentation["sender"];
  usage?: import("../../notch/model").NotificationPresentation["usage"];
  count?: number;
  word?: string;
  topic: NoticeTopic;
  /** The headline: «Claude ha finito i crediti». */
  title: string;
  /** What it means and what to do. */
  body?: string;
  /** The compact pill's few words, when the title is long: «Crediti finiti». */
  short?: string;
  /** The compact pill's right side: 402, $0.00, 92 %, 18:40. */
  badge?: string;
  /** The provider, as the person reads it: «Claude». */
  provider?: string;
  /**
   * The stable key of what it is about: an account (`claude:default`) or a provider (`codex`).
   * Groups and ids are built from it, never from words shown: two accounts of one provider
   * are two notices.
   */
  source?: string;
  /** The chat it is about (Orchestra, finished, failed): its id, for groups and ids, never shown. */
  chat?: string;
  /** That chat's title, shown above the headline when the headline does not name it already. */
  chatName?: string;
}

export interface NoticeInput extends NoticeData {
  id?: string;
  occurrence?: string;
  actions?: ActivityAction[];
  /** Overrides of the topic's defaults. */
  priority?: number;
  persistent?: boolean;
  ttlMs?: number;
  alert?: ActivityAlert;
}

/** A notice as an activity. */
export function noticeActivity(input: NoticeInput): ActivityInput<NoticeData> {
  const spec = NOTICE_SPECS[input.topic];
  const { id, occurrence, actions, priority, persistent, ttlMs, alert, ...data } = input;
  const group = spec.group?.(data);
  const rule = noticeClass(input.topic);
  const keep = persistent ?? !!rule.persistent;
  const duration = ttlMs ?? lifeMs(rule.severity, "normal");
  return {
    id: id ?? group ?? `${input.topic}:${input.chat ?? input.provider ?? input.title}`,
    occurrence,
    kind: "notice",
    notificationTopic: input.topic,
    priority: priority ?? spec.priority,
    label: data.body ? `${data.title}. ${data.body}` : data.title,
    tone: spec.tone,
    data,
    actions,
    persistent: keep,
    ttlMs: keep ? undefined : duration,
    rest: keep ? "minimal" : "compact",
    dismissible: spec.dismissible,
    alert: alert ?? { ms: duration, mode: "peek" },
    assertive: spec.tone === "danger",
    group,
    shape: "card",
    render: segnoRender<NoticeData>(),
  };
}
