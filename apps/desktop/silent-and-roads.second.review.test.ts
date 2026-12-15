// Sol's second check of codex/tasto-perso (03ac2a3a), copied next to the code. ADAPTED: the import
// and mock paths only.
// A key is never lost in silence (2026-11-18, the typing check under load): text the composer's
// page takes in no field is said with the notice; text for a read-only field (the composer's while
// a message goes) is not, as a disabled field said nothing; text made for a state the page has
// left is said too. The real helper's receive and handle, the fixture of surface-text-chat.test.ts.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {} }));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
import { ShellHost } from "./shell-host";
import { SurfaceQueue } from "./surface-queue";
import { guardedPage, pageEdit } from "./composer-page-fake";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const step = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

function fixture() {
  const host = Object.create(ShellHost.prototype) as any;
  const sent: any[] = [],
    reached: Array<{ chat: string; what: string }> = [];
  let pageFront = "A",
    deliverContext = true;
  const deferred: string[] = [];
  const surface: any = {
    id: "composer#1",
    kind: "page",
    size: { width: 600, height: 300 },
    seq: 0,
    epoch: 0,
    revision: 0,
    context: { composer: { generation: 1, front: "A", chats: [], zoom: 1 } },
    confirmed: "A",
    devtools: true,
    watching: {},
    contents: {
      isDestroyed: () => false,
      isLoading: () => false,
      getZoomFactor: () => 1,
      invalidate() {},
      send(topic: string, context: any) {
        // A Return to expect (return-guard.ts), answered by the page's guard.
        if (topic === "shell.return") return "cancel" in context ? guarded.guard.cancel(context.cancel, context.tag) : guarded.guard.expect(context);
        const next = context?.composer?.front;
        if (next) {
          if (deliverContext) pageFront = next;
          else deferred.push(next);
        }
      },
      sendInputEvent: (e: any) => guarded.given(e.type, e.keyCode, e.modifiers) && reached.push({ chat: front(), what: `${e.type} ${e.keyCode}` }),
      undo: () => reached.push({ chat: front(), what: "undo" }),
    },
  };
  const front = () => pageFront;
  host.surfaces = new Map([[surface.id, surface]]);
  host.overs = new Map();
  host.choosing = new Set();
  host.say = (m: any) => sent.push(m);
  host.queue = new SurfaceQueue({ holdMs: 2000, held: () => {}, log: () => {} });
  host.probe = () => {};
  host.intercept = async () => {};
  host.watch = async () => {};
  host.letGo = () => {};
  // The page's answer to which chat it has in front (shell-host.ts `FRONT`), and its Return
  // guard (return-guard.ts, real): a Return it was told to expect, for its own chat in front.
  const page = (_code?: string) => pageFront;
  let expectations = 0;
  const guarded = guardedPage(() => pageFront, (w) => host.returnWord(surface, w));
  const expect0 = guarded.guard.expect;
  guarded.guard.expect = (e) => (expectations++, expect0(e));
  host.isolated = async (_s: any, code: string) => pageEdit(code, pageFront, (what) => reached.push({ chat: pageFront, what })) ?? page();
  host.devtools = async (_s: any, method: string, p: any) => {
    if (method === "Input.dispatchKeyEvent" && !guarded.given(p.type, p.key, p.modifiers, p.location)) return;
    reached.push({ chat: front(), what: method === "Input.dispatchKeyEvent" ? `${p.type} ${p.key}` : `${method.replace("Input.", "")} ${p.text}` });
  };
  let epoch = 0,
    typing = "A";
  const message = (type: string, data = {}) => host.receive(JSON.stringify({ type, id: surface.id, epoch, ...data }));
  /** The shell: the page told the chat coming, then every keyboard message named for it. */
  const switchTo = (chat: string) => {
    epoch += 1;
    typing = chat;
    message("surface.context", { context: { composer: { generation: epoch + 1, front: chat, chats: [], zoom: 1 } } });
  };
  const typed = (type: string, data = {}) => message(type, { chat: typing, ...data });
  return {
    host,
    surface,
    sent,
    reached,
    switchTo,
    typed,
    message,
    front,
    page,
    expectations: () => expectations,
    deferContext: () => {
      deliverContext = false;
    },
    applyNext: () => {
      pageFront = deferred.shift() ?? pageFront;
    },
    setPageFront: (s: string) => {
      pageFront = s;
    },
    /** The page loaded again with another chat in front: a new document, as the helper hears it. */
    reload: (s: string) => {
      pageFront = s;
      host.newDocument(surface);
    },
    setTyping: (chat: string) => (typing = chat),
  };
}



