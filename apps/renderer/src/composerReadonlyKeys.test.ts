// Sol's check of 6cb09c1f (review-tests-sol/readonly-key-review.test.ts), copied next to the code.
// ADAPTED: in «Escape during a queued edit save…» the draft right after Escape is expected
// unchanged («sent», the edit being saved): Escape during busy does nothing now (it ended the edit,
// which put «older draft» back at once and let the save's end take it away).
import {it,expect} from "vitest";
import {readFileSync} from "node:fs";
import ts from "typescript";
import {followUp} from "./attempt";
const source=readFileSync("apps/renderer/src/Composer.tsx","utf8");
function real(ctx:any, start:string,end:string,name:string){
 const text=source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
 const js=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 return new Function("ctx",`with(ctx){${js}; return ${name};}`)(ctx);
}
function deferred(){let resolve!:(v?:any)=>void,reject!:(e:any)=>void;const promise=new Promise<any>((a,b)=>{resolve=a;reject=b});return{promise,resolve,reject};}
async function turns(){for(let i=0;i<20;i++)await Promise.resolve();}
function fixture(mode="normal"){
 const wait=deferred(), calls:any[]=[], errors:any[]=[], drafts=new Map<string,any>();
 const initial={text:"sent",files:[],chats:[],selection:{provider:"codex"},permissions:{}};
 const c:any={sending:{current:false},sendHeld:()=>false,sendToOther:async()=>false,servesOtherComputer:()=>false,otherPage:null,launcherUndelivered:()=>undefined,otherComputer:()=>"",inOtherWindow:()=>false,latest:{current:initial},configuring:{current:null},conversation:mode==="new"?undefined:{id:"chat"},inCall:false,call:{},voice:{busy:false},editing:mode==="edit"?{id:"queued"}:null,busy:false,loading:false,hasContent:true,cwd:"/synthetic",imagine:null,running:mode==="queue",reply:null,simple:false,edit:null,key:"draft",drafts,
  inChatQuestions:false,dispatch:{current:null},followUp,isNoProject:()=>false,messageSelection:()=>({}),crypto:{randomUUID:()=>"synthetic-id"},botReply:()=>({set(){}}),
  beforeEdit:{current:{text:"older draft",files:[],chats:[]}},beforeEditCleared:{current:0},toOther:false,setEditing(){},setBusy(x:boolean){c.busy=x;},
  update(change:any){c.latest.current={...c.latest.current,...change};drafts.set(c.key,c.latest.current);},
  client:{error:{set:(x:any)=>errors.push(x)},request:(m:any)=>{calls.push(m);return m.method==="conversation.create"?Promise.resolve({id:"created"}):wait.promise;}},
  queuedMessages:[{id:"queued"}],queue:{through:new Set(),edit:(_m:any,data:any)=>{calls.push(data);return wait.promise;},add:(_id:any,data:any)=>{calls.push(data);return wait.promise;}},
  onCreated:async()=>{},SURFACE:false,draftChannel:null
 };
 c.keepDraft=real(c,"const keepDraft =", "/** The composer drafting", "keepDraft");
 c.finishEdit=real(c,"const finishEdit =", "  const choose =", "finishEdit");
 c.stashable=true;c.stashing={current:false};c.stashAnchor=null;c.pending={current:new Map()};c.sameFiles=(a:any,b:any)=>JSON.stringify(a)===JSON.stringify(b);c.stash={add:()=>wait.promise};c.stashDraft=real(c,"  async function stashDraft()", "  /** Takes a prompt back", "stashDraft");
 c.submit=real(c,"  async function submit(","  const closeStash =","submit");
 return {c,wait,calls,errors,drafts};
}
function keydown(c:any,key:string){
 const start=source.indexOf("onKeyDown={(e)",source.indexOf("<textarea"));
 const end=source.indexOf("\n            }}",start);
 const arrow=source.slice(start+"onKeyDown={".length,end)+"\n}";
 const js=ts.transpileModule(`const handler=${arrow};`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const handler=new Function("ctx",`with(ctx){${js};return handler;}`)(c);
 handler({key,nativeEvent:{isComposing:false},currentTarget:{selectionEnd:0},preventDefault(){}});
}
it("Escape during a queued edit save must not erase the restored pre-edit draft",async()=>{
 const t=fixture("edit");const p=t.c.submit();await turns();expect(t.c.busy).toBe(true);
 keydown(t.c,"Escape");expect(t.c.latest.current.text).toBe("sent"); // ADAPTED: Escape during busy does nothing (it ended the edit)
 t.wait.resolve();await p;
 expect(t.c.latest.current.text).toBe("older draft");
});
it("Return in the read-only busy field does not start a second send",async()=>{
 const t=fixture();const p=t.c.submit();await turns();keydown(t.c,"Enter");await turns();
 expect(t.calls).toHaveLength(1);t.wait.resolve();await p;
});

it("every key in the read-only busy field does nothing: the real handler returns before any of them acts",async()=>{
 const t=fixture("edit");const p=t.c.submit();await turns();expect(t.c.busy).toBe(true);
 const before=JSON.stringify(t.c.latest.current);
 for(const key of ["Escape","Backspace","Enter","a","ArrowUp","Tab"])keydown(t.c,key);
 await turns();
 expect(JSON.stringify(t.c.latest.current)).toBe(before);expect(t.calls).toHaveLength(1);
 t.wait.resolve();await p;expect(t.c.latest.current.text).toBe("older draft");
});
