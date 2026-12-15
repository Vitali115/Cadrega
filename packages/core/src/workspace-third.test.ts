import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, writeFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Adapted: only the imports and helpers these cases use (the copied header's others, and an
// unused `source`, are refused by typecheck as unused).
import { workspaceStateSchema } from "@cadrega/contracts";
import { workspaceDocument } from "./shared-documents";
const failure=vi.hoisted(()=>({copy:false}));
const random=vi.hoisted(()=>({serial:0,deterministic:false}));
vi.mock("node:crypto",async original=>({...await original<any>(),randomBytes:(n:number)=>{
 if(random.deterministic&&n===3){const bytes=Buffer.alloc(3);bytes.writeUIntBE(++random.serial,0,3);return bytes;}
 return Buffer.alloc(n,1);
}}));
vi.mock("node:fs/promises",async original=>({...await original<any>(),copyFile:async(...args:any[])=>{
 if(failure.copy) throw Object.assign(new Error("disk full during backup"),{code:"ENOSPC"});
 return (await original<any>()).copyFile(...args);
}}));
import { jsonFile } from "./json-file";
const dirs:string[]=[];
afterEach(async()=>{failure.copy=false;for(const d of dirs.splice(0))await rm(d,{recursive:true,force:true});vi.restoreAllMocks();});
async function dir(){const d=await mkdtemp(join(tmpdir(),"widget-workspace-review2-"));dirs.push(d);return d;}
it("the latest unreadable file survives pruning when six copies share a millisecond",async()=>{
 const d=await dir(); const file=jsonFile(d,"workspace",workspaceStateSchema);
 random.deterministic=true;random.serial=0;vi.spyOn(Date,"now").mockReturnValue(1700000000000);
 let latest="";
 for(let n=0;n<6;n++){
  latest=JSON.stringify({tabs:[null],revision:n});await writeFile(join(d,"workspace.json"),latest);await expect(file.get()).rejects.toThrow();
 }
 await file.save(workspaceStateSchema.parse({tabs:[]}));
 const contents=await Promise.all((await readdir(d)).filter(n=>n.endsWith(".json")).map(n=>readFile(join(d,n),"utf8")));
 expect(contents).toContain(latest);
});
it("a failed backup rejects promptly, and does not block the next queued workspace operation",async()=>{
 const d=await dir(),file=jsonFile(d,"workspace",workspaceStateSchema);const original=JSON.stringify({tabs:[null]});
 await writeFile(join(d,"workspace.json"),original);vi.spyOn(console,"error").mockImplementation(()=>{});
 const doc=workspaceDocument(file);failure.copy=true;await doc.get();
 await expect(doc.apply({ops:[{type:"width.set",width:700}]})).rejects.toThrow("disk full");
 expect(await readFile(join(d,"workspace.json"),"utf8")).toBe(original);
 expect((await doc.get()).doc.width).not.toBe(700);
 failure.copy=false;await doc.apply({ops:[{type:"width.set",width:800}]});await doc.idle();
 expect((await doc.get()).doc.width).toBe(800);
 expect((await readdir(d)).filter(n=>n.includes("unreadable")).length).toBe(1);
});

it("the protected original survives pruning after the wall clock moves backwards",async()=>{
 const d=await dir(),file=jsonFile(d,"workspace",workspaceStateSchema);
 const clock=vi.spyOn(Date,"now");random.deterministic=true;random.serial=0;
 for(let n=0;n<5;n++){
  clock.mockReturnValue(1700000005000+n);
  await writeFile(join(d,"workspace.json"),JSON.stringify({tabs:[null],revision:n}));
  await expect(file.get()).rejects.toThrow();
 }
 clock.mockReturnValue(1700000000000);
 const original=JSON.stringify({tabs:[null],revision:"after clock correction"});
 await writeFile(join(d,"workspace.json"),original);await expect(file.get()).rejects.toThrow();
 await file.save(workspaceStateSchema.parse({tabs:[]}));
 const contents=await Promise.all((await readdir(d)).filter(n=>n.endsWith(".json")).map(n=>readFile(join(d,n),"utf8")));
 expect(contents).toContain(original);
});
