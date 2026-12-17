import { afterEach, beforeEach, expect, it, vi } from "vitest";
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

it("review: a healthy slow response at 1.9s preserves keyboard and IME order", async () => {
  const t = fixture(), delayed = deferred<any>(); t.host.isolated = () => delayed.promise;
  t.send("surface.caret"); t.key("Enter"); t.send("surface.compose", { text: "か", start: 0, end: 1, seq: 1 }); t.send("surface.commit", { text: "漢", seq: 2 });
  await step(1900); delayed.resolve(null); await step();
  expect(t.calls.map(c => c.type ?? c.method)).toEqual(["rawKeyDown", "keyUp", "Input.imeSetComposition", "Input.insertText"]);
  expect(t.surface.seq).toBe(2); expect(t.sent.some(x => x.type === "surface.held")).toBe(false);
});

it("review: an older queued context cannot overwrite the latest context after a live 1.9s response", async () => {
  const t = fixture(), delayed = deferred<any>(); t.host.isolated = () => delayed.promise;
  t.send("surface.caret"); t.send("surface.context", { context: { composer: composer("A", 2) } });
  await step(300); t.send("surface.context", { context: { composer: composer("B", 3) } });
  expect(t.surface.context.composer.front).toBe("B");
  await step(1600); delayed.resolve(null); await step();
  expect(t.surface.context.composer.front).toBe("B");
});

it("review: an Escape queued for Usage cannot reach a newer viewer when the response arrives at 1.9s", async () => {
  const t = fixture(), delayed = deferred<any>(); t.host.isolated = () => delayed.promise;
  t.send("surface.caret"); t.key();
  await step(300); t.send("surface.context", { context: { overlay: { kind: "image" } } });
  await step(1600); delayed.resolve(null); await step();
  expect(t.calls.filter(c => c.type === "rawKeyDown" && c.context.overlay?.kind === "image")).toEqual([]);
});

it("review: text kept behind a dead response cannot be inserted in a different chat", async () => {
  const t = fixture(); t.host.isolated = () => new Promise(() => {});
  t.send("surface.caret"); t.send("surface.commit", { text: "testo destinato ad A", seq: 1 });
  await step(300); t.send("surface.context", { context: { composer: composer("B", 3) } });
  await step(1800);
  expect(t.calls.filter(c => c.method === "Input.insertText" && c.context.composer.front === "B")).toEqual([]);
});

