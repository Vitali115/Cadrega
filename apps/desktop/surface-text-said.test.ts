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


/** The page answers `field.insert` with `answer` (now, or once `release` is called). */
function answering(t: ReturnType<typeof fixture>, answer: string, held = false) {
  let release = () => {};
  t.host.isolated = (_s: any, code: string) => {
    if (!/field\.insert\(/.test(code)) return Promise.resolve(t.front());
    return new Promise<string>((done) => (held ? (release = () => done(answer)) : done(answer)));
  };
  return () => release();
}
const notices = (t: ReturnType<typeof fixture>) => t.sent.filter((m: any) => m.type === "surface.dropped");

it("text the page takes in no field is dropped with the notice", async () => {
  const t = fixture();
  answering(t, "nothing");
  t.typed("surface.commit", { text: "e", seq: 1 });
  await step();
  expect(notices(t)).toEqual([{ type: "surface.dropped", id: "composer#1", gesture: "edit" }]);
});

it("text taken in no field, answered after the bound, is said then", async () => {
  const t = fixture();
  const release = answering(t, "nothing", true);
  t.typed("surface.commit", { text: "e", seq: 1 });
  await step(900);
  expect(notices(t)).toEqual([]);
  release();
  await step();
  expect(notices(t)).toHaveLength(1);
});

it("text for a read-only field (a message going) changes nothing and says nothing", async () => {
  const t = fixture();
  answering(t, "read-only");
  t.typed("surface.commit", { text: "e", seq: 1 });
  await step();
  expect(notices(t)).toEqual([]);
  expect(t.reached).toEqual([]);
});

it("text made for a state the page has left is dropped with the notice", async () => {
  const t = fixture();
  t.switchTo("B");
  await step();
  // Made in the state before the switch (epoch 0), arriving once the page is in the next.
  t.host.receive(JSON.stringify({ type: "surface.commit", id: "composer#1", epoch: 0, chat: "A", text: "x", seq: 1 }));
  await step();
  expect(notices(t)).toEqual([{ type: "surface.dropped", id: "composer#1", gesture: "edit" }]);
  expect(t.reached.filter((x) => x.what.includes("x"))).toEqual([]);
});

/** What the page was asked (its isolated calls), answered as the real page would for A in front. */
function asked(t: ReturnType<typeof fixture>) {
  const calls: string[] = [];
  const raw: string[] = [];
  t.host.isolated = (_s: any, code: string) => {
    calls.push(code.replace(/^window\.__cadrega\.field\./, ""));
    return Promise.resolve(/field\.(insert|edit|delete)\(/.test(code) ? "applied" : t.front());
  };
  t.host.devtools = async (_s: any, method: string, p: any) => void raw.push(`${method} ${p.key ?? ""}`);
  t.surface.contents.sendInputEvent = (e: any) => raw.push(`sendInputEvent ${e.type} ${e.keyCode}`);
  return { calls, raw };
}

it("Backspace, Delete and ⌥⌫ in the composer's page are calls naming their chat, never the raw key", async () => {
  const t = fixture();
  const { calls, raw } = asked(t);
  t.typed("surface.input", { event: { type: "rawKeyDown", keyCode: "Backspace", modifiers: [] } });
  t.typed("surface.input", { event: { type: "keyUp", keyCode: "Backspace", modifiers: [] } });
  t.typed("surface.input", { event: { type: "rawKeyDown", keyCode: "Delete", modifiers: [] } });
  t.typed("surface.input", { event: { type: "rawKeyDown", keyCode: "Backspace", modifiers: ["alt"] } });
  await step();
  expect(calls.map((c) => JSON.parse(c.slice(c.indexOf("(") + 1, -1)))).toMatchObject([
    { chat: "A", key: "Backspace", direction: "backward", granularity: null },
    { chat: "A", key: "Delete", direction: "forward", granularity: null },
    { chat: "A", key: "Backspace", direction: "backward", granularity: "word", alt: true },
  ]);
  expect(raw).toEqual([]);
});

it("⌘Z, ⇧⌘Z, ⌘A and the deleting shortcuts are named calls; the caret's shortcuts stay keys", async () => {
  const t = fixture();
  const { calls, raw } = asked(t);
  t.typed("surface.key", { key: "z", code: "KeyZ", keyCode: 90, modifiers: 4, commands: ["undo"] });
  t.typed("surface.key", { key: "z", code: "KeyZ", keyCode: 90, modifiers: 12, commands: ["redo"] });
  t.typed("surface.key", { key: "a", code: "KeyA", keyCode: 65, modifiers: 4, commands: ["selectAll"] });
  t.typed("surface.key", { key: "Backspace", code: "Backspace", keyCode: 8, modifiers: 4, commands: ["deleteToBeginningOfLine"] });
  t.typed("surface.key", { key: "k", code: "KeyK", keyCode: 75, modifiers: 2, commands: ["deleteToEndOfParagraph"] });
  t.typed("surface.key", { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37, modifiers: 4, commands: ["moveToLeftEndOfLine"] });
  await step();
  expect(calls).toEqual([
    'edit({"chat":"A","action":"undo"})',
    'edit({"chat":"A","action":"redo"})',
    'edit({"chat":"A","action":"selectAll"})',
    'delete({"chat":"A","key":"Backspace","direction":"backward","granularity":"lineboundary","meta":true,"ctrl":false,"alt":false,"shift":false})',
    'delete({"chat":"A","key":"k","direction":"forward","granularity":"paragraphboundary","meta":false,"ctrl":true,"alt":false,"shift":false})',
  ]);
  expect(raw).toEqual(["Input.dispatchKeyEvent ArrowLeft", "Input.dispatchKeyEvent ArrowLeft"]);
});

it("a deleting key whose page cannot answer is said as unanswered, and never sent again", async () => {
  const t = fixture();
  let asks = 0;
  t.host.isolated = () => (asks++, Promise.resolve(null));
  t.typed("surface.input", { event: { type: "rawKeyDown", keyCode: "Backspace", modifiers: [] } });
  await step(3000);
  expect(asks).toBe(1);
  expect(notices(t)).toEqual([{ type: "surface.dropped", id: "composer#1", gesture: "unanswered" }]);
});

// With no composer meant to show the shell sends no call at all (keyboard.rs): a call that
// reached the page had a target in the shell. A page that still answers «hidden» (its layout not
// yet caught up after the card was opened again) drops the text, and that is said (Sol's second
// check of 03ac2a3a; this case expected silence before).
it("text the page drops because it still holds its composer for hidden: nothing typed, and said", async () => {
  const t = fixture();
  answering(t, "hidden");
  t.typed("surface.commit", { text: "e", seq: 1 });
  await step(3000);
  expect(notices(t)).toEqual([{ type: "surface.dropped", id: "composer#1", gesture: "edit" }]);
});
