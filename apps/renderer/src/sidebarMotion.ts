/**
 * The sidebar's motion (the guideline's table, r9-sidebar/activity.css «ANIMATION TIMES»): one
 * curve and its times, as constants the pages read, and the CSS custom properties the
 * stylesheet's transitions read from them (`motionVars`), so each time lives here only.
 *
 * Interruption: every motion starts from where things are drawn and cancels the one running;
 * nothing queues, nothing waits, nothing jumps to its end first.
 */
import type { CSSProperties } from "react";

/** The one curve, for every motion of the sidebar. */
export const EASE = "cubic-bezier(0.25, 0.8, 0.3, 1)";
/** The times, in ms. */
export const T = {
  /** A 3×3 square born in its place, after `bornDelay`. */
  born: 180,
  bornDelay: 60,
  /** A square leaving. */
  leave: 150,
  /** A row lifted in place: it becomes a card. */
  lift: 120,
  /** After the lift, before the trip: the gap opens first. */
  gap: 40,
  /** The rows round it open and close, and the card travels. */
  travel: 260,
  /** It is put down; the counts change. */
  land: 180,
  /** A chat opened becomes the card. */
  card: 120,
  /** Reduced motion: what would move fades. */
  quiet: 150,
  /** A group or a deck opens or closes; its chevron turns. */
  group: 220,
  /** A group's count, shown only while it is closed. */
  count: 180,
  /** Read chats wait for this much rest before they leave Completate, together. */
  rest: 350,
  /** A change of state shows in the row first; the trip begins after it. */
  slot: 220,
  /** Projects ⇄ Activity: the lists slide a list's width. */
  slide: 220,
} as const;

/** The stylesheet's transitions take their curve and times from here (sidebar.css). */
export const motionVars = {
  "--sb-ease": EASE,
  "--sb-t-group": `${T.group}ms`,
  "--sb-t-slide": `${T.slide}ms`,
  "--sb-t-count": `${T.count}ms`,
  "--sb-t-born": `${T.born}ms`,
  "--sb-t-born-delay": `${T.bornDelay}ms`,
  "--sb-t-leave": `${T.leave}ms`,
  "--sb-t-quiet": `${T.quiet}ms`,
} as CSSProperties;

export const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The id a moving animation carries, so the next change cancels it and only it. */
const MOVE = "sb-move";

/** Where each `[data-flip]` row is drawn now, mid-motion included, from the top of `root`. */
export function drawnTops(root: HTMLElement): Map<string, number> {
  const top = root.getBoundingClientRect().top;
  const out = new Map<string, number>();
  for (const el of root.querySelectorAll<HTMLElement>("[data-flip]")) out.set(el.dataset.flip!, el.getBoundingClientRect().top - top);
  return out;
}

/** How a change moves: fully, only fading (reduced motion), or not at all. */
export type MotionMode = "full" | "quiet" | "none";

/**
 * Moves the rows of `root` from where they were drawn (`before`) to where the new layout puts
 * them, as one timeline from `delay`: the rows in `moved` are lifted (a card in the fork's tone,
 * `T.lift`), the others slide aside (`T.travel`, from `T.lift`), the moved ones travel
 * (`T.travel`, from `T.lift + T.gap`) and are put down (`T.land`). Returns when they will land
 * (ms from now), 0 when nothing moves.
 */
export function moveRows(root: HTMLElement, before: Map<string, number>, moved: ReadonlySet<string>, delay: number, mode: MotionMode): number {
  for (const el of root.querySelectorAll<HTMLElement>("[data-flip]"))
    for (const a of el.getAnimations()) if (a.id === MOVE) a.cancel();
  if (mode === "none") return 0;
  const tag = (a: Animation) => ((a.id = MOVE), a);
  const top = root.getBoundingClientRect().top;
  let lands = 0;
  for (const el of root.querySelectorAll<HTMLElement>("[data-flip]")) {
    const key = el.dataset.flip!;
    const was = before.get(key);
    const isMoved = moved.has(key);
    if (mode === "quiet") {
      if (isMoved) {
        tag(el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: T.quiet, delay, easing: EASE, fill: "backwards" }));
        lands = Math.max(lands, delay + T.quiet);
      }
      continue;
    }
    if (was === undefined) continue;
    const dy = was - (el.getBoundingClientRect().top - top);
    if (!isMoved) {
      if (Math.abs(dy) >= 0.5)
        tag(el.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: T.travel, delay: delay + T.lift, easing: EASE, fill: "backwards" }));
      continue;
    }
    const total = T.lift + T.gap + T.travel;
    const active = el.classList.contains("is-active");
    // The open chat keeps its card's ground; another is lifted into the fork's tone.
    const ground = active ? "var(--sb-deck-top)" : "var(--sb-deck-fork)";
    const rest = active ? "var(--sb-deck-top)" : "transparent";
    el.classList.add("is-flying");
    const trip = tag(
      el.animate(
        [
          { transform: `translateY(${dy}px)`, backgroundColor: rest, offset: 0 },
          { transform: `translateY(${dy}px)`, backgroundColor: ground, offset: T.lift / total },
          { transform: `translateY(${dy}px)`, backgroundColor: ground, offset: (T.lift + T.gap) / total, easing: EASE },
          { transform: "none", backgroundColor: ground, offset: 1 },
        ],
        { duration: total, delay, fill: "backwards" },
      ),
    );
    const down = () => {
      el.classList.remove("is-flying");
      if (!active) tag(el.animate([{ backgroundColor: ground }, { backgroundColor: rest }], { duration: T.land, easing: EASE }));
    };
    trip.finished.then(down, () => el.classList.remove("is-flying"));
    lands = Math.max(lands, delay + total);
  }
  return lands;
}

/** The open chat becomes the card: its ground comes in; the old card has lost its own at once. */
export function cardIn(el: HTMLElement | null, mode: MotionMode) {
  if (!el || mode !== "full") return;
  el.animate([{ backgroundColor: "transparent" }, { backgroundColor: "var(--sb-deck-top)" }], { duration: T.card, easing: EASE });
}

/** The x a sliding list is drawn at now. */
export function drawnX(el: Element) {
  const t = getComputedStyle(el).transform;
  return !t || t === "none" ? 0 : new DOMMatrixReadOnly(t).m41;
}
