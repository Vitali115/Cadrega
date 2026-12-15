// Sol's check of dd2e2070 (review-tests-sol/guard-tag-lifetime.test.ts), copied next to the code.
// ADAPTED, nothing else: the import paths; the account read from `returnTags` (return-tags.ts)
// where it was `returnSent`; and in «a queue timeout…» the answer delayed 900 ms (was 600).
// Sol's check of 78025d08 (review-tests-sol/guard-three-roads.test.ts), copied next to the code.
// ADAPTED, nothing else: the import paths; the fake page gets the protocol's key with its
// `location` (the tag, `given`'s fourth argument); in «one lost B Return…» C's key goes only once
// B's bound has passed (one Return at a time: `await step(1601)` before the switch back to B).
// Sol's check of d10a14f5 (review-tests-sol/guard-expiry-review.test.ts), copied next to the code.
// ADAPTED, nothing else: the import paths; the fake page gives each key the modifiers it was sent
// with (`given`'s third argument), as the browser does, now that an expectation names its key's
// modifiers, and its unused `turns` helper left out (the typecheck
// refuses an unused declaration).
// Sol's check of 5b42e6d0 (review-tests-sol/return-host-review.test.ts), its cases copied next to
// the code. ADAPTED, nothing else: the import paths, and its fixture is the one of
// surface-front-last.test.ts, where the fake page has the real Return guard (return-guard.ts,
// through composer-page-fake.ts) in place of the named call it answered (`composer.send`).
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
 * said it has A in front when the fixture starts (`confirmed`, as after its first context); and a
 * page loaded again is heard as the helper hears a new document (`reload`: `newDocument`, from
 * `did-navigate`).
 */
function fixture() {
  const host = Object.create(ShellHost.prototype) as any;
  let holdNative=false;const native:Array<()=>void>=[];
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
      sendInputEvent: (e: any) => {const run=()=>{if(guarded.given(e.type,e.keyCode,e.modifiers))reached.push({chat:front(),what:`${e.type} ${e.keyCode}`});};if(holdNative)native.push(run);else run();},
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
    holdNative:()=>{holdNative=true;},
    flushNative:()=>{while(native.length)native.shift()!();}, flushOne:()=>native.shift()!(), loseOne:()=>native.shift(),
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


it("a same-document composer blur must not free the tag of an in-flight B key",async()=>{
 const t=fixture();t.holdNative();t.switchTo("B");await step();
 t.typed("surface.input",{event:{type:"rawKeyDown",keyCode:"Enter"}});await step();
 expect(t.surface.returnTags.has(0)).toBe(true); // ADAPTED: the account is return-tags.ts
 // An ordinary blur, not a navigation and not a new renderer/document.
 t.host.composerWord(t.surface,{kind:"blur",chat:"B"});await step();
 t.switchTo("C");await step();
 t.typed("surface.input",{event:{type:"rawKeyDown",keyCode:"Enter"}});await step();
 t.flushOne(); // Old B key, tagged 0, must not take C's tag 0.
 expect(t.reached).toEqual([]);
});

it("a press report must not free its tag while its character is still in flight",async()=>{
 const t=fixture();t.holdNative();t.switchTo("B");await step();
 for(const type of ["rawKeyDown","char","keyUp"])
  t.typed("surface.input",{event:{type,keyCode:type==="char"?"\r":"Enter"}});
 await step();t.flushOne(); // B keydown is seen; B char and keyup remain on the native road.
 expect(t.reached).toEqual([{chat:"B",what:"rawKeyDown Enter"}]);
 const dispatch=t.host.devtools;const later:Array<()=>unknown>=[];
 t.host.devtools=async(s:any,m:string,p:any)=>{
  if(m==="Input.dispatchKeyEvent"&&p.type==="keyUp") {later.push(()=>dispatch(s,m,p));return;}
  return dispatch(s,m,p);
 };
 t.switchTo("C");await step();
 t.typed("surface.key",{key:"Enter",code:"Enter",keyCode:13,modifiers:4,commands:[]});await step();
 const before=t.reached.length;
 t.flushOne(); // Old B character interleaves between C's protocol down/up.
 expect(t.reached.slice(before)).toEqual([]);
 for(const give of later)await give();
});

it("ordinary fast double Return and immediate text preserve order without a timer",async()=>{
 const t=fixture();t.switchTo("B");await step();
 for(let i=0;i<2;i++)for(const type of ["rawKeyDown","char","keyUp"])
  t.typed("surface.input",{event:{type,keyCode:type==="char"?"\r":"Enter"}});
 t.typed("surface.commit",{text:"x"});await step();
 expect(t.reached.map(x=>x.what)).toEqual(["rawKeyDown Enter","char \r","keyUp Enter","rawKeyDown Enter","char \r","keyUp Enter","insertText x"]);
 expect(t.sent.filter(x=>x.type==="surface.dropped")).toEqual([]);
});

it("three genuinely armed tagged Returns survive native/protocol crossing after both bounds",async()=>{
 const t=fixture();t.holdNative();t.switchTo("B");await step();
 t.typed("surface.input",{event:{type:"rawKeyDown",keyCode:"Enter"}});await step();
 t.switchTo("C");await step();
 t.typed("surface.input",{event:{type:"rawKeyDown",keyCode:"Enter"}});await step(1601);
 t.switchTo("D");await step();
 t.typed("surface.key",{key:"Enter",code:"Enter",keyCode:13,modifiers:4,commands:[]});await step(1601);
 expect(t.expectations()).toBe(3);
 expect(t.reached).toEqual([{chat:"D",what:"rawKeyDown Enter"},{chat:"D",what:"keyUp Enter"}]);
 t.switchTo("C");await step();t.flushNative();
 expect(t.reached).toHaveLength(2);
});

it("a queue timeout must not arm two different Returns with the same not-yet-confirmed tag",async()=>{
 const t=fixture();t.holdNative();t.switchTo("B");await step();
 t.typed("surface.input",{event:{type:"rawKeyDown",keyCode:"Enter"}});await step();t.loseOne();
 const word=t.host.returnWord.bind(t.host);
 t.host.returnWord=(surface:any,w:any)=>{
  // ADAPTED: 900 ms (was 600), past the page's 800 ms to answer, so the answer still comes after
  // that Return's turn: with the turn's waits now 1000 + 800 ms, at 600 it came within its turn,
  // and B's ⌘Return was rightly sent in B.
  if(w.kind==="expecting"&&w.ticket===2) {setTimeout(()=>word(surface,w),900);return;}
  return word(surface,w);
 };
 t.typed("surface.key",{key:"Enter",code:"Enter",keyCode:13,modifiers:4,commands:[]});await step();
 t.switchTo("C");t.typed("surface.input",{event:{type:"rawKeyDown",keyCode:"Enter"}});
 await step(2001); // Second Return's 2s queue turn expires while its expectation still awaits ack.
 expect(t.expectations()).toBe(3);
 await step(200); // B's delayed ack now sends B's protocol Return, before C's held native key.
 expect(t.reached).toEqual([]);
});
