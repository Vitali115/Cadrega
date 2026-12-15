import { t } from "./i18n";

/**
 * Delivery 3, the words of another Computer's browser said from this window, in a module of their
 * own (no import that touches the page's window: the viewer and the servers' rows both read them).
 */

/** Where that Computer's switch is turned on, said when it is off (the viewer's card, the servers' «Apri»). */
export const switchOffWords = (name: string) => t("browser.remote.switchOff", { name });

/** A press on a row that moved under it (the arming gate's refusal): the same words as orchestraChats.ts `LIST_MOVED`. */
export const rowMovedWords = () => t("browser.remote.rowMoved");

/** Compatibility string export for callers that still read `ROW_MOVED` as a string. */
export const ROW_MOVED = t("browser.remote.rowMoved");