it("a text insertion whose isolated call fails must be said",async()=>{
 const t=fixture();
 t.host.isolated=(ShellHost.prototype as any).isolated;
 t.surface.contents.executeJavaScriptInIsolatedWorld=async()=>{throw new Error("Execution context was destroyed");};
 t.typed("surface.commit",{text:"e",seq:1}); await step(3000);
 expect(t.reached).toEqual([]);
 expect(t.sent.filter((m:any)=>m.type==="surface.dropped")).toHaveLength(1);
});
it("a text insertion that never answers must eventually be said",async()=>{
 const t=fixture(); t.host.isolated=()=>new Promise(()=>{});
 t.typed("surface.commit",{text:"e",seq:1}); await step(5000);
 expect(t.reached).toEqual([]);
 expect(t.sent.filter((m:any)=>m.type==="surface.dropped")).toHaveLength(1);
});
it("Backspace named A must not edit B after CDP/input is overtaken by page context",async()=>{
 const t=fixture(); const held:any[]=[];
 const contents=t.surface.contents;
 const original=contents.sendInputEvent;
 contents.sendInputEvent=(e:any)=>held.push(e);
 t.typed("surface.input",{event:{type:"rawKeyDown",keyCode:"Backspace"}});
 await step();
 t.switchTo("B"); await step();
 for(const e of held) original(e);
 expect(t.reached.filter(x=>x.chat==="B")).toEqual([]);
});

it("a named Return must not send from a deliberately minimized native card",()=>{
 // keyboard::owner's unplaced native fallback chooses the page even in this state.
 // ComposerSurface still names A as front and leaves its textarea focused in the page.
 const g=guardedPage(()=>"A",()=>{},()=>"A",()=>true);
 g.guard.expect({chat:"A",ticket:1,tag:0,until:Date.now()+1600});
 expect(g.given("rawKeyDown","Return",[],0)).toBe(false);
});

it("keyboard Undo named A must not run in B when the CDP road is delayed",async()=>{
 const t=fixture(); const held:Array<()=>Promise<void>>=[];
 const original=t.host.devtools;
 t.host.devtools=(_s:any,method:string,p:any)=>{held.push(()=>original(_s,method,p));return Promise.resolve();};
 t.typed("surface.key",{key:"z",code:"KeyZ",keyCode:90,modifiers:4,commands:["undo"]});
 await step();
 t.switchTo("B"); await step();
 for(const deliver of held) await deliver();
 expect(t.reached.filter(x=>x.chat==="B")).toEqual([]);
});

it("after restoring a card, a key with a shell target must not vanish behind stale page hidden",async()=>{
 const t=fixture();
 // The native layout now means to show A. The helper sends hidden:false for the SAME front;
 // it does not wait for confirmation in that case. Hold the page's IPC layout listener while
 // its isolated-world call still sees hidden:true (the two roads of the original lost-letter bug).
 t.surface.context.composer.hidden=true;
 t.host.isolated=async()=>"hidden";
 t.message("surface.context",{context:{composer:{generation:2,front:"A",chats:[],zoom:1,hidden:false}}});
 await step();
 t.typed("surface.commit",{text:"e",seq:1});await step(3000);
 expect(t.reached).toEqual([]);
 expect(t.sent.filter((m:any)=>m.type==="surface.dropped")).toHaveLength(1);
});
