import { afterEach, expect, it, vi } from 'vitest';
import { Element, harness } from './gate-harness';
let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); dispose = undefined; });
async function setup() { const h = await harness(); dispose = h.cleanup; return h; }

it('W-control: only the sender frame is changed; foreign source/origin and stale frames are ignored', async () => {
  const h = await setup(), a = h.host('a'), b = h.host('b'); h.view(a, true); h.view(b, true); h.settle();
  const old = h.frame(a).contentWindow;
  h.message(a, { type: 'busy', ms: 9999 }, {}, 'null');
  h.message(a, { type: 'busy', ms: 9999 }, old, 'https://evil.invalid');
  expect(a.stuck).toBeUndefined(); expect(b.stuck).toBeUndefined();
  h.message(a, { type: 'busy', ms: 9999 });
  expect(a.stuck).toBe(true); expect(b.stuck).toBeUndefined();
  h.gate.wake(a); h.message(a, { type: 'busy', ms: 9999 }, old);
  expect(a.stuck).toBe(false);
});

it('W4: a page cannot pin itself with a forged interact message and stay alive offscreen', async () => {
  const h = await setup(), a = h.host('hostile'); h.view(a, true); h.settle();
  // This is exactly parent.postMessage({cadregaVisual:1,type:'interact'}, '*'), with no user gesture.
  h.message(a, { type: 'interact' });
  h.view(a, false); h.settle();
  expect.soft(h.gate.pins).toBe(0);
  expect(h.gate.size).toBe(0);
});

it('W5: a page frozen before its first bootstrap callback must eventually expose Reload', async () => {
  const h = await setup(), a = h.host('blocked-inline-script'); h.view(a, true); h.settle();
  // Bootstrap's first hello is two rAFs later, the first beat 1s later. A following
  // inline while(true) prevents both; the parent renderer can still run this timer.
  vi.advanceTimersByTime(60000);
  expect.soft(h.gate.size).toBe(0);
  expect(a.stuck).toBe(true);
});

it('W6: hostile size messages are bounded in frequency before layout and scroll compensation', async () => {
  const h = await setup(), scroll = new Element(); scroll.rect.top = 100;
  const a = h.host('resize-flood', 200, scroll); (a.element as unknown as Element).rect.top = 20;
  h.view(a, true); h.settle();
  for (let i = 0; i < 1000; i++) h.message(a, { type: 'size', height: i % 2 ? 4000 : 24 });
  expect.soft(a.height).toBeLessThanOrEqual(4000);
  expect.soft(scroll.writes).toBeLessThan(1000);
  expect(h.gate.stats.resizes).toBeLessThan(1000);
});

it('W-control: silence and context loss time out; beats cannot postpone a lost context', async () => {
  const h = await setup(), a = h.host('silent'), b = h.host('lost'); h.view(a, true); h.view(b, true); h.settle();
  h.message(a, { type: 'hello' }); h.message(b, { type: 'hello' }); h.message(b, { type: 'lost' });
  vi.advanceTimersByTime(1000); h.message(b, { type: 'beat' });
  vi.advanceTimersByTime(1100); expect(b.stuck).toBe(true); expect(a.stuck).toBeUndefined();
  vi.advanceTimersByTime(13000); expect(a.stuck).toBe(true);
});

it('W-control: hidden app and an out-of-view page are not judged; a restored context survives', async () => {
  const h = await setup(), a = h.host('hidden'), b = h.host('restored'); h.view(a, true); h.view(b, true); h.settle();
  h.message(a, { type: 'hello' }); h.message(b, { type: 'hello' }); h.message(b, { type: 'lost' });
  vi.advanceTimersByTime(1000); h.message(b, { type: 'restored' });
  h.doc.visibilityState = 'hidden'; vi.advanceTimersByTime(20000);
  expect(a.stuck).toBeUndefined(); expect(b.stuck).toBeUndefined();
  h.doc.visibilityState = 'visible'; h.message(a, { type: 'beat' }); h.message(b, { type: 'beat' });
  h.gate.wake(a); h.view(a, false); h.settle(); vi.advanceTimersByTime(14000);
  expect(a.stuck).not.toBe(true); expect(b.stuck).toBeUndefined();
});

it('W-control: at rest or after a real wake the web gate has at most eight frames and six pins', async () => {
  const h = await setup();
  const hosts = Array.from({ length: 12 }, (_, i) => h.host(`page${i}`, 100));
  for (const a of hosts) { h.view(a, true); h.gate.wake(a); }
  h.settle(); expect(h.gate.size).toBeLessThanOrEqual(8); expect(h.gate.pins).toBe(6);
});

it('W-control: theme reaches only current frames and all timers are cleared on removal', async () => {
  const h = await setup(), a = h.host('theme'); h.view(a, true); h.settle();
  const frame = h.frame(a); h.gate.setTheme(':root{color:red}');
  expect(frame.contentWindow.postMessage).toHaveBeenCalledWith({ cadregaTheme: ':root{color:red}' }, '*');
  h.gate.remove(a); h.gate.setTheme(':root{color:blue}');
  expect(frame.contentWindow.postMessage).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0); expect(h.gate.size).toBe(0);
});

it('W-control: a following stream never auto-mounts a still, and a repeated wake does not duplicate its frame', async () => {
  const h = await setup(), scroll = new Element(); scroll.dataset.following = 'true'; scroll.setAttribute('data-pinned', '');
  const a = h.host('stream', 100, scroll); h.view(a, true); h.settle(); expect(h.gate.size).toBe(0);
  h.dispatch(a.element, 'pointerdown'); h.dispatch(a.element, 'pointerdown');
  expect(h.gate.size).toBe(1); expect(h.gate.stats.mounts).toBe(1); expect(h.gate.stats.woken).toBe(1);
});

it('W7: Enter on the Reload button must wake a given-up page', async () => {
  const h = await setup(), a = h.host('retry-keyboard'); h.view(a, true); h.settle();
  h.message(a, { type: 'busy', ms: 6000 });
  const button = (a.element as unknown as Element).querySelector('.visual-stuck')!;
  expect(button).toBeTruthy();
  // A native button activates on click for Enter/Space. No pointerdown is generated.
  h.dispatch(button, 'click');
  expect(h.gate.size).toBe(1);
});

it('W8: restoring one canvas does not erase another canvas still missing its WebGL context', async () => {
  const h = await setup(), a = h.host('two-canvases'); h.view(a, true); h.settle();
  h.message(a, { type: 'hello' });
  h.message(a, { type: 'lost' }); // canvas A
  h.message(a, { type: 'lost' }); // canvas B
  vi.advanceTimersByTime(500);
  h.message(a, { type: 'restored' }); // only A came back; protocol has no canvas identity
  for(let i=0; i<3; i++) { vi.advanceTimersByTime(1000); h.message(a, { type: 'beat' }); }
  expect(a.stuck).toBe(true);
});

it('W-control: a slow CDN load that keeps beating is not abandoned after fifteen seconds', async () => {
  const h = await setup(), a = h.host('slow-library'); h.view(a, true); h.settle();
  h.message(a, { type: 'hello' });
  for(let i=0;i<40;i++){ vi.advanceTimersByTime(1000); h.message(a,{type:'beat'}); }
  expect(a.stuck).toBeUndefined(); expect(h.gate.size).toBe(1);
});
