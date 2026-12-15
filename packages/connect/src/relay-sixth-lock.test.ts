// Astra's sixth reading of 534f43a6 (review-tests/sixth-lock.test.ts), copied as she wrote it,
// the import paths only changed (and two imports made static for tsc). S1 (room file changes and the pairing's read exclude a second
// writer, first use included), S2 (a disk error after the relay forgot the room is reported and a
// retry works), S5 (a live offer that gets the writer lock too late writes nothing) passed on
// 534f43a6; S3 (deadlineIn(Infinity)) and S4 (the deadline crossed during the synchronous room read)
// failed there and pass with the factory's refusal and the second comparison in trustDevice (S3
// adapted: see there).
import {it,expect,vi,afterEach} from "vitest";
import {mkdtemp,rm,access} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {DatabaseSync} from "node:sqlite";
import {once} from "node:events";
import {readRoomNow,roomAt,withRoom,removeRoom,ROOM_FILE,readRoom} from "./room";
import {TRUST_FILE,trustDevice,deadlineIn,readTrust,trustRevision} from "./trust";
import {rotateRoom,forgetRoom} from "./relay-agent";
import {startNodeRelay} from "../../../services/relay/src/node";
const io=vi.hoisted(()=>({read:undefined as undefined|((p:unknown)=>void),rename:undefined as undefined|((p:unknown)=>void),remove:undefined as undefined|((p:unknown)=>void)}));
vi.mock("node:fs",async orig=>{
 const real=await orig<typeof import("node:fs")>();
 return {...real,
  readFileSync:(...a:any[])=>{io.read?.(a[0]);return Reflect.apply(real.readFileSync,real,a);},
  renameSync:(...a:any[])=>{io.rename?.(a[1]);return Reflect.apply(real.renameSync,real,a);},
  rmSync:(...a:any[])=>{io.remove?.(a[0]);return Reflect.apply(real.rmSync,real,a);}
 };
});
const cleanup:(()=>Promise<unknown>)[]=[];
afterEach(async()=>{io.read=io.rename=io.remove=undefined;for(const fn of cleanup.splice(0).reverse())await fn();});
async function temp(){const dir=await mkdtemp(join(tmpdir(),"relay-sixth-"));cleanup.push(()=>rm(dir,{force:true,recursive:true}));return dir;}
const pin=Buffer.alloc(32,1).toString("base64url");
it("S1 every room file change and the pairing read exclude a second writer, including first use",async()=>{
 const dir=await temp(),path=join(dir,ROOM_FILE),seen:string[]=[];
 await expect(access(join(dir,TRUST_FILE))).rejects.toThrow();
 function observer(which:string){return (p:unknown)=>{
   if(p!==path)return;
   const contender=new DatabaseSync(join(dir,TRUST_FILE));
   try{contender.exec("PRAGMA busy_timeout=0");expect(()=>contender.exec("BEGIN IMMEDIATE")).toThrow(/locked|busy/i);seen.push(which);}finally{contender.close();}
 };}
 io.rename=observer("replace");
 await withRoom(dir,t=>roomAt(t,"ws://127.0.0.1:1"));
 expect(await readTrust(dir)).toHaveLength(0);
 io.read=observer("read");
 const got=await trustDevice(dir,pin,"Window",{until:deadlineIn(2000),alongside:()=>readRoomNow(dir)});
 io.read=undefined;
 expect(got?.room).toBe((await readRoom(dir))?.room);
 expect(await readTrust(dir)).toHaveLength(1);
 await withRoom(dir,t=>roomAt(t,undefined,{fresh:true}));
 io.remove=observer("remove");await withRoom(dir,t=>removeRoom(t));
 expect(seen).toEqual(["replace","read","replace","remove"]);
});
for(const action of ["rotate","forget"] as const)it("S2 "+action+" reports a local file error after relay forget and permits a retry",async()=>{
 const dir=await temp(),r=await startNodeRelay({listen:"127.0.0.1:0"});cleanup.push(()=>r.close());
 const original=await withRoom(dir,t=>roomAt(t,r.url));
 await trustDevice(dir,pin,"Window");const rev=await trustRevision(dir);
 const fail=(p:unknown)=>{if(p===join(dir,ROOM_FILE))throw Error("test disk error");};
 if(action==="rotate")io.rename=fail;else io.remove=fail;
 const operation=()=>withRoom(dir,async t=>{if(action==="rotate")await rotateRoom(t);else{await forgetRoom(t);await removeRoom(t);}});
 await expect(operation()).rejects.toThrow("test disk error");
 expect((await readRoom(dir))?.room).toBe(original.room);expect(await trustRevision(dir)).toBe(rev);
 io.rename=io.remove=undefined;await operation();
 expect((await readRoom(dir))?.room).not.toBe(original.room);
});
it("S3 a non-finite lifetime should not issue an unlimited trust deadline",async()=>{
 const dir=await temp();
 // Adapted: the factory now refuses the duration by throwing, so the call is wrapped for the throw
 // to be a rejection; and the list is checked to be empty.
 await expect((async()=>trustDevice(dir,pin,"Window",{until:deadlineIn(Infinity)}))()).rejects.toThrow();
 expect(await readTrust(dir)).toHaveLength(0);
});
it("S4 a deadline crossed during the real synchronous room read is checked before inserting the key",async()=>{
 const dir=await temp();
 await withRoom(dir,t=>roomAt(t,"ws://127.0.0.1:1"));
 const deadline=deadlineIn(150);let read=false;
 io.read=(p)=>{if(p===join(dir,ROOM_FILE)){read=true;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,180);}};
 const written=await trustDevice(dir,pin,"Window",{until:deadline,alongside:()=>readRoomNow(dir)}).then(()=>true,()=>false);
 expect(read).toBe(true);expect(performance.now()).toBeGreaterThan(deadline.at);
 expect({written,present:(await readTrust(dir)).length}).toEqual({written:false,present:0});
});
it("S5 a live pair-offer that gets the writer lock too late refuses and saves no trust",async()=>{
 const {Worker}=await import("node:worker_threads");
 const {offerPairing,acceptPairing}=await import("./pairing");
 const {loadIdentity}=await import("./identity");
 const root=await temp(),host=join(root,"h"),guest=join(root,"w"),dest=join(root,"files");
 const relay=await startNodeRelay({listen:"127.0.0.1:0"});cleanup.push(()=>relay.close());
 const room=await withRoom(host,t=>roomAt(t,relay.url));await loadIdentity(host);await loadIdentity(guest);
 let announce!:(s:string)=>void;const code=new Promise<string>(r=>announce=r);
 let worker:InstanceType<typeof Worker>|undefined, exit:Promise<unknown>|undefined;
 const h=offerPairing({identityDir:host,room,ttl:450,onCode:announce,confirm:async()=>true});
 try{
   const w=acceptPairing({identityDir:guest,code:await code,relay:relay.url,computers:dest,confirm:async()=>{
     worker=new Worker(`const {workerData,parentPort}=require("node:worker_threads"),db=new(require("node:sqlite").DatabaseSync)(workerData);
       db.exec("BEGIN IMMEDIATE");parentPort.postMessage("held");setTimeout(()=>{db.exec("COMMIT");db.close()},650)`,{eval:true,workerData:join(host,TRUST_FILE)});
     exit=once(worker,"exit");await once(worker,"message");return true;
   }});
   const [a,b]=await Promise.allSettled([h,w]);expect(a.status).toBe("rejected");expect(b.status).toBe("rejected");
   expect(a.status==="rejected"&&String(a.reason)).toMatch(/too long/i);
   expect(await readTrust(host)).toHaveLength(0);await expect(access(dest)).rejects.toThrow();
 }finally{if(worker)await worker.terminate();if(exit)await exit;}
});
