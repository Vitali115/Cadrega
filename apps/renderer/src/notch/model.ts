import { t } from "../i18n";
import type { ActivityAction, ActivityInput } from "../island/types";
import type { NoticeData } from "../island/kinds/notice";
import { notificationDndActive } from "@cadrega/contracts";
import {
  NOTIFICATION_DURATION_SCALE,
  type NotificationCategory,
  type NotificationSettings,
} from "@cadrega/contracts";

/** NotificationPresentation in the native shell. Actions identify the host callback by id. */
export interface NotificationPresentation {
  sender:
    | {
        kind: "provider";
        provider: string;
        account?: string;
        accountLabel?: string;
      }
    | { kind: "orchestra"; root?: string }
    | { kind: "cadrega" | "reminder" }
    | { kind: "connect"; computer: string };
  severity: "ok" | "info" | "warn" | "error" | "block";
  category: NotificationCategory;
  subject: string;
  text: string;
  detail?: string;
  code?: string;
  word?: string;
  usage?: {
    provider: string;
    account: string;
    label: string;
    pct: number;
    window: string;
    windowLabel: string;
    resetsAt: number | null;
  }[];
  count: number;
  dismissible: boolean;
  limitThreshold: number;
  actions: { id: string; label: string; compact: boolean; disabled: boolean; requiresArming: boolean }[];
  lifeMs: number;
}

export function noticeClass(topic: string): {
  severity: NotificationPresentation["severity"];
  category: NotificationCategory;
  persistent?: boolean;
} {
  if (topic === "ask" || topic === "chat-elsewhere")
    return {
      severity: "block",
      category: topic === "ask" ? "ask" : "connect",
      persistent: true,
    };
  if (topic === "done") return { severity: "ok", category: "background" };
  if (topic === "later") return { severity: "warn", category: "reminders" };
  if (topic.startsWith("orchestra-")) {
    if (topic.endsWith("budget") || topic.endsWith("full"))
      return { severity: "block", category: "orchestra", persistent: true };
    return {
      severity: topic.endsWith("failed")
        ? "error"
        : /held|stalled/.test(topic)
          ? "warn"
          : "info",
      category: "orchestra",
    };
  }
  if (/^(limit|credits)-/.test(topic))
    return {
      severity: topic.endsWith("reset") ? "info" : "warn",
      category: "limits",
    };
  if (["billing-refused", "login-expired", "key-invalid"].includes(topic))
    return { severity: "block", category: "providers", persistent: true };
  if (["net-down", "core-down"].includes(topic))
    return { severity: "error", category: "errors", persistent: true };
  if (topic.endsWith("-back")) return { severity: "ok", category: "errors" };
  if (topic.endsWith("-failed") || topic.endsWith("-down"))
    return { severity: "error", category: topic === "fork-failed" ? "background" : "errors" };
  if (topic.startsWith("fork-") || topic === "chat-finished")
    return {
      severity: topic.startsWith("fork-") ? "ok" : "info",
      category: "background",
    };
  return { severity: "info", category: "providers" };
}

export function lifeMs(
  severity: NotificationPresentation["severity"],
  duration: NotificationSettings["duration"],
) {
  return (
    { ok: 2400, info: 5000, warn: 8000, error: 10000, block: 6000 }[severity] *
    NOTIFICATION_DURATION_SCALE[duration]
  );
}

export function actionNeedsArming(id: string) {
  return id === "allow" || id === "deny" || id === "more";
}

export function presentationActions(actions: readonly ActivityAction[] = []) {
  const rank = (a: ActivityAction) => a.id === "allow" || a.id === "more" || a.id === "answer" ? 0 : a.tone === "primary" ? 1 : 2;
  return [...actions].sort((a,b) => rank(a) - rank(b)).map(a => ({
    id: a.id, label: a.label, compact: !!a.compact, disabled: !!a.disabled, requiresArming: actionNeedsArming(a.id),
  }));
}

export function usageWindowLabel(id: string, kind?: string, minutes?: number) {
  if (id === "credits") return t("notch.usage.credits");
  if (id.startsWith("model:")) return t("notch.usage.weeklyModel", { model: id.slice(6) });
  if (minutes === 10080 || kind === "weekly" || id === "seven_day" || (!minutes && id === "secondary")) return t("notch.usage.weekly");
  if (kind === "monthly") return t("notch.usage.monthly");
  if (minutes && minutes % 60 === 0) return t("notch.usage.hours", { count: minutes / 60 });
  if (minutes) return t("notch.usage.minutes", { count: minutes });
  if (kind === "session" || id === "five_hour" || id === "primary") return t("notch.usage.fiveHours");
  return id;
}

/** NotificationPolicy in the native shell. A class determines its visible time and resting form. */
export function presentActivity<D>(
  input: ActivityInput<D>,
  settings: NotificationSettings,
  now: number,
): ActivityInput<D> {
  if (!input.notificationTopic) return input;
  const d = input.data as Partial<NoticeData> & {
    note?: string;
    question?: string;
    orchestra?: boolean;
    providerId?: string;
    text?: string;
    request?: { parts: { text: string }[] };
  };
  const topic = input.notificationTopic;
  const rule = noticeClass(topic);
  const duration = lifeMs(rule.severity, settings.duration);
  const presentation: NotificationPresentation = {
    sender:
      d.sender ??
      (d.orchestra || topic.startsWith("orchestra-")
        ? { kind: "orchestra", root: d.chat }
        : d.provider
          ? {
              kind: "provider",
              provider: d.providerId ?? d.provider.toLowerCase(),
            }
          : { kind: input.kind === "later" ? "reminder" : "cadrega" }),
    severity: rule.severity,
    category: rule.category,
    subject:
      d.chatName ??
      (input.kind === "ask" || input.kind === "later" ? d.chat : d.provider) ??
      "Cadrega",
    text: d.question ?? d.note ?? d.text ?? d.short ?? d.title ?? input.label,
    detail: d.body,
    code: d.request?.parts.map((p) => p.text).join("\n"),
    word: d.word ?? d.badge,
    usage: d.usage,
    count: d.count ?? 1,
    lifeMs: duration,
    dismissible: !!input.dismissible,
    limitThreshold: settings.limitThreshold,
    actions: presentationActions(input.actions),
  };
  return {
    ...input,
    presentation,
    persistent: !!rule.persistent,
    rest: rule.persistent ? "minimal" : "compact",
    untilSeenMs: undefined,
    ttlMs: duration,
    alert:
      input.alert === false ||
      ["net-down", "core-down"].includes(topic) ||
      notificationDndActive(settings, now)
        ? false
        : { mode: "peek", ms: duration },
  };
}

export function notificationAllowed(
  topic: string,
  config: NotificationSettings,
  now: number,
) {
  if (topic === "call") return true;
  const rule = noticeClass(topic);
  const required = [
    "net-down",
    "core-down",
    "net-back",
    "core-back",
    "login-expired",
    "key-invalid",
    "billing-refused",
  ].includes(topic);
  return (
    config.enabled &&
    (!notificationDndActive(config, now) ||
      (rule.severity === "block" && config.dndPassBlocking)) &&
    (config.categories[rule.category] || required)
  );
}
