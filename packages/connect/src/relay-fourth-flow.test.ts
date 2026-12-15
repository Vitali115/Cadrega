/**
 * GPT-6.2 Astra's fourth reading of the relay at ffac1cbf (review-tests/fourth-flow.test.ts: A4, A5, C1–C4, M1), kept next to the
 * code. As written (unused imports dropped, as tsc asks).
 */
import { afterEach, expect, it, vi } from "vitest";
import { once } from "node:events";
import { Writable } from "node:stream";
import { connect, createServer, constants } from "node:http2";
import { standIn } from "./loopback-rig";
import { openRelaySocket } from "./relay-socket";
import { readPiece } from "./read";
import { receiveBody, sendsEnd } from "./mux";
import { LIMITS } from "../../../services/relay/src/protocol";
import { settle, upgrade, type Place, type Peer } from "../../../services/relay/src/hub";
const clean: (()=>unknown)[]=[];
afterEach(async()=>{ for(const f of clean.splice(0).reverse()) await f(); });
it("A4 a deadline reached during settle is either acted on or left armed",async()=>{
  let now=999, next:number|undefined=1000;
  const p:Peer={attachment:{id:"one",role:"pair-host",until:1000},send(){},close:vi.fn(),setAttachment(a){Object.assign(this.attachment,a)}};
  const place:Place={now:()=>now, peers:()=>[p],get:async()=>{now=1000; return undefined;},put:async()=>{},forget:async()=>{},alarm:async at=>{next=at;}};
  await settle(place);
  expect(p.attachment.gone===true || next===1000).toBe(true);
});
it("A5 the stated cap counts sockets still open while their close is pending",async()=>{
  const peers:Peer[]=Array.from({length:LIMITS.sockets.value},(_,i)=>({
    attachment:{id:String(i),role:"accept",conn:String(i),...(i===0?{gone:true}:{})},
    send(){},close(){},setAttachment(){}
  }));
  const place:Place={now:()=>10, peers:(tag)=>peers.filter(p=>!tag||p.attachment.role===tag),get:async()=>undefined,put:async()=>{},forget:async()=>{},alarm:async()=>{}};
  const result=await upgrade(place,{route:"room.connect",path:"/",socket:true,place:{kind:"room",id:"room"}});
  expect("status" in result && result.status).toBe(503);
});
it("C1 open plus first bytes together and two sequential readers preserve each byte",async()=>{
  const relay=await standIn(ws=>{
    // cork joins the WebSocket frames in the same local TCP write
    const tcp=(ws as any)._socket;
    tcp.cork();ws.send('{"t":"open"}');ws.send(Buffer.from("a\r"));ws.send(Buffer.from("\nbb\r\ntail"));tcp.uncork();
  });clean.push(()=>relay.close());
  const stream=await openRelaySocket(relay.url,{waitOpen:true,timeout:1000});clean.push(()=>stream.destroy());
  for(const word of ["a","bb"]) expect((await readPiece(stream,"head",{delimiter:"\r\n",timeout:1000})).toString()).toBe(word);
  expect(stream.read()?.toString()).toBe("tail");
});
it("C2 a fragmented binary message is checked against the whole-message limit",async()=>{
  const relay=await standIn(ws=>ws.once("message",()=>{ws.send(Buffer.alloc(LIMITS.frame.value),{fin:false});ws.send(Buffer.alloc(1),{fin:true});}));
  clean.push(()=>relay.close());
  const stream=await openRelaySocket(relay.url,{waitOpen:false});clean.push(()=>stream.destroy());
  let bytes=0;stream.on("data",b=>{bytes+=b.length;});
  const error=once(stream,"error");stream.write(Buffer.from("go"));expect(String((await error)[0])).toMatch(/Max payload/);expect(bytes).toBe(0);
});
it("C3 a benign large write is split and exactly reassembled",async()=>{
  const bytes=Buffer.alloc(750000,17), chunks:Buffer[]=[];
  let done!:()=>void; const got=new Promise<void>(r=>done=r);
  const relay=await standIn(ws=>ws.on("message",(chunk)=>{chunks.push(Buffer.from(chunk as Buffer));if(Buffer.concat(chunks).length===bytes.length)done();}));
  clean.push(()=>relay.close());const stream=await openRelaySocket(relay.url,{waitOpen:false});clean.push(()=>stream.destroy());
  await new Promise<void>((r,j)=>stream.write(bytes,e=>e?j(e):r()));await got;expect(chunks.length).toBeGreaterThan(1);expect(Buffer.compare(Buffer.concat(chunks),bytes)).toBe(0);
});
for(const mode of ["reset","complete"] as const) it("M1-"+mode+" a slow destination only finishes on a whole response",async()=>{
  const server=createServer();
  server.on("stream",s=>{
    s.on("error",()=>{});s.respond({":status":200},{waitForTrailers:true});sendsEnd(s);
    const bytes=Buffer.alloc(96*1024,1);
    s.write(bytes,()=>mode==="reset"?s.close(constants.NGHTTP2_CANCEL):s.end());
  });
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const client=connect("http://127.0.0.1:"+(server.address() as any).port);
  clean.push(async()=>{client.destroy();await new Promise<void>(r=>server.close(()=>r()));});
  const s=client.request({":path":"/"},{endStream:true});s.on("error",()=>{});
  const body=receiveBody(s);let count=0,cut=false;
  const sink=new Writable({highWaterMark:4,write(b,_,done){count+=b.length;setTimeout(done,3);}});
  const closed=new Promise<void>(r=>s.once("close",r));
  s.once("response",()=>body.pipe(sink,()=>{cut=true;}));await closed;
  expect({ended:sink.writableEnded,cut}).toEqual({ended:mode==="complete",cut:mode==="reset"});
  if(mode==="complete")expect(count).toBe(96*1024);
});
it("C4 close between slices reports a failed write and delivers no complete write of that size",async()=>{
  const {default:WebSocket}=await import("ws");
  const relay=await standIn(()=>{});clean.push(()=>relay.close());
  const stream=await openRelaySocket(relay.url,{waitOpen:false});stream.on("error",()=>{});clean.push(()=>stream.destroy());
  const send=WebSocket.prototype.send;let calls=0;
  const hook=vi.spyOn(WebSocket.prototype,"send").mockImplementation(function(this:InstanceType<typeof WebSocket>,...args:any[]){
    const value=Reflect.apply(send,this,args);if(++calls===1)this.close();return value;
  });
  try{
    const result=await new Promise<Error|null|undefined>(r=>stream.write(Buffer.alloc(750000),r));
    expect(result).toBeInstanceOf(Error);
  }finally{hook.mockRestore();}
});