// Adapted (round 3, and onto the real `field.replace` in round 4, through input-page-fake.ts):
// `select()` is gone; a replacement is one call in the page, which here runs it after 2.1 s, past
// its deadline. As before, older text is never inserted after newer text and the IME sequence
// never goes back; but «prima», whose replacement got no answer in 800 ms, is no longer inserted
// at the caret in its stead (expected ["prima", "seconda"] before, ["seconda"] now).
it("review: a timed-out selection cannot insert older text after a newer commit or regress the IME sequence", async () => {
  const t = fixture(), page = inputPage(), a = page.add("abc");
  page.focus(a);
  const field = page.field.now().element;
  // ADAPTED (6cb09c1f review): the plain text after it is the page's own call, answered at once.
  const edits = t.host.isolated;
  t.host.isolated = (s: any, code: string) => (/field\.(insert|edit)\(/.test(code) ? edits(s, code) : new Promise((done) => setTimeout(() => done(page.execute(code)), 2100)));
  t.send("surface.commit", { text: "prima", replace: [0, 0], field, was: "", seq: 1 });
  t.send("surface.commit", { text: "seconda", seq: 2 });
  await step(2200);
  expect.soft(t.calls.filter(c => c.method === "Input.insertText").map(c => c.text)).toEqual(["seconda"]);
  expect(a.value).toBe("abc");
  expect(t.surface.seq).toBe(2);
});

it("review: a late blur answer cannot tear down a newer focus and field watch", async () => {
  const t = fixture(), blurred = deferred();
  t.host.devtools = async (_s: any, method: string, p: any) => { if (method === "Emulation.setFocusEmulationEnabled" && !p.enabled) await blurred.promise; };
  t.send("surface.focus", { focused: false }); t.send("surface.focus", { focused: true });
  await step(2100); expect(t.surface.intercepted).toBe(true);
  blurred.resolve(); await step();
  expect.soft(t.surface.intercepted).toBe(true); expect(t.surface.watching).not.toBeNull();
});

it("review: a draw probe begun before a new context cannot acknowledge that newer context", async () => {
  const t = fixture(true), old = deferred<any>();
  t.surface.contents.executeJavaScriptInIsolatedWorld.mockReturnValueOnce(old.promise);
  t.host.probe(t.surface);
  t.send("surface.context", { context: { overlay: { kind: "image" } } }); await step();
  old.resolve({ w: 600, h: 300, html: "rgba(0,0,0,0)", body: "rgba(0,0,0,0)" }); await step();
  // The second probe has not answered: no frame of the new context has been confirmed.
  expect(t.surface.contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(2);
  expect(t.sent.filter(x => x.type === "surface.drawn")).toEqual([]);
});

it("review: a draw answer arriving after its 1.5s deadline is ignored", async () => {
  const t = fixture(true), delayed = deferred<any>();
  t.surface.contents.executeJavaScriptInIsolatedWorld.mockReturnValueOnce(delayed.promise);
  t.host.probe(t.surface); await step(1600);
  delayed.resolve({ w: 600, h: 300, html: "rgb(255,255,255)", body: "rgba(0,0,0,0)" }); await step();
  expect(t.sent.filter(x => x.type === "surface.drawn")).toEqual([]);
});

// Edit-menu actions are input too: they currently escape the stale-key filter.
it("review: an old menu edit cannot run in a different chat after a queue timeout", async () => {
  const t = fixture(), edits: string[] = [];
  t.host.isolated = () => new Promise(() => {});
  t.surface.contents.paste = () => edits.push(t.surface.context.composer.front);
  t.send("surface.caret"); t.send("surface.edit", { action: "paste" });
  await step(300); t.send("surface.context", { context: { composer: composer("B", 3) } });
  await step(1800);
  expect(edits).not.toContain("B");
});

function openingTab(contextId = 987) {
  const t = fixture(true);
  t.host.surfaces.clear();
  Object.assign(t.surface, {
    id: "tab:home#3", context: {}, ready: false, painted: false, said: 0,
    window: { isVisible: () => true, isDestroyed: () => false },
  });
  t.host.surfaces.set(t.surface.id, t.surface);
  t.host.remote = { contextId: vi.fn(() => contextId), accessibilityToken: () => null };
  return t;
}

it("a first tab paint publishes its layers immediately and probes only the final opening context", async () => {
  const t = openingTab();
  t.send("surface.context", { context: { visible: false } });
  t.send("surface.context", { context: { visible: true } });
  await step();
  expect(t.surface.contents.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
  t.surface.contents.executeJavaScriptInIsolatedWorld.mockResolvedValue({ w: 600, h: 300, html: "", body: "" });
  t.surface.painted = true;
  t.host.poll();
  t.host.readLayers(t.surface);
  expect(t.sent.map(x => x.type)).toEqual(["surface.layers", "surface.ready"]);
  await step();
  expect(t.sent[2]).toMatchObject({ type: "surface.drawn", epoch: 2, revision: 0, width: 600, height: 300 });
  await step(300);
  expect(t.sent).toHaveLength(3);
  expect(t.surface.contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(1);
});

it("a late layer uses the regular poll and still respects content gates and the surface generation", async () => {
  const t = openingTab(0);
  t.surface.painted = true;
  t.host.poll();
  t.host.readLayers(t.surface);
  expect(t.sent).toEqual([]);
  t.host.remote.contextId.mockReturnValue(123);
  t.surface.waitingForContent = true;
  await step(100);
  expect(t.sent.map(x => x.type)).toEqual(["surface.layers"]);
  t.surface.waitingForContent = false;
  t.host.readLayers({ ...t.surface });
  expect(t.sent).toHaveLength(1);
  await step(100);
  expect(t.sent.map(x => x.type)).toEqual(["surface.layers", "surface.ready"]);
});
