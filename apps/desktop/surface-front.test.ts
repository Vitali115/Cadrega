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

// The scenarios of Sol's review of d7d4495f, written again on the path that replaced the timed hold.
it("two quick switches with typing in between: what was typed while B was in front is B's, what came after is C's", async () => {
  const t = fixture();
  t.switchTo("B");
  t.typed("surface.commit", { text: "for B", seq: 1 });
  t.switchTo("C");
  t.typed("surface.commit", { text: "for C", seq: 2 });
  await step();
  expect(t.reached).toEqual([
    { chat: "B", what: "insertText for B" },
    { chat: "C", what: "insertText for C" },
  ]);
});

it("no timer, and nothing ever reaches the chat that left: a key named for it after the switch is dropped, not typed elsewhere", async () => {
  const t = fixture();
  t.switchTo("B");
  t.typed("surface.commit", { text: "for B", seq: 1 });
  await step(600);
  // A message named for A after the page has B in front (it cannot come so from the shell).
  t.message("surface.commit", { chat: "A", text: "late for A", seq: 2 });
  await step(600);
  expect(t.reached).toEqual([{ chat: "B", what: "insertText for B" }]);
  expect(t.reached.some((r) => r.chat === "A")).toBe(false);
  expect(t.sent.filter((m) => m.type === "surface.dropped")).toHaveLength(1);
});

it("a composition begun right after the switch is composed and committed in the chat coming, never in the one that left", async () => {
  const t = fixture();
  // The shell commits the composition of the chat that leaves there first (tell_composer), named for it.
  t.typed("surface.commit", { text: "old", seq: 1 });
  t.switchTo("B");
  t.typed("surface.compose", { text: "かな", start: 2, end: 2, seq: 2 });
  t.typed("surface.commit", { text: "仮名", seq: 3 });
  await step();
  expect(t.reached).toEqual([
    { chat: "A", what: "insertText old" },
    { chat: "B", what: "imeSetComposition かな" },
    { chat: "B", what: "insertText 仮名" },
  ]);
});

it("Escape is not delayed: given at once, to the chat in front", async () => {
  const t = fixture();
  t.switchTo("B");
  t.typed("surface.key", { key: "Escape", code: "Escape", keyCode: 27, modifiers: 0, commands: [] });
  // No time passes: it reached the page right after the context before it, on no timer.
  await turns();
  expect(t.reached).toEqual([
    { chat: "B", what: "rawKeyDown Escape" },
    { chat: "B", what: "keyUp Escape" },
  ]);
});

it("⌘K is not delayed: a chord the page has is given at once, to the chat in front", async () => {
  const t = fixture();
  t.switchTo("B");
  t.typed("surface.key", { key: "k", code: "KeyK", keyCode: 40, modifiers: 4, commands: [] });
  await turns();
  expect(t.reached).toEqual([
    { chat: "B", what: "rawKeyDown k" },
    { chat: "B", what: "keyUp k" },
  ]);
});

it("Undo from the Edit menu does not overtake the text typed before it", async () => {
  const t = fixture();
  t.switchTo("B");
  t.typed("surface.commit", { text: "a", seq: 1 });
  t.typed("surface.edit", { action: "undo" });
  await step();
  expect(t.reached).toEqual([
    { chat: "B", what: "insertText a" },
    { chat: "B", what: "undo" },
  ]);
});

it("a switch called off before the chat came: the page told it, then the chat that stays, and what follows is typed there", async () => {
  const t = fixture();
  t.switchTo("B");
  t.switchTo("A");
  t.typed("surface.commit", { text: "still A", seq: 1 });
  await step();
  expect(t.reached).toEqual([{ chat: "A", what: "insertText still A" }]);
  expect(t.sent.filter((m) => m.type === "surface.dropped")).toHaveLength(0);
});

