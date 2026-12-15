import {afterEach, expect, it, vi} from 'vitest';
import {EventEmitter} from 'node:events';
// No Electron object can be created: the module itself is replaced before importing ShellHost.
const fake=vi.hoisted(()=>({windows:[] as any[],peak:0}));
vi.mock('electron',()=>({
 app:{}, dialog:{}, ipcMain:{},screen:{},systemPreferences:{},
 BrowserWindow:class {
  destroyed=false; webContents:any; excludedFromShownWindowsMenu=false;
  constructor(){
   this.webContents=Object.assign(new EventEmitter(),{isDestroyed:()=>this.destroyed,setWindowOpenHandler:vi.fn(),loadURL:vi.fn(async()=>{}),getZoomFactor:()=>1});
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
it.each([1,8])('T1: %i old widget(s) waiting for a CDP key must be destroyed before replacements open',async(blocked)=>{
 vi.useFakeTimers();vi.stubGlobal('fetch',()=>{throw Error('network forbidden')});
 const host:any=new ShellHost('',async()=>true);
 host.url='https://fixture.invalid';host.token='fake';
 // Hooks that speak to Electron/native modules; receive, handle, openPage, close and drop stay real.
 for(const name of ['follow','unpicture','thaw','letGo'])vi.spyOn(host,name).mockImplementation(()=>{});
 const releases:Array<()=>void>=[];
 vi.spyOn(host,'devtools').mockImplementation((surface:any,_method:any,params:any)=>{
  if(surface.id.startsWith('island:old') && Number(surface.id.slice('island:old'.length))<blocked && params.type==='rawKeyDown')
   return new Promise<void>(done=>releases.push(done));
  return Promise.resolve();
 });
 // Adapted at the merge with codex/shell-superfici: every message for a surface carries the
 // epoch the shell gave it, and one naming none is refused (shell-host.ts); here the first.
 const receive=(m:object)=>host.receive(JSON.stringify({epoch:0,...m}));
 const open=(name:string)=>receive({type:'surface.open',id:`island:${name}`,query:{surface:'island',kind:'visual',conversation:'fixture',item:name},width:100,height:100});
 for(let i=0;i<8;i++)open(`old${i}`);
 await drain();expect(host.surfaces.size).toBe(8);
 try {
  for(let i=0;i<blocked;i++)receive({type:'surface.key',id:`island:old${i}`,key:'a',code:'KeyA',keyCode:65,modifiers:0,commands:[]});
  await drain();expect(releases).toHaveLength(blocked);
  // Exactly the owner's order: all close messages first, then eight fresh ids.
  for(let i=0;i<8;i++)receive({type:'surface.close',id:`island:old${i}`});
  for(let i=0;i<8;i++)open(`new${i}`);
  await drain();
  expect.soft(fake.peak,'actual fake BrowserWindows alive at once').toBeLessThanOrEqual(8);
  expect(host.surfaces.size,'helper registry, not the Rust requested count').toBeLessThanOrEqual(8);
 } finally {
  for(const done of releases)done();await drain();
  await Promise.all([...host.queue.queues.values()]);
  for(const s of [...host.surfaces.values()])host.drop(s);
  expect(fake.windows.filter(w=>!w.destroyed)).toHaveLength(0);
 }
});
