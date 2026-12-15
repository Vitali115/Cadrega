import { subscribeLocale, t } from "./i18n";
import { shownStopTarget, type QueuedMessage, type StopAnswer, type StopTarget } from "@cadrega/contracts";

/**
 * What a Stop names on wire 4 (packages/contracts/src/continuity.ts `StopTarget`), taken from the
 * thing the control was drawn for, at the moment it was drawn: a press acts on that object, never on
 * whatever the chat holds when the request lands (stage 3, point 7).
 */

/** The composer's Stop: the run it shows, else the residual work the core published as one turn's. None: not armed. */
export const composerStopTarget = (conversation: { runId?: string | null; backgroundTurnId?: string } | undefined): StopTarget | undefined =>
  conversation ? shownStopTarget(conversation) : undefined;

/**
 * What the composer's Stop names, from the chat as drawn: one press stops what one press stopped on
 * the line before wire 4 (161a14ab's `run.cancel` of the chat), each part by its own target. A run
 * shown: that run. The chat idle with chats it started at work («Ferma le chat avviate»): those chats
 * (`orchestra.stopStarted`, at every level, never the chat itself; the page inside this Mac's window
 * may send it for its own chat), naming the chat's last turn AS DRAWN (`lastTurnId`, published by the
 * core): the core refuses the press once the chat has moved on, and stops nothing. No last turn
 * published: that part is not armed. And the residual work of one turn when the core published it as
 * provably that turn's (`backgroundTurnId`). Undefined: nothing named, the Stop is off.
 */
export type ComposerStop = { children?: { turnId: string }; target?: StopTarget };
export function composerStop(
  conversation: { runId?: string | null; backgroundTurnId?: string; lastTurnId?: string } | undefined,
  { stoppingChats }: { stoppingChats: boolean },
): ComposerStop | undefined {
  if (!conversation) return undefined;
  const target = shownStopTarget(conversation);
  const children = !conversation.runId && stoppingChats && conversation.lastTurnId ? { turnId: conversation.lastTurnId } : undefined;
  return children || target ? { ...(children ? { children } : {}), ...(target ? { target } : {}) } : undefined;
}

/** «Ferma le chat avviate» refused because the chat moved on since it was drawn (the core's `state`): said so, and redrawn. */
export let STOP_CHANGED = t("composer.stopSubject.theChatChangedCheckAgain");
export const chatMovedOn = (error: unknown) => {
  const refused = error as { status?: unknown; code?: unknown } | null;
  return refused?.status === 409 && refused.code === "state";
};

/**
 * A row's Stop: only a row being sent, by its id and the revision of THAT «sending» transition, so a
 * Stop meant for its first admission can never stop a second admission of the same row. A row still
 * only queued has no admission to stop: it offers «Rimuovi» instead.
 */
export function admissionTarget(row: Pick<QueuedMessage, "id" | "state" | "sendingRevision">): StopTarget | undefined {
  return row.state === "sending" && row.sendingRevision ? { kind: "admission", queueId: row.id, sendingRevision: row.sendingRevision } : undefined;
}

/** Said beside a Stop not armed: what it waits for. */
export let STOP_WAITS = t("composer.stopSubject.stopBecomesAvailableOnceTheTurnThat");
export let STOP_ROW = t("chat.shared.stop");
export let REMOVE_ROW = t("composer.stopSubject.remove");

/** The words of a Stop's answer, as the contract names them. */
export function stopAnswerLine(answer: StopAnswer | undefined): string {
  switch (answer?.stop) {
    case "already":
      return t("composer.stopSubject.alreadyStopping");
    case "gone":
      return t("composer.stopSubject.thatJobIsNoLongerRunning");
    case "unavailable":
      return t("composer.stopSubject.targetedStopUnavailableTheRemainingWorkSpans");
    default:
      return t("composer.stopSubject.stopRequested");
  }
}

// Keep the public string bindings in sync for existing importers.
subscribeLocale(() => {
  STOP_CHANGED = t("composer.stopSubject.theChatChangedCheckAgain");
  STOP_WAITS = t("composer.stopSubject.stopBecomesAvailableOnceTheTurnThat");
  STOP_ROW = t("chat.shared.stop");
  REMOVE_ROW = t("composer.stopSubject.remove");
});
