import {EventEmitter} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,expect,it,vi} from 'vitest';
import {voiceSettingsSchema} from '@cadrega/contracts';
const f=vi.hoisted(()=>({secret:'FAKE_PROVIDER_SECRET_0123456789',spawn:vi.fn(),auth:vi.fn()}));
vi.mock('node:child_process',()=>({spawn:f.spawn,execFile:()=>{throw new Error('unexpected subprocess');}}));
vi.mock('../../../providers/src/voice-auth',async importOriginal=>({...await importOriginal<any>(),codexVoiceAuth:f.auth,grokDictationAuth:async()=>({token:f.secret,kind:'login'})}));
vi.mock('../../../providers/src/meta-protocol',()=>({metaBinary:async()=>'/fake/muse'}));
vi.mock('../../../providers/src/json-rpc',()=>({JsonRpcProcess:class{onMessage=()=>{};onExit=()=>{};send(){};async dispose(){};async request(){throw new Error(`provider stderr ${f.secret}`);}}}));
vi.mock('@anthropic-ai/claude-agent-sdk',()=>({query:()=>({initializationResult:async()=>{},return:async()=>({}),async *[Symbol.asyncIterator](){throw new Error(`SDK error ${f.secret}`);}})}));
import {DictationService,type DictationDependencies} from './service';
import {transcribeGemini} from './gemini';
import {transcribeMeta} from './meta';
import {cleanDictation} from './cleanup';
import {claudeCleaner,codexCleaner,grokCleaner,metaCleaner} from './cleaners';
import {readClip,wavOf} from './audio';
const clip=readClip(wavOf(Buffer.alloc(480),24000));
function deps(engine:string):DictationDependencies{return {
 settings:async()=>voiceSettingsSchema.parse({dictation:{engine,account:engine==='claude'?'claude:default':undefined}}),
 codex:{acquire:id=>({launch:{instanceId:id,key:id},release(){}}),verifyHome:async()=>{},homes:()=>[]},
 claude:{acquire:id=>({launch:{instanceId:id,key:id},release(){}}),verifyHome:async()=>{},homes:()=>[],resolve:id=>({instanceId:id,key:id}),renew:async()=>{}},
 catalog:async()=>({models:[],errors:{}}) as never,antigravityProfile:'/fake-profile',defaultCwd:process.cwd(),env:{},cleaners:[],
 readers:{file:async()=>null,keychain:async()=>JSON.stringify({claudeAiOauth:{accessToken:f.secret}})},
};}
const stream=()=>Object.assign(new EventEmitter(),{setEncoding(){return this;}});
function childError(){f.spawn.mockImplementation(()=>{const child=Object.assign(new EventEmitter(),{stdout:stream(),stderr:stream(),exitCode:null,kill:vi.fn()});queueMicrotask(()=>child.emit('error',Object.assign(new Error(`spawn system error ${f.secret}`),{code:'EACCES'})));return child;});}
afterEach(()=>{vi.unstubAllGlobals();f.spawn.mockReset();f.auth.mockReset();});
it('T4: Gemini finishReason is provider text and must not reach the page',async()=>{
 const fetcher=vi.fn().mockResolvedValueOnce(Response.json({cloudaicompanionProject:'third-review'})).mockResolvedValueOnce(Response.json({response:{candidates:[{finishReason:f.secret,content:{parts:[{text:'partial'}]}}]}}));
 const result=await transcribeGemini({clip,language:'auto',auth:async()=>({token:f.secret,project:'third-review'}),forget:()=>{},fetcher}).catch(e=>e);
 expect(result).toBeInstanceOf(Error);
 expect(result.message).not.toContain(f.secret);
});
for(const engine of ['codex','grok','claude'] as const)it(`control: ${engine} network and socket exceptions are replaced at service boundary`,async()=>{
 f.auth.mockResolvedValue({token:f.secret,transcriptionUrl:'https://chatgpt.com/backend-api/transcribe'});
 vi.stubGlobal('fetch',vi.fn(async()=>{throw new Error(`network ${f.secret}`,{cause:new Error(f.secret)});}));
 vi.stubGlobal('WebSocket',class{constructor(){throw new Error(`socket ${f.secret}`);}});
 const result=await new DictationService(deps(engine)).transcribe(clip.wav).catch(e=>e);
 expect(result).toBeInstanceOf(Error);expect(result.message).not.toContain(f.secret);
});
it('control: Codex auth subprocess errors are replaced at service boundary',async()=>{
 f.auth.mockRejectedValue(new Error(`Provider exited (1). ${f.secret}`));
 const result=await new DictationService(deps('codex')).transcribe(clip.wav).catch(e=>e);
 expect(result.message).toBe('ChatGPT non ha trascritto.');
});
it('control: Meta spawn system exceptions are not forwarded',async()=>{
 childError();const error=await transcribeMeta({clip,binary:'/fake/muse',env:{}}).catch(e=>e);
 expect(error.message).toBe('Muse Code non è partito.');
});
for(const [provider,create] of [['grok',grokCleaner],['claude',claudeCleaner],['codex',codexCleaner],['meta',metaCleaner]] as const)it(`control: ${provider} cleaner exceptions are replaced at cleanup boundary`,async()=>{
 // Path adapted: a scratch folder under the default TMPDIR, never inside the repository.
 const cleaner=create({root:join(tmpdir(),'cadrega-third-cleaners'),env:{},codexLaunch:id=>({instanceId:id,key:id}),claudeEnv:()=>({}),catalog:async()=>({models:[{provider:'codex',model:'gpt-6-luna',label:'Luna'},{provider:'claude',model:'claude-haiku-5-5',label:'Haiku'}],errors:{}}) as never});
 cleaner.status=async()=>({engine:provider,available:true});
 vi.stubGlobal('fetch',vi.fn(async()=>{throw new Error(`fetch ${f.secret}`);}));childError();
 try{const result=await cleanDictation('Apri il file.',{enabled:true,provider,level:'medium'},[cleaner]);expect(result.reason).toBe('Pulizia non riuscita: testo come detto.');}finally{cleaner.close?.();}
});
