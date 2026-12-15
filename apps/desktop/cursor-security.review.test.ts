// From the review of bc6ba2e0 (revisione-cursore/review-tests/cursor-security.review.test.ts, 16 Nov
// 2026): its three tests of the defects it proved, ADAPTED as follows (the reasons in the report).
// - Paths: the file sits in apps/desktop, so its imports are '../../…' and it imports only what the
//   three tests use; readFileSync paths are the repository's, as before.
// - The two «Video in PiP» tests: the method no longer runs a script with `frame.executeJavaScript`
//   in the page's own world (the defect), so its free variables and its `this` changed: it is bound
//   to video-pip.ts's VIDEO_LIST, VIDEO_STATES, PIP_EXIT, PIP_CALL and pickVideo (no VIDEO_PIP any
//   more), and `this` gives `require` → { page, owner } and `controlled`. The fake frames became a
//   fake page that models CDP's isolated worlds (Page.createIsolatedWorld; Runtime.evaluate,
//   Runtime.callFunctionOn and Runtime.getProperties in that context; DOM.describeNode and
//   DOM.resolveNode by backendNodeId): there a video is a wrapper of the world's own, whose
//   prototype's requestPictureInPicture is the browser's (the video's original method, `native`);
//   an expando the page sets on its element is not on it. Scenarios and assertions are the
//   review's; the first also says that the browser's method had the activation. Every video, frame
//   and popup is a fake: no real requestPictureInPicture is ever called.
// - The recheck's test (the video's identity across a reordering): as the reviewer wrote it, on
//   these fakes.
// - The pointer's helper test: unchanged.
// Added beside them: only the person's commands reach «Video in PiP»; a chosen video gone before the
// call gets none, and the person is told.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PIP_CALL, PIP_EXIT, VIDEO_LIST, VIDEO_STATES, pickVideo } from "../../packages/browser/src/video-pip";
import { browserActionSchema } from "../../packages/contracts/src/browser";
const source = ts.createSourceFile("host.ts", readFileSync("apps/desktop/browser-host.ts", "utf8"), ts.ScriptTarget.Latest, true);
function method(name: string, bindings: Record<string, unknown> = {}) {
  let found: ts.MethodDeclaration | undefined;
  function visit(n: ts.Node) {
    if (ts.isMethodDeclaration(n) && n.name.getText(source) === name) found = n;
    ts.forEachChild(n, visit);
  }
  visit(source);
  if (!found?.body) throw Error(name);
  const raw = `(${found.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ? "async " : ""}function(${found.parameters.map((p) => p.getText(source)).join(",")})${found.body.getText(source)})`;
  return new Function(...Object.keys(bindings), `return ${ts.transpileModule(raw, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}`)(...Object.values(bindings));
}
const videoPip = method("videoPip", { nativeInteraction: (action: () => unknown) => action(), refusedInBackground: () => false, VIDEO_LIST, VIDEO_STATES, PIP_EXIT, PIP_CALL, pickVideo, delay: (ms: number) => new Promise((r) => setTimeout(r, ms)) });
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});
/** A video of the page's own world; `native` is the browser's requestPictureInPicture for it (a fake). */
function video(width: number, playing = true) {
  const v: any = { disablePictureInPicture: false, readyState: 4, paused: !playing, ended: false, getBoundingClientRect: () => ({ width, height: 100 }), requestPictureInPicture: vi.fn(async () => ({})) };
  v.native = v.requestPictureInPicture;
  return v;
}
/** A document of the page: its frame (none for the top one), its videos, and who hears each evaluation's activation. */
function frame(videos: any[], onRun?: (gesture: boolean) => void, id?: string) {
  return { id, videos, onRun };
}
/**
 * The page as videoPip drives it through the DevTools protocol: its documents, a new isolated world
 * of one, and in that world evaluations, functions called on remote objects, a list's items, and
 * nodes by their backendNodeId. In a world the prototypes are its own, and a video is its wrapper.
 */
