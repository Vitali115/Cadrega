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
import { useWidgetViewerInOverlay } from "./overlay";
import { shell } from "../surfaces/bridge";
import { widgetViewer, closeWidget } from "./openWidget";
import { WidgetViewer } from "./WidgetViewer";
import { joinPages, useWidgetPages, useWidgetFreshness } from "./widgetData";
import { useLocateMailbox } from "./locate";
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
it("a gallery viewer at the loaded edge must request the next page",async()=>{
 const c=client();c.request.mockResolvedValue({widgets:[entry(0)]});const h=mount();const request={conversationId:"chat",itemId:"i1",entries:[entry(3),entry(2),entry(1)],list:{}};
 const render=()=>WidgetViewer({client:c,request,onOpenChat:()=>{},onClose:()=>{}});
 h.render(render);await settle();const tree=h.render(render);
 expect(c.request.mock.calls.some(([q]:any)=>q.method==="widgets.list")).toBe(true);
 expect(nodes(tree,e=>e.props?.["aria-label"]==="Successivo")[0].props.disabled).toBe(false);
});
it("refresh after deleting the last chat removes its cached cards",async()=>{
 const c=client(),h=mount();c.request.mockResolvedValueOnce({widgets:[entry(1)]}).mockResolvedValueOnce({widgets:[]});
 h.render(()=>useWidgetPages(c,{},"before"));await settle();expect(h.render(()=>useWidgetPages(c,{},"before")).entries).toHaveLength(1);
 h.render(()=>useWidgetPages(c,{},"after"));await settle();expect(h.render(()=>useWidgetPages(c,{},"after")).entries).toEqual([]);
});
it("a refresh preserves loaded rows tied with the first page boundary",()=>{
 const rows=[entry(4,7000),entry(3,7000),entry(2,7000),entry(1,7000)];
 expect(joinPages(rows,[entry(5,8000),rows[0]!],true).map(x=>x.itemId)).toEqual(["i5","i4","i3","i2","i1"]);
});
it("sending a Bot to the bin invalidates the widget listing",()=>{
 vi.useFakeTimers();const c=client(),h=mount();c.conversations.set([{id:"bot",runId:"",turnEndedAt:100,bot:{}}]);
 h.render(()=>useWidgetFreshness(c));vi.advanceTimersByTime(601);const a=h.render(()=>useWidgetFreshness(c));
 c.conversations.set([{...c.conversations.get()[0],botDeletedAt:500}]);h.render(()=>useWidgetFreshness(c));vi.advanceTimersByTime(601);
 expect(h.render(()=>useWidgetFreshness(c))).not.toBe(a);
});
it.each([undefined,"not-a-time",Date.now()+60000])("malformed or future mailbox timestamp %s must not locate a row",async(at)=>{
 vi.useFakeTimers();const row={scrollIntoView:vi.fn(),classList:{remove:vi.fn(),add:vi.fn()},offsetWidth:1};vi.stubGlobal("document",{querySelector:()=>row});
 storage.set("cadrega:locate",JSON.stringify({conversationId:"chat",itemId:"i1",at}));mount().render(()=>useLocateMailbox(client(),"chat"));await settle();expect(row.scrollIntoView).not.toHaveBeenCalled();
});
it("a valid mailbox entry is consumed once",async()=>{
 vi.useFakeTimers();const row={scrollIntoView:vi.fn(),classList:{remove:vi.fn(),add:vi.fn()},offsetWidth:1};vi.stubGlobal("document",{querySelector:()=>row});
 storage.set("cadrega:locate",JSON.stringify({conversationId:"chat",itemId:"i1",at:Date.now()}));mount().render(()=>useLocateMailbox(client(),"chat"));await settle();window.dispatchEvent(new Event("cadrega:locate"));await settle();expect(row.scrollIntoView).toHaveBeenCalledTimes(1);expect(storage.has("cadrega:locate")).toBe(false);
});
it("viewer close restores the previously focused element after a click inside it",()=>{
 const before={focus:vi.fn()};vi.stubGlobal("document",{activeElement:before});const c=client(),h=mount();h.render(()=>WidgetViewer({client:c,request:{conversationId:"chat",itemId:"i1",entries:[entry(1)]},onOpenChat:()=>{},onClose:()=>{}}));
 // Browser focus moved to a control in the modal; unmount must put it back.
 (document as any).activeElement={};h.close();expect(before.focus).toHaveBeenCalled();
});

it("a late canvas action from a closed viewer must not close its replacement",async()=>{
 const c=client();let resolve:any;c.request.mockImplementation(()=>new Promise(r=>resolve=r));const h=mount();const closed=vi.fn(closeWidget);
 const tree=h.render(()=>WidgetViewer({client:c,request:{conversationId:"chat",itemId:"i1",entries:[entry(1)]},onOpenChat:()=>{},onClose:closed}));
 const button=nodes(tree,e=>e.type==="button"&&String(JSON.stringify(e.props.children)).includes("Apri nel canvas"))[0];button.props.onClick();h.close();
 // The previous overlay was replaced while visual.toCanvas was pending.
 const replacement={conversationId:"other",itemId:"replacement"};widgetViewer.set(replacement);
 resolve({artifactId:"canvas"});await settle();expect(widgetViewer.get()).toBe(replacement);widgetViewer.set(null);
});

it("the documented open-widget event reaches a native chat surface",async()=>{
 mount().render(()=>useWidgetViewerInOverlay());const event=new Event("cadrega:open-widget");Object.defineProperty(event,"detail",{value:{conversationId:"chat",itemId:"i1"}});window.dispatchEvent(event);await settle();expect(shell.request).toHaveBeenCalledWith(expect.objectContaining({action:"overlay.open",kind:"widget"}));widgetViewer.set(null);
});
it("fullscreen receives the selected visual without waiting for the list or sending the other entries", async () => {
  const h = mount();
  h.render(() => useWidgetViewerInOverlay());
  const selected = entry(2);
  widgetViewer.set({
    conversationId: selected.conversationId, itemId: selected.itemId,
    entries: [entry(3), selected, entry(1)], list: { search: "grafico" },
  });
  await settle();
  expect(shell.request).toHaveBeenCalledWith({
    action: "overlay.open", kind: "widget",
    args: { conversationId: selected.conversationId, itemId: selected.itemId, visual: selected.visual, list: { search: "grafico" } },
  });
  expect(widgetViewer.get()).toBeNull();
  h.close();
});
it("rapid arrows and reload keep exactly one VisualBlock in the viewer tree",()=>{
 const c=client(),h=mount();const request={conversationId:"chat",itemId:"i2",entries:[entry(3),entry(2),entry(1)]};const render=()=>WidgetViewer({client:c,request,onOpenChat:()=>{},onClose:()=>{}});
 let tree=h.render(render);for(let i=0;i<100;i++){const event=new Event("keydown");Object.defineProperty(event,"key",{value:i%2?"ArrowLeft":"ArrowRight"});window.dispatchEvent(event);tree=h.render(render);expect(nodes(tree,e=>e.props?.visual?.sha256)).toHaveLength(1);}
 nodes(tree,e=>e.props?.["aria-label"]==="Ricarica")[0].props.onClick();tree=h.render(render);expect(nodes(tree,e=>e.props?.visual?.sha256)).toHaveLength(1);
});
