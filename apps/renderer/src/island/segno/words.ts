import { intlLocale, t } from "../../i18n";
import type { SegnoNotice, SegnoSender, SegnoSeverity, SegnoUsage } from "./types";

/** The words and small rules of «Segno», with no drawing in them. */

/** The badge in the mark's corner: × for what failed, ? for what waits for an answer; nothing else. */
export const badgeOf = (severity: SegnoSeverity): "error" | "ask" | null => (severity === "error" ? "error" : severity === "block" ? "ask" : null);

/** The tint of the status word and of the explaining text, by severity. */
export const wordTone = (severity: SegnoSeverity): "danger" | "warn" | null => (severity === "error" ? "danger" : severity === "warn" ? "warn" : null);
export const textTone = (severity: SegnoSeverity): "warn" | null => (severity === "warn" ? "warn" : null);

/** The usage threshold from which a limit is «near» when the host gives none (the settings' default). */
export const DEFAULT_THRESHOLD = 90;

export type Tick = "off" | "on" | "warn" | "danger";
/**
 * Five ticks for a share used: one every 20%, the last lit one amber from the threshold and red at
 * the limit.
 */
export function ticks(pct: number, threshold = DEFAULT_THRESHOLD): Tick[] {
  const p = Math.max(0, Math.min(100, pct));
  const lit = Math.round(p / 20);
  return Array.from({ length: 5 }, (_, i): Tick => (i >= lit ? "off" : i === lit - 1 && p >= 100 ? "danger" : i === lit - 1 && p >= threshold ? "warn" : "on"));
}
export const usageLevel = (pct: number, threshold = DEFAULT_THRESHOLD): "under" | "near" | "reached" => (pct >= 100 ? "reached" : pct >= threshold ? "near" : "under");

/** A usage window in a word: by its kind or by an id every provider shares; other words as they are. */
export function windowLabel(window: string | undefined): string {
  if (!window) return "";
  switch (window) {
    case "session":
    case "five_hour":
      return t("island.usage.window.fiveHour");
    case "weekly":
    case "seven_day":
      return t("island.usage.window.weekly");
    case "monthly":
      return t("island.usage.window.monthly");
    case "other":
    case "credits":
      return t("island.usage.window.credits");
    default:
      return window.startsWith("model:") ? t("island.usage.window.weeklyModel", { model: window.slice(6) }) : window;
  }
}

function weekdayShort(day: number): string {
  switch (day) {
    case 0:
      return t("island.weekday.sun");
    case 1:
      return t("island.weekday.mon");
    case 2:
      return t("island.weekday.tue");
    case 3:
      return t("island.weekday.wed");
    case 4:
      return t("island.weekday.thu");
    case 5:
      return t("island.weekday.fri");
    default:
      return t("island.weekday.sat");
  }
}

/** «reset fra 20 min», «reset fra 2 h» when near; «reset 18:40» later today; a day and time after that. */
export function resetLabel(resetsAt: number | null | undefined, now: number): string {
  if (resetsAt == null) return "";
  const left = resetsAt - now;
  if (left <= 0) return "";
  const at = new Date(resetsAt);
  const time = at.toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit" });
  if (left < 60 * 60_000) return t("island.usage.resetInMin", { count: Math.max(1, Math.round(left / 60_000)) });
  if (left < 3 * 60 * 60_000) return t("island.usage.resetInHours", { count: Math.round(left / (60 * 60_000)) });
  if (at.toDateString() === new Date(now).toDateString()) return t("island.usage.resetAtTime", { time });
  if (left < 6 * 86_400_000) return t("island.usage.resetDayTime", { day: weekdayShort(at.getDay()), time });
  return t("island.usage.resetDate", { date: at.toLocaleDateString(intlLocale(), { day: "numeric", month: "short" }) });
}

/**
 * What a segment says after its ticks. Alone: the share, its window and its reset («92% · 5 h ·
 * reset 18:40»). Among others there is room for one thing: the share, or at the limit the reset.
 */
export function usageWords(u: SegnoUsage, now: number, alone: boolean): { pct: string | null; rest: string } {
  const reset = resetLabel(u.resetsAt, now);
  const pct = `${Math.round(Math.max(0, Math.min(100, u.pct)))}%`;
  if (u.pct >= 100) return { pct: reset ? null : pct, rest: reset };
  return { pct, rest: alone ? [windowLabel(u.window), reset].filter(Boolean).join(" · ") : "" };
}
/** The card's line for an account: everything, in words. */
export function usageDetail(u: SegnoUsage, now: number): string {
  return [`${Math.round(Math.max(0, Math.min(100, u.pct)))}%`, windowLabel(u.window), resetLabel(u.resetsAt, now), u.note].filter(Boolean).join(" · ");
}

/** The mark that speaks: several accounts at once are the usage gauge, whoever sent them. */
export const senderOf = (n: Pick<SegnoNotice, "sender" | "usage">): SegnoSender => ((n.usage?.length ?? 0) > 1 ? { kind: "usage" } : n.sender);

/** What a screen reader says for the whole capsule. */
export function spoken(n: SegnoNotice, now: number): string {
  // The segments carry their accounts' names: the subject would say them twice.
  if (n.usage?.length) return n.usage.map((u) => `${u.label} ${usageDetail(u, now)}`).join(", ");
  return [n.subject, [n.word, n.text].filter(Boolean).join(", ")].filter(Boolean).join(": ");
}

/**
 * The ring's dash offset for the time left, on a path of length 100: 0 whole, 100 empty.
 */
export const ringOffset = (leftMs: number, totalMs: number) => (totalMs > 0 ? 100 * (1 - Math.max(0, Math.min(1, leftMs / totalMs))) : 100);