// Sol's review of 42b70ee8 (review-tests-sol/front-redo.test.ts), its cases as they were but for
// what the corrections change: said in each.
const enter = (t: ReturnType<typeof fixture>) => {
 t.typed("surface.input", {event: {type: "rawKeyDown", keyCode: "Enter"}});
 t.typed("surface.input", {event: {type: "char", keyCode: "\r"}});
 t.typed("surface.input", {event: {type: "keyUp", keyCode: "Enter"}});
};
it("timeout: Return for B must be dropped if the page still has A focused", async () => {
 const t=fixture(); t.deferContext(); t.host.isolated=()=>new Promise(()=>{});
 t.switchTo("B"); enter(t); await step(1499); expect(t.reached).toEqual([]);
 await step(1);
 expect(t.reached, "Return entered the old A field despite its B label").toEqual([]);
 expect(t.sent.some((m:any)=>m.type==="surface.dropped")).toBe(true);
});
it("rejected barrier: Return for B must not enter A when the renderer world goes away", async () => {
 const t=fixture(); t.deferContext(); t.host.isolated=async()=>null; // actual isolated() catches destroyed-world errors and returns null
 t.switchTo("B"); enter(t); await step(); expect(t.reached).toEqual([]);
});
it("the barrier must confirm page front, not merely answer true", async () => {
 const t=fixture(); t.deferContext(); // Context IPC has not run; isolated-world evaluate has answered.
 t.switchTo("B"); enter(t); await step(); expect(t.reached).toEqual([]);
});
it("initial context must also wait for the actual page front", async () => {
 const t=fixture(); delete t.surface.context.composer; t.deferContext(); t.host.isolated=()=>new Promise(()=>{});
 t.switchTo("B"); enter(t); await step(); expect(t.reached).toEqual([]);
});
it("confirmed switch: Return is given to B once, in order", async()=>{
 const t=fixture(); t.switchTo("B"); enter(t); await step();
 expect(t.reached.map(r=>r.chat)).toEqual(["B","B","B"]);
 expect(t.reached.map(r=>r.what)).toEqual(["rawKeyDown Enter","char \r","keyUp Enter"]);
});
it("a stale named Return is dropped with notice", async()=>{
 const t=fixture();t.switchTo("B");await step();t.setTyping("A");enter(t);await step();expect(t.reached).toEqual([]);expect(t.sent.some((m:any)=>m.type==="surface.dropped")).toBe(true);
});
// Adapted: the page answers with the chat it has in front (it answered nothing, `answer()`); and
// (6cb09c1f review) text, now a call naming its chat, is answered by the page at once (`edits`).
it("cancelled B then A while barrier waits: every delivered key retains its destination", async()=>{
 const t=fixture();let answer!:(front:string)=>void;const edits=t.host.isolated;t.host.isolated=(s:any,code:string)=>/field\.(insert|edit)\(/.test(code)?edits(s,code):new Promise<string>(r=>answer=r);
 t.switchTo("B");t.typed("surface.commit",{text:"B",seq:1});t.switchTo("A");t.typed("surface.commit",{text:"A",seq:2});
 answer(t.front());await turns();answer(t.front());await step();expect(t.reached).toEqual([{chat:"B",what:"insertText B"},{chat:"A",what:"insertText A"}]);
});
it("closing the surface during the wait prevents queued Return delivery",async()=>{
 const t=fixture();t.host.isolated=()=>new Promise(()=>{});t.switchTo("B");enter(t);t.host.surfaces.delete(t.surface.id);await step(1600);expect(t.reached).toEqual([]);
});
// Sol's original case, restored: the page's state reset with no event the helper hears.
it("page context lost after reload: helper front B is insufficient to permit Return",async()=>{
 const t=fixture();t.switchTo("B");await step();t.setPageFront("A"); // renderer resets its page state while the helper retains context
 enter(t);await step();expect(t.reached).toEqual([]);
});
// Beside it, the same with the reload heard as a new document (`reload`).
it("page context lost after a reload the helper hears: helper front B is insufficient to permit Return",async()=>{
 const t=fixture();t.switchTo("B");await step();t.reload("A"); // renderer resets its page state while the helper retains context
 enter(t);await step();expect(t.reached).toEqual([]);
});
// Adapted: the gap is closed (correction 3), so the expectation is turned: dropped, and said.
it("missing chat on composer is refused with the notice (protocol defence)",async()=>{
 const t=fixture();t.switchTo("B");await step();
 t.message("surface.input",{event:{type:"rawKeyDown",keyCode:"Enter"}});await step();
 expect(t.reached).toEqual([]);
 expect(t.sent.filter((m:any)=>m.type==="surface.dropped")).toEqual([{type:"surface.dropped",id:"composer#1",gesture:"key"}]);
});
// Adapted: at 4.5 s the Return is handled as before, but no answer came, so it is dropped and said (it was delivered).
it("three unanswered switches serialize for 4.5 seconds, but messages without surface id do not wait",async()=>{
 const t=fixture();t.host.isolated=()=>new Promise(()=>{});
 t.switchTo("B");t.switchTo("C");t.switchTo("D");enter(t);
 t.host.receive(JSON.stringify({type:"shell.front",conversationId:"Z"}));expect(t.host.front).toBe("Z");
 await step(4499);expect(t.reached).toEqual([]);expect(t.sent.some((m:any)=>m.type==="surface.dropped")).toBe(false);
 await step(1);expect(t.reached).toEqual([]);expect(t.sent.filter((m:any)=>m.type==="surface.dropped")).toHaveLength(1);
});
