// Sol's check of 0d84e709 (review-tests-sol/composer-busy-review.test.ts), next to the code.
// ADAPTED to the decision that followed it: the composer's field is read-only while a message goes
// (never disabled, never editable), so text typed during a send is never taken. The harness, the
// fixture and the real functions extracted from Composer.tsx are Sol's; what the person types
// during busy now goes through `type`, which takes text only when the field is not read-only, as
// the textarea's `readOnly={busy}` has it (checked in the source below); and each case expects
// what the composer did before 0d84e709: nothing typed during the send, the draft cleared, kept or
// put back as before. The two stash cases are Sol's as they were (a stash does not make the field
// read-only).
import {it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {leftAfterSend} from "./artifactReferences";
import {clearWorktreeDraft,worktreeCreateFields,worktreeDraftOf} from "./ContextBarWorktree";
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
 const c:any={sending:{current:false},sendHeld:()=>false,sendToOther:async()=>false,servesOtherComputer:()=>false,servesOther:false,held:false,otherPage:null,launcherUndelivered:()=>undefined,place:undefined,placeHeldLine:()=>"",otherComputer:()=>"",inOtherWindow:()=>false,latest:{current:initial},configuring:{current:null},conversation:mode==="new"?undefined:{id:"chat"},inCall:false,call:{},voice:{busy:false},editing:mode==="edit"?{id:"queued"}:null,busy:false,loading:false,hasContent:true,cwd:"/synthetic",imagine:null,running:mode==="queue",reply:null,simple:false,edit:null,key:"draft",drafts,
  inChatQuestions:false,dispatch:{current:null},followUp,isNoProject:()=>false,messageSelection:()=>({}),leftAfterSend,clearWorktreeDraft,worktreeCreateFields,worktreeDraftOf,crypto:{randomUUID:()=>"synthetic-id"},botReply:()=>({set(){}}),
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

/** The person typing into the composer's field: taken only when it is not read-only (`readOnly={busy}`). */
function type(t:ReturnType<typeof fixture>,text:string){if(!t.c.busy)t.c.update({text:t.c.latest.current.text+text});}

it("the composer's field is read-only while busy, never disabled (it keeps the focus)",()=>{
 const field=source.slice(source.indexOf("<textarea"),source.indexOf("/>",source.indexOf("<textarea")));
 // Read-only while busy, and while its gesture's round trip holds it (stage 3, `lockedNow`): never disabled.
 expect(field).toContain("readOnly={busy || lockedNow}");
 expect(field).not.toContain("disabled={");
});
it("existing chat: what is typed during the send is not taken; the field is cleared, a second send refused",async()=>{const t=fixture();const p=t.c.submit();await turns();type(t," next");await t.c.submit();expect(t.calls).toHaveLength(1);t.wait.resolve();await p;expect(t.c.latest.current.text).toBe("");});
it("new chat: what is typed during its first send is not taken; the new chat's draft is empty",async()=>{const t=fixture("new");const p=t.c.submit();await turns();type(t," next");t.wait.resolve();await p;expect(t.drafts.get("created")?.text).toBe("");});
it("editing a queued message: what is typed while the edit is saved is not taken; the draft before the edit comes back",async()=>{const t=fixture("edit");const p=t.c.submit();await turns();type(t," next");t.wait.resolve();await p;expect(t.c.latest.current.text).toBe("older draft");});
it("queueing: what is typed while it is queued is not taken; the text queued leaves the field",async()=>{const t=fixture("queue");const p=t.c.submit();await turns();type(t," next");t.wait.resolve({id:"saved"});await p;expect(t.c.latest.current.text).toBe("");});
it("a failed send: what is typed during it is not taken; the text stays as it was",async()=>{const t=fixture();const p=t.c.submit();await turns();type(t,"prefix ");t.wait.reject(new Error("synthetic failure"));await p;expect(t.c.latest.current.text).toBe("sent");});

it("stash preserves a newer draft typed while saving",async()=>{const t=fixture();const p=t.c.stashDraft();await turns();t.c.update({text:"sent next"});t.wait.resolve();await p;expect(t.c.latest.current.text).toBe("sent next");});
it("failed stash preserves the current draft",async()=>{const t=fixture();const p=t.c.stashDraft();await turns();t.c.update({text:"next sent"});t.wait.reject(new Error("synthetic stash failure"));await p;expect(t.c.latest.current.text).toBe("next sent");});
it("a successful send: an edit at the start during it is not taken; the field is cleared",async()=>{const t=fixture();const p=t.c.submit();await turns();type(t,"prefix ");t.wait.resolve();await p;expect(t.c.latest.current.text).toBe("");});
it("a failed image generation: what is typed during it is not taken; the failed prompt comes back",async()=>{const t=fixture();t.c.imagine={onGenerate:()=>t.wait.promise};const p=t.c.submit();await turns();type(t,"next prompt");t.wait.reject(new Error("synthetic generator failure"));await p;expect(t.c.latest.current.text).toBe("sent");});
