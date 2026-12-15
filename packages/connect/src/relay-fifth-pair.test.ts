/**
 * GPT-6.2 Astra's fifth reading of the relay at b6d85223 (review-tests/fifth-pair.test.ts), kept
 * next to the code. P2 (rotate, forget, other relay) as written but for an unread variable tsc
 * refuses; P1's matrix adapted to the branded deadline (said at its place).
 */
import { it, expect, vi, afterEach } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
import { offerPairing, acceptPairing } from "./pairing";
import { loadIdentity } from "./identity";
import { readComputer } from "./computer-file";
import { withRoom, removeRoom, readRoom } from "./room";
import { makeRoom } from "./room-rig";
import { forgetRoom, rotateRoom } from "./relay-agent";
import { deadlineIn, trustDevice, readTrust, TRUST_FILE } from "./trust";
import { startNodeRelay } from "../../../services/relay/src/node";
const disk=vi.hoisted(()=>({path:"",at:undefined as undefined|(()=>Promise<void>)}));
vi.mock("node:fs/promises",async orig=>{
 const real=await orig<typeof import("node:fs/promises")>();
 return {...real,stat:async(path:string,...args:any[])=>{
   const stat=await Reflect.apply(real.stat,real,[path,...args]);
   if(path===disk.path && disk.at){const hook=disk.at;disk.at=undefined;await hook();}
   return stat;
 }};
});
const clean:(()=>Promise<unknown>)[]=[];
afterEach(async()=>{disk.at=undefined;for(const f of clean.splice(0).reverse())await f();});
async function dir(){const path=await mkdtemp(join(tmpdir(),"relay-fifth-"));clean.push(()=>rm(path,{recursive:true,force:true}));return path;}
for(const action of ["rotate","forget","other-relay"] as const)it("P2 "+action+" before trust cannot yield a successful but stale pairing",async()=>{
 const root=await dir(),hostDir=join(root,"host"),guestDir=join(root,"guest");
 const node=await startNodeRelay({listen:"127.0.0.1:0"});clean.push(()=>node.close());
 await loadIdentity(hostDir);
 await makeRoom(hostDir,node.url);
 let announce!:(s:string)=>void;const code=new Promise<string>(r=>announce=r);
 const host=offerPairing({room:{relay:node.url},identityDir:hostDir,onCode:announce,ttl:3200,confirm:async()=>true});
 let changed=false;
 const guest=acceptPairing({code:await code,relay:node.url,identityDir:guestDir,computers:join(root,"computers"),confirm:async()=>{
   const change=async()=>{
     if(action==="rotate")await withRoom(hostDir,t=>rotateRoom(t));
     else{
       await withRoom(hostDir,async t=>{await forgetRoom(t);await removeRoom(t);});
       if(action==="other-relay")await makeRoom(hostDir,"ws://127.0.0.1:1");
     }
     changed=true;
   };
   if(action==="other-relay")await change();
   else{disk.path=join(hostDir,TRUST_FILE);disk.at=change;}
   return true;
 }});
 const [h,g]=await Promise.allSettled([host,guest]);
 expect(changed).toBe(true);
 if(action==="other-relay"){expect(h.status).toBe("rejected");expect(g.status).toBe("rejected");expect(await readTrust(hostDir)).toHaveLength(0);return;}
 if(h.status==="rejected" && g.status==="rejected"){expect(await readTrust(hostDir)).toHaveLength(0);return;}
 expect(h.status).toBe("fulfilled");expect(g.status).toBe("fulfilled");
 if(h.status==="fulfilled"&&g.status==="fulfilled"){
   expect(h.value.kept).toBe(true);expect(await readTrust(hostDir)).toHaveLength(1);
   expect((await readComputer(g.value.file)).relay?.room).toBe((await readRoom(hostDir))?.room);
 }
});
// Adapted: the deadline is now a value only `deadlineIn` makes (fifth reading's note): a number of
// any kind (NaN, negative, past, future, Date.now(), Infinity) is refused; a made deadline is
// added while it lies ahead, refused once past; none at all is added. Adapted again (sixth
// reading): `deadlineIn` refuses a duration that is not finite and above zero, so `deadlineIn(-1)`
// and `deadlineIn(NaN)` are no longer cases of the write but refusals of the factory, below.
it("P1 deadline input matrix at the actual SQLite write",async()=>{
 const root=await dir(),pin=Buffer.alloc(32).toString("base64url");
 for(const ms of [-1,0,NaN,Infinity,-Infinity])expect(()=>deadlineIn(ms),String(ms)).toThrow(RangeError);
 const cases:Array<[unknown,boolean]>=[[NaN,false],[-1,false],[performance.now()-1,false],[performance.now()+5000,false],[Date.now()-1,false],[Infinity,false],[undefined,true],[deadlineIn(5000),true],[{at:performance.now()+5000},false]];
 for(const [value,added] of cases){
   const ok=await trustDevice(root,pin,"Test",{until:value as never}).then(()=>true,()=>false);
   expect(ok,String((value as {at?:number})?.at ?? value)).toBe(added);
 }
});
