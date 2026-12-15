import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { browserActionSchema } from "../../packages/contracts/src/browser";
import { BrowserError } from "../../packages/browser/src/errors";
import { abortable } from "../../packages/browser/src/lifetime";
import { discardTimes, discardable, keptAlive, wakeContents } from "./browser-discard";
import { readFileSync } from "node:fs";
import ts from "typescript";

/** Promise.withResolvers, which this project's TypeScript library does not declare yet. */
function withResolvers<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}


/**
 * Sol's review of the browser's discard (2026-11-26, review-tests/surface-review-browser.test.ts in
 * the review's worktree), brought over: every case as Sol wrote it, with three differences, each
 * said where it is. (1) The discard asks the page first, at that moment (browser-discard.ts
 * `askPage`, tested in browser-discard.test.ts), and a page that cannot answer stays: here the
 * page answers that it holds nothing (`pageHolds`), so a case that needs a page discarded gets
 * one. (2) That answer comes asynchronously: a case waits for it (`settle`) before it looks,
 * including the cases that prove a page is NOT discarded, which would otherwise pass for nothing.
 * (3) A few cases of mine at the end: the marks of an agent's typing and of keys from another
 * Computer, and a command from elsewhere on a page that cannot be brought back.
 */
vi.mock("electron", () => ({ app: {}, ipcMain: {}, session: {}, BaseWindow: class {}, BrowserWindow: class {} }));
const { isShielded, helperLane } = await import("./check-shield");
/** The page's answer, and anything it set going, heard. */
const settle = () => vi.advanceTimersByTimeAsync(0);

const method = fromSource("apps/desktop/browser-host.ts");
const minute = 60_000;
const now = 60 * minute;
const owner = { conversationId: "fcd29076-40ba-4a3d-892b-e0c5e0889612", cwd: "", runId: "run" };
const signal = () => new AbortController().signal;
let nextPid = 10;

class Contents extends EventEmitter {
  id = ++nextPid;
  pid = this.id;
  crashed = false;
  loading = false;
  destroyed = false;
  audible = false;
  devtools = false;
  form = "";
  readonly mainFrame = { framesInSubtree: [] as { osProcessId: number }[] };
  readonly getURL = () => "https://example.test/login";
  readonly isDestroyed = () => this.destroyed;
  readonly isCrashed = () => this.crashed;
  readonly isLoading = () => this.loading;
  readonly getOSProcessId = () => this.pid;
  readonly getType = () => "webContentsView";
  readonly isCurrentlyAudible = () => this.audible;
  readonly isDevToolsOpened = () => this.devtools;
  readonly forcefullyCrashRenderer = vi.fn(() => {
    this.crashed = true;
    this.form = "";
  });
  readonly reload = vi.fn(() => {});
}

function tabOf(id: string, shownAt = 0) {
  const wc = new Contents();
  return {
    info: { id, conversationId: owner.conversationId, generation: 1, title: "Login", favicon: "fixture", url: wc.getURL() },
    owner: { ...owner, runId: undefined },
    view: { webContents: wc },
    hold: { free: true },
    page: { close: vi.fn(), reset: vi.fn(), connect: vi.fn(), snapshot: vi.fn(() => ({ text: "wrong document" })) },
    shownAt,
    surfacedAt: 0,
    life: 1,
    profile: "fixture",
    discarded: false,
  };
}

