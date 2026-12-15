import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import {
  clampBounds,
  unifiedSelectionReportSchema,
  type UnifiedBridge,
  type UnifiedEmbeddedBridge,
  type UnifiedNavigateEvent,
  type UnifiedSnapshot,
  type UnifiedTarget,
} from "../../../packages/contracts/src/unified-window";
import {
  computersInWindow,
  embeddedComputerBridge,
  EmbeddedNavigator,
  isEmbeddedComputer,
  COVERED_PANE,
  OVERLAY_SELECTOR,
  overlayOutside,
  OverlayCounter,
  reportBounds,
  returnHere,
  runStep,
  selectionReport,
  SelectionReporter,
  showComputerHere,
  showTarget,
  shownPin,
  stepOf,
  toBounds,
  unifiedBridge,
  unifiedShowsOthers,
  unifiedStore,
  watchOverlays,
  type BoundsEnv,
  type EmbeddedStep,
} from "./unifiedWindow";
import { UnifiedPane } from "./UnifiedPane";

/**
 * The page's side of the standalone one window (unifiedWindow.ts, UnifiedPane.tsx): one snapshot
 * for the page, the local roads back to this machine, the host's overlays counted by token, the
 * view's rectangle said once a frame and only when it changed, and an embedded Computer's page
 * acting on the host's navigations once its bootstrap has come. Without the bridges (macOS, the
 * web build, a window on one Computer) nothing of it acts.
 */

const A = "A".repeat(43);
const B = "B".repeat(43);
const snapOf = (extra: Partial<UnifiedSnapshot> = {}): UnifiedSnapshot => ({
  enabled: true,
  active: { kind: "here" },
  overlayHidden: false,
  computers: [
    { pin: A, name: "Studio", reach: { state: "reachable" }, access: { state: "ok" }, version: { state: "same" }, readable: true, live: true, rows: [], total: 0, waitingIds: [], asked: {}, viewState: "closed" },
    { pin: B, name: "Casa", reach: { state: "unreachable" }, access: { state: "ok" }, version: { state: "same" }, readable: false, live: false, rows: [], total: 0, waitingIds: [], asked: {}, viewState: "closed" },
  ],
  ...extra,
});

/** A host bridge as the preload's, its main process played here. */
function fakeHost(initial: UnifiedSnapshot = snapOf()) {
  let current = initial;
  const listeners = new Set<(s: UnifiedSnapshot) => void>();
  const calls: unknown[][] = [];
  const bridge: UnifiedBridge = {
    snapshot: async () => current,
    subscribe: (cb) => {
      listeners.add(cb);
      calls.push(["subscribe"]);
      return () => {
        listeners.delete(cb);
        calls.push(["unsubscribe"]);
      };
    },
    select: async (target: UnifiedTarget) => {
      calls.push(["select", target]);
      current = { ...current, active: target.kind === "here" ? { kind: "here" } : { kind: "computer", pin: target.pin } };
      return current;
    },
    setBounds: (b) => calls.push(["bounds", b]),
    setOverlay: (token, open) => calls.push(["overlay", token, open]),
    closeView: async (pin) => void calls.push(["closeView", pin]),
    openInNewWindow: async (pin) => void calls.push(["openInNewWindow", pin]),
    refresh: async () => void calls.push(["refresh"]),
  };
  return { bridge, calls, push: (s: UnifiedSnapshot) => ((current = s), listeners.forEach((l) => l(s))), listeners };
}
const setWindow = (desktop: Record<string, unknown> | undefined) => ((globalThis as { window?: unknown }).window = desktop === undefined ? undefined : { cadregaDesktop: desktop });
afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("without the one window (macOS, the web build, a window on one Computer): nothing acts", () => {
  it("no bridge, no store, no subscription; the local roads and «Lavora in» are as before", async () => {
    for (const desktop of [undefined, { platform: "darwin" }, { computer: "Mac mini", inWindow: true }]) {
      setWindow(desktop);
      expect(unifiedBridge()).toBeUndefined();
      expect(embeddedComputerBridge()).toBeUndefined();
      expect(isEmbeddedComputer()).toBe(false);
      expect(unifiedStore()).toBeNull();
      expect(computersInWindow()).toBe(false);
      expect(showComputerHere(A)).toBeNull();
      expect(() => returnHere()).not.toThrow();
      expect(await showTarget({ kind: "here" })).toBeNull();
    }
    expect(unifiedShowsOthers(null)).toBe(false);
    expect(shownPin(null)).toBeNull();
  });
});

