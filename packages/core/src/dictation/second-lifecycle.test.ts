import { afterEach, expect, it, vi } from 'vitest';
import { cleanDictation } from './cleanup';
const fake=vi.hoisted(()=>({created:[] as any[],queries:[] as any[],hold:'',release:undefined as undefined|(()=>void)}));
vi.mock('../../../providers/src/json-rpc',()=>({JsonRpcProcess:class {
 onMessage=(_m:any)=>{};onExit=()=>{};send=vi.fn();dispose=vi.fn(async()=>{});
 request=vi.fn(async(method:string)=>{
  if(method===fake.hold)await new Promise<void>(r=>fake.release=r);
  if(method==='thread/start')return {thread:{id:'thread-1'}};
  if(method==='turn/start')return {turn:{id:'turn-1'}};
  return {};
 });
 constructor(){fake.created.push(this);}
}}));
vi.mock('@anthropic-ai/claude-agent-sdk',()=>({query:(value:any)=>{
 fake.queries.push(value);
 return {initializationResult:async()=>{},return:async()=>({}),async *[Symbol.asyncIterator](){
  // A real provider would receive the released input here.
  for await(const input of value.prompt) fake.queries.push(input);
  yield {type:'result',subtype:'success',result:'Apri il file.',usage:{input_tokens:1,output_tokens:1}};
 }};
}}));
import { codexCleaner, claudeCleaner, type CleanerDependencies } from './cleaners';
const catalog={models:[{provider:'codex',model:'gpt-6-luna',label:'Luna'},{provider:'claude',model:'claude-haiku-5-5',label:'Haiku'}],errors:{}} as any;
const deps:CleanerDependencies={env:{},root:'/fake-scratch',catalog:async()=>catalog,codexLaunch:id=>({instanceId:id,key:id}),claudeEnv:()=>({})};
const tick=()=>new Promise(r=>setTimeout(r,0));
afterEach(()=>{fake.created.length=0;fake.queries.length=0;fake.hold='';fake.release=undefined;});
for(const phase of ['initialize','thread/start']) it(`R5: cancelling Codex during ${phase} must close its process now`,async()=>{
 fake.hold=phase;
 const cleaner=codexCleaner(deps),cancel=new AbortController();
 const task=cleanDictation('Apri il file.',{enabled:true,level:'medium',provider:'codex'},[cleaner],cancel.signal);
 await tick();cancel.abort();await task;
 const disposed=fake.created[0].dispose.mock.calls.length;
 // Drain all fake work and the cleaner timer even when the assertion fails.
 fake.release!();await tick();cleaner.close!();
 expect(disposed).toBeGreaterThan(0);
});
for(const [provider,create] of [['codex',codexCleaner],['claude',claudeCleaner]] as const) it(`R6 ${provider}: no process or prompt may start after cancellation while catalog loads`,async()=>{
 let release!:(v:typeof catalog)=>void, calls=0;
 const cleaner=create({...deps,catalog:()=>++calls===1?Promise.resolve(catalog):new Promise(r=>release=r)});
 const cancel=new AbortController();
 const task=cleanDictation('Apri il file.',{enabled:true,level:'medium',provider},[cleaner],cancel.signal);
 await tick();cancel.abort();await task;
 release(catalog);await tick();
 const spawned=fake.created.length, dispatched=fake.queries.length;
 cleaner.close!();
 expect(provider==='codex'?spawned:dispatched).toBe(0);
});
