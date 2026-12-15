/**
 * GPT-6.2 Astra's fourth reading of the relay at ffac1cbf (review-tests/fourth-minute.test.ts: C5), kept next to the
 * code. Adapted only in the length of the pause (five seconds): what it proves, nothing lost and
 * no new network event needed while the reader waits, does not depend on how long it waits.
 */
import {it,expect} from 'vitest';
import {setTimeout as delay} from 'node:timers/promises';
import {standIn} from './loopback-rig';
import {openRelaySocket} from './relay-socket';
it("C5 a reader paused (five seconds here, a minute in review-tests) resumes without loss or a new network event",async()=>{
 const chunk=Buffer.alloc(256*1024,17);
 const relay=await standIn(ws=>ws.once("message",()=>{for(let i=0;i<8;i++)ws.send(chunk);}));
 try{
   const stream=await openRelaySocket(relay.url,{waitOpen:false});
   try{
     stream.on("error",()=>{});stream.write(Buffer.from("start"));
     await delay(300);const held=stream.readableLength;
     expect(held).toBeGreaterThan(0);expect(held).toBeLessThan(8*chunk.length);
     // Adapted: five seconds in place of a minute, so the suite stays short; the minute is in review-tests.
     await delay(5000);expect(stream.readableLength).toBe(held);
     let read=0;const end=new Promise<void>(r=>stream.on("data",(p:Buffer)=>{read+=p.length;if(read>=8*chunk.length)r();}));
     await end;expect(read).toBe(8*chunk.length);
        }finally{stream.destroy();}
 }finally{await relay.close();}
},15000);
