/**
 * ONE RULE, ONE OWNER (delivery 1, the reading of the recipients, findings 1 and 2): on a page of
 * ANOTHER Computer inside this Mac's window, a consequential control acts only if its ANCHOR has shown
 * the SAME SUBJECT at the SAME PLACE for at least `ARM_MS`, page time against page time. Every command
 * names what was drawn and that Computer's core checks it, so a command FORMED for A never lands on B;
 * but the DOM chooses the control when a press is dispatched, after the person aimed: an update that
 * redraws a list (A's row leaves, B's comes under the pointer) or a band that shows another chat (B's
 * card in the slot where A's was seen) gives the press to a control the person never saw there.
 *
 * - The ANCHOR of a control is the nearest node marked with its subject (`data-arm`, `armAnchor`): a
 *   row of a job, a request's card, a queued message, a band of the composer page for its own buttons.
 *   Its SUBJECT is what it shows (the job as drawn with its stop subject, a request's id in its chat,
 *   the chat a band's slot shows: never who has the keys). Its PLACE is its box in the page, rounded,
 *   and whether it is drawn at all: a row moved because another left, a card pushed by another, a
 *   scroll, a fold opening above it, a band shown again are all a new place.
 * - A CONSEQUENTIAL control is one whose press sends a command to that Computer's core or lets go of
 *   something held; it is marked (`data-arm-control`, `armControl`), on the button or on a node whose
 *   every button is one (a permission's card). Opening, folding, menus that only show, focus,
 *   scrolling and typing are not.
 * - THE CLOCK: each anchor's subject and place are measured whenever the page changes (a mutation, a
 *   scroll, a resize, an animation, the page shown again) and again at the person's press; the time is
 *   `performance.now()` when the anchor was last seen with a new subject or at a new place. A press
 *   (its pointerdown) on a control whose anchor has been still for less than `ARM_MS` is refused, and
 *   so is its click; a click whose control, anchor or subject is not the one its press began on, or
 *   whose anchor changed between the press and the release, too. A keyboard's or an accessibility
 *   activation (a click with no press) is checked when it comes.
 * - REFUSED: nothing is sent (the click goes nowhere: no handler, no default) and the page SAYS it
 *   where the person is looking: the gate fires `ARM_REFUSED` at the control, and the anchor's owner
 *   says it (a row on its said slot, «moved»; a band above its field).
 * - Only on a page of another Computer (attach.ts `onAnotherComputer`): this Mac's pages install
 *   nothing, and their marks are inert attributes.
 * - For the window scenes' readers (check-p3-page.ts, check-t1-page.ts), which see the DOM only: the
 *   body says the gate is on (`data-arming`), and an anchor still for `ARM_MS` says so (`data-armed`).
 */
import { useEffect } from "react";
import { onAnotherComputer } from "../attach";

export const ARM_MS = 400;
export const ARM_ANCHOR = "data-arm";
export const ARM_CONTROL = "data-arm-control";
export const ARM_ARMED = "data-armed";
/** On the body (`data-arming`) while the gate is on. */
export const ARM_ON = "arming";
export const ARM_REFUSED = "cadrega-arm-refused";

/** An anchor's mark: the subject it shows. */
export const armAnchor = (subject: string) => ({ [ARM_ANCHOR]: subject });
/** A consequential control's mark (or a node whose every button is one). */
export const armControl = { [ARM_CONTROL]: "" } as const;

type Seen = { subject: string; x: number; y: number; drawn: boolean; since: number };
type Press = { control: Element; anchor: Element; subject: string; ok: boolean; said: boolean };

export interface Arming {
  /** Measure every anchor now: a new subject or a new place restarts its clock. */
  measure(): void;
  /** Whether `anchor` has shown its subject at its place for `ARM_MS`, measured now. */
  armed(anchor: Element): boolean;
  /** Every anchor's clock restarted (the page shown again: what is on screen is new to the person). */
  reset(): void;
  stop(): void;
}

/** What a press may activate: a button, a link, a menu item. */
const ACTIVATABLE = "button, a[href], [role='button'], [role='menuitem'], input[type='submit'], input[type='button']";

