import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp,mkdir,writeFile,readFile,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commandSchema,visualRef,VISUAL_POLICY,workspaceStateSchema } from "@cadrega/contracts";
import { CanvasShow } from "./canvas-show";
import { CanvasStore } from "./canvas";
import { runCanvasTool } from "./canvas-mcp";
import { WidgetIndex } from "./widgets";
import { workspaceDocument } from "./shared-documents";
import { workspaceStateSchema as oldWorkspaceSchema } from "./test-fixtures/workspace-state-before-widgets";
const roots:string[]=[];afterEach(async()=>{for(const p of roots.splice(0))await rm(p,{recursive:true,force:true});vi.restoreAllMocks();});
const sha="a".repeat(64);
async function setup(){const root=await mkdtemp(join(tmpdir(),"widget-review-"));roots.push(root);const store=new CanvasStore(join(root,"artifacts"));const jobs:any[]=[];let active=0,max=0;const show=new CanvasShow(store,async(job)=>{active++;max=Math.max(max,active);jobs.push(job);await new Promise(r=>setTimeout(r,2));active--;return{height:400,dark:Buffer.from("d"),light:Buffer.from("l")};},()=>"http://127.0.0.1:1");return{root,store,show,jobs,max:()=>max};}
it("command boundary rejects paths, malformed hashes and artifact ids",()=>{
 for(const bad of ["../escape","a".repeat(63),"a".repeat(65),"A".repeat(64),"a".repeat(63)+"/","%2e%2e%2fsecret"]){expect(commandSchema.safeParse({method:"widgets.still",sha256:bad,width:800}).success).toBe(false);expect(visualRef({kind:"widget",sha256:bad,width:800,posters:{}})).toBeUndefined();}
 expect(commandSchema.safeParse({method:"widgets.still",sha256:sha,width:800,artifactId:"../escape",board:"x"}).success).toBe(false);
});
it("old widget stills are serialized and served under the timeline CSP",async()=>{
 const {root,show,jobs,max}=await setup();await mkdir(join(root,"widgets"));await writeFile(join(root,"widgets",sha+".html"),"<p>old</p>");
 const out=await Promise.all([show.still({sha256:sha,width:800}),show.still({sha256:sha,width:800}),show.still({sha256:sha,width:900})]);
 expect(max()).toBe(1);expect(jobs).toHaveLength(2);expect(out.every(v=>v.posters.dark&&v.posters.light)).toBe(true);
 let status=0,headers:any,body:any;await show.serveWidget(sha+".html",{writeHead(s:any,h:any){status=s;headers=h;return this;},end(b:any){body=b;}} as any,true);
 expect(status).toBe(200);expect(headers["Content-Security-Policy"]).toBe(VISUAL_POLICY);expect(VISUAL_POLICY).not.toContain("allow-same-origin");expect(String(body)).toContain("<p>old</p>");
 for(const path of ["../escape.html","posters/../../escape"]){status=0;await show.serveWidget(path,{writeHead(s:any){status=s;return this;},end(){}} as any,false);expect(status).toBe(404);}
});
it("two simultaneous open-in-canvas requests add one board to one canvas",async()=>{
 const {root,store,show}=await setup();await mkdir(join(root,"widgets"));await writeFile(join(root,"widgets",sha+".html"),"<p>old</p>");
 // Hash must be the page's actual hash for deduplication by the store.
 const {createHash}=await import("node:crypto");const hash=createHash("sha256").update("<p>old</p>").digest("hex");await writeFile(join(root,"widgets",hash+".html"),"<p>old</p>");
 const put=(tool:any,input:any)=>runCanvasTool(store,tool,input);
 const [a,b]=await Promise.all([show.toCanvas("chat",[{sha256:hash}],put),show.toCanvas("chat",[{sha256:hash}],put)]);
 expect(a.artifactId).toBe(b.artifactId);expect(a.boards[0]!.board).toBe(b.boards[0]!.board);expect(Object.keys((await store.get(a.artifactId))!.config.boards)).toHaveLength(1);
});
it("a historical board without a still can get one after the board was edited",async()=>{
 const {store,show,jobs}=await setup();const a=await store.create({title:"C"});
 await runCanvasTool(store,"canvas_board_put",{artifactId:a.id,id:"page.html",html:"<p>old</p>",w:800,h:400,x:0,y:0});const old=(await store.get(a.id))!.assets["page.html"]!.sha256!;
 await runCanvasTool(store,"canvas_board_put",{artifactId:a.id,id:"page.html",html:"<p>new</p>",w:800,h:400,x:0,y:0});
 expect(await readFile(join(a.path,"sources",old,"page.html"),"utf8")).toContain("old");
 const result=await show.still({artifactId:a.id,board:"page.html",sha256:old,width:800});expect(result.posters.dark).toBeDefined();expect(jobs[0].url).toContain("hash="+old);
});
it("deleted chats are excluded even when the index holds their previous rows",async()=>{
 const chat={id:"chat",title:"Chat",provider:"claude",cwd:"/tmp"} as any;const storage={conversationTimes:async()=>({chat:1000}),visuals:async()=>[{conversationId:"chat",itemId:"i",seq:1,createdAt:100,visual:{kind:"widget",sha256:sha,width:800,posters:{}} as any}]};const index=new WidgetIndex(storage);
 const source=(list:any[])=>({conversations:list,archived:new Set<string>(),running:new Set<string>()});expect((await index.list({limit:60},source([chat]))).widgets).toHaveLength(1);expect((await index.list({limit:60},source([]))).widgets).toEqual([]);expect((await index.list({limit:60},source([{...chat,botDeletedAt:100}]))).widgets).toEqual([]);
});
it("opening a saved Widgets tab with the previous schema must not erase unrelated tabs",async()=>{
 const id=(n:number)=>`00000000-0000-4000-8000-${n.toString().padStart(12,"0")}`;
 const saved=workspaceStateSchema.parse({tabs:[{id:id(1),owner:"new",type:"media",title:"Media"},{id:id(2),owner:"new",type:"widgets",title:"Widget"}]});
 vi.spyOn(console,"error").mockImplementation(()=>{});let written:any;
 const doc=workspaceDocument({get:async()=>oldWorkspaceSchema.parse(saved) as any,save:async(v)=>{written=v;}});
 expect((await doc.get()).doc.tabs.map(t=>t.id)).toContain(id(1));
 // Adapted: reading it writes nothing (the variable was set and never read, which typecheck refuses).
 expect(written).toBeUndefined();
});
