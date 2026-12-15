import { intlLocale, t } from "./i18n";
/** When a usage limit resets, in local time: "Resets at 01:20", with the day when it is not today. */
export function resetLabel(resetAt: number, now = Date.now()) {
  const at = new Date(resetAt);
  const time = at.toLocaleTimeString(intlLocale(), {
    hour: "2-digit",
    minute: "2-digit",
  });
  const when =
    at.toDateString() === new Date(now).toDateString()
      ? time
      : `${at.toLocaleDateString(intlLocale(), { weekday: "short", day: "numeric", month: "short" })} ${time}`;
  return resetAt <= now ? t("chat.resetLabel.theLimitResetAt", { when }) : t("chat.resetLabel.resetsAt", { when });
}
