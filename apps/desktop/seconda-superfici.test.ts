import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("node:fs/promises", async (original) => ({ ...await original<typeof import("node:fs/promises")>(), writeFile: vi.fn(async () => {}) }));
import { statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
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
function deferred<T = void>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { resolve, promise }; }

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


it.each(["new", "new:1", "ordinary"])("Panoramica keeps %s drawing through blur and ends its preview on landing", async (front) => {
  const t = fixture();
  const invalidate = vi.fn();
  t.surface.contents.invalidate = invalidate;
  t.surface.contents.debugger = { sendCommand: vi.fn(async () => {}) };
  t.host.letGo = (ShellHost.prototype as any).letGo;
  t.surface.context.composer = composer(front, 1);
  t.surface.confirmed = front;
  if (front !== "new:1") {
    t.send("surface.focus", { focused: true });
    await step();
  }
  t.send("surface.context", { context: { composerPreview: true } });
  if (front !== "new:1") t.send("surface.focus", { focused: false });
  await step();
  const emulation = () => t.calls.filter(c => c.method === "Emulation.setFocusEmulationEnabled").map(c => c.enabled);
  expect(emulation()).toEqual([true]);
  expect(invalidate).toHaveBeenCalled();
  if (front !== "new:1") expect(t.surface.watching).toBeNull();
  t.send("surface.context", { context: { composerPreview: false } });
  await step();
  expect(emulation()).toEqual([true, false]);
  expect(t.surface.devtools).toBe(false);
});

it("review2: missing epoch is rejected instead of authorizing input in the current chat", async () => {
  const t = fixture();
  t.send("surface.context", { context: { composer: composer("B", 2) } }); await step();
  t.host.receive(JSON.stringify({ type: "surface.commit", id: t.surface.id, text: "old text without epoch", seq: 2 }));
  await step();
  expect(t.calls.filter(c => c.method === "Input.insertText")).toEqual([]);
});

it("review2: missing epoch cannot overwrite the latest context", async () => {
  const t = fixture();
  t.send("surface.context", { context: { composer: composer("B", 2) } }); await step();
  t.host.receive(JSON.stringify({ type: "surface.context", id: t.surface.id, context: { composer: composer("A", 1) } }));
  await step();
  expect(t.surface.context.composer.front).toBe("B");
});

