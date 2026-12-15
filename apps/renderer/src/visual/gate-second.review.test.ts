import {afterEach, expect, it, vi} from 'vitest';
import {Element, harness} from './gate-harness';
let cleanup: (()=>void)|undefined;
afterEach(()=>{cleanup?.(); cleanup=undefined; vi.restoreAllMocks();});
async function setup(){const h=await harness();cleanup=h.cleanup;return h;}

it('R4: a focus change without any observed person gesture must not pin a page',async()=>{
 const h=await setup(), a=h.host('focus-without-gesture'); h.view(a,true);h.settle();
 // Browser focus state produced by a child input.focus()/window.focus(). This test exercises
 // the host's decision, not Chromium's permission to produce that state (no browser launched).
 h.doc.activeElement=h.frame(a); h.dispatch(h.win,'blur');
 h.view(a,false); h.settle();
 expect.soft(h.gate.pins).toBe(0); expect(h.gate.size).toBe(0);
});

it('R5: one page flooding sizes must not hide a healthy page during scrolling',async()=>{
 const h=await setup(), a=h.host('flood'), b=h.host('healthy'); h.view(a,true);h.view(b,true);h.settle();
 h.message(a,{type:'size',height:200});h.message(b,{type:'size',height:200});
 vi.advanceTimersByTime(850);expect(b.element.dataset.live).toBe('ready');
 h.dispatch(h.doc,'scroll');
 for(let i=0;i<31;i++)h.message(a,{type:'size',height:200});
 expect(b.element.dataset.live).toBe('ready');
});

it('R6: waking a ninth web widget never temporarily appends a ninth iframe',async()=>{
 const h=await setup(); const hosts=Array.from({length:8},(_,i)=>h.host(`bare${i}`));
 for(const a of hosts){a.still=false;h.view(a,true);} h.settle();expect(h.gate.size).toBe(8);
 const ninth=h.host('wake'); h.view(ninth,true);hosts.push(ninth);
 let peak=8;const original=Element.prototype.appendChild;
 vi.spyOn(Element.prototype,'appendChild').mockImplementation(function(this:Element,e:Element){
   const result=original.call(this,e);
   peak=Math.max(peak,hosts.reduce((n,h)=>n+(h.element as unknown as Element).children.filter(c=>c.className==='visual-live').length,0));
   return result;
 });
 h.dispatch(ninth.element,'pointerdown');
 expect.soft(peak).toBeLessThanOrEqual(8);
 expect(h.frame(ninth), "the click must leave the requested page live").toBeDefined();
});

it('R7: returning from a hidden window restarts the silence allowance',async()=>{
 const h=await setup(), a=h.host('hidden-at-mount');
 h.doc.visibilityState='hidden';h.view(a,true);h.settle();
 vi.advanceTimersByTime(14900);
 h.doc.visibilityState='visible';h.dispatch(h.doc,'visibilitychange');
 // The page has only been visible for 200ms: it has not had a chance for its 1s heartbeat.
 vi.advanceTimersByTime(200);
 expect(a.stuck).not.toBe(true);expect(h.gate.size).toBe(1);
});

it('control: sizes coalesce to the last height, clamp, and equal reports do not resize again',async()=>{
 const h=await setup(), scroll=new Element();scroll.rect.top=100;
 const a=h.host('sizes',200,scroll);h.view(a,true);h.settle();
 const before=h.gate.stats.resizes;
 for(let i=0;i<1000;i++)h.message(a,{type:'size',height:999999+i});
 expect(h.gate.stats.resizes).toBe(before);
 vi.advanceTimersByTime(16);expect(a.height).toBe(4000);expect(h.gate.stats.resizes-before).toBe(1);expect(scroll.writes).toBe(1);
 h.message(a,{type:'size',height:4000});vi.advanceTimersByTime(16);expect(h.gate.stats.resizes-before).toBe(1);
});

it('control: a pinned page mounted outside the view is judged only after it returns',async()=>{
 const h=await setup(), a=h.host('outside');h.gate.wake(a);vi.advanceTimersByTime(60000);
 expect(a.stuck).not.toBe(true);expect(h.gate.size).toBe(1);
 h.view(a,true);vi.advanceTimersByTime(14900);expect(a.stuck).not.toBe(true);
 vi.advanceTimersByTime(200);expect(a.stuck).toBe(true);
});

it('control: a hidden page is not judged while it remains hidden',async()=>{
 const h=await setup(), a=h.host('hidden');h.doc.visibilityState='hidden';h.view(a,true);h.settle();
 vi.advanceTimersByTime(60000);expect(a.stuck).not.toBe(true);expect(h.gate.size).toBe(1);
 h.doc.visibilityState='visible';h.message(a,{type:'beat'});vi.advanceTimersByTime(1000);
 expect(a.stuck).not.toBe(true);
});
