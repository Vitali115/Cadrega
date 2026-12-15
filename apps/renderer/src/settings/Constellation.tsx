import { useEffect, useRef } from "react";
import { CHANGE_MS, HERO_SCALE, UNIT_H, UNIT_W, constellation, constellationWords, frameAt, type Layout, type Limits } from "./constellationLayout";
import { useT } from "../i18n";
import "./orchestra-constellation.css";

/**
 * How a picture is drawn from the units. The hero is the tiles' picture made big (the owner
 * found the small ones the more beautiful, 18 November 2026): the same rings, the same few
 * pearls, the same proportions, only the pearls do not grow as much as the box, so they stay
 * pearls and not marbles, and the lines thicken a little to keep their weight.
 */
const KINDS = {
  hero: { pearl: 0.78, root: 0.8 },
  tile: { pearl: 1, root: 1 },
} as const;

/**
 * One Costellazione on its own element: a change of size plays the choreography when it may
 * (on screen, motion allowed), and is drawn at once when it may not. Frames run only while a
 * change plays; at rest nothing is asked of the page.
 */
export class ConstellationView {
  readonly el = document.createElement("div");
  private shown: Layout | null = null;
  private from: Layout | null = null;
  private to: Layout | null = null;
  private start = 0;
  private raf = 0;
  private parts = { root: document.createElement("i"), rings: [] as HTMLElement[], more: [] as HTMLElement[], pearls: new Map<string, HTMLElement>() };
  private k: number;
  private chip: string;
  constructor(
    width: number,
    private kind: keyof typeof KINDS = "tile",
  ) {
    this.k = width / UNIT_W;
    this.el.className = `cst is-${kind}`;
    this.el.style.width = `${width}px`;
    this.el.style.height = `${UNIT_H * this.k}px`;
    // The «+N» chips are sized for the hero at its full width; narrower, they shrink with it.
    this.chip = Math.min(1, this.k / HERO_SCALE).toFixed(3);
    this.parts.root.className = "cst-root";
    this.el.append(this.parts.root);
  }
  /**
   * Shows these numbers: the change played from what is shown (`animate`), or drawn at once.
   * `entrance`: from nothing, as when the page opens.
   */
  go(limits: Limits, animate: boolean, entrance = false) {
    const next = this.layout(limits);
    this.from = entrance ? null : this.shown;
    this.to = next;
    this.shown = next;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (!animate) return this.draw(CHANGE_MS);
    this.start = performance.now();
    const tick = (now: number) => {
      const t = now - this.start;
      this.draw(t);
      this.raf = t < CHANGE_MS ? requestAnimationFrame(tick) : 0;
    };
    this.draw(0);
    this.raf = requestAnimationFrame(tick);
  }
  /** The layout in units; the hero writes the «+N», so its rings keep a gap for them. */
  private layout(limits: Limits) {
    return constellation(limits, this.kind === "hero" ? HERO_SCALE : undefined);
  }
  /** A change set without playing it, for a still at a given time (the filmstrip). */
  set(from: Limits | null, to: Limits) {
    this.from = from ? this.layout(from) : null;
    this.to = this.layout(to);
    this.shown = this.to;
  }
  /** Ends a change under way at its end (the page went out of sight, motion was turned off). */
  settle() {
    if (!this.raf) return;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.draw(CHANGE_MS);
  }
  /** The picture `t` ms into the change. */
  draw(t: number) {
    if (!this.to) return;
    const f = frameAt(this.from, this.to, t),
      k = this.k,
      look = KINDS[this.kind],
      P = this.parts;
    const root = f.root * k * look.root;
    P.root.style.cssText = `width:${root}px;height:${root}px;transform:translate(${(f.cx * k - root / 2).toFixed(1)}px,${(f.cy * k - root / 2).toFixed(1)}px) scale(${f.rootS.toFixed(3)})`;
    f.rings.forEach((r, l) => {
      let ring = P.rings[l],
        more = P.more[l];
      if (!ring) {
        ring = document.createElement("i");
        ring.className = "cst-ring";
        this.el.insertBefore(ring, P.root);
        P.rings[l] = ring;
      }
      if (!more) {
        more = document.createElement("i");
        more.className = "cst-more";
        this.el.append(more);
        P.more[l] = more;
      }
      ring.classList.toggle("is-more", r.more > 0);
      const rx = r.rx * k,
        ry = r.ry * k;
      ring.style.cssText = `width:${(rx * 2).toFixed(1)}px;height:${(ry * 2).toFixed(1)}px;transform:translate(${(f.cx * k - rx).toFixed(1)}px,${(f.cy * k - ry).toFixed(1)}px) scale(${r.s.toFixed(3)});opacity:${r.o.toFixed(3)}`;
      // «+N» on its own ring, in the gap the layout keeps for it (`label`), over the dots.
      const show = this.kind === "hero" && r.more > 0;
      more.textContent = show ? `+${r.more}` : "";
      more.style.cssText = show
        ? `--cst-chip:${this.chip};transform:translate(${(f.cx * k + Math.cos(r.label) * rx * r.s).toFixed(1)}px,${(f.cy * k + Math.sin(r.label) * ry * r.s).toFixed(1)}px);opacity:${(r.moreO * (r.s > 0.9 ? 1 : 0)).toFixed(2)}`
        : "opacity:0";
    });
    for (let l = f.rings.length; l < P.rings.length; l++) {
      P.rings[l]!.style.opacity = "0";
      P.more[l]!.textContent = "";
    }
    const seen = new Set<string>();
    for (const [key, p] of f.pearls) {
      seen.add(key);
      let pearl = P.pearls.get(key);
      if (!pearl) {
        pearl = document.createElement("i");
        pearl.className = "cst-pearl";
        pearl.append(document.createElement("b"));
        this.el.append(pearl);
        P.pearls.set(key, pearl);
      }
      const size = p.size * k * look.pearl;
      pearl.style.cssText = `width:${size.toFixed(1)}px;height:${size.toFixed(1)}px;transform:translate(${(p.x * k - size / 2).toFixed(1)}px,${(p.y * k - size / 2).toFixed(1)}px) scale(${p.s.toFixed(3)});opacity:${p.o.toFixed(3)}`;
      (pearl.firstChild as HTMLElement).style.opacity = p.lit.toFixed(3);
    }
    for (const [key, pearl] of P.pearls) if (!seen.has(key)) pearl.style.opacity = "0";
  }
  dispose() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }
}

