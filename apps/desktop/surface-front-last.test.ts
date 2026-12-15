// Sol's last check of 25b31b3b (review-tests-sol/front-last.test.ts), copied next to the code.
// ADAPTED, nothing else: the import paths; the fake page has the real Return guard
// (return-guard.ts, through composer-page-fake.ts), where it answered every question with its
// chat in front; and in «same document: cached B…» the page is counted as asked when it is told to
// expect the Return (`expectations`), which is how it is asked now (it was an isolated-world call).
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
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
/** Promise turns only: no fake time passes, so nothing that waits on a timer can run. */
const turns = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};

/**
 * The composer's page and the helper kept apart (Sol's fake, review of 42b70ee8,
 * review-tests-sol/front-redo.test.ts): the helper's real receive and handle, with the messages as
 * the shell's link writes them (each keyboard message named for the chat in front when typed:
 * helper.rs `set_chat`, `wire`), and a page whose own chat in front (`pageFront`) changes only when
 * a context reaches its listener. What each page command found in front is recorded.
 *
 * Adapted to the corrections, nothing else: the page answers the helper's question which chat it
 * has in front with that chat (`isolated`, shell-host.ts `FRONT`; it answered `true`); the page has
 * said it has A in front when the fixture starts (`confirmed`, as after its first context); and a
 * page loaded again is heard as the helper hears a new document (`reload`: `newDocument`, from
 * `did-navigate`).
 */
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


const source=readFileSync("apps/desktop/shell-host.ts","utf8").match(/const FRONT = `([\s\S]*?)`;/)![1];
const mark=(marked:string,focused:string|null)=>runInNewContext(source,{document:{body:{dataset:{composerFront:marked}},activeElement:focused===null?{closest:()=>null}:{closest:()=>({getAttribute:()=>focused})}}});
const enter=(t:ReturnType<typeof fixture>)=>t.typed("surface.input",{event:{type:"rawKeyDown",keyCode:"Enter"}});
it("the actual FRONT expression rejects B's mark while A field has focus",()=>{expect(mark("B","A")).toBe("");expect(mark("B","B")).toBe("B");expect(mark("",null)).toBe("");});
it("confirmed B followed by an unannounced new document A must never deliver Return B into A",async()=>{
 const t=fixture();t.switchTo("B");await step();expect(t.surface.confirmed).toBe("B");
 t.setPageFront("A"); // document changed, did-navigate has not been seen; retain original scenario
 enter(t);await step();expect(t.reached).toEqual([]);
});
it("same document: cached B must not allow Return when focus has moved into mounted A box",async()=>{
 const t=fixture();t.switchTo("B");await step();expect(t.surface.confirmed).toBe("B");
 t.setPageFront("A");let questions=0;t.host.isolated=async()=>{questions++;return mark("B","A");};
 enter(t);await step();expect(t.reached).toEqual([]);expect(questions+t.expectations()).toBeGreaterThan(0);
});
it("a seen reload invalidates confirmed B and refuses Return until it is confirmed anew",async()=>{
 const t=fixture();t.switchTo("B");await step();t.reload("A");enter(t);await step();expect(t.reached).toEqual([]);expect(t.sent.some((m:any)=>m.type==="surface.dropped")).toBe(true);
});
it("100 dropped keys during unanswered retry start only one question and never wait in series",async()=>{
 const t=fixture();t.surface.confirmed=undefined;let questions=0;t.host.isolated=()=>{questions++;return new Promise(()=>{});};
 for(let i=0;i<100;i++)enter(t);await step();expect(questions).toBe(1);expect(t.reached).toEqual([]);expect(t.sent.filter((m:any)=>m.type==="surface.dropped")).toHaveLength(100);
});
it("unmounted React first answer confirms nothing and never permits Return",async()=>{
 const t=fixture();t.surface.confirmed=undefined;t.host.isolated=async()=>mark("",null);enter(t);await step();expect(t.surface.confirmed).toBeUndefined();expect(t.reached).toEqual([]);
});
it("late B answer after newDocument is invalidated",async()=>{
 const t=fixture();let answer!:(s:string)=>void;t.host.isolated=()=>new Promise(r=>answer=r);const done=t.host.confirmFront(t.surface);t.host.newDocument(t.surface);answer("A");await done;expect(t.surface.confirmed).toBeUndefined();
});
it("late answer after a different requested front cannot confirm the old one",async()=>{
 const t=fixture();let answer!:(s:string)=>void;t.host.isolated=()=>new Promise(r=>answer=r);const done=t.host.confirmFront(t.surface);t.surface.context.composer.front="B";answer("A");await done;expect(t.surface.confirmed).toBeUndefined();
});
it("a late current answer confirms and subsequent input is delivered without replaying dropped keys",async()=>{
 const t=fixture();t.surface.confirmed=undefined;let answer!:(s:string)=>void;t.host.isolated=()=>new Promise(r=>answer=r);enter(t);await turns();expect(t.reached).toEqual([]);answer("A");await turns();enter(t);await step();expect(t.reached).toEqual([{chat:"A",what:"rawKeyDown Enter"}]);
});
