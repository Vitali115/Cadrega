// Second review of codex/isola-montata at a8f0b1d5 (GPT-6 Astra, review-tests/second-boundary.review.test.tsx):
// R2, R2b, R3, R4 and its four controls, copied next to the code. Adapted: R1 (the version checker)
// moved to packages/core/src/provider-versions.review.test.ts, with the core's tests; imports made
// relative; `useArming` is bound with the two functions it now reads (`pageInSight`,
// `pageShownSince`, the real ones from pill/consent.ts). Production functions are still read from
// their sources by the TypeScript AST (review-source.ts).
import React from 'react';
import {afterEach,it,expect,vi} from 'vitest';
import {initialIslandState,islandReducer,islandView} from '../island/machine';
import {IslandQueue} from '../island/queue';
import {NotchBinder} from './bind';
import {NotchDeriver} from './derive';
import {DISMISS} from '../island/parts';
import {actionFace} from '../island/types';
import {askActivity,askFromApproval} from '../island/kinds/ask';
import {CONSENT_ARM_MS,pageInSight,pageShownSince} from '../pill/consent';
import {actionNeedsArming} from './model';
import {named} from './review-source';
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals()});
const chat=(id:string,patch:any={})=>({id,title:id,provider:'claude',state:'idle',...patch}) as any;
const input=(patch:any={})=>({now:10000,front:'front',conversations:[chat('front')],approvals:[],usage:null,online:true,linked:true,...patch});
const actions=()=>({open:vi.fn(),resolve:vi.fn(),more:vi.fn(async()=>15),allowMore:vi.fn(),openProviders:vi.fn(),stopVoice:vi.fn()});
function make(q:IslandQueue){return named('apps/renderer/src/island/Island.tsx','makeCtx',{queue:q,reduced:false,onAction:undefined,dispatch:vi.fn(),actionFace,DISMISS})}
function button(){
 const ref={current:null};
 const useArming=named('apps/renderer/src/pill/ConsentButton.tsx','useArming',{useRef:()=>ref,CONSENT_ARM_MS,pageInSight,pageShownSince});
 const pressed={current:null};
 const Button=named('apps/renderer/src/island/parts.tsx','IslandButton',{React,useArming,useRef:()=>pressed,actionFace,actionNeedsArming,useIslandSlots:()=>({focusable:false})});
 return (ctx:any,id:string)=>Button({ctx,action:ctx.activity.actions.find((a:any)=>a.id===id),className:'test',children:null});
}
const click=(el:any)=>el.props.onClick({stopPropagation(){},detail:0});
it('R2: a press on call A cannot stop its replacement B',()=>{
 vi.useFakeTimers();vi.setSystemTime(10000);
 const q=new IslandQueue(),a=actions(),b=new NotchBinder(q,a),d=new NotchDeriver(),draw=button();
 const first=input({conversations:[chat('A',{voice:'active'})]});b.apply(d.update(first),first.conversations);
 draw(make(q)(q.get('call'),'expanded'),'end').props.onPointerDown({button:0});vi.advanceTimersByTime(600);
 const second=input({conversations:[chat('B',{voice:'active'})]});b.apply(d.update(second),second.conversations);
 click(draw(make(q)(q.get('call'),'expanded'),'end'));
 expect(a.stopVoice).not.toHaveBeenCalled();
});
it('R2b: an old call callback cannot act after a different chat has taken its place',()=>{
 const q=new IslandQueue(),a=actions(),b=new NotchBinder(q,a),d=new NotchDeriver();
 for(const id of ['A']){const x=input({conversations:[chat(id,{voice:'active'})]});b.apply(d.update(x),x.conversations)}
 const old=make(q)(q.get('call'),'expanded');const x=input({conversations:[chat('B',{voice:'active'})]});b.apply(d.update(x),x.conversations);
 old.act('end');expect(a.stopVoice).not.toHaveBeenCalled();
});
it('R3: Concedi first rendered in a hidden web window must arm when it becomes visible',async()=>{
 vi.useFakeTimers();vi.setSystemTime(10000);const doc={hidden:false,visibilityState:'visible'};vi.stubGlobal('document',doc);
 const q=new IslandQueue(),a=actions(),b=new NotchBinder(q,a),draw=button();let release!:(n:number)=>void;
 a.more=vi.fn(()=>new Promise<number>(r=>release=r)) as any;
 b.apply({standing:[{key:'orchestra-budget:A',kind:'notice',root:'A',notice:{topic:'orchestra-budget',chat:'A',title:'Budget finito'}}],moments:[]} as any,[chat('A')]);
 // The card opens while visible, with only Apri: the budget offer has not returned yet.
 let state=islandReducer(initialIslandState(),{type:'sync',activities:q.snapshot().activities,now:Date.now()});
 expect(islandView(state).mode).toBe('compact');
 state=islandReducer(state,{type:'expand',now:Date.now()});expect(q.get('orchestra-budget:A')!.actions!.some(a=>a.id==='more')).toBe(false);
 doc.hidden=true;doc.visibilityState='hidden';state=islandReducer(state,{type:'hold'});
 release(15);for(let i=0;i<10;i++)await Promise.resolve();
 state=islandReducer(state,{type:'sync',activities:q.snapshot().activities,now:Date.now()});
 expect(islandView(state).mode).toBe('expanded');
 draw(make(q)(q.get('orchestra-budget:A'),'expanded'),'more');vi.advanceTimersByTime(60000);
 doc.hidden=false;doc.visibilityState='visible';state=islandReducer(state,{type:'release',now:Date.now()});expect(islandView(state).mode).toBe('expanded');
 click(draw(make(q)(q.get('orchestra-budget:A'),'expanded'),'more'));expect(a.allowMore).not.toHaveBeenCalled();
});
it('control: A to B to A rearms, keyboard-generated click obeys the same 500ms rule',()=>{
 vi.useFakeTimers();vi.setSystemTime(10000);const q=new IslandQueue(),run=vi.fn(),draw=button();
 const push=(label:string)=>q.push({id:'n',kind:'notice',priority:1,label:'n',data:{},render:{expanded:()=>null},actions:[{id:'more',label,key:label,run}]});
 push('A');draw(make(q)(q.get('n'),'expanded'),'more');vi.advanceTimersByTime(600);
 push('B');click(draw(make(q)(q.get('n'),'expanded'),'more'));push('A');click(draw(make(q)(q.get('n'),'expanded'),'more'));
 expect(run).not.toHaveBeenCalled();vi.advanceTimersByTime(500);click(draw(make(q)(q.get('n'),'expanded'),'more'));expect(run).toHaveBeenCalledTimes(1);
});
it('control: identical text of distinct approvals has distinct identity; changed hidden resource cannot keep allow',()=>{
 const handlers={onOpen:vi.fn(),onAllow:vi.fn()};const mk=(id:string,resource?:string)=>askActivity(askFromApproval({id,title:'command',detail:'ls',resource},{id:'c',title:'c'}),handlers);
 expect(actionFace(mk('a').actions!.find(a=>a.id==='allow')!)).not.toBe(actionFace(mk('b').actions!.find(a=>a.id==='allow')!));
 expect(mk('a','x'.repeat(241)).actions!.some(a=>a.id==='allow')).toBe(false);
 expect(mk('a','secret\u202e').actions!.some(a=>a.id==='allow')).toBe(false);
});

it('control: same budget amount for two trees does not share an arming identity',async()=>{
 vi.useFakeTimers();vi.setSystemTime(10000);const q=new IslandQueue(),a=actions(),b=new NotchBinder(q,a),draw=button();
 const stand=(id:string)=>({key:'orchestra-budget:'+id,kind:'notice',root:id,notice:{topic:'orchestra-budget',chat:id,title:id}});
 b.apply({standing:[stand('A'),stand('B')],moments:[]} as any,[chat('A'),chat('B')]);for(let i=0;i<10;i++)await Promise.resolve();
 draw(make(q)(q.get('orchestra-budget:A'),'expanded'),'more');vi.advanceTimersByTime(600);click(draw(make(q)(q.get('orchestra-budget:B'),'expanded'),'more'));expect(a.allowMore).not.toHaveBeenCalled();
});
