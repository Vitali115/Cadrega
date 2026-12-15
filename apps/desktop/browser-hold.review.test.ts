import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PageHold } from '../../packages/browser/src/hold';
import { personInput } from '../../packages/browser/src/hold';
import { browserActionSchema } from '../../packages/contracts/src/browser';
import { BrowserError } from '../../packages/browser/src/errors';
const source = ts.createSourceFile('browser-host.ts', readFileSync('apps/desktop/browser-host.ts','utf8'),ts.ScriptTarget.Latest,true);
// Execute unchanged production method bodies without constructing Electron or touching a profile.
function method(name: string, bindings: Record<string,unknown> = {}, input = source) {
 const source = input;
 let found: ts.MethodDeclaration | undefined;
 function visit(n: ts.Node) { if(ts.isMethodDeclaration(n) && n.name.getText(source)===name) found=n; ts.forEachChild(n,visit); }
 visit(source); if(!found?.body) throw new Error(name);
 const async = found.modifiers?.some(m=>m.kind===ts.SyntaxKind.AsyncKeyword) ? 'async ' : '';
 const raw=`(${async}function(${found.parameters.map(p=>p.getText(source)).join(',')}) ${found.body.getText(source)})`;
 const code=ts.transpileModule(raw,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 return new Function(...Object.keys(bindings),`return ${code}`)(...Object.values(bindings));
}
const action = method('action',{browserActionSchema,BrowserError});
const id='tab-1', owner={conversationId:'chat-1',cwd:'/tmp',runId:'run-1'};
beforeEach(()=>vi.useFakeTimers({now:100000}));
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();});
it('a waiting close must recheck a new human input before removing the tab',async()=>{
 let resolveField!: (v:unknown)=>void;
 const fieldReply=new Promise(r=>resolveField=r);
 // The page going back wakes the waiting action. A field response already in flight arrives
 // in the same turn of the event loop, before action's continuation runs.
 // ADAPTED from the review (16 Nov 2026): the page goes back by the quiet time, not by
 // hold.handBack(), and the close is expected to fail. As written, the in-flight answer that
 // takes the page arrived after a hand-back, which «handBack must invalidate a still-pending
 // writing classification» (below) requires to be dropped; and a command that finds the page
 // taken after its wait fails (InterruptedByHuman), so `await pending` could never resolve.
 const hold=new PageHold({onChange:(state,old)=>{
  if(state.mode==='agent'&&old.mode==='held') resolveField({editable:true,text:true});
 }});
 const tab:any={info:{id},owner,hold,view:{webContents:{}},page:{ownInput:()=>false}};
 const remove=vi.fn();
 const host:any={restored:Promise.resolve(),require:()=>tab,remove,controlled:()=>true,focusedField:()=>fieldReply};
 host.personActed=method('personActed').bind(host);
 method('humanInput',{personInput}).call(host,tab,{type:'keyDown',key:'a'});
 const pending=action.call(host,owner,{action:'close',tabId:id},new AbortController().signal);
 const refusal=pending.catch((e:unknown)=>e);
 await vi.advanceTimersByTimeAsync(4000);
 const refused:any=await refusal;
 expect(refused).toMatchObject({code:'InterruptedByHuman',retryable:false});
 expect(hold.state.mode).toBe('taken');
 expect(remove,'must never close a page while the person holds it').not.toHaveBeenCalled();
 hold.dispose();
});
it('an unreadable cross-site frame must keep its page held past four seconds',async()=>{
 const focused=method('focusedField',{FOCUS_WORLD:1013,FOCUSED_FIELD:'unused',delay:(ms:number)=>new Promise(r=>setTimeout(r,ms))});
 const fieldInUse=method('fieldInUse');
 const mainFrame:any={};
 const child={isDestroyed:()=>false,executeJavaScript:()=>Promise.reject(new Error('frame unavailable'))};
 mainFrame.framesInSubtree=[mainFrame,child];
 const tab:any={view:{webContents:{isDestroyed:()=>false,mainFrame,executeJavaScriptInIsolatedWorld:async()=>({editable:false,text:false,frame:true})}}};
 const host={focusedField:(t:any)=>focused.call(host,t)};
 const hold=new PageHold({fieldInUse:()=>fieldInUse.call(host,tab)});
 hold.input('pointer');
 await vi.advanceTimersByTimeAsync(4500);
 expect(hold.state.mode,'unreadable frame is documented as a field, not permission to resume').toBe('held');
 hold.dispose();
});
it('a delayed writing classification from the previous turn must not take the next turn',async()=>{
 let resolve!: (v:unknown)=>void;
 const hold=new PageHold();
 const tab:any={owner,hold,page:{ownInput:()=>false}};
 const host:any={controlled:()=>true,focusedField:()=>new Promise(r=>resolve=r)};
 host.personActed=method('personActed').bind(host);
 method('humanInput',{personInput}).call(host,tab,{type:'keyDown',key:'a'});
 expect(hold.state.mode).toBe('held');
 // reset is used by both run release and acquisition, before a new agent turn.
 hold.reset();
 resolve({editable:true,text:true});
 await Promise.resolve();
 expect(hold.state.mode,'the old turn must not take the newly released page').toBe('agent');
 hold.dispose();
});

