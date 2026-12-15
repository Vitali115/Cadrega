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
 const receive=(m:object)=>host.receive(JSON.stringify({epoch:0,...m}));
 const open=(id:string,kind='visual')=>receive({type:'surface.open',id,query:{surface:'island',kind,conversation:'fixture',item:id},width:100,height:100});
 const close=(id:string)=>receive({type:'surface.close',id});
 // Adapted at the merge with codex/shell-superfici: each surface's order is its SurfaceQueue
 // (host.queue), not a map of promises on the host.
 const cleanup=async()=>{await drain();await Promise.all([...host.queue.queues.values()]);for(const s of [...host.surfaces.values()])host.drop(s);};
 return{host,messages,receive,open,close,cleanup};
}

it('closing an island drops its queued keys quietly and never sends them to its replacement',async()=>{
 const h=await setup();let reject!: (e:Error)=>void;
 try{
  h.open('island:old#1');await drain();const old=h.host.surfaces.get('island:old#1');
  old.contents.capturePage.mockImplementation(()=>new Promise((_r:any,j:any)=>reject=j));
  h.receive({type:'surface.capture',id:old.id,path:'/tmp/widget-review-never-written.png',folder:'0:0'});
  h.receive({type:'surface.key',id:old.id,key:'Enter',code:'Enter',keyCode:13,modifiers:0,commands:[]});
  h.receive({type:'surface.input',id:old.id,event:{type:'mouseDown',x:2,y:2}});
  expect(h.host.queue.busy(old.id)).toBe(true);
  h.close(old.id);await Promise.resolve();expect(old.window.isDestroyed(),'close is immediate while capture still waits').toBe(true);h.open('island:new#2');await drain();
  expect(h.host.surfaces.has('island:new#2')).toBe(true);
  await vi.advanceTimersByTimeAsync(1600);reject(new Error('closed'));await drain();
  expect(old.window.isDestroyed()).toBe(true);
  expect(h.host.surfaces.get('island:new#2').contents.sendInputEvent).not.toHaveBeenCalled();
  expect(h.messages.filter((m:any)=>['surface.held','surface.dropped'].includes(m.type))).toEqual([]);
 }finally{reject?.(new Error('done'));await h.cleanup();}
});
it('Return over the viewer is sent only to overlay and creates no composer expectation',async()=>{
 const h=await setup();try{
  h.receive({type:'surface.open',id:'composer#1',query:{surface:'composer'},width:100,height:100});
  h.receive({type:'surface.open',id:'overlay#2',query:{surface:'overlay'},width:100,height:100});await drain();
  const expectReturn=vi.spyOn(h.host,'expectReturn');
  for(const [type,keyCode]of [['rawKeyDown','Enter'],['char','\r'],['keyUp','Enter']])h.receive({type:'surface.input',id:'overlay#2',event:{type,keyCode,modifiers:[]}});
  await drain();const overlay=h.host.surfaces.get('overlay#2'),composer=h.host.surfaces.get('composer#1');
  expect(overlay.contents.sendInputEvent).toHaveBeenCalledTimes(3);
  expect(composer.contents.sendInputEvent).not.toHaveBeenCalled();expect(composer.contents.send).not.toHaveBeenCalled();
  expect(expectReturn).not.toHaveBeenCalled();expect(h.host.expecting?.size??0).toBe(0);
 }finally{await h.cleanup();}
});
it('the viewer live page shares the eight-page allowance with native islands',async()=>{
 // Adapted (the fix, fourth and fifth reviews): the viewer's live frame is a page like the islands
 // (timeline/islands.rs `VIEWER_SURFACE`): the shell's one owner of widget pages opens it with
 // `surface.open` (a `viewer` query naming the overlay's page and layer) once a place is free,
 // and closes it with `surface.close`; the helper checks its own limit when it gives the place
 // (the overlay's context `viewer`), and holds it until the overlay's page says the frame is
 // removed (`surface.closed`, its id with the generation). Astra's harness mounted the viewer's
 // frame without the place; here the frame is mounted only once the overlay's context gives it,
 // and at the close it is removed, and the total checked, before the eighth island opens.
 const h=await setup();let gate:any;
 try{
  for(let i=0;i<8;i++)h.open(`island:widget${i}#${i+1}`);await drain();
  h.receive({type:'surface.open',id:'overlay#9',query:{surface:'overlay'},width:100,height:100});await drain();
  h.receive({type:'surface.context',id:'overlay#9',context:{visible:true,overlay:{kind:'widget',args:{conversationId:'fixture'}},layer:1}});await drain();
  const overlay=h.host.surfaces.get('overlay#9');
  gate=await (await import('../renderer/src/visual/gate-harness')).harness();
  const islands=()=>[...h.host.surfaces.keys()].filter((id:any)=>id.startsWith('island:widget')).length;
  let shown:any;
  // The page mounts the frame only with the place for its layer (OverlaySurface `live`).
  const mountIfPlaced=()=>{ if(overlay.context?.viewer?.layer===1&&!gate.gate.size){shown=gate.host('viewer-widget');gate.view(shown,true);gate.settle();} };
  mountIfPlaced();
  expect(islands()+gate.gate.size,'eight native widget surfaces and no viewer frame yet').toBeLessThanOrEqual(8);
  // The shell's `Pages` closes the last island for the viewer; once the helper says it is gone, it opens the viewer's page.
  h.close('island:widget7#8');await drain();
  expect(h.messages).toContainEqual({type:'surface.closed',surface:'island:widget7#8'});
  h.receive({type:'surface.open',id:'viewer#10',query:{surface:'viewer',overlay:'overlay#9',layer:1},width:1,height:1});await drain();
  expect(overlay.context.viewer).toEqual({id:'viewer#10',layer:1});
  mountIfPlaced();
  expect(gate.gate.size).toBe(1);
  expect(islands()+gate.gate.size).toBeLessThanOrEqual(8);
  // A ninth asked for anyway (whatever the shell got wrong): the helper's own count holds the viewer's page.
  h.open('island:widget8#11');await drain();
  expect(h.messages).toContainEqual({type:'surface.gone',id:'island:widget8#11',reason:'limit'});
  expect(islands()+gate.gate.size).toBeLessThanOrEqual(8);
  // The viewer closed: taken back from the page, its frame not removed yet: its place stays taken.
  h.receive({type:'surface.context',id:'overlay#9',context:{overlay:null,layer:null}});
  h.close('viewer#10');await drain();
  expect(overlay.context.viewer).toBe(null);
  expect(h.messages).not.toContainEqual({type:'surface.closed',surface:'viewer#10'});
  h.open('island:widget9#12');await drain();
  expect(h.messages).toContainEqual({type:'surface.gone',id:'island:widget9#12',reason:'limit'});
  expect(islands()+gate.gate.size,'the frame still there: seven islands and it').toBeLessThanOrEqual(8);
  // The page removes the frame and says so: the total checked, then the eighth island opens.
  gate.gate.remove(shown);gate.settle();
  expect(gate.gate.size).toBe(0);
  h.host.pageRequest(overlay,{action:'surface.closed',surface:'viewer#10'});
  expect(h.messages).toContainEqual({type:'surface.closed',surface:'viewer#10'});
  expect(islands()+gate.gate.size).toBe(7);
  h.open('island:widget10#13');await drain();
  expect(h.host.surfaces.has('island:widget10#13')).toBe(true);
  expect(islands()+gate.gate.size).toBe(8);
 }finally{gate?.cleanup();await h.cleanup();}
});
it('in the web build the viewer\'s block is first within the same gate and the same eight',async()=>{
 // One page: the timeline's blocks and the viewer's go through the one gate. Eight live in view
 // (pages with no still go live in view), then the viewer's block, woken as VisualBlock does for
 // `front`: still eight live, the viewer's among them.
 const gate:any=await (await import('../renderer/src/visual/gate-harness')).harness();
 try{
  const timeline=Array.from({length:8},(_,i)=>{const t=gate.host(`timeline${i}`);t.still=false;return t;});
  for(const t of timeline)gate.view(t,true);
  gate.settle();expect(gate.gate.size).toBe(8);
  const viewer=gate.host('viewer');gate.view(viewer,true);gate.gate.wake(viewer);gate.settle();
  expect(gate.gate.size).toBeLessThanOrEqual(8);
  expect(gate.frame(viewer),'the viewer\'s block is live').toBeTruthy();
 }finally{gate.cleanup();}
});
