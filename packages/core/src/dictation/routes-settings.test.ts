import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { MAX_VOICE_BYTES, dictationEngineSchema, voiceSettingsSchema } from '@cadrega/contracts';
import { DictationError } from './errors';
import { DictationService, type DictationDependencies } from './service';
import { wavOf } from './audio';
import { claudeCredentialsService } from '../../../providers/src/voice-auth';
import { CONNECT_PROOF_PATH, answerConnectProof, remoteCredentialOf } from '../connect-proof';
import { allowsMethod, coreRoute } from '../../../shared/src/core-routes';
import { requestActor } from '../request-actor';
vi.mock('../voice',()=>({transcribe:vi.fn(async()=> 'ChatGPT transcript')}));
const source=ts.createSourceFile('server.ts',readFileSync('packages/core/src/server.ts','utf8'),ts.ScriptTarget.Latest,true);
function find<T extends ts.Node>(predicate:(n:ts.Node)=>boolean):T {
  let match:ts.Node|undefined;
  const walk=(n:ts.Node)=>{if(!match&&predicate(n))match=n;else if(!match)ts.forEachChild(n,walk);};walk(source);
  if(!match)throw new Error('production AST not found');return match as T;
}
function evaluate(code:string,values:Record<string,unknown>) {
  const js=ts.transpileModule(`return (${code});`,{compilerOptions:{target:ts.ScriptTarget.ES2023,module:ts.ModuleKind.ESNext}}).outputText;
  return new Function(...Object.keys(values),js)(...Object.values(values));
}
const serverCall=find<ts.CallExpression>(n=>ts.isCallExpression(n)&&n.expression.getText(source)==='createServer');
const origin='http://127.0.0.1:7777';
async function route(path:string,options:{token?:string;origin?:string;method?:string;bytes?:number}={}) {
  const responses:any[]=[];
  const service={transcribe:vi.fn(async (_audio,request)=>({text:'transcript',engine:request.engine??'codex'})),clean:vi.fn(async()=>({text:'raw'}))};
  const handler=evaluate(serverCall.arguments[0]!.getText(source),{
    origin,token:'fake-core-token',scopes:new Map(),MAX_VOICE_BYTES,dictationEngineSchema,DictationError,dictation:service,
    // The Connect proof, answered before any credential (connect-proof.ts).
    CONNECT_PROOF_PATH,answerConnectProof,realDataDir:'/tmp/fake-data',
    // The core's one registry of routes (shared/src/core-routes.ts), which the handler dispatches from.
    coreRoute,allowsMethod,
    // Who asks, from the credential alone (request-actor.ts).
    requestActor,remoteToken:remoteCredentialOf('fake-core-token'),
    respond:(_res:any,status:number,data:any)=>responses.push({status,data}),
  });
  const req=Object.assign((async function*(){yield Buffer.alloc(options.bytes??48)})(),{method:options.method??'POST',url:path,headers:{host:'127.0.0.1:7777',origin:options.origin??origin,authorization:`Bearer ${options.token??'fake-core-token'}`}});
  const res=Object.assign(new EventEmitter(),{writableFinished:false});await handler(req,res);return {responses,service};
}
it('F1: explicit unknown transcription engine must be refused, not sent to ChatGPT',async()=>{
  const {responses,service}=await route('/voice/transcribe?engine=unknown-engine');
  expect.soft(service.transcribe).not.toHaveBeenCalled();
  expect(responses[0]?.status).toBe(400);
});
for(const path of ['/voice/transcribe','/voice/clean']){
  it(`control: ${path} rejects unauthenticated requests`,async()=>expect((await route(path,{token:'wrong'})).responses[0]?.status).toBe(401));
  it(`control: ${path} rejects a foreign origin`,async()=>expect((await route(path,{origin:'https://evil.invalid'})).responses[0]?.status).toBe(403));
  it(`control: ${path} requires POST`,async()=>expect((await route(path,{method:'GET'})).responses[0]?.status).toBe(405));
  it(`control: ${path} enforces the audio/body size limit`,async()=>{
    const {responses,service}=await route(path,{bytes:MAX_VOICE_BYTES+1});
    expect(responses[0]?.status).toBe(413);expect(service.transcribe).not.toHaveBeenCalled();expect(service.clean).not.toHaveBeenCalled();
  });
}
function dependencies(settings: DictationDependencies['settings']): DictationDependencies {
  return {settings,codex:{acquire:id=>({launch:{instanceId:id,key:id},release(){}}),verifyHome:async()=>{},homes:()=>[]},
    claude:{acquire:id=>({launch:{instanceId:id,key:id,...(id==='claude:work'?{home:'/fake/work'}:{})},release(){}}),verifyHome:async()=>{},homes:()=>[{instanceId:'claude:default',name:'Default',home:'/fake/default',enabled:true},{instanceId:'claude:work',name:'Work',home:'/fake/work',enabled:true}],resolve:id=>({instanceId:id,key:id,...(id==='claude:work'?{home:'/fake/work'}:{})}),renew:async()=>{}},
    catalog:async()=>({models:[],errors:{}}),antigravityProfile:'/nonexistent-review-profile',defaultCwd:process.cwd(),env:{PATH:'/nonexistent',CADREGA_META_BINARY:'/nonexistent'},cleaners:[],readers:{file:async()=>null,keychain:async s=>s===claudeCredentialsService('/fake/work')?JSON.stringify({claudeAiOauth:{accessToken:'fake-claude-token'}}):null}};
}
it('F2: a saved unknown engine must not silently revert to ChatGPT',async()=>{
  const declaration=find<ts.VariableDeclaration>(n=>ts.isVariableDeclaration(n)&&n.name.getText(source)==='dictation');
  const obj=(declaration.initializer as ts.NewExpression).arguments![0] as ts.ObjectLiteralExpression;
  const settings=(obj.properties.find(n=>n.name?.getText(source)==='settings') as ts.PropertyAssignment).initializer;
  const readSettings=evaluate(settings.getText(source),{voiceFile:{get:async()=>voiceSettingsSchema.parse({dictation:{engine:'unknown-engine'}})}});
  const dictation=new DictationService(dependencies(readSettings));
  await expect(dictation.transcribe(wavOf(Buffer.alloc(480),24000))).rejects.toThrow();
});
it('A1: the only usable managed Claude account must be selectable or used',async()=>{
  const dictation=new DictationService(dependencies(async()=>voiceSettingsSchema.parse({dictation:{engine:'claude'}})));
  const status=(await dictation.engines()).engines.find(e=>e.engine==='claude');
  expect(status?.available).toBe(true);
  // Contract of the fix: with no account chosen, the one profile that can dictate
  // is the one used (a fake socket stands in for Claude's: no request leaves).
  const bearers:string[]=[];
  vi.stubGlobal('WebSocket',class{binaryType='';onerror?:()=>void;close(){}constructor(_url:string,init:{headers:Record<string,string>}){bearers.push(init.headers.Authorization!);queueMicrotask(()=>this.onerror?.());}});
  await dictation.transcribe(wavOf(Buffer.alloc(480),24000)).catch(e=>e);
  vi.unstubAllGlobals();
  expect(bearers[0]).toBe('Bearer fake-claude-token');
  // A chosen profile that is signed out is said, never swapped for the one that works.
  const chosen=new DictationService(dependencies(async()=>voiceSettingsSchema.parse({dictation:{engine:'claude',account:'claude:default'}})));
  expect(await chosen.transcribe(wavOf(Buffer.alloc(480),24000)).catch(e=>e)).toMatchObject({engine:'claude',failure:'signedOut'});
  // Settings renders a choice only when accounts.length > 1. Here even the
  // managed id is omitted, so the user cannot pick the profile that is logged in.
  expect(status?.accounts?.map(a=>a.id) ?? []).toContain('claude:work');
});
it('control: absent dictation settings retain ChatGPT and cleanup off',()=>{
  expect(voiceSettingsSchema.parse({voice:'sol',language:'it'}).dictation).toMatchObject({engine:'codex',cleanup:{enabled:false}});
});
