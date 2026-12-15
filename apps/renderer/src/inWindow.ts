import { subscribeLocale, t } from "./i18n";
/**
 * Whether this page is another Computer's composer page inside this Mac's window (P1a, the
 * single window's helper; apps/desktop/main.ts `desktop.inWindow`). Its door admits only the
 * helper's table (packages/connect/src/helper-table.ts): what it refuses from here (another
 * Computer's layout, terminals, Orchestra's buttons, the voice, the stash, a forced refresh of its
 * catalog, a permission level for a chat made from here) is not shown, as a control that does
 * nothing is not shown. A chat that is there changes its permission level from here. The mirror window («Apri») is not
 * this: it keeps every control.
 */
export function inOtherWindow(): boolean {
  if (typeof window === "undefined") return false;
  return (window as { cadregaDesktop?: { inWindow?: boolean } }).cadregaDesktop?.inWindow === true;
}

/**
 * Whether the keyboard may not send in this composer now (the conductor's rule 8, extended after
 * scene p1a-7): in another Computer's page inside this Mac's window, while a permission waits in
 * this chat (the same state that shows its card, Approvals.tsx: a request of this chat with no
 * questions), Return and ⌘↵ in the field are refused and said, the text stays, and the send button
 * still sends. A digit and Return meant for the permission would otherwise reach that Computer's
 * agent as a message. Decided, the keyboard sends again. This Mac's chats: never.
 */
export function keyboardSendHeld(approvals: ReadonlyArray<{ conversationId: string; questions?: readonly unknown[] }>, conversationId: string | undefined): boolean {
  return inOtherWindow() && !!conversationId && approvals.some((a) => a.conversationId === conversationId && !a.questions?.length);
}

/** What the composer says when it refuses to send from the keyboard (`keyboardSendHeld`). */
export let KEYBOARD_SEND_HELD = t("chat.inWindow.aPermissionRequestIsPendingClickTo");

/**
 * Whether this page serves another Computer: the page inside this Mac's window, or the «Apri»
 * window on it (preload `computer`). What such a page sends there is an attempt sealed on this Mac
 * first (stage 3: attempt.ts, surfaces/memory.ts); this Mac's own pages keep their own path.
 */
export function servesOtherComputer(): boolean {
  if (typeof window === "undefined") return false;
  return !!(window as { cadregaDesktop?: { computer?: string | null } }).cadregaDesktop?.computer;
}

/** The other Computer's name, as this page's helper says it (preload `computer`). */
export function otherComputer(): string {
  const name = typeof window === "undefined" ? undefined : (window as { cadregaDesktop?: { computer?: string | null } }).cadregaDesktop?.computer;
  return name || t("chat.inWindow.theOtherComputer");
}

/** The owning Computer's pin when this page serves another Computer (preload `computerPin`; never displayed on screen). */
export function otherComputerPin(): string | null {
  if (typeof window === "undefined") return null;
  const pin = (window as { cadregaDesktop?: { computerPin?: string | null } }).cadregaDesktop?.computerPin;
  return typeof pin === "string" && pin ? pin : null;
}

/**
 * P5, «la rete cade»: what another Computer's page says while its link is down (its client not
 * connected): the field stays writable and the draft stays where the person sees it. Nothing is
 * sent later by itself: once the link is back the line goes, and the person presses again. One
 * word for both cases the page cannot tell apart, the link down or that Computer's core stopped
 * behind a live link: «non è raggiungibile ora», no state added.
 */
export const notLinkedLine = (name: string) => t("chat.inWindow.isUnreachableRightNowTheDraftStays", { name });

/**
 * What another Computer's page says of a gesture its door did not deliver (packages/connect
 * door.ts): «not received» (503: that Computer did not receive it, whether this Mac's door had no
 * link or its host answered with its core stopped: it may be sent again) or «lost in flight» (502,
 * a deadline, the connection gone: not known). A send through the queue keeps its id, so pressing
 * again never sends twice (`resent`); any other gesture (a permission's answer, a stop) is «da
 * verificare». Undefined for any other error, which is said as it is.
 */
export function undelivered(error: unknown, name: string, what: { resent: boolean; gesture?: string }): string | undefined {
  if (!inOtherWindow()) return undefined;
  if (statusOf(error) === 503) return t("chat.inWindow.isUnreachableRightNowAndDidntReceive", { name, detail: what.resent ? t("chat.inWindow.theDraftStaysHereTryAgainWhen") : t("chat.inWindow.tryAgainWhenItsBack") });
  if (!lostInFlight(error)) return undefined;
  return what.resent
    ? t("chat.inWindow.deliveryUncertainDidntRespondTryAgainIf", { name })
    : t("chat.inWindow.checkDidntRespond", { value: what.gesture ?? t("chat.inWindow.theAction"), name });
}

/**
 * What another Computer's page says when a message added to that Computer's queue was not sent
 * from it (`MessageQueue.send` failed after `queue.add` went: the field is already empty). 503:
 * that Computer did not receive the send, so the row IS in its queue: sent from there. Lost in
 * flight (502): the send may have gone and taken the row out of the queue, or not; only the
 * condition is said, and the queue, once it shows again, says the rest itself. Never «the draft
 * stays here». Undefined on this Mac's pages, and for any other error, which is said as it is.
 */
export function queuedNotSent(error: unknown, name: string): string | undefined {
  if (!inOtherWindow()) return undefined;
  if (statusOf(error) === 503) return t("chat.inWindow.isUnreachableRightNowTheMessageIs", { name });
  if (!lostInFlight(error)) return undefined;
  return t("chat.inWindow.deliveryUncertainIfItsStillInThe");
}

/**
 * Another Computer's launcher (its new chat's page in this window): what a send that went only in
 * part says, for the person to know where things are. Nothing is sent again by itself
 * (`conversation.create` carries no identifier before the wire's fourth version), and the text
 * stays in the field: a new send makes a new chat, as this Mac's launcher does. Not made and not
 * received (503): press again. Not known whether it was made (502, a deadline, the connection
 * gone): look in the sidebar. Made, its message not received (503) or not known: the chat is
 * there, look for it in the sidebar. Undefined on this Mac's pages, and for any other error,
 * which is said as it is.
 */
export function launcherUndelivered(error: unknown, name: string, made: boolean): string | undefined {
  if (!inOtherWindow()) return undefined;
  const status = statusOf(error);
  if (!made) {
    if (status === 503) return undelivered(error, name, { resent: true });
    return lostInFlight(error) ? t("chat.inWindow.itsUnclearWhetherTheChatWasCreated", { name }) : undefined;
  }
  if (status === 503) return t("chat.inWindow.chatCreatedOnTheMessageWasntSent", { name });
  return lostInFlight(error) ? t("chat.inWindow.chatCreatedOnDeliveryIsUncertainCheck", { name }) : undefined;
}

/**
 * Another Computer's launcher: the chat it made, in case the shell did not bring it in front (its
 * catalog not listing it yet, or never: a row out of the bar proves nothing, stage 3): where it is.
 */
export const madeLine = (name: string) => t("chat.inWindow.chatCreatedOnFindItOn", { name, name2: name });

const statusOf = (error: unknown) => (error as { status?: number } | undefined)?.status;
const lostInFlight = (error: unknown) => {
  const status = statusOf(error);
  return status === 502 || status === 504 || error instanceof TypeError || (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"));
};

// Keep the public string bindings in sync for existing importers.
subscribeLocale(() => {
  KEYBOARD_SEND_HELD = t("chat.inWindow.aPermissionRequestIsPendingClickTo");
});
