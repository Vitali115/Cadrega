import { intlLocale } from "./i18n";


/**
 * How long ago a prompt was stashed, on Cadrega-2's thresholds. `now` is a
 * parameter so an open panel can tick it and tests can pin it.
 */
export function stashAge(savedAt: number, now: number): string {
  if (!Number.isFinite(savedAt) || !Number.isFinite(now)) return "";
  const relative = new Intl.RelativeTimeFormat(intlLocale(), { numeric: "auto", style: "narrow" });
  const seconds = Math.max(0, Math.floor((now - savedAt) / 1000));
  // A zero minute reads "this minute"; a zero second is the "now" wanted here.
  if (seconds < 60) return relative.format(0, "second");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return relative.format(-minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return relative.format(-hours, "hour");
  const days = Math.floor(hours / 24);
  if (days < 30) return relative.format(-days, "day");
  const months = Math.floor(days / 30);
  if (months < 12) return relative.format(-months, "month");
  return relative.format(-Math.floor(months / 12), "year");
}
