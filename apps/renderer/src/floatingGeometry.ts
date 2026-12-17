/**
 * Where the chat floats over a tool of the full view, from Codex's floating chat as
 * recorded on 2026-09-27 12.31.24 (docs/workspace.md; Codex at 120 %,
 * Cadrega px = the 2× frame × 0.476). The card rests on one of two places at the
 * bottom of the room, centred or on the right, 18 px from the edges; it can be
 * dragged anywhere and widened from either side, and it lands back on the nearer
 * place when released. Pure geometry: the component animates, this measures.
 */
export type FloatingAnchor = "center" | "right";
export interface FloatingGeometry {
  anchor: FloatingAnchor;
  /** The card's width. */
  width: number;
  /** The card's height while it shows the chat. */
  height: number;
  /** Reduced to the round button in the corner. */
  minimized: boolean;
}
/** The area the chat floats in: the tool under the strip, in its own pixels. */
export interface Room {
  width: number;
  height: number;
}
/** Measured values, 2× px × 0.476. */
export const FLOATING = {
  /** From the room's right and bottom edges (38 px). */
  margin: 18,
  /** The card when nobody has resized it (1662 px). */
  width: 791,
  minWidth: 360,
  /** The chat shown in the card (1149 px). */
  height: 547,
  minHeight: 240,
  /** The row with the title that shows under the pointer (110 px). */
  header: 52,
  /** The round button of a reduced chat (88 px). */
  bubble: 42,
  radius: 25,
  /** Below this the composer drops the model and the context ring (Codex's 640 px). */
  compact: 731,
  /** Distance from bottom edge within which releasing a drag gently re-docks at the bottom. */
  bottomSnap: 36,
  /** Distance from right/center anchors when docking at the bottom. */
  anchorSnap: 36,
} as const;
export const DEFAULT_GEOMETRY: FloatingGeometry = {
  anchor: "right",
  width: FLOATING.width,
  height: FLOATING.height,
  minimized: false,
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), Math.max(min, max));

/** As wide as asked, never wider than the room leaves between its margins. */
export function fitWidth(width: number, room: Room) {
  const most = room.width - 2 * FLOATING.margin;
  return Math.round(clamp(width, Math.min(FLOATING.minWidth, most), most));
}
/** The chat's height, inside the room's margins. */
export function fitHeight(height: number, room: Room) {
  const most = room.height - 2 * FLOATING.margin;
  return Math.round(clamp(height, Math.min(FLOATING.minHeight, most), most));
}
/** The card's right edge on its anchor, from the room's left. */
export function anchoredRight(
  anchor: FloatingAnchor,
  width: number,
  room: Room,
) {
  return anchor === "right"
    ? room.width - FLOATING.margin
    : (room.width + width) / 2;
}
/** The card's bottom edge on its anchor, from the room's top. */
export const anchoredBottom = (room: Room) => room.height - FLOATING.margin;

/** Where a released card lands: the nearer anchor, by its centre. Codex has no
 * place on the left: dropped there, the card goes to the middle. */
export function nearestAnchor(
  centerX: number,
  width: number,
  room: Room,
): FloatingAnchor {
  const middle = room.width / 2,
    right = room.width - FLOATING.margin - width / 2;
  return Math.abs(centerX - right) < Math.abs(centerX - middle)
    ? "right"
    : "center";
}

/** A card away from its anchor: how far its bottom-right corner has moved. */
export interface Offset {
  dx: number;
  dy: number;
}
/** Dragged by the pointer, inside the room's margins. */
export function dragOffset(
  start: Offset,
  pointer: { x: number; y: number },
  card: { anchor: FloatingAnchor; width: number; height: number },
  room: Room,
): Offset {
  const right = anchoredRight(card.anchor, card.width, room),
    bottom = anchoredBottom(room);
  return {
    dx: clamp(
      start.dx + pointer.x,
      FLOATING.margin + card.width - right,
      room.width - FLOATING.margin - right,
    ),
    dy: clamp(
      start.dy + pointer.y,
      FLOATING.margin + card.height - bottom,
      anchoredBottom(room) - bottom,
    ),
  };
}
/** Released: the anchor it lands on and where it is now, measured from there. */
export function release(
  offset: Offset,
  card: { anchor: FloatingAnchor; width: number },
  room: Room,
): { anchor: FloatingAnchor; offset: Offset } {
  const right = anchoredRight(card.anchor, card.width, room) + offset.dx,
    anchor = nearestAnchor(right - card.width / 2, card.width, room);
  return {
    anchor,
    offset: {
      dx: right - anchoredRight(anchor, card.width, room),
      dy: offset.dy,
    },
  };
}
/** Released after a drag: stays freely where placed when above the bottom dock zone;
 * within `bottomSnap` of the bottom edge, gently re-docks to the bottom. */
