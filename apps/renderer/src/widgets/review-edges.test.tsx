import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import type { WidgetEntry } from "@cadrega/contracts";
const runtime=vi.hoisted(()=>({current:null as any}));
vi.mock("react", async original => ({...await original<any>(),
 useState:(v:any)=>runtime.current.state(v), useRef:(v:any)=>runtime.current.ref(v),
 useEffect:(f:any,d:any)=>runtime.current.effect(f,d),useLayoutEffect:(f:any,d:any)=>runtime.current.effect(f,d),
 useMemo:(f:any,d:any)=>runtime.current.memo(f,d),useCallback:(f:any,d:any)=>runtime.current.memo(()=>f,d),
}));
vi.mock("../ui",async(importOriginal)=>{const real=await importOriginal<any>();// useCellSelector as the real one keeps a pick equal by `equal` (P3-C), with this file's hooks.
const picks=new WeakMap<object,Map<unknown,{v:unknown}>>();return{...real,Icon:()=>null,useCell:(c:any)=>c.get(),useCellSelector:(c:any,s:any,e:any=Object.is)=>{const m=picks.get(c)??new Map();picks.set(c,m);const v=s(c.get());const o=m.get(s);if(o&&e(o.v,v))return o.v;m.set(s,{v});return v;}};});
vi.mock("../orchestraChats",()=>({ChatMark:()=>null}));
vi.mock("../visual/VisualBlock",()=>({VisualBlock:()=>null}));
vi.mock("../surfaces/bridge",()=>({shell:{request:vi.fn().mockResolvedValue({})}}));
vi.mock("../workspaceState",()=>({workspaceStore:()=>({showCanvas:vi.fn()})}));
// Adapted: only the imports these cases use (the copied header also imported what the first
// set used, which typecheck refuses as unused).
import { widgetViewer } from "./openWidget";
import { WidgetViewer } from "./WidgetViewer";
import { useWidgetPages } from "./widgetData";
class Hooks {
 slots:any[]=[];n=0;pending:(()=>void)[]=[];
 state(v:any){const i=this.n++;if(!(i in this.slots))this.slots[i]=typeof v==="function"?v():v;return[this.slots[i],(x:any)=>this.slots[i]=typeof x==="function"?x(this.slots[i]):x];}
 ref(v:any){return this.state({current:v})[0];}
 same(a:any,b:any){return a&&b&&a.length===b.length&&a.every((v:any,i:number)=>Object.is(v,b[i]));}
 effect(f:any,d:any){const i=this.n++;const old=this.slots[i];if(!old||!this.same(old.d,d)){this.pending.push(()=>{old?.off?.();this.slots[i]={d,off:f()};});}}
 memo(f:any,d:any){const i=this.n++;let s=this.slots[i];if(!s||!this.same(s.d,d))s=this.slots[i]={d,v:f()};return s.v;}
 render<T>(f:()=>T){this.n=0;runtime.current=this;const r=f();for(const task of this.pending.splice(0))task();return r;}
 close(){for(const s of this.slots)s?.off?.();}
}
const mounted:Hooks[]=[];
const mount=()=>{const h=new Hooks();mounted.push(h);return h;};
const settle=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
const sha=(n:number)=>n.toString(16).padStart(64,"0");
const entry=(n:number,at=1000+n):WidgetEntry=>({itemId:`i${n}`,conversationId:"chat",seq:n,createdAt:at,visual:{kind:"widget",sha256:sha(n),width:916,height:400,posters:{},title:`Widget ${n}`},chat:{title:"Chat",provider:"claude"}});
const client=()=>({request:vi.fn().mockResolvedValue({widgets:[]}),error:new Cell(""),conversations:new Cell<any[]>([]),before:new Cell(null),older:vi.fn()}) as any;
let storage:Map<string,string>;
beforeEach(()=>{storage=new Map();const target=new EventTarget();vi.stubGlobal("window",{addEventListener:(k:any,f:any,o:any)=>target.addEventListener(k,f,typeof o==="boolean"?{capture:o}:o),removeEventListener:(k:any,f:any,o:any)=>target.removeEventListener(k,f,typeof o==="boolean"?{capture:o}:o),dispatchEvent:(e:Event)=>target.dispatchEvent(e)});vi.stubGlobal("localStorage",{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)});vi.stubGlobal("CSS",{escape:(s:string)=>s});});
afterEach(()=>{for(const h of mounted.splice(0))h.close();widgetViewer.set(null);vi.useRealTimers();vi.unstubAllGlobals();});
function nodes(x:any,p:(e:any)=>boolean):any[]{if(!x||typeof x!=="object")return[];if(Array.isArray(x))return x.flatMap(y=>nodes(y,p));return [...(p(x)?[x]:[]),...nodes(x.props?.children,p)];}

it("a stale next-page answer cannot repopulate a complete empty refresh", async()=>{
 const c=client(),h=mount(); c.conversations.set([{id:"chat", title:"Chat"}]);
 let resolveMore:any;
 c.request.mockResolvedValueOnce({widgets:[entry(3)],next:"cursor"})
   .mockImplementationOnce(()=>new Promise(resolve=>resolveMore=resolve))
   .mockResolvedValueOnce({widgets:[]});
 const render=(fresh:string)=>h.render(()=>useWidgetPages(c,{},fresh));
 render("old"); await settle(); render("old").more();
 c.conversations.set([]); render("deleted"); await settle();
 expect(render("deleted").entries).toEqual([]);
 resolveMore({widgets:[entry(2),entry(1)]}); await settle();
 expect(render("deleted").entries).toEqual([]);
});
it("an open viewer removes the widget of a Bot moved to the bin", async()=>{
 const c=client(),h=mount(); c.conversations.set([{id:"chat",title:"Chat",bot:{}}]);
 const request={conversationId:"chat",itemId:"i1",entries:[entry(1)],done:true};
 const render=()=>h.render(()=>WidgetViewer({client:c,request,onOpenChat:()=>{},onClose:()=>{}}));
 expect(nodes(render(),e=>e.props?.visual?.sha256)).toHaveLength(1);
 c.conversations.set([{id:"chat",title:"Chat",bot:{},botDeletedAt:100}]);await settle();
 expect(nodes(render(),e=>e.props?.visual?.sha256)).toHaveLength(0);
});
it("a rename rereads and replaces metadata on a complete result",async()=>{
 const c=client(),h=mount();const old=entry(1);const renamed={...old,chat:{...old.chat,title:"Renamed"}};
 c.request.mockResolvedValueOnce({widgets:[old]}).mockResolvedValueOnce({widgets:[renamed]});
 h.render(()=>useWidgetPages(c,{},"old"));await settle();
 h.render(()=>useWidgetPages(c,{},"renamed"));await settle();
 expect(h.render(()=>useWidgetPages(c,{},"renamed")).entries[0].chat.title).toBe("Renamed");
});
