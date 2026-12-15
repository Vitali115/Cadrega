import { pushSample, type Sample, velocity } from "./physics";

/**
 * Two fingers on the trackpad. Where macOS tells them (`fingers`, from
 * apps/desktop/native/trackpad.mm), a gesture is what it says: it starts when they
 * touch and ends when they lift, its deltas are the exact ones, and all that follows is
 * momentum. The wheel events are then only where the page says whose it is, and whether
 * to take it from what is under the pointer. So a gesture is never split or lost,
 * however long a task keeps the events in line, and a lift is read at once.
 *
 * The two come by separate ways, each in order, with no order between them: input goes
 * ahead of what macOS said, and a wheel event waits for the page's answer to the last. So
 * the gestures are kept in line until each is told whose it is, and the wheel events read
 * until a gesture needs them, and they meet by time (`settle`). A gesture no wheel event
 * speaks of went over something else (a page, an iframe), and is not ours, unless it came
 * right behind one of ours. Either way nothing moves but what macOS said, so whichever
 * came first, the same happens.
 *
 * Elsewhere, and for a wheel with no phases, it is read from wheel events alone.
 * Chromium gives them no phases, so the release is read from the stream itself: a
 * quiet gap, or the momentum tail macOS sends once the fingers lift (deltas shrinking
 * well under the peak). That tail is then swallowed until a new gesture starts. One
 * axis per gesture.
 *
 * The quiet gap is confirmed on the next frame: wheel events reach the page just
 * before a frame, so after a long task (a chat mounting) the timer can fire while
 * the fingers' events still wait in line. Ending there would split one swipe in
 * two, and the second half would move one chat further.
 */
export type Axis = "x" | "y";
export interface WheelHandlers {
  /** Whether this gesture is ours, once its axis is known; false lets it go. */
  begin(axis: Axis, event: WheelEvent): boolean;
  /** Raw delta along the axis (positive = content moves left / up). */
  move(delta: number, t: number): void;
  /** The fingers are up, when (on the clock of `move`), or macOS took the gesture back. */
  end(t?: number, cancelled?: boolean): void;
}
export const QUIET_MS = 64;
/** An event older than this when it reaches the page waited behind a long task. */
const LATE_MS = 40;
/** As WebKit's swipe hysteresis: the axis is read once the fingers went this far,
 *  and sideways only if clearly sideways (twice as much as up or down), so a
 *  scroll that drifts a little never becomes a swipe. */
const LOCK = 10;
const SIDEWAYS = 2;
/** NSEventPhase: how macOS names where fingers and momentum are. */
const BEGAN = 1,
  ENDED = 8,
  CANCELLED = 16,
  MAY_BEGIN = 32;
/** How long after a lift momentum may still start; past it the gesture is over. */
const MOMENTUM_WAIT = 200;
/** No word for this long: the rest of the gesture went elsewhere (a menu took the events). */
const HAND_LOST = 8000;
/** Moving, and no wheel event has said whose it is after this long: none is coming soon. */
const WHEEL_WAIT = 40;
/** How close behind one of ours a gesture is ours too, with nothing to say so. */
const RIGHT_BEHIND = 300;
/** The wheel events kept: at 120 Hz, the last half a second or more. */
const READ_KEPT = 64;
/** A gesture this long past stays in line no more: it went over something else. */
const OVER_KEPT = 2000;
/** A wheel event with no fingers told: how long macOS's word of them may take. It left
 *  before the wheel event did, and what is in line goes before a timer: this is ample. */
const WORD_WAIT = 16;
/** One gesture as macOS tells it, until the next starts or its momentum ends. */
interface Hand {
  /** When they touched, and when it was over: the next fingers, or its momentum's end. */
  start: number;
  until: number;
  /** Touching, and macOS has not said they moved. */
  resting: boolean;
  /** Far enough for its axis, and the wait for a wheel event's word has started. */
  waited: boolean;
  /** Whose it is. "alone": the wheel events got here well ahead, and go on telling it. */
  axis: Axis | "none" | "alone" | null;
  sumX: number;
  sumY: number;
  /** What the fingers did before a wheel event said whose this is. */
  waiting: { dx: number; dy: number; t: number }[];
  /** When they lifted, if they have, and whether macOS took the gesture back. */
  up: number | null;
  cancelled: boolean;
}

