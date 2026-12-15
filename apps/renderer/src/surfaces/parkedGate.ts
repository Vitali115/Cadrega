import type { DOMAttributes, SyntheticEvent } from "react";

/**
 * «A parked footer starts no new action», in one place: the composer surface's box of a chat
 * (ComposerSurface.tsx `ChatBox`) takes, while that chat is not in front, a capture handler for
 * each React event that starts a person's new gesture, and stops it there: neither its handlers
 * nor its default run. A person's gesture only: the events the browser raises (`isTrusted`, what
 * the window's input sends the page through the DevTools protocol among them). An event a script
 * of the page raises is no gesture, and passes as it did before the gate (a scene emptying every
 * draft with an `input` event, the conductor's decision of 23 November). React carries an event
 * raised inside a portal through the React tree, so this reaches whatever the footer draws over
 * the page too, written with or without `useFrontOnly`, today or later; the box itself is inert
 * already.
 *
 * Only the start of a gesture is stopped. Its end goes on (a release, a cancelled pointer, a lost
 * capture, a key let go, a drag's end): a press that began in front and ends after the switch
 * reaches whoever holds it, and is never left open; the click it would make is stopped, so the
 * press ends as cancelled. A file chooser's answer is such an end too: only a click in front opens
 * one, so the files chosen in it reach their footer even if the chat went behind meanwhile. Work
 * already under way (a send waiting for its answer, an upload) is no event, and goes on. The
 * footer in front gets nothing from here: no handler at all. What it does not stop: focus and the
 * wheel, which start nothing.
 *
 * What it does not see: listeners added to the document or the window, which are not React's.
 * Those go through `useFrontOnly` or say why not (composerSession.ts, surfaces/frontOnly.test.ts).
 */
export const GESTURE_STARTS = [
  "onPointerDownCapture",
  "onMouseDownCapture",
  "onTouchStartCapture",
  "onClickCapture",
  "onAuxClickCapture",
  "onDoubleClickCapture",
  "onContextMenuCapture",
  "onKeyDownCapture",
  "onKeyPressCapture",
  "onBeforeInputCapture",
  "onInputCapture",
  "onChangeCapture",
  "onSubmitCapture",
  "onPasteCapture",
  "onCutCapture",
  "onDragStartCapture",
  "onDropCapture",
] as const satisfies ReadonlyArray<keyof DOMAttributes<HTMLDivElement>>;

type Gate = Partial<Pick<DOMAttributes<HTMLDivElement>, (typeof GESTURE_STARTS)[number]>>;

const stop = (event: SyntheticEvent) => {
  // Raised by a script, not by the person: no gesture, it passes.
  if (!event.nativeEvent.isTrusted) return;
  // The files chosen in a chooser opened in front: the end of that gesture, not a new one.
  const target = event.target as { type?: unknown; tagName?: unknown };
  if (target.tagName === "INPUT" && target.type === "file" && (event.type === "change" || event.type === "input")) return;
  event.stopPropagation();
  event.preventDefault();
};
const PARKED: Gate = Object.fromEntries(GESTURE_STARTS.map((name) => [name, stop]));
const FRONT: Gate = {};

/** The box's gate: nothing in front; parked, every gesture's start stopped (see above). */
export function parkedGate(front: boolean): Gate {
  return front ? FRONT : PARKED;
}
