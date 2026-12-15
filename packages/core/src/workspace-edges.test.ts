import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, writeFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspaceFromSaved,workspaceToSaved,workspaceStateSchema } from "@cadrega/contracts";
import { workspaceStateSchema as oldSchema,workspaceFromSaved as oldFrom,workspaceToSaved as oldTo } from "./test-fixtures/workspace-state-before-widgets";
import { workspaceDocument } from "./shared-documents";
const failure=vi.hoisted(()=>({copy:false}));
vi.mock("node:fs/promises",async original=>({...await original<any>(),copyFile:async(...args:any[])=>{
 if(failure.copy) throw Object.assign(new Error("disk full during backup"),{code:"ENOSPC"});
 return (await original<any>()).copyFile(...args);
}}));
import { jsonFile } from "./json-file";
const dirs:string[]=[];
afterEach(async()=>{failure.copy=false;for(const d of dirs.splice(0))await rm(d,{recursive:true,force:true});vi.restoreAllMocks();});
const id=(n:number)=>`00000000-0000-4000-8000-${n.toString().padStart(12,"0")}`;
const source=()=>workspaceFromSaved(workspaceStateSchema.parse({tabs:[{id:id(1),owner:"new",type:"media",title:"Media"},{id:id(2),owner:"new",type:"widgets",title:"Widget"}]}));
async function dir(){const d=await mkdtemp(join(tmpdir(),"widget-workspace-review2-"));dirs.push(d);return d;}
it("downgrade without writing preserves the marker and returns to Widgets",()=>{
 const saved=workspaceToSaved(source());const bytes=JSON.stringify(saved);
 const old=oldFrom(oldSchema.parse(JSON.parse(bytes)));expect(old.tabs.map(t=>t.id)).toEqual([id(1),id(2)]);expect(old.tabs[1].type).toBe("browser");
 const now=workspaceFromSaved(workspaceStateSchema.parse(JSON.parse(bytes)));expect(now.tabs[1].type).toBe("widgets");
});
it("an old build save loses only the Widget marker, keeping the other tabs",()=>{
 const old=oldFrom(oldSchema.parse(workspaceToSaved(source())));const resaved=oldTo(old);
 const now=workspaceFromSaved(workspaceStateSchema.parse(resaved));
 expect(now.tabs.map(t=>t.id)).toEqual([id(1),id(2)]);expect(now.tabs[0].type).toBe("media");expect(now.tabs[1].type).toBe("browser");expect(resaved.tabs[1]).not.toHaveProperty("tool");
});
it("unknown tab kinds alone are skipped; malformed known tabs still reject",()=>{
 expect(workspaceStateSchema.parse({tabs:[{id:id(1),type:"media"},{id:id(2),type:"future"}]}).tabs.map(t=>t.id)).toEqual([id(1)]);
 for(const tab of [null,{id:id(2)},{id:"bad",type:"media"}])expect(workspaceStateSchema.safeParse({tabs:[tab]}).success).toBe(false);
});
it("the next workspace save must not erase unreadable bytes whose backup failed",async()=>{
 const d=await dir();const file=jsonFile(d,"workspace",workspaceStateSchema);const original=JSON.stringify({tabs:[{id:id(1),type:"media"},null]});
 await writeFile(join(d,"workspace.json"),original);vi.spyOn(console,"error").mockImplementation(()=>{});
 const doc=workspaceDocument(file);failure.copy=true;await doc.get();failure.copy=false;
 await doc.apply({ops:[{type:"width.set",width:600}]});
 const all=await Promise.all((await readdir(d)).filter(n=>n.endsWith(".json")).map(n=>readFile(join(d,n),"utf8")));
 expect(all).toContain(original);
});
// Adapted: Astra measured 32 copies for 32 different unreadable contents; the conductor capped
// them at the five newest, which is what this asserts now (the newest one is the last written).
it("keeps the five newest copies of distinct unreadable saves",async()=>{
 const d=await dir();const file=jsonFile(d,"workspace",workspaceStateSchema);
 for(let n=0;n<32;n++){await writeFile(join(d,"workspace.json"),JSON.stringify({tabs:[null],revision:n}));await expect(file.get()).rejects.toThrow();}
 const kept=(await readdir(d)).filter(n=>n.includes(".unreadable-"));
 expect(kept.length).toBe(5);
 const texts=await Promise.all(kept.map(n=>readFile(join(d,n),"utf8")));
 expect(texts).toContain(JSON.stringify({tabs:[null],revision:31}));
 expect(texts).not.toContain(JSON.stringify({tabs:[null],revision:0}));
});
