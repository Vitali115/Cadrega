import {
  notificationDndActive,
  notificationDndUntil,
  notificationMuteKey,
  type MobilePushCategory,
  type MobilePushDevice,
  type NotificationCategory,
  type NotificationDndMode,
  type NotificationMute,
  type NotificationSettings,
  type NotificationSettingsPatch,
  type UsageSnapshot,
  type UsageWindow,
} from "@cadrega/contracts";
import { formatDate, formatTime, t } from "../i18n";

/**
 * Settings › Notifiche, the part with no page in it: the eight categories and their words, the
 * usage windows a limit can be silenced for, and the patches the page's controls send
 * (NotificationSettings.tsx draws them). Words are the approved preview's.
 */

/** A category's row: its name and what it covers are read in the language in use, its words stay. */
const category = (id: NotificationCategory, words: string) => ({
  id,
  get title() {
    return t(`settings.notifications.category.${id}.title`);
  },
  get description() {
    return t(`settings.notifications.category.${id}.description`);
  },
  words,
});

/** The categories in the page's order, each with its name and what it covers. */
export const CATEGORY_ROWS: readonly { readonly id: NotificationCategory; readonly title: string; readonly description: string; readonly words: string }[] = [
  category("ask", "ask questions approvals permissions consent domande approvazioni permessi consenso richiede input"),
  category("orchestra", "orchestra started chats held delivery paused budget failed finished chat avviate consegne trattenute pausa budget errori completamenti"),
  category("limits", "limits usage credits quota account window reset limiti utilizzo crediti finestra azzera"),
  category("background", "background finished done completed fork routine commands completamenti finita finite lavori comandi"),
  category("errors", "errors failed stopped provider network core errori ferma fermata rete motore"),
  category("reminders", "reminders remind later ricordamelo promemoria per dopo"),
  category("connect", "connect computer computers paired delegated jobs lavori affidati raggiungibile abbinamenti altro mac"),
  category("providers", "providers accounts updates model changed login expired invalid key provider account aggiornamenti cambio modello accesso scaduto chiave"),
];

/** The search's anchor of a category's row. */
export const categoryRowId = (id: NotificationCategory) => `notifications-${id}`;

/** A category's switch. */
export const categoryPatch = (id: NotificationCategory, on: boolean): NotificationSettingsPatch => ({ categories: { [id]: on } });

/** Push is administered only on the owning Mac, with its local Computer helper. */
export function mobileOwner() {
  const desktop = typeof window === "undefined" ? undefined : window.cadregaDesktop;
  return desktop?.platform === "darwin" && !!desktop.computers && !desktop.computer && !desktop.computerPin;
}

const phoneRow = (id: MobilePushCategory, desktop?: NotificationCategory, future?: boolean) => ({
  id,
  get title() {
    return t(`settings.notifications.phone.row.${id}`);
  },
  ...(desktop ? { desktop } : {}),
  ...(future ? { future } : {}),
});

export const PHONE_ROWS: readonly {
  readonly id: MobilePushCategory; readonly title: string; readonly desktop?: NotificationCategory; readonly future?: boolean;
}[] = [
  phoneRow("replyDone", "background"),
  phoneRow("question", "ask"),
  phoneRow("approval", "ask"),
  phoneRow("blockingError", "errors"),
  phoneRow("botRing"),
  phoneRow("callback"),
  phoneRow("botMessage", "background", true),
  phoneRow("scoreDone", "orchestra", true),
  phoneRow("scoreFailed", "orchestra", true),
];

/** The relay's last answers, by code: each has its words in the catalog (`settings.notifications.phone.outcome.*`). */
const OUTCOME = {
  accepted: true, duplicate: true, throttled: true, "invalid-registration": true, disabled: true, unavailable: true, temporary: true, configuration: true,
};
export interface PhoneStatus {
  available: boolean;
  lastOutcome?: { code: keyof typeof OUTCOME; at: number };
}

export function phoneState(device: MobilePushDevice, desktop: NotificationSettings, now: number, status?: PhoneStatus) {
  const expired = device.validUntilMs != null && device.validUntilMs <= now;
  const verified = device.state === "verified" && !expired;
  const state = t(expired || device.state === "disabled" ? "settings.notifications.phone.state.disabled" : verified ? "settings.notifications.phone.state.verified" : "settings.notifications.phone.state.pending");
  const reason = expired ? t("settings.notifications.phone.reason.expired")
    : !desktop.enabled ? t("settings.notifications.phone.reason.macOff")
    : notificationDndActive(desktop, now) ? t("settings.notifications.phone.reason.quiet")
    : status?.available === false ? t("settings.notifications.phone.reason.relay")
    : !verified ? t("settings.notifications.phone.reason.verify")
    : !device.settings.enabled ? t("settings.notifications.phone.reason.phoneOff")
    : !PHONE_ROWS.some(r => !r.future && device.settings.categories[r.id]) ? t("settings.notifications.phone.reason.noCategory") : "";
  const outcome = status?.lastOutcome;
  const last = outcome && Object.hasOwn(OUTCOME, outcome.code)
    ? t("settings.notifications.phone.last", {
      outcome: t(`settings.notifications.phone.outcome.${outcome.code}`),
      when: formatDate(outcome.at, { dateStyle: "short", timeStyle: "short" }),
    })
    : t("settings.notifications.phone.lastNone");
  return { verified, state, reason, last };
}

/* ── «Non disturbare» ─────────────────────────────────────────────────────── */

/** The modes and their names, in the language in use. */
export const dndOptions = (): readonly (readonly [NotificationDndMode, string])[] =>
  (["off", "hour", "morning", "on"] as const).map((mode) => [mode, t(`settings.notifications.dnd.option.${mode}`)] as const);

