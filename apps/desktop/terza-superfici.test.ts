import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("node:fs/promises", async (original) => ({ ...await original<typeof import("node:fs/promises")>(), writeFile: vi.fn(async () => {}) }));
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {} }));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
import { ShellHost } from "./shell-host";
import { SurfaceQueue } from "./surface-queue";
import { pageEdit } from "./composer-page-fake";
import { inputPage } from "./input-page-fake";

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const step = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

// No ShellHost constructor, windows, sockets, or renderer. Actual receive/handle/probe and queue;
// only Electron's edges are faked, with replies whose timing the test controls.
const composer = (front: string, generation: number) => ({ front, generation, chats: [{ conversation: front, width: 600, height: 300 }], zoom: 1 });
function fixture(realProbe = false) {
  const host = Object.create(ShellHost.prototype) as any;
  const sent: any[] = [], calls: any[] = [], contexts: any[] = [], logs: string[] = [];
  const surface: any = {
    id: "composer#1", kind: "page", size: { width: 600, height: 300 }, seq: 0, epoch: 0, revision: 0,
    context: { composer: composer("A", 1), overlay: { kind: "usage" } }, devtools: true, watching: {},
    // ADAPTED (42b70ee8 review): the page has said it has chat A in front, as after its first context.
    confirmed: "A",
    contents: { isDestroyed: () => false, isLoading: () => false, getZoomFactor: () => 1,
      // ADAPTED (5b42e6d0 review): a Return to expect (return-guard.ts), which the page says it expects.
      invalidate() {}, send(channel: string, context: any) { if (channel === "shell.return") return host.returnWord(surface, { kind: "expecting", ticket: context.ticket }); contexts.push(context); },
      executeJavaScriptInIsolatedWorld: vi.fn(() => new Promise(() => {})),
    },
  };
  host.surfaces = new Map([[surface.id, surface]]); host.overs = new Map(); host.choosing = new Set();
  host.say = (m: any) => sent.push(m);
  host.queue = new SurfaceQueue({ holdMs: 2000, held: (id, _type, ms) => host.say({ type: "surface.held", id, ms }), log: l => logs.push(l) });
  if (!realProbe) host.probe = () => {};
  host.devtools = async (_surface: any, method: string, params: any) => { calls.push({ method, ...params, context: { ...surface.context } }); };
  host.intercept = async () => { surface.intercepted = true; };
  host.watch = async () => { surface.watching = {}; };
  host.letGo = () => { surface.intercepted = false; surface.watching = null; };
  // ADAPTED (6cb09c1f review): text and Edit commands for the composer's page are calls naming
  // their chat (shell-input.ts `field.insert`, `field.edit`), applied by the page for its chat in
  // front: recorded as the protocol's insertText (or the command) was.
  host.isolated = async (_s: any, code: string) => pageEdit(code, (surface.context.composer as any)?.front, (what: string) => calls.push(what.startsWith("insertText ") ? { method: "Input.insertText", text: what.slice(11), context: { ...surface.context } } : { method: what, context: { ...surface.context } })); host.caret = async () => null;
  // Contract B: the native writer stamps all messages and advances at each new context.
  let wireEpoch = 0;
  // ADAPTED (42b70ee8 review): the keyboard's messages name the chat the shell last told the
  // composer's page to have in front, as helper.rs `wire` names them (`set_chat`).
  let wireChat = "A";
  const typed = (type: string, data: any) =>
    ["surface.key", "surface.commit", "surface.compose", "surface.edit"].includes(type) || (type === "surface.input" && ["rawKeyDown", "keyDown", "keyUp", "char"].includes(data?.event?.type));
  const send = (type: string, data: any = {}) => {
    if (type === "surface.context") {
      wireEpoch++;
      if (typeof data?.context?.composer?.front === "string") wireChat = data.context.composer.front;
    }
    host.receive(JSON.stringify({ type, id: surface.id, epoch: wireEpoch, ...(typed(type, data) ? { chat: wireChat } : {}), ...data }));
  };
  const key = (name = "Escape") => send("surface.key", { key: name, code: name, keyCode: 27, modifiers: 0, commands: [] });
  return { host, surface, sent, calls, contexts, logs, send, key };
}



