/**
 * The activity panel's motion, from the Cadrega-3 canvas ("Il pannello in movimento",
 * the proposal board): analytic springs that keep their velocity when a click
 * interrupts them, curves for scale and opacity, a clock that is the page's own.
 *
 *   closing   panel ω 30 ζ 1 into the pane's right edge · scale → 0.84 from the top right, 180 ms
 *             ease-out · opacity 130 ms ease-in · shadow gone at once · blur ∝ speed, ≤ 2 px
 *   opening   the chat leaves first, the panel 40 ms later: ω 22 ζ 0.82, about 3.5 px of landing
 *             bounce · scale 260 ms and opacity 160 ms ease-out · shadow on arrival · the groups
 *             settle top to bottom, 24 ms apart, 12 px, 200 ms
 *   chat      ω 19 ζ 1, the measured ease of 345 ms; it follows the panel instead of moving with it
 *   reduced   opacity only, 120 ms; the chat jumps
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

type Curve = (x: number) => number;
type Track =
  | { kind: "curve"; from: number; to: number; t0: number; dur: number; fn: Curve }
  | { kind: "spring"; from: number; to: number; t0: number; v0: number; w: number; z: number };

function bezier(x1: number, y1: number, x2: number, y2: number): Curve {
  const cx = (t: number) => 3 * x1 * t * (1 - t) ** 2 + 3 * x2 * t * t * (1 - t) + t ** 3,
    cy = (t: number) => 3 * y1 * t * (1 - t) ** 2 + 3 * y2 * t * t * (1 - t) + t ** 3;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let lo = 0,
      hi = 1;
    for (let i = 0; i < 30; i++) {
      const m = (lo + hi) / 2;
      if (cx(m) < x) lo = m;
      else hi = m;
    }
    return cy((lo + hi) / 2);
  };
}
const EASE_IN = bezier(0.42, 0, 1, 1),
  EASE_OUT = bezier(0, 0, 0.58, 1),
  LINEAR: Curve = (x) => Math.max(0, Math.min(1, x));

const hold = (v: number): Track => ({ kind: "curve", from: v, to: v, t0: 0, dur: 1, fn: LINEAR });
const curve = (from: number, to: number, t0: number, dur: number, fn: Curve): Track => ({ kind: "curve", from, to, t0, dur, fn });
/** v0 in px/ms, omega in rad/s. */
const spring = (from: number, to: number, t0: number, v0: number, omega: number, zeta: number): Track => ({ kind: "spring", from, to, t0, v0, w: omega / 1000, z: zeta });

function value(tr: Track, t: number) {
  if (tr.kind === "curve") return tr.from + (tr.to - tr.from) * tr.fn((t - tr.t0) / tr.dur);
  const dt = Math.max(0, t - tr.t0),
    A = tr.from - tr.to,
    { w, z } = tr;
  if (z >= 1) return tr.to + (A + (tr.v0 + w * A) * dt) * Math.exp(-w * dt);
  const wd = w * Math.sqrt(1 - z * z),
    B = (tr.v0 + z * w * A) / wd;
  return tr.to + Math.exp(-z * w * dt) * (A * Math.cos(wd * dt) + B * Math.sin(wd * dt));
}
const velocity = (tr: Track, t: number) => (tr.kind === "spring" && t > tr.t0 ? (value(tr, t + 0.5) - value(tr, t - 0.5)) / 1 : 0);
function settled(tr: Track, t: number) {
  if (tr.kind === "curve") return t >= tr.t0 + tr.dur;
  return t > tr.t0 + 40 && Math.abs(value(tr, t) - tr.to) < 0.05 && Math.abs(velocity(tr, t)) < 0.001;
}

/** The chat column: the timeline and the composer, moved together. */
const COLUMN = ":scope > .chat-body > .chat-scroll > .message-list, :scope > .chat-body > .followup-wrap";
const SCALE_OUT = 0.84;
/** The room the column keeps before the panel; on its left it keeps the gutter (`--timeline-gutter`). */
const MARGIN = 20;
/** Narrower than this the column does not get for the panel: with less room the panel lies
 * over it, at its own width, as before. */
const MIN_COLUMN = 600;

