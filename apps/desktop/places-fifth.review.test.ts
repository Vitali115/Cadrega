import {afterEach, expect, it, vi} from 'vitest';
import {EventEmitter} from 'node:events';
// No Electron object can be created: the module itself is replaced before importing ShellHost.
const fake=vi.hoisted(()=>({windows:[] as any[],peak:0}));
vi.mock('electron',()=>({
 app:{}, dialog:{}, ipcMain:{},screen:{},systemPreferences:{},
 BrowserWindow:class {
  destroyed=false; webContents:any; excludedFromShownWindowsMenu=false;
  constructor(){
   this.webContents=Object.assign(new EventEmitter(),{isDestroyed:()=>this.destroyed,setWindowOpenHandler:vi.fn(),loadURL:vi.fn(async()=>{}),getZoomFactor:()=>1,sendInputEvent:vi.fn(),send:vi.fn(),capturePage:vi.fn(),invalidate:vi.fn(),executeJavaScriptInIsolatedWorld:vi.fn(async()=>null),isLoading:()=>false});
   fake.windows.push(this);fake.peak=Math.max(fake.peak,fake.windows.filter(w=>!w.destroyed).length);
  }
  setOpacity(){} setIgnoreMouseEvents(){} setVisibleOnAllWorkspaces(){} on(){} once(){} showInactive(){}
  getNativeWindowHandle(){return Buffer.alloc(0)} isDestroyed(){return this.destroyed} destroy(){this.destroyed=true}
 }
}));
vi.mock('./app-frames',()=>({confineAppFrames:vi.fn(),holdAppPages:vi.fn()}));
vi.mock('./devtools',()=>({holdDevTools:vi.fn(),releaseDevTools:vi.fn()}));
vi.mock('./media-files',()=>({watchViewerZoom:vi.fn()}));
vi.mock('./remote',()=>({loadRemote:()=>undefined}));
vi.mock('./shell-input',()=>({INPUT_SCRIPT:''}));
vi.mock('./shell-cursor',()=>({ShellPointer:class{}}));
import {ShellHost} from './shell-host';
// Copied from Astra's fifth review (review-tests/places-fifth.test.ts) beside the code: paths adapted, and
// the viewer's place no longer a context's `widgetLive` but a page of its own (timeline/islands.rs
// `VIEWER_SURFACE`): opened and closed by the shell (`surface.open` with a `viewer` query naming the
// overlay's page and layer, `surface.close`), given to the overlay's page by the helper (its context's
// `viewer`) and held until that page says the frame is removed (`surface.closed`, through the helper's
// `pageRequest`, the handler of the page's requests). Each test says what of it was adapted.
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();fake.windows.length=0;fake.peak=0;});
const drain=async()=>{for(let i=0;i<40;i++)await Promise.resolve();};
async function setup(){
 vi.useFakeTimers();vi.stubGlobal('fetch',()=>{throw Error('network forbidden')});
 const host:any=new ShellHost('',async()=>true);
 host.url='https://fixture.invalid';host.token='fake';
 for(const name of ['follow','unpicture','thaw','letGo'])vi.spyOn(host,name).mockImplementation(()=>{});
 const messages:any[]=[];vi.spyOn(host,'line').mockImplementation((m:any)=>messages.push(m));
 // Adapted at the merge with codex/shell-superfici: every message for a surface carries the
 // epoch the shell gave it, and one naming none is refused (shell-host.ts); here the first.
 const epochs=new Map<string,number>();
 const receive=(m:any)=>{const epoch=(epochs.get(m.id)??0)+(m.type==='surface.context'?1:0);epochs.set(m.id,epoch);host.receive(JSON.stringify({epoch,...m}));};
 const open=(id:string,kind='visual')=>receive({type:'surface.open',id,query:{surface:'island',kind,conversation:'fixture',item:id},width:100,height:100});
 const close=(id:string)=>receive({type:'surface.close',id});
 // Adapted at the merge with codex/shell-superfici: each surface's order is its SurfaceQueue
 // (host.queue), not a map of promises on the host.
 const cleanup=async()=>{await drain();await Promise.all([...host.queue.queues.values()]);for(const s of [...host.surfaces.values()])host.drop(s);};
 return{host,messages,receive,open,close,cleanup};
}


