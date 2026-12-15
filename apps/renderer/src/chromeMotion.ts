import { flushSync } from "react-dom";
import { Cell } from "@cadrega/client";

/**
 * Where the Bots live and whether the sidebar is open, and the one motion that
 * carries the window between those states. Ported from the curated board
 * ~/Downloads/cadrega-bot-motion.html ("motion v2"): the endpoint layout is
 * committed once, then positions only are interpolated (no scale, no animated
 * layout sizes) on quintic Hermite segments, so a change of mind mid-flight picks
 * up the current position, speed and acceleration. The Bots' faces fly between
 * the sidebar rows and the rail, the Bot section's text fades on its own; the
 * sidebar toggle, like New chat, is at once where the layout puts it.
 */
export type BotsPlace = "rail" | "sidebar";
export interface ChromeState {
  mode: BotsPlace;
  collapsed: boolean;
}

const narrowQuery = "(max-width: 900px)";
const matches = (query: string) => !!window.matchMedia?.(query).matches;

export const chromeState = new Cell<ChromeState>({
  mode: "sidebar",
  collapsed: matches(narrowQuery),
});
/** True while the chrome moves: hover cards and tips wait for it to settle. */
export const chromeMoving = new Cell(false);

const RAIL = 64,
  TITLEBAR = 50,
  EDGE = 4,
  RADIUS = 12,
  AVATAR = 44;

type Box = { x: number; y: number; w: number; h: number };
interface Segment {
  start: number;
  duration: number;
  from: number;
  to: number;
  c: number[];
}
interface Sample {
  v: number;
  d: number;
  a: number;
  u: number;
  done: boolean;
}
interface Layout {
  base: { x: number; y: number };
  x: Segment;
  y: Segment;
  now?: { x: Sample; y: Sample };
}
interface Flight {
  el: HTMLElement;
  bend: number;
  x: Segment;
  y: Segment;
  o: Segment;
  now?: { x: Sample; y: Sample; o: Sample };
}

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const smooth = (u: number) => u * u * u * (10 + u * (-15 + 6 * u));
const boxOf = (el: Element): Box => {
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
};
/** Matches the current position, velocity and acceleration, and reaches the
 *  destination with zero velocity and acceleration: retargeting is C2. */
function segment(from: number, to: number, start: number, duration: number, velocity = 0, acceleration = 0): Segment {
  const T = duration / 1000,
    d = to - from,
    v = velocity * T,
    a = acceleration * T * T;
  return {
    start,
    duration,
    from,
    to,
    c: [from, v, a / 2, 10 * d - 6 * v - 1.5 * a, -15 * d + 8 * v + 1.5 * a, 6 * d - 3 * v - 0.5 * a],
  };
}
function sample(s: Segment, now: number): Sample {
  if (now < s.start) return { v: s.from, d: 0, a: 0, u: 0, done: false };
  const u = clamp((now - s.start) / s.duration),
    [c0, c1, c2, c3, c4, c5] = s.c as [number, number, number, number, number, number],
    T = s.duration / 1000;
  if (u >= 1) return { v: s.to, d: 0, a: 0, u: 1, done: true };
  return {
    v: c0 + u * (c1 + u * (c2 + u * (c3 + u * (c4 + u * c5)))),
    d: (c1 + u * (2 * c2 + u * (3 * c3 + u * (4 * c4 + u * 5 * c5)))) / T,
    a: (2 * c2 + u * (6 * c3 + u * (12 * c4 + u * 20 * c5))) / (T * T),
    u,
    done: false,
  };
}
let cloneCount = 0;
/** A copy of a live drawing with its own ids, so its masks and gradients resolve
 *  to themselves while the original is hidden. */
