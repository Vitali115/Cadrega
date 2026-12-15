/**
 * GPT-6.2 Astra's second reading of e7a126d9 (review-tests/second-boundary.review.test.ts): R8, R9,
 * R9b copied as she wrote them, only the import paths moved here. Her R1 is in
 * packages/connect/src/ingress.test.ts, her R7 in packages/core/src/apps/preview-scope.review.test.ts.
 */
import {it,expect,vi} from "vitest";
import {mkdtemp,mkdir,rm,writeFile,symlink,stat} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {computers} from "./computers";
import {saveComputer} from "../../packages/connect/src/computer-file";
import {computersDir} from "../../packages/connect/src/app-files";
import {accessSay} from "../renderer/src/settings/computersWords";
vi.mock("electron",()=>({app:{},globalShortcut:{},nativeImage:{},session:{},shell:{},systemPreferences:{}}));
import {removeComputerFiles} from "./powers";
import {actor} from "./computer";

vi.mock("../../packages/connect/src/probe",async load=>({...await load<typeof import("../../packages/connect/src/probe")>(),probeComputer:async()=>({reach:{state:"reachable"},access:{state:"ok"}})}));
it("R8 refusal on the profile parent preserves the existing pairing",async()=>{
 const data=await mkdtemp(join(tmpdir(),"forget-scope-")); const pin=Buffer.alloc(32,3).toString("base64url");
 try {
   const file=await saveComputer(computersDir(data),{name:"Casa",pin,identity:data,remote:{host:"127.0.0.1",port:1}});
   await mkdir(join(data,"other")); await symlink(join(data,"other"),join(data,"computers"));
   await expect(removeComputerFiles(actor(),data,pin,"Casa")).rejects.toThrow();
   expect(await stat(file).then(()=>true,()=>false)).toBe(true);
 } finally {await rm(data,{recursive:true,force:true})}
});
it("R9 an unprobed locally valid pairing does not say access has been confirmed",async()=>{
 const data=await mkdtemp(join(tmpdir(),"access-state-"));const bundle=join(data,"core.mjs");
 try {
  await writeFile(bundle,"// fixture");
  const svc=computers({data,coreBundle:bundle,send:()=>{},core:{onState:()=>()=>{},state:()=>undefined}} as any);
  try {
   await saveComputer(computersDir(data),{name:"Casa",pin:Buffer.alloc(32,3).toString("base64url"),identity:data,remote:{host:"127.0.0.1",port:1}});
   const [tile]=(await svc.view()).computers;
   expect(tile!.status.reach.state).toBe("unknown");
   expect(accessSay(tile!.status)).not.toBe("ti fa entrare");
  } finally {svc.close()}
 } finally {await rm(data,{recursive:true,force:true})}
});

it("R9b an unreadable pairing overrides an earlier successful access check",async()=>{
 const data=await mkdtemp(join(tmpdir(),"access-stale-"));const bundle=join(data,"core.mjs");
 const pin=Buffer.alloc(32,3).toString("base64url");
 try{
  await writeFile(bundle,"// fixture");
  const svc=computers({data,coreBundle:bundle,send:()=>{},core:{onState:()=>()=>{},state:()=>undefined}} as any);
  try{
   const file=await saveComputer(computersDir(data),{name:"Casa",pin,identity:data,remote:{host:"127.0.0.1",port:1}});
   await svc.check(pin);
   expect((await svc.view()).computers[0]?.status.access.state).toBe("ok");
   await writeFile(file,"{");
   await svc.check(pin);
   expect((await svc.view()).computers[0]?.status.access.state).toBe("unreadable");
  }finally{svc.close()}
 }finally{await rm(data,{recursive:true,force:true})}
});