const viewerOpen=(h:any,id:string,overlay:string,layer:number)=>h.receive({type:'surface.open',id,query:{surface:'viewer',overlay,layer},width:1,height:1});

// A context sent through IPC is not an acknowledgement from React. Keep the renderer's
// existing frame alive until the simulated receiver processes the context, as a busy renderer
// may do. ShellHost and the Gate below are the real implementations; Electron/DOM are fake.
it('the viewer slot stays charged until its live iframe is actually removed',async()=>{
 // Adapted: the place given by the shell's `surface.open` of the viewer's page (the helper puts it in
 // the overlay's context), the replacement by Usage as the shell sends it now (the overlay's context,
 // then `surface.close` of the viewer's page); added at the end, the page's word and the island after it.
 const h=await setup();let gate:any;
 try{
  for(let i=0;i<7;i++)h.open(`island:widget${i}#${i+1}`);await drain();
  h.receive({type:'surface.open',id:'overlay#9',query:{surface:'overlay'},width:100,height:100});await drain();
  h.receive({type:'surface.context',id:'overlay#9',context:{overlay:{kind:'widget',args:{conversationId:'fixture'}},layer:1}});await drain();
  viewerOpen(h,'viewer#10','overlay#9',1);await drain();
  const overlay=h.host.surfaces.get('overlay#9');
  expect(overlay.context.viewer).toEqual({id:'viewer#10',layer:1});
  gate=await(await import('../renderer/src/visual/gate-harness')).harness();
  const shown=gate.host('viewer-widget');gate.view(shown,true);gate.gate.wake(shown);gate.settle();
  expect(h.host.livePages()).toBe(8);expect(gate.gate.size).toBe(1);
  // The native Usage button can replace the viewer without the renderer first closing it.
  h.receive({type:'surface.context',id:'overlay#9',context:{overlay:{kind:'usage',args:{}},layer:2}});await drain();
  h.close('viewer#10');await drain();
  // No renderer acknowledgement has arrived: its old iframe still exists.
  h.open('island:widget7#11');await drain();
  const islands=()=>[...h.host.surfaces.keys()].filter((id:any)=>id.startsWith('island:widget')).length;
  expect(islands()+gate.gate.size,'pending unmount: native islands plus the still-live viewer').toBeLessThanOrEqual(8);
  expect(h.messages).toContainEqual({type:'surface.gone',id:'island:widget7#11',reason:'limit'});
  // The page removes it and says so: then, and only then, the place is free.
  gate.gate.remove(shown);gate.settle();
  h.host.pageRequest(overlay,{action:'surface.closed',surface:'viewer#10'});
  expect(h.messages).toContainEqual({type:'surface.closed',surface:'viewer#10'});
  h.open('island:widget7#12');await drain();
  expect(islands()+gate.gate.size).toBe(8);
 }finally{gate?.cleanup();await h.cleanup();}
});