function page(frames: ReturnType<typeof frame>[]) {
  type World = { frame: ReturnType<typeof frame>; context: vm.Context; Video: new () => object };
  const worlds = new Map<number, World>();
  const objects = new Map<string, { world: World; value: any }>();
  let next = 1,
    nodes = 0;
  const node = (v: any) => (v.backendNodeId ??= ++nodes);
  const remote = (world: World, value: any) => {
    const objectId = `object-${objects.size + 1}`;
    objects.set(objectId, { world, value });
    return objectId;
  };
  const wrap = (world: World, v: any) =>
    Object.assign(Object.create(world.Video.prototype), { video: v, paused: v.paused, ended: v.ended, readyState: v.readyState, disablePictureInPicture: v.disablePictureInPicture, getBoundingClientRect: v.getBoundingClientRect });
  return {
    connected: false,
    connect: vi.fn(async () => {}),
    close: vi.fn(),
    contexts: async () => frames.map((f) => (f.id ? { frame: f.id } : {})),
    freshWorld: async (_signal: unknown, at: { frame?: string }) => {
      const f = frames.find((x) => x.id === at.frame)!;
      class HTMLVideoElement {}
      (HTMLVideoElement.prototype as any).requestPictureInPicture = function (this: { video: any }) {
        return this.video.native.call(this.video);
      };
      class Document {}
      (Document.prototype as any).exitPictureInPicture = async () => {};
      const world = { frame: f, Video: HTMLVideoElement } as World;
      const document = Object.assign(Object.create(Document.prototype), { pictureInPictureElement: null, querySelectorAll: () => f.videos.map((v) => wrap(world, v)) });
      world.context = vm.createContext({ document, HTMLVideoElement, Document, innerWidth: 1280, innerHeight: 800 });
      const id = next++;
      worlds.set(id, world);
      return id;
    },
    send: vi.fn(async (command: string, params: any) => {
      if (command === "Runtime.evaluate") {
        const world = worlds.get(params.contextId)!;
        world.frame.onRun?.(!!params.userGesture);
        const value = await vm.runInContext(params.expression, world.context);
        return params.returnByValue === false ? { result: { objectId: remote(world, value) } } : { result: { value } };
      }
      if (command === "Runtime.callFunctionOn") {
        const { world, value: self } = objects.get(params.objectId)!;
        world.frame.onRun?.(!!params.userGesture);
        const value = await vm.runInContext(`(${params.functionDeclaration})`, world.context).call(self);
        return { result: { value } };
      }
      if (command === "Runtime.getProperties") {
        const { world, value: list } = objects.get(params.objectId)!;
        return { result: (list as any[]).map((item, i) => ({ name: String(i), value: { objectId: remote(world, item) } })) };
      }
      if (command === "DOM.describeNode") return { node: { backendNodeId: node(objects.get(params.objectId)!.value.video) } };
      if (command === "DOM.resolveNode") {
        const world = worlds.get(params.executionContextId)!;
        const v = world.frame.videos.find((x) => node(x) === params.backendNodeId);
        if (!v) throw new Error("No node with given id found");
        return { object: { objectId: remote(world, wrap(world, v)) } };
      }
      if (command === "Runtime.releaseObjectGroup") return {};
      throw new Error(command);
    }),
  };
}
const host = (p: ReturnType<typeof page>) => ({ require: () => ({ page: p, owner: { conversationId: "chat" } }), controlled: () => false });

it("Video in PiP must not run a page-replaced method with user activation", async () => {
  let activation = false;
  const popup = vi.fn();
  const v = video(100);
  // All objects are fake: no browser PiP API or real popup is invoked.
  v.requestPictureInPicture = vi.fn(async () => {
    popup({ activation });
    return {};
  });
  const native = vi.fn(() => activation);
  const original = v.native;
  v.native = vi.fn(function (this: unknown) {
    native();
    return original.call(this);
  });
  const p = page([frame([v], (g) => (activation = g))]);
  expect(await videoPip.call(host(p), "tab")).toBe("entered");
  expect(popup, "page code must not inherit the userGesture granted only for PiP").not.toHaveBeenCalled();
  // The browser's own method was the one called, and it had the activation.
  expect(native).toHaveBeenCalledOnce();
  expect(native.mock.results[0]!.value).toBe(true);
});

it("playing video in a child frame must win over paused video in the main frame", async () => {
  const paused = video(100, false),
    playing = video(800, true);
  const p = page([frame([paused]), frame([playing], undefined, "child")]);
  await videoPip.call(host(p), "tab");
  expect(playing.requestPictureInPicture).toHaveBeenCalledOnce();
  expect(paused.requestPictureInPicture).not.toHaveBeenCalled();
});

it("the selected video identity must survive DOM reordering before the activated call", async () => {
  const selected = video(800), other = video(100, false);
  const f = frame([selected, other]);
  const p = page([f]);
  const originalFresh = p.freshWorld;
  let calls = 0;
  p.freshWorld = async (signal, at) => {
    // The second CDP round trip is the call world: a live page can reorder
    // its DOM after the read and before that response, with no user input.
    if (++calls === 2) f.videos.reverse();
    return originalFresh(signal, at);
  };
  expect(await videoPip.call(host(p), "tab")).toBe("entered");
  expect(selected.native, "the playing video chosen by the read must be the one activated").toHaveBeenCalledOnce();
  expect(other.native).not.toHaveBeenCalled();
});