describe("the host page's one snapshot", () => {
  it("one subscription for every reader, made with the first and dropped with the last; pushes and replies land", async () => {
    const host = fakeHost();
    setWindow({ unified: host.bridge });
    const store = unifiedStore()!;
    expect(unifiedStore()).toBe(store);
    const seen: (UnifiedSnapshot | null)[] = [];
    const off1 = store.subscribe(() => seen.push(store.get()));
    const off2 = store.subscribe(() => {});
    expect(host.calls.filter((c) => c[0] === "subscribe")).toHaveLength(1);
    await tick();
    expect(store.get()?.computers).toHaveLength(2);
    host.push(snapOf({ overlayHidden: true }));
    expect(store.get()?.overlayHidden).toBe(true);
    off1();
    expect(host.listeners.size).toBe(1);
    off2();
    expect(host.calls.filter((c) => c[0] === "unsubscribe")).toHaveLength(1);
    expect(seen.length).toBeGreaterThanOrEqual(2);
  });
  it("a local road comes back here only while a Computer is shown", async () => {
    const host = fakeHost();
    setWindow({ unified: host.bridge });
    const store = unifiedStore()!;
    store.set(snapOf());
    returnHere();
    expect(host.calls.filter((c) => c[0] === "select")).toEqual([]);
    store.set(snapOf({ active: { kind: "computer", pin: A } }));
    expect(shownPin(store.get())).toBe(A);
    returnHere();
    expect(host.calls.filter((c) => c[0] === "select")).toEqual([["select", { kind: "here" }]]);
    await tick();
    expect(store.get()?.active).toEqual({ kind: "here" });
  });
  it("«Lavora in» shows a listed, readable Computer in this window; any other goes by the old door", async () => {
    const host = fakeHost();
    setWindow({ unified: host.bridge });
    const store = unifiedStore()!;
    // Before the snapshot is read: the old door.
    expect(showComputerHere(A)).toBeNull();
    store.set(snapOf());
    expect(computersInWindow()).toBe(true);
    expect(showComputerHere(B)).toBeNull();
    expect(showComputerHere("unknown")).toBeNull();
    await showComputerHere(A);
    expect(host.calls.filter((c) => c[0] === "select")).toEqual([["select", { kind: "computer", pin: A }]]);
    // A window that lists no pairing, or is not the one window: the old door.
    store.set(snapOf({ computers: [] }));
    expect(showComputerHere(A)).toBeNull();
    store.set({ ...snapOf(), enabled: false });
    expect(showComputerHere(A)).toBeNull();
  });
});

describe("overlays over the embedded view, counted by token", () => {
  it("said open once for the first holder and closed once by the last, whatever the order", () => {
    const sent: [string, boolean][] = [];
    const overlays = new OverlayCounter((token, open) => sent.push([token, open]));
    const menu1 = overlays.acquire("row-menu");
    const menu2 = overlays.acquire("row-menu");
    const settings = overlays.acquire("settings");
    expect(sent).toEqual([
      ["row-menu", true],
      ["settings", true],
    ]);
    menu1();
    menu1(); // a second release of the same holder changes nothing
    expect(overlays.open().sort()).toEqual(["row-menu", "settings"]);
    settings();
    menu2();
    expect(sent).toEqual([
      ["row-menu", true],
      ["settings", true],
      ["settings", false],
      ["row-menu", false],
    ]);
    expect(overlays.open()).toEqual([]);
    // A remount: acquired again, closed again; never left open.
    overlays.acquire("row-menu")();
    expect(sent.slice(-2)).toEqual([
      ["row-menu", true],
      ["row-menu", false],
    ]);
  });
  it("counts only what lies outside the pane the view covers (a nudge or an app's ask under the view never hides it)", () => {
    const el = (inPane: boolean) => ({ closest: (selector: string) => (selector === COVERED_PANE && inPane ? {} : null) });
    expect(overlayOutside([])).toBe(false);
    expect(overlayOutside([el(true), el(true)])).toBe(false);
    expect(overlayOutside([el(true), el(false)])).toBe(true);
    for (const selector of ["[data-cx-menu]", ".runtime-catalog", "dialog[open]", '[role="dialog"]']) expect(OVERLAY_SELECTOR).toContain(selector);
  });
  it("the page's overlays read once a frame, held as one token while any is there, let go when watching stops", () => {
    let present = false;
    let notify: () => void = () => {};
    const frames: (() => void)[] = [];
    const sent: [string, boolean][] = [];
    const overlays = new OverlayCounter((token, open) => sent.push([token, open]));
    const stop = watchOverlays(
      {
        present: () => present,
        observe: (check) => ((notify = check), () => (notify = () => {})),
        frame: (cb) => frames.push(cb),
        cancelFrame: () => {},
      },
      () => overlays.acquire("host-dom"),
    );
    expect(sent).toEqual([]);
    present = true;
    notify();
    notify();
    notify();
    expect(frames).toHaveLength(1);
    frames.shift()!();
    expect(sent).toEqual([["host-dom", true]]);
    present = false;
    notify();
    frames.shift()!();
    expect(sent).toEqual([
      ["host-dom", true],
      ["host-dom", false],
    ]);
    present = true;
    notify();
    frames.shift()!();
    stop();
    expect(sent.at(-1)).toEqual(["host-dom", false]);
    expect(overlays.open()).toEqual([]);
  });
});

