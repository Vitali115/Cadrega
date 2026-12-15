import {afterEach,expect,it,vi} from 'vitest';
import {Element,harness} from './gate-harness';
let cleanup:(()=>void)|undefined;
afterEach(()=>{cleanup?.();cleanup=undefined;});
async function setup(){const h=await harness();cleanup=h.cleanup;h.doc.body=new Element();h.win.focus=vi.fn();return h;}
class Field extends Element {
 isConnected=true;selectionStart=3;selectionEnd=7;selectionDirection='backward';
 focused=0;
 constructor(private doc:any){super();}
 focus(){this.focused++;this.doc.activeElement=this;}
 setSelectionRange(start:number,end:number,direction:string){this.selectionStart=start;this.selectionEnd=end;this.selectionDirection=direction;}
}
function focusEvent(doc:EventTarget,type:string,target:unknown){const e=new Event(type);Object.defineProperty(e,'target',{value:target});doc.dispatchEvent(e);}
function take(h:Awaited<ReturnType<typeof setup>>,field:Field,frame:any){
 focusEvent(h.doc,'focusout',field);h.doc.activeElement=frame;
 frame.blur=vi.fn(()=>h.doc.activeElement=h.doc.body);
 h.dispatch(h.win,'blur');
}
it('F2: a composer already focused when the first widget arrives gets its focus and selection back',async()=>{
 const h=await setup(),field=new Field(h.doc);
 // The composer is focused before the first visual host registers the gate listeners.
 field.focus();focusEvent(h.doc,'focusin',field);
 const a=h.host('first-streamed-widget');h.view(a,true);h.settle();
 take(h,field,h.frame(a));vi.advanceTimersByTime(1);
 expect(h.doc.activeElement===field,'typing was already in progress before listen()').toBe(true);
 expect([field.selectionStart,field.selectionEnd,field.selectionDirection]).toEqual([3,7,'backward']);
});
it('control: a focus acquired after the first widget registers is restored',async()=>{
 const h=await setup(),a=h.host('widget'),field=new Field(h.doc);h.view(a,true);h.settle();
 field.focus();focusEvent(h.doc,'focusin',field);take(h,field,h.frame(a));vi.advanceTimersByTime(1);
 expect(h.doc.activeElement).toBe(field);expect(field.focused).toBe(2);
 expect([field.selectionStart,field.selectionEnd,field.selectionDirection]).toEqual([3,7,'backward']);
});
it('control: a removed focus holder falls back without focusing the detached field',async()=>{
 const h=await setup(),a=h.host('widget'),field=new Field(h.doc);h.view(a,true);h.settle();
 field.focus();focusEvent(h.doc,'focusin',field);take(h,field,h.frame(a));field.isConnected=false;
 vi.advanceTimersByTime(1);expect(field.focused).toBe(1);expect(h.win.focus).toHaveBeenCalledOnce();
 expect(h.doc.activeElement).toBe(h.doc.body);
});
it('control: a person moving the focus before the deferred return keeps the new focus',async()=>{
 const h=await setup(),a=h.host('widget'),field=new Field(h.doc),next=new Field(h.doc);h.view(a,true);h.settle();
 field.focus();focusEvent(h.doc,'focusin',field);take(h,field,h.frame(a));
 next.focus();focusEvent(h.doc,'focusin',next);vi.advanceTimersByTime(1);
 expect(h.doc.activeElement).toBe(next);expect(field.focused).toBe(1);
});
it('observation: until the timer runs the focus remains in the widget (no synchronous keyboard shield)',async()=>{
 const h=await setup(),a=h.host('widget'),field=new Field(h.doc);h.view(a,true);h.settle();
 field.focus();focusEvent(h.doc,'focusin',field);const frame=h.frame(a);take(h,field,frame);
 // This observes the interval, not Chromium task scheduling or a real key delivery.
 expect(h.doc.activeElement).toBe(frame);expect(h.gate.stats.taken).toBe(1);
 vi.advanceTimersByTime(1);expect(h.doc.activeElement).toBe(field);
});

it('F2b: after all widgets leave and a new one arrives, restore the current field rather than a stale holder',async()=>{
 const h=await setup(),a=h.host('first'),oldField=new Field(h.doc),currentField=new Field(h.doc);h.view(a,true);h.settle();
 oldField.focus();focusEvent(h.doc,'focusin',oldField);
 h.gate.remove(a); // No widgets: quiet() removes the listeners.
 currentField.focus();focusEvent(h.doc,'focusin',currentField);
 const b=h.host('next');h.view(b,true);h.settle();
 take(h,currentField,h.frame(b));vi.advanceTimersByTime(1);
 expect(h.doc.activeElement===currentField,'must not put the keyboard into the previous field').toBe(true);
 expect(oldField.focused).toBe(1);
});

it('control: accepted residual focus is weak even while its widget stays in view',async()=>{
 const h=await setup(),a=h.host('resting-pointer');h.view(a,true);h.settle();
 h.dispatch(h.frame(a),'pointerenter');h.doc.activeElement=h.frame(a);h.dispatch(h.win,'blur');
 expect(h.gate.pins).toBe(1);
 // Unlike the author adaptation, keep a in view: a strong pin would outrank the bare pages.
 for(let i=0;i<8;i++){const b=h.host(`bare${i}`);b.still=false;h.view(b,true);}
 h.settle();expect(h.frame(a)).toBeUndefined();expect(h.gate.size).toBe(8);
});
