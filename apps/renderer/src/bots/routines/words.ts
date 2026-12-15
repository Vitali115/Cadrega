import type { Client } from "@cadrega/client";
import type { RoutineAction, RoutineRunState } from "@cadrega/contracts";
import { intlLocale, t } from "../../i18n";

const RUN_STATE_KEYS: Record<RoutineRunState, `bots.routines.runState.${RoutineRunState}`> = {
  waiting: "bots.routines.runState.waiting",
  running: "bots.routines.runState.running",
  delivered: "bots.routines.runState.delivered",
  silent: "bots.routines.runState.silent",
  failed: "bots.routines.runState.failed",
  interrupted: "bots.routines.runState.interrupted",
  missed: "bots.routines.runState.missed",
  skipped: "bots.routines.runState.skipped",
  expired: "bots.routines.runState.expired",
};

export const routineRunStateLabel = (state: RoutineRunState) => t(RUN_STATE_KEYS[state]);

/** The dot beside a routine and a run: green delivered, grey quiet, yellow «manca qualcosa», red failed. */
export const RUN_TONE: Record<RoutineRunState, string> = {
  waiting: "is-wait",
  running: "is-wait",
  delivered: "is-ok",
  silent: "is-idle",
  failed: "is-bad",
  interrupted: "is-warn",
  missed: "is-warn",
  skipped: "is-warn",
  expired: "is-warn",
};

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const hm = (d: Date) => d.toLocaleTimeString(intlLocale(), { hour: "numeric", minute: "2-digit" });

/** «oggi 18:30», «domani 9:04», «lun 9:00», «3 dic 9:00». */
export function nextWords(ms: number, now = new Date()) {
  const d = new Date(ms);
  if (sameDay(d, now)) return t("bots.routines.todayAt", { time: hm(d) });
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (sameDay(d, tomorrow)) return t("bots.routines.tomorrowAt", { time: hm(d) });
  if (ms - now.getTime() < 6 * 86_400_000) return `${d.toLocaleDateString(intlLocale(), { weekday: "short" })} ${hm(d)}`;
  return `${d.toLocaleDateString(intlLocale(), { day: "numeric", month: "short" })} ${hm(d)}`;
}
/** «Oggi 9:04», «Ven 9:02», «3 dic 9:00»: when a run happened. */
export function whenWords(ms: number, now = new Date()) {
  const d = new Date(ms);
  if (sameDay(d, now)) return t("bots.routines.todayCapAt", { time: hm(d) });
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) return t("bots.routines.yesterdayCapAt", { time: hm(d) });
  const day = now.getTime() - ms < 6 * 86_400_000 ? d.toLocaleDateString(intlLocale(), { weekday: "short" }) : d.toLocaleDateString(intlLocale(), { day: "numeric", month: "short" });
  return `${day.charAt(0).toUpperCase()}${day.slice(1)} ${hm(d)}`;
}

/** The person's gestures: sospendi, riprendi, esegui ora, elimina, annulla. Errors reach the app's notice. */
export async function routineAction(client: Client, conversationId: string, routineId: string, action: RoutineAction["action"]) {
  try {
    await client.request({ method: "routine.action", conversationId, routineId, action });
    return true;
  } catch (error) {
    client.error.set(error instanceof Error ? error.message : String(error));
    return false;
  }
}