it('a revocation while a capture holds the overlay keeps the place until the page\'s word, never a ninth',async()=>{
 // Adapted, and renamed (Astra's sixth review): her test was a grant queued behind the capture; here the
 // grant is the shell's `surface.open` of the viewer's page and the cancellation its `surface.close`, both
 // the helper's at once, outside the overlay's order, so the capture delays neither: what this proves is a
 // revocation during the capture, not a late grant (that is places-sixth.review.test.ts, the real opening
 // held pending). The count is taken at every context the overlay's page gets.
 const h=await setup();let reject:((e:Error)=>void)|undefined;
 try{
  for(let i=0;i<7;i++)h.open(`island:widget${i}#${i+1}`);await drain();
  h.receive({type:'surface.open',id:'overlay#9',query:{surface:'overlay'},width:100,height:100});await drain();
  const overlay=h.host.surfaces.get('overlay#9');
  h.receive({type:'surface.context',id:overlay.id,context:{overlay:{kind:'widget',args:{conversationId:'fixture'}},layer:1}});await drain();
  const liveAtContext:number[]=[];
  overlay.contents.send.mockImplementation((channel:string)=>{if(channel==='shell.context')liveAtContext.push(h.host.livePages());});
  overlay.contents.capturePage.mockImplementation(()=>new Promise((_r:any,j:any)=>reject=j));
  h.receive({type:'surface.capture',id:overlay.id,path:'/tmp/widget-review-never-written.png',folder:'0:0'});
  // The shell heard the island's close and opens the viewer's page.
  viewerOpen(h,'viewer#10',overlay.id,1);
  expect(h.host.queue.busy(overlay.id)).toBe(true);
  // The person replaces/closes the viewer before the overlay's order moves.
  h.receive({type:'surface.context',id:overlay.id,context:{overlay:null,layer:null}});
  h.close('viewer#10');
  h.open('island:widget7#11');await drain();
  expect(h.host.surfaces.has('island:widget7#11'),'the frame may still be there: no eighth island yet').toBe(false);
  reject!(new Error('fake capture failed'));await drain();
  expect(Math.max(...liveAtContext),'helper must not grant a ninth place even during queued transitions').toBeLessThanOrEqual(8);
  h.host.pageRequest(overlay,{action:'surface.closed',surface:'viewer#10'});
  h.open('island:widget7#12');await drain();
  expect(h.host.surfaces.has('island:widget7#12')).toBe(true);
  expect(h.host.livePages()).toBe(8);
 }finally{reject?.(new Error('done'));await h.cleanup();}
});

it('destroying the overlay really frees its frame and a replacement starts without an old grant',async()=>{
 // Adapted: the place given by the viewer's page; a late word for the destroyed overlay is a viewer's
 // page opened naming it, refused (`surface.gone`) without taking a place.
 const h=await setup();try{
  for(let i=0;i<7;i++)h.open(`island:widget${i}#${i+1}`);await drain();
  h.receive({type:'surface.open',id:'overlay#9',query:{surface:'overlay'},width:100,height:100});await drain();
  viewerOpen(h,'viewer#10','overlay#9',1);await drain();
  const old=h.host.surfaces.get('overlay#9');expect(h.host.livePages()).toBe(8);
  h.host.gone(old,'crashed');expect(old.window.isDestroyed()).toBe(true);expect(h.host.livePages()).toBe(7);
  expect(h.messages).toContainEqual({type:'surface.gone',id:'viewer#10',reason:'its overlay is gone'});
  h.receive({type:'surface.open',id:'overlay#11',query:{surface:'overlay'},width:100,height:100});await drain();
  expect(h.host.surfaces.get('overlay#11').context?.viewer).toBeUndefined();
  viewerOpen(h,'viewer#12','overlay#9',1);await drain();
  expect(h.messages).toContainEqual({type:'surface.gone',id:'viewer#12',reason:'its overlay is gone'});
  expect(h.host.livePages()).toBe(7);
  viewerOpen(h,'viewer#13','overlay#11',2);await drain();
  expect(h.host.surfaces.get('overlay#11').context?.viewer).toEqual({id:'viewer#13',layer:2});
  expect(h.host.livePages()).toBe(8);
 }finally{await h.cleanup();}
});

it('repeated front wakes in the web gate never jump its eight-place limit',async()=>{
 const gate:any=await(await import('../renderer/src/visual/gate-harness')).harness();
 try{
  const timeline=Array.from({length:8},(_,i)=>{const t=gate.host(`timeline${i}`);t.still=false;return t;});
  for(const t of timeline)gate.view(t,true);gate.settle();expect(gate.gate.size).toBe(8);
  for(let i=0;i<25;i++){
   const viewer=gate.host(`viewer${i}`);gate.gate.wake(viewer);gate.view(viewer,true);gate.settle();
   expect(gate.gate.size).toBeLessThanOrEqual(8);expect(gate.frame(viewer)).toBeTruthy();
   gate.gate.remove(viewer);gate.settle();expect(gate.gate.size).toBeLessThanOrEqual(8);
  }
 }finally{gate.cleanup();}
});
