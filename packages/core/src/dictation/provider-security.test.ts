import { afterEach, expect, it, vi } from 'vitest';
import { antigravityDictationAuth, antigravityLoginRotated, resetGoogleSession, type LoginReaders } from '../../../providers/src/voice-auth';
import { transcribeGrok } from './grok';
import { transcribeClaude } from './claude';
import { transcribeGemini } from './gemini';
import { readClip, wavOf } from './audio';
const clip = readClip(wavOf(Buffer.alloc(480), 24000));
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
afterEach(() => { vi.unstubAllGlobals(); resetGoogleSession(); });

it('S1: a Grok error after renewal must redact the NEW token', async () => {
  const oldToken = 'FAKE_OLD_TOKEN_0123456789', newToken = 'FAKE_NEW_TOKEN_9876543210';
  const fetcher = vi.fn().mockResolvedValueOnce(new Response('', {status: 401}))
    .mockResolvedValueOnce(Response.json({error: {message: `rejected ${newToken}`}}, {status: 403}));
  vi.stubGlobal('fetch', fetcher);
  let calls = 0;
  const error = await transcribeGrok({clip, language: 'auto', auth: async () => ({token: calls++ ? newToken : oldToken, kind: 'login'}), refresh: async () => {}}).catch(e => e);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(error.message).not.toContain(newToken);
});

it('S2: a Claude websocket close reason must not expose the bearer', async () => {
  const token = 'FAKE_CLAUDE_TOKEN_0123456789';
  class FakeSocket {
    binaryType = ''; onclose?: (event: {reason: string; code: number}) => void;
    close() {}
    constructor() { queueMicrotask(() => this.onclose?.({reason: `refused ${token}`, code: 1008})); }
  }
  const error = await transcribeClaude({clip, language: 'auto', auth: async () => ({token}), refresh: async () => {}, socket: FakeSocket as never}).catch(e => e);
  expect(error.message).not.toContain(token);
});

const readers = (extra = {}): LoginReaders => ({keychain: async () => null, file: async () => JSON.stringify({client_id:'fake-client', refresh_token:'fake-refresh', ...extra})});
it('S3: a stored token_uri cannot downgrade refresh-token exchange to plain HTTP', async () => {
  const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({access_token:'fake-access'}));
  await antigravityDictationAuth('/fake', readers({token_uri:'http://oauth2.googleapis.com/token'}), fetcher as never);
  expect(fetcher.mock.calls[0]?.[0]).toBe('https://oauth2.googleapis.com/token');
});

it('G1: simultaneous clips must mint only one Google token per expiry', async () => {
  const releases: ((r: Response) => void)[] = [];
  const fetcher = vi.fn(() => new Promise<Response>(r => releases.push(r)));
  const one = antigravityDictationAuth('/fake', readers(), fetcher);
  const two = antigravityDictationAuth('/fake', readers(), fetcher);
  await tick();
  for (const release of releases) release(Response.json({access_token:'fake-access', expires_in:3600}));
  await Promise.all([one, two]);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('G2: a rotation stops the other exchange already in flight too', async () => {
  const releases: ((r: Response) => void)[] = [];
  const fetcher = vi.fn(() => new Promise<Response>(r => releases.push(r)));
  const one = antigravityDictationAuth('/fake', readers(), fetcher).catch(e => e);
  const two = antigravityDictationAuth('/fake', readers(), fetcher).catch(e => e);
  await tick();
  releases[0]!(Response.json({access_token:'unused', refresh_token:'fake-rotated-refresh'}));
  await one;
  expect(antigravityLoginRotated()).toBe(true);
  // Contract of the fix: one exchange in flight per login, so the second clip
  // waits on the first and gets its refusal; a second exchange, if any, is refused too.
  releases[1]?.(Response.json({access_token:'fake-access-after-rotation'}));
  expect(await two).toBeInstanceOf(Error);
});

it('G3: cancelling Gemini must abort the Google token HTTP request', async () => {
  const controller = new AbortController();
  let tokenSignal!: AbortSignal, release!: (r: Response) => void;
  const tokenFetch = vi.fn((_url, init) => { tokenSignal = init.signal; return new Promise<Response>(r => release = r); });
  const apiFetch = vi.fn(async (_url, init) => { init.signal.throwIfAborted(); throw new Error('unexpected request'); });
  const pending = transcribeGemini({clip, language:'auto', signal:controller.signal, auth: (signal) => antigravityDictationAuth('/fake', readers(), tokenFetch as never, signal), forget:() => {}, fetcher:apiFetch as never}).catch(e => e);
  await tick(); controller.abort();
  const cancelled = tokenSignal.aborted;
  release(Response.json({access_token:'fake-access'})); await pending;
  expect(cancelled).toBe(true);
});

it('S4: truncating an echoed long Grok token must not leak its first 350 characters',async()=>{
  const token='FAKE_LONG_TOKEN_'+ 'x'.repeat(700);
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({error:{message:`upstream rejected ${token}`}}, {status:500})));
  const error=await transcribeGrok({clip,language:'auto',auth:async()=>({token,kind:'login'}),refresh:async()=>{}}).catch(e=>e);
  expect(error.message).not.toContain(token.slice(0,350));
});

it('T1: an abnormal Claude disconnect after partial words cannot be a complete transcript',async()=>{
  class FakeSocket {
    binaryType=''; onopen?:()=>void;onmessage?:(e:{data:string})=>void;onclose?:(e:{reason:string;code:number})=>void;
    send(){}close(){}
    constructor(){queueMicrotask(()=>{this.onopen?.();this.onmessage?.({data:JSON.stringify({type:'TranscriptText',data:'Solo inizio della frase'})});this.onclose?.({code:1006,reason:''});});}
  }
  const outcome=await transcribeClaude({clip,language:'auto',auth:async()=>({token:'fake'}),refresh:async()=>{},socket:FakeSocket as never}).catch(e=>e);
  expect(outcome).toBeInstanceOf(Error);
});