let installed: Arming | null = null;

/** The gate of this document, installed once on a page of another Computer; null on this Mac's pages. */
export function armingGate(): Arming | null {
  if (typeof document === "undefined") return null;
  if (!installed && onAnotherComputer()) installed = installArming(document);
  return installed;
}

/**
 * A page of another Computer's gate (nothing on this Mac's pages): installed once, and every anchor's
 * clock restarted when the shell shows the page again (what is on screen is new to the person).
 */
export function useArming(visible = true) {
  const gate = armingGate();
  useEffect(() => {
    if (visible) gate?.reset();
  }, [gate, visible]);
}

export function installArming(doc: Document, now: () => number = () => performance.now(), view: Window & typeof globalThis = doc.defaultView as Window & typeof globalThis): Arming {
  const seen = new Map<Element, Seen>();
  let press: Press | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;
  let quiet = 0;
  doc.body.dataset[ARM_ON] = "1";

  const drawnOf = (el: Element) => {
    const check = (el as Element & { checkVisibility?: (o?: object) => boolean }).checkVisibility;
    return typeof check === "function" ? check.call(el, { visibilityProperty: true }) : true;
  };
  const measure = (at = now()) => {
    let changed = false;
    const live = new Set<Element>();
    for (const el of doc.querySelectorAll(`[${ARM_ANCHOR}]`)) {
      live.add(el);
      const r = el.getBoundingClientRect();
      const subject = el.getAttribute(ARM_ANCHOR) ?? "";
      const x = Math.round(r.x),
        y = Math.round(r.y),
        drawn = drawnOf(el);
      const was = seen.get(el);
      if (!was || was.subject !== subject || was.x !== x || was.y !== y || was.drawn !== drawn) {
        seen.set(el, { subject, x, y, drawn, since: at });
        if (el.hasAttribute(ARM_ARMED)) el.removeAttribute(ARM_ARMED);
        changed = true;
      }
    }
    for (const el of [...seen.keys()]) if (!live.has(el)) seen.delete(el);
    arm(at);
    return changed;
  };
  /** Marks the anchors still for ARM_MS (for the readers), and waits for the next to be. */
  const arm = (at: number) => {
    clearTimeout(timer);
    let next = Infinity;
    for (const [el, s] of seen) {
      const due = s.since + ARM_MS;
      if (due <= at) {
        if (!el.hasAttribute(ARM_ARMED)) el.setAttribute(ARM_ARMED, "");
      } else next = Math.min(next, due);
    }
    // Early by a fraction of a millisecond, it measures again and waits the rest.
    if (next !== Infinity) timer = setTimeout(() => measure(), Math.max(0, next - at));
  };
  const armed = (anchor: Element) => {
    const s = seen.get(anchor);
    return !!s && s.drawn && now() - s.since >= ARM_MS;
  };
  /** A change may go on for a few frames (an animation, a layout settling): measured each frame until quiet. */
  const settle = () => {
    quiet = 0;
    if (frame) return;
    const tick = () => {
      frame = 0;
      quiet = measure() ? 0 : quiet + 1;
      if (quiet < 2) frame = view.requestAnimationFrame(tick);
    };
    frame = view.requestAnimationFrame(tick);
  };
  const changed = () => {
    measure();
    settle();
  };

  const observer = new view.MutationObserver((records) => {
    // The gate's own marks change nothing.
    if (records.every((r) => r.type === "attributes" && r.attributeName === ARM_ARMED)) return;
    changed();
  });
  observer.observe(doc.body, { subtree: true, childList: true, attributes: true, characterData: true });

  const controlOf = (event: Event) => {
    const target = event.target as Element | null;
    const hit = typeof target?.closest === "function" ? target.closest(ACTIVATABLE) : null;
    return hit && hit.closest(`[${ARM_CONTROL}]`) ? hit : null;
  };
  const anchorOf = (control: Element) => control.closest(`[${ARM_ANCHOR}]`);
  const refuse = (control: Element, anchor: Element) =>
    control.dispatchEvent(new view.CustomEvent(ARM_REFUSED, { bubbles: true, detail: { subject: anchor.getAttribute(ARM_ANCHOR) } }));
  const stopIt = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const down = (event: Event) => {
    const control = controlOf(event);
    const anchor = control && anchorOf(control);
    if (!control || !anchor) {
      press = null;
      return;
    }
    measure();
    const ok = armed(anchor);
    press = { control, anchor, subject: anchor.getAttribute(ARM_ANCHOR) ?? "", ok, said: !ok };
    if (!ok) refuse(control, anchor);
  };
  const click = (event: Event) => {
    const control = controlOf(event);
    const anchor = control && anchorOf(control);
    if (!control || !anchor) return;
    measure();
    const subject = anchor.getAttribute(ARM_ANCHOR) ?? "";
    const fromPress = (event as MouseEvent).detail > 0;
    const ok = fromPress
      ? !!press && press.ok && press.control === control && press.anchor === anchor && press.subject === subject && armed(anchor)
      : armed(anchor);
    const said = !!press && press.said && press.anchor === anchor;
    press = null;
    if (ok) return;
    stopIt(event);
    if (!said) refuse(control, anchor);
  };
  const capture = { capture: true } as const;
  const passive = { capture: true, passive: true } as const;
  doc.addEventListener("pointerdown", down, capture);
  doc.addEventListener("click", click, capture);
  doc.addEventListener("scroll", changed, passive);
  for (const kind of ["transitionrun", "transitionend", "animationstart", "animationend"]) doc.addEventListener(kind, settle, passive);
  view.addEventListener("resize", changed, passive);
  measure();

  const api: Arming = {
    measure: () => void measure(),
    armed: (anchor) => {
      measure();
      return armed(anchor);
    },
    reset() {
      const at = now();
      for (const s of seen.values()) s.since = at;
      for (const el of seen.keys()) if (el.hasAttribute(ARM_ARMED)) el.removeAttribute(ARM_ARMED);
      arm(at);
    },
    stop() {
      observer.disconnect();
      clearTimeout(timer);
      if (frame) view.cancelAnimationFrame(frame);
      doc.removeEventListener("pointerdown", down, capture);
      doc.removeEventListener("click", click, capture);
      doc.removeEventListener("scroll", changed, passive);
      for (const kind of ["transitionrun", "transitionend", "animationstart", "animationend"]) doc.removeEventListener(kind, settle, passive);
      view.removeEventListener("resize", changed, passive);
      delete doc.body.dataset[ARM_ON];
      if (installed === api) installed = null;
    },
  };
  return api;
}

