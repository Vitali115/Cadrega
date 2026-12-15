// Astra's seventh reading of 68fcf514 (review-tests/seventh-card.test.ts), as written but its import
// path: the fork's recovery card shows what the operation's current state says (X6).
import {it, expect, vi} from "vitest";
import React from "react";
import {named} from "./review-source";
function nodes(e:any):any[] {if(!e || typeof e!=="object") return [];if(Array.isArray(e)) return e.flatMap(nodes);return [e,...nodes(e.props.children)];}
it.each(["ready","failed"])("X6 the recovery card replaces a transient refusal when background reports %s",async phase=>{
  vi.useFakeTimers();
  let index=0;const slots:any[]=[],effects:(()=>void)[]=[],cleanup:(()=>void)[]=[];
  const useState=(initial:any)=>{const i=index++; if(!(i in slots))slots[i]=typeof initial==="function"?initial():initial;return [slots[i],(v:any)=>{slots[i]=v;}];};
  const useEffect=(fn:any)=>{const i=index++;if(i in slots)return;slots[i]=true;effects.push(()=>cleanup.push(fn()));};
  const render=named("apps/renderer/src/WorkspaceDiffCard.tsx","ForkRecovery",{React,useState,useEffect,useRef:(v:any)=>useState({current:v})[0],FORK_STALLED_MS:30000,forkStep:{workspace_ready:"preparing",failed:"failed"},aboutSeconds:()=>""});
  const error="This copy is being prepared by Orchestra: try again in a moment";
  let op:any={id:"req",mode:"current",conversation:{id:"copy"},sourceConversationId:"source",sourceTurnId:"t",phase:"workspace_ready",updatedAt:Date.now()-31000};
  const client={request:vi.fn(async (cmd:any)=>{if(cmd.method==="fork.get")return op;throw Error(error);})};
  const draw=()=>{index=0;const tree=render({client,operationId:"req",onReady:vi.fn()});for(const effect of effects.splice(0))effect();return tree;};
  try {
    draw();await Promise.resolve();await Promise.resolve();
    const button=nodes(draw()).find(e=>e.type==="button");
    await button.props.onClick();
    expect(JSON.stringify(draw())).toContain(error);
    op={...op,phase,error:phase==="failed"?"the actual terminal failure":undefined,updatedAt:Date.now()};
    await vi.advanceTimersByTimeAsync(1000);
    const tree=draw();
    if(phase==="ready") expect(tree).toBeNull();
    else expect(JSON.stringify(tree)).toContain("the actual terminal failure");
  } finally { for(const fn of cleanup)fn?.();vi.useRealTimers(); }
});

// Astra's eighth reading of 83256c70 (review-tests/eighth-card.test.ts): as written, on this branch only
// (her proof also drew b6209d67's card, which said why too), less one unused constant.
it("Y4 the card reports a failed poll after first showing progress",async()=>{
  vi.useFakeTimers();
  let index=0;const slots:any[]=[],effects:(()=>void)[]=[],cleanup:(()=>void)[]=[];
  const useState=(initial:any)=>{const i=index++; if(!(i in slots))slots[i]=typeof initial==="function"?initial():initial;return [slots[i],(v:any)=>{slots[i]=v;}];};
  const useEffect=(fn:any)=>{const i=index++;if(i in slots)return;slots[i]=true;effects.push(()=>cleanup.push(fn()));};
  const render=named("apps/renderer/src/WorkspaceDiffCard.tsx","ForkRecovery",{React,useState,useEffect,useRef:(v:any)=>useState({current:v})[0],FORK_STALLED_MS:30000,forkStep:{workspace_ready:"preparing",failed:"failed"},aboutSeconds:()=>""});
  let op:any={id:"req",mode:"current",conversation:{id:"copy"},sourceConversationId:"source",sourceTurnId:"t",phase:"workspace_ready",updatedAt:Date.now()-1000};
  const client={request:vi.fn().mockResolvedValueOnce(op).mockRejectedValueOnce(Error("diagnostic read interruption"))};
  const draw=()=>{index=0;const tree=render({client,operationId:"req",onReady:vi.fn()});for(const effect of effects.splice(0))effect();return tree;};
  try {
    draw();await Promise.resolve();await Promise.resolve();
    expect(JSON.stringify(draw())).toContain("preparing");
    await vi.advanceTimersByTimeAsync(35000);
    expect(client.request).toHaveBeenCalledTimes(2);
    const card=draw();
    expect(nodes(card).some(el=>el.type==="button")).toBe(false);
    expect(JSON.stringify(card)).toContain("diagnostic read interruption");
  } finally { for(const fn of cleanup)fn?.();vi.useRealTimers(); }
});