export function settleRelease(
  offset: Offset,
  card: { anchor: FloatingAnchor; width: number; height: number },
  room: Room,
): { anchor: FloatingAnchor; from: Offset; to: Offset } {
  const clamped = dragOffset(offset, { x: 0, y: 0 }, card, room);
  if (-clamped.dy > FLOATING.bottomSnap) {
    return { anchor: card.anchor, from: clamped, to: clamped };
  }
  const right = anchoredRight(card.anchor, card.width, room) + clamped.dx;
  const dRight = Math.abs(right - anchoredRight("right", card.width, room));
  const dCenter = Math.abs(right - anchoredRight("center", card.width, room));
  if (dRight <= FLOATING.anchorSnap && dRight <= dCenter) {
    return {
      anchor: "right",
      from: { dx: right - anchoredRight("right", card.width, room), dy: clamped.dy },
      to: { dx: 0, dy: 0 },
    };
  }
  if (dCenter <= FLOATING.anchorSnap) {
    return {
      anchor: "center",
      from: { dx: right - anchoredRight("center", card.width, room), dy: clamped.dy },
      to: { dx: 0, dy: 0 },
    };
  }
  return { anchor: card.anchor, from: clamped, to: { dx: clamped.dx, dy: 0 } };
}
/** Widened or narrowed from one side: the other side stays where it was until the
 * pointer lets go, then the card goes back to its anchor. */
export function resizeWidth(
  side: "left" | "right",
  start: { width: number; offset: Offset },
  delta: number,
  anchor: FloatingAnchor,
  room: Room,
): { width: number; offset: Offset } {
  const width = fitWidth(
      start.width + (side === "left" ? -delta : delta),
      room,
    ),
    right0 = anchoredRight(anchor, start.width, room) + start.offset.dx,
    right = side === "left" ? right0 : right0 - start.width + width;
  return {
    width,
    offset: { dx: right - anchoredRight(anchor, width, room), dy: start.offset.dy },
  };
}
/** The chat taller or shorter from its top edge. */
export const resizeHeight = (start: number, delta: number, room: Room) =>
  fitHeight(start - delta, room);

/** A saved geometry made to fit the room it is shown in. */
export function fitGeometry(
  geometry: Partial<FloatingGeometry> | undefined,
  room: Room,
): FloatingGeometry {
  const g = { ...DEFAULT_GEOMETRY, ...geometry };
  return {
    anchor: g.anchor === "center" ? "center" : "right",
    width: fitWidth(g.width, room),
    height: fitHeight(g.height, room),
    minimized: !!g.minimized,
  };
}

/** CSS `ease`, the curve of Codex's landing (250 ms, docs section 4). */
export function ease(x: number) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const cx = (t: number) => 3 * 0.25 * t * (1 - t) ** 2 + 3 * 0.25 * t * t * (1 - t) + t ** 3,
    cy = (t: number) => 3 * 0.1 * t * (1 - t) ** 2 + 3 * t * t * (1 - t) + t ** 3;
  let lo = 0,
    hi = 1;
  for (let i = 0; i < 30; i++) {
    const m = (lo + hi) / 2;
    if (cx(m) < x) lo = m;
    else hi = m;
  }
  return cy((lo + hi) / 2);
}
/**
 * A critically damped spring, ω 32 rad/s: the header, the chat closing,
 * reducing and restoring all fit it to within a pixel; the chat opens at ω 43.
 * Retargeted while it moves, it keeps its speed.
 */
export class Spring {
  private from = 0;
  private velocity = 0;
  private t0 = 0;
  target: number;
  constructor(
    public value: number,
    private omega = 32,
  ) {
    this.target = value;
    this.from = value;
  }
  /** A new target; `omega` changes the stiffness from here on (Codex opens the
   * chat faster, ω 43, than it closes it). */
  set(target: number, now: number, omega?: number) {
    if (target === this.target) return;
    this.step(now);
    this.from = this.value;
    this.t0 = now;
    this.target = target;
    if (omega) this.omega = omega;
  }
  /** Jumps, for reduced motion and for a view that is not shown. */
  jump(target: number) {
    this.value = this.from = this.target = target;
    this.velocity = 0;
  }
  step(now: number) {
    const w = this.omega / 1000,
      t = Math.max(0, now - this.t0),
      a = this.from - this.target,
      b = this.velocity + w * a,
      e = Math.exp(-w * t);
    this.value = this.target + (a + b * t) * e;
    const v = (this.velocity - w * b * t) * e;
    // The next retarget starts from here, with this speed.
    if (now > this.t0) {
      this.from = this.value;
      this.velocity = v;
      this.t0 = now;
    }
    if (Math.abs(this.value - this.target) < 0.0005 && Math.abs(v) < 0.00005) {
      this.value = this.from = this.target;
      this.velocity = 0;
      return true;
    }
    return false;
  }
  get settled() {
    return this.value === this.target && this.velocity === 0;
  }
}
