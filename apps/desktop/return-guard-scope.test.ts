// Sol's check of 8d7a5702 (review-tests-sol/guard-scope.test.ts), copied next to the code.
// ADAPTED, nothing else: the import path; the preload's block reads the window's own argument
// (`--cadrega-surface=…`, given by the helper when it makes the window) where it read the address,
// so `load` takes those arguments (`windowOf`) where it took a search, and the TS stripping names
// the block's new parameter type; and the reload case also asserts that httpTransport did take
// the query from the address.
import{afterEach,it,expect,vi}from"vitest";import{readFileSync}from"node:fs";import{runInNewContext}from"node:vm";
import{installReturnGuard}from"./return-guard";import{httpTransport}from"@cadrega/client";
afterEach(()=>vi.unstubAllGlobals());
const source=readFileSync("apps/desktop/preload.ts","utf8");const begin=source.indexOf("if (new URLSearchParams");let b=source.indexOf("{",begin),n=1,i=b+1;while(n){n+=(source[i]==="{") as any;n-=(source[i]==="}") as any;i++;}const boot=source.slice(begin,i).replace("window as never","window").replace("expectation: ReturnExpectation | ReturnCancel","expectation");
function load(argv:string[]){const listeners:any[]=[];const doc={body:{dataset:{composerFront:"B"}},activeElement:null};const win={document:doc,addEventListener:(type:string,fn:any)=>listeners.push({type,fn})};runInNewContext(boot,{URLSearchParams,process:{argv},window:win,installReturnGuard,ipcRenderer:{send(){},on(){}}});return listeners;}
/** The arguments the helper gives a window it makes for a surface (shell-host.ts openPage). */
const windowOf=(surface:string)=>surface?[`--cadrega-surface=surface=${surface}`]:[];
it.each(["tab","activity","overlay","settings","island","preview","faces","", "terminal"])("non-composer %s receives no guard and Return is untouched",surface=>{expect(load(windowOf(surface))).toHaveLength(0);});
it("composer receives guard before page listeners and no unannounced Return passes",()=>{const listeners=load(windowOf("composer"));expect(listeners).toHaveLength(3);let stopped=false;listeners.find(l=>l.type==="keydown").fn({type:"keydown",key:"Enter",isTrusted:true,preventDefault(){},stopImmediatePropagation(){stopped=true;}});expect(stopped).toBe(true);});
it("a composer reload must keep the guard after httpTransport tidies its URL",()=>{const url=new URL("http://127.0.0.1:32123/?surface=composer#test-only-token");vi.stubGlobal("location",url);vi.stubGlobal("sessionStorage",{getItem:()=>null,setItem(){}});vi.stubGlobal("history",{replaceState(_a:any,_b:any,path:string){url.href=new URL(path,url).href;}});vi.stubGlobal("crypto",{randomUUID:()=>"fake-client"});expect(load(windowOf("composer"))).toHaveLength(3);httpTransport();expect(url.search).toBe("");expect(load(windowOf("composer"))).toHaveLength(3);});
