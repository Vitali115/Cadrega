/**
 * GPT-6.2 Astra's fourth reading of the relay at ffac1cbf (review-tests/fourth-duplicate.test.ts: P7), kept next to the
 * code. As written.
 */
// Model duplicate delivery at the sender in one already-consented fixture session.
import {it,expect,vi} from "vitest";
import {TLSSocket} from "node:tls";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {makeRoom} from "./room-rig";
import {offerPairing,acceptPairing} from "./pairing";
import * as files from "./computer-file";
import {startNodeRelay} from "../../../services/relay/src/node";
it("P7 a duplicated final host confirmation in this session causes one save",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"fourth-repeat-"));
  const relay=await startNodeRelay({listen:"127.0.0.1:0"});
  const original=TLSSocket.prototype.write;
  let duplicated=0;
  const hook=vi.spyOn(TLSSocket.prototype,"write").mockImplementation(function(this:TLSSocket,...args:any[]){
    if(typeof args[0]==="string" && args[0].startsWith('{"trusted":true,')){
      duplicated++;Reflect.apply(original,this,args);
    }
    return Reflect.apply(original,this,args);
  });
  const save=vi.spyOn(files,"saveComputer");
  try{
    const hostdir=join(dir,"host");
    const room=await makeRoom(hostdir,relay.url);
    let announce!:(s:string)=>void;const code=new Promise<string>(r=>announce=r);
    const host=offerPairing({room,identityDir:hostdir,onCode:announce,ttl:3500,confirm:async()=>true});
    const guest=acceptPairing({code:await code,relay:relay.url,identityDir:join(dir,"guest"),computers:join(dir,"computers"),confirm:async()=>true});
    const [h,g]=await Promise.all([host,guest]);expect(h.kept).toBe(true);expect(duplicated).toBe(1);
    expect(save).toHaveBeenCalledTimes(1);expect((await files.readComputer(g.file)).pin).toBe(g.fingerprint);
  }finally{hook.mockRestore();save.mockRestore();await relay.close();await rm(dir,{recursive:true,force:true});}
});
