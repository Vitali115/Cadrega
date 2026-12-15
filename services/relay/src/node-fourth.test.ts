/**
 * GPT-6.2 Astra's fourth reading of the relay at ffac1cbf (review-tests/fourth-node.test.ts: N1–N3), kept next to the
 * code. As written (the `ws` package imported by name: from this folder it is the relay's own).
 */
// Event-level tests of the Node adapter. Both the HTTP server and all transports are inert doubles.
import {expect,it,vi,afterEach} from "vitest";
import {EventEmitter} from "node:events";
import {WebSocketServer} from "ws";
import {startNodeRelay} from "./node";
import {LIMITS} from "./protocol";
const fake=vi.hoisted(()=>({ make:vi.fn(),message:vi.fn(), upgrade:vi.fn() }));
vi.mock("node:http",async orig=>({...await orig<typeof import("node:http")>(),createServer:(...args:unknown[])=>fake.make(...args)}));
vi.mock("./hub",async orig=>{
  const hub=await orig<typeof import("./hub")>();
  return {...hub,message:(...a:unknown[])=>fake.message(...a),upgrade:async(...a:Parameters<typeof hub.upgrade>)=>{await fake.upgrade();return hub.upgrade(...a);}};
});
const tick=()=>new Promise<void>(r=>setImmediate(r));
const cleanup:(()=>unknown)[]=[];
afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();vi.restoreAllMocks();});
async function rig() {
  fake.message.mockReset();fake.upgrade.mockReset();
  const server=Object.assign(new EventEmitter(),{listen:(_p:number,_h:string,r:()=>void)=>r(),address:()=>({port:1}),close:(r:()=>void)=>r()});
  fake.make.mockReturnValue(server);
  const node=await startNodeRelay({listen:"127.0.0.1:0"});cleanup.push(()=>node.close());
  function socket(){return Object.assign(new EventEmitter(),{pause:vi.fn(),resume:vi.fn(),close:vi.fn(),terminate:vi.fn(),end:vi.fn(),destroy:vi.fn(),send:vi.fn(),readyState:1,OPEN:1,bufferedAmount:0});}
  function arrive(){const s=socket();server.emit("upgrade",{method:"GET",url:"/v1/rooms/"+ "a".repeat(43)+"/host"},s,Buffer.alloc(0));return s;}
  return {arrive,socket};
}
it("N1 a cancelled upgrade leaves the next admission able to run",async()=>{
  const {arrive,socket}=await rig();
  // A disappearing connection: ws returns without invoking its success callback.
  const tryUpgrade=vi.spyOn(WebSocketServer.prototype,"handleUpgrade").mockImplementationOnce((_r,s)=>{s.emit("close");})
    .mockImplementation((_r,_s,_h,success)=>success(socket() as any,_r));
  arrive();await tick();arrive();await tick();expect(tryUpgrade).toHaveBeenCalledTimes(2);
});
it("N2 exact pending admission limit and one past; capacity recovers",async()=>{
  const {arrive,socket}=await rig();
  let resume!:()=>void;
  fake.upgrade.mockImplementationOnce(()=>new Promise<void>(r=>resume=r));
  vi.spyOn(WebSocketServer.prototype,"handleUpgrade").mockImplementation((r,_s,_h,success)=>success(socket() as any,r));
  const slots=Array.from({length:LIMITS.waiting.value},arrive);const extra=arrive();
  expect(slots.every(s=>!s.end.mock.calls.length)).toBe(true);expect(extra.end.mock.calls[0][0]).toContain("503");
  await tick();resume();await tick();expect(fake.upgrade).toHaveBeenCalledTimes(slots.length);
  arrive();await tick();expect(fake.upgrade).toHaveBeenCalledTimes(slots.length+1);
});
it("N3 frames in hand at the byte threshold and one past; accounting released even on failure",async()=>{
  const {arrive,socket}=await rig(), ws=socket();
  vi.spyOn(WebSocketServer.prototype,"handleUpgrade").mockImplementation((r,_s,_h,success)=>success(ws as any,r));
  arrive();await tick();
  let reject!:(e:Error)=>void;
  fake.message.mockImplementationOnce(()=>new Promise((_,j)=>reject=j));
  const part=Buffer.alloc(LIMITS.frame.value);
  for(let n=0;n<LIMITS.queue.value;n+=part.length)ws.emit("message",part,true);
  expect(ws.close).not.toHaveBeenCalled();ws.emit("message",Buffer.alloc(0),true);expect(ws.close).toHaveBeenCalledOnce();
  await tick();reject(new Error("fixture"));await tick();
  expect(ws.terminate).toHaveBeenCalled();expect(ws.resume).toHaveBeenCalledOnce();
  expect(fake.message).toHaveBeenCalledTimes(LIMITS.queue.value/part.length);
});
