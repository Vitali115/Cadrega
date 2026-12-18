import type { UsageLimits } from "@cadrega/contracts";

/**
 * The logic of Settings › Providers as cards («B · Carte»): where a dragged card
 * lands in the grid, the order that is saved, and the account's limits as lines.
 * No DOM: the tests read it in Node.
 */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A list with one item moved from `from` to `to`; the others keep their order. */
export function reorder<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  if (from < 0 || from >= next.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, item!);
  return next;
}

/**
 * The slot a card dragged to (x, y) takes: the card whose centre is nearest the
 * pointer, among the slots as they were when the drag began (a grid of rows).
 */
export function dropIndex(boxes: readonly Box[], x: number, y: number) {
  let best = 0,
    distance = Infinity;
  boxes.forEach((b, i) => {
    const dx = x - (b.left + b.width / 2),
      dy = y - (b.top + b.height / 2),
      d = dx * dx + dy * dy;
    if (d < distance) {
      distance = d;
      best = i;
    }
  });
  return best;
}

/** Where each card goes while one is dragged: the offset from its own slot to its new one. */
export function slotOffsets(boxes: readonly Box[], from: number, to: number) {
  const order = reorder(
    boxes.map((_, i) => i),
    from,
    to,
  );
  const offsets = boxes.map(() => ({ x: 0, y: 0 }));
  order.forEach((card, slot) => {
    offsets[card] = { x: boxes[slot]!.left - boxes[card]!.left, y: boxes[slot]!.top - boxes[card]!.top };
  });
  return offsets;
}

/**
 * The order saved after a card moved: the cards in their new order, then the
 * accounts not shown as cards (an unavailable provider) in their places after it.
 */
export function orderAfterMove(cards: readonly string[], all: readonly string[], from: number, to: number) {
  const moved = reorder(cards, from, to);
  return [...moved, ...all.filter((id) => !moved.includes(id))];
}

/** «1st», «2nd», «3rd», «4th»… */
export function ordinal(n: number) {
  const tens = n % 100,
    unit = n % 10;
  return `${n}${tens >= 11 && tens <= 13 ? "th" : unit === 1 ? "st" : unit === 2 ? "nd" : unit === 3 ? "rd" : "th"}`;
}

export interface LimitLine {
  label: string;
  /** Share used, 0–100. */
  used: number;
  resetsAt?: number;
}

/** An account's subscription windows as Cadrega last read them, each a label and a share. */
export function limitLines(limits: UsageLimits | null | undefined): LimitLine[] {
  if (!limits || limits.unavailable) return [];
  return limits.windows.map((w) => {
    const hours = w.windowMinutes ? Math.round(w.windowMinutes / 60) : 0;
    // Mistral Vibe's one window, its plan's budget for the month (`budget`): named as such, whatever its kind.
    const label =
      w.id === "budget"
        ? "Budget"
        : w.kind === "session"
          ? hours
            ? `${hours} hours`
            : "Session"
          : w.kind === "weekly"
            ? w.model
              ? `Week · ${w.model}`
              : "Week"
            : w.kind === "monthly"
              ? "Month"
              : w.id === "credits"
                ? "Credits"
                : w.id;
    return { label, used: Math.max(0, Math.min(100, Math.round(w.usedPercent))), resetsAt: w.resetsAt };
  });
}
