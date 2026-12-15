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
// Copied from Astra's sixth review (review-tests/places-sixth.test.ts) beside the code. Adapted: the paths;
// in the first test the page's start, which now draws with the context it reads (the place in force and the
// helper's list of places taken back, `revoked`: viewerGrants.ts `drawn`) instead of hearing the grant alone.
// The other three are hers as they were.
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


import {viewerGrants} from '../renderer/src/surfaces/viewerGrants';
import {readFileSync} from 'node:fs';

it.each(["chat:new", "tab:album", "composer"])("a live detail on %s keeps its place until its own page confirms removal", async (page) => {
  const h = await setup();
  try {
    const id = page + "#8";
    const query = page.startsWith("tab:") ? { surface: "tab", tab: "album", conversation: "a" }
      : page === "composer" ? { surface: "composer" } : { surface: "chat", conversation: "new" };
    h.receive({ type: "surface.open", id, query, width: 800, height: 600 });
    await drain();
    const gallery = h.host.surfaces.get(id);
    viewerOpen(h, "viewer#9", id, 0);
    expect(gallery.context.viewer).toEqual({ id: "viewer#9", layer: 0 });
    h.close("viewer#9");
    expect(gallery.context.viewer).toBeNull();
    expect(gallery.context.revoked).toEqual(["viewer#9"]);
    h.host.viewerRemoved({ id: page + "#7" }, "viewer#9");
    expect(h.host.livePages()).toBe(1);
    viewerGrants((surface) => h.host.pageRequest(gallery, { action: "surface.closed", surface })).drawn(gallery.context);
    expect(h.host.livePages()).toBe(0);
    expect(gallery.context.revoked).toEqual([]);
  } finally {
    await h.cleanup();
  }
});

it('a grant revoked before the overlay subscribes is reported when the page starts',async()=>{
 const h=await setup();try{
  for(let i=0;i<7;i++)h.open(`island:w${i}#${i+1}`);await drain();
  h.receive({type:'surface.open',id:'overlay#9',query:{surface:'overlay'},width:100,height:100});await drain();
  const overlay=h.host.surfaces.get('overlay#9');vi.spyOn(h.host,'place').mockImplementation(()=>{});
  // Navigation committed, but the app bundle / OverlaySurface module has not yet registered
  // its onContext listener. This is after the did-navigate cleanup, not before it.
  overlay.contents.emit('did-navigate');
  viewerOpen(h,'viewer#10',overlay.id,1);h.close('viewer#10');
  expect(overlay.context.viewer).toBeNull();expect(h.host.livePages()).toBe(8);
  // The preload's late subscriber only obtains current context via shell.context. The earlier
  // grant and its revocation were emitted before that listener existed.
  const reports:string[]=[];
  const grants=viewerGrants(id=>{reports.push(id);h.host.pageRequest(overlay,{action:'surface.closed',surface:id});});
  // Adapted: the page draws with the whole context it read (shell.context), which carries the list.
  grants.drawn(overlay.context);
  overlay.contents.emit('dom-ready');await drain();
  h.open('island:eighth#11');await drain();
  expect.soft(reports,'a frame never mounted must not retain a place for the whole document').toContain('viewer#10');
  expect(h.host.surfaces.has('island:eighth#11'),'the eighth island must recover its place without reloading the overlay').toBe(true);
 }finally{await h.cleanup();}
});