it('a native copy shortcut must remain a brief touch, not permanent takeover',async()=>{
 const shell=ts.createSourceFile('shell-host.ts',readFileSync('apps/desktop/shell-host.ts','utf8'),ts.ScriptTarget.Latest,true);
 const hold=new PageHold();
 const tab:any={owner,hold};
 const browser:any={tabs:new Map([[id,tab]]),controlled:()=>true};
 browser.personActed=method('personActed').bind(browser);
 browser.personTyped=method('personTyped',{personInput}).bind(browser);
 const surface={tabId:id,contents:{isDestroyed:()=>false}};
 const host={surfaces:new Map([['surface-1',surface]]),browser,devtools:vi.fn(async()=>({}))};
 await method('handle',{},shell).call(host,{type:'surface.key',id:'surface-1',key:'c',code:'KeyC',keyCode:67,modifiers:4,commands:['copy']});
 expect(hold.state.mode,'Cmd+C does not type text or submit anything').not.toBe('taken');
 await vi.advanceTimersByTimeAsync(4000);
 expect(hold.state.mode).toBe('agent');
 hold.dispose();
});
it('handBack must invalidate a still-pending writing classification',async()=>{
 let resolve!: (v:unknown)=>void;
 const hold=new PageHold();
 const tab:any={owner,hold,page:{ownInput:()=>false}};
 const host:any={controlled:()=>true,focusedField:()=>new Promise(r=>resolve=r)};
 host.personActed=method('personActed').bind(host);
 method('humanInput',{personInput}).call(host,tab,{type:'keyDown',key:'a'});
 hold.handBack();
 resolve({editable:true,text:true});
 await Promise.resolve();
 expect(hold.state.mode,'explicit handBack must win over an old field result').toBe('agent');
 hold.dispose();
});

it('Stop aborts a waiting command and prevents later close',async()=>{
 const hold=new PageHold(); const tab:any={info:{id},owner,hold,view:{webContents:{}}};
 const remove=vi.fn();const host={restored:Promise.resolve(),require:()=>tab,remove};
 hold.input('pointer');const stop=new AbortController();
 const result=action.call(host,owner,{action:'close',tabId:id},stop.signal).catch((e:unknown)=>e);
 await vi.advanceTimersByTimeAsync(1);stop.abort(new Error('Stop'));
 expect((await result).message).toBe('Stop');
 await vi.advanceTimersByTimeAsync(5000);
 expect(remove).not.toHaveBeenCalled();hold.dispose();
});
it('closing the tab clears hold timers and wakes a pending command to recheck existence',async()=>{
 const hold=new PageHold();let exists=true;
 const tab:any={info:{id},owner,hold,view:{webContents:{}}};const remove=vi.fn();
 const host={restored:Promise.resolve(),require:()=>{if(!exists)throw new Error('closed');return tab;},remove};
 hold.input('pointer');const result=action.call(host,owner,{action:'close',tabId:id},new AbortController().signal).catch((e:unknown)=>e);
 await vi.advanceTimersByTimeAsync(1);exists=false;hold.dispose();
 expect((await result).message).toBe('closed');expect(remove).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);
});
it('two pages keep independent hold timers',async()=>{
 const a=new PageHold(), b=new PageHold();a.input('pointer');
 await vi.advanceTimersByTimeAsync(2000);b.input('wheel');
 await vi.advanceTimersByTimeAsync(2000);expect(a.free).toBe(true);expect(b.free).toBe(false);
 await vi.advanceTimersByTimeAsync(2000);expect(b.free).toBe(true);a.dispose();b.dispose();expect(vi.getTimerCount()).toBe(0);
});

it.each([
 ['paste','v',['paste']],
 ['cut','x',['cut']],
 ['undo','z',['undo']],
])('native keyboard %s must count as writing just like its Edit menu equivalent',async(_action,key,commands)=>{
 const shell=ts.createSourceFile('shell-host.ts',readFileSync('apps/desktop/shell-host.ts','utf8'),ts.ScriptTarget.Latest,true);
 const hold=new PageHold();const tab:any={owner,hold,page:{ownInput:()=>false}};
 const browser:any={tabs:new Map([[id,tab]]),controlled:()=>true,focusedField:async()=>({editable:true,text:true})};
 browser.personActed=method('personActed').bind(browser);
 browser.humanInput=method('humanInput',{personInput}).bind(browser);
 browser.personTyped=method('personTyped',{personInput}).bind(browser);
 const host={surfaces:new Map([['surface-1',{tabId:id,contents:{isDestroyed:()=>false}}]]),browser,devtools:vi.fn(async()=>({}))};
 await method('handle',{},shell).call(host,{type:'surface.key',id:'surface-1',key,code:'Key'+key.toUpperCase(),keyCode:key.toUpperCase().charCodeAt(0),modifiers:4,commands});
 const afterKey=hold.state.mode;
 // Once the person leaves the field there is no focused-text guard to prolong the hold.
 await vi.advanceTimersByTimeAsync(4000);
 expect({afterKey,afterQuiet:hold.state.mode},'editing commands must keep permanent ownership even after blur').toEqual({afterKey:'taken',afterQuiet:'taken'});hold.dispose();
});
