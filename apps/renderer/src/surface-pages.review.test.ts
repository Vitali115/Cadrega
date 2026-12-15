import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyWorkspaceOp, isNewTab, workspaceFromSaved, workspacePanel } from "../../../packages/contracts/src/workspace-state";
import { keepSection, keptSection, openingSection, settingsTarget } from "./settings/sections";
import { readKept, writeKept } from "./newTabKept";
import { viewedSites } from "./browserSites";
import { syncGlass } from "./pill/glass";
import { readFileSync } from "node:fs";
import ts from "typescript";

/**
 * Sol's review of the pages' side of the surfaces (2026-11-26, review-tests/surface-review-pages.test.ts
 * in the review's worktree), brought over as Sol wrote it, and two cases of mine at the end: the
 * kept place given up when the person scrolls first, and kept again with the same search.
 */

const hooks = vi.hoisted(() => ({
  effect: [] as (() => unknown)[],
  ref: (value: unknown) => ({ current: value }),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useCallback: (fn: unknown) => fn,
  useEffect: (fn: () => unknown) => hooks.effect.push(fn),
  useRef: (value: unknown) => hooks.ref(value),
  useState: (initial: unknown) => [typeof initial === "function" ? initial() : initial, () => {}],
}));
import { readView, useKeptScroll, useKeptState, writeView } from "./tabView";