/** Choosing a mode sets it and its end together: an hour from now, the next 08:00, or none. */
export const dndPatch = (mode: NotificationDndMode, now: number): NotificationSettingsPatch => ({ dnd: mode, dndUntil: notificationDndUntil(mode, now) });

/** The mode in force at `now`: a timed one whose end has passed reads as off. */
export const dndShown = (s: Pick<NotificationSettings, "dnd" | "dndUntil">, now: number): NotificationDndMode => (notificationDndActive(s, now) ? s.dnd : "off");

const clock = (at: number) => formatTime(at);

/** The line under «Non disturbare»: what it does, and until when while it lasts. */
export function dndWords(s: Pick<NotificationSettings, "dnd" | "dndUntil">, now: number): string {
  const mode = dndShown(s, now);
  if (mode === "off") return t("settings.notifications.dnd.words.off");
  if (mode === "on") return t("settings.notifications.dnd.words.on");
  const until = s.dndUntil!;
  const tomorrow = new Date(until).toDateString() !== new Date(now).toDateString();
  return t(tomorrow ? "settings.notifications.dnd.words.untilTomorrow" : "settings.notifications.dnd.words.until", { time: clock(until) });
}

/* ── The usage windows a limit can be silenced for ────────────────────────── */

/** When a window resets: «18:40» today, «lun 09:00» within the week, «4 ott» later. */
export function resetWords(at: number, now: number): string {
  const date = new Date(at);
  if (date.toDateString() === new Date(now).toDateString()) return clock(at);
  if (at - now < 6 * 86_400_000 && at > now) return `${formatDate(date, { weekday: "short" })} ${clock(at)}`;
  return formatDate(date, { day: "numeric", month: "short" });
}

/** A usage window by name: «5 ore», «settimanale», a model's own week. */
export function windowWords(w: Pick<UsageWindow, "kind" | "model">): string {
  const name = t(`settings.notifications.window.${w.kind === "session" || w.kind === "weekly" || w.kind === "monthly" ? w.kind : "credits"}`);
  return w.model ? `${name} · ${w.model}` : name;
}

/** One line of «Silenzia fino al reset»: an account's usage window, how full, when it resets. */
export interface LimitRow {
  /** `notificationMuteKey` of the row: one per provider, account and window. */
  key: string;
  provider: string;
  /** The account (provider instance) id, as the usage snapshot names it. */
  account: string;
  /** The account's name, as Settings › Providers shows it. */
  name: string;
  /** The usage window's id, as the usage snapshot names it. */
  window: string;
  /** «5 ore · 92% · reset 18:40». */
  detail: string;
  /** Share used, 0–100; null for a silenced window the snapshot no longer has. */
  percent: number | null;
  resetsAt: number | null;
  /** Under the threshold, at or over it, at the limit. */
  level: "under" | "near" | "reached";
  muted: boolean;
}

/** Whether a mute still holds: until its reset, or until taken off when the provider gives none. */
export const muteHolds = (m: Pick<NotificationMute, "resetsAt">, now: number) => m.resetsAt == null || m.resetsAt > now;

/**
 * The lines of «Silenzia fino al reset»: every usage window of every account, in the order of
 * Settings › Providers (`names`: account id → name, in that order), then the windows still
 * silenced that the snapshot no longer lists (an account signed out), so that each can be
 * turned on again.
 */
export function limitRows(usage: UsageSnapshot | null | undefined, names: ReadonlyMap<string, string>, settings: Pick<NotificationSettings, "limitThreshold" | "muted">, now: number): LimitRow[] {
  const held = new Map(settings.muted.filter((m) => muteHolds(m, now)).map((m) => [notificationMuteKey(m), m]));
  const order = [...names.keys()];
  const rank = (id: string) => order.indexOf(id) + 1 || order.length + 1;
  const rows: LimitRow[] = [];
  for (const account of [...(usage?.accounts ?? [])].sort((a, b) => rank(a.instanceId) - rank(b.instanceId))) {
    for (const w of account.limits?.windows ?? []) {
      const key = notificationMuteKey({ provider: account.provider, account: account.instanceId, window: w.id });
      const percent = Math.round(Math.max(0, Math.min(100, w.usedPercent)));
      const resetsAt = w.resetsAt == null ? null : Math.round(w.resetsAt);
      rows.push({
        key,
        provider: account.provider,
        account: account.instanceId,
        name: names.get(account.instanceId) ?? account.instanceId,
        window: w.id,
        detail: [windowWords(w), `${percent}%`, resetsAt ? t("settings.notifications.window.reset", { time: resetWords(resetsAt, now) }) : ""].filter(Boolean).join(" · "),
        percent,
        resetsAt,
        level: percent >= 100 ? "reached" : percent >= settings.limitThreshold ? "near" : "under",
        muted: held.has(key),
      });
      held.delete(key);
    }
  }
  for (const [key, m] of held)
    rows.push({
      key,
      provider: m.provider,
      account: m.account,
      name: names.get(m.account) ?? m.account,
      window: m.window,
      detail: [t("settings.notifications.window.muted"), m.resetsAt ? t("settings.notifications.window.reset", { time: resetWords(m.resetsAt, now) }) : ""].filter(Boolean).join(" · "),
      percent: null,
      resetsAt: m.resetsAt,
      level: "under",
      muted: true,
    });
  return rows;
}

/** «Silenzia» adds the row's window with its reset; «Riattiva» takes it off by key. */
export function mutePatch(row: Pick<LimitRow, "key" | "provider" | "account" | "window" | "resetsAt">, mute: boolean): NotificationSettingsPatch {
  return mute
    ? { mute: { add: [{ provider: row.provider, account: row.account, window: row.window, resetsAt: row.resetsAt }], remove: [] } }
    : { mute: { add: [], remove: [row.key] } };
}