function freshClone(el: Element) {
  const copy = el.cloneNode(true) as Element,
    n = ++cloneCount,
    ids = new Map<string, string>();
  for (const node of [copy, ...copy.querySelectorAll("[id]")])
    if (node.id) {
      ids.set(node.id, `${node.id}-f${n}`);
      node.id = `${node.id}-f${n}`;
    }
  if (ids.size)
    for (const node of [copy, ...copy.querySelectorAll("*")])
      for (const attr of [...node.attributes]) {
        if (!attr.value.includes("#")) continue;
        const next = attr.value.replace(/url\(#([^)]+)\)|^#(.+)$/g, (m, a: string | undefined, b: string | undefined) => {
          const id = a ?? b!;
          const to = ids.get(id);
          return to ? (a ? `url(#${to})` : `#${to}`) : m;
        });
        if (next !== attr.value) node.setAttribute(attr.name, next);
      }
  copy.removeAttribute("data-bot-avatar");
  return copy as HTMLElement;
}
/** A field with text in it: there ⌥← and ⌥→ move by words and stay the field's. */
const isWriting = (target: EventTarget | null) => {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return target.value !== "";
  return target.tagName === "SELECT" || (target.isContentEditable && !!target.textContent);
};

class ChromeMotion {
  private root: HTMLElement | null = null;
  private edgePath: SVGPathElement | null = null;
  private dividerPath: SVGPathElement | null = null;
  private tickPath: SVGPathElement | null = null;
  private fleet: HTMLDivElement | null = null;
  private labels: HTMLDivElement | null = null;
  private status: HTMLSpanElement | null = null;
  private labelSection: HTMLElement | null = null;
  private labelOrigin: { x: number; y: number } | null = null;
  /** The sidebar's scrolling list, top and bottom insets, in each layout. */
  private scrollBox: Record<BotsPlace, { top: number; bottom: number }> = {
    sidebar: { top: 123, bottom: 54 },
    rail: { top: 135, bottom: 4 },
  };
  private motion = {
    duration: 300,
    stagger: 5,
    bend: -10,
    raf: 0,
    run: null as null | { p: Segment; c: Segment },
    p: 1,
    c: 0,
    pv: 0,
    pa: 0,
    cv: 0,
    ca: 0,
    layouts: new Map<HTMLElement, Layout>(),
    avatars: new Map<string, Flight>(),
    focus: false,
  };
  private cleanup: (() => void) | null = null;
  /** Persists a new place for the Bots (sidebarStore.setBots). */
  onPlace: ((mode: BotsPlace) => void) | null = null;
  /** Persists the sidebar put away or shown again (sidebarStore.setHidden). */
  onCollapse: ((collapsed: boolean) => void) | null = null;

  private q<T extends Element = HTMLElement>(selector: string) {
    return (this.root?.querySelector<T & Element>(selector) ?? null) as T | null;
  }
  private get card() {
    return this.q(".cc-card");
  }
  private get sidebar() {
    return this.q("#sidebar");
  }
  private get rail() {
    return this.q(".cc-rail");
  }
  private get main() {
    return this.q(".cc-main");
  }
  private get sidebarWidth() {
    return this.card?.offsetWidth || 312;
  }
  get running() {
    return !!this.motion.run;
  }