function fixture(extraContents: Contents[] = []) {
  const old = tabOf("old");
  const recent = Array.from({ length: 4 }, (_, index) => tabOf(`recent-${index}`, now - index));
  const tabs = [old, ...recent];
  const host: any = {
    tabs: new Map(tabs.map((tab) => [tab.info.id, tab])),
    shown: new Map(),
    disposed: false,
    surfaced: () => false,
    pinned: new Set(),
    pip: new Map(),
    watched: new Set(),
    runs: new Map(),
    restored: Promise.resolve(),
    require: () => old,
    touchedBy: () => undefined,
    publish: vi.fn(),
    layout: vi.fn(),
    recard: vi.fn(),
    remove: vi.fn(),
    failureNoted: (_tab: unknown, value: unknown) => value,
    state: () => ({ tabs: tabs.map((tab) => tab.info) }),
    vault: { get: async () => ({ username: "demo", password: "fixture-value" }) },
    // (1) The page asked at the moment it would go answers that it holds nothing.
    pageHolds: async () => null,
  };
  const electronContents = [...tabs.map((tab) => tab.view.webContents), ...extraContents];
  const bindings = {
    allContents: { getAllWebContents: () => electronContents },
    discardTimes, discardable, keptAlive, wakeContents, BrowserError, browserActionSchema, abortable, isShielded,
    browserUrl: (url: string) => url,
  };
  for (const name of ["controlled", "discardTimes", "discardIdle", "liveFacts", "sharedProcess", "discard", "pageGone", "awaken", "action", "act", "password", "remoteAccess", "hideTab", "playing"])
    host[name] = method(name, bindings).bind(host);
  return { host, old, wc: old.view.webContents };
}

function remoteFor(access: unknown) {
  return fromSource("apps/desktop/browser-remote-host.ts")("remoteBrowserHost", {
    RemoteDownloads: class {},
    RemoteBrowser: class { constructor(readonly host: unknown) {} },
    BrowserStreams: class { constructor(readonly deps: unknown) {} },
    holdDevTools: () => {},
    releaseDevTools: () => {},
  })(access, {});
}

