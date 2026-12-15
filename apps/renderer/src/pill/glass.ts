import type { GlassSurface } from "./bridge";

/** The pill's surfaces that become glass: the bar, the bar while writing, the cards and their ×, the deck's bar. */
const SURFACES = ".pl-pill, .pl-compose, .pl-card, .pl-x, .pl-pip-head";

/**
 * Keeps the native glass (apps/desktop/native/glass.mm) under the pill's
 * surfaces where the page draws them: through transforms (a deck's cards are
 * scaled), fades, the scrolling list's clip and the stacking of the cards. It
 * measures on every frame only while something moves, then rests; the desktop
 * hears only changes. Returns the stop, which takes the glass away.
 */
export function syncGlass(root: HTMLElement, send: (surfaces: GlassSurface[]) => void) {
  const ids = new WeakMap<Element, string>();
  let next = 0,
    last = "",
    frame = 0,
    still = 0;
  const idOf = (el: Element) => {
    let id = ids.get(el);
    if (!id) ids.set(el, (id = `g${++next}`));
    return id;
  };
  const opacity = (el: Element) => {
    let o = 1;
    for (let e: Element | null = el; e && e !== document.documentElement; e = e.parentElement)
      o *= parseFloat(getComputedStyle(e).opacity || "1");
    return o;
  };
  // A card's stacking: its own z-index (the deck sets it), its × above it by document order.
  const stack = (el: HTMLElement) => {
    const card = el.closest<HTMLElement>(".pl-card");
    return card ? Number(card.style.zIndex || getComputedStyle(card).zIndex) || 0 : 1000;
  };
  const measure = () => {
    const found: (GlassSurface & { z: number; order: number })[] = [];
    root.querySelectorAll<HTMLElement>(SURFACES).forEach((el, order) => {
      // A card the deck holds unseen (PillApp.tsx `unseen`): no glass, and no style or geometry read.
      if (el.closest("[data-glass-skip]")) return;
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none") return;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return;
      const o = opacity(el);
      if (o < 0.02) return;
      let y = r.y,
        height = r.height;
      const scroller = el.closest(".pl-scroll.is-scrolling");
      if (scroller) {
        const c = scroller.getBoundingClientRect();
        const top = Math.max(y, c.top),
          bottom = Math.min(y + height, c.bottom);
        if (bottom - top < 1) return;
        y = top;
        height = bottom - top;
      }
      const scale = el.offsetWidth ? r.width / el.offsetWidth : 1;
      const radius = Math.min((parseFloat(style.borderTopLeftRadius) || 0) * scale, height / 2, r.width / 2);
      found.push({
        id: idOf(el),
        x: Math.round(r.x * 2) / 2,
        y: Math.round(y * 2) / 2,
        width: Math.round(r.width * 2) / 2,
        height: Math.round(height * 2) / 2,
        radius: Math.round(radius * 2) / 2,
        opacity: Math.round(o * 100) / 100,
        z: stack(el),
        order,
      });
    });
    return found.sort((a, b) => a.z - b.z || a.order - b.order).map(({ z: _z, order: _order, ...surface }) => surface);
  };
  const tick = () => {
    frame = 0;
    const surfaces = measure();
    const key = JSON.stringify(surfaces);
    if (key !== last) {
      last = key;
      still = 0;
      send(surfaces);
    } else still++;
    if (still < 30) frame = requestAnimationFrame(tick);
  };
  const wake = () => {
    still = 0;
    if (!frame) frame = requestAnimationFrame(tick);
  };
  // A part that says its changes move nothing (`data-glass-quiet`: a glyph stepping) does not wake it.
  const quiet = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest("[data-glass-quiet]");
  const mutations = new MutationObserver((records) => {
    if (records.some((r) => !quiet(r.target))) wake();
  });
  mutations.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "data-on", "hidden"] });
  const sizes = new ResizeObserver(wake);
  sizes.observe(root);
  const events = ["transitionrun", "transitionend", "animationstart", "animationend", "scroll", "pointerenter", "pointerleave"];
  for (const type of events) root.addEventListener(type, wake, true);
  window.addEventListener("resize", wake);
  wake();
  return () => {
    cancelAnimationFrame(frame);
    mutations.disconnect();
    sizes.disconnect();
    for (const type of events) root.removeEventListener(type, wake, true);
    window.removeEventListener("resize", wake);
    send([]);
  };
}