const REDUCE = "(prefers-reduced-motion: reduce)";
const reducedMotion = () => typeof matchMedia === "function" && matchMedia(REDUCE).matches;

/**
 * The Costellazione in a page. `hero` plays a change of size (and its entrance, and «Rivedi»
 * through `replay`) while it is on screen and motion is allowed; otherwise, and always for a
 * tile, the picture is drawn still. The hero's entrance waits until it is first seen (a page
 * opened on a row far below draws it still); a change under way ends on its final picture when
 * the page leaves the screen, the window hides or reduced motion is turned on. Its words are the
 * picture's, for a screen reader.
 */
export function Constellation({ limits, width, kind = "tile", replay = 0, label = true }: { limits: Limits; width: number; kind?: "hero" | "tile"; replay?: number; label?: boolean }) {
  // Its words are said in the language in force: a change of it draws them again.
  useT();
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<ConstellationView | null>(null);
  const seen = useRef(false);
  const latest = useRef(limits);
  latest.current = limits;
  // Drawn once already: a new view (a new width) is drawn at once, never entered again.
  const born = useRef(false);
  // The entrance waits for the first word of the observer.
  const entering = useRef(false);
  const may = () => kind === "hero" && seen.current && !document.hidden && !reducedMotion();
  useEffect(() => {
    const v = new ConstellationView(width, kind);
    view.current = v;
    host.current!.replaceChildren(v.el);
    let observer: IntersectionObserver | undefined;
    if (kind === "hero" && typeof IntersectionObserver === "function") {
      entering.current = !born.current;
      if (born.current) v.go(latest.current, false);
      observer = new IntersectionObserver((entries) => {
        seen.current = entries[entries.length - 1]!.isIntersecting;
        if (entering.current) {
          entering.current = false;
          v.go(latest.current, may(), true);
        } else if (!seen.current) v.settle();
      });
      observer.observe(host.current!);
    } else v.go(latest.current, false);
    born.current = true;
    // Hidden window: whatever plays ends at its end, and nothing more is drawn.
    const hidden = () => document.hidden && v.settle();
    document.addEventListener("visibilitychange", hidden);
    // Reduced motion turned on while a change plays: the final picture at once.
    const motion = typeof matchMedia === "function" ? matchMedia(REDUCE) : undefined;
    const still = (e: { matches: boolean }) => e.matches && v.settle();
    motion?.addEventListener?.("change", still);
    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", hidden);
      motion?.removeEventListener?.("change", still);
      v.dispose();
      view.current = null;
    };
  }, [width, kind]);
  // A change of the numbers plays from what is shown.
  const key = `${limits.parallel}:${limits.depth}:${limits.total}`;
  const shown = useRef(key);
  useEffect(() => {
    if (shown.current === key) return;
    shown.current = key;
    entering.current = false;
    view.current?.go(limits, may());
  }, [key]);
  useEffect(() => {
    if (!replay) return;
    entering.current = false;
    view.current?.go(latest.current, may(), true);
  }, [replay]);
  return <div ref={host} className="cst-host" role={label ? "img" : undefined} aria-label={label ? constellationWords(limits) : undefined} aria-hidden={label ? undefined : true} />;
}