export class ActivityMotion {
  private open = false;
  private tx = hold(0);
  private sc = hold(1);
  private op = hold(1);
  private chat = hold(0);
  /** How much narrower the column is, beside the panel. */
  private narrowing = hold(0);
  private groups: Track[] = [];
  private frame = 0;
  private reduced = matchMedia("(prefers-reduced-motion: reduce)");
  /** How far the chat moves left to sit centred beside the panel; 0 when it floats. */
  private dock = 0;
  /** How much narrower the column gets there, when moving it is not enough. */
  private narrow = 0;
  /** The column's width as the stylesheet lays it out. */
  private column = 0;
  /** From the pane's right edge to the panel's left edge: the room the chat gives. */
  private inset = 0;
  /** From the panel's left edge to the wall it leaves into. */
  private out = 369;
  /** The shadow comes on at arrival and stays through the landing bounce. */
  private landed = false;
  /** Placed open but not shown yet (`place(true, true)`): it shows where it rests, in a fade, at `set(true)`. */
  private veiled = false;
  constructor(
    private leaf: HTMLElement,
    private slot: HTMLElement,
    private card: () => HTMLElement | null,
    private onSettled: (open: boolean) => void,
  ) {}

  /** Size of the pane or of the panel changed: the chat follows at once, unless it is moving. */
  measure() {
    const pane = this.leaf.getBoundingClientRect(),
      slot = this.slot.getBoundingClientRect();
    if (!pane.width) return;
    this.inset = Math.max(0, pane.right - slot.left);
    this.out = Math.max(1, (this.slot.parentElement ?? this.leaf).getBoundingClientRect().right - slot.left);
    const style = getComputedStyle(this.leaf),
      timeline = parseFloat(style.getPropertyValue("--timeline-width")) || 1040,
      gutter = parseFloat(style.getPropertyValue("--timeline-gutter")) || 44,
      column = Math.min(timeline, pane.width - 2 * gutter),
      // The column already sits up to 24 px left of centre (runtime.css).
      offset = Math.max(0, Math.min(24, (pane.width - timeline) / 2 - gutter)),
      // Between the gutter on the left and a margin before the panel: narrowed to fit there when
      // it is wider, as Codex's sits whole beside its panel, if that leaves it MIN_COLUMN at least.
      room = slot.left - pane.left - gutter - MARGIN,
      width = column <= room || room < MIN_COLUMN ? column : room;
    this.column = column;
    this.narrow = column - width;
    // Centred in what the panel leaves, as far as the gutter on the left allows (it stays
    // centred as it narrows: `margin: 0 auto`).
    this.dock = Math.max(0, Math.min(this.inset / 2 - offset, pane.width / 2 - width / 2 - offset - gutter));
    // Hidden in a narrow pane: nothing to make room for.
    if (!slot.width) this.dock = this.narrow = 0;
    const t = performance.now(),
      target = this.open ? this.dock : 0,
      narrow = this.open ? this.narrow : 0;
    if (this.chat.to === target && this.narrowing.to === narrow) return;
    this.chat = settled(this.chat, t) ? hold(target) : spring(value(this.chat, t), target, t, velocity(this.chat, t), 19, 1);
    this.narrowing = settled(this.narrowing, t) ? hold(narrow) : spring(value(this.narrowing, t), narrow, t, velocity(this.narrowing, t), 19, 1);
    this.kick();
  }

  /**
   * Where it rests, without motion: the closed position before a first entrance, or open, for a
   * panel mounted with its chat's summary already pinned (the column beside it from the first
   * frame). `veiled`: open but not shown until `set(true)` (its first data), then in a fade where it
   * rests, never an entrance.
   */
  place(open: boolean, veiled = false) {
    this.open = open;
    this.landed = open;
    this.veiled = open && veiled;
    this.tx = hold(open ? 0 : this.out);
    this.sc = hold(open ? 1 : SCALE_OUT);
    this.op = hold(open && !veiled ? 1 : 0);
    this.chat = hold(open ? this.dock : 0);
    this.narrowing = hold(open ? this.narrow : 0);
    this.groups = [];
    this.paint(performance.now());
  }

