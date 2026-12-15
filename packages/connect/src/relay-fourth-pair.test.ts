/**
 * GPT-6.2 Astra's fourth reading of the relay at ffac1cbf (review-tests/fourth-pair.test.ts: P1–P5), kept next to the
 * code. As written but for P1, which gives the trust write its deadline as trust.ts now takes it,
 * a monotonic deadline made by `deadlineIn`, in place of an AbortSignal.
 */
import { it, expect, afterEach } from "vitest";
import { mkdtemp, rm, symlink, readFile, writeFile, mkdir, chmod, lstat, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { deadlineIn, readTrust, trustDevice, TRUST_FILE } from "./trust";
import { readComputer, saveComputer, computerFile } from "./computer-file";
import { readRoom, withRoom, removeRoom } from "./room";
import { makeRoom } from "./room-rig";
import { rotateRoom, forgetRoom } from "./relay-agent";
import { offerPairing, acceptPairing } from "./pairing";
import { startNodeRelay } from "../../../services/relay/src/node";
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); });
async function temp() { const dir = await mkdtemp(join(tmpdir(),"relay-fourth-")); cleanup.push(()=>rm(dir,{recursive:true,force:true})); return dir; }
// Publication locks are siblings of the Computers folder. Keep both in a private parent.
const computersFolder = async () => mkdtemp(join(await temp(), "computers-"));
const pin = Buffer.alloc(32,1).toString("base64url");
const config = {pin, name:"Casa", identity:"/fixture/key",remote:{host:"127.0.0.1",port:3300}};
it("P1 a transaction acquiring the lock after its deadline does not add trust",async()=>{
  const dir=await temp(), old=Buffer.alloc(32,2).toString("base64url");
  await trustDevice(dir,old,"previous");
  const worker = new Worker(`
    const {parentPort,workerData}=require("node:worker_threads");
    const db=new (require("node:sqlite").DatabaseSync)(workerData);
    db.exec("BEGIN IMMEDIATE");parentPort.postMessage("locked");
    setTimeout(()=>{ db.exec("ROLLBACK");db.close(); },450);
  `,{eval:true,workerData:join(dir,TRUST_FILE)});
  const exit=once(worker,"exit");
  try {
    await once(worker,"message");
    // Adapted: the deadline is one of the monotonic clock, made only by deadlineIn (trust.ts), not a signal.
    const before=Date.now(), until=deadlineIn(100);
    const outcome=await trustDevice(dir,pin,"new",{until}).then(()=>"added",()=>"refused");
    await exit;
    expect(Date.now()-before).toBeGreaterThanOrEqual(100);
    expect({outcome,present:(await readTrust(dir)).some(d=>d.fingerprint===pin)}).toEqual({outcome:"refused",present:false});
  } finally { await worker.terminate(); }
});

for(const change of ["rotate","forget","alias"] as const) {
  it("P2-"+change+" a reported successful pairing leaves a usable file for the current room",async()=>{
    const root=await temp(), identityDir=join(root,"host");
    const node=await startNodeRelay({listen:"127.0.0.1:0"});cleanup.push(()=>node.close());
    const room=await makeRoom(identityDir,node.url);
    if(change==="alias"){
      const {loadIdentity}=await import("./identity");
      const prior=await saveComputer(join(root,"computers"),{...config,pin:(await loadIdentity(identityDir)).fingerprint});
      expect((await readComputer(prior)).name).toBe("Casa");
    }
    let announce!: (s:string)=>void;
    const code = new Promise<string>(r=>announce=r);
    const host=offerPairing({room,identityDir,onCode:announce,ttl:4000,confirm:async()=>true});
    const guest=acceptPairing({relay:node.url,code:await code,identityDir:join(root,"guest"),computers:join(root,"computers"),
      as:change==="alias"?" ".repeat(3):"Casa",
      confirm:async()=>{
        if(change==="rotate") await withRoom(identityDir,t=>rotateRoom(t));
        if(change==="forget") await withRoom(identityDir,async t=>{await forgetRoom(t);await removeRoom(t);});
        return true;
      }});
    const [h,g]=await Promise.allSettled([host,guest]);
    if(h.status!=="fulfilled" || !h.value.kept || g.status!=="fulfilled"){
      const errors=[h,g].map(x=>x.status==="rejected"?String(x.reason):"").join(" ");
      expect(errors).toMatch(change==="alias"?/name|nome|alias/i:/room|stanza|abbinamento|pair/i);
      return;
    }
    const saved=await readComputer(g.value.file);
    expect(saved.relay?.room).toBe((await readRoom(identityDir))?.room);
  });
}
it("P3 simultaneous saves for the same pin publish one complete record; destination link is replaced",async()=>{
  const dir=await computersFolder(), dest=computerFile(dir,pin), target=join(dir,"old");
  await writeFile(target,"untouched");await symlink(target,dest);
  const other={...config,name:"Studio",identity:"/fixture/other"};
  await Promise.all([saveComputer(dir,config),saveComputer(dir,other)]);
  expect([config,other]).toContainEqual(await readComputer(dest));
  expect(await readFile(target,"utf8")).toBe("untouched");
  expect((await lstat(dest)).isSymbolicLink()).toBe(false);
  await chmod(dest,0o400);expect((await readComputer(dest)).pin).toBe(pin);
});
it("P4 pin and name must agree; staging link and destination directory cannot be written through",async()=>{
  const dir=await computersFolder(), other=await computersFolder();
  const file=await saveComputer(dir,config);
  const imp=computerFile(dir,Buffer.alloc(32,9).toString("base64url"));
  await writeFile(imp,await readFile(file),{mode:0o600});
  await expect(readComputer(imp)).rejects.toThrow(/named after/);
  await rm(file);await mkdir(file);await expect(saveComputer(dir,config)).rejects.toThrow();
  await symlink(other,join(other,".staging"));await expect(saveComputer(other,config)).rejects.toThrow(/private folder/);
  expect(await readdir(other)).toEqual([".staging"]);
});
it("P5 simultaneous complete pairings with the same Computer both publish the same real pin",async()=>{
  const root=await temp(), hostDir=join(root,"host"),guestDir=join(root,"guest"),computers=join(root,"computers");
  const node=await startNodeRelay({listen:"127.0.0.1:0"});cleanup.push(()=>node.close());
  const room=await makeRoom(hostDir,node.url);
  const {loadIdentity}=await import("./identity");
  const hostId=await loadIdentity(hostDir);await loadIdentity(guestDir);
  async function pair(as:string) {
    let announce!:(s:string)=>void;const code=new Promise<string>(r=>announce=r);
    const host=offerPairing({room,identityDir:hostDir,ttl:4000,onCode:announce,confirm:async()=>true});
    const guest=acceptPairing({code:await code,identityDir:guestDir,computers,relay:node.url,as,confirm:async()=>true});
    return Promise.all([host,guest]);
  }
  const pairs=await Promise.all([pair("Casa"),pair("Studio")]);
  for(const [h,g] of pairs){expect(h.kept).toBe(true);expect(g.file).toBe(computerFile(computers,hostId.fingerprint));}
  expect(await readTrust(hostDir)).toHaveLength(1);
  const record=await readComputer(pairs[0][1].file);expect(record.pin).toBe(hostId.fingerprint);
  expect(["Casa","Studio"]).toContain(record.name);expect(record.relay?.room).toBe(room.room);
});