/**
 * bot-remoto (REVISION 3): a gesture that is no press (a key, a form's submit) on a consequential
 * control of another Computer's page acts only as its press would: under a control mark, only once
 * the anchor has shown its subject at its place for `ARM_MS`. Refused, the control hears
 * `ARM_REFUSED` as a refused press does, and the caller does nothing. This Mac's pages (no gate), a
 * node under no control mark or no anchor: always.
 */
export function armedFor(node: Element | null): boolean {
  const gate = armingGate();
  if (!gate || !node || !node.closest(`[${ARM_CONTROL}]`)) return true;
  const anchor = node.closest(`[${ARM_ANCHOR}]`);
  if (!anchor || gate.armed(anchor)) return true;
  const view = node.ownerDocument?.defaultView;
  if (view) node.dispatchEvent(new view.CustomEvent(ARM_REFUSED, { bubbles: true, detail: { subject: anchor.getAttribute(ARM_ANCHOR) } }));
  return false;
}

/**
 * The owner of an anchor says a refused press (`ARM_REFUSED`): the handler gets it once per press,
 * and the event goes no further (an anchor inside another, a row inside a band, says it once).
 */
export function onArmRefused(node: Element | null, say: () => void): () => void {
  if (!node) return () => {};
  const heard = (event: Event) => {
    event.stopPropagation();
    say();
  };
  node.addEventListener(ARM_REFUSED, heard);
  return () => node.removeEventListener(ARM_REFUSED, heard);
}
