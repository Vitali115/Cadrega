import {afterEach,expect,it,vi} from 'vitest';
import {harness} from './gate-harness';
let cleanup:(()=>void)|undefined;
afterEach(()=>{cleanup?.();cleanup=undefined;});
async function setup(){const h=await harness();cleanup=h.cleanup;return h;}
// Adapted to the decision on R4 (2026-11-17): the pointer's entry stands until the pointer
// leaves the frame, the view scrolls or the window loses the focus; what remains (a focus while
// the pointer still rests there) pins the page in the last place, behind every page in view.
it('T4: pointer entry from a minute ago, spent by a scroll since, does not authorize a later programmatic focus',async()=>{
 const h=await setup(), a=h.host('pointer-rests');h.view(a,true);h.settle();
 h.dispatch(h.frame(a),'pointerenter');
 for(let i=0;i<60;i++){vi.advanceTimersByTime(1000);h.message(a,{type:'beat'});if(i===30)h.dispatch(h.doc,'scroll');}
 // Focus notification without a click or key: the same host-side state as a child focus().
 h.doc.activeElement=h.frame(a);h.dispatch(h.win,'blur');
 h.view(a,false);h.settle();
 expect.soft(h.gate.pins).toBe(0);expect(h.gate.size).toBe(0);
});
it('T4: pointer entry from a minute ago, spent when the window lost the focus, does not authorize a second focus',async()=>{
 const h=await setup(), a=h.host('pointer-rests'), b=h.host('other');h.view(a,true);h.view(b,true);h.settle();
 h.dispatch(h.frame(a),'pointerenter');
 h.doc.activeElement=null;h.dispatch(h.win,'blur');
 for(let i=0;i<60;i++){vi.advanceTimersByTime(1000);h.message(a,{type:'beat'});}
 h.doc.activeElement=h.frame(a);h.dispatch(h.win,'blur');
 h.view(a,false);h.settle();
 expect.soft(h.gate.pins).toBe(0);expect(h.frame(a)).toBeUndefined();
});
it('T4, accepted: a focus while the pointer still rests there pins the page in the last place, behind every page in view',async()=>{
 const h=await setup(), a=h.host('pointer-rests');h.view(a,true);h.settle();
 h.dispatch(h.frame(a),'pointerenter');
 for(let i=0;i<60;i++){vi.advanceTimersByTime(1000);h.message(a,{type:'beat'});}
 h.doc.activeElement=h.frame(a);h.dispatch(h.win,'blur');
 expect(h.gate.pins).toBe(1);
 h.view(a,false);
 const bare=Array.from({length:8},(_,i)=>h.host(`bare${i}`));
 for(const x of bare){x.still=false;h.view(x,true);}
 h.settle();
 expect(h.frame(a)).toBeUndefined();expect(h.gate.size).toBe(8);
});
it('control: pointer leave revokes the focus hint',async()=>{
 const h=await setup(),a=h.host('left');h.view(a,true);h.settle();
 const frame=h.frame(a);h.dispatch(frame,'pointerenter');h.dispatch(frame,'pointerleave');
 h.doc.activeElement=frame;h.dispatch(h.win,'blur');expect(h.gate.pins).toBe(0);
});
it('control: a recent Tab allows focus and a stale Tab does not',async()=>{
 const h=await setup(),a=h.host('tab'),b=h.host('stale');h.view(a,true);h.view(b,true);h.settle();
 h.dispatch(h.doc,'keydown',{key:'Tab'});h.doc.activeElement=h.frame(a);h.dispatch(h.win,'blur');
 expect(h.gate.pins).toBe(1);
 vi.advanceTimersByTime(1001);h.doc.activeElement=h.frame(b);h.dispatch(h.win,'blur');expect(h.gate.pins).toBe(1);
});
