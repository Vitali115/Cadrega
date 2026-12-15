// @ts-nocheck
/* The page gutter: Cadrega-2's chat gutter (ChatScrubber over the vendored
   <table-of-content>) turned to a canvas's pages, as drawn on the canvas "Menu del
   canvas e gutter delle pagine". One 2 px tick per page on the left edge, centred in
   height: 14 px at rest, 24 px under the pointer, the neighbours growing on a Gaussian
   of 1.12 ticks, each on a spring (845 / 58.5). The card follows on its own spring
   (430 / 41): the page's name, its place, its boards in miniature and how many there
   are. Opacities are Cadrega-2's: .19 at rest, .88 for the open page, .97 at the peak.
   The layer works in screen pixels (canvas.css #page-gutter undoes the app's scale). */
import { subscribeLocale, t, tPlural } from "../i18n";

const G = {
  inset: 12, thick: 2, rest: 14, peak: 24, pitch: 9, hit: 10,
  sigma: 1.12, restOpacity: 0.19, openOpacity: 0.88, peakOpacity: 0.97,
  tickK: 845, tickD: 58.5, cardK: 430, cardD: 41, edge: 12, mapW: 272, mapH: 150,
};
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function mapHtml(items) {
  if (!items.length) return `<div class="pg-map is-empty" style="height:${G.mapH}px"><span>${esc(t('canvas.gutter.emptyPage'))}</span></div>`;
  const minX = Math.min(...items.map(b => b.x)), minY = Math.min(...items.map(b => b.y));
  const spanX = Math.max(1, Math.max(...items.map(b => b.x + b.w)) - minX), spanY = Math.max(1, Math.max(...items.map(b => b.y + b.h)) - minY);
  const pad = 12, s = Math.min((G.mapW - pad * 2) / spanX, (G.mapH - pad * 2) / spanY);
  const ox = (G.mapW - spanX * s) / 2, oy = (G.mapH - spanY * s) / 2;
  // A board with a preview shows it over its rectangle; the rectangle is what shows until then.
  return `<div class="pg-map" style="height:${G.mapH}px">${items.map(b => `<i class="pg-mb is-${b.kind}${b.preview ? ' has-preview' : ''}" style="left:${(ox + (b.x - minX) * s).toFixed(1)}px;top:${(oy + (b.y - minY) * s).toFixed(1)}px;width:${Math.max(3, b.w * s).toFixed(1)}px;height:${Math.max(3, b.h * s).toFixed(1)}px${b.fill ? `;background:${esc(b.fill)}` : ''}${b.preview ? `;background-image:url(&quot;${esc(b.preview)}&quot;)` : ''}"></i>`).join('')}</div>`;
}