it('the real pending overlay opening can receive or cancel a grant before its page exists',async()=>{
 const h=await setup();let release!:()=>void;try{
  const replace=h.host.replace.bind(h.host);
  // Adapted: `id` typed as the spy's (unknown), for the typecheck.
  vi.spyOn(h.host,'replace').mockImplementation(async(id:unknown)=>{if(id==='overlay#9')await new Promise<void>(r=>release=r);return replace(id as string);});
  h.receive({type:'surface.open',id:'overlay#9',query:{surface:'overlay'},width:100,height:100});
  viewerOpen(h,'viewer#10','overlay#9',1);expect(h.host.livePages()).toBe(1);
  h.close('viewer#10');viewerOpen(h,'viewer#11','overlay#9',2);
  release();await drain();await drain();
  const overlay=h.host.surfaces.get('overlay#9');
  expect(overlay.context.viewer).toEqual({id:'viewer#11',layer:2});
  expect(overlay.contents.send.mock.calls.filter((x:any)=>x[1]?.viewer?.id==='viewer#10')).toHaveLength(0);
  expect(h.host.livePages()).toBe(1);
 }finally{release?.();await h.cleanup();}
});

it('a new document ends revoked grants and retains only a grant still in force',async()=>{
 const h=await setup();try{
  h.receive({type:'surface.open',id:'overlay#9',query:{surface:'overlay'},width:100,height:100});await drain();
  const overlay=h.host.surfaces.get('overlay#9');vi.spyOn(h.host,'place').mockImplementation(()=>{});
  viewerOpen(h,'viewer#10',overlay.id,1);h.close('viewer#10');
  viewerOpen(h,'viewer#11',overlay.id,2);expect(h.host.livePages()).toBe(2);
  overlay.contents.emit('did-navigate');
  expect(h.host.livePages()).toBe(1);expect(overlay.context.viewer).toEqual({id:'viewer#11',layer:2});
  expect(h.messages).toContainEqual({type:'surface.closed',surface:'viewer#10'});
  // A delayed acknowledgement from the old document names the old grant, never the current one.
  h.host.pageRequest(overlay,{action:'surface.closed',surface:'viewer#10'});
  h.host.pageRequest(overlay,{action:'surface.closed',surface:'viewer#11'});
  expect(h.host.livePages()).toBe(1);
 }finally{await h.cleanup();}
});

it('wrong page, child frame and browser cannot acknowledge the overlay viewer; early and repeated reports are ignored',async()=>{
 const h=await setup();try{
  h.receive({type:'surface.open',id:'overlay#9',query:{surface:'overlay'},width:100,height:100});
  h.receive({type:'surface.open',id:'tab#1',query:{surface:'tab',conversation:'fixture',tab:'fixture'},width:100,height:100});await drain();
  const overlay=h.host.surfaces.get('overlay#9'),other=h.host.surfaces.get('tab#1');
  // Execute the actual IPC handler body, extracted without starting ShellHost or opening IPC.
  const source=readFileSync(new URL('./shell-host.ts',import.meta.url),'utf8');
  const body=source.split('ipcMain.handle("shell.request", (event, raw: unknown) => {')[1]!.split('\n    });')[0]!;
  const ipc=new Function('event','raw',body).bind(h.host);
  const main={};overlay.contents.mainFrame=main;other.contents.mainFrame={};
  viewerOpen(h,'viewer#10',overlay.id,1);const report={action:'surface.closed',surface:'viewer#10'};
  // Correct origin, but it has not been revoked yet.
  ipc({sender:overlay.contents,senderFrame:main},report);expect(h.host.livePages()).toBe(1);
  h.close('viewer#10');
  expect(()=>ipc({sender:overlay.contents,senderFrame:{}},report)).toThrow('Untrusted shell request');
  expect(()=>ipc({sender:{mainFrame:{}},senderFrame:{}},report)).toThrow('Untrusted shell request');
  ipc({sender:other.contents,senderFrame:other.contents.mainFrame},report);expect(h.host.livePages()).toBe(1);
  // Only the app overlay may attest removal after revocation; the helper trusts its own code.
  ipc({sender:overlay.contents,senderFrame:main},report);expect(h.host.livePages()).toBe(0);
  viewerOpen(h,'viewer#11',overlay.id,2);
  ipc({sender:overlay.contents,senderFrame:main},report);expect(h.host.livePages()).toBe(1);
 }finally{await h.cleanup();}
});
