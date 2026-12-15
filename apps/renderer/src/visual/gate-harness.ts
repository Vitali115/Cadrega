import { vi } from 'vitest';
import type { VisualHost } from './visualGate';

export class Element extends EventTarget {
  dataset: Record<string, string> = {}; style: Record<string, string> = {};
  children: Element[] = []; parentElement: Element | null = null;
  attrs = new Map<string, string>(); className = ''; textContent = ''; tabIndex = -1;
  clientWidth = 400; clientHeight = 800; scrollHeight = 20000; writes = 0; top = 0;
  rect = { top: 20, bottom: 220, left: 0, right: 400, width: 400, height: 200 };
  scroller?: Element; row?: Element;
  contentWindow = { postMessage: vi.fn() };
  get scrollTop() { return this.top; }
  set scrollTop(n: number) { this.writes++; this.top = n; }
  getBoundingClientRect() { return this.rect; }
  closest(s: string) { return s === '.chat-scroll' ? this.scroller : s === '[data-index]' ? this.row : null; }
  matches() { return false; }
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  hasAttribute(k: string) { return this.attrs.has(k); }
  removeAttribute(k: string) { this.attrs.delete(k); }
  toggleAttribute(k: string, yes: boolean) { if (yes) this.attrs.set(k, ''); else this.attrs.delete(k); }
  appendChild(e: Element) { this.children.push(e); e.parentElement = this; return e; }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(x => x !== this); this.parentElement = null; }
  querySelector(s: string) { return this.children.find(x => x.className === s.slice(1)) ?? null; }
}
export async function harness() {
  vi.resetModules(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const win = new EventTarget() as any;
  win.setTimeout = setTimeout; win.clearTimeout = clearTimeout;
  const doc = new EventTarget() as any; doc.visibilityState = 'visible'; doc.createElement = () => new Element();
  vi.stubGlobal('window', win); vi.stubGlobal('document', doc); vi.stubGlobal('innerHeight', 800);
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 16));
  vi.stubGlobal('fetch', () => { throw Error('Review: network forbidden'); });
  let intersection!: (entries: unknown[]) => void;
  vi.stubGlobal('IntersectionObserver', class { constructor(cb: typeof intersection) { intersection = cb; } observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const { visualGate: gate } = await import('./visualGate');
  const hosts: VisualHost[] = [];
  function host(name: string, pixels = 200, scroller?: Element) {
    const el = new Element(); el.rect.bottom = el.rect.top + pixels; el.scroller = scroller;
    const h: VisualHost = { element: el as unknown as HTMLElement, src: `https://fixture.invalid/${name}`, width: 400, height: pixels, still: true, title: name };
    hosts.push(h); gate.add(h); return h;
  }
  function view(h: VisualHost, visible: boolean) { intersection([{ target: h.element, isIntersecting: visible }]); }
  const frame = (h: VisualHost) => (h.element as unknown as Element).children.find(x => x.className === 'visual-live')!;
  function message(h: VisualHost, data: object, source: unknown = frame(h)?.contentWindow, origin = 'null') {
    const e = new Event('message'); Object.assign(e, { origin, source, data: { cadregaVisual: 1, ...data } }); win.dispatchEvent(e);
  }
  function dispatch(el: Element | EventTarget, type: string, props = {}) { const e = new Event(type, { cancelable: true }); Object.assign(e, props); el.dispatchEvent(e); return e; }
  const settle = () => vi.advanceTimersByTime(151);
  const cleanup = () => { for (const h of hosts) gate.remove(h); vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); };
  return { gate, host, view, frame, message, dispatch, settle, doc, win, cleanup };
}