it("review3: a field changed before replacement is left untouched", () => {
  const page = inputPage(), a = page.add("abc"), b = page.add("DEF");
  page.focus(a); const element = page.field.now().element;
  page.focus(b);
  expect(page.field.replace({ element, start: 0, end: 2, was: "ab", text: "X", until: Date.now() + 800 })).toBe(false);
  expect([a.value, b.value]).toEqual(["abc", "DEF"]);
});

it("review3: a changed range is left untouched", () => {
  const page = inputPage(), a = page.add("abc");
  page.focus(a); const element = page.field.now().element;
  a.value = "zzz";
  expect(page.field.replace({ element, start: 0, end: 2, was: "ab", text: "X", until: Date.now() + 800 })).toBe(false);
  expect(a.value).toBe("zzz");
});

it.each([[0, "Xabc"], [1, "aXbc"], [3, "abcX"]])("review3: an empty range at %i inserts at that exact point", (at, expected) => {
  const page = inputPage(), a = page.add("abc");
  page.focus(a); const element = page.field.now().element;
  expect(page.field.replace({ element, start: at, end: at, was: "", text: "X", until: Date.now() + 800 })).toBe(true);
  expect(a.value).toBe(expected);
});

it.each([[0, 4], [4, 4], [2, 1]])("review3: invalid range %i..%i changes neither text nor selection", (start, end) => {
  const page = inputPage(), a = page.add("abc");
  page.focus(a); const element = page.field.now().element;
  expect(page.field.replace({ element, start, end, was: null, text: "X", until: Date.now() + 800 })).toBe(false);
  expect([a.value, a.selectionStart, a.selectionEnd]).toEqual(["abc", 3, 3]);
});

it("review3: an expired page call changes neither text nor selection", () => {
  const page = inputPage(), a = page.add("abc");
  page.focus(a); const element = page.field.now().element;
  expect(page.field.replace({ element, start: 0, end: 2, was: "ab", text: "X", until: Date.now() - 1 })).toBe(false);
  expect([a.value, a.selectionStart, a.selectionEnd]).toEqual(["abc", 3, 3]);
});

it("review3: a timed-out acknowledgement must not invite retry of text already inserted", async () => {
  const t = fixture(), page = inputPage(), a = page.add("abc");
  page.focus(a); const field = page.field.now().element;
  t.host.isolated = (_s: any, code: string) => new Promise(resolve => {
    setTimeout(() => {
      const result = page.execute(code); // Executed before deadline, response delivered later.
      setTimeout(() => resolve(result), 800);
    }, 100);
  });
  t.send("surface.commit", { text: "X", replace: [1, 1], field, was: "", seq: 1 });
  await step(850);
  expect(a.value).toBe("aXbc");
  expect(t.sent.filter(m => m.type === "surface.dropped")).toEqual([]);
  await step(100);
});

it("review3: IME cannot insert into a field focused while its selection answer returns", async () => {
  const t = fixture(), page = inputPage(), a = page.add("abc"), b = page.add("DEF");
  page.focus(a); const field = page.field.now().element;
  t.host.isolated = (_s: any, code: string) => {
    const result = page.execute(code); // Real field.replace checks A and selects [0,2].
    return new Promise(resolve => setTimeout(() => resolve(result), 100));
  };
  t.host.devtools = async (_s: any, method: string, p: any) => {
    if (method === "Input.imeSetComposition") page.insert(p.text);
  };
  t.send("surface.compose", { text: "に", start: 1, end: 1, replace: [0, 2], field, was: "ab", seq: 1 });
  await step(50); page.focus(b); // A page's timer/focus handler; no native queue message needed.
  await step(60);
  expect(b.value).toBe("DEF");
});

it("review3: IME cannot replace a changed selection while its answer returns", async () => {
  const t = fixture(), page = inputPage(), a = page.add("abc");
  page.focus(a); const field = page.field.now().element;
  t.host.isolated = (_s: any, code: string) => {
    const result = page.execute(code);
    return new Promise(resolve => setTimeout(() => resolve(result), 100));
  };
  t.host.devtools = async (_s: any, method: string, p: any) => {
    if (method === "Input.imeSetComposition") page.insert(p.text);
  };
  t.send("surface.compose", { text: "に", start: 1, end: 1, replace: [0, 2], field, was: "ab", seq: 1 });
  await step(50); a.setSelectionRange(3, 3); // Page's selectionchange handler or timer.
  await step(60);
  expect(a.value).not.toBe("abcに");
});