function memoryStorage() {
  const fields = new Map<string, string>();
  return {
    getItem: (key: string) => fields.get(key) ?? null,
    setItem: (key: string, value: string) => { fields.set(key, value); },
    removeItem: (key: string) => { fields.delete(key); },
  };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  hooks.effect.length = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function settingsSurface() {
  const context = { visible: true, theme: "dark", section: undefined as string | undefined };
  const view = fromSource("apps/renderer/src/surfaces/SettingsSurface.tsx")("SettingsSurfaceView", {
    React, keepSection, keptSection, openingSection, settingsTarget,
    useSurfaceClient: () => ({}),
    useSurfaceContext: () => context,
    useSurfaceLook: () => {},
    useOccludedReport: () => {},
    useShellShortcuts: () => {},
    useScrollerReport: () => {},
    notchYields: () => false,
    shell: { request: vi.fn() },
    Settings: () => null,
    TooltipLayer: () => null,
  });
  return { context, render: (initialSection?: string) => view({ initialSection }).props.children[0] };
}

it("keeps Settings' mounted inputs when a later context arrives after choosing Providers", () => {
  const { context, render } = settingsSurface();
  const first = render();
  expect(first.props.initialSection).toBe("appearance");
  // Settings.tsx invokes onSection in an effect when its chosen section changes. ProviderSettings
  // holds its unsent account and login form in local React state under this Settings element.
  first.props.onSection("providers");
  context.theme = "light";
  const updated = render();
  expect(updated.key).toBe(first.key);
});

it("falls back from a removed Settings section and honors an explicit Providers account", () => {
  localStorage.setItem("cadrega.settings.section", "removed-section");
  const { context, render } = settingsSurface();
  expect(render().props.initialSection).toBe("appearance");
  keepSection("styles");
  expect(render().props.initialSection).toBe("styles");
  context.section = "providers/test-account";
  expect(render().props).toMatchObject({ initialSection: "providers", initialAccount: "test-account" });
});

it("restores Most Viewed and scroll for a real empty workspace tab with no browser record", () => {
  const workspaceTabId = "fcd29076-40ba-4a3d-892b-e0c5e0889612";
  const workspace = applyWorkspaceOp(workspaceFromSaved(null), { type: "tab.new", owner: "chat", id: workspaceTabId });
  const tab = workspacePanel(workspace, "chat").tabs.find((entry) => entry.id === workspaceTabId)!;
  expect(isNewTab(tab)).toBe(true);
  const BrowserView = () => null;
  const body = fromSource("apps/renderer/src/WorkspacePanel.tsx")("TabBody", {
    React, BrowserView, TabPlace: () => null,
    workspaceStore: () => ({}), NEW_CHAT: "new", isNewTab,
    useRef: () => ({ current: null }), useEffect: () => {},
  });
  const props = { tab, client: {}, front: true, shown: true, parked: false, onOpenChat() {} };
  const saved = { host: "example.test", top: 335 };
  writeKept(workspaceTabId, saved);
  const renderBody = body(props) as React.ReactElement<{ children: React.ReactElement<{ children: React.ReactNode }> }>;
  const child = React.Children.toArray(renderBody.props.children.props.children)
    .find((item): item is React.ReactElement => React.isValidElement(item) && item.type === BrowserView)!;
  const checked = new Error("read the initial kept tab");
  let restored: ReturnType<typeof readKept> = null;
  const browser = fromSource("apps/renderer/src/BrowserView.tsx")("BrowserView", {
    window: {}, appsOff: undefined, appViewCards: undefined, useCell: () => undefined,
    useState: (value: unknown) => [typeof value === "function" ? value() : value, () => {}],
    readKept: (key: string | undefined) => {
      restored = readKept(key);
      throw checked;
    },
  });
  expect(() => browser(child.props)).toThrow(checked);
  expect(restored).toEqual(saved);
});

it("keeps the restored Most Viewed site selected while the initial history is still loading", () => {
  const effect: (() => void)[] = [];
  const mostViewed = fromSource("apps/renderer/src/BrowserMostViewed.tsx")("MostViewed", {
    viewedSites,
    useState: (value: unknown) => [value, () => {}],
    useEffect: (job: () => void) => effect.push(job),
  });
  const onHost = vi.fn();
  // BrowserView initializes recent to [] and obtains history asynchronously.
  mostViewed({ visits: [], host: "example.test", onHost, loading: true });
  effect.forEach((job) => job());
  expect(onHost).not.toHaveBeenCalled();
});

it("requests enough widget pages to return to a deep scroll point already kept", () => {
  const key = "widgets:deep-tab";
  writeView(key, { top: 2300 });
  const scroller = { current: { scrollTop: 0, scrollHeight: 1850, clientHeight: 500 } };
  useKeptScroll(key, scroller as never, true, false);
  for (const effect of hooks.effect) effect();
  // The Widget grid only asks for more via its sentinel. At scrollTop = 0 its sentinel is
  // 1350px away, outside the observer's 600px root margin. No further page is fetched.
  const remainingToSentinel = scroller.current.scrollHeight - scroller.current.clientHeight - scroller.current.scrollTop;
  expect(remainingToSentinel).toBeLessThanOrEqual(600);
});

it("does not reapply a scroll offset from a previous search to a new widget search", () => {
  const key = "widgets:changed-content";
  writeView(key, { typed: "old search", top: 400 });
  const [, setSearch] = useKeptState(key, "typed", "", (value): value is string => typeof value === "string");
  setSearch("new search");
  expect(readView(key)?.typed).toBe("new search");
  const scroller = { current: { scrollTop: 0, scrollHeight: 1500, clientHeight: 500 } };
  useKeptScroll(key, scroller as never, true, true);
  for (const effect of hooks.effect) effect();
  expect(scroller.current.scrollTop).toBe(0);
});

function islandVisibility(initial: DocumentVisibilityState) {
  let visibility = initial;
  let hidden: boolean | undefined;
  const document = Object.assign(new EventTarget(), { getVisibility: () => visibility });
  Object.defineProperty(document, "visibilityState", { get: () => document.getVisibility() });
  const effects: (() => unknown)[] = [];
  const useUnseen = fromSource("apps/renderer/src/surfaces/IslandSurface.tsx")("useUnseen", {
    document,
    useState: (init: () => boolean) => [hidden ??= init(), (next: boolean) => { hidden = next; }],
    useEffect: (effect: () => unknown) => effects.push(effect),
  });
  return {
    useUnseen,
    attach: () => effects.splice(0).forEach((effect) => effect()),
    setVisibility: (next: DocumentVisibilityState) => {
      visibility = next;
      document.dispatchEvent(new Event("visibilitychange"));
    },
  };
}

it("resynchronizes island visibility if the native window appears before its listener attaches", () => {
  const state = islandVisibility("hidden");
  expect(state.useUnseen("near")).toBe(true);
  state.setVisibility("visible");
  state.attach();
  expect(state.useUnseen("shown")).toBe(false);
});

it("keeps the same mounted island across rapid near → shown toggles once listening", () => {
  const state = islandVisibility("visible");
  expect(state.useUnseen("shown")).toBe(false);
  state.attach();
  for (let n = 0; n < 8; n++) {
    expect(state.useUnseen("near")).toBe(true);
    expect(state.useUnseen("shown")).toBe(false);
  }
  state.setVisibility("hidden");
  expect(state.useUnseen("shown")).toBe(true);
  state.setVisibility("visible");
  expect(state.useUnseen("shown")).toBe(false);
});

it("keeps Media, Widgets and browser kept entries distinct for the same tab id", () => {
  const id = "shared";
  writeKept(id, { host: "example.test", top: 335 });
  writeView(`media:${id}:chat`, { top: 40, filter: "mine" });
  writeView(`widgets:${id}`, { top: 100, typed: "sample" });
  expect(readKept(id)).toEqual({ host: "example.test", top: 335 });
  expect(readView(`media:${id}:chat`)).toEqual({ top: 40, filter: "mine" });
  expect(readView(`widgets:${id}`)).toEqual({ top: 100, typed: "sample" });
});

it("measures pill glass for a card when it becomes visible and skips it while hidden", () => {
  const frames: (() => void)[] = [];
  const observer = class { observe() {} disconnect() {} };
  vi.stubGlobal("requestAnimationFrame", (frame: () => void) => frames.push(frame));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("MutationObserver", observer);
  vi.stubGlobal("ResizeObserver", observer);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", { documentElement: {} });
  vi.stubGlobal("getComputedStyle", () => ({ opacity: "1", visibility: "visible", display: "block", borderTopLeftRadius: "9" }));
  const card = (zIndex: string, y: number, skip: boolean) => ({
    skip,
    offsetWidth: 100,
    style: { zIndex },
    parentElement: null,
    closest(selector: string) {
      return selector === ".pl-card" || (selector === "[data-glass-skip]" && this.skip) ? this : null;
    },
    getBoundingClientRect: vi.fn(() => ({ x: 0, y, top: y, bottom: y + 66, width: 100, height: 66 })),
  });
  const first = card("100", 0, false);
  const later = card("97", 100, true);
  const root = Object.assign(new EventTarget(), { querySelectorAll: () => [first, later] });
  const say = vi.fn();
  const stop = syncGlass(root as never, say);
  frames.shift()?.();
  expect(say.mock.lastCall?.[0]).toHaveLength(1);
  expect(later.getBoundingClientRect).not.toHaveBeenCalled();
  later.skip = false;
  frames.shift()?.();
  expect(say.mock.lastCall?.[0].map((entry: { y: number }) => entry.y)).toEqual([100, 0]);
  expect(later.getBoundingClientRect).toHaveBeenCalledOnce();
  stop();
});

// Mine, beside Sol's.

it("keeps going toward the kept place page after page, stops for the person's own scroll, and writes theirs", () => {
  vi.useFakeTimers();
  try {
    const key = "widgets:toward";
    writeView(key, { top: 2300 });
    const scroller = { current: { scrollTop: 0, scrollHeight: 1850, clientHeight: 500 } };
    const onScroll = useKeptScroll(key, scroller as never, true, false);
    const run = () => hooks.effect.splice(0).forEach((effect) => effect());
    run();
    expect(scroller.current.scrollTop).toBe(1350);
    // Our own move says nothing: the place kept stays 2300.
    onScroll();
    vi.advanceTimersByTime(200);
    expect(readView(key)?.top).toBe(2300);
    // The person scrolls up before the next page came: theirs is the place now.
    scroller.current.scrollTop = 700;
    onScroll();
    vi.advanceTimersByTime(200);
    expect(readView(key)?.top).toBe(700);
  } finally {
    vi.useRealTimers();
  }
});

it("a search set again to the same words keeps the place; a kept place reached once the list is long enough", () => {
  const key = "widgets:same";
  writeView(key, { typed: "same", top: 400 });
  const [, setSearch] = useKeptState(key, "typed", "", (value): value is string => typeof value === "string");
  setSearch("same");
  expect(readView(key)?.top).toBe(400);
  const scroller = { current: { scrollTop: 0, scrollHeight: 1500, clientHeight: 500 } };
  useKeptScroll(key, scroller as never, true, false);
  for (const effect of hooks.effect) effect();
  expect(scroller.current.scrollTop).toBe(400);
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
