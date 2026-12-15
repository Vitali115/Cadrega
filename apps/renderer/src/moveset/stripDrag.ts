import { Loop, pushSample, type Sample, SPACES, Spring, velocity } from "./physics";

/**
 * Dragging the tabs of the panel's strip, with the moveset's physics: the tab
 * follows the finger 1:1, the others make room with the Spaces spring, and the
 * drop carries the finger's speed into the same spring. The order is the store's
 * (`move`); the strip's own layout stays React's, this only adds transforms.
 */
const SELECTOR = ".tool-tab[data-tab-id]";
interface Slot {
  id: string;
  el: HTMLElement;
  left: number;
  width: number;
  pinned: boolean;
}
export class StripDrag {
  private offsets = new Map<string, Spring>();
  private loop = new Loop((dt) => this.frame(dt));
  private press: { id: string; x: number; pointer: number; slots: Slot[]; scroll: number } | null = null;
  private drag: { id: string; dx: number; samples: Sample[]; index: number; target: number; group: Slot[]; width: number } | null = null;
  private pending: { lefts: Map<string, number>; id: string; v: number } | null = null;
  private swallow = false;
  constructor(
    private strip: HTMLElement,
    private onMove: (from: string, to: string) => void,
    private onStart: () => void = () => {},
  ) {
    strip.addEventListener("pointerdown", this.down);
    strip.addEventListener("pointermove", this.move);
    strip.addEventListener("pointerup", this.up);
    strip.addEventListener("pointercancel", this.up);
    strip.addEventListener("click", this.click, true);
  }
  dispose() {
    this.strip.removeEventListener("pointerdown", this.down);
    this.strip.removeEventListener("pointermove", this.move);
    this.strip.removeEventListener("pointerup", this.up);
    this.strip.removeEventListener("pointercancel", this.up);
    this.strip.removeEventListener("click", this.click, true);
    this.loop.stop();
    for (const el of this.tabs()) el.style.transform = "";
  }
  get dragging() {
    return !!this.drag;
  }
  private tabs() {
    return [...this.strip.querySelectorAll<HTMLElement>(SELECTOR)];
  }
  private slots(): Slot[] {
    return this.tabs().map((el) => ({
      id: el.dataset.tabId!,
      el,
      left: el.offsetLeft,
      width: el.offsetWidth,
      pinned: el.classList.contains("is-pinned"),
    }));
  }
  private spring(id: string) {
    let s = this.offsets.get(id);
    if (!s) this.offsets.set(id, (s = new Spring(0, 0.2)));
    return s;
  }
  private down = (event: PointerEvent) => {
    if (event.button !== 0) return;
    const el = (event.target as Element).closest<HTMLElement>(SELECTOR);
    if (!el || (event.target as Element).closest(".tab-close, .tab-more-wrap, .tab-pin")) return;
    this.press = { id: el.dataset.tabId!, x: event.clientX, pointer: event.pointerId, slots: this.slots(), scroll: this.strip.scrollLeft };
  };
  private move = (event: PointerEvent) => {
    const press = this.press;
    if (!press) return;
    const dx = event.clientX - press.x + (this.strip.scrollLeft - press.scroll);
    if (!this.drag) {
      if (Math.abs(dx) < 4) return;
      const me = press.slots.find((s) => s.id === press.id)!;
      // A pinned tab moves among the pinned ones, the chat's own among theirs.
      const group = press.slots.filter((s) => s.pinned === me.pinned);
      this.drag = { id: press.id, dx, samples: [], index: group.indexOf(me), target: group.indexOf(me), group, width: me.width };
      this.strip.setPointerCapture(press.pointer);
      me.el.classList.add("is-dragging");
      this.onStart();
    }
    const d = this.drag;
    d.dx = dx;
    pushSample(d.samples, event.timeStamp, dx);
    const me = d.group[d.index]!,
      center = me.left + me.width / 2 + dx;
    let target = d.group.filter((s) => s.id !== me.id && s.left + s.width / 2 < center).length;
    target = Math.max(0, Math.min(d.group.length - 1, target));
    if (target !== d.target) {
      d.target = target;
      const step = me.width + (d.group[1] ? Math.max(0, d.group[1].left - d.group[0]!.left - d.group[0]!.width) : 2);
      d.group.forEach((s, i) => {
        if (s.id === me.id) return;
        const shift = i > d.index && i <= target ? -step : i < d.index && i >= target ? step : 0;
        void this.spring(s.id).to(shift, SPACES);
      });
    }
    this.loop.wake();
  };
  private up = () => {
    const d = this.drag;
    this.press = null;
    if (!d) return;
    this.drag = null;
    this.swallow = true;
    setTimeout(() => (this.swallow = false), 0);
    const me = d.group[d.index]!;
    me.el.classList.remove("is-dragging");
    const v = velocity(d.samples);
    if (d.target === d.index) {
      const s = this.spring(d.id);
      s.x = d.dx;
      void s.to(0, SPACES, v);
      for (const o of d.group) if (o.id !== d.id) void this.spring(o.id).to(0, SPACES);
      this.loop.wake();
      return;
    }
    // Where everything is on screen now; once the store has the new order, each
    // tab starts from there and springs into its new place.
    const lefts = new Map<string, number>();
    for (const s of d.group) lefts.set(s.id, s.left + (s.id === d.id ? d.dx : (this.offsets.get(s.id)?.x ?? 0)));
    this.pending = { lefts, id: d.id, v };
    this.onMove(d.id, d.group[d.target]!.id);
  };
  private click = (event: MouseEvent) => {
    if (!this.swallow) return;
    event.stopPropagation();
    event.preventDefault();
  };
  /** Before an order change made elsewhere (a shortcut): remember where tabs are. */
  remember(id = "") {
    const lefts = new Map<string, number>();
    for (const s of this.slots()) lefts.set(s.id, s.left + (this.offsets.get(s.id)?.x ?? 0));
    this.pending = { lefts, id, v: 0 };
  }
  /** After React laid the strip out in the new order (a layout effect calls it). */
  settle() {
    const p = this.pending;
    if (!p || this.drag) return;
    this.pending = null;
    for (const s of this.slots()) {
      const before = p.lefts.get(s.id);
      if (before === undefined) continue;
      const spring = this.spring(s.id);
      spring.x = before - s.left;
      spring.v = 0;
      void spring.to(0, SPACES, s.id === p.id ? p.v : 0);
    }
    this.loop.wake();
  }
  private frame(dt: number) {
    let moving = !!this.drag;
    const els = new Map(this.tabs().map((el) => [el.dataset.tabId!, el]));
    for (const [id, s] of this.offsets) {
      s.step(dt);
      if (s.live) moving = true;
      const el = els.get(id);
      if (!el) {
        this.offsets.delete(id);
        continue;
      }
      if (this.drag?.id === id) continue;
      el.style.transform = s.x ? `translate3d(${s.x}px,0,0)` : "";
      if (!s.live && s.x === 0) this.offsets.delete(id);
    }
    if (this.drag) {
      const el = els.get(this.drag.id);
      if (el) el.style.transform = `translate3d(${this.drag.dx}px,0,0)`;
    }
    return moving;
  }
}
