import { intlLocale, subscribeLocale, t } from "./i18n";
import type { ChatPresence, OrchestraAsk, OrchestraScore, TurnFailure } from "@cadrega/contracts";

/**
 * The words Orchestra's pages say a started chat's state with, one per thing and the same in
 * the three places that list chats (the sidebar's menu, the activity panel, the Subagenti tab).
 * They follow the design the owner chose on 15 November 2026 (.test-data/design-orchestra,
 * `vocab.mjs` and `kit.mjs`), which the native shell follows too: where the pages and the menu
 * said a thing two ways, the shorter, or the one that says more, was kept. Changing a word here
 * means changing it in the shell (crates/sidebar/src/orchestra.rs) as well.
 */

export type ChatState = NonNullable<ChatPresence["state"]>;

/** One word per state, capitalised as it starts a line. */
export const STATE_WORD: Record<ChatState, string> = {
  get running() { return t("chat.shared.runningLabelAltAlt"); },
  get queued() { return t("orchestra.orchestraWords.queued"); },
  get waiting() { return t("orchestra.orchestraWords.waitingForItsChats"); },
  get approval() { return t("orchestra.orchestraWords.needsAReply"); },
  get completed() { return t("orchestra.orchestraWords.finished"); },
  get failed() { return t("orchestra.orchestraWords.failed"); },
  get interrupted() { return t("orchestra.orchestraWords.stopped"); },
  get idle() { return t("orchestra.orchestraWords.inactive"); },
  get detached() { return t("orchestra.orchestraWords.detached"); },
};

/** A fork's memory of a chat that stayed with the original: the state it had, in the past. */
export const MEMORY_WORD: Record<ChatState, string> = {
  get running() { return t("orchestra.orchestraWords.wasRunning"); },
  get queued() { return t("orchestra.orchestraWords.wasQueued"); },
  get waiting() { return t("orchestra.orchestraWords.wasWaitingForItsChats"); },
  get approval() { return t("orchestra.orchestraWords.neededAReply"); },
  get completed() { return t("orchestra.orchestraWords.finished"); },
  get failed() { return t("orchestra.orchestraWords.failed"); },
  get interrupted() { return t("orchestra.orchestraWords.stopped"); },
  get idle() { return t("orchestra.orchestraWords.inactive"); },
  get detached() { return t("orchestra.orchestraWords.detached"); },
};

/** A time of day: «18:20». */
const clock = (at: number) => new Date(at).toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit" });

/**
 * Why a started chat failed, as the native menu says it: shorter, and with the account by name
 * where the provider has more than one («limite d'uso di Lavoro, si azzera alle 18:20»).
 */
export function failureWord(failure: TurnFailure, account?: string, now = Date.now()) {
  switch (failure.class) {
    case "usage_limit": {
      const whose = account ? t("orchestra.orchestraWords.usageLimit", { account }) : t("orchestra.orchestraWords.usageLimitReached");
      if (!failure.resetAt) return whose;
      const sameDay = new Date(failure.resetAt).toDateString() === new Date(now).toDateString();
      const when = sameDay
        ? t("chat.shared.at", { ora: clock(failure.resetAt) })
        : t("orchestra.orchestraWords.at", { value: new Date(failure.resetAt).toLocaleDateString(intlLocale(), { weekday: "short", day: "numeric", month: "short" }), clock: clock(failure.resetAt) });
      return failure.resetAt > now ? t("orchestra.orchestraWords.resets", { whose, when }) : t("orchestra.orchestraWords.reset", { whose, when });
    }
    case "rate_limit":
      return t("orchestra.orchestraWords.providerBusyTryAgain");
    case "context_limit":
      return t("orchestra.orchestraWords.noLongerFitsInContext");
    case "auth":
      return t("orchestra.orchestraWords.accountNeedsYourAttention");
    case "transport":
      return t("orchestra.orchestraWords.connectionLost");
    default:
      return t("orchestra.orchestraWords.providerError");
  }
}

/** «ferma da 12 min», «ferma da 2 h»: how long it has shown no step. */
export function stalledWord(sinceMs: number) {
  const minutes = Math.max(1, Math.floor(sinceMs / 60_000));
  return minutes < 60 ? t("orchestra.orchestraWords.idleForMin", { minutes }) : t("orchestra.orchestraWords.idleForH", { floor: Math.floor(minutes / 60) });
}

/**
 * What a chat asks, in a line under its title: the question alone (it stands under «Per te»
 * already), a permission said as one.
 */
export function askWord(ask: Pick<OrchestraAsk, "kind" | "question">) {
  const what = ask.question?.trim();
  if (ask.kind === "permission") return what ? t("chat.shared.requestsPermission", { what }) : t("chat.shared.requestsPermissionLabel");
  return what || t("chat.shared.needsAReply");
}

/** Its starter's agent was asked first and may still answer. */
export let OFFERED = t("orchestra.orchestraWords.theAgentCanAlsoReply");

/** A score's task not started yet: what it waits for, or why it will not start. */
export function taskWord(score: OrchestraScore, task: OrchestraScore["tasks"][number]) {
  const title = (id: string) => `«${score.tasks.find((t) => t.id === id)?.title ?? id}»`;
  if (task.state === "skipped") return task.skippedFor ? t("orchestra.orchestraWords.startsIfSucceeds", { title: title(task.skippedFor) }) : t("orchestra.orchestraWords.wontStart");
  return task.needs.length ? t("orchestra.orchestraWords.waitingFor", { map: task.needs.map(title).join(", ") }) : t("orchestra.orchestraWords.aboutToStart");
}

/** «25 min», «1 h 5 min», «40 s»: how long a whole work took. */
export function durationWords(ms: number) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return `${Math.max(1, Math.round(ms / 1000))} s`;
  const h = Math.floor(minutes / 60),
    m = minutes % 60;
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${minutes} min`;
}

/** «in 18m», «in 48s», «in 1h 2m»: how long a finished chat took, without the seconds past a minute. */
export function tookWords(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(seconds / 3600),
    m = Math.floor((seconds % 3600) / 60);
  return h ? `in ${h}h ${m}m` : m ? `in ${m}m` : `in ${seconds}s`;
}

/** «2 subagenti», «1 processo», «3 chat al lavoro»: one count, its word. */
export const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// Keep the public string bindings in sync for existing importers.
subscribeLocale(() => {
  OFFERED = t("orchestra.orchestraWords.theAgentCanAlsoReply");
});