describe("where the embedded view goes", () => {
  it("rounds and clamps as the main process does, and refuses what is not finite", () => {
    for (const rect of [
      { x: 10.4, y: 50.6, width: 800.5, height: 600.49 },
      { x: -5, y: -0.4, width: 1e9, height: 0 },
      { x: 0, y: 0, width: 0, height: 0 },
    ])
      expect(toBounds(rect)).toEqual(clampBounds(rect));
    expect(toBounds({ x: Number.NaN, y: 0, width: 1, height: 1 })).toBeNull();
    expect(toBounds({ x: 0, y: Number.POSITIVE_INFINITY, width: 1, height: 1 })).toBeNull();
  });
  it("one message a frame at most, none when nothing moved, zero on stop", () => {
    let rect = { left: 300, top: 50, width: 900.2, height: 700 };
    const el = { getBoundingClientRect: () => rect } as unknown as Element;
    const frames: (() => void)[] = [];
    let cancelled = 0;
    let wake: () => void = () => {};
    let observing = true;
    const env: BoundsEnv = {
      frame: (cb) => frames.push(cb),
      cancelFrame: () => void cancelled++,
      observe: (_el, w) => ((wake = w), () => (observing = false)),
    };
    const sent: unknown[] = [];
    const stop = reportBounds(el, { setBounds: (b) => sent.push(b) }, env);
    expect(sent).toEqual([{ x: 300, y: 50, width: 900, height: 700 }]);
    // A burst of changes in one frame: one measure.
    wake();
    wake();
    wake();
    expect(frames).toHaveLength(1);
    frames.shift()!();
    expect(sent).toHaveLength(1); // nothing moved
    // The sidebar dragged: each frame one message, the same rectangle twice none.
    rect = { left: 320, top: 50, width: 880, height: 700 };
    wake();
    frames.shift()!();
    rect = { left: 320.2, top: 50.1, width: 879.8, height: 700 };
    wake();
    frames.shift()!();
    expect(sent).toEqual([
      { x: 300, y: 50, width: 900, height: 700 },
      { x: 320, y: 50, width: 880, height: 700 },
    ]);
    wake();
    stop();
    expect(cancelled).toBe(1);
    expect(observing).toBe(false);
    expect(sent.at(-1)).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    wake();
    expect(frames).toHaveLength(1); // the cancelled one only; nothing new after stop
  });
});

