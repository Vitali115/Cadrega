/**
 * The tool panel's edge, as measured on Codex (docs/workspace.md): the width is a spring the chat follows frame by frame, not a CSS
 * transition the native page could not keep up with.
 *
 *   open     ω 45 ζ 1 · the panel's content is laid out at its final width and
 *            anchored to the window's edge, the moving edge reveals it; the tab
 *            strip rides the edge
 *   close    ω 60 ζ 1, the same reveal in reverse: gone in about 130 ms
 *   full     ω 25 ζ 1 · the chat column shrinks with its content anchored to its
 *            right edge and clipped, the panel reflows at every frame
 *   back     instant, as Codex does it
 *   reduced  instant
 */
type Spring = { from: number; to: number; t0: number; v0: number; w: number };
const spring = (
  from: number,
  to: number,
  t0: number,
  v0: number,
  omega: number,
): Spring => ({
  from,
  to,
  t0,
  v0,
  w: omega / 1000,
});
/** Critically damped: no overshoot, the edge lands where it must. */
function value(s: Spring, t: number) {
  const dt = Math.max(0, t - s.t0),
    A = s.from - s.to;
  return s.to + (A + (s.v0 + s.w * A) * dt) * Math.exp(-s.w * dt);
}
const velocity = (s: Spring, t: number) =>
  t > s.t0 ? value(s, t + 0.5) - value(s, t - 0.5) : 0;
const settled = (s: Spring, t: number) =>
  t > s.t0 + 40 &&
  Math.abs(value(s, t) - s.to) < 0.5 &&
  Math.abs(velocity(s, t)) < 0.01;

export type PanelKind = "open" | "close" | "full" | "still";
export interface PanelTarget {
  open: boolean;
  view: "side" | "full";
  width: number;
}

export class PanelMotion {
  private current: Spring | null = null;
  private kind: PanelKind = "still";
  private frame = 0;
  private last: PanelTarget | null = null;
  private reduced = matchMedia("(prefers-reduced-motion: reduce)");
  constructor(
    private workspace: HTMLElement,
    private panel: HTMLElement,
    private chat: () => HTMLElement | null,
  ) {}

  /** Where the panel's edge must go; `at` is the width without motion (a drag). */
  go(target: PanelTarget, immediate = false) {
    const previous = this.last;
    this.last = target;
    const t = performance.now(),
      to = this.pixels(target),
      from = this.current
        ? value(this.current, t)
        : previous
          ? this.pixels(previous)
          : to;
    const kind: PanelKind = !target.open
      ? "close"
      : target.view === "full"
        ? "full"
        : !previous?.open || from < 1
          ? "open"
          : "still";
    const wasFull = previous?.open && previous.view === "full";
    if (
      immediate ||
      this.reduced.matches ||
      !previous ||
      Math.abs(to - from) < 1 ||
      (wasFull && target.open && target.view === "side") ||
      (kind === "still" && this.kind === "still")
    ) {
      this.stop();
      return;
    }
    // Codex opens almost at once (84 % in the first frame) and closes in about
    // 130 ms; the full view takes its 350 ms ease. Springs in that spirit.
    const omega = kind === "close" ? 60 : kind === "full" ? 25 : 45;
    this.current = spring(
      from,
      to,
      t,
      this.current ? velocity(this.current, t) : 0,
      omega,
    );
    this.begin(kind === "still" ? "open" : kind, to);
    this.kick();
  }

  /** The window changed size: a full view keeps filling it. */
  measure() {
    if (this.last?.open && this.last.view === "full" && this.current) {
      const t = performance.now();
      this.current = spring(
        value(this.current, t),
        this.pixels(this.last),
        t,
        velocity(this.current, t),
        25,
      );
      this.kick();
    }
  }

  private pixels(target: PanelTarget) {
    if (!target.open) return 0;
    if (target.view === "full") return this.workspace.clientWidth;
    return Math.min(target.width, this.workspace.clientWidth - 145);
  }
  private begin(kind: PanelKind, to: number) {
    if (this.kind === kind) return;
    this.kind = kind;
    this.workspace.dataset.moving = kind;
    this.panel.style.setProperty("--workspace-target", `${to}px`);
    const chat = this.chat();
    if (kind === "full" && chat) {
      const width = chat.getBoundingClientRect().width;
      chat.style.setProperty("--chat-width", `${Math.round(width)}px`);
    }
  }
  private stop() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.current = null;
    this.kind = "still";
    delete this.workspace.dataset.moving;
    this.panel.style.removeProperty("--workspace-basis");
    this.panel.style.removeProperty("--workspace-hidden");
    this.panel.style.removeProperty("--workspace-target");
    this.chat()?.style.removeProperty("--chat-width");
    // Whatever tracks the layout sees the end as it saw the frames: a style change.
    this.panel.dispatchEvent(new Event("transitionend", { bubbles: true }));
  }
  private kick() {
    if (!this.frame) this.frame = requestAnimationFrame(this.tick);
  }
  private tick = () => {
    this.frame = 0;
    const s = this.current;
    if (!s) return;
    const t = performance.now(),
      x = Math.max(0, value(s, t));
    this.panel.style.setProperty("--workspace-basis", `${x.toFixed(2)}px`);
    this.panel.style.setProperty(
      "--workspace-hidden",
      `${Math.max(0, s.to - x).toFixed(2)}px`,
    );
    if (settled(s, t)) this.stop();
    else this.kick();
  };
  dispose() {
    this.stop();
  }
}