  attach(root: HTMLElement) {
    if (this.root === root) return;
    this.detach();
    this.root = root;
    const s = chromeState.get();
    this.motion.p = s.mode === "rail" ? 1 : 0;
    this.motion.c = s.collapsed ? 1 : 0;
    root.classList.add("motion-ready");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("cc-motion-outline");
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = '<path/><path class="cc-motion-rule"/><path class="cc-motion-rule"/>';
    root.appendChild(svg);
    [this.edgePath, this.dividerPath, this.tickPath] = [...svg.children] as SVGPathElement[];
    const fleet = document.createElement("div");
    fleet.className = "cc-motion-fleet";
    fleet.setAttribute("aria-hidden", "true");
    fleet.inert = true;
    const labels = document.createElement("div");
    labels.className = "cc-motion-labels";
    labels.setAttribute("aria-hidden", "true");
    labels.inert = true;
    const status = document.createElement("span");
    status.className = "cc-motion-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    root.appendChild(status);
    this.fleet = fleet;
    this.labels = labels;
    this.status = status;
    this.applyClasses(s);
    this.measureFooter();
    this.paint(this.motion.p, this.motion.c);

    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const onReduced = () => this.motion.run && this.finish();
    reduced?.addEventListener("change", onReduced);
    const onVisibility = () => document.hidden && this.motion.run && this.finish();
    document.addEventListener("visibilitychange", onVisibility);
    let resizeFrame = 0;
    const onResize = () => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => {
        this.finish();
        this.measureFooter();
        this.paint(this.motion.p, this.motion.c);
      });
    };
    window.addEventListener("resize", onResize);
    // The sidebar's width moves the rule between it and the chat.
    const observer = new ResizeObserver(() => {
      if (!this.motion.run) this.paint(this.motion.p, this.motion.c);
    });
    if (this.card) observer.observe(this.card);
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (isWriting(event.target) || document.querySelector(".runtime-catalog, .cx-backdrop, [data-cx-menu]")) return;
      event.preventDefault();
      this.setMode(event.key === "ArrowLeft" ? "rail" : "sidebar");
    };
    window.addEventListener("keydown", onKey);
    this.cleanup = () => {
      reduced?.removeEventListener("change", onReduced);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", onKey);
      cancelAnimationFrame(resizeFrame);
      observer.disconnect();
      svg.remove();
      status.remove();
    };
  }
  detach() {
    if (!this.root) return;
    this.finish();
    this.cleanup?.();
    this.cleanup = null;
    this.root.classList.remove("motion-ready");
    this.root = null;
  }

  setMode(mode: BotsPlace) {
    this.transitionTo(mode, chromeState.get().collapsed);
  }
  toggleSidebar() {
    const s = chromeState.get();
    this.transitionTo(s.mode, !s.collapsed);
  }
  setCollapsed(collapsed: boolean) {
    this.transitionTo(chromeState.get().mode, collapsed);
  }
  /** A state that arrives from storage: no motion, nothing to announce. */
  jump(next: Partial<ChromeState>) {
    const s = { ...chromeState.get(), ...next };
    if (s.mode === chromeState.get().mode && s.collapsed === chromeState.get().collapsed) return;
    this.finish();
    this.root?.classList.add("instant");
    flushSync(() => chromeState.set(s));
    this.applyClasses(s);
    this.motion.p = s.mode === "rail" ? 1 : 0;
    this.motion.c = s.collapsed ? 1 : 0;
    this.paint(this.motion.p, this.motion.c);
    void this.root?.offsetWidth;
    this.root?.classList.remove("instant");
  }

  private applyClasses(s: ChromeState) {
    const root = this.root;
    if (!root) return;
    root.classList.toggle("mode-rail", s.mode === "rail");
    root.classList.toggle("mode-sidebar", s.mode === "sidebar");
    root.classList.toggle("collapsed", s.collapsed);
  }
  private measureFooter() {
    const footer = this.q(".sb-footer");
    if (footer && this.root) this.root.style.setProperty("--footer-h", `${footer.offsetHeight || 54}px`);
  }

  private paint(p: number, c: number) {
    const root = this.root,
      card = this.card,
      rail = this.rail;
    if (!root || !card || !rail) return;
    p = clamp(p);
    c = clamp(c);
    const W = root.clientWidth,
      H = root.clientHeight,
      S = this.sidebarWidth,
      x = RAIL * p,
      top = TITLEBAR * p,
      bottom = EDGE * p,
      r = RADIUS * p;
    card.style.transform = `translate3d(${x - S * c}px,0,0)`;
    card.style.clipPath = `inset(${top}px ${S * c}px ${bottom}px 0 round ${r}px 0 0 ${r}px)`;
    rail.style.transform = `translate3d(${-RAIL * (1 - p)}px,0,0)`;
    rail.style.opacity = String(p);
    const footer = this.q(".sb-footer");
    if (footer) for (const el of footer.children) (el as HTMLElement).style.opacity = String(1 - p);
    const right = W - EDGE * p,
      low = H - EDGE,
      edgeTop = TITLEBAR;
    this.edgePath?.setAttribute(
      "d",
      `M ${x + r} ${edgeTop} H ${right - r} Q ${right} ${edgeTop} ${right} ${edgeTop + r} V ${low - r} Q ${right} ${low} ${right - r} ${low} H ${x + r} Q ${x} ${low} ${x} ${low - r} V ${edgeTop + r} Q ${x} ${edgeTop} ${x + r} ${edgeTop} Z`,
    );
    if (this.edgePath) this.edgePath.style.opacity = String(p);
    const dx = S * (1 - c) + x;
    this.dividerPath?.setAttribute("d", `M ${dx - 0.5} ${edgeTop} V ${low}`);
    if (this.dividerPath) this.dividerPath.style.opacity = String(p * (1 - c));
    // The main column's rectangle, cut out of the chrome's layer on a translucent window.
    const hole = matches(narrowQuery) ? x : dx;
    root.style.setProperty(
      "--chrome-hole",
      `polygon(evenodd, 0 0, ${W}px 0, ${W}px ${H}px, 0 ${H}px, 0 0, ${hole}px ${top}px, ${right}px ${top}px, ${right}px ${low}px, ${hole}px ${low}px, ${hole}px ${top}px)`,
    );
    this.tickPath?.setAttribute("d", `M ${dx - 0.5} 14 V 36`);
    if (this.tickPath) this.tickPath.style.opacity = String(p * (1 - c));
    if (this.labelSection && this.labelOrigin && this.labels) {
      // The text fades on its own; the faces are carried by the fleet.
      const fade = 1 - smooth(clamp(p / 0.25));
      this.labelSection.style.transform = `translate3d(${this.labelOrigin.x + x - S * c + 8 * p}px,${this.labelOrigin.y + 12 * p}px,0)`;
      this.labelSection.style.opacity = String(fade * (1 - c));
      const { sidebar: a, rail: b } = this.scrollBox;
      const sy = a.top + (b.top - a.top) * p,
        sb = a.bottom + (b.bottom - a.bottom) * p;
      this.labels.style.clipPath = `inset(${sy}px ${Math.max(0, W - (x + S * (1 - c)))}px ${sb}px ${Math.max(0, x - S * c)}px)`;
    }
  }

  /** What moves with the layout: the sidebar's blocks against the card, the
   *  chat's column against the main column, each against the nearest mover
   *  that holds it. */
  private movers() {
    const root = this.root!;
    const els: HTMLElement[] = [
      ...root.querySelectorAll<HTMLElement>(
        "#sidebar .sb-nav > .sb-row, #sidebar .sb-scroll-content > :is(.sb-section-header, .sb-projects, .sb-pinned, .sb-empty), #sidebar .sb-footer",
      ),
    ];
    const main = this.main;
    if (main) {
      els.push(main);
      els.push(
        ...main.querySelectorAll<HTMLElement>(
          "#workspace > *, #agents > .split-root > .leaf, .leaf > .pane-header > *, .tools-header > *",
        ),
      );
    }
    return [...new Set(els)].filter((el) => el.getBoundingClientRect().width > 0);
  }
  private positions() {
    const card = this.card!,
      main = this.main,
      list = this.movers(),
      set = new Set(list),
      rects = new Map(list.map((el) => [el, boxOf(el)]));
    const cardBox = boxOf(card);
    return new Map(
      list.map((el) => {
        const r = { ...rects.get(el)! };
        if (card.contains(el)) r.x -= cardBox.x;
        else if (el !== main) {
          let holder = el.parentElement;
          while (holder && !set.has(holder)) holder = holder.parentElement;
          const h = holder && rects.get(holder);
          if (h) {
            r.x -= h.x;
            r.y -= h.y;
          }
        }
        return [el, r] as const;
      }),
    );
  }

  /** The Bots in both places, by id: their faces in the rows and tiles, their squares in the rail. */
  private botIds() {
    const ids = new Set<string>();
    this.root?.querySelectorAll<HTMLElement>("[data-bot-avatar]").forEach((el) => ids.add(el.dataset.botAvatar!));
    this.root?.querySelectorAll<HTMLElement>(".cc-rail [data-bot]").forEach((el) => ids.add(el.dataset.bot!));
    return [...ids];
  }
  private face(id: string, mode: BotsPlace) {
    const root = this.root!;
    const esc = CSS.escape(id);
    return mode === "rail"
      ? root.querySelector<HTMLElement>(`.cc-rail [data-bot="${esc}"] .cc-av > :first-child`)
      : root.querySelector<HTMLElement>(`#sidebar [data-bot-avatar="${esc}"] > :is(.sb-bot-group, .bot-mark, .bot-mark-photo)`);
  }
  private holder(id: string, mode: BotsPlace) {
    const esc = CSS.escape(id);
    return mode === "rail"
      ? this.root!.querySelector<HTMLElement>(`.cc-rail [data-bot="${esc}"] .cc-av`)
      : this.root!.querySelector<HTMLElement>(`#sidebar [data-bot-avatar="${esc}"]`);
  }
  private avatarPosition(id: string, mode: BotsPlace, collapsed: boolean) {
    const isRail = mode === "rail",
      el = this.face(id, mode),
      alt = isRail ? this.q(".cc-rail .cc-more") : null,
      r = el ? boxOf(el) : alt ? boxOf(alt) : { x: 10, y: 60, w: AVATAR, h: AVATAR };
    const scroll = this.q("#sidebar .sb-scroll");
    const viewport = isRail
      ? { y: TITLEBAR, h: Math.max(AVATAR, (this.root?.clientHeight ?? innerHeight) - 155) }
      : scroll
        ? boxOf(scroll)
        : { x: 0, y: 0, w: 0, h: 0 };
    const y = r.y + (r.h - AVATAR) / 2;
    const visible = !!el && (isRail || !collapsed) && y >= viewport.y - 2 && y + AVATAR <= viewport.y + viewport.h + 2;
    return {
      x: r.x + (r.w - AVATAR) / 2,
      y: clamp(y, viewport.y, Math.max(viewport.y, viewport.y + viewport.h - AVATAR)),
      opacity: visible ? 1 : 0,
    };
  }
  private makeAvatar(id: string, from: BotsPlace) {
    const source = this.face(id, from) ?? this.face(id, from === "rail" ? "sidebar" : "rail");
    const el = document.createElement("div");
    el.className = "cc-motion-avatar";
    el.dataset.bot = id;
    if (source) el.appendChild(freshClone(source));
    this.fleet!.appendChild(el);
    return el;
  }
  private prepareLabels(mode: BotsPlace) {
    const section = this.q("#sidebar .sb-bots"),
      sidebar = this.sidebar,
      card = this.card;
    if (!section || !sidebar || !card || !this.labels) return;
    if (!this.labelSection) {
      const copy = section.cloneNode(true) as HTMLElement;
      copy.style.opacity = "0";
      const skin = getComputedStyle(sidebar);
      for (const name of ["--sb-bg", "--sb-fg", "--sb-fg-label", "--sb-fg-idle", "--sb-muted", "--sb-section", "--sb-hover", "--sb-selected", "--sb-border", "--sb-ring", "--sb-row"])
        copy.style.setProperty(name, skin.getPropertyValue(name));
      copy.style.color = skin.color;
      copy.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
      copy.querySelectorAll(".sb-bot-avatar, .sb-bot-tile-avatar").forEach((el) => el.replaceChildren());
      copy.querySelectorAll("[data-bot-avatar]").forEach((el) => el.removeAttribute("data-bot-avatar"));
      this.labels.appendChild(copy);
      this.labelSection = copy;
    }
    // Only the expanded endpoint is sampled, never a clipped or moved row.
    if (mode === "sidebar") {
      const r = boxOf(section);
      this.labelOrigin = { x: r.x - boxOf(card).x, y: r.y };
    }
    const scroll = this.q("#sidebar .sb-scroll");
    if (scroll && this.root) {
      const r = boxOf(scroll),
        rootBox = boxOf(this.root);
      this.scrollBox[mode] = { top: r.y - rootBox.y, bottom: rootBox.y + rootBox.h - (r.y + r.h) };
    }
  }
  private restoreOriginals() {
    this.root?.querySelectorAll(".cc-transporting").forEach((el) => el.classList.remove("cc-transporting"));
    this.q(".cc-bots-wrap")?.style.removeProperty("visibility");
  }

  /** Ends any motion at its destination. */
  finish() {
    const m = this.motion;
    if (!m.run && !m.raf) return;
    cancelAnimationFrame(m.raf);
    m.raf = 0;
    m.layouts.forEach((_, el) => {
      el.style.removeProperty("translate");
      el.style.removeProperty("will-change");
    });
    m.layouts.clear();
    m.avatars.clear();
    m.run = null;
    const s = chromeState.get();
    m.p = s.mode === "rail" ? 1 : 0;
    m.c = s.collapsed ? 1 : 0;
    m.pv = m.pa = m.cv = m.ca = 0;
    this.restoreOriginals();
    this.fleet?.replaceChildren();
    this.fleet?.remove();
    this.labels?.replaceChildren();
    this.labels?.remove();
    this.labelSection = this.labelOrigin = null;
    this.root?.classList.remove("switching");
    if (this.root) this.root.dataset.motionState = "idle";
    this.paint(m.p, m.c);
    if (m.focus) {
      const target = s.collapsed
        ? this.q(".cc-toggle")
        : s.mode === "rail"
          ? this.q(".cc-move-right")
          : this.q(".cc-move-left");
      target?.focus({ preventScroll: true });
      m.focus = false;
    }
    chromeMoving.set(false);
  }

  private render(now: number) {
    const m = this.motion;
    if (!m.run) return true;
    const sp = sample(m.run.p, now),
      sc = sample(m.run.c, now);
    m.p = sp.v;
    m.pv = sp.d;
    m.pa = sp.a;
    m.c = sc.v;
    m.cv = sc.d;
    m.ca = sc.a;
    this.paint(sp.v, sc.v);
    let done = sp.done && sc.done;
    m.layouts.forEach((r, el) => {
      const x = sample(r.x, now),
        y = sample(r.y, now);
      r.now = { x, y };
      el.style.translate = `${x.v - r.base.x}px ${y.v - r.base.y}px`;
      done = done && x.done && y.done;
    });
    m.avatars.forEach((r) => {
      const x = sample(r.x, now),
        y = sample(r.y, now),
        o = sample(r.o, now);
      // A 10 px lateral arc, with zero first and second derivatives at either end.
      const u = x.u,
        T = r.x.duration / 1000,
        B = r.bend;
      const bump = B * 64 * (u ** 3 - 3 * u ** 4 + 3 * u ** 5 - u ** 6);
      const bv = (B * 64 * (3 * u ** 2 - 12 * u ** 3 + 15 * u ** 4 - 6 * u ** 5)) / T;
      const ba = (B * 64 * (6 * u - 36 * u ** 2 + 60 * u ** 3 - 30 * u ** 4)) / (T * T);
      r.now = { x: { ...x, v: x.v + bump, d: x.d + bv, a: x.a + ba }, y, o };
      r.el.style.transform = `translate3d(${x.v + bump}px,${y.v}px,0)`;
      r.el.style.opacity = String(clamp(o.v));
      done = done && x.done && y.done && o.done;
    });
    return done;
  }
  private frame = (now: number) => {
    if (this.render(now)) this.finish();
    else this.motion.raf = requestAnimationFrame(this.frame);
  };

  transitionTo(next: BotsPlace, collapsed = chromeState.get().collapsed) {
    const root = this.root,
      from = chromeState.get();
    if (next === from.mode && collapsed === from.collapsed) return;
    if (!root || !this.card || !this.rail) {
      chromeState.set({ mode: next, collapsed });
      if (next !== from.mode) this.onPlace?.(next);
      if (collapsed !== from.collapsed) this.onCollapse?.(collapsed);
      return;
    }
    const m = this.motion,
      now = performance.now(),
      interrupted = !!m.run;
    if (interrupted) this.render(now);
    cancelAnimationFrame(m.raf);
    const oldP = m.p,
      oldC = m.c,
      sourceLayouts = this.positions(),
      previousLayouts = m.layouts,
      previousAvatars = m.avatars,
      ids = this.botIds();
    const sources = ids.map((id) => {
      const r = previousAvatars.get(id);
      return r?.now ? { x: r.now.x.v, y: r.now.y.v, opacity: r.now.o.v } : this.avatarPosition(id, from.mode, from.collapsed);
    });
    this.prepareLabels(from.mode);
    const focus = document.activeElement;
    m.focus = !!(
      focus &&
      (focus.closest(".cc-move-left, .cc-move-right") ||
        (focus.closest(".sb-bots, .cc-rail") && !focus.closest(".cc-more")))
    );
    // Commit the endpoint layout once. The DOM, the fields and the scroll stay.
    previousLayouts.forEach((_, el) => el.style.removeProperty("translate"));
    root.classList.add("instant");
    const target: ChromeState = { mode: next, collapsed };
    flushSync(() => chromeState.set(target));
    this.applyClasses(target);
    const targetP = next === "rail" ? 1 : 0,
      targetC = collapsed ? 1 : 0;
    this.paint(targetP, targetC);
    const destinations = this.positions(),
      targets = ids.map((id) => this.avatarPosition(id, next, collapsed));
    this.prepareLabels(next);
    root.classList.remove("instant");
    if (next !== from.mode) {
      this.onPlace?.(next);
      if (this.status) this.status.textContent = next === "rail" ? "Bot nella barra laterale sinistra." : "Bot nella lista delle chat.";
    }
    if (collapsed !== from.collapsed) this.onCollapse?.(collapsed);
    if (matches("(prefers-reduced-motion: reduce)") || document.hidden) {
      m.run = { p: segment(targetP, targetP, now, 0), c: segment(targetC, targetC, now, 0) };
      this.finish();
      return;
    }
    chromeMoving.set(true);
    root.classList.add("switching");
    root.dataset.motionState = "moving";
    root.append(this.fleet!, this.labels!);
    const wrap = this.q(".cc-bots-wrap");
    if (wrap) wrap.style.visibility = "hidden";
    const dur = m.duration;
    m.run = {
      p: segment(oldP, targetP, now, dur, m.pv, m.pa),
      c: segment(oldC, targetC, now, dur, m.cv, m.ca),
    };
    m.layouts = new Map();
    destinations.forEach((d, el) => {
      const s = sourceLayouts.get(el);
      if (!s) return;
      const prev = previousLayouts.get(el)?.now;
      if (!prev && Math.abs(s.x - d.x) < 0.01 && Math.abs(s.y - d.y) < 0.01) return;
      m.layouts.set(el, {
        base: d,
        x: segment(s.x, d.x, now, dur, prev?.x.d ?? 0, prev?.x.a ?? 0),
        y: segment(s.y, d.y, now, dur, prev?.y.d ?? 0, prev?.y.a ?? 0),
      });
      el.style.willChange = "translate";
    });
    m.avatars = new Map();
    ids.forEach((id, i) => {
      const s = sources[i]!,
        d = targets[i]!,
        prev = previousAvatars.get(id);
      if (!prev && !s.opacity && !d.opacity) return;
      const delay = interrupted ? 0 : Math.min(i * m.stagger, 30),
        start = now + delay;
      const el = prev?.el ?? this.makeAvatar(id, from.mode);
      this.holder(id, "sidebar")?.classList.add("cc-transporting");
      this.holder(id, "rail")?.classList.add("cc-transporting");
      const bend = !interrupted && Math.abs(d.y - s.y) > 20 ? m.bend : 0;
      m.avatars.set(id, {
        el,
        bend,
        x: segment(s.x, d.x, start, dur, prev?.now?.x.d ?? 0, prev?.now?.x.a ?? 0),
        y: segment(s.y, d.y, start, dur, prev?.now?.y.d ?? 0, prev?.now?.y.a ?? 0),
        o: segment(s.opacity, d.opacity, start, dur),
      });
    });
    // Old flights of faces no longer on screen end where they are.
    previousAvatars.forEach((r, id) => {
      if (!m.avatars.has(id)) r.el.remove();
    });
    // The sidebar toggle does not fly: like New chat it is at once where the
    // layout puts it.
    this.render(now);
    m.raf = requestAnimationFrame(this.frame);
  }
}

export const chromeMotion = new ChromeMotion();
