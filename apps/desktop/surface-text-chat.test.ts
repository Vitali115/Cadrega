// Sol's check of 6cb09c1f (review-tests-sol/text-timeout-review.test.ts), copied next to the code.
// ADAPTED: the import paths; the fake page models the page-side check of text (`pageInsert`, in
// place of the delayed Input.insertText); the switch is looked at after the text's 800 ms answer
// bound (was 401 ms); and each case also expects the refusal said (one notice). Expected: B's text
// in B or refused with the notice, never in C or E. Its unused `turns` helper is left out (the
// typecheck refuses it).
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

/**
 * The composer's page and the helper kept apart (Sol's fake, review of 42b70ee8,
 * review-tests-sol/front-redo.test.ts): the helper's real receive and handle, with the messages as
 * the shell's link writes them (each keyboard message named for the chat in front when typed:
 * helper.rs `set_chat`, `wire`), and a page whose own chat in front (`pageFront`) changes only when
 * a context reaches its listener. What each page command found in front is recorded.
 *
 * Adapted to the corrections, nothing else: the page answers the helper's question which chat it
 * has in front with that chat (`isolated`, shell-host.ts `FRONT`; it answered `true`); the page has
 * said it has A in front when the fixture starts (`confirmed`, as after its first context); a
 * page loaded again is heard as the helper hears a new document (`reload`: `newDocument`, from
 * `did-navigate`); and the page has its real Return guard (return-guard.ts, through
 * composer-page-fake.ts): a Return reaches it only when it was told to expect one for its own
 * chat in front, else it is stopped and «refused» is said.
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

/**
 * ADAPTED: text for the composer's page is now a call naming its chat (shell-input.ts
 * `field.insert`); the fake page answers it as the real one does, checking ITS chat in front when it
 * runs the call (`take`, which the test calls when the page handles it): applied there (recorded)
 * if that is the chat named, else "refused". Other questions are answered with its chat in front.
 */
function pageInsert(t:any,held:(take:()=>void)=>void){
 return (_s:any,code:string)=>{
  const named=/field\.insert\((.*)\)$/.exec(code);
  if(!named)return Promise.resolve(t.front());
  const a=JSON.parse(named[1]);
  return new Promise<string>(done=>held(()=>{if(a.chat===t.front()){t.reached.push({chat:t.front(),what:`insertText ${a.text}`});done("applied");}else done("refused");}));
 };
}

it("text for B must not act in C when insertText completes after the 400ms bound",async()=>{
 const t=fixture();t.switchTo("B");await step();
 let take!:()=>void;
 t.host.isolated=pageInsert(t,(f:()=>void)=>{take=f;});
 t.typed("surface.commit",{text:"B last letter",seq:1});t.switchTo("C");
 await step(801);expect(t.front()).toBe("C"); // ADAPTED: the text's answer is waited for 800 ms (was the 400 ms wait)
 take();await step(); // The page handles B's text only now, with C in front.
 expect(t.reached.filter(x=>x.chat!=="B")).toEqual([]);
 expect(t.sent.filter((m:any)=>m.type==="surface.dropped")).toHaveLength(1); // ADAPTED: refused, said
});
it("three quick switches must not rehome an already sent B character",async()=>{
 const t=fixture();t.switchTo("B");await step();let take!:()=>void;
 t.host.isolated=pageInsert(t,(f:()=>void)=>{take=f;});
 t.typed("surface.commit",{text:"B",seq:1});t.switchTo("C");t.switchTo("D");t.switchTo("E");await step(1201);
 expect(t.front()).toBe("E");take();await step();expect(t.reached.filter(x=>x.chat!=="B")).toEqual([]);
 expect(t.sent.filter((m:any)=>m.type==="surface.dropped")).toHaveLength(1); // ADAPTED: refused, said
});
