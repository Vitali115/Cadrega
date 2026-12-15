import {afterEach,expect,it,vi} from "vitest";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {computers} from "./computers";
import {connectHost} from "../../packages/core/src/connect-host";
import {connectSettingsWriter} from "../../packages/connect/src/app-files";
vi.mock("electron",()=>({app:{},globalShortcut:{},nativeImage:{},session:{},shell:{},systemPreferences:{}}));

/**
 * GPT-6.2 Astra's third reading of e2f53adc, T1 and T1b (review-tests/third-app.review.test.ts and
 * review-tests/third-switch.review.test.ts), as she wrote them: only the import paths are this
 * folder's. From her third-app file only T1 and what it uses are here (`scratch`, its cleanup);
 * the lsof stand-in and the other cases of that file belong to findings answered elsewhere.
 * Whether the host runs is worked out from the settings at every meeting, never from what was last sent.
 */
const roots:string[]=[];
async function scratch(){
  const root=await mkdtemp(join(tmpdir(),"third-app-"));
  roots.push(root);
  return root;
}
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true})});

it("T1 a replacement helper applies an off decision already saved before the interruption",async()=>{
  const root=await scratch();
  await connectSettingsWriter(root).patch({reachable:true});
  let active=true;let delivered=false;
  const service=computers({data:root,send:()=>{},powers:{finishForgetting:async()=>{}},core:{
    onState:()=>()=>{},state:()=>({state:active?"reachable":"off",bridge:null}),reconcile:async()=>{if(!delivered)throw Error("link interrupted");active=false}
  }} as any);
  try{await service.setReachable(false);expect((await connectSettingsWriter(root).read()).reachable).toBe(false);delivered=true;await service.started();expect(active).toBe(false)}finally{service.close()}
});

it("T1b the new helper stops the already running child even if the previous off message was lost",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"helper-reconnect-")),script=join(dir,"stub.cjs"),bridge="ws://127.0.0.1:1";
 await writeFile(script,`process.stdin.once("data",()=>{console.log('connect-event {"kind":"registered"}')});process.stdin.on("end",()=>process.exit(0));process.stdin.resume()`);
 const owner=connectHost({dataDir:dir,connectBundle:script,record:()=>({remote:"1".repeat(64),dataDir:dir,pid:process.pid,url:"http://127.0.0.1:1",build:"fixture",startedAt:1})});
 const helper=(deliver:boolean)=>computers({data:dir,coreBundle:script,send:()=>{},powers:{finishForgetting:async()=>{}},core:{onState:owner.onState,state:()=>owner.state,reconcile:()=>deliver?owner.reconcile():Promise.reject(Error("desktop link lost"))}} as any);
 try{
   await connectSettingsWriter(dir).patch({reachable:true,bridge});
   await owner.reconcile();await vi.waitFor(()=>expect(owner.state.state).toBe("reachable"));
   const first=helper(false);
   try{await first.setReachable(false)}finally{first.close()}
   expect((await connectSettingsWriter(dir).read()).reachable).toBe(false);
   const second=helper(true);
   try{await second.started();expect(owner.state.state).toBe("off")}finally{second.close()}
 }finally{await owner.close();await rm(dir,{recursive:true,force:true})}
});