it("a chosen video gone before the activated call gets no call, and the outcome says so", async () => {
  const selected = video(800);
  const f = frame([selected]);
  const p = page([f]);
  const originalFresh = p.freshWorld;
  let calls = 0;
  p.freshWorld = async (signal, at) => {
    // Removed by the page between the read and the call.
    if (++calls === 2) f.videos.length = 0;
    return originalFresh(signal, at);
  };
  expect(await videoPip.call(host(p), "tab")).toBe("gone");
  expect(selected.native).not.toHaveBeenCalled();
});

it("pointer helper and polling must be released after the last surface closes", async () => {
  const windows: any[] = [];
  class FakeWindow {
    dead = false;
    visible = false;
    bounds: any = { x: 0, y: 0, width: 0, height: 0 };
    contentView = { addChildView: vi.fn() };
    constructor(_options: any) {
      windows.push(this);
    }
    isDestroyed() {
      return this.dead;
    }
    showInactive() {
      this.visible = true;
    }
    isVisible() {
      return this.visible;
    }
    getContentSize() {
      return [800, 600];
    }
    setBounds(b: any) {
      this.bounds = b;
    }
    getPosition() {
      return [this.bounds.x, this.bounds.y];
    }
    setPosition(x: number, y: number) {
      Object.assign(this.bounds, { x, y });
    }
    getNativeWindowHandle() {
      return Buffer.alloc(8);
    }
    destroy() {
      this.dead = true;
    }
  }
  class FakeView {
    webContents = { setWindowOpenHandler: vi.fn(), on: vi.fn(), loadURL: async () => {}, isDestroyed: () => false, executeJavaScript: async () => true, close: vi.fn() };
    setBackgroundColor() {}
    setBounds() {}
  }
  const shell = ts.createSourceFile("shell.ts", readFileSync("apps/desktop/shell-cursor.ts", "utf8"), ts.ScriptTarget.Latest, true);
  const raw = shell.statements
    .filter((s) => !ts.isImportDeclaration(s))
    .map((s) => s.getText(shell))
    .join("\n")
    .replace(/\bexport /g, "");
  const js = ts.transpileModule(raw, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  // The pointer's page loads through powers.ts (its own `data:` page): a stand-in that loads it.
  const loadPage = (_who: unknown, contents: { loadURL(url: string): Promise<void> }, url: string) => contents.loadURL(url);
  const ShellPointer = new Function("createBaseWindow", "checkWebPreferences", "WebContentsView", "CURSOR_PAGE", "loadPage", "actor", js + ";return ShellPointer;")((options: ConstructorParameters<typeof FakeWindow>[0]) => new FakeWindow(options), () => ({}), FakeView, "fake cursor page", loadPage, () => ({}));
  const surfaces: any[] = [{ id: "surface-a", tabId: "a", window: new FakeWindow({}) }];
  const pointer = new ShellPointer({ surfaces: () => surfaces, say: vi.fn(), contextId: () => 1, origin: () => ({ x: 0, y: 0 }), options: { focusable: false }, made: () => {} });
  await pointer.event({ tabId: "a", kind: "move", x: 10, y: 20, animate: false, frame: { width: 800, height: 600 } });
  await vi.advanceTimersByTimeAsync(0);
  const helper = windows[1];
  pointer.event({ tabId: "a", kind: "hide", x: 0, y: 0, animate: false, frame: { width: 800, height: 600 } });
  surfaces.length = 0;
  pointer.refresh();
  const observed = { destroyed: helper.dead, timers: vi.getTimerCount() };
  pointer.close();
  expect(observed, "a closed last tab must not retain a renderer and a 100-ms poll").toEqual({ destroyed: true, timers: 0 });
});

it("only the person's commands reach Video in PiP: no agent action names it, and the host calls it from its person entries only", () => {
  // The agent's browser tool parses its actions with this schema (packages/browser/src/mcp.ts).
  for (const action of ["videoPip", "pip"]) expect(browserActionSchema.safeParse({ action, tabId: "t1" }).success, action).toBe(false);
  // Inside the host: `act` (the shell's row, as the person) and the app's bridge (installIpc).
  const callers = new Set<string>();
  const visit = (n: ts.Node, owner: string) => {
    if (ts.isMethodDeclaration(n)) owner = n.name.getText(source);
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "videoPip") callers.add(owner);
    ts.forEachChild(n, (c) => visit(c, owner));
  };
  visit(source, "");
  expect([...callers].sort()).toEqual(["personVideoPip"]);
  callers.clear();
  const reach = (n: ts.Node, owner: string) => {
    if (ts.isMethodDeclaration(n)) owner = n.name.getText(source);
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "personVideoPip") callers.add(owner);
    ts.forEachChild(n, (c) => reach(c, owner));
  };
  reach(source, "");
  expect([...callers].sort()).toEqual(["act", "installIpc"]);
});
