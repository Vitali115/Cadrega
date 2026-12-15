import {readFileSync} from 'node:fs';
import ts from 'typescript';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,it,expect,vi} from 'vitest';
import {Client} from '../../../../packages/client/src/index';
import {VoiceSettingsStore} from '../voice/settings';
import {voiceSettingsSchema} from '../../../../packages/contracts/src/index';
import {ShellFollower,HINT_MS,SETTLE_MS} from '../../../desktop/pip-follow';
import {outOfPill} from '../pip/deck';
import {claudePermissionPresentation} from '../../../../packages/providers/src/permissions';
import {t} from '../i18n';
vi.mock('../UsageActivity',()=>({countLabel:String,dollarLabel:String}));
vi.mock('../models',()=>({modelStore:()=>({})}));
vi.mock('../voice/session',()=>({voiceSession:()=>({})}));
const {pillCards,fullRequest,consentShown,consentShownNow}=await import('./pillModel');
const {ConsentButton}=await import('./ConsentButton');
const {startPillVoice}=await import('./voiceStart');
const {forYouId}=await import('../orchestraTree');
const {askWord}=await import('../orchestraWords');
const files=new Map<string,ts.SourceFile>();
function source(path:string){let f=files.get(path);if(!f){f=ts.createSourceFile(path,readFileSync(path,'utf8'),ts.ScriptTarget.Latest,true,path.endsWith('tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);files.set(path,f)}return f}
function find(path:string,pred:(n:ts.Node)=>boolean){let result:ts.Node|undefined;function visit(n:ts.Node){if(result)return;if(pred(n))result=n;else n.forEachChild(visit)}visit(source(path));if(!result)throw Error('AST node absent: '+path);return result}
function evaluate(node:ts.Node,path:string,bindings:Record<string,unknown>,method=false){let code=node.getText(source(path)).replace(/^export\s+/,'');if(method)code='function '+code;code=ts.transpileModule('const reviewValue = ('+code+');',{compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2023,module:ts.ModuleKind.None}}).outputText;return new Function(...Object.keys(bindings),code+'; return reviewValue;')(...Object.values(bindings))}
function named(path:string,name:string,bindings:Record<string,unknown>){const n=find(path,n=>(ts.isFunctionDeclaration(n)||ts.isMethodDeclaration(n)||ts.isVariableDeclaration(n))&&n.name?.getText(source(path))===name);return evaluate(ts.isVariableDeclaration(n)?n.initializer!:n,path,bindings,ts.isMethodDeclaration(n))}
const work='apps/renderer/src/pill/PillWork.tsx',app='apps/renderer/src/pill/PillApp.tsx',core='packages/core/src/orchestra.ts';
const PillAsk=named(work,'PillAsk',{React,t,forYouId,askingChat:()=>({title:'Worker',provider:'claude'}),ChatMark:()=>null,askWord,OFFERED:'offered',failureWord:()=>'',fullRequest,consentShown,consentShownNow,ConsentButton});
function buttons(node:any):any[]{if(!node||typeof node!=='object')return [];if(Array.isArray(node))return node.flatMap(buttons);return [...(node.type==='button'?[node]:[]),...buttons(node.props?.children)]}
const chat=(id:string,patch:any={})=>({id,title:id,cwd:'/',provider:'codex',model:'',state:'completed',runId:null,updatedAt:1000,createdAt:500,...patch}) as any;
function permission(command:string){const p=claudePermissionPresentation('Bash',{command});let ask:any;const oneLine=named(core,'oneLine',{clip:named(core,'clip',{})});const waits=named(core,'waits',{oneLine});waits.call({questions:{ask:vi.fn()},keepAsk:(_c:any,a:any)=>ask=a,present:()=>{}},chat('child',{orchestra:{parent:'root'}}),{id:'permission-1',...p});const approval={id:'permission-1',conversationId:'child',runId:'run',...p,options:[{id:'once',allow:true,scope:'once',label:'Consenti'}]};return {ask:{...ask,chat:'child',at:1000},approval}}

describe('review: pill defects',()=>{
 it('permission details must be inspectable before approving the full command',()=>{
  // Adapted to the owner's decision (15 November 2026): a request too long to be shown whole
  // offers only «Apri», never «Consenti»; one short enough is shown whole, then allowed here.
  const command='printf safe; '.repeat(30)+'rm -rf /tmp/REVIEW_ONLY_NOT_EXECUTED';const {ask,approval}=permission(command);const requests:any[]=[];const opened=vi.fn();const client={request:(c:any)=>{requests.push(c);return Promise.resolve()},error:{set(){}}};
  const tree=PillAsk({client,item:{kind:'ask',ask},conversations:[],approvals:[approval],onOpen:opened});expect(ask.question.length).toBeLessThanOrEqual(160);
  const bs=buttons(tree);expect(bs.map(b=>b.props.children)).toEqual(['Apri']);bs[0].props.onClick();expect(requests).toEqual([]);expect(opened).toHaveBeenCalledWith('child');
  const short=permission('printf safe; '.repeat(13)+'rm -rf /tmp/REVIEW_ONLY_NOT_EXECUTED');expect(short.ask.question).not.toContain('REVIEW_ONLY_NOT_EXECUTED');
  const whole=PillAsk({client,item:{kind:'ask',ask:short.ask},conversations:[],approvals:[short.approval],onOpen:opened});expect(renderToStaticMarkup(whole)).toContain('REVIEW_ONLY_NOT_EXECUTED');
  (function consent(n:any):any{if(!n||typeof n!=='object')return;if(Array.isArray(n))return n.map(consent).find(Boolean);return n.type===ConsentButton?n:consent(n.props?.children)})(whole).props.onConsent();expect(requests).toEqual([{method:'approval.resolve',conversationId:'child',runId:'run',id:'permission-1',allow:true,optionId:'once'}]);
 });
 it('dismissal of a parent card must use the newest child timestamp',()=>{
  const root=chat('root'),child=chat('child',{updatedAt:2000,state:'running',orchestra:{root:'root',parent:'root'}});const args={conversations:[root,child],approvals:[],since:0,now:2500};expect(pillCards(args)).toHaveLength(1);
  const close=find(app,n=>ts.isJsxAttribute(n)&&n.name.getText(source(app))==='onClick'&&n.getText(source(app)).includes('setDismissed')) as ts.JsxAttribute;
  const state:any={current:{}};const fn=evaluate((close.initializer as ts.JsxExpression).expression!,app,{c:root,card:pillCards(args)[0],setDismissed:(f:any)=>state.current=f(state.current)});fn({stopPropagation(){}});expect(pillCards({...args,dismissed:state.current})).toEqual([]);
 });
 it('unmounting a card must release its ResizeObserver target and ref',()=>{
  const ref=find(app,n=>ts.isJsxAttribute(n)&&n.name.getText(source(app))==='ref'&&n.getText(source(app)).includes('cardSizes')) as ts.JsxAttribute;
  const observer={observe:vi.fn(),unobserve:vi.fn()},refs={current:{} as Record<string,any>};const fn=evaluate((ref.initializer as ts.JsxExpression).expression!,app,{c:{id:'card'},cardRefs:refs,cardSizes:{current:observer}});const element={offsetHeight:100};fn(element);fn(null);expect(observer.unobserve).toHaveBeenCalledWith(element);expect(refs.current.card).toBeFalsy();
 });
 it('a failed real settings refresh must prevent voice start',async()=>{
  const stale=voiceSettingsSchema.parse({realtime:{engine:'codex'}});let fail=false;const store=new VoiceSettingsStore({request:async()=>{if(fail)throw Error('core restarting');return stale}} as any);await store.load();fail=true;const start=vi.fn(async()=>{});await startPillVoice({} as any,{settings:store,start,selection:()=>({provider:'codex',model:'',effort:'',fast:false})});expect(start).not.toHaveBeenCalled();
 });
 it('cancelling a drag must spring back without docking or bringing the app in front',()=>{
  const path='apps/renderer/src/pip/PipDeck.tsx';const hide=vi.fn(),d={pointer:1,moved:true,startX:0,startY:0,lastX:100,lastY:0};const up=named(path,'up',{drag:{current:d},live:{current:{mode:'pill',onHide:hide}},spring:{current:'drag'},setPull:vi.fn(),kick:vi.fn(),outOfPill,front:{id:'page'}});up({pointerId:1,type:'pointercancel'});expect(hide).not.toHaveBeenCalled();
 });
});

it('a stale explicit permission id never falls through to a different approval in the same chat',()=>{
 const {ask,approval}=permission('echo safe');const requests:any[]=[];const opened=vi.fn();const newer={...approval,id:'newer'};const tree=PillAsk({client:{request:(c:any)=>{requests.push(c);return Promise.resolve()}},item:{kind:'ask',ask},conversations:[],approvals:[newer],onOpen:opened});const bs=buttons(tree);expect(bs.map(b=>b.props.children)).toEqual(['Rispondi']);bs[0].props.onClick();expect(requests).toEqual([]);expect(opened).toHaveBeenCalledWith('child');
});


it('followers obey four-card cap, dispose for hidden/off/deck, reconnect, and never mark read',async()=>{
 const commands:any[]=[],connections:any[]=[];let open=0,maximum=0;
 const transport=()=>{let listen:any;let live=true;open++;maximum=Math.max(maximum,open);const t={subscribe:(f:any)=>{listen=f;return ()=>{if(live){live=false;open--}}},watch:vi.fn(async(_id:string)=>{}),request:async(cmd:any)=>{commands.push(cmd);return []},reset:()=>listen({type:'reset'})};connections.push(t);return t};
 const cleanups:Array<()=>void>=[];const useFollower=named(work,'useFollower',{Client,httpTransport:transport,useState:()=>[null,()=>{}],useEffect:(fn:any)=>{const cleanup=fn();if(cleanup)cleanups.push(cleanup)}});
 const followedNode=find(app,n=>ts.isVariableDeclaration(n)&&n.name.getText(source(app))==='followed') as ts.VariableDeclaration;
 const cards=Array.from({length:9},(_,i)=>({c:{id:'chat-'+i},kind:i%2?'waiting':'running'}));
 function selected(flags:any){return evaluate(followedNode.initializer!,app,{cards,visible:true,hidden:false,pipCards:[],FOLLOWED:4,...flags}) as Set<string>}
 const ids=selected({});expect(ids.size).toBe(4);for(const id of ids)useFollower(id,true);await new Promise(r=>setTimeout(r,0));expect(maximum).toBe(4);expect(open).toBe(4);
 connections[0].reset();await new Promise(r=>setTimeout(r,0));expect(connections[0].watch).toHaveBeenCalledTimes(2);expect(commands.every(c=>c.method==='executions.list')).toBe(true);
 expect(selected({visible:false}).size).toBe(0);expect(selected({hidden:true}).size).toBe(0);
 // Adapted to the owner's later decision (15 November 2026): with the deck docked over the bar the cards stay in sight under it, and keep following.
 expect(selected({pipCards:[{}]}).size).toBe(4);for(const f of cleanups)f();expect(open).toBe(0);
});

it('Concedi reuses only the ordinary orchestra.more commands for the displayed owner',async()=>{
 const requests:any[]=[],client={request:async(c:any)=>{requests.push(c)},error:{set(){}}};const budget=named('apps/renderer/src/orchestraSpend.tsx','allowMoreBudget',{}),chats=named('apps/renderer/src/orchestraChats.tsx','allowMore',{});await budget(client,'root',10);await chats(client,'root',8);expect(requests).toEqual([{method:'orchestra.more',conversationId:'root',budget:10},{method:'orchestra.more',conversationId:'root',chats:8}]);
});


it('the default WaitActions context preserves main timeline dispatch',()=>{
 const path='apps/renderer/src/AgentsStatusRow.tsx';const execution=vi.fn(),side=vi.fn(),client={};const actions=named(path,'WaitActionsContext',{createContext:(x:any)=>x,workspaceStore:()=>({showExecution:execution}),openSideChat:side});actions.execution(client,'execution','name');actions.execution(client,null);actions.chat(client,'owner','child','Child');expect(execution.mock.calls).toEqual([['execution','name'],[null,undefined]]);expect(side).toHaveBeenCalledWith(client,'owner','child','Child');
});

it('an ordinary pill drag docks only at 64 points and clears pull state',()=>{
 const path='apps/renderer/src/pip/PipDeck.tsx';for(const dx of [63,64]){const hide=vi.fn(),pull=vi.fn(),kick=vi.fn(),drag={current:{pointer:1,moved:true,startX:0,startY:0,lastX:dx,lastY:0}};const up=named(path,'up',{drag,live:{current:{mode:'pill',onHide:hide}},spring:{current:'drag'},setPull:pull,kick,outOfPill,front:{id:'page'}});up({pointerId:1,type:'pointerup'});expect(hide).toHaveBeenCalledTimes(dx<64?0:1);expect(drag.current).toBeNull();expect(pull).toHaveBeenCalledWith(null);expect(kick).toHaveBeenCalledOnce()}
});


it('motion timers recover after a missing end followed by another start, with the latest frame',()=>{
 vi.useFakeTimers();try{const calls:any[]=[];const f=new ShellFollower({place:(r)=>calls.push(['place',r]),aside:(b)=>calls.push(['aside',b])});const frame=(moving:boolean,x=0)=>({x,y:0,width:1000,height:800,moving});f.follow(frame(false));f.follow(frame(true,10));vi.advanceTimersByTime(HINT_MS);expect(f.aside).toBe(false);f.follow(frame(true,20));vi.advanceTimersByTime(HINT_MS-1);expect(f.aside).toBe(true);vi.advanceTimersByTime(1);expect(f.aside).toBe(false);expect(f.current?.x).toBe(20);f.follow(frame(true,30));f.follow(frame(false,35));vi.advanceTimersByTime(SETTLE_MS);expect(f.aside).toBe(false);expect(calls.at(-2)).toEqual(['place',{x:35,y:0,width:1000,height:800}]);f.dispose();expect(vi.getTimerCount()).toBe(0)}finally{vi.useRealTimers()}
});

it('dispose cancels the outstanding motion timer and unchanged idle frames create no storm',()=>{
 vi.useFakeTimers();try{const place=vi.fn(),aside=vi.fn(),f=new ShellFollower({place,aside});const frame={x:0,y:0,width:1000,height:800,moving:false};for(let i=0;i<1000;i++)f.follow(frame);expect(place).toHaveBeenCalledOnce();expect(vi.getTimerCount()).toBe(0);f.follow({...frame,x:10,moving:true});f.dispose();vi.advanceTimersByTime(10000);expect(aside.mock.calls).toEqual([[true]]);expect(vi.getTimerCount()).toBe(0)}finally{vi.useRealTimers()}
});

it('permission resource must retain significant invisible trailing filename characters',()=>{
 const resource='/tmp/'+'segment/'.repeat(28)+'file'+'\u00a0'.repeat(8);const request=fullRequest({resource,detail:''});expect(request.fits).toBe(false);expect(request.parts[0]?.text).toBe(resource);
});

it('resize handle ends on loss of pointer capture, rather than staying active',()=>{
 const path='apps/renderer/src/pip/PipDeck.tsx',states:boolean[]=[];const target=new EventTarget() as EventTarget & {setPointerCapture:(id:number)=>void};target.setPointerCapture=()=>{};const resize=named(path,'resize',{size:200,setResizing:(b:boolean)=>states.push(b),live:{current:{onSize:vi.fn()}},PIP_SIZE:{min:100,max:400}});resize({stopPropagation(){},button:0,currentTarget:target,pointerId:1,clientY:50},false);target.dispatchEvent(new Event('lostpointercapture'));expect(states.at(-1)).toBe(false);
});
