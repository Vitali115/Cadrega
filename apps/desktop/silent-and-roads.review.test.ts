// Sol's review of e5544d2f (review-tests-sol/silent-and-roads.review.test.ts), copied next to the code.
// ADAPTED: the import and mock paths (./ in place of ../apps/desktop/); the minimised card's Return
// is given to the guard with the page's own word that its composer is not shown (`hidden`, the
// fourth argument of guardedPage: column.rs `Told::hidden`, ComposerSurface's composerHidden), as
// the page now knows it; the fake page answers `field.delete` as it answers insert and edit
// (composer-page-fake.ts `pageEdit`), so Backspace is a named call the page checks. Nothing else.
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

function fixture(id = "composer#1", implementation = ShellHost) {
  const host = Object.create(implementation.prototype) as any;
  const sent: any[] = [],
    reached: Array<{ chat: string; what: string }> = [];
  let pageFront = "A",
    deliverContext = true;
  const deferred: string[] = [];
  const surface: any = {
    id,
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
 const g=guardedPage(()=>"A",()=>{},()=>"A",()=>true); // ADAPTED: the page told its composer is not shown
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

it.each([
  ["composer:side#7", "ready"], ["composer:side#7", "timeout"], ["composer:side#7", "replacement"],
])("keeps early input with its field and page generation (%s, %s)", async (id, outcome) => {
  const t = fixture(id);
  t.switchTo("child");
  await step();
  // The page has applied the layout, but its child's textarea does not have the caret yet.
  let focused = "parent";
  const isolated = t.host.isolated;
  t.host.isolated = (surface: unknown, code: string) => code.includes("textarea.composer-input") ? Promise.resolve(focused) : isolated(surface, code);
  t.message("surface.context", { context: { focusComposer: "child" } });
  t.typed("surface.commit", { text: "first", seq: 1 });
  t.typed("surface.input", { event: { type: "rawKeyDown", keyCode: "Enter" } });
  t.typed("surface.key", { key: "v", code: "KeyV", keyCode: 86, modifiers: 4, commands: ["paste"] });
  await step(500);
  expect(t.reached).toEqual([]);
  t.host.composerWord(t.surface, { kind: "focused", chat: "parent" });
  await step();
  expect(t.reached).toEqual([]);
  if (outcome === "replacement") {
    // A focus report for a different page cannot release this page's keys.
    const replacement = { ...t.surface, id: "composer:side#8", fieldHandoff: undefined };
    t.host.surfaces.set(replacement.id, replacement);
    t.host.composerWord(replacement, { kind: "focused", chat: "child" });
  } else if (outcome === "ready") {
    focused = "child";
    t.host.composerWord(t.surface, { kind: "focused", chat: "child" });
  }
  await step(2000);
  if (outcome === "ready") {
    expect(t.reached).toEqual([
      { chat: "child", what: "insertText first" },
      { chat: "child", what: "rawKeyDown Enter" },
      { chat: "child", what: "rawKeyDown v" },
      { chat: "child", what: "keyUp v" },
    ]);
    expect(t.sent.filter(m => m.type === "surface.dropped")).toEqual([]);
  } else {
    expect(t.reached).toEqual([]);
    expect(t.sent.filter(m => m.type === "surface.dropped").map(m => m.gesture)).toEqual(["edit"]);
    focused = "child";
    t.host.composerWord(t.surface, { kind: "focused", chat: "child" });
    await step();
    expect(t.reached).toEqual([]);
  }
});

// Deliberately use the tracked helper test's fake page and the real SurfaceQueue.
function stalledChild() {
  const t = fixture("composer:side#7");
  let focused = "";
  t.switchTo("child");
  const isolated = t.host.isolated;
  t.host.isolated = (surface: unknown, code: string) =>
    code.includes("textarea.composer-input") ? Promise.resolve(focused) : isolated(surface, code);
  return { ...t, focused: (id: string) => { focused = id; } };
}

it("drops the whole expired burst even if its first refusal discovers the newly focused child", async () => {
  const t = stalledChild();
  await step();
  t.message("surface.context", { context: { focusComposer: "child" } });
  t.typed("surface.commit", { text: "draft text", seq: 1 });
  t.typed("surface.input", { event: { type: "rawKeyDown", keyCode: "Enter" } });
  t.typed("surface.key", { key: "v", code: "KeyV", keyCode: 86, modifiers: 4, commands: ["paste"] });
  await step(1499);
  expect(t.reached).toEqual([]);
  // The field took focus but its focus announcement was late or lost. The retry
  // started by the first refused packet can see it, after the deadline.
  t.focused("child");
  await step(10);
  expect(t.reached).toEqual([]);
  expect(t.sent.filter(m => m.type === "surface.dropped").map(m => m.gesture)).toEqual(["edit"]);
});

it.each(["Chat", "close", "Panoramica"])("does not release a held Return once the child is left (%s)", async () => {
  const t = stalledChild();
  await step();
  t.message("surface.context", { context: { focusComposer: "child" } });
  t.typed("surface.input", { event: { type: "rawKeyDown", keyCode: "Enter" } });
  await step(100);
  expect(t.reached).toEqual([]);
  // Leaving the child sends its cleared focus context and surface blur. The
  // shared side composer remains alive for reuse, including after tab close.
  t.message("surface.context", { context: { focusComposer: null } });
  t.message("surface.focus", { focused: false });
  await step(100);
  t.focused("child");
  t.host.composerWord(t.surface, { kind: "focused", chat: "child" });
  await step(1500);
  expect(t.reached.filter(e => !e.what.startsWith("Emulation."))).toEqual([]);
  expect(t.sent.filter(m => m.type === "surface.dropped").map(m => m.gesture)).toEqual(["key"]);
});

it("a focus confirmation after expiry admits fresh input only", async () => {
  const t = stalledChild();
  await step();
  t.message("surface.context", { context: { focusComposer: "child" } });
  t.typed("surface.commit", { text: "expired", seq: 1 });
  await step(1501);
  t.focused("child");
  t.host.composerWord(t.surface, { kind: "focused", chat: "child" });
  await step();
  t.typed("surface.commit", { text: "fresh", seq: 2 });
  await step();
  expect(t.reached).toEqual([{ chat: "child", what: "insertText fresh" }]);
  expect(t.sent.filter(m => m.type === "surface.dropped").map(m => m.gesture)).toEqual(["edit"]);
});

it("a blur and reentry received before the first selection is processed have independent bursts", async () => {
  const t = stalledChild(); // the layout is still ahead of the first focus context in the queue
  t.message("surface.context", { context: { focusComposer: "child" } });
  t.typed("surface.input", { event: { type: "rawKeyDown", keyCode: "Enter" } });
  t.message("surface.focus", { focused: false });
  t.message("surface.context", { context: { focusComposer: "child" } });
  t.typed("surface.commit", { text: "second selection", seq: 2 });
  await step(100);
  expect(t.reached.filter(event => !event.what.startsWith("Emulation."))).toEqual([]);
  t.focused("child");
  t.host.composerWord(t.surface, { kind: "focused", chat: "child" });
  await step();
  expect(t.reached.filter(event => !event.what.startsWith("Emulation."))).toEqual([{ chat: "child", what: "insertText second selection" }]);
  expect(t.sent.filter(m => m.type === "surface.dropped").map(m => m.gesture)).toEqual(["key"]);
});

it("abandons a held Return when the selection ends during the page's Return acknowledgement", async () => {
  const t = stalledChild();
  await step();
  const send = t.surface.contents.send;
  let acknowledge: (() => void) | undefined;
  t.surface.contents.send = (topic: string, payload: Record<string, unknown>) => {
    if (topic === "shell.return" && !("cancel" in payload)) {
      acknowledge = () => send(topic, payload);
    } else {
      send(topic, payload);
    }
  };
  t.message("surface.context", { context: { focusComposer: "child" } });
  t.typed("surface.input", { event: { type: "rawKeyDown", keyCode: "Enter" } });
  await step(100);
  t.focused("child");
  t.host.composerWord(t.surface, { kind: "focused", chat: "child" });
  await step();
  expect(acknowledge).toBeTypeOf("function");
  t.message("surface.focus", { focused: false });
  acknowledge!();
  await step();
  expect(t.reached.filter(event => !event.what.startsWith("Emulation."))).toEqual([]);
  expect(t.sent.filter(m => m.type === "surface.dropped").map(m => m.gesture)).toEqual(["key"]);
});

it.each([
  ["paste", "surface.key", { key:"v", code:"KeyV", keyCode:86, modifiers:4, commands:["paste"] }],
  ["text", "surface.commit", { text:"queued after focus", seq:2 }],
  ["Return", "surface.input", { event:{ type:"rawKeyDown", keyCode:"Enter" } }],
])("accounts for %s queued after confirmation when the child is left before dispatch", async (_, kind, payload) => {
  const t = stalledChild();
  await step();
  const send = t.surface.contents.send;
  let acknowledge: (() => void) | undefined;
  t.surface.contents.send = (topic: string, value: Record<string, unknown>) => {
    if (topic === "shell.return" && !("cancel" in value) && !acknowledge) acknowledge = () => send(topic, value);
    else send(topic, value);
  };
  t.message("surface.context", { context: { focusComposer: "child" } });
  t.typed("surface.input", { event: { type: "rawKeyDown", keyCode: "Enter" } });
  await step(100);
  t.focused("child");
  t.host.composerWord(t.surface, { kind: "focused", chat: "child" });
  await step();
  expect(acknowledge).toBeTypeOf("function");
  // The child has confirmed focus. Its queue is still busy acknowledging
  // the first Return, so this newly typed action has not reached its page.
  t.typed(kind, payload);
  t.message("surface.context", { context: { focusComposer: null } });
  t.message("surface.focus", { focused: false });
  acknowledge!();
  await step(1000);
  const delivered = t.reached.filter(event => !event.what.startsWith("Emulation."));
  expect(delivered).toEqual(kind === "surface.commit" ? [{ chat: "child", what: "insertText queued after focus" }] : []);
  expect(t.sent.filter(m => m.type === "surface.dropped").map(m => m.gesture)).toEqual(kind === "surface.commit" ? ["key"] : ["key", "key"]);
});

function orders<T>(events: readonly T[]): T[][] {
  if (events.length === 0) return [[]];
  return events.flatMap((event, i) => orders(events.filter((_, j) => i !== j)).map(rest => [event, ...rest]));
}

const actions = [
  { name: "text", type: "surface.commit", data: { text: "sample", seq: 2 }, what: "insertText sample", gesture: "edit" },
  { name: "Return", type: "surface.input", data: { event: { type: "keyDown", keyCode: "Enter" } }, what: "keyDown Enter", gesture: "key" },
  { name: "paste chord", type: "surface.key", data: { key: "v", code: "KeyV", keyCode: 86, modifiers: 4, commands: ["paste"] }, what: "rawKeyDown v", gesture: "key" },
  { name: "paste menu", type: "surface.edit", data: { action: "paste" }, what: "paste", gesture: "edit" },
  { name: "arrow", type: "surface.input", data: { event: { type: "rawKeyDown", keyCode: "Left" } }, what: "rawKeyDown Left", gesture: "key" },
  { name: "marked text", type: "surface.compose", data: { text: "に", start: 1, end: 1, seq: 2 }, what: "imeSetComposition に", gesture: "edit" },
] as const;

function selectionFixture() {
  const t = stalledChild();
  t.surface.contents.paste = () => t.reached.push({ chat: t.front(), what: "paste" });
  const select = () => t.message("surface.context", { context: { focusComposer: "child" } });
  const confirm = () => {
    t.focused("child");
    t.host.composerWord(t.surface, { kind: "focused", chat: "child" });
  };
  const isolated = t.host.isolated;
  t.host.isolated = (surface: unknown, code: string) => code.includes("field.markStart")
    ? Promise.resolve({ start: 0, end: 0, before: "" }) : isolated(surface, code);
  const notices = () => t.sent.filter(m => m.type === "surface.dropped").map(m => m.gesture);
  return { ...t, select, confirm, notices };
}

// Use the shell's selection as the oracle. The fake page intentionally still shows "child" after
// a departure, so a check of the DOM chat alone cannot satisfy these assertions.
const departures = ["clear", "blur", "reenter", "replace", "renderer blur", "reload"] as const;
it.each(actions)("dispatches $name only in its captured selection and accounts for every refused gesture", async action => {
  for (const departure of departures) {
    for (const order of orders(["input", "confirm", "ack", "leave", "timeout"] as const)) {
      const t = selectionFixture();
      await step();
      let visible = 1; // Selection incarnation, even when the same child is picked again.
      const deliveries: Array<[number, string, string]> = [];
      vi.spyOn(t.reached, "push").mockImplementation(event => {
        if (!event.what.startsWith("Emulation.") && !event.what.startsWith("keyUp")) deliveries.push([visible, event.chat, event.what]);
        return deliveries.length;
      });
      let ackReady = false;
      let pending: (() => void) | undefined;
      const send = t.surface.contents.send;
      t.surface.contents.send = (topic: string, payload: Record<string, unknown>) => {
        if (topic === "shell.return" && !("cancel" in payload) && !ackReady) pending = () => send(topic, payload);
        else send(topic, payload);
      };
      t.select();
      // A real queued Return keeps a later, already focused action behind its page acknowledgement.
      t.typed("surface.key", { key: "Enter", code: "Enter", keyCode: 13, modifiers: 4, commands: [] });
      // Straddle the 1.5 s focus deadline without running out the independent Return-ack timer.
      await step(1499);
      for (const event of order) {
        switch (event) {
          case "timeout": await step(2); break;
          case "input": t.typed(action.type, action.data); break;
          case "confirm": t.confirm(); break;
          case "ack": ackReady = true; pending?.(); break;
          case "leave":
            visible = 0;
            if (departure === "replace") {
              // Only window creation is faked. The real open supersedes the old generation at ingress.
              t.host.openPage = async () => {};
              t.message("surface.open", { id: "composer:side#8", width: 400, height: 100, query: { surface: "composer" } });
            } else if (departure === "renderer blur" || departure === "reload") {
              t.focused("");
              visible = 2;
              if (departure === "renderer blur") t.host.composerWord(t.surface, { kind: "blur", chat: "child" });
              else {
                t.reload("child");
                t.host.composerWord(t.surface, { kind: "mounted" });
              }
            } else if (departure === "clear") {
              t.message("surface.context", { context: { focusComposer: null } });
            } else {
              t.message("surface.focus", { focused: false });
              if (departure === "reenter") {
                visible = 2;
                t.focused("child");
                t.select();
              }
            }
            break;
        }
        await step();
      }
      if (departure === "renderer blur" || departure === "reload") {
        t.confirm();
        await step();
      }
      const beforeLeaving = (event: typeof order[number]) => order.indexOf(event) < order.indexOf("leave");
      const timelyFocus = order.indexOf("confirm") < order.indexOf("timeout");
      const firstSent = timelyFocus && beforeLeaving("confirm") && beforeLeaving("ack");
      const secondSelection = ["reenter", "renderer blur", "reload"].includes(departure) && !beforeLeaving("input");
      const fresh = order.indexOf("confirm") < order.indexOf("input");
      // A timely first Return holds the queue for its ack. An expired one is discarded as
      // a burst, so fresh input after late focus only needs an ack for its own Return.
      const needsAck = timelyFocus || action.name === "Return";
      const isText = action.type === "surface.commit";
      const departedDraft = isText && ["clear", "blur"].includes(departure) && beforeLeaving("confirm") && (timelyFocus || fresh);
      const liveOldDocument = departure !== "replace" && departure !== "reload";
      const provedAfterLeaving = timelyFocus || (departure === "reenter" && order.indexOf("leave") < order.indexOf("timeout") && beforeLeaving("input"));
      const oldDraft = isText && liveOldDocument && provedAfterLeaving && (beforeLeaving("input") || ["clear", "blur"].includes(departure));
      const sampleSent = oldDraft || secondSelection || departedDraft || (beforeLeaving("input") && beforeLeaving("confirm")
        && (timelyFocus || fresh) && ((isText && departure !== "replace") || !needsAck || beforeLeaving("ack")));
      const expected = [];
      if (firstSent) expected.push([1, "child", "rawKeyDown Enter"]);
      if (sampleSent) expected.push([isText ? "draft" : secondSelection ? 2 : 1, "child", action.what]);
      const scenario = departure + " / " + order.join(" → ");
      expect(deliveries.map(([selection, chat, what]) => [isText && what === action.what ? "draft" : selection, chat, what]), scenario).toEqual(expected);
      const retiredCold = isText && ["clear", "blur"].includes(departure) && !beforeLeaving("confirm");
      const sameMissedBurst = retiredCold || (beforeLeaving("input") && !fresh && !(beforeLeaving("confirm") && timelyFocus));
      expect(t.notices().sort(), scenario).toEqual([...(firstSent ? [] : ["key"]), ...(sampleSent || sameMissedBurst ? [] : [action.gesture])].sort());
    }
  }
});

it.each(actions)("applies the focus deadline only to the pre-confirmation burst for $name", async action => {
  for (const order of orders(["input", "confirm", "timeout"] as const)) {
    const t = selectionFixture();
    await step();
    t.select();
    await step();
    for (const event of order) {
      if (event === "input") t.typed(action.type, action.data);
      if (event === "confirm") t.confirm();
      await step(event === "timeout" ? 1501 : 0);
    }
    const allowed = order.indexOf("confirm") < order.indexOf("timeout") || order.indexOf("confirm") < order.indexOf("input");
    const deliveries = t.reached.filter(event => !event.what.startsWith("keyUp"));
    expect(deliveries, order.join(" → ")).toEqual(allowed ? [{ chat: "child", what: action.what }] : []);
    expect(t.notices(), order.join(" → ")).toEqual(allowed ? [] : [action.gesture]);
  }
});

it("rechecks the side selection before retrying a command after installing the isolated input script", async () => {
  const t = selectionFixture();
  await step();
  t.select();
  t.confirm();
  await step();
  let installed!: () => void;
  const execute = vi.fn().mockResolvedValueOnce(undefined).mockImplementationOnce(() => new Promise<void>(done => { installed = done; }));
  t.host.isolated = (ShellHost.prototype as any).isolated;
  t.surface.contents.executeJavaScriptInIsolatedWorld = execute;
  t.typed("surface.edit", { action: "undo" });
  await step();
  expect(execute).toHaveBeenCalledTimes(2);
  t.message("surface.focus", { focused: false });
  installed();
  await step();
  expect(execute).toHaveBeenCalledTimes(2);
  expect(t.sent.filter(m => m.type === "surface.dropped").map(m => m.gesture)).toEqual(["edit"]);
});

it("gives the replacement generation its own selection while the old page still has focus", async () => {
  const t = selectionFixture();
  await step();
  t.select();
  t.typed("surface.commit", { text: "old", seq: 1 });
  await step();
  const id = "composer:side#8";
  t.host.openPage = async () => {
    t.host.surfaces.set(id, { ...t.surface, id, fieldHandoff: undefined, confirmed: undefined });
  };
  t.message("surface.open", { id, width: 400, height: 100, query: { surface: "composer" } });
  t.confirm(); // The former page's late focus sees the same child.
  t.message("surface.context", { id, context: { focusComposer: "child" } });
  t.message("surface.commit", { id, chat: "child", text: "new", seq: 1 });
  await step();
  expect(t.reached).toEqual([{ chat: "child", what: "insertText new" }]);
  expect(t.sent.filter(m => m.type === "surface.dropped")).toEqual([{ type: "surface.dropped", id: t.surface.id, gesture: "edit" }]);
});

it.each(["renderer blur", "new document"])("invalidates queued composer input at %s", async (change) => {
  const t = stalledChild();
  await step();
  const send = t.surface.contents.send;
  let acknowledge: (() => void) | undefined;
  let cancelled = false;
  t.surface.contents.send = (topic: string, payload: Record<string, unknown>) => {
    if (topic === "shell.return" && !("cancel" in payload) && !acknowledge) acknowledge = () => send(topic, payload);
    else {
      if (topic === "shell.return" && "cancel" in payload) cancelled = true;
      send(topic, payload);
    }
  };
  t.message("surface.context", { context: { focusComposer: "child" } });
  t.typed("surface.input", { event: { type: "rawKeyDown", keyCode: "Enter" } });
  await step(100);
  t.focused("child");
  t.host.composerWord(t.surface, { kind: "focused", chat: "child" });
  await step();
  expect(acknowledge).toBeTypeOf("function");
  t.typed("surface.key", { key: "v", code: "KeyV", keyCode: 86, modifiers: 4, commands: ["paste"] });
  if (change === "new document") {
    t.reload("child"); // A new document in the same WebContents and wire generation.
    t.host.composerWord(t.surface, { kind: "mounted" });
  } else {
    t.focused("");
    t.host.composerWord(t.surface, { kind: "blur", chat: "child" });
  }
  await step();
  acknowledge!();
  await step(1600);
  expect(t.reached).toEqual([]);
  expect(cancelled).toBe(true);
  expect(t.sent.filter(m => m.type === "surface.dropped").map(m => m.gesture)).toEqual(["key", "key"]);
});

it.each(["clear", "renderer blur", "reload", "reenter", "replace", "destroy"])("accounts for the final IME commit in every Return-ack order at %s", async boundary => {
  for (const order of orders(["commit", "ack", "leave"] as const)) {
    const t = selectionFixture();
    await step();
    t.select();
    t.confirm();
    await step();
    const isolated = t.host.isolated;
    const inserts: Array<{ chat: string; text: string }> = [];
    t.host.isolated = (surface: unknown, code: string) => {
      if (code.includes("field.markStart")) return Promise.resolve({ before: "ab", start: 1, end: 1 });
      const call = /^window\.__cadrega\.field\.insert\((.*)\)$/.exec(code);
      if (call) { inserts.push(JSON.parse(call[1])); return Promise.resolve("applied"); }
      return isolated(surface, code);
    };
    t.typed("surface.compose", { text: "に", start: 1, end: 1, seq: 1 });
    await step();
    let acknowledge!: () => void;
    const send = t.surface.contents.send;
    t.surface.contents.send = (topic: string, payload: Record<string, unknown>) => {
      if (topic === "shell.return" && !("cancel" in payload)) acknowledge = () => send(topic, payload);
      else send(topic, payload);
    };
    t.typed("surface.input", { event: { type: "rawKeyDown", keyCode: "Enter" } });
    await step();
    for (const event of order) {
      if (event === "ack") acknowledge();
      if (event === "commit") t.typed("surface.commit", { text: "日本", seq: 2 });
      if (event === "leave") {
        if (boundary === "clear" || boundary === "reenter") t.message("surface.context", { context: { focusComposer: null } });
        if (boundary === "reenter") t.select();
        if (boundary === "renderer blur") { t.focused(""); t.host.composerWord(t.surface, { kind: "blur", chat: "child" }); }
        if (boundary === "reload") t.reload("child");
        if (boundary === "replace") {
          t.host.openPage = async () => {};
          t.message("surface.open", { id: "composer:side#8", width: 400, height: 100, query: { surface: "composer" } });
        }
        if (boundary === "destroy") { t.surface.contents.isDestroyed = () => true; t.host.surfaces.delete(t.surface.id); }
      }
      await step();
    }
    const beforeLeave = (e: "ack" | "commit") => order.indexOf(e) < order.indexOf("leave");
    const draftTaken = !["replace", "destroy"].includes(boundary) || (beforeLeave("ack") && beforeLeave("commit"));
    expect(inserts.map(a => [a.chat, a.text]), order.join(" → ")).toEqual(draftTaken ? [["child", "日本"]] : []);
    expect(t.notices()).toEqual([...(beforeLeave("ack") ? [] : ["key"]), ...(draftTaken ? [] : ["edit"])]);
  }
});

it.each(["still focused", "shell blur", "renderer blur", "reload"])("commits marked text once to its child draft after %s", async boundary => {
  const t = selectionFixture();
  await step();
  t.select();
  t.confirm();
  await step();
  const isolated = t.host.isolated;
  const inserts: unknown[] = [];
  t.host.isolated = (surface: unknown, code: string) => {
    if (code.includes("field.markStart")) return Promise.resolve({ before: "aXYb", start: 1, end: 3 });
    const call = /^window\.__cadrega\.field\.insert\((.*)\)$/.exec(code);
    if (call) { inserts.push(JSON.parse(call[1])); return Promise.resolve("applied"); }
    return isolated(surface, code);
  };
  t.typed("surface.compose", { text: "に", start: 1, end: 1, seq: 1 });
  await step();
  if (boundary === "shell blur") t.message("surface.focus", { focused: false });
  if (boundary === "renderer blur") { t.focused(""); t.host.composerWord(t.surface, { kind: "blur", chat: "child" }); }
  if (boundary === "reload") t.reload("child");
  t.typed("surface.commit", { text: "日本", seq: 2 });
  await step();
  expect(inserts).toEqual([{ chat: "child", text: "日本", draft: true, mark: { before: "aXYb", start: 1, end: 3, text: "に" } }]);
  expect(t.reached.some(e => e.what === "insertText 日本")).toBe(false);
  expect(t.notices()).toEqual([]);
});

it("names the refusal if the original side page was destroyed before its draft commit could dispatch", async () => {
  const t = selectionFixture();
  await step();
  t.select();
  t.confirm();
  await step();
  let unblock!: () => void;
  t.host.queue.push(t.surface.id, "test", () => new Promise<void>(done => { unblock = done; }));
  t.typed("surface.commit", { text: "original", seq: 1 });
  t.surface.contents.isDestroyed = () => true;
  t.host.surfaces.delete(t.surface.id);
  unblock();
  await step();
  expect(t.reached).toEqual([]);
  expect(t.notices()).toEqual(["edit"]);
});

it("keeps the side IME's final text after a provisional replacement was refused", async () => {
  const t = selectionFixture();
  await step();
  t.select(); t.confirm();
  await step();
  t.typed("surface.compose", { text: "に", start: 1, end: 1, replace: [0, 2], field: 4, was: "ab", seq: 1 });
  t.typed("surface.commit", { text: "日本", seq: 2 });
  await step();
  expect(t.reached).toEqual([{ chat: "child", what: "insertText 日本" }]);
  expect(t.notices()).toEqual(["replace"]);
});

// For a differential run, materialize the reference beside its imports with
// git show 692717a2:apps/desktop/shell-host.ts > apps/desktop/comparison-base-692717a2.ts
// and run this file. The normal suite also runs in a source archive without Git history.
const reference = import.meta.glob<{ ShellHost: typeof ShellHost }>("./comparison-base-692717a2.ts");
const loadReference = reference["./comparison-base-692717a2.ts"];
if (loadReference) it.each(actions)("ordinary $name matches the main-line helper after every event", async action => {
  const { ShellHost: mainLine } = await loadReference();
  for (const departure of [...departures, "switch C", "switch A"]) {
    for (const order of orders(["input", "confirm", "ack", "leave", "timeout"] as const)) {
      const runs = [mainLine, ShellHost].map(implementation => {
        const t = fixture("composer#1", implementation);
        t.switchTo("B");
        let ready = false;
        let pending: (() => void) | undefined;
        const send = t.surface.contents.send;
        t.surface.contents.send = (topic: string, payload: Record<string, unknown>) => {
          if (!ready && topic === "shell.return" && !("cancel" in payload)) pending = () => send(topic, payload);
          else send(topic, payload);
        };
        t.surface.contents.paste = () => t.reached.push({ chat: t.front(), what: "paste" });
        return { ...t, ack: () => { ready = true; pending?.(); } };
      });
      await step();
      for (const t of runs) t.typed("surface.key", { key: "Enter", code: "Enter", keyCode: 13, modifiers: 4, commands: [] });
      for (const event of order) {
        for (const t of runs) {
          if (event === "ack") t.ack();
          if (event === "input") t.typed(action.type, action.data);
          if (event === "confirm") t.host.composerWord(t.surface, { kind: "focused", chat: "B" });
          if (event !== "leave") continue;
          switch (departure) {
            case "clear": t.message("surface.context", { context: { focusComposer: null } }); break;
            case "blur": t.message("surface.focus", { focused: false }); break;
            case "reenter":
              t.message("surface.focus", { focused: false });
              t.message("surface.focus", { focused: true });
              break;
            case "replace":
              t.host.openPage = async () => {};
              t.message("surface.open", { id: "composer#2", width: 400, height: 100, query: { surface: "composer" } });
              break;
            case "renderer blur": t.host.composerWord(t.surface, { kind: "blur", chat: "B" }); break;
            case "reload": t.reload("B"); t.host.composerWord(t.surface, { kind: "mounted" }); break;
            case "switch C": t.switchTo("C"); break;
            case "switch A": t.switchTo("A"); break;
          }
        }
        await step(event === "timeout" ? 1501 : 0);
        const observed = runs.map(t => [t.reached, t.sent, t.expectations(), t.surface.seq]);
        expect(observed[1], departure + " / " + order.join(" → ")).toEqual(observed[0]);
      }
    }
  }
});
