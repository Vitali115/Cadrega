// Sol's check of e0b7c70b (review-tests-sol/composition-reset-review.test.ts), copied next to the code.
// ADAPTED: the import paths only. A composition begun in a document that is then loaded again
// (or whose process is gone) must not leave the helper on the input method's road: the new
// document's first text is checked by the page like any other (`field.insert`). The second
// case is Sol's control: letters whose answers come within 800 ms stay in order.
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

it("a new document must not leave ordinary text on the old IME road",async()=>{
 const t=fixture();t.switchTo("B");await step();
 t.typed("surface.compose",{text:"marked",start:0,end:6,seq:1});await step();
 expect(t.surface.composing).toBe(true);t.reached.length=0;
 t.reload("B");await t.host.confirmFront(t.surface); // New DOM has no composition.
 let take:(()=>void)|undefined;
 t.host.devtools=(_s:any,m:string,p:any)=>m==="Input.insertText"?new Promise<void>(done=>{take=()=>{t.reached.push({chat:t.front(),what:`insertText ${p.text}`});done();};}):Promise.resolve();
 t.typed("surface.commit",{text:"ordinary",seq:2});t.switchTo("C");await step(801);
 if(take)take();await step();
 expect(t.reached.filter(x=>x.chat!=="B")).toEqual([]);
});

it("letters whose answers are within 800ms remain in order",async()=>{
 const t=fixture();t.switchTo("B");await step();const pending:Array<()=>void>=[];
 t.host.isolated=(_s:any,code:string)=>{const m=/field\.insert\((.*)\)$/.exec(code);if(!m)return Promise.resolve(t.front());const a=JSON.parse(m[1]);return new Promise(done=>pending.push(()=>{t.reached.push({chat:t.front(),what:a.text});done("applied");}));};
 t.typed("surface.commit",{text:"a",seq:1});t.typed("surface.commit",{text:"b",seq:2});await step(799);
 expect(pending).toHaveLength(1);pending[0]();await step();expect(pending).toHaveLength(2);pending[1]();await step();
 expect(t.reached).toEqual([{chat:"B",what:"a"},{chat:"B",what:"b"}]);
});
