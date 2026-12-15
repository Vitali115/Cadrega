/**
 * GPT-6.2 Astra's fourth reading of the relay at ffac1cbf (review-tests/fourth-staging.test.ts: P6), kept next to the
 * code. As written (unused imports dropped, as tsc asks).
 */
import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {saveComputer} from './computer-file';
const stage=vi.hoisted(()=>({dir:"",other:false,conflict:false}));
vi.mock("node:fs/promises",async orig=>{
 const real=await orig<typeof import("node:fs/promises")>();
 return {...real,lstat:async(path:string)=>{const st=await real.lstat(path);if(stage.other&&path===stage.dir)st.uid++;return st;}};
});
vi.mock("node:crypto",async orig=>{
 const real=await orig<typeof import("node:crypto")>();
 return {...real,randomBytes:(n:number)=>stage.conflict?Buffer.alloc(n):real.randomBytes(n)};
});
const pin=Buffer.alloc(32,1).toString("base64url");
const config={pin,name:"Casa",identity:"/fixture",remote:{host:"127.0.0.1",port:1}};
let root:string;
afterEach(async()=>{stage.other=stage.conflict=false;await rm(root,{recursive:true,force:true});});
for(const mode of ["owner","existing"] as const)it("P6-"+mode+" a failed staging check preserves the previous active file",async()=>{
 root=await mkdtemp(join(tmpdir(),"fourth-save-"));
 const dir=join(root,"computers");stage.dir=join(dir,".staging");
 const active=await saveComputer(dir,config),old=await readFile(active,"utf8");
 const candidate=join(stage.dir,"00".repeat(16)+".json");
 if(mode==="owner")stage.other=true;
 else{await writeFile(candidate,"belongs to previous operation");stage.conflict=true;}
 await expect(saveComputer(dir,{...config,name:"changed"})).rejects.toThrow(mode==="owner"?/private folder/:/EEXIST/);
 expect(await readFile(active,"utf8")).toBe(old);
 if(mode==="existing")expect(await readFile(candidate,"utf8")).toBe("belongs to previous operation");
});
