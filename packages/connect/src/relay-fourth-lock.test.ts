/**
 * GPT-6.2 Astra's fourth reading of the relay at ffac1cbf (review-tests/fourth-lock.test.ts: L6), kept next to the
 * code. As written.
 */
import {it,expect,vi} from "vitest";
import {EventEmitter} from "node:events";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {hostRoom} from "./room-rig";
import {withRoom,RoomInUse} from "./room";
const mock=vi.hoisted(()=>({socket:vi.fn()}));
vi.mock("./relay-socket",async original=>({...await original<typeof import("./relay-socket")>(),relayWebSocket:mock.socket}));
it("L6 a transport error during shutdown does not release the lock before close",async()=>{
  const directory=await mkdtemp(join(tmpdir(),"fourth-lock-"));
  let initiated!:()=>void;
  const stopStarted=new Promise<void>(r=>initiated=r);
  const socket=Object.assign(new EventEmitter(),{OPEN:1,readyState:1,send(){},terminate(){},close(){initiated();}});
  mock.socket.mockImplementation(()=>{setImmediate(()=>socket.emit("message",Buffer.from('{"t":"ready"}'),false));return socket;});
  const host=await hostRoom(directory,"ws://127.0.0.1:1",{accept:s=>s.destroy(),admits:async()=>true});
  try{
    await host.ready;
    const stopped=host.close();await stopStarted;
    socket.emit("error",new Error("transport closing, close event still pending"));
    await new Promise<void>(r=>setImmediate(r));
    const outcome=await withRoom(directory,async()=>"acquired").catch(e=>e instanceof RoomInUse?"busy":String(e));
    socket.emit("close",1000,Buffer.alloc(0));await stopped;expect(outcome).toBe("busy");
  }finally{socket.emit("close",1000,Buffer.alloc(0));await host.close();await rm(directory,{recursive:true,force:true});}
});
