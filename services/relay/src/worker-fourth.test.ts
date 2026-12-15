/**
 * GPT-6.2 Astra's fourth reading of the relay at ffac1cbf (review-tests/fourth-worker.test.ts: W1), kept next to the
 * code. As written but for the storage's `deleteAll`, added to its stand-in storage: a place left
 * with nothing is now forgotten whole (the Cloudflare object of the fourth reading), and the last
 * step checks it was.
 */
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect,it,vi} from 'vitest';
it("W1 a fresh object reuses the real stored alarm, re-arms a missing one, and closes an expired socket", async()=>{
  const source=readFileSync(new URL("../deploy/worker.js",import.meta.url),"utf8")
    .replace('import { DurableObject } from "cloudflare:workers";',"class DurableObject {constructor(ctx){this.ctx=ctx}}")
    .replace(/export \{\s*Place,\s*PushGateway,\s*worker_default as default\s*\};/,"globalThis.Place=Place;");
  let now=900,alarm:number|null=1000;
  const state={URL, Date:class extends Date{static now(){return now}},TextEncoder,WebSocketRequestResponsePair:class{},Place:undefined as any};
  runInNewContext(source,state);
  let attachment:any={id:"w",role:"pair-host",until:1000};
  const ws={deserializeAttachment:()=>({...attachment}),serializeAttachment:(a:any)=>{attachment=a},close:vi.fn()};
  const ctx={setWebSocketAutoResponse(){},getWebSockets:()=>[ws],storage:{
    get:async()=>undefined,getAlarm:async()=>alarm,
    setAlarm:vi.fn(async (at:number)=>{alarm=at}),deleteAlarm:vi.fn(async()=>{alarm=null}),
    // Added (fourth reading's Cloudflare object): a place left with nothing is forgotten whole.
    deleteAll:vi.fn(async()=>{alarm=null})
  }};
  await new state.Place(ctx,{}).alarm();expect(ctx.storage.setAlarm).not.toHaveBeenCalled();
  alarm=null;await new state.Place(ctx,{}).alarm();expect(alarm).toBe(1000);
  alarm=null;now=1000;await new state.Place(ctx,{}).alarm();expect(attachment.gone).toBe(true);expect(ws.close).toHaveBeenCalledOnce();expect(alarm).toBe(null);
  expect(ctx.storage.deleteAll).toHaveBeenCalledOnce();
});
