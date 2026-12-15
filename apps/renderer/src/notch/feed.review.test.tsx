// Review of codex/isola-montata at 4a9a6b00 (GPT-6 Astra, review-tests/feed.review.test.tsx), N1–N5,
// copied next to the code. Adapted: imports made relative; `makeCtx` is now bound with the two
// names it reads since the fix (`actionFace`, `DISMISS`); N1 also checks that the press grants the
// $15 the card showed; N5 starts `lastShape` at its real initial value (null, nothing sent yet)
// instead of the old empty string; the unused React import is dropped (the typecheck covers this
// folder). Production functions are still read from their sources by
// the TypeScript AST (review-source.ts), not copied.
import {it,expect,vi} from 'vitest';
import {IslandQueue} from '../island/queue';
import {NotchBinder} from './bind';
import {NotchDeriver} from './derive';
import {actionFace} from '../island/types';
import {DISMISS} from '../island/parts';
import {named} from './review-source';
const chat=(id:string,patch:any={})=>({id,title:id,provider:'claude',state:'idle',...patch}) as any;
const input=(patch:any={})=>({now:1000,front:'front',conversations:[chat('front')],approvals:[],usage:null,online:true,linked:true,...patch});
const actions=()=>({open:vi.fn(),resolve:vi.fn(),more:vi.fn(async()=>15),allowMore:vi.fn(),openProviders:vi.fn(),stopVoice:vi.fn()});
const budget=(title:string)=>({standing:[{key:'orchestra-budget:r',kind:'notice',root:'r',notice:{topic:'orchestra-budget',chat:'r',title}}],moments:[]}) as any;
const drain=async()=>{for(let i=0;i<10;i++)await Promise.resolve()};
it('N1: a rendered Concedi $15 cannot execute a newly queued Concedi $100',async()=>{
 const q=new IslandQueue(),a=actions(),releases:((n:number)=>void)[]=[];a.more=vi.fn(()=>new Promise<number>(r=>releases.push(r))) as any;
 const b=new NotchBinder(q,a),root=chat('r');b.apply(budget('Prima'),[root]);b.apply({standing:[],moments:[]},[root]);b.apply(budget('Seconda'),[root]);
 releases[1]!(15);await drain();
 const drawn=q.get('orchestra-budget:r')!;expect(drawn.actions!.find(a=>a.id==='more')!.label).toContain('$15');
 const makeCtx=named('apps/renderer/src/island/Island.tsx','makeCtx',{queue:q,reduced:false,onAction:undefined,dispatch:vi.fn(),actionFace,DISMISS});const ctx=makeCtx(drawn,'expanded');
 // Actual binder response, not a manually patched queue. The earlier response wins incorrectly.
 releases[0]!(100);await drain();
 ctx.act('more');expect(a.allowMore).not.toHaveBeenCalledWith(root,'budget',100);
 // Added with the fix: the press grants exactly what the card showed.
 expect(a.allowMore).toHaveBeenCalledWith(root,'budget',15);
});
it('N2: a late budget offer from the previous occurrence cannot overwrite the new offer',async()=>{
 const q=new IslandQueue(),a=actions(),releases:((n:number)=>void)[]=[];a.more=vi.fn(()=>new Promise<number>(r=>releases.push(r))) as any;
 const b=new NotchBinder(q,a),root=chat('r');b.apply(budget('Prima'),[root]);b.apply({standing:[],moments:[]},[root]);b.apply(budget('Seconda'),[root]);
 releases[1]!(15);await drain();releases[0]!(100);await drain();
 expect(q.get('orchestra-budget:r')!.actions!.find(a=>a.id==='more')!.label).toContain('$15');
});
it('N3: installed update must disappear when the deriver withdraws it',()=>{
 const q=new IslandQueue(),b=new NotchBinder(q,actions()),d=new NotchDeriver();
 b.apply(d.update(input({updates:[{provider:'codex',label:'Codex',installed:'1.0.0',latest:'2.0.0',via:'cli'}]})),[]);
 expect(q.snapshot().activities).toHaveLength(1);b.apply(d.update(input()),[]);expect(q.snapshot().activities).toHaveLength(0);
});

it('control: a resolved approval is removed',()=>{
 const q=new IslandQueue(),b=new NotchBinder(q,actions()),d=new NotchDeriver();
 b.apply(d.update(input({approvals:[{id:'p',conversationId:'other',detail:'ls',title:'Test'}]})),[]);expect(q.get('ask:p')).toBeDefined();b.apply(d.update(input()),[]);expect(q.get('ask:p')).toBeUndefined();
});
it('N5: a recreated empty notch document must explicitly clear the previous native shape',()=>{
 let native:any={x:10,y:6,width:340,height:180};
 const send=named('apps/renderer/src/island/Island.tsx','sendShape',{lastShape:{current:null},shapeReport:{current:(s:any)=>native=s}});
 // A fresh Island starts hidden; the native shell still has the preceding document's shape.
 send(null);expect(native).toBeNull();
});
