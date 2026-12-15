import { afterEach, expect, it, vi } from 'vitest';
import { antigravityDictationAuth, resetGoogleSession, type LoginReaders } from '../../../providers/src/voice-auth';
import { transcribeClaude } from './claude';
import { transcribeGemini } from './gemini';
import { readClip, wavOf } from './audio';
import { grokCleaner } from './cleaners';
import { cleanDictation } from './cleanup';
const secret = vi.hoisted(() => 'FAKE_LOGIN_SECRET_0123456789');
vi.mock('../../../providers/src/voice-auth', async importOriginal => ({
  ...await importOriginal<any>(), grokDictationAuth: async () => ({token:secret, kind:'login'}),
}));
const clip = readClip(wavOf(Buffer.alloc(480), 24000));
const tick = () => new Promise(r => setTimeout(r, 0));
const login = JSON.stringify({client_id:'fake-client', refresh_token:'fake-refresh'});
const readers:LoginReaders = {file:async()=>login, keychain:async()=>null};
afterEach(()=>{resetGoogleSession();vi.unstubAllGlobals();vi.useRealTimers();});

it('R1a: Claude must redact the previous bearer as well after renewal', async()=>{
  const oldToken='FAKE_OLD_CLAUDE_0123456789', newToken='FAKE_NEW_CLAUDE_0123456789';
  let attempts=0, authCalls=0;
  class Socket {
    binaryType=''; onopen?:()=>void;onmessage?:(e:{data:string})=>void;close(){}send(){}
    constructor(){const attempt=++attempts;queueMicrotask(()=>{this.onopen?.();this.onmessage?.({data:JSON.stringify({type:'TranscriptError',message:attempt===1?'expired':`rejected ${oldToken} ${newToken}`})});});}
  }
  const error=await transcribeClaude({clip,language:'auto',auth:async()=>({token:authCalls++?newToken:oldToken}),refresh:async()=>{},socket:Socket as never}).catch(e=>e);
  expect(attempts).toBe(2);
  expect(error.message).not.toContain(oldToken);
});

it('R1b: valid JSON escaping must not bypass Gemini bearer redaction', async()=>{
  const token='FAKE_GOOGLE_ACCESS_0123456789';
  const fetcher=vi.fn().mockResolvedValueOnce(Response.json({cloudaicompanionProject:'review-escape'}))
    .mockResolvedValueOnce(new Response('{"error":{"message":"denied \\u0046AKE_GOOGLE_ACCESS_0123456789"}}',{status:500}));
  const error=await transcribeGemini({clip,language:'auto',auth:async()=>({token,project:'review-escape'}),forget:()=>{},fetcher}).catch(e=>e);
  expect(error.message).not.toContain(token);
});

it('R1c: a Grok cleaner JSON parse error must not send an echoed token to the page',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(secret,{status:200})));
  const result=await cleanDictation('Apri il file.',{enabled:true,level:'medium',provider:'grok'},[grokCleaner({env:{}})]);
  expect(result.kept).toBe('failed');
  expect(result.reason).not.toContain(secret.slice(0,10));
});

it('R2: Claude endpoint quiet timer must not accept partial words before an abnormal close',async()=>{
  vi.useFakeTimers();
  let socket:Socket|undefined;
  class Socket {
    binaryType='';onopen?:()=>void;onmessage?:(e:{data:string})=>void;onclose?:(e:{code:number;reason:string})=>void;
    close(){}send(){}constructor(){socket=this;}
  }
  let result:unknown;
  const task=transcribeClaude({clip,language:'auto',auth:async()=>({token:'fake-claude-secret'}),refresh:async()=>{},socket:Socket as never}).then(x=>result=x,e=>result=e);
  await Promise.resolve();
  socket!.onopen?.();
  socket!.onmessage?.({data:JSON.stringify({type:'TranscriptText',data:'Cancella il file'})});
  socket!.onmessage?.({data:JSON.stringify({type:'TranscriptEndpoint'})});
  await vi.advanceTimersByTimeAsync(1100);
  socket!.onclose?.({code:1006,reason:'lost remaining audio'});
  await task;
  expect(result).toBeInstanceOf(Error);
});

it('control G4: cancelling one Google waiter leaves the other alive and the token cached',async()=>{
  let release!:(r:Response)=>void, signal!:AbortSignal;
  const fetcher=vi.fn((_url,init)=>{signal=init.signal;return new Promise<Response>(r=>release=r);});
  const cancel=new AbortController();
  const one=antigravityDictationAuth('/fake',readers,fetcher as never,cancel.signal).catch(e=>e);
  const two=antigravityDictationAuth('/fake',readers,fetcher as never);
  await tick();cancel.abort();
  expect(signal.aborted).toBe(false);
  release(Response.json({access_token:'fake-shared-token'}));
  expect(await one).toBeInstanceOf(Error);
  expect(await two).toMatchObject({token:'fake-shared-token'});
  expect(await antigravityDictationAuth('/fake',readers,fetcher as never)).toMatchObject({token:'fake-shared-token'});
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('R3: a caller still reading the Google login must not exchange after another saw rotation',async()=>{
  let finishRead!:(r:string)=>void;
  const slow:LoginReaders={...readers,file:()=>new Promise<string>(r=>finishRead=r)};
  const fetcher=vi.fn(async()=>Response.json({access_token:'fake-after-rotation'}));
  const waiting=antigravityDictationAuth('/fake',slow,fetcher).catch(e=>e);
  const first=await antigravityDictationAuth('/fake',readers,async()=>Response.json({refresh_token:'fake-rotated-refresh',access_token:'unused'})).catch(e=>e);
  expect(first).toBeInstanceOf(Error);
  finishRead(login);
  expect(await waiting).toBeInstanceOf(Error);
  expect(fetcher).not.toHaveBeenCalled();
});

it('control G5: cancelling all Google waiters aborts their shared HTTP request',async()=>{
  let release!:(r:Response)=>void, signal!:AbortSignal;
  const fetcher=vi.fn((_url,init)=>{signal=init.signal;return new Promise<Response>(r=>release=r);});
  const a=new AbortController(),b=new AbortController();
  const one=antigravityDictationAuth('/fake',readers,fetcher as never,a.signal).catch(e=>e);
  const two=antigravityDictationAuth('/fake',readers,fetcher as never,b.signal).catch(e=>e);
  await tick();a.abort();b.abort();
  expect(signal.aborted).toBe(true);
  release(Response.json({access_token:'discard-me'}));await Promise.all([one,two]);await tick();
});

it('control G6: rotation rejects another login exchange which was already on the wire',async()=>{
  const releases:((r:Response)=>void)[]=[];
  const fetcher=vi.fn(()=>new Promise<Response>(r=>releases.push(r)));
  const other:LoginReaders={...readers,file:async()=>JSON.stringify({client_id:'other-client',refresh_token:'other-refresh'})};
  const one=antigravityDictationAuth('/fake',readers,fetcher).catch(e=>e);
  const two=antigravityDictationAuth('/fake-other',other,fetcher).catch(e=>e);
  await tick();
  expect(releases).toHaveLength(2);
  releases[0]!(Response.json({access_token:'unused',refresh_token:'rotated-fake-refresh'}));await one;
  releases[1]!(Response.json({access_token:'also-unused'}));
  expect(await two).toBeInstanceOf(Error);
});
