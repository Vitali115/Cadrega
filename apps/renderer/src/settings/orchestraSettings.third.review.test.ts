import {it,expect,afterEach,vi}from"vitest";
import{mkdtemp,rm,readFile,writeFile,readdir}from"node:fs/promises";
import{tmpdir}from"node:os";import{join}from"node:path";
import{Cell}from"@cadrega/client";import{applyOrchestraPatch,orchestraSettingsSchema,orchestraSettingsPatchSchema,ORCHESTRA_SIZES}from"@cadrega/contracts";
import{jsonFile}from"../../../../packages/core/src/json-file";
import{orchestraSettingsStore}from"./orchestraSettingsStore";
const dirs:string[]=[];afterEach(async()=>{vi.restoreAllMocks();for(const dir of dirs.splice(0))await rm(dir,{recursive:true,force:true});});
const seed=orchestraSettingsSchema.parse({enabled:true,budget:40,...ORCHESTRA_SIZES.large,size:"large",accountsAllowed:{"claude:private":false}});
async function folder(){const d=await mkdtemp(join(tmpdir(),"orchestra-third-review-"));dirs.push(d);return d;}
function patch(f:ReturnType<typeof jsonFile<any>>,p:unknown){return f.update(c=>applyOrchestraPatch(orchestraSettingsSchema.parse(c??{}),orchestraSettingsPatchSchema.parse(p)));}
it.each([10000,9000])("a core restart at clock %s must not make a valid patch disappear from the page",async(clock)=>{
 const d=await folder();const now=vi.spyOn(Date,"now").mockReturnValue(10000);
 let file=jsonFile(d,"orchestra",orchestraSettingsSchema);await file.save(seed);await patch(file,{shown:true});
 const client:any={error:new Cell(""),request:async(r:any)=>{if(r.method==="orchestra.settings.read"){const a=await file.read();return{settings:a.value,revision:a.revision,run:a.run};}if(r.method==="orchestra.settings.patch"){const a=await patch(file,r.patch);return{settings:a.value,revision:a.revision,run:a.run};}throw Error(r.method);}};
 const store=orchestraSettingsStore(client);await store.load();
 now.mockReturnValue(clock);file=jsonFile(d,"orchestra",orchestraSettingsSchema);await store.refresh();
 store.update({budget:15});
 // Wait for the real queued write and its reply, without relying on fake clock time.
 await file.read();for(let i=0;i<20;i++)await Promise.resolve();
 expect(JSON.parse(await readFile(join(d,"orchestra.json"),"utf8")).budget).toBe(15);
 expect(store.state.get().budget).toBe(15);expect(client.error.get()).toBe("");
});
it("invalid known field rejects the whole patch before any write",async()=>{const d=await folder(),f=jsonFile(d,"orchestra",orchestraSettingsSchema);await f.save(seed);await expect(patch(f,{budget:15,parallel:33})).rejects.toThrow();expect(await f.get()).toEqual(seed);});
it("unknown account ids are preserved keywise, invalid ids are rejected",async()=>{const d=await folder(),f=jsonFile(d,"orchestra",orchestraSettingsSchema);await f.save(seed);await patch(f,{accountsAllowed:{"codex:future":true}});expect((await f.get())!.accountsAllowed).toEqual({...seed.accountsAllowed,"codex:future":true});await expect(patch(f,{accountsAllowed:{["x".repeat(500)]:true},budget:15})).rejects.toThrow();expect((await f.get())!.budget).toBe(40);});
it("a failed queued update does not poison the next one or lend it failed values",async()=>{const d=await folder(),f=jsonFile(d,"orchestra",orchestraSettingsSchema);await f.save(seed);const bad=f.update(()=>{throw Error("synthetic update failure");});const good=patch(f,{shown:true});await expect(bad).rejects.toThrow("synthetic");await good;expect(await f.get()).toEqual({...seed,shown:true});});
it("unreadable original survives a patch and becomes patchable once repaired",async()=>{const d=await folder(),f=jsonFile(d,"orchestra",orchestraSettingsSchema),path=join(d,"orchestra.json");await writeFile(path,"{broken");await expect(patch(f,{budget:15})).rejects.toThrow();expect(await readFile(path,"utf8")).toBe("{broken");expect((await readdir(d)).some(x=>x.startsWith("orchestra.unreadable-"))).toBe(true);await writeFile(path,JSON.stringify(seed));await patch(f,{budget:15});expect((await f.get())!.budget).toBe(15);});
it("one number goes off and back onto a preset",()=>{const off=applyOrchestraPatch(seed,{parallel:7});expect(off.size).toBe("custom");expect(applyOrchestraPatch(off,{parallel:8}).size).toBe("large");});

// Adapted (third round): the page no longer falls back to an older core; this case is now «a core that refuses the patch: nothing is saved and the person is told».
it("a core that refuses the patch: nothing is saved and the person is told",async()=>{
 let disk=structuredClone(seed),legacy=false,finishRead:(()=>void)|undefined;const saves:any[]=[];
 const client:any={error:new Cell(""),request:(r:any)=>{
  if(r.method==="orchestra.settings.read")return legacy?Promise.reject(Error("No matching discriminator")):Promise.resolve({settings:structuredClone(disk),revision:100});
  if(r.method==="orchestra.settings.patch")return Promise.reject(Error("No matching discriminator"));
  if(r.method==="orchestra.settings.get")return new Promise(done=>{finishRead=()=>done(structuredClone(disk));});
  saves.push(structuredClone(r.settings));disk=structuredClone(r.settings);return Promise.resolve({saved:true});
 }};
 const store=orchestraSettingsStore(client);await store.load();legacy=true;disk={...disk,providers:["codex"],stallMinutes:99};
 store.update({budget:15});for(let i=0;i<20;i++)await Promise.resolve();
 store.update({shown:true});for(let i=0;i<20;i++)await Promise.resolve();
 const observed=[...saves];finishRead?.();for(let i=0;i<20;i++)await Promise.resolve();
 expect(observed).toEqual([]);expect(saves).toEqual([]);expect(finishRead).toBeUndefined();expect(disk.providers).toEqual(["codex"]);expect(disk.stallMinutes).toBe(99);
 expect(client.error.get()).toContain("No matching discriminator");expect(store.state.get()).toMatchObject({budget:40,shown:false});
});
