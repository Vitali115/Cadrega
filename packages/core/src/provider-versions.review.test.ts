// Review of codex/isola-montata at 4a9a6b00 (GPT-6 Astra, review-tests/versions.review.test.ts), N6–N7,
// copied next to the code. Adapted: the import made relative. Nothing else.
// R1 comes from the second review (review-tests/second-boundary.review.test.tsx), moved here with
// the core's tests; its imports come from this file's.
import {afterEach,it,expect,vi} from 'vitest';import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {ProviderVersionService} from './provider-versions';
const dirs:string[]=[];const services:ProviderVersionService[]=[];
afterEach(async()=>{services.forEach(s=>s.close());services.length=0;vi.clearAllTimers();vi.useRealTimers();for(const d of dirs.splice(0))await rm(d,{recursive:true,force:true});});
async function setup(body:string, offline=false){const dataDir=await mkdtemp(join(tmpdir(),'notch-review-'));dirs.push(dataDir);
 const fake=vi.fn(async(_url:any,_opts:any)=>new Response(JSON.stringify({version:body})));
 const s=new ProviderVersionService({dataDir,offline,fetch:fake as any,sources:[{provider:'codex',label:'Codex',via:'cli',installed:async()=> '1.0.0',latest:{url:'https://fixture.invalid/latest',read:t=>JSON.parse(t).version}}]});services.push(s);return{s,fake};}
it('N6: malformed, multi-megabyte version strings must not be cached and pushed to all windows',async()=>{
 const {s}=await setup('9.9.9<script>'+ 'x'.repeat(2*1024*1024));await s.check();
 expect(s.snapshot().versions[0]!.latest===null,'accepted and stored >2 MB of invalid version text').toBe(true);
});
it('N7: closing the service before its first minute must cancel the pending network check',async()=>{
 const {s,fake}=await setup('2.0.0');await s.read();vi.useFakeTimers({toFake:['setTimeout','clearTimeout','setInterval','clearInterval','Date']});s.start();s.close();
 await vi.advanceTimersByTimeAsync(60000);for(let i=0;i<30;i++)await new Promise(r=>setImmediate(r));
 expect(fake).not.toHaveBeenCalled();
});
it('control: offline never fetches, and a normal version uses no personal headers',async()=>{
 const {s,fake}=await setup('2.0.0');await s.check();expect(s.snapshot().versions[0]).toMatchObject({latest:'2.0.0',newer:true});
 const opts=(fake.mock.calls as any)[0][1];expect(opts).toMatchObject({credentials:'omit',method:'GET',headers:{accept:'application/json, text/plain'}});
 const off=await setup('3.0.0',true);await off.s.read(true);await off.s.check();expect(off.fake).not.toHaveBeenCalled();expect(fake).toHaveBeenCalledTimes(1);
});
it('R1: close immediately after check must not start a fetch after the cache await',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'notch-close-review-'));
 const fetcher=vi.fn(async()=>new Response('2.0.0'));
 const s=new ProviderVersionService({dataDir:dir,fetch:fetcher as any,sources:[{provider:'codex',label:'Codex',via:'cli',installed:async()=>null,latest:{url:'https://fixture.invalid/latest',read:s=>s}}]});
 try{const pending=s.check();s.close();await pending;expect(fetcher).not.toHaveBeenCalled();}finally{s.close();await rm(dir,{recursive:true,force:true})}
});