// Adapted (round 3, and onto the real `field.replace` in round 4, through the review's
// input-page-fake.ts): a replacement is one call in the page, not a field read then a selection;
// past 800 ms nothing is inserted in its stead. The review's assertion that no late selection
// follows newer text stays; its expectation that «prima» is inserted (at the caret) after a read
// that timed out is now the opposite. An answer merely late is no refusal (no notice at 900 ms);
// the page running the call after its deadline refuses it, and the person is told then.
it("review2: an expired field read must not issue a late selection after newer text", async () => {
  const t = fixture(), page = inputPage(), a = page.add("abc"), asked: string[] = [];
  page.focus(a);
  const field = page.field.now().element;
  // ADAPTED (6cb09c1f review): the plain text after it is the page's own call, answered at once.
  const edits = t.host.isolated;
  t.host.isolated = (s: any, code: string) => {
    if (/field\.(insert|edit)\(/.test(code)) return edits(s, code);
    asked.push(code);
    // The page runs the call at 1 s, past its deadline: the real function refuses it.
    return new Promise((done) => setTimeout(() => done(page.execute(code)), 1000));
  };
  t.send("surface.commit", { text: "prima", replace: [0, 2], field, was: "ab", seq: 1 });
  t.send("surface.commit", { text: "seconda", seq: 2 });
  await step(900);
  // No insertion at the caret in its stead: only the later text is given; nothing said yet.
  expect(t.calls.filter(c => c.method === "Input.insertText").map(c => c.text)).toEqual(["seconda"]);
  expect(t.sent.filter(m => m.type === "surface.dropped")).toEqual([]);
  await step(200);
  // The page ran it late and changed nothing; refused for certain, the person is told now.
  expect([a.value, a.selectionStart, a.selectionEnd]).toEqual(["abc", 3, 3]);
  expect(t.sent.filter(m => m.type === "surface.dropped")).toEqual([{ type: "surface.dropped", id: t.surface.id, gesture: "replace" }]);
  // This selection would select the new text in the same field, after both commits.
  expect(asked).toHaveLength(1);
  expect(t.calls.filter(c => c.method === "Input.insertText").map(c => c.text)).toEqual(["seconda"]);
});

// Adapted (round 3, and onto the real `field.replace` in round 4): the page itself checks, selects
// and replaces in one call. The review's expectation «Xc», never «abcX», holds for a page that
// runs it in time; a page running it after 800 ms changes nothing (its deadline passed) and the
// person is told, never an insertion at the caret.
it("review2: a replacement delayed beyond 800ms must replace the requested range", async () => {
  const run = async (delay: number) => {
    const t = fixture(), page = inputPage(), a = page.add("abc");
    page.focus(a);
    const field = page.field.now().element;
    t.host.isolated = (_s: any, code: string) => new Promise((done) => setTimeout(() => done(page.execute(code)), delay));
    t.host.devtools = async (_s: any, method: string, p: any) => { if (method === "Input.insertText") page.insert(p.text); };
    t.send("surface.commit", { text: "X", replace: [0, 2], field, was: "ab", seq: 1 });
    await step(1000);
    return { text: a.value, told: t.sent.filter(m => m.type === "surface.dropped").map(m => m.gesture) };
  };
  expect(await run(100)).toEqual({ text: "Xc", told: [] });
  expect(await run(900)).toEqual({ text: "abc", told: ["replace"] });
});

it("review2: focus interception awaiting its script cannot resume after blur", async () => {
  const t = fixture(), installed = deferred<any>();
  const calls: any[] = [];
  t.surface.watching = null;
  t.surface.contents.getURL = () => "https://app.invalid/";
  t.surface.contents.isLoadingMainFrame = () => false;
  t.surface.contents.debugger = { on() {}, off() {}, sendCommand: async (method: string, p: any) => { calls.push({ method, ...p }); } };
  t.host.devtools = async (_s: any, method: string, p: any) => { calls.push({ method, ...p }); };
  t.host.isolated = () => installed.promise;
  t.host.intercept = (ShellHost.prototype as any).intercept;
  t.host.letGo = (ShellHost.prototype as any).letGo;
  t.send("surface.focus", { focused: true }); await step();
  t.send("surface.focus", { focused: false }); await step();
  const afterBlur = calls.length;
  installed.resolve(true); await step();
  expect(calls.slice(afterBlur).filter(c => (c.method === "Input.setInterceptDrags" || c.method === "Page.setInterceptFileChooserDialog") && c.enabled)).toEqual([]);
});

it("review2: old-epoch blur cannot release a current-epoch focused field", async () => {
  const t = fixture();
  t.send("surface.context", { context: { composer: composer("B", 2) } });
  t.send("surface.focus", { focused: true }); await step();
  t.send("surface.focus", { focused: false, epoch: 0 }); await step();
  expect(t.surface.intercepted).toBe(true);
});

it("review2: repaint diagnostics respect the declared 200-line lifetime cap", () => {
  const t = fixture();
  t.surface.window = { isDestroyed: () => false, isVisible: () => true, setContentSize() {} };
  t.host.poll = () => {};
  const warn = vi.mocked(console.warn); warn.mockClear();
  for (let i = 0; i < 250; i++) (ShellHost.prototype as any).repaint.call(t.host, t.surface, { width: 600, height: 300, revision: i });
  // 200 diagnostic lines plus at most one message announcing suppression.
  expect(warn.mock.calls.length).toBeLessThanOrEqual(201);
});

// The identity of the folder the still is in, as the shell sends it (the helper checks it before writing).
const tmpIdentity = (() => {
  const seen = statSync("/tmp", { bigint: true });
  return `${seen.dev}:${seen.ino}`;
})();
it("review2: a late capture must not overwrite a newer still at the same path", async () => {
  const t = fixture(), old = deferred<any>(), writes: string[] = [];
  // This is the same reusable per-surface path as Surfaces::still_path/rest, no file is written.
  vi.mocked(writeFile).mockImplementation(async (_path, data) => { writes.push(String(data)); });
  t.surface.contents.capturePage = vi.fn()
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce({ toPNG: () => Buffer.from("new frame") });
  t.send("surface.capture", { path: "/tmp/cadrega-review-still-not-written.png", folder: tmpIdentity });
  t.send("surface.capture", { path: "/tmp/cadrega-review-still-not-written.png", folder: tmpIdentity });
  await step(1600);
  expect(writes).toEqual(["new frame"]);
  old.resolve({ toPNG: () => Buffer.from("old frame") }); await step();
  expect(writes.at(-1)).toBe("new frame");
});