describe("an embedded Computer's page", () => {
  it("reads each navigation as one step", () => {
    const cases: [UnifiedNavigateEvent, EmbeddedStep | null][] = [
      [{ chatId: "c1", action: "chat" }, { kind: "chat", id: "c1" }],
      [{ chatId: "c1" }, { kind: "chat", id: "c1" }],
      [{ botId: "b1", action: "bot" }, { kind: "bot", id: "b1" }],
      [{ botId: "b1" }, { kind: "bot", id: "b1" }],
      [{ action: "new-chat" }, { kind: "new-chat" }],
      [{ action: "new-bot" }, { kind: "new-bot" }],
      [{}, null],
      [{ action: "chat" }, null],
    ];
    for (const [nav, step] of cases) expect(stepOf(nav), JSON.stringify(nav)).toEqual(step);
  });
  it("holds what comes before its bootstrap (the latest only) and does it once ready; after, at once", () => {
    for (const [nav, expected] of [
      [{ chatId: "c1", action: "chat" }, "chat:c1"],
      [{ botId: "b1", action: "bot" }, "bot:b1"],
      [{ action: "new-chat" }, "new-chat"],
      [{ action: "new-bot" }, "new-bot"],
    ] as const) {
      const done: string[] = [];
      const navigator = new EmbeddedNavigator((step) =>
        runStep(step, { chat: (id) => done.push(`chat:${id}`), bot: (id) => done.push(`bot:${id}`), newChat: () => done.push("new-chat"), newBot: () => done.push("new-bot") }),
      );
      navigator.hear({ chatId: "older" });
      navigator.hear(nav);
      expect(done).toEqual([]);
      navigator.setReady(false);
      expect(done).toEqual([]);
      navigator.setReady(true);
      expect(done).toEqual([expected]);
      navigator.setReady(true);
      expect(done).toEqual([expected]);
      navigator.hear({ chatId: "c2" });
      expect(done).toEqual([expected, "chat:c2"]);
    }
  });
  it("with the preload's bridge: a navigation kept until the first listener, then held until the bootstrap", () => {
    // The preload's embedded bridge (apps/desktop/preload.ts `embeddedBridge`), as it keeps navigations.
    const ready: string[] = [];
    let deliver: (nav: UnifiedNavigateEvent) => void = () => {};
    const listeners = new Set<(nav: UnifiedNavigateEvent) => void>();
    let kept: UnifiedNavigateEvent | undefined;
    deliver = (nav) => (listeners.size ? listeners.forEach((l) => l(nav)) : void (kept = nav));
    const bridge: UnifiedEmbeddedBridge = {
      pin: A,
      name: "Studio",
      onNavigate: (l) => {
        listeners.add(l);
        if (kept) {
          const nav = kept;
          kept = undefined;
          l(nav);
        }
        ready.push("ready");
        return () => void listeners.delete(l);
      },
      reportSelection: () => {},
      popOut: async () => {},
    };
    setWindow({ embeddedComputer: bridge, computer: "Studio", computerPin: A, inWindow: true });
    expect(isEmbeddedComputer()).toBe(true);
    expect(embeddedComputerBridge()).toBe(bridge);
    expect(unifiedBridge()).toBeUndefined();
    deliver({ botId: "b1", action: "bot" });
    const done: EmbeddedStep[] = [];
    const navigator = new EmbeddedNavigator((step) => done.push(step));
    const off = bridge.onNavigate((nav) => navigator.hear(nav));
    expect(ready).toEqual(["ready"]);
    expect(navigator.held()).toEqual({ kind: "bot", id: "b1" });
    navigator.setReady(true);
    expect(done).toEqual([{ kind: "bot", id: "b1" }]);
    deliver({ action: "new-chat" });
    expect(done.at(-1)).toEqual({ kind: "new-chat" });
    off();
  });
  it("says what it shows as the main process reads it, never twice the same", () => {
    const sent: unknown[] = [];
    const reporter = new SelectionReporter((sel) => sent.push(sel));
    const reports = [
      selectionReport("c1", { title: "Uno" }),
      selectionReport("c1", { title: "Uno" }),
      selectionReport("b1", { title: "Ada", bot: { name: "Ada" } }),
      selectionReport("", undefined),
      selectionReport("bad id!", { title: "x" }),
      selectionReport("c2", { title: "t".repeat(400) }),
    ];
    for (const r of reports) {
      expect(unifiedSelectionReportSchema.safeParse(r).success, JSON.stringify(r)).toBe(true);
      reporter.report(r);
    }
    expect(sent).toEqual([
      { chatId: "c1", isBot: false, title: "Uno" },
      { chatId: "b1", isBot: true, title: "Ada" },
      { chatId: null },
      { chatId: "c2", isBot: false, title: "t".repeat(300) },
    ]);
  });
});

