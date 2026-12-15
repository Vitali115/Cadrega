/**
 * GPT-6.2 Astra's second reading of the relay at 02d428cc (review-tests/second-storage.test.ts and
 * second-hub.test.ts), kept next to the code, and adapted again after the third reading's four
 * changes (said at each): the room made and hosted through `withRoom` (S2, S3, S4, S7), a window
 * saving in a folder of Computers with nothing undone (S1, S5, S6, P3, P4, P5), the carrier the
 * `ws` package's stream on a loopback stand-in (B5, B7, B8), the reader read on demand (B9), and
 * S7 looking for the sentence on the number of rooms (Astra's R7). B1, B2, B3, B4 and B6 are in
 * services/relay/src/bounds.test.ts.
 */
import {afterEach,it,expect,vi} from "vitest";
import {mkdtemp,rm,chmod,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {spawn} from "node:child_process";
import {build} from "esbuild";
import {existsSync,readdirSync} from "node:fs";
import {openRelaySocket} from "./relay-socket";
import {LIMITS} from "../../../services/relay/src/protocol";
import {startNodeRelay} from "../../../services/relay/src/node";
import {rotateRoom} from "./relay-agent";
import {readRoom,ROOM_FILE,RoomInUse,withRoom} from "./room";
import {hostRoom,makeRoom} from "./room-rig";
import {standIn} from "./loopback-rig";
import {offerPairing,acceptPairing} from "./pairing";
import {readTrust,TRUST_FILE,trustDevice,forgetDevice} from "./trust";
import {computerFile} from "./computer-file";
import {loadIdentity,writeAtomic} from "./identity";
const faults=vi.hoisted(()=>({rename:"",pause:undefined as undefined|Promise<void>,paused:()=>{},after:undefined as undefined|((to:string)=>Promise<void>)}));
vi.mock("node:fs/promises",async original=>{
 const real=await original<typeof import("node:fs/promises")>();
 return {...real,rename:async(from:string,to:string)=>{
  if(to===faults.rename)throw new Error("simulated filesystem failure");
  if(faults.pause){faults.paused();await faults.pause;}
  await real.rename(from,to);
  await faults.after?.(to);
 }};
});
// The room's file is replaced synchronously, under the trust list's write lock (room.ts): the
// same fault, on that rename.
vi.mock("node:fs",async original=>{
 const real=await original<typeof import("node:fs")>();
 return {...real,renameSync:(from:string,to:string)=>{
  if(to===faults.rename)throw new Error("simulated filesystem failure");
  return real.renameSync(from,to);
 }};
});
const clean:Array<()=>unknown>=[];
afterEach(async()=>{faults.rename="";faults.pause=undefined;faults.after=undefined;for(const f of clean.splice(0).reverse())await f();});
async function dir(){const p=await mkdtemp(join(tmpdir(),"review-"));clean.push(()=>rm(p,{recursive:true,force:true}));return p;}
async function relay(){const node=await startNodeRelay({listen:"127.0.0.1:0"});clean.push(()=>node.close());return node;}

it("S1 a failed repeat of a confirmed pairing preserves the previously usable Computer file",async()=>{
 const root=await dir(),hostdir=await dir(),guest=await dir(),node=await relay();
 const room=await makeRoom(hostdir,node.url);const computers=join(root,"computers");const script=join(root,"connect.mjs");
 await build({banner:{js:'import { createRequire as __nodeRequire } from "node:module"; const require = __nodeRequire(import.meta.url);'},entryPoints:["packages/connect/src/main.ts"],bundle:true,platform:"node",format:"esm",target:"node24",outfile:script,logLevel:"silent"});
 async function round(){
  let published!:(s:string)=>void;const code=new Promise<string>(r=>{published=r;});
  const offering=offerPairing({room,identityDir:hostdir,ttl:4000,onCode:published,confirm:async()=>true});
  const hostResult=offering.then(()=>true,()=>false);
  const child=spawn(process.execPath,[script,"pair-accept","--relay",node.url,"--code",await code,"--identity",guest,"--computers",computers],{stdio:["pipe","pipe","pipe"]});
  child.stderr.resume();child.stdout.on("data",b=>{if(String(b).includes("words "))child.stdin.end("yes\n");});
  const onceExit=once(child,"exit");
  const timeout=setTimeout(()=>child.kill("SIGKILL"),6000);
  try{return [await hostResult,(await onceExit)[0]];}
  finally{clearTimeout(timeout);}
 }
 expect(await round()).toEqual([true,0]);
 expect(await round()).toEqual([true,0]);
 const outfile=computerFile(computers,(await loadIdentity(hostdir)).fingerprint);
 const previous=await readFile(outfile,"utf8");
 expect((await readTrust(hostdir)).length).toBe(1);
 const db=join(hostdir,TRUST_FILE);await chmod(db,0o666);
 try {expect(await round()).toEqual([false,1]);}
 finally {await chmod(db,0o600);}
 const current=await readFile(outfile,"utf8").catch(()=>undefined);
 expect(current).toBeDefined();
 expect(current===previous).toBe(true);
},18000);

// Adapted: the replacement is one rename over the old file, under the room's lock (withRoom) and
// the trust list's write lock; the fault is injected at that rename: the old room stays whole.
it("S2 rotation interrupted at local replacement leaves a complete room file",async()=>{
 const root=await dir(),node=await relay();const before=await makeRoom(root,node.url);
 faults.rename=join(root,ROOM_FILE);
 await expect(withRoom(root,token=>rotateRoom(token))).rejects.toThrow(/simulated/);
 faults.rename="";
 const after=await readRoom(root);
 expect(after?.room).toBe(before.room);
});

// Adapted to change 3. The lock: rotating while the host runs is refused. The read: a room replaced
// behind the lock's back (another tool, a restored copy: written here straight to the file) is the
// one the agent registers when the network comes back, never the one it started with.
it("S3 a host left running during an offline rotation cannot register its retired room on reconnect",async()=>{
 const root=await dir(),first=await startNodeRelay({listen:"127.0.0.1:0"});
 const port=new URL(first.url).port;
 const live=await hostRoom(root,first.url,{admits:async()=>false,accept:s=>s.destroy()});clean.push(()=>live.close());
 const room=live.room;
 try{await live.ready;}finally{await first.close();}
 await expect(withRoom(root,token=>rotateRoom(token))).rejects.toBeInstanceOf(RoomInUse);
 const {generateKeyPairSync,randomBytes}=await import("node:crypto");
 const fresh={relay:room.relay,room:randomBytes(32).toString("base64url"),key:generateKeyPairSync("ed25519").privateKey.export({type:"pkcs8",format:"pem"})};
 await writeAtomic(join(root,ROOM_FILE),JSON.stringify(fresh));
 const replaced=(await readRoom(root))!;expect(replaced.room).not.toBe(room.room);
 const replacement=await startNodeRelay({listen:"127.0.0.1:"+port});clean.push(()=>replacement.close());
 try{
   await vi.waitFor(()=>expect(replacement.kept()["room:"+replaced.room]).toBeDefined(),{timeout:20000});
   expect(replacement.kept()["room:"+room.room]).toBeUndefined();
 }finally{await live.close();}
},30000);

it("S4 Node drops empty connection tag buckets once each ordinary window leaves",async()=>{
 const root=await dir(),node=await relay();
 const live=await hostRoom(root,node.url,{admits:async()=>false,accept:s=>s.destroy()});clean.push(()=>live.close());await live.ready;
 const room=live.room;
 const orig=Map.prototype.set;let tags:Map<string,Set<unknown>>|undefined;
 const hook=vi.spyOn(Map.prototype,"set").mockImplementation(function(this:Map<any,any>,k:any,v:any){
   if(typeof k==="string"&&k.startsWith("conn:")&&v instanceof Set)tags=this;
   return orig.call(this,k,v);
 });
 try {
   for(let i=0;i<3;i++){
     const w=new WebSocket(node.url+"/v1/rooms/"+room.room+"/connect");
     const done=new Promise<void>(resolve=>w.addEventListener("close",()=>resolve(),{once:true}));
     w.addEventListener("open",()=>w.close()); await done;
   }
   await vi.waitFor(()=>expect(node.held().length).toBe(1));
   expect(tags).toBeDefined();
   expect([...tags!].filter(([key,set])=>key.startsWith("conn:")&&set.size===0).length).toBe(0);
 } finally {hook.mockRestore();}
});

// Adapted to change 1: there is no rollback left to fail. The Computer that cannot write its trust
// says so, and nothing changed anywhere: no trust, and nothing saved or begun on the window.
it("S5 a Computer that cannot trust leaves nothing changed on either side, and says so",async()=>{
 const root=await dir(),hostdir=await dir(),guest=await dir(),node=await relay();
 const room=await makeRoom(hostdir,node.url),computers=join(root,"computers");
 const seed=(await loadIdentity(guest)).fingerprint;
 await trustDevice(hostdir,seed,"fixture"); await forgetDevice(hostdir,seed);
 await chmod(join(hostdir,TRUST_FILE),0o666);
 let announce!:(s:string)=>void;const code=new Promise<string>(r=>announce=r);
 const host=offerPairing({room,identityDir:hostdir,ttl:2000,onCode:announce,confirm:async()=>true}).then(()=>"success",e=>String(e.message));
 const guestError=await acceptPairing({relay:node.url,code:await code,identityDir:guest,confirm:async()=>true,computers}).then(()=>"success",e=>String(e.message));
 expect(await host).toMatch(/could not trust the other computer.*nothing changed/);
 await chmod(join(hostdir,TRUST_FILE),0o600);
 expect(await readTrust(hostdir)).toHaveLength(0);
 expect(guestError).toMatch(/could not trust this computer: nothing changed on either side/);
 expect(await readFile(computers).then(()=>true,()=>false)).toBe(false);
});
// Adapted to change 1: once the Computer trusts, the window's deadline cancels nothing; a save
// that was suspended ends by itself, with its real outcome (here, saved).
it("S6 the window's deadline does not cancel a suspended save; the save ends with its outcome",async()=>{
 const hostdir=await dir(),guest=await dir(),node=await relay(),computers=join(await dir(),"computers");
 const room=await makeRoom(hostdir,node.url);
 const {PAIRING_TTL}=await import("../../../services/relay/src/protocol");
 const deadline=new AbortController(), original=AbortSignal.timeout.bind(AbortSignal);
 const clock=vi.spyOn(AbortSignal,"timeout").mockImplementation(ms=>ms===PAIRING_TTL?deadline.signal:original(ms));
 let announce!:(s:string)=>void;const code=new Promise<string>(r=>announce=r);
 let release!:()=>void;
 const startedSaving=new Promise<void>(r=>faults.paused=r);faults.pause=new Promise<void>(r=>release=r);
 const host=offerPairing({room,identityDir:hostdir,ttl:2000,onCode:announce,confirm:async()=>true}).catch(()=>undefined);
 let ended=false;
 const client=acceptPairing({relay:node.url,code:await code,identityDir:guest,confirm:async()=>true,computers})
  .then(p=>p.file,()=>undefined).finally(()=>{ended=true;});
 try{
  await startedSaving;deadline.abort();await new Promise(r=>setTimeout(r,30));
  expect(ended).toBe(false);
  release();
  const file=await client;
  expect(file).toBe(computerFile(computers,(await loadIdentity(hostdir)).fingerprint));
 }finally {release();await Promise.all([host,client]);clock.mockRestore();}
});

// Adapted to change 1: the Computer's word is now «trusted» with its room and ticket in one line,
// and the window's is «kept». Losing either leaves the one half-state: the Computer trusts; the
// window saved (kept lost) or saved nothing and does not know (trusted lost).
it("P3 loss of the kept or trusted acknowledgement leaves the documented states",async()=>{
 const {TLSSocket}=await import("node:tls");
 for(const last of ["kept","trusted"]){
  const hostdir=await dir(),guest=await dir(),node=await relay(),room=await makeRoom(hostdir,node.url),computers=join(await dir(),"computers");
  let onCode!:(s:string)=>void;const code=new Promise<string>(r=>onCode=r);
  const previous=TLSSocket.prototype.write;
  let dropped=0;
  const patch=vi.spyOn(TLSSocket.prototype,"write").mockImplementation(function(this:InstanceType<typeof TLSSocket>,...args:any[]){
   if(typeof args[0]==="string"&&args[0].startsWith(`{"${last}":true`) && !dropped) {dropped++;this.end();return true;}
   return Reflect.apply(previous,this,args);
  } as any);
  try{
   const host=offerPairing({identityDir:hostdir,room,onCode,ttl:2000,confirm:async()=>true}).then(p=>p.kept,()=>"failed");
   const win=acceptPairing({identityDir:guest,code:await code,relay:node.url,confirm:async()=>true,computers}).then(()=>"saved",e=>String(e.message));
   const [h,w]=await Promise.all([host,win]);
   const saved=existsSync(computers)&&readdirSync(computers,{withFileTypes:true}).some(e=>e.isFile());
   expect(dropped).toBe(1);
   expect(h).toBeUndefined();
   expect(await readTrust(hostdir)).toHaveLength(1);
   if(last==="kept"){expect(w).toBe("saved");expect(saved).toBe(true);}
   else{expect(w).toMatch(/non si sa se il Computer si fida/);expect(saved).toBe(false);}
  }finally{patch.mockRestore();}
 }
});
// Adapted to change 1: a disk that loses the file after the save's rename succeeded is not seen
// by either end (a stated limit, characterised).
it("P4 both ends can finish after a successful save even if the filesystem independently loses it",async()=>{
 const node=await relay(),hostdir=await dir(),guest=await dir(),computers=join(await dir(),"computers"),room=await makeRoom(hostdir,node.url);
 const file=computerFile(computers,(await loadIdentity(hostdir)).fingerprint);
 faults.after=async to=>{if(to===file)await rm(file);};
 let onCode!:(s:string)=>void;const code=new Promise<string>(r=>onCode=r);
 const host=offerPairing({identityDir:hostdir,room,onCode,ttl:2000,confirm:async()=>true});
 const win=acceptPairing({identityDir:guest,code:await code,relay:node.url,confirm:async()=>true,computers});
 const [h]=await Promise.all([host,win]);expect(h.kept).toBe(true);expect(await readTrust(hostdir)).toHaveLength(1);
 expect(await readFile(file).then(()=>true,()=>false)).toBe(false);
});
it.each([[false,true],[true,false]])("P5 asymmetric consent %s / %s: certificates before confirmation, no name in the prompt or failure",async(hostYes,windowYes)=>{
 const {TLSSocket}=await import("node:tls");const node=await relay(),hostdir=await dir(),guest=await dir(),room=await makeRoom(hostdir,node.url);
 const certificates=vi.spyOn(TLSSocket.prototype,"getPeerX509Certificate"); const seen:number[]=[];
 let onCode!:(s:string)=>void;const code=new Promise<string>(r=>onCode=r);
 const prompt=(yes:boolean)=>async (...args:unknown[])=>{expect(args).toHaveLength(1);seen.push(certificates.mock.results.filter(r=>r.type==="return" && r.value?.publicKey).length);return yes;};
 try{
  const host=offerPairing({identityDir:hostdir,room,onCode,ttl:2000,name:"NameHostFixture",confirm:prompt(hostYes)}).catch(e=>String(e.message));
  const win=acceptPairing({identityDir:guest,code:await code,relay:node.url,name:"NameGuestFixture",confirm:prompt(windowYes),computers:await dir()}).catch(e=>String(e.message));
  for(const err of await Promise.all([host,win])){expect(typeof err).toBe("string");expect(err).toMatch(/not confirmed/);expect(err).not.toMatch(/Name(Host|Guest)Fixture/);}
  expect(seen).toHaveLength(2);expect(seen.every(n=>n>=1)).toBe(true);
 }finally{certificates.mockRestore();}
});

it("S7 the unlimited-state disclosure includes independently registered rooms that remain on disk for 90 days",async()=>{
 const node=await relay();
 for(const which of ["first computer","second computer"]){
   const roomDir=await dir();
   const agent=await hostRoom(roomDir,node.url,{admits:async()=>false,accept:s=>s.destroy()});
   try{await agent.ready;}finally{await agent.close();}
   await vi.waitFor(()=>expect(node.held().length,which).toBe(0));
 }
 const stores=Object.values(node.kept());
 expect(stores.length).toBe(2);
 for(const data of stores){expect(Object.keys(data).sort()).toEqual(["key","wake"]); expect(Number(data.wake)).toBeGreaterThan(Date.now()+89*86400000);}
 const docs=(await readFile(new URL("./fixtures/relay-capacity.txt",import.meta.url),"utf8")).replace(/\s+/g," ");
 // Adapted twice: the paragraph read without its line breaks, and (Astra's R7) the sentence on the
 // number of rooms itself, not any mention of a room.
 const at=docs.indexOf("Non limitati dal relay:");expect(at).toBe(0);
 const unlimited=docs.slice(at);
 expect(unlimited).toMatch(/quante stanze esistono in tutto/);
});

// Adapted to change 2: the sender's poll is gone, and the transport's back-pressure is the bound.
// A stand-in relay that does not read: the carrier's writes stop being taken (write() says false
// and no «drain» comes) until it reads; then everything arrives.
it("B5 the computer's outbound writer is held by the transport while the relay does not read",async()=>{
 let peer!:import("ws").WebSocket;let got=0;
 const relayed=await standIn(ws=>{peer=ws;ws.pause();ws.on("message",(d:Buffer)=>{got+=d.length;});});
 clean.push(()=>relayed.close());
 const stream=await openRelaySocket(relayed.url,{waitOpen:false});stream.on("error",()=>{});clean.push(()=>stream.destroy());
 // Written as a writer that honours back-pressure does: until a «drain» does not come.
 const piece=Buffer.alloc(256<<10);let written=0;
 for(;;){
  written+=piece.length;
  if(stream.write(piece))continue;
  const drained=await Promise.race([once(stream,"drain").then(()=>true),new Promise<boolean>(r=>setTimeout(()=>r(false),300))]);
  if(!drained||written>=256<<20)break;
 }
 // The transport stopped taking long before 256 MiB: what waits is the network's and the last write.
 expect(written).toBeLessThan(256<<20);
 expect(stream.writableLength).toBeGreaterThan(0);
 peer.resume();
 await vi.waitFor(()=>expect(got).toBe(written),{timeout:20_000});
});
// Adapted to change 2: the frame bound is the socket's own (maxPayload), on a real connection.
it("B7 the receiver enforces its frame limit even when nothing waits",async()=>{
 const relayed=await standIn(ws=>ws.once("message",()=>ws.send(Buffer.alloc(LIMITS.frame.value+1))));
 clean.push(()=>relayed.close());
 const stream=await openRelaySocket(relayed.url,{waitOpen:false});
 const failed=new Promise<Error>(r=>stream.on("error",r));
 stream.write(Buffer.from("go"));
 expect(String(await failed)).toMatch(/Max payload/i);
 expect(stream.readableLength).toBe(0);expect(stream.destroyed).toBe(true);
});

// Adapted to change 2: there is no queue budget left to fill. A paused reader takes legal frames
// up to its stream's mark and no more; the relay keeps the rest; resumed, it receives them all.
it("B8 a paused reader takes no more than its mark in legal frames, and gets every byte once it reads",async()=>{
 const frames=12;
 let sender!:import("ws").WebSocket;
 const relayed=await standIn(ws=>{sender=ws;ws.once("message",()=>{for(let i=0;i<frames;i++)ws.send(Buffer.alloc(LIMITS.frame.value,i));});});
 clean.push(()=>relayed.close());
 const stream=await openRelaySocket(relayed.url,{waitOpen:false});stream.on("error",()=>{});clean.push(()=>stream.destroy());
 stream.write(Buffer.from("go"));
 await new Promise(r=>setTimeout(r,300));
 expect(stream.destroyed).toBe(false);
 expect(stream.readableLength).toBeLessThanOrEqual(stream.readableHighWaterMark+2*LIMITS.frame.value);
 expect(sender.bufferedAmount).toBeGreaterThan(0);
 let got=0;stream.on("data",(c:Buffer)=>{got+=c.length;});
 await vi.waitFor(()=>expect(got).toBe(frames*LIMITS.frame.value),{timeout:10_000});
});
// Adapted: the reader reads on demand from a real stream, and an error stays final.
it("B9 the pairing line reader remains terminal after an I/O error",async()=>{
 const {PassThrough}=await import("node:stream");
 const {lines}=await import("./pairing");
 const socket=new PassThrough();
 const reader=lines(socket,(pending)=>pending);
 const failed=reader.next().catch((e:Error)=>e.message);
 socket.destroy(new Error("fixture I/O error"));
 expect(await failed).toMatch(/fixture I\/O error|went before/);
 await expect(reader.next()).rejects.toThrow(/fixture I\/O error|went before/);
 const again=new PassThrough();const second=lines(again,(p)=>p);
 again.emit("error",new Error("fixture I/O error"));
 again.write(JSON.stringify({ok:true})+"\n");
 await expect(second.next()).rejects.toThrow("fixture I/O error");
});
