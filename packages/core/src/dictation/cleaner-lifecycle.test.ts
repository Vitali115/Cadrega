import { afterEach, expect, it, vi } from 'vitest';
import { transcribe } from '../voice';
import { readClip, wavOf } from './audio';
import { cleanDictation } from './cleanup';
const fake = vi.hoisted(() => ({created: [] as any[], delayInit:false, releaseInit:undefined as undefined | (() => void), queries:[] as any[]}));
vi.mock('../../../providers/src/json-rpc', () => ({JsonRpcProcess: class {
  onMessage = (_m:any) => {}; onExit = () => {}; dispose = vi.fn(async () => {}); send = vi.fn();
  request = vi.fn(async (method:string, _params?:any) => {
    if (method === 'initialize' && fake.delayInit) await new Promise<void>(r => fake.releaseInit = r);
    if (method === 'thread/start') return {thread:{id:'thread-1'}, model:'gpt-6-luna'};
    if (method === 'turn/start') return {turn:{id:'turn-1'}};
    return {};
  });
  constructor(...args:any[]) { fake.created.push({rpc:this,args}); }
}}));
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({query: (value:any) => {
  fake.queries.push(value);
  return {initializationResult:async () => {}, return:async () => ({}), async *[Symbol.asyncIterator]() {
    yield {type:'result', subtype:'success',result:'Apri il file.',usage:{input_tokens:1,output_tokens:1}};
  }};
}}));
import { codexCleaner, claudeCleaner, type CleanerDependencies } from './cleaners';
const deps: CleanerDependencies = {
  env:{}, root:'/fake-scratch',
  catalog:async () => ({models:[{provider:'codex',model:'gpt-6-luna',label:'Luna'}, {provider:'claude',model:'claude-haiku-5-5',label:'Haiku'}],errors:{}}) as never,
  codexLaunch: id => ({instanceId:id,key:id}), claudeEnv: () => ({CLAUDE_CONFIG_DIR:'/fake-profile'}),
};
const sleep = (ms:number) => new Promise(r => setTimeout(r,ms));
const finish = (rpc:any) => {
  rpc.onMessage({method:'item/completed',params:{threadId:'thread-1',item:{type:'agentMessage',text:'Apri il file.'}}});
  rpc.onMessage({method:'turn/completed',params:{threadId:'thread-1',turn:{status:'completed'}}});
};
afterEach(() => { fake.created.length=0; fake.queries.length=0; fake.delayInit=false; fake.releaseInit=undefined; });
it('L1: Codex initialization cannot hold raw dictation beyond the cleanup deadline', async () => {
  fake.delayInit=true;
  const cleaner=codexCleaner(deps);
  let result:any;
  const task=cleanDictation('Ehm, apri il file.', {enabled:true,level:'medium',provider:'codex'}, [cleaner],undefined,undefined,20).then(v => result=v);
  await sleep(70);
  const atDeadline = result;
  fake.releaseInit!();
  await sleep(0); finish(fake.created[0].rpc); await task; cleaner.close!();
  expect(atDeadline).toMatchObject({text:'Ehm, apri il file.',cleaned:false,kept:'timeout'});
});
it('L2: Codex cleanup must not start a turn after cancellation during initialization', async () => {
  fake.delayInit=true;
  const cleaner=codexCleaner(deps), cancel=new AbortController();
  const task=cleanDictation('Ehm, apri il file.', {enabled:true,level:'medium',provider:'codex'}, [cleaner],cancel.signal);
  await sleep(0); cancel.abort(); fake.releaseInit!(); await sleep(0);
  const rpc=fake.created[0].rpc;
  finish(rpc); await task; cleaner.close!();
  expect(rpc.request.mock.calls.map((c:any) => c[0])).not.toContain('turn/start');
});
it('L3: cancelling an active Codex cleanup must supply the required turnId', async () => {
  const cleaner=codexCleaner(deps), cancel=new AbortController();
  const task=cleanDictation('Ehm, apri il file.', {enabled:true,level:'medium',provider:'codex'}, [cleaner],cancel.signal);
  await sleep(0); cancel.abort(); await task;
  const rpc=fake.created[0].rpc; const killed=rpc.dispose.mock.calls.length; cleaner.close!();
  expect.soft(killed).toBeGreaterThan(0);
  expect(rpc.request.mock.calls.find((c:any) => c[0] === 'turn/interrupt')?.[1]).toMatchObject({threadId:'thread-1',turnId:'turn-1'});
});
it('L4: cleaner availability is included in the 8-second budget', async () => {
  let release!: () => void;
  const cleaner={provider:'fake',status:() => new Promise<any>(r => release=() => r({engine:'fake',available:true})),clean:async () => ({output:'Apri il file.',model:'fake'})};
  let result:any;
  const task=cleanDictation('Ehm, apri il file.', {enabled:true,level:'medium'}, [cleaner],undefined,undefined,20).then(v => result=v);
  await sleep(70); const atDeadline=result; release(); await task;
  expect(atDeadline).toMatchObject({kept:'timeout',cleaned:false});
});
it('control: Claude explicitly disables persistence, settings, tools and MCP', async () => {
  const cleaner=claudeCleaner(deps);
  await cleaner.clean({system:'test',input:'test',maxTokens:100,signal:new AbortController().signal});
  expect(fake.queries[0].options).toMatchObject({persistSession:false,tools:[],allowedTools:[],settingSources:[],strictMcpConfig:true,mcpServers:{},cwd:'/fake-scratch',env:{CLAUDE_CONFIG_DIR:'/fake-profile'}});
  cleaner.close!();
});
it('control: Codex starts an ephemeral thread and disables MCP/notifier', async () => {
  const cleaner=codexCleaner(deps);
  const task=cleaner.clean({system:'test',input:'test',maxTokens:100,signal:new AbortController().signal});
  await sleep(0); const {rpc,args}=fake.created[0]; finish(rpc); await task; cleaner.close!();
  expect(args[1]).toEqual(expect.arrayContaining(['mcp_servers={}','notify=[]']));
  expect(rpc.request.mock.calls.find((c:any) => c[0] === 'thread/start')?.[1]).toMatchObject({ephemeral:true,approvalPolicy:'never',sandbox:'read-only'});
});

it('L6: cancelling ChatGPT dictation also kills the auth app-server immediately',async()=>{
  fake.delayInit=true;
  const cancel=new AbortController();
  const task=transcribe(readClip(wavOf(Buffer.alloc(480),24000)).wav,'/fake',undefined,cancel.signal).catch(e=>e);
  await sleep(0);cancel.abort();await sleep(0);
  const rpc=fake.created[0].rpc, killed=rpc.dispose.mock.calls.length;
  fake.releaseInit!();await task;
  expect(killed).toBeGreaterThan(0);
});
