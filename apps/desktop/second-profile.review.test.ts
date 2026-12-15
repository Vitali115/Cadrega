/**
 * GPT-6.2 Astra's second reading of e7a126d9 (review-tests/second-profile.review.test.ts): R10,
 * R11, R12 copied as she wrote them, only the import paths moved here. Her R7b is in
 * packages/core/src/apps/package-scope.review.test.ts.
 *
 * R10 adapted after her third reading (rule 4: a profile in use is known by a lock its users hold,
 * not by a scan; `lsof +D` is gone): her helper that outlived its shell held a file open in the
 * profile; the helper now holds the profile's use lock for its whole life (main.ts,
 * computer-locks.ts `holdComputerWindow`), and that is what it holds here. Her stale `shell.lock`
 * stays: it is still nothing.
 */
import {it,expect,vi,afterEach} from "vitest";
import {mkdtemp,rm,mkdir,stat,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {computers} from "./computers";
import {computersDir,connectSettingsWriter} from "../../packages/connect/src/app-files";
import {HALF_WINDOW} from "../../packages/contracts/src/computers";
import {readComputer,saveComputer} from "../../packages/connect/src/computer-file";
import {holdComputerWindow} from "../../packages/connect/src/computer-locks";
import {closeSync} from "node:fs";
vi.mock("electron",()=>({app:{},globalShortcut:{},nativeImage:{},session:{},shell:{},systemPreferences:{}}));
import {actor} from "./computer";
import {removeComputerFiles} from "./powers";
const controls=vi.hoisted(()=>({beforeSave: null as null|(()=>Promise<void>), accept:vi.fn()}));
vi.mock("../../packages/connect/src/computer-file",async load=>{const real=await load<typeof import("../../packages/connect/src/computer-file")>();return {...real,saveComputer:async(...args:Parameters<typeof real.saveComputer>)=>{await controls.beforeSave?.();return real.saveComputer(...args)}}});
vi.mock("../../packages/connect/src/pairing",async load=>({...await load<typeof import("../../packages/connect/src/pairing")>(),acceptPairing:controls.accept}));
const roots:string[]=[];
async function fixture(){const dir=await mkdtemp(join(tmpdir(),"step-a-"));roots.push(dir);return dir}
const pin=Buffer.alloc(32,4).toString("base64url");
const pair=(root:string)=>saveComputer(computersDir(root),{name:"Studio",identity:root,pin,remote:{host:"127.0.0.1",port:1}});
const make=(data:string,send=vi.fn())=>computers({data,send,core:{onState:()=>()=>{},state:()=>undefined},powers:{removeFiles:(id:string,n:string)=>removeComputerFiles(actor(),data,id,n)}} as any);
afterEach(async()=>{controls.beforeSave=null;controls.accept.mockReset();for(const root of roots.splice(0))await rm(root,{recursive:true,force:true})});
it("R10 forget on a shell-less profile still in use refuses deletion",async()=>{
 const root=await fixture();const file=await pair(root);const profile=join(root,"computers",pin);
 await mkdir(profile,{recursive:true});await writeFile(join(profile,"shell.lock"),"previous shell");
 // A helper's hold on its profile survives its shell; no real Chromium profile is opened.
 const held=holdComputerWindow(profile,file);
 try {
   await removeComputerFiles(actor(),root,pin,"Studio").catch(()=>{});
   expect(await stat(file).then(()=>true,()=>false)).toBe(true);
 }finally{closeSync(held)}
});
it("R11 a previously started rename cannot resurrect a forgotten pairing",async()=>{
 const root=await fixture();const file=await pair(root);const svc=make(root);
 let arrived!:()=>void,release!:()=>void;
 const waiting=new Promise<void>(r=>{arrived=r}),gate=new Promise<void>(r=>{release=r});
 controls.beforeSave=()=>{arrived();return gate};
 const rename=svc.rename(pin,"Casa");
 try{await waiting;const forget=svc.forget(pin);await Promise.race([forget,new Promise(r=>setTimeout(r,40))]);release();await Promise.allSettled([rename,forget]);
 expect(await readComputer(file).then(()=>true,()=>false)).toBe(false)}
 finally {release();svc.close()}
});
it("R12 a failure to save after trust stays a half-pairing when the sheet closes",async()=>{
 const root=await fixture();await connectSettingsWriter(root).patch({bridge:"ws://127.0.0.1:1",name:"Casa"});
 const send=vi.fn(),svc=make(root,send);
 let fail!:(e:Error)=>void;controls.accept.mockImplementation(()=>new Promise((_,reject)=>{fail=reject}));
 try {const {id}=await svc.accept("ABCD123456");await svc.cancel(id);fail(new Error(HALF_WINDOW));await new Promise<void>(r=>setImmediate(r));
 expect(send.mock.calls.map(([x])=>x).find(x=>x.kind==="failed")?.reason).toBe("half")}
 finally{svc.close()}
});