  set(open: boolean) {
    if (open === this.open) {
      // Placed open and veiled: shown now where it rests (opacity only), the column already beside it.
      if (open && this.veiled) {
        this.veiled = false;
        const t = performance.now();
        this.op = curve(value(this.op, t), 1, t, this.reduced.matches ? 120 : 160, EASE_OUT);
        this.kick();
      }
      return;
    }
    this.open = open;
    this.landed = false;
    this.veiled = false;
    const t = performance.now();
    if (this.reduced.matches) {
      const from = value(this.op, t);
      this.tx = hold(0);
      this.sc = hold(1);
      this.op = curve(from, open ? 1 : 0, t, 120, LINEAR);
      this.chat = hold(open ? this.dock : 0);
      this.narrowing = hold(open ? this.narrow : 0);
      this.groups = [];
    } else if (open) {
      const delay = 40,
        x = value(this.tx, t);
      this.tx = spring(x, 0, t + delay, velocity(this.tx, t), 22, 0.82);
      this.sc = curve(value(this.sc, t), 1, t + delay, 260, EASE_OUT);
      this.op = curve(value(this.op, t), 1, t + delay, 160, EASE_OUT);
      this.chat = spring(value(this.chat, t), this.dock, t, velocity(this.chat, t), 19, 1);
      this.narrowing = spring(value(this.narrowing, t), this.narrow, t, velocity(this.narrowing, t), 19, 1);
      const count = this.card()?.querySelectorAll(":scope > [data-group]").length ?? 0;
      this.groups = Array.from({ length: count }, (_, i) => curve(0, 1, t + delay + 30 + i * 24, 200, EASE_OUT));
    } else {
      this.tx = spring(value(this.tx, t), this.out, t, velocity(this.tx, t), 30, 1);
      this.sc = curve(value(this.sc, t), SCALE_OUT, t, 180, EASE_OUT);
      this.op = curve(value(this.op, t), 0, t, 130, EASE_IN);
      this.chat = spring(value(this.chat, t), 0, t, velocity(this.chat, t), 19, 1);
      this.narrowing = spring(value(this.narrowing, t), 0, t, velocity(this.narrowing, t), 19, 1);
      this.groups = [];
    }
    this.kick();
  }

  private kick() {
    if (!this.frame) this.frame = requestAnimationFrame(this.tick);
  }
  private tick = () => {
    this.frame = 0;
    const t = performance.now();
    this.paint(t);
    const moving = [this.tx, this.sc, this.op, this.chat, this.narrowing, ...this.groups].some((tr) => !settled(tr, t));
    if (moving) this.kick();
    else {
      // At rest exactly where it was going: a spring stops within 0.05 px of its end, and left
      // there the card kept a transform and its wall's clip (`data-moving`) at rest, its shadow cut.
      this.tx = hold(this.tx.to);
      this.sc = hold(this.sc.to);
      this.op = hold(this.op.to);
      this.chat = hold(this.chat.to);
      this.narrowing = hold(this.narrowing.to);
      this.groups = [];
      this.paint(t);
      if (!this.open) this.onSettled(false);
    }
  };