beforeEach(() => {
  vi.useFakeTimers({ now });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("keeps the form after Cadrega fills a saved password without keyboard input", async () => {
  const { host, old, wc } = fixture();
  class FixtureInput {
    #value = "";
    constructor(readonly name: string) {}
    get value() { return this.#value; }
    set value(value: string) {
      this.#value = value;
      if (this.name === "password") wc.form = value;
    }
    dispatchEvent() {}
  }
  const password = new FixtureInput("password");
  const username = new FixtureInput("username");
  const document = { querySelector: (selector: string) => selector === "input[type=password]" ? password : username };
  Object.assign(wc, {
    executeJavaScript: async (code: string) => new Function("location", "document", "HTMLInputElement", `return ${code}`)(
      new URL(wc.getURL()), document, FixtureInput,
    ),
  });
  await host.password(old, "fillPassword");
  expect(wc.form).toBe("fixture-value");
  host.discardIdle(now);
  await settle();
  expect(wc.form).toBe("fixture-value");
});

it("keeps a tab after text sent by the remote Computer's paste path", async () => {
  const { host, wc } = fixture();
  const access = host.remoteAccess();
  access.watch("old", true);
  const { paste } = remoteFor(access).remote.host;
  Object.assign(wc, { debugger: { sendCommand: async (_: string, { text }: { text: string }) => { wc.form = text; } } });
  await paste("old", "unsent text from the other Computer");
  expect(wc.form).toBe("unsent text from the other Computer");
  access.watch("old", false);
  host.discardIdle(now);
  await settle();
  expect(wc.form).toBe("unsent text from the other Computer");
});

it.each(["main-frame offline failure", "timeout", "renderer destroyed"])("reports a failed agent wake (%s) without running the snapshot", async (failure) => {
  const { host, old, wc } = fixture();
  host.discardIdle(now);
  await settle();
  const result = host.action(owner, { action: "snapshot", tabId: "old" }, signal())
    .then((value: unknown) => ({ ok: true, value }), (error: unknown) => ({ ok: false, error }));
  await vi.advanceTimersByTimeAsync(1);
  expect(wc.reload).toHaveBeenCalledOnce();
  if (failure === "main-frame offline failure") wc.emit("did-fail-load", {}, -106, "ERR_INTERNET_DISCONNECTED", wc.getURL(), true);
  if (failure === "renderer destroyed") {
    wc.destroyed = true;
    wc.emit("destroyed");
  }
  await vi.advanceTimersByTimeAsync(15_001);
  expect(await result).toMatchObject({ ok: false });
  expect(old.page.snapshot).not.toHaveBeenCalled();
});

it("keeps two concurrent callers waiting when only an iframe failed", async () => {
  const wc = new Contents();
  const { host, old } = fixture();
  old.view.webContents = wc;
  old.discarded = true;
  const finished = vi.fn();
  const first = host.awaken(old).then(finished);
  const second = host.awaken(old).then(finished);
  expect(wc.reload).toHaveBeenCalledOnce();
  wc.emit("did-fail-load", {}, -106, "ERR_INTERNET_DISCONNECTED", "https://frame.example.test", false);
  await vi.advanceTimersByTimeAsync(1);
  expect.soft(finished).not.toHaveBeenCalled();
  wc.emit("did-finish-load");
  await Promise.all([first, second]);
  expect(finished).toHaveBeenCalledTimes(2);
});

it("closes from native browser chrome without reloading the discarded document", async () => {
  const { host, wc } = fixture();
  host.discardIdle(now);
  await settle();
  expect(wc.forcefullyCrashRenderer).toHaveBeenCalledOnce();
  host.personAction = async (_owner: unknown, action: unknown) => host.action(owner, action, signal());
  const closing = host.act("old", { action: "close" });
  await vi.advanceTimersByTimeAsync(1);
  const reloaded = wc.reload.mock.calls.length;
  const removedEarly = host.remove.mock.calls.length;
  await vi.advanceTimersByTimeAsync(15_001);
  await closing;
  expect({ reloaded, removedEarly }).toEqual({ reloaded: 0, removedEarly: 1 });
});

it("starts a remote watch's screencast after the discarded page loads", async () => {
  const { host, wc } = fixture();
  host.discardIdle(now);
  await settle();
  const command = vi.fn(async () => {});
  Object.assign(wc, { debugger: { sendCommand: command, on: () => {} } });
  const page = remoteFor(host.remoteAccess()).streams.deps.page("old");
  const restart = fromSource("apps/desktop/browser-stream.ts")("restart", {
    BROWSER_FRAME_MAX_SIDE: 1_280,
    STILL: { FIRST: 10, SILENT: 100 },
  });
  const streamHost = {
    sayPace() {}, intercept() {}, ensureCopyWatch() {}, watchField() {}, stillIn() {},
  };
  restart.call(streamHost, { page, quality: 65, viewers: new Map([["pair", { width: 400, height: 300 }]]) });
  expect(wc.reload).toHaveBeenCalledOnce();
  expect.soft(command).not.toHaveBeenCalledWith("Page.startScreencast", expect.anything());
  wc.emit("did-finish-load");
  await vi.advanceTimersByTimeAsync(1);
  expect(command).toHaveBeenCalledOnce();
});

it("does not report the intentional renderer exit as a crash if the page is requested first", async () => {
  const { host, old, wc } = fixture();
  wc.on("render-process-gone", () => host.pageGone(old));
  host.discardIdle(now);
  await settle();
  expect(wc.forcefullyCrashRenderer).toHaveBeenCalledOnce();
  const requested = host.awaken(old);
  // The native crash request has returned and the use was admitted, then the exit is delivered.
  wc.emit("render-process-gone", {}, { reason: "crashed" });
  wc.emit("did-finish-load");
  await requested;
  expect(old.info).not.toHaveProperty("error");
});

it("waits 30 minutes from the actual last surface close, including a resting surface", async () => {
  const { host, wc } = fixture();
  host.surfaced = (id: string) => id === "old";
  expect(host.discardIdle(now)).toEqual([]);
  vi.setSystemTime(now + 59_000);
  // The surface was away. Its tab had already been removed from the shown map.
  host.surfaced = () => false;
  host.hideTab("old");
  vi.setSystemTime(now + 30 * minute);
  host.discardIdle();
  await settle();
  expect(wc.forcefullyCrashRenderer).not.toHaveBeenCalled();
  // Thirty minutes from that close, it goes.
  vi.setSystemTime(now + 59_000 + 30 * minute);
  host.discardIdle();
  await settle();
  expect(wc.forcefullyCrashRenderer).toHaveBeenCalledOnce();
});

it("does not select a tab just reported by will-download before its item finishes", async () => {
  const { host, old, wc } = fixture();
  // The host records initiation in will-download, and DownloadItem completion is asynchronous.
  Object.assign(old, { downloadAt: now - 1 });
  host.discardIdle(now);
  await settle();
  expect(wc.forcefullyCrashRenderer).not.toHaveBeenCalled();
  // Every download it started counted done (`unfinished` 0): nothing of it keeps the page.
  Object.assign(old, { unfinished: 0 });
  host.discardIdle(now);
  await settle();
  expect(wc.forcefullyCrashRenderer).toHaveBeenCalledOnce();
});

it("does not discard muted media when another media player just paused", async () => {
  const { host, old, wc } = fixture();
  wc.on("media-started-playing", () => host.playing(old, true));
  wc.on("media-paused", () => host.playing(old, false));
  wc.emit("media-started-playing");
  wc.emit("media-started-playing");
  wc.emit("media-paused");
  host.discardIdle(now);
  await settle();
  expect(wc.forcefullyCrashRenderer).not.toHaveBeenCalled();
  // The last one paused: nothing plays.
  wc.emit("media-paused");
  host.discardIdle(now);
  await settle();
  expect(wc.forcefullyCrashRenderer).toHaveBeenCalledOnce();
});

it("retains tab metadata while discarded, and neither agent list nor agent close wakes it", async () => {
  const { host, old, wc } = fixture();
  const info = { ...old.info };
  wc.on("render-process-gone", () => host.pageGone(old));
  host.discardIdle(now);
  await settle();
  wc.emit("render-process-gone");
  expect(await host.action(owner, { action: "tabs" }, signal())).toContainEqual({ ...info, generation: 2 });
  expect(await host.action(owner, { action: "close", tabId: "old" }, signal())).toEqual({ closed: true });
  expect(wc.reload).not.toHaveBeenCalled();
});

it("keeps a live turn while it waits on the person's hold and before it touches the tab", async () => {
  const { host, old, wc } = fixture();
  host.runs.set(owner.runId, { owner, lease: { signal: signal() } });
  const free = withResolvers<void>();
  old.hold.free = false;
  Object.assign(old.hold, { whenFree: () => free.promise });
  const action = host.action(owner, { action: "snapshot", tabId: "old" }, signal());
  await vi.advanceTimersByTimeAsync(1);
  expect(host.discardIdle(now)).toEqual([]);
  await settle();
  expect(wc.forcefullyCrashRenderer).not.toHaveBeenCalled();
  old.hold.free = true;
  free.resolve();
  await action;
});

it("keeps a tab made shown one millisecond before the sweep, and other contents' same-PID frames", async () => {
  const other = new Contents();
  const { host, wc } = fixture([other]);
  host.shown.set("old", {});
  expect(host.discardIdle(now - 1)).toEqual([]);
  host.shown.clear();
  other.pid = wc.pid;
  expect(host.discardIdle(now + 31 * minute)).not.toContain("old");
  other.pid++;
  other.mainFrame.framesInSubtree.push({ osProcessId: wc.pid });
  expect(host.discardIdle(now + 31 * minute)).not.toContain("old");
  await settle();
  expect(wc.forcefullyCrashRenderer).not.toHaveBeenCalled();
});

it("keeps 30-minute delays even with the check cap in an unshielded process", () => {
  const { host } = fixture();
  vi.stubEnv("CADREGA_CHECK_SURFACE_DELAYS", "1");
  vi.stubEnv("CADREGA_SHELL_CHECK", "1");
  expect(isShielded()).toBe(false);
  expect(host.discardTimes()).toMatchObject({ away: 30 * minute, agentTouch: 30 * minute });
  expect(host.discardIdle(10)).toEqual([]);
  expect(helperLane("installed", { CADREGA_CHECK_SURFACE_DELAYS: "1" }, false)).toBeUndefined();
});

it("leaves new check-only discard diagnostics silent in an unshielded helper", () => {
  const { host } = fixture();
  host.pinned.add("old");
  // This variable by itself is accepted by helperLane in the installed lane.
  const env = { CADREGA_SHELL_CHECK: "1" };
  expect(helperLane("installed", env, false)).toBe("installed");
  vi.stubEnv("CADREGA_SHELL_CHECK", "1");
  host.discardIdle(now);
  expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining("Browser: check: tab old"));
});

// (3) Mine, beside Sol's.

it("an agent's typing or setting of a field marks the page as holding input until its next navigation", async () => {
  const { host, old, wc } = fixture();
  Object.assign(old.page, { interact: vi.fn(async () => ({ ok: true })) });
  await host.action(owner, { action: "type", tabId: "old", ref: "e1", text: "draft" }, signal());
  expect(old).toHaveProperty("typed", true);
  // Thirty-one minutes later, the agent's touch long gone: the input still keeps it.
  host.runs.clear();
  host.discardIdle(now + 31 * minute);
  await settle();
  expect(wc.forcefullyCrashRenderer).not.toHaveBeenCalled();
});

it("keys and text from another Computer mark the page; a command from elsewhere on a page that cannot come back fails, and touches nothing", async () => {
  const { host, old, wc } = fixture();
  const command = vi.fn(async () => {});
  Object.assign(wc, { debugger: { sendCommand: command, on: () => {} } });
  const page = remoteFor(host.remoteAccess()).streams.deps.page("old");
  await page.cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowDown" });
  expect(old).not.toHaveProperty("typed", true);
  await page.cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", text: "a" });
  expect(old).toHaveProperty("typed", true);
  Object.assign(old, { typed: false });
  host.discardIdle(now);
  await settle();
  expect(wc.forcefullyCrashRenderer).toHaveBeenCalledOnce();
  command.mockClear();
  const { paste } = remoteFor(host.remoteAccess()).remote.host;
  const pasted = paste("old", "text").then(() => "pasted", (error: Error) => error.message);
  await vi.advanceTimersByTimeAsync(1);
  wc.emit("did-fail-load", {}, -106, "ERR_INTERNET_DISCONNECTED", wc.getURL(), true);
  expect(await pasted).toMatch(/^The page could not be brought back: its address did not load/);
  expect(command).not.toHaveBeenCalled();
  // Still not back: the next use tries again.
  expect(old.discarded).toBe(true);
});

/**
 * A function or method of a source file, run unchanged without loading its module: its body
 * transpiled, the names it uses from its module given as `bindings` (Sol's review helper, kept in
 * this file: a helper module beside the sources would be read by the Connect scan as shipped code).
 */
function fromSource(path: string) {
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  return (name: string, bindings: Record<string, unknown> = {}) => {
    let found: ts.MethodDeclaration | ts.FunctionDeclaration | ts.FunctionExpression | undefined;
    const visit = (node: ts.Node) => {
      if ((ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) && node.name?.getText(source) === name)
        found = node;
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (!found?.body) throw new Error(`Missing implementation: ${name}`);
    const async = found.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) ? "async " : "";
    const raw = `return (${async}function(${found.parameters.map((parameter) => parameter.getText(source)).join(",")}) ${found.body.getText(source)});`;
    const code = ts.transpileModule(raw, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None, jsx: ts.JsxEmit.React },
      fileName: path,
    }).outputText;
    return new Function(...Object.keys(bindings), code)(...Object.values(bindings));
  };
}
