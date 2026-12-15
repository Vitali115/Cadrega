import type { Approval } from "@cadrega/contracts";

/**
 * The rule for answering a permission outside its chat (the pill, the island):
 * one rule, read by both. Moved here from pillModel.ts as it was, so that the
 * island can read it without the pill's model and what that imports.
 */

/** The most a permission may say to be answered in the pill, where it is then shown whole. */
export const INLINE_REQUEST = { chars: 240, lines: 3 };

/**
 * What the chat's own approval card shows of a permission (PermissionCard.tsx), untruncated and
 * exactly as it is (never trimmed or normalised: a trailing no-break space can be part of a
 * name): its resource when it is not the detail itself, then its detail (a command, as code).
 * `whole`: short enough to be shown whole in the pill, 240 characters and three lines at most,
 * counted on the raw text. `fits`: whole and plainly readable, so that it may be allowed or
 * refused there: no whitespace but ordinary spaces and line breaks, none at either end; no
 * invisible format or control character (Unicode Cf, Cc but the line break: direction controls,
 * zero-width characters, the BOM), which could reorder or hide what is shown. Whole but not
 * plain, it is shown and only opened. Otherwise the pill only opens its chat, to decide there:
 * never a «Consenti» beside text the person cannot see in full as it is (the owner, 15 November
 * 2026). An ask's own summary is cut at 160 characters by the core and is never what is allowed.
 */
export function fullRequest(approval: Pick<Approval, "detail" | "resource">) {
  const detail = approval.detail ?? "";
  const resource = approval.resource ?? "";
  const parts = [...(resource && resource !== detail ? [{ text: resource, code: false }] : []), ...(detail ? [{ text: detail, code: true }] : [])];
  const chars = parts.reduce((n, p) => n + p.text.length, 0);
  const lines = parts.reduce((n, p) => n + p.text.split("\n").length, 0);
  const plain = parts.every((p) => !/^\s|\s$/.test(p.text) && !/[^\S \n]/.test(p.text) && !/[\p{Cf}\p{Cc}]/u.test(p.text.replace(/\n/g, "")));
  const whole = chars <= INLINE_REQUEST.chars && lines <= INLINE_REQUEST.lines;
  return { parts, whole, fits: plain && whole };
}

/** How long «Consenti» must itself have been on screen, unchanged, before it takes a click (ConsentButton.tsx). */
export const CONSENT_ARM_MS = 500;
/** The permission each place (a chat's row in the pill) shows now: its id and its exact text. */
const consentDrawn = new Map<string, { id: string; text: string }>();
/** A permission drawn in a place, as it is drawn: what its buttons may answer. Called as the row is drawn; its id back. */
export function consentShown(where: string, id: string, text: string) {
  consentDrawn.set(where, { id, text });
  return id;
}
/** Whether this permission is still the one drawn there, unchanged: a button resolves only its own. */
export function consentShownNow(where: string, id: string, text: string) {
  const was = consentDrawn.get(where);
  return !!was && was.id === id && was.text === text;
}

/**
 * Whether this page is in sight: its document visible. (A window out of sight that the page
 * cannot tell, the native shell's `away`, is given by the place that knows it: useArming's
 * `inSight`.)
 */
export function pageInSight() {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

/** When the page last came back into sight (0 while it never left): arming counts from there. */
let shownSince = 0;
if (typeof document !== "undefined" && typeof document.addEventListener === "function")
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") shownSince = Date.now();
  });
export function pageShownSince() {
  return shownSince;
}