  private paint(t: number) {
    const card = this.card(),
      shift = value(this.chat, t),
      narrow = Math.max(0, value(this.narrowing, t)),
      moving = !settled(this.chat, t) || !settled(this.narrowing, t),
      narrowed = narrow >= 0.05;
    // At rest custom properties place the column, including a timeline mounted later.
    // In motion the two elements move directly, without restyling the whole pane.
    const columns = this.leaf.querySelectorAll<HTMLElement>(COLUMN);
    for (const el of columns) {
      el.style.translate = moving ? `${(-shift).toFixed(2)}px 0` : "";
      el.style.maxWidth = moving && narrowed ? `${(this.column - narrow).toFixed(2)}px` : "";
    }
    if (moving || Math.abs(shift) < 0.05) this.leaf.style.removeProperty("--activity-shift");
    else this.leaf.style.setProperty("--activity-shift", `${(-shift).toFixed(2)}px 0`);
    if (moving || !narrowed) this.leaf.style.removeProperty("--activity-width");
    else this.leaf.style.setProperty("--activity-width", `${(this.column - narrow).toFixed(2)}px`);
    // Where the column is this frame, for the shell's native timeline (ComposerSurface's band).
    this.leaf.dataset.activityShift = (-shift).toFixed(2);
    if (narrowed) this.leaf.dataset.activityNarrow = narrow.toFixed(2);
    else delete this.leaf.dataset.activityNarrow;
    if (!card) return;
    const tx = value(this.tx, t),
      sc = value(this.sc, t),
      op = Math.max(0, Math.min(1, value(this.op, t))),
      speed = Math.abs(velocity(this.tx, t));
    const still = Math.abs(tx) < 0.01 && Math.abs(sc - 1) < 0.0001;
    card.style.transform = still ? "" : `translate3d(${tx.toFixed(2)}px,0,0) scale(${sc.toFixed(4)})`;
    card.style.opacity = op >= 0.999 ? "" : op.toFixed(3);
    card.style.filter = speed > 0.05 ? `blur(${Math.min(2, speed * 0.62).toFixed(2)}px)` : "";
    if (this.open && Math.abs(tx) < 3) this.landed = true;
    card.dataset.shadow = this.landed ? "1" : "0";
    // Clipped by the wall only while it moves: at rest the shadow is whole.
    if (still && op >= 0.999) delete this.slot.parentElement?.dataset.moving;
    else if (this.slot.parentElement) this.slot.parentElement.dataset.moving = "";
    const groups = card.querySelectorAll<HTMLElement>(":scope > [data-group]");
    groups.forEach((group, i) => {
      const tr = this.groups[i];
      const p = tr ? value(tr, t) : 1;
      group.style.opacity = p >= 1 ? "" : p.toFixed(3);
      group.style.transform = p >= 1 ? "" : `translate3d(${((1 - p) * 12).toFixed(2)}px,0,0)`;
    });
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    for (const el of this.leaf.querySelectorAll<HTMLElement>(COLUMN)) {
      el.style.translate = "";
      el.style.maxWidth = "";
    }
    this.leaf.style.removeProperty("--activity-shift");
    this.leaf.style.removeProperty("--activity-width");
    delete this.leaf.dataset.activityShift;
    delete this.leaf.dataset.activityNarrow;
  }
}

/**
 * One mount of the activity panel and its motion (ActivityPanel.tsx): whether its card is mounted
 * (`shown`: it stays while it leaves) and the card's word that its first data is there (`ready`).
 *
 * The entrance waits for that data (at most 350 ms), so the card arrives whole. Mounted with its
 * chat's summary already pinned it does not come in: a chat laid out for the first time as a swipe
 * brings it, or a band mounted again, lands open. The column is beside it from the first frame and
 * the card shows where it rests once its data is there (`place(true, true)`). It used to be placed
 * closed and then opened, so a chat already open played its entrance again, the column first wide
 * and then pushed back (2026-12-02, the owner's video).
 */
export function useActivityMotion(
  slot: RefObject<HTMLElement | null>,
  card: RefObject<HTMLElement | null>,
  open: boolean,
): { shown: boolean; ready: () => void } {
  // The body stays mounted while it leaves, so nothing in it changes on the way out.
  const [shown, setShown] = useState(open);
  const [ready, setReady] = useState(false);
  const motion = useRef<ActivityMotion>(undefined);
  const openAtMount = useRef(open);
  useLayoutEffect(() => {
    const leaf = slot.current!.closest<HTMLElement>(".leaf")!;
    const m = new ActivityMotion(leaf, slot.current!, () => card.current, () => setShown(false));
    motion.current = m;
    m.measure();
    m.place(openAtMount.current, openAtMount.current);
    const observer = new ResizeObserver(() => m.measure());
    observer.observe(leaf);
    observer.observe(slot.current!);
    return () => {
      observer.disconnect();
      m.dispose();
      motion.current = undefined;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useLayoutEffect(() => {
    if (open && !shown) {
      setReady(false);
      setShown(true);
    } else if (!open) motion.current?.set(false);
    else if (ready) motion.current?.set(true);
  }, [open, shown, ready]);
  useEffect(() => {
    if (!shown || ready) return;
    const timer = setTimeout(() => setReady(true), 350);
    return () => clearTimeout(timer);
  }, [shown, ready]);
  return { shown, ready: useCallback(() => setReady(true), []) };
}
