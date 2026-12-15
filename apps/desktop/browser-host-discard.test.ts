import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { browserActionSchema } from "../../packages/contracts/src/browser";
import { BrowserError } from "../../packages/browser/src/errors";
import { abortable } from "../../packages/browser/src/lifetime";
import { discardTimes, discardable, keptAlive, wakeContents } from "./browser-discard";

// The browser host's own methods, run unchanged without constructing Electron (as
// browser-hold.review.test.ts runs them): which pages it discards, and that ANY use of a
// discarded tab loads it again before acting (the conductor, 2026-11-26: «an agent must never get
// "no such tab" for a tab the list still shows»).
const source = ts.createSourceFile("browser-host.ts", readFileSync("apps/desktop/browser-host.ts", "utf8"), ts.ScriptTarget.Latest, true);
function method(name: string, bindings: Record<string, unknown> = {}) {
  let found: ts.MethodDeclaration | undefined;
  const visit = (n: ts.Node) => {
    if (ts.isMethodDeclaration(n) && n.name.getText(source) === name) found = n;
    ts.forEachChild(n, visit);
  };
  visit(source);
  if (!found?.body) throw new Error(name);
  const async = found.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ? "async " : "";
  const raw = `(${async}function(${found.parameters.map((p) => p.getText(source)).join(",")}) ${found.body.getText(source)})`;
  const code = ts.transpileModule(raw, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  return new Function(...Object.keys(bindings), `return ${code}`)(...Object.values(bindings));
}

const MIN = 60_000;
const NOW = 1000 * MIN;
let all: any[] = [];
const allContents = { getAllWebContents: () => all };

class Contents extends EventEmitter {
  static pids = 1000;
  pid = ++Contents.pids;
  id = this.pid;
  getType() {
    return "browserView";
  }
  reloads = 0;
  crashed = false;
  audible = false;
  devtools = false;
  loading = false;
  mainFrame = { framesInSubtree: [] as { osProcessId: number }[] };
  constructor(private order?: string[]) {
    super();
    all.push(this);
  }
  isDestroyed() {
    return false;
  }
  isCrashed() {
    return this.crashed;
  }
  getOSProcessId() {
    return this.pid;
  }
  isCurrentlyAudible() {
    return this.audible;
  }
  isDevToolsOpened() {
    return this.devtools;
  }
  isLoading() {
    return this.loading;
  }
  forcefullyCrashRenderer() {
    this.crashed = true;
  }
  reload() {
    this.reloads++;
    this.order?.push("reload");
    this.crashed = false;
    setTimeout(() => this.emit("did-finish-load"), 5);
  }
  getURL() {
    return "https://example.test/";
  }
}

function tabOf(id: string, over: Record<string, unknown> = {}, order?: string[]) {
  const wc = new Contents(order);
  return {
    info: { id, conversationId: `chat-${id}`, generation: 1 },
    owner: { conversationId: `chat-${id}`, cwd: "" },
    view: { webContents: wc },
    hold: { free: true },
    page: { close: vi.fn(), reset: vi.fn() },
    shownAt: 0,
    surfacedAt: 0,
    life: 1,
    ...over,
  } as any;
}

function hostOf(tabs: any[], over: Record<string, unknown> = {}) {
  const host: any = {
    tabs: new Map(tabs.map((t) => [t.info.id, t])),
    shown: new Map(),
    surfaced: () => false,
    disposed: false,
    runs: new Map(),
    pinned: new Set(),
    pip: new Map(),
    watched: new Set(),
    lives: 1,
    touchedBy: () => undefined,
    controlled: () => false,
    publish: vi.fn(),
    discardTimes: () => discardTimes(),
    // The page asked at the moment it would go (browser-discard.ts `askPage`, tested there): here it
    // answers that it holds nothing, unless a test says otherwise.
    pageHolds: async () => null,
    ...over,
  };
  host.discardIdle = method("discardIdle", { discardable, keptAlive, isShielded: () => true }).bind(host);
  host.playing = method("playing").bind(host);
  host.recard = vi.fn();
  host.liveFacts = method("liveFacts").bind(host);
  host.sharedProcess = method("sharedProcess", { allContents }).bind(host);
  host.discard = method("discard").bind(host);
  host.awaken = method("awaken", { wakeContents, abortable, BrowserError }).bind(host);
  host.pageGone = method("pageGone").bind(host);
  return host;
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  all = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Four pages shown lately, unseen now: kept whatever happens (`browserKept`). */
const recentFour = () => [1, 2, 3, 4].map((n) => tabOf(`recent${n}`, { shownAt: NOW - n, surfacedAt: NOW - 40 * MIN }));

it("discards a page with no surface for 30 minutes beyond the 4 most recently shown, and only that one", async () => {
  const old = tabOf("old");
  const shown = tabOf("shown");
  const resting = tabOf("resting");
  const young = tabOf("young", { surfacedAt: NOW - 29 * MIN });
  const host = hostOf([...recentFour(), old, shown, resting, young]);
  host.shown.set("shown", { width: 1, height: 1 });
  host.surfaced = (id: string) => id === "resting";
  expect(host.discardIdle(NOW)).toEqual(["old"]);
  // Asked first: nothing is taken before the page answers.
  expect(old.view.webContents.crashed).toBe(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(old.view.webContents.crashed).toBe(true);
  expect(old.discarded).toBe(true);
  for (const t of [shown, resting, young]) expect(t.view.webContents.crashed).toBe(false);
  for (const t of host.tabs.values()) if (t.info.id.startsWith("recent")) expect(t.view.webContents.crashed).toBe(false);
  // A surface seen refreshes when it last had one.
  expect(resting.surfacedAt).toBe(NOW);
});

it("keeps every page something keeps live: a turn at work, an agent's touch, the deck, a window elsewhere, sound or video, DevTools, typing, a load, a shared process", () => {
  const cases: [string, (t: any, host: any) => void][] = [
    ["driven", (t, host) => (host.controlled = (c: string) => c === t.owner.conversationId)],
    ["touched", (t) => (t.agentAt = NOW - 10 * MIN)],
    ["pinned", (t, host) => host.pinned.add(t.info.id)],
    ["deck", (t, host) => (host.touchedBy = (id: string) => (id === t.info.id ? {} : undefined))],
    ["pip", (t, host) => host.pip.set(t.info.id, {})],
    ["watched", (t, host) => host.watched.add(t.info.id)],
    ["video", (t) => (t.video = true)],
    ["audible", (t) => (t.view.webContents.audible = true)],
    ["devtools", (t) => (t.view.webContents.devtools = true)],
    ["typed", (t) => (t.typed = true)],
    ["loading", (t) => (t.view.webContents.loading = true)],
    ["shared", (t) => {
      const other = new Contents();
      other.mainFrame.framesInSubtree = [{ osProcessId: t.view.webContents.pid }];
    }],
  ];
  for (const [name, set] of cases) {
    all = [];
    const t = tabOf(name);
    const host = hostOf([...recentFour(), t]);
    set(t, host);
    expect(host.discardIdle(NOW), name).toEqual([]);
    expect(t.view.webContents.crashed, name).toBe(false);
  }
  // A page given back before (its renderer gone, its frames unreadable) shares nothing with anyone.
  all = [];
  const after = tabOf("after");
  const before = new Contents();
  before.crashed = true;
  Object.defineProperty(before, "mainFrame", { get: () => { throw new Error("Render frame was disposed before WebFrameMain could be accessed"); } });
  const gone = new Contents();
  Object.defineProperty(gone, "mainFrame", { get: () => { throw new Error("Render frame was disposed before WebFrameMain could be accessed"); } });
  expect(hostOf([...recentFour(), after]).discardIdle(NOW)).toEqual(["after"]);
  // An agent's touch more than 30 minutes ago keeps nothing.
  all = [];
  const stale = tabOf("stale", { agentAt: NOW - 31 * MIN });
  expect(hostOf([...recentFour(), stale]).discardIdle(NOW)).toEqual(["stale"]);
  // A download not finished keeps it; once every one is done, nothing does.
  all = [];
  const loading = tabOf("download", { downloadAt: NOW - 40 * MIN, unfinished: 1 });
  expect(hostOf([...recentFour(), loading]).discardIdle(NOW)).toEqual([]);
  loading.unfinished = 0;
  expect(hostOf([...recentFour(), loading]).discardIdle(NOW)).toEqual(["download"]);
});

it("the page's own answer decides last: holding input, not answering, or used while asked, it stays", async () => {
  const answers: [string, () => Promise<string | null>][] = [
    ["input", async () => "a field of its holds input"],
    ["beforeunload", async () => "it asks before it is left (a beforeunload listener)"],
    ["throws", () => { throw new Error("no frame"); }],
    ["rejects", async () => { throw new Error("frame disposed"); }],
  ];
  for (const [name, answer] of answers) {
    all = [];
    const t = tabOf(name);
    const host = hostOf([...recentFour(), t], { pageHolds: answer });
    host.discardIdle(NOW);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.view.webContents.crashed, name).toBe(false);
    expect(t.discarded, name).toBeFalsy();
    expect(t.asking, name).toBe(false);
  }
  // Used while it was asked (the shell showed it, a command came): it stays.
  all = [];
  const used = tabOf("used");
  let answer!: (held: string | null) => void;
  const host = hostOf([...recentFour(), used], { pageHolds: () => new Promise((done) => (answer = done)) });
  host.discardIdle(NOW);
  // A second sweep while the first question is open asks nothing more.
  host.discardIdle(NOW + 1);
  void host.awaken(used);
  answer(null);
  await vi.advanceTimersByTimeAsync(0);
  expect(used.view.webContents.crashed).toBe(false);
  // Shown meanwhile: the same.
  all = [];
  const shownMeanwhile = tabOf("shown-meanwhile");
  const second = hostOf([...recentFour(), shownMeanwhile], { pageHolds: () => new Promise((done) => (answer = done)) });
  second.discardIdle(NOW);
  second.shown.set("shown-meanwhile", { width: 1, height: 1 });
  answer(null);
  await vi.advanceTimersByTimeAsync(0);
  expect(shownMeanwhile.view.webContents.crashed).toBe(false);
});

it("with the policy's switch off, no page is ever chosen", async () => {
  const old = tabOf("old");
  const host = hostOf([...recentFour(), old], { discardTimes: () => ({ ...discardTimes(), on: false }) });
  expect(host.discardIdle(NOW)).toEqual([]);
  await vi.advanceTimersByTimeAsync(0);
  expect(old.view.webContents.crashed).toBe(false);
});

it("a page given back is no error: the tab as it was, a new life", () => {
  const t = tabOf("gone", { discarded: true, endAsked: true });
  const host = hostOf([t]);
  host.pageGone(t);
  expect(t.info.error).toBeUndefined();
  expect(t.info.generation).toBe(2);
  expect(t.endAsked).toBe(false);
  // A real crash still says it.
  const crashed = tabOf("crashed");
  host.pageGone(crashed);
  expect(crashed.info.error).toMatch(/Page process ended/);
});

it("an agent's command on a discarded tab loads it again BEFORE acting; listing the tabs or closing one loads nothing", async () => {
  const order: string[] = [];
  const t = tabOf("t1", { discarded: true }, order);
  t.page = { ...t.page, connect: async () => void order.push("connect"), snapshot: async () => (order.push("snapshot"), { text: "ok" }) };
  const host = hostOf([t], {
    restored: Promise.resolve(),
    require: () => t,
    failureNoted: (_tab: unknown, value: unknown) => value,
    state: () => ({ tabs: [{ id: "t1", conversationId: "chat-t1" }] }),
    remove: vi.fn(),
  });
  const action = method("action", { browserActionSchema, BrowserError, abortable }).bind(host);
  const owner = { conversationId: "chat-t1", cwd: "", runId: "run-1" };
  const signal = new AbortController().signal;
  // The list still shows it, and says nothing is missing: no load for a list.
  expect(await action(owner, { action: "tabs" }, signal)).toEqual([{ id: "t1", conversationId: "chat-t1" }]);
  expect(order).toEqual([]);
  const done = action(owner, { action: "snapshot", tabId: "t1" }, signal);
  await vi.advanceTimersByTimeAsync(20);
  await done;
  expect(order).toEqual(["reload", "connect", "snapshot"]);
  expect(t.discarded).toBe(false);
  // The command counts as the agent's touch: 30 minutes kept from now.
  expect(t.agentAt).toBe(NOW);
  const gone = tabOf("t2", { discarded: true });
  host.require = () => gone;
  await action(owner, { action: "close", tabId: "t2" }, signal);
  expect(gone.view.webContents.reloads).toBe(0);
  expect(host.remove).toHaveBeenCalledWith("t2");
});

it("the shell showing a discarded tab loads it before handing its page over; two uses at once load it once", async () => {
  const order: string[] = [];
  const t = tabOf("t3", { discarded: true }, order);
  const host = hostOf([t], { layout: () => order.push("layout"), windowOf: () => "window" });
  const showTab = method("showTab", { need: async () => {}, actor: () => ({}), sizeSchema: { parse: (v: unknown) => v } }).bind(host);
  const shown = showTab("t3", "chat-t3", undefined, { width: 400, height: 300 });
  const again = host.awaken(t);
  await vi.advanceTimersByTimeAsync(20);
  expect(await shown).toEqual({ window: "window", contents: t.view.webContents });
  await again;
  expect(order).toEqual(["reload", "layout"]);
  expect(t.view.webContents.reloads).toBe(1);
  // Shown once its load ended (5 ms in).
  expect(t.shownAt).toBe(NOW + 5);
});

it("the shell's chrome on a tab, and a window elsewhere starting to watch it, load it again first", async () => {
  const t = tabOf("t4", { discarded: true });
  const host = hostOf([t], { require: () => t, find: vi.fn(() => "found"), layout: vi.fn() });
  const act = method("act").bind(host);
  const acting = act("t4", { action: "find", text: "x" });
  await vi.advanceTimersByTimeAsync(20);
  expect(await acting).toBe("found");
  expect(t.view.webContents.reloads).toBe(1);
  const w = tabOf("t5", { discarded: true });
  host.tabs.set("t5", w);
  const access = method("remoteAccess").call(host);
  access.watch("t5", true);
  await vi.advanceTimersByTimeAsync(20);
  expect(w.view.webContents.reloads).toBe(1);
  expect(w.discarded).toBe(false);
  expect(host.watched.has("t5")).toBe(true);
});
