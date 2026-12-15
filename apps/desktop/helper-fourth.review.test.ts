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
it('F1: the generated diff-preview id is not a ninth widget and must still open',async()=>{
 const h=await setup();try{
  for(let i=0;i<8;i++)h.open(`island:widget${i}#${i+1}`);
  await drain();expect(h.host.surfaces.size).toBe(8);
  // helper.rs Line::wire gives every opening a generation, including DIFF_SURFACE.
  h.open('island:diff#9','diff');await drain();
  expect(h.host.surfaces.has('island:diff#9'),'hovering a diff card must work beside eight live widgets').toBe(true);
 }finally{await h.cleanup();}
});
it('F1c: the notch is not one of the eight widgets and opens beside them (docs/notch.md)',async()=>{
 const h=await setup();try{
  for(let i=0;i<8;i++)h.open(`island:widget${i}#${i+1}`);
  h.receive({type:'surface.open',id:'notch#9',query:{surface:'notch'},width:460,height:300});
  await drain();
  expect(h.host.surfaces.has('notch#9'),'the notch must open beside eight live widgets').toBe(true);
  expect([...h.host.surfaces.keys()].filter((id:any)=>id.startsWith('island:widget'))).toHaveLength(8);
 }finally{await h.cleanup();}
});
it('F1b: an already-open diff preview does not consume one of the eight widget places',async()=>{
 const h=await setup();try{
  h.open('island:diff#1','diff');await drain();
  for(let i=0;i<8;i++)h.open(`island:widget${i}#${i+2}`);
  await drain();
  expect([...h.host.surfaces.keys()].filter((id:any)=>id.startsWith('island:widget'))).toHaveLength(8);
 }finally{await h.cleanup();}
});
it('control: helper refuses a ninth actual widget with its generation',async()=>{
 const h=await setup();try{
  for(let i=0;i<9;i++)h.open(`island:widget${i}#${i+1}`);
  await drain();expect(h.host.surfaces.size).toBe(8);expect(fake.peak).toBe(8);
  expect(h.messages).toContainEqual({type:'surface.gone',id:'island:widget8#9',reason:'limit'});
 }finally{await h.cleanup();}
});
it('control: pending open cancelled, same logical widget reopened under next generation',async()=>{
 const h=await setup();try{
  h.open('island:widget#1');h.close('island:widget#1');h.open('island:widget#2');
  await drain();expect([...h.host.surfaces.keys()]).toEqual(['island:widget#2']);expect(fake.peak).toBe(1);
  expect(h.messages).toContainEqual({type:'surface.closed',surface:'island:widget#1'});
  // Late or duplicate close must not destroy the new generation.
  h.close('island:widget#1');h.close('island:widget#1');await drain();
  expect([...h.host.surfaces.keys()]).toEqual(['island:widget#2']);
 }finally{await h.cleanup();}
});
it('control: close cancels a pending open, then immediate open with the exact same id',async()=>{
 const h=await setup();try{
  h.open('island:widget#1');h.close('island:widget#1');h.open('island:widget#1');
  await drain();expect([...h.host.surfaces.keys()]).toEqual(['island:widget#1']);expect(fake.peak).toBe(1);
 }finally{await h.cleanup();}
});
it('control: a crashed page frees helper capacity, its later close is acknowledged',async()=>{
 const h=await setup();try{
  for(let i=0;i<8;i++)h.open(`island:widget${i}#${i+1}`);await drain();
  h.host.gone(h.host.surfaces.get('island:widget0#1'),'crashed');
  h.close('island:widget0#1');h.open('island:widget0#9');await drain();
  expect(h.host.surfaces.size).toBe(8);expect(fake.peak).toBe(8);
  expect(h.messages).toContainEqual({type:'surface.closed',surface:'island:widget0#1'});
 }finally{await h.cleanup();}
});