/** What a gesture's owner reads of a wheel event, for after it has been handled. */
function wheelAsItWas(event: WheelEvent) {
  const { target, metaKey, deltaX, deltaY, defaultPrevented, timeStamp } = event;
  return { target, metaKey, deltaX, deltaY, defaultPrevented, timeStamp } as WheelEvent;
}

export class WheelGesture {
  private active = false;
  private axis: Axis | "none" | null = null;
  private sumX = 0;
  private sumY = 0;
  private start = -Infinity;
  private peak = 0;
  private recent: number[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private confirm = 0;
  private lastT = 0;
  /** The last event of the last gesture that was ours (a swipe, the Panoramica). */
  private oursLastT = 0;
  private ignoring = false;
  private ignoreLast = 0;
  private ignoreSize = 0;
  constructor(
    private handlers: WheelHandlers,
    private quiet = QUIET_MS,
  ) {}
  /** The fingers on the trackpad, as macOS tells them. */
  private hand: Hand | null = null;
  private handGone: ReturnType<typeof setTimeout> | undefined;
  /** The last gesture that was over: wheel events of it may still be in line. */
  private lastHand: Hand | null = null;
  /** Gestures over before a wheel event said whose they are, the oldest first. */
  private over: Hand[] = [];
  /** The last wheel events read, as they were: they may be of fingers not told yet. */
  private read: WheelEvent[] = [];
  private noWheel: ReturnType<typeof setTimeout> | undefined;
  /** When the last gesture of ours was over, and the wheel event that last said one was. */
  private oursUntil = -Infinity;
  private spoke: WheelEvent | null = null;
  /** From a wheel event's time to macOS's: both count from one zero, at a fixed distance. */
  private clock = -Infinity;
  /** How far macOS's word has got, on its clock. */
  private toldTo = -Infinity;
  /** Wheel events with no fingers told, for a moment; and the last read from wheel events alone. */
  private untold: WheelEvent[] = [];
  private noWord: ReturnType<typeof setTimeout> | undefined;
  private aloneT = -Infinity;
  /** When the fingers of a gesture read from wheel events alone lifted, as macOS says. */
  private liftedAt: number | undefined;
  get busy() {
    if (this.hand && this.hand.axis !== "alone") return this.hand.up === null && this.owned(this.hand);
    return this.active && (this.axis === "x" || this.axis === "y");
  }
  /** Fingers on the trackpad, moving or not, whoever's the gesture: nothing heavy starts now. */
  get touching() {
    return this.hand ? this.hand.up === null : this.busy;
  }
  private owned(hand: Hand) {
    return hand.axis === "x" || hand.axis === "y";
  }
  /**
   * One scroll event as macOS tells it: NSEventPhase values, in the order they happened.
   * What it took to get here only makes the two clocks look further apart than they are,
   * so the nearest they ever looked is how they stand. With no phase and no momentum it
   * says only that: Moveset asks for it when the page is idle, before any fingers.
   */
  fingers(phase: number, momentum: number, dx: number, dy: number, t: number, read = performance.now()) {
    this.clock = Math.max(this.clock, t - read);
    this.toldTo = Math.max(this.toldTo, t);
    clearTimeout(this.handGone);
    this.handGone = setTimeout(() => this.letGo(t), HAND_LOST);
    this.heard(phase, momentum, dx, dy, t);
    // Their wheel event may have got to the page before macOS's word of them.
    this.settle();
    const hand = this.hand;
    if (hand && !hand.axis && !hand.waited && this.far(hand)) {
      hand.waited = true;
      clearTimeout(this.noWheel);
      this.noWheel = setTimeout(() => this.noWheelCame(), WHEEL_WAIT);
    }
  }
  private heard(phase: number, momentum: number, dx: number, dy: number, t: number) {
    if (momentum) {
      // All momentum, of a gesture that is over: it moves nothing. It keeps the hand,
      // whose it is says whether what it scrolls is ours to stop.
      if (momentum === ENDED) this.letGo(t);
      return;
    }
    // The same fingers, moving now, if they were only resting.
    if (phase === BEGAN && this.hand?.resting && this.hand.up === null) this.hand.resting = false;
    else if (phase === BEGAN || phase === MAY_BEGIN) {
      this.letGo(t);
      this.hand = this.touched(t, phase === MAY_BEGIN);
    }
    if (phase === ENDED || phase === CANCELLED) {
      const hand = this.hand;
      if (!hand || hand.up !== null) return;
      hand.up = t;
      hand.cancelled = phase === CANCELLED;
      if (this.owned(hand)) this.handlers.end(t, hand.cancelled);
      // Told by the wheel events it ends on their silence, but the lift is when it lifted.
      else if (hand.axis === "alone") this.liftedAt = t - this.clock;
      clearTimeout(this.handGone);
      this.handGone = setTimeout(() => this.letGo(t), MOMENTUM_WAIT);
      return;
    }
    if (!dx && !dy) return;
    // Fingers already on it when this began to listen.
    const hand = (this.hand ??= this.touched(t, false));
    if (hand.up !== null) return;
    hand.resting = false;
    if (this.owned(hand)) return this.handlers.move(hand.axis === "x" ? dx : dy, t);
    if (hand.axis) return;
    hand.sumX += Math.abs(dx);
    hand.sumY += Math.abs(dy);
    hand.waiting.push({ dx, dy, t });
  }
  /**
   * New fingers: wheel events waiting for macOS's word have it. A gesture read from wheel
   * events alone that began after they touched was these fingers, well ahead of it: all of it
   * stays with one or the other. Still being read, it goes on so; over, it counted. One
   * begun before is another's, whatever of these fingers it took on its way.
   */
  private touched(t: number, resting: boolean): Hand {
    clearTimeout(this.noWord);
    this.noWord = undefined;
    this.untold = [];
    const read = this.start + this.clock >= t - 1,
      axis = !read ? null : this.active ? "alone" : "none";
    if (axis !== "alone") {
      this.release();
      this.ignoring = false;
    }
    return { start: t, until: Infinity, resting, waited: false, axis, sumX: 0, sumY: 0, waiting: [], up: null, cancelled: false };
  }
  /** A gesture is over: nothing of it is waited for any more, but its wheel events. */
  private letGo(t: number) {
    clearTimeout(this.handGone);
    const hand = this.hand;
    if (!hand) return;
    this.hand = null;
    hand.until = t;
    // Fingers that only rested took nothing: what is in line is still the gesture before.
    if (hand.axis || hand.sumX || hand.sumY) this.lastHand = hand;
    else if (this.lastHand) this.lastHand.until = t;
    if (this.owned(hand)) {
      this.oursUntil = t;
      // No word of their lifting, and new fingers are here.
      if (hand.up === null) this.handlers.end(t, false);
    } else if (hand.axis === "alone") {
      if (this.axis === "x" || this.axis === "y") this.oursUntil = t;
      this.release();
    }
    if (!hand.axis && this.far(hand)) {
      hand.up ??= t;
      while (this.over[0] && t - this.over[0].until > OVER_KEPT) this.over.shift();
      this.over.push(hand);
    }
  }
  /** Far enough for its axis to be read. */
  private far(hand: Hand) {
    return hand.sumX + hand.sumY >= LOCK;
  }
  /** On macOS's clock, as far as it is known now. */
  private at(event: WheelEvent) {
    return event.timeStamp + this.clock;
  }
  /**
   * The gestures in line meet the wheel events read, one by one, as a gesture moves only
   * after the one before it. Wheel events come in order: one read past a gesture's end
   * says that none of its own is coming.
   */
  private settle() {
    const word = (hand: Hand) => this.read.find((event) => event.timeStamp > this.aloneT && this.at(event) >= hand.start - 1);
    while (this.over[0]) {
      const hand = this.over[0],
        event = word(hand);
      if (!event) return;
      this.over.shift();
      if (this.at(event) <= hand.until + 1 || this.rightBehind(hand)) this.tell(hand, event);
      else hand.axis = "none";
    }
    const hand = this.hand;
    if (!hand || hand.axis || !this.far(hand)) return;
    const event = word(hand);
    // Past what macOS has told so far, it may be of fingers it has yet to tell.
    if (event && this.at(event) <= this.toldTo + 1) this.tell(hand, event);
  }
  private rightBehind(hand: Hand) {
    return hand.start - this.oursUntil <= RIGHT_BEHIND;
  }
  /**
   * Where fingers land as a chat changes is not for them to find out: what is under them
   * has just gone, or is coming. So a swipe right behind a gesture of ours is not kept
   * waiting for a wheel event: the last one read speaks for it, if it says it is ours.
   */
  private noWheelCame() {
    const word = this.read[this.read.length - 1];
    if (!word) return;
    const speaks = (hand: Hand) => hand.sumX > hand.sumY * SIDEWAYS && this.rightBehind(hand);
    while (this.over[0] && speaks(this.over[0]) && this.tell(this.over[0], word, true)) this.over.shift();
    const hand = this.hand;
    if (!this.over.length && hand && !hand.axis && this.far(hand) && speaks(hand)) this.tell(hand, word, true);
  }
  /** Whose it is: if ours, what it did so far happens now. Another's word can only say yes. */
  private tell(hand: Hand, event: WheelEvent, borrowed = false) {
    const axis: Axis = hand.sumX > hand.sumY * SIDEWAYS ? "x" : "y",
      ours = this.handlers.begin(axis, event);
    if (!ours && borrowed) return false;
    hand.axis = ours ? axis : "none";
    if (ours) {
      for (const { dx, dy, t } of hand.waiting) this.handlers.move(axis === "x" ? dx : dy, t);
      // They lifted before any of this reached the page.
      if (hand.up !== null) this.handlers.end(hand.up, hand.cancelled);
      if (hand.until < Infinity) this.oursUntil = Math.max(this.oursUntil, hand.until);
      this.spoke = event;
    }
    hand.waiting = [];
    return true;
  }
  /** Feeds one wheel event; returns true when the gesture is ours (prevent it). */
  feed(event: WheelEvent): boolean {
    const word = wheelAsItWas(event);
    this.read.push(word);
    if (this.read.length > READ_KEPT) this.read.shift();
    this.settle();
    // It has just said that a gesture over, in line, is ours.
    if (this.spoke === word) return true;
    const hand = this.hand,
      before = this.lastHand;
    // In line since before these fingers touched, or that gesture ended: the last one's.
    if (before && this.at(event) < (hand ? hand.start - 1 : before.until + 1)) return this.owned(before);
    // Up to the lift, the wheel events go on telling it, and end it by their silence; past it, momentum.
    if (hand?.axis === "alone") return this.at(event) <= (hand.up ?? Infinity) + 1 ? this.alone(event) : this.axis === "x" || this.axis === "y";
    // Past a lift it is the momentum, or the next fingers ahead of macOS's word.
    if (hand) return this.owned(hand);
    // No fingers told: macOS's word may be on its way. A mouse's wheel never gets one.
    if (this.clock > -Infinity && !this.active && !this.ignoring) {
      this.untold.push(word);
      this.noWord ??= setTimeout(() => this.noWordCame(), WORD_WAIT);
      return false;
    }
    return this.alone(event);
  }
  private noWordCame() {
    this.noWord = undefined;
    const wheels = this.untold;
    this.untold = [];
    for (const event of wheels) this.alone(event);
  }
  /** One wheel event of a gesture read from wheel events alone. */
  private alone(event: WheelEvent) {
    const t = (this.aloneT = event.timeStamp),
      dx = event.deltaX,
      dy = event.deltaY,
      size = Math.abs(dx) + Math.abs(dy);
    if (this.ignoring) {
      // The tail: deltas no larger than the last ones, close behind them; or an
      // event that waited behind a long task (Chromium hands a queue over as one
      // large event, late), which the fingers did not just do.
      const tail = performance.now() - t > LATE_MS || (t - this.ignoreLast < 90 && size <= this.ignoreSize * 1.35 + 1.5);
      this.ignoreLast = t;
      this.ignoreSize = size;
      if (tail) return true;
      this.ignoring = false;
    }
    // Released too early: a long task (a chat mounting) kept the fingers' events in
    // line past the quiet gap, and they arrive now, late and right behind our last
    // one. They are that gesture's tail, never a new one.
    const late = performance.now() - t > LATE_MS;
    if (!this.active && late && this.oursLastT && t - this.oursLastT < 90) {
      this.ignoring = true;
      this.ignoreLast = t;
      this.ignoreSize = size;
      return true;
    }
    this.lastT = t;
    if (!this.active) {
      this.active = true;
      this.axis = null;
      this.sumX = this.sumY = this.peak = 0;
      this.recent = [];
      this.start = t;
    }
    this.arm();
    if (!this.axis) {
      this.sumX += Math.abs(dx);
      this.sumY += Math.abs(dy);
      if (this.sumX + this.sumY < LOCK) return false;
      const axis: Axis = this.sumX > this.sumY * SIDEWAYS ? "x" : "y";
      this.axis = this.handlers.begin(axis, event) ? axis : "none";
    }
    if (this.axis === "none") return false;
    const d = this.axis === "x" ? dx : dy;
    this.handlers.move(d, t);
    // The momentum macOS sends once the fingers lift decays smoothly, one way: each
    // delta a little smaller than the last (×0.6 to ×0.97), all of one sign. Fingers
    // easing off, or turning back slowly to undo a swipe, are not that: a turn
    // starts the count again, and so does an uneven step.
    const last = this.recent[this.recent.length - 1];
    if (last !== undefined && (Math.sign(d) !== Math.sign(last) || d === 0)) {
      this.recent = [];
      this.peak = 0;
    }
    const a = Math.abs(d);
    this.peak = Math.max(this.peak, a);
    this.recent.push(d);
    if (this.recent.length > 4) this.recent.shift();
    const q = this.recent.map(Math.abs);
    const decays = (i: number) => q[i]! < q[i - 1]! * 0.97 && q[i]! > q[i - 1]! * 0.6;
    if (
      q.length === 4 &&
      decays(1) &&
      decays(2) &&
      decays(3) &&
      q[3]! < this.peak * 0.6 &&
      t - this.start > 60
    ) {
      this.ignoring = true;
      this.ignoreLast = t;
      this.ignoreSize = size;
      this.release();
    }
    return true;
  }
  private arm() {
    clearTimeout(this.timer);
    cancelAnimationFrame(this.confirm);
    this.timer = setTimeout(() => {
      // Quiet for now: released only if no event was waiting behind a long task.
      const last = this.lastT;
      this.confirm = requestAnimationFrame(() => {
        if (this.lastT === last) this.release();
      });
    }, this.quiet);
  }
  private release() {
    clearTimeout(this.timer);
    cancelAnimationFrame(this.confirm);
    if (!this.active) return;
    this.active = false;
    this.oursLastT = this.axis === "x" || this.axis === "y" ? this.lastT : 0;
    if (this.axis === "x" || this.axis === "y") this.handlers.end(this.liftedAt);
    this.liftedAt = undefined;
  }
  dispose() {
    clearTimeout(this.timer);
    clearTimeout(this.handGone);
    cancelAnimationFrame(this.confirm);
    this.active = false;
    clearTimeout(this.noWheel);
    clearTimeout(this.noWord);
    this.hand = this.lastHand = null;
    this.over = [];
    this.read = [];
    this.untold = [];
    this.spoke = null;
  }
}

/** Tracks a value the fingers drive, for the speed at release. */
export class Tracker {
  private samples: Sample[] = [];
  reset() {
    this.samples = [];
  }
  add(t: number, value: number) {
    pushSample(this.samples, t, value);
  }
  get speed() {
    return velocity(this.samples);
  }
}

/** True when something under the pointer scrolls along the axis (a code block, a
 *  table, the strip), wherever it is scrolled to: the fingers belong to it. */
export function scrollableInside(target: EventTarget | null, stop: Element | null, axis: Axis) {
  for (let el = target instanceof Element ? target : null; el && el !== stop; el = el.parentElement) {
    const style = getComputedStyle(el),
      overflow = axis === "x" ? style.overflowX : style.overflowY;
    if (overflow !== "auto" && overflow !== "scroll") continue;
    if (axis === "x" ? el.scrollWidth > el.clientWidth + 1 : el.scrollHeight > el.clientHeight + 1) return true;
  }
  return false;
}