describe("the main pane while a Computer is shown", () => {
  const html = (snap: UnifiedSnapshot) => renderToStaticMarkup(createElement(UnifiedPane, { snap }));
  it("draws nothing on this machine's pages", () => {
    expect(html(snapOf())).toBe("");
  });
  it("connecting, ended with its ways out, covered by an overlay, ready", () => {
    const on = (state: UnifiedSnapshot["computers"][number]["viewState"], extra: Partial<UnifiedSnapshot> = {}) => {
      const snap = snapOf({ active: { kind: "computer", pin: A }, ...extra });
      snap.computers[0] = { ...snap.computers[0]!, viewState: state, viewError: state === "error" ? "Il client si è chiuso" : undefined, selection: { chatId: "c1", title: "Piano" } };
      return html(snap);
    };
    expect(on("starting")).toContain("Mi collego a Studio…");
    const error = on("error");
    for (const words of ["Il client si è chiuso", "Riprova", "Apri in nuova finestra", "Torna a Locale"]) expect(error).toContain(words);
    expect(on("ready", { overlayHidden: true })).toContain('data-state="covered"');
    expect(on("ready", { overlayHidden: true })).toContain('<p class="unified-pane-note is-quiet">Studio</p>');
    const ready = on("ready");
    expect(ready).toContain('data-state="ready"');
    expect(ready).not.toContain("Mi collego");
    // Ready, the bed is empty: the view lies on it.
    expect(ready).toMatch(/<div class="unified-pane-bed"><\/div><\/div>$/);
  });
  it("no band of its own over the Computer's page (Wave 10.1): the bed is the pane, from its top", () => {
    for (const state of ["starting", "ready", "error"] as const) {
      const snap = snapOf({ active: { kind: "computer", pin: A } });
      snap.computers[0] = { ...snap.computers[0]!, viewState: state, selection: { chatId: "c1", title: "Piano" } };
      const page = html(snap);
      expect(page, state).toMatch(/^<div class="unified-pane" data-state="[a-z]+" role="region" aria-label="Studio, in questa finestra"><div class="unified-pane-bed">/);
      for (const gone of ["unified-pane-head", "<header", "Chiudi vista", "Piano"]) expect(page, `${state}: ${gone}`).not.toContain(gone);
    }
    const css = readFileSync(fileURLToPath(new URL("./runtime.css", import.meta.url)), "utf8");
    expect(css).not.toContain(".unified-pane-head");
    expect(css).toMatch(/\.unified-pane \{\s+position: absolute;\s+inset: 0;/);
    expect(css).toMatch(/\.unified-pane-bed \{\s+position: relative;\s+display: grid;\s+flex: 1;\s+min-height: 0;\s+height: 100%;/);
  });
});

describe("the host page's wiring (App.tsx)", () => {
  const app = readFileSync(fileURLToPath(new URL("./App.tsx", import.meta.url)), "utf8");
  it("every local road comes back here first; automatic ones stay where the person is", () => {
    expect(app).toMatch(/const select = \(id: string\) => \{\s+returnHere\(\);\s+return show\(id\);/);
    expect(app).toMatch(/botDeletedAt\) void show\(""\)/);
    expect(app).toMatch(/if \(catalog\) returnHere\(\)/);
  });
  it("Settings, the palette, menus and dialogs hide the view while open, only while a Computer is shown", () => {
    for (const token of ["settings", "palette", "row-menu", "usage", "bot-create", "directory"]) expect(app).toMatch(new RegExp(`useUnifiedOverlay\\("${token}", away && `));
  });
  it("a late first answer leaves the window on the Computer the person went to (the REAL `created`)", async () => {
    const start = app.indexOf("  const created = async (id: string) => {");
    const end = app.indexOf("  // A deleted Bot's tabs go with it.", start);
    const js = ts.transpileModule(app.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    for (const [away, goes] of [
      [false, true],
      [true, false],
    ] as const) {
      const selects: string[] = [];
      const ctx = { inFront: { current: { selected: "", imagine: false, away } }, client: {}, workspaceStore: () => ({ adoptDraft() {} }), select: async (id: string) => void selects.push(id) };
      await (new Function("ctx", `with(ctx){${js}; return created;}`)(ctx) as (id: string) => Promise<void>)("made");
      expect(selects, `away: ${away}`).toEqual(goes ? ["made"] : []);
    }
  });
  it("an embedded page mounts no sidebar, no rail and no handle, and follows the host's navigations", () => {
    expect(app).toMatch(/\{!embedded && <BotRail/);
    expect(app).toMatch(/\{!embedded && <div className="cc-card">/);
    expect(app).toMatch(/\{sidebar && !embedded && \(/);
    expect(app).toMatch(/useEmbeddedComputer\(\s+!!boot,/);
  });
});