export class PageGutter {
  /** options: pages() → [{id, name}], current() → index, onSelect(index), map(index) →
   * {items, boards, notes}, onShow(index) when the card turns to a page. Spazio's
   * outline (spazio/PageOutline.tsx) adds: plain (the card is the name alone, no
   * map), size(index) → 0..1 (a shorter tick at rest, a heading's level), label, and
   * rest/peak: the ticks' lengths in px, shorter than a canvas's. */
  constructor(layer, options) {
    this.layer = layer; this.o = options;
    this.rest = options.rest ?? G.rest; this.peak = options.peak ?? G.peak;
    this.el = document.createElement('div'); this.el.className = 'pg-gutter';
    this.el.innerHTML = `<div class="pg-rail" tabindex="0" role="listbox" aria-label="${esc(options.label ?? t('canvas.gutter.pagesLabel'))}"></div><div class="pg-card" aria-hidden="true"></div>`;
    layer.appendChild(this.el);
    this.rail = this.el.firstChild; this.card = this.el.lastChild;
    this.ticks = []; this.motion = []; this.cardY = {value: 0, velocity: 0};
    this.float = null; this.shown = -1; this.signature = ''; this.raf = 0; this.closing = 0;
    this.bind();
    this.unsubLocale = subscribeLocale(() => {
      if (!this.o.label) this.rail.setAttribute('aria-label', t('canvas.gutter.pagesLabel'));
      this.refresh();
    });
  }
  get pages() { return this.o.pages(); }
  get current() { return this.o.current(); }
  /** Rebuilds the ticks when the pages or the open page change; shown from two pages up. */
  sync() {
    const pages = this.pages, signature = pages.map(p => p.id + '\u0000' + p.name).join('\u0001') + '|' + this.current;
    this.el.hidden = pages.length < 2;
    if (signature === this.signature) return;
    this.signature = signature;
    this.rail.innerHTML = pages.map((p, i) => `<span class="pg-tick" role="option" aria-selected="${i === this.current}" aria-label="${esc(p.name)}"${this.peak !== G.peak ? ` style="width:${this.peak}px"` : ''}></span>`).join('');
    this.ticks = [...this.rail.children];
    this.motion = this.ticks.map((_, i) => this.motion[i] || {value: 0, velocity: 0});
    if (this.float !== null) this.float = Math.min(this.float, pages.length - 1);
    this.layout();
    if (this.shown >= 0) { this.shown = -2; this.showCard(Math.round(this.float ?? this.current)); }
  }
  layout() {
    const H = this.layer.clientHeight, track = Math.max(0, (this.ticks.length - 1) * G.pitch);
    this.top = Math.round((H - track) / 2);
    this.rail.style.top = this.top - G.hit + 'px'; this.rail.style.height = track + G.hit * 2 + 'px';
    this.ticks.forEach((tick, i) => { tick.style.top = G.hit + i * G.pitch - G.thick / 2 + 'px'; });
    this.paint();
  }
  y(i) { return this.top + i * G.pitch; }
  influence(i) { if (this.float === null) return 0; const d = i - this.float; return Math.exp(-(d * d) / (2 * G.sigma * G.sigma)); }
  paint() {
    this.ticks.forEach((tick, i) => {
      const inf = Math.min(1, Math.max(0, this.motion[i]?.value ?? 0)), rest = i === this.current ? G.openOpacity : G.restOpacity;
      const base = this.rest * (this.o.size ? this.o.size(i) : 1);
      tick.style.transform = `scaleX(${((base + (this.peak - base) * inf) / this.peak).toFixed(4)})`;
      tick.style.opacity = (rest + Math.max(0, G.peakOpacity - rest) * inf).toFixed(3);
    });
  }
  cardTarget(i, h) { return Math.min(this.layer.clientHeight - G.edge - h, Math.max(G.edge, this.y(i) - h / 2)); }
  showCard(i, quiet = false) {
    if (this.shown === i || !this.pages[i]) return;
    const opening = this.shown === -1, page = this.pages[i];
    if (!quiet) this.o.onShow?.(i);
    this.shown = i;
    if (this.o.plain) {
      this.card.innerHTML = `<div class="pg-card-head is-plain"><span class="pg-card-title">${esc(page.name)}</span></div>`;
      if (opening) { this.cardY = {value: this.cardTarget(i, this.card.offsetHeight), velocity: 0}; this.card.style.transform = `translate3d(0,${this.cardY.value}px,0)`; }
      return;
    }
    const m = this.o.map(i);
    const meta = [tPlural('canvas.count.boards', m.boards), m.notes ? tPlural('canvas.count.notes', m.notes) : ''].filter(Boolean).join(' · ');
    this.card.innerHTML = `<div class="pg-card-head"><span class="pg-card-title">${esc(page.name)}</span><span class="pg-card-pos">${esc(t('canvas.gutter.pagePosition', { current: i + 1, total: this.pages.length }))}</span></div>${mapHtml(m.items)}<div class="pg-card-meta"><span>${esc(meta)}</span>${i === this.current ? `<span class="pg-card-open">${esc(t('canvas.gutter.current'))}</span>` : ''}</div>`;
    if (opening) { this.cardY = {value: this.cardTarget(i, this.card.offsetHeight), velocity: 0}; this.card.style.transform = `translate3d(0,${this.cardY.value}px,0)`; }
  }
  bind() {
    const pick = (e) => {
      const local = e.clientY - this.rail.getBoundingClientRect().top - G.hit;
      this.float = Math.min(this.ticks.length - 1, Math.max(0, local / G.pitch));
      this.showCard(Math.round(this.float)); this.open();
    };
    this.rail.addEventListener('pointerenter', pick);
    this.rail.addEventListener('pointermove', pick);
    this.rail.addEventListener('pointerleave', () => this.close());
    this.rail.addEventListener('click', () => { if (this.float !== null) this.select(Math.round(this.float)); });
    // Tab onto the gutter, ↑ ↓ through the pages with the card, Enter to open, Esc out.
    this.rail.addEventListener('keydown', (e) => {
      const n = this.ticks.length; let i = this.float === null ? this.current : Math.round(this.float);
      if (e.key === 'ArrowDown') i = Math.min(n - 1, i + 1);
      else if (e.key === 'ArrowUp') i = Math.max(0, i - 1);
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); this.select(i); return; }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); this.rail.blur(); return; }
      else return;
      e.preventDefault(); e.stopPropagation();
      this.float = i; this.showCard(i); this.open();
    });
    this.rail.addEventListener('focus', () => { if (this.float === null && this.ticks.length) { this.float = Math.max(0, this.current); this.showCard(Math.round(this.float)); this.open(); } });
    this.rail.addEventListener('blur', () => this.close());
  }
  /** The card again, where it is: a preview came in for its page. */
  refresh() { if (this.shown < 0) return; const i = this.shown; this.shown = -2; this.showCard(i, true); }
  select(i) { this.o.onSelect(i); this.shown = -2; this.showCard(i); }
  open() { clearTimeout(this.closing); this.card.classList.add('is-open'); this.kick(); }
  close() {
    clearTimeout(this.closing);
    this.closing = setTimeout(() => { this.float = null; this.shown = -1; this.card.classList.remove('is-open'); this.kick(); }, 120);
  }
  kick() {
    if (this.raf) return;
    let last = performance.now();
    const spring = (s, target, k, d, dt) => {
      const steps = Math.max(1, Math.ceil(dt * 120)), h = dt / steps;
      for (let j = 0; j < steps; j++) { s.velocity += ((target - s.value) * k - s.velocity * d) * h; s.value += s.velocity * h; }
      if (Math.abs(target - s.value) > 0.001 || Math.abs(s.velocity) > 0.01) return true;
      s.value = target; s.velocity = 0; return false;
    };
    const step = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      let busy = false;
      this.ticks.forEach((_, i) => { busy = spring(this.motion[i], this.influence(i), G.tickK, G.tickD, dt) || busy; });
      this.paint();
      if (this.shown >= 0) {
        busy = spring(this.cardY, this.cardTarget(this.shown, this.card.offsetHeight), G.cardK, G.cardD, dt) || busy;
        this.card.style.transform = `translate3d(0,${this.cardY.value.toFixed(2)}px,0)`;
      }
      this.raf = busy ? requestAnimationFrame(step) : 0;
    };
    this.raf = requestAnimationFrame(step);
  }
  destroy() { this.unsubLocale?.(); cancelAnimationFrame(this.raf); clearTimeout(this.closing); this.el.remove(); }
}
