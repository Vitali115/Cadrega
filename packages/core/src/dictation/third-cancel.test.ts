import {EventEmitter} from 'node:events';
import {afterEach,expect,it,vi} from 'vitest';
const f=vi.hoisted(()=>({spawn:vi.fn()}));
vi.mock('node:child_process',()=>({spawn:f.spawn,execFile:()=>{throw new Error('unexpected subprocess');}}));
vi.mock('node:fs/promises',async importOriginal=>({...await importOriginal<any>(),mkdir:async()=>{}}));
vi.mock('../../../providers/src/meta-protocol',()=>({metaBinary:async()=>'/fake/muse'}));
import {metaCleaner} from './cleaners';
import {antigravityDictationAuth,resetGoogleSession} from '../../../providers/src/voice-auth';
import {transcribeClaude} from './claude';
import {readClip,wavOf} from './audio';
const clip=readClip(wavOf(Buffer.alloc(480),24000));
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();f.spawn.mockReset();resetGoogleSession();});
it('T6a: Google must not start an HTTP exchange after cancel during credential read',async()=>{
 let release!:(v:string)=>void;
 const cancel=new AbortController(), observed:boolean[]=[];
 const fetcher=vi.fn(async(_url,init)=>{observed.push(init.signal.aborted);return Response.json({access_token:'fake-access'});});
 const pending=antigravityDictationAuth('/fake',{keychain:async()=>null,file:()=>new Promise(r=>release=r)},fetcher as never,cancel.signal).catch(e=>e);
 cancel.abort();release(JSON.stringify({refresh_token:'fake-refresh',client_id:'fake-client'}));await pending;
 expect(fetcher,`signal at actual fetch call: ${observed}`).not.toHaveBeenCalled();
});
it('T6b: Claude must not construct a socket after cancellation during auth',async()=>{
 let release!:(v:{token:string})=>void;
 const cancel=new AbortController(),opened=vi.fn();
 class Socket{binaryType='';close(){}constructor(){opened();}}
 const pending=transcribeClaude({clip,language:'auto',auth:()=>new Promise(r=>release=r),refresh:async()=>{},signal:cancel.signal,socket:Socket as never}).catch(e=>e);
 cancel.abort();release({token:'fake-claude-secret'});await pending;
 expect(opened).not.toHaveBeenCalled();
});
it('T6c: cancelling the Meta cleaner must terminate a CLI which ignores SIGTERM',async()=>{
 vi.useFakeTimers();
 const stream=()=>Object.assign(new EventEmitter(),{setEncoding(){return this;}});
 const child=Object.assign(new EventEmitter(),{stdout:stream(),stderr:stream(),exitCode:null,kill:vi.fn((_signal?:string)=>true)});
 f.spawn.mockReturnValue(child);
 const cleaner=metaCleaner({env:{},root:'/fake',catalog:async()=>({models:[],errors:{}}) as never,codexLaunch:id=>({instanceId:id,key:id}),claudeEnv:()=>({})});
 const cancel=new AbortController();
 const pending=cleaner.clean({system:'test',input:'test',maxTokens:100,signal:cancel.signal}).catch(e=>e);
 for(let i=0;i<10;i++)await Promise.resolve();
 expect(f.spawn).toHaveBeenCalledTimes(1);
 cancel.abort();await vi.advanceTimersByTimeAsync(3000);
 const kills=child.kill.mock.calls.map(c=>c[0]);
 child.emit('close',null);await pending;
 expect(kills).toContain('SIGKILL');
});
