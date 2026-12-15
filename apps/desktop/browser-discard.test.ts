import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { INPUT_QUESTION, UNLOAD_QUESTION, askPage, discardTimes, discardable, keptAlive, wakeContents, type AskedContents, type LiveFacts, type PageFacts } from "./browser-discard";

/**
 * A browser page long unseen gives its renderer back (browser-discard.ts; the policy's numbers in
 * packages/contracts/src/surface-policy.json, the conductor's of 2026-11-26): 30 minutes without a
 * surface, beyond the 4 most recently shown, nothing keeping it live.
 */
const MIN = 60_000;
const times = discardTimes();
const NOTHING: LiveFacts = { driven: false, pinned: false, inDeck: false, watched: false, playing: false, devtools: false, typed: false, downloading: false, loading: false, sharedProcess: false };
const page = (id: string, over: Partial<PageFacts> = {}): PageFacts => ({ id, surfaced: false, shownAt: 0, surfacedAt: 0, discarded: false, kept: null, ...over });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("has the conductor's numbers: 30 minutes away, 30 minutes after an agent's touch, 4 kept", () => {
  // On: the policy's switch (surface-policy.json `browserDiscard`), on by default.
  expect(times).toEqual({ on: true, away: 30 * MIN, agentTouch: 30 * MIN, kept: 4 });
  // A shielded check's cap shortens them; nothing else does.
  expect(discardTimes(2000)).toEqual({ on: true, away: 2000, agentTouch: 2000, kept: 4 });
  expect(discardTimes(Number.NaN)).toEqual(times);
});

it("keeps the 4 most recently shown pages without a surface, and discards the older ones once 30 minutes went by", () => {
  const now = 100 * MIN;
  const pages = [1, 2, 3, 4, 5, 6].map((n) => page(`p${n}`, { shownAt: n * MIN, surfacedAt: n * MIN }));
  // p3…p6 are the four most recently shown: kept whatever their age.
  expect(discardable(pages, now, times)).toEqual(["p1", "p2"]);
  // Not yet 30 minutes without a surface: kept.
  expect(discardable(pages, 31 * MIN, times)).toEqual(["p1"]);
  expect(discardable(pages, 30 * MIN, times)).toEqual([]);
});

it("never discards a page a surface shows or keeps resting, one already discarded, or one something keeps live", () => {
  const now = 200 * MIN;
  const old = { shownAt: 0, surfacedAt: 0 };
  const pages = [
    page("shown", { ...old, surfaced: true }),
    page("gone", { ...old, discarded: true }),
    page("kept", { ...old, kept: "playing" }),
    ...[1, 2, 3, 4].map((n) => page(`recent${n}`, { shownAt: 150 * MIN + n, surfacedAt: 0 })),
    page("old", old),
  ];
  expect(discardable(pages, now, times)).toEqual(["old"]);
});

it("says why a page stays live: every exemption the conductor named", () => {
  const now = 100 * MIN;
  const why = (over: Partial<LiveFacts>) => keptAlive({ ...NOTHING, ...over }, now, times);
  expect(why({})).toBeNull();
  expect(why({ driven: true })).toBe("its chat has a turn at work");
  expect(why({ agentAt: now - 29 * MIN })).toBe("an agent's command touched it lately");
  expect(why({ agentAt: now - 31 * MIN })).toBeNull();
  expect(why({ pinned: true })).toBe("pinned to the picture-in-picture");
  expect(why({ inDeck: true })).toBe("in the deck");
  expect(why({ watched: true })).toBe("watched from another Computer");
  expect(why({ playing: true })).toBe("playing");
  expect(why({ devtools: true })).toBe("its DevTools are open");
  expect(why({ typed: true })).toBe("typed into since its last navigation");
  expect(why({ downloading: true })).toBe("a download of its is not finished");
  expect(why({ loading: true })).toBe("loading");
  expect(why({ sharedProcess: true })).toBe("its process holds another page's frames");
});

class Contents extends EventEmitter {
  reloads = 0;
  destroyed = false;
  isDestroyed() {
    return this.destroyed;
  }
  reload() {
    this.reloads++;
  }
}

it("wakes a page by reloading it, and resolves once its load ended", async () => {
  const wc = new Contents();
  let woken = false;
  const waking = wakeContents(wc).then(() => (woken = true));
  expect(wc.reloads).toBe(1);
  await vi.advanceTimersByTimeAsync(100);
  expect(woken).toBe(false);
  wc.emit("did-finish-load");
  await waking;
  expect(woken).toBe(true);
  // Nothing left listening on the page.
  expect(wc.eventNames()).toEqual([]);
});

it("a wake is a failure, said, when the main document does not come back: no answer in time, a main-frame failure, the renderer gone, the page closed", async () => {
  const outcome = (wake: Promise<void>) => wake.then(() => "loaded", (error: Error) => error.message);
  const silent = new Contents();
  const timedOut = outcome(wakeContents(silent, 1000));
  await vi.advanceTimersByTimeAsync(1001);
  expect(await timedOut).toBe("it did not load within 1 s");
  const offline = new Contents();
  const failed = outcome(wakeContents(offline));
  offline.emit("did-fail-load", {}, -106, "ERR_INTERNET_DISCONNECTED", "https://example.test/", true);
  expect(await failed).toBe("its address did not load (ERR_INTERNET_DISCONNECTED)");
  const crashed = new Contents();
  const ended = outcome(wakeContents(crashed));
  crashed.emit("render-process-gone", {}, { reason: "oom" });
  expect(await ended).toBe("its process ended (oom)");
  const closed = new Contents();
  const gone = outcome(wakeContents(closed));
  closed.emit("destroyed");
  expect(await gone).toBe("it was closed");
  const already = new Contents();
  already.destroyed = true;
  expect(await outcome(wakeContents(already))).toBe("it was closed");
  expect(already.reloads).toBe(0);
  for (const wc of [silent, offline, crashed, closed]) expect(wc.eventNames()).toEqual([]);
});

it("a frame's failure, or a load replaced by another, is not the page's: the wake waits for the main document", async () => {
  const wc = new Contents();
  let result = "";
  const wake = wakeContents(wc).then(() => (result = "loaded"));
  wc.emit("did-fail-load", {}, -106, "ERR_INTERNET_DISCONNECTED", "https://frame.example.test/", false);
  wc.emit("did-fail-load", {}, -3, "ERR_ABORTED", "https://example.test/", true);
  await vi.advanceTimersByTimeAsync(10);
  expect(result).toBe("");
  wc.emit("did-finish-load");
  await wake;
  expect(result).toBe("loaded");
});

it("the renderer's end the discard asked for, heard late during the wake, is that end, not a crash; a second one is", async () => {
  const wc = new Contents();
  let result = "";
  void wakeContents(wc, 15_000, true).then(() => (result = "loaded"), (error: Error) => (result = error.message));
  wc.emit("render-process-gone", {}, { reason: "killed" });
  await vi.advanceTimersByTimeAsync(1);
  expect(result).toBe("");
  wc.emit("render-process-gone", {}, { reason: "crashed" });
  await vi.advanceTimersByTimeAsync(1);
  expect(result).toBe("its process ended (crashed)");
});

/** A page's documents, each answering the question as told, and its protocol's answer about beforeunload listeners. */
function asked(answers: (string | Error | "never")[], unload: boolean | "throws" | "exception" = false) {
  const sent: string[] = [];
  let held = 0;
  const frames = answers.map((answer) => ({
    executeJavaScript: (code: string) => {
      expect(code).toBe(INPUT_QUESTION);
      if (answer === "never") return new Promise(() => {});
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  }));
  const contents: AskedContents = {
    isDestroyed: () => false,
    getOSProcessId: () => 7,
    mainFrame: { framesInSubtree: frames },
    debugger: {
      sendCommand: async (method: string, params: any = {}) => {
        sent.push(method);
        expect(method).toBe("Runtime.evaluate");
        // In the page's main world (no context named), with the command-line API, by value.
        expect(params).toMatchObject({ expression: UNLOAD_QUESTION, includeCommandLineAPI: true, returnByValue: true });
        expect(params.contextId).toBeUndefined();
        if (unload === "throws") throw new Error("Cannot find default execution context");
        if (unload === "exception") return { result: {}, exceptionDetails: { text: "Uncaught" } };
        return { result: { type: "boolean", value: unload } };
      },
    },
  };
  const protocol = { hold: () => void held++, release: () => void held-- };
  return { contents, protocol, sent, held: () => held };
}

it("asks every document of the page at the moment it would go: only a clear nothing everywhere lets it go", async () => {
  const clean = asked(["", ""]);
  expect(await askPage(clean.contents, clean.protocol)).toBeNull();
  // The protocol held for the question's length only.
  expect(clean.held()).toBe(0);
  expect(clean.sent).toEqual(["Runtime.evaluate"]);
  const typed = asked(["", "a field of its holds input"]);
  expect(await askPage(typed.contents, typed.protocol)).toBe("a field of its holds input");
  const odd = asked([""]);
  odd.contents.mainFrame.framesInSubtree[0]!.executeJavaScript = async () => 42;
  expect(await askPage(odd.contents, odd.protocol)).toBe("a document gave no answer");
  const broken = asked(["", new Error("Render frame was disposed")]);
  expect(await askPage(broken.contents, broken.protocol)).toMatch(/^it could not be asked \(Render frame was disposed/);
  const none = asked([]);
  expect(await askPage(none.contents, none.protocol)).toBe("it has no document to ask");
});

it("a page that does not answer in time stays", async () => {
  const mute = asked(["", "never"]);
  const answer = askPage(mute.contents, mute.protocol, 2000);
  await vi.advanceTimersByTimeAsync(2001);
  expect(await answer).toBe("it did not answer within 2000 ms");
});

it("a beforeunload listener in the page's main world keeps it; a question the protocol cannot answer keeps it too", async () => {
  const listening = asked(["", ""], true);
  expect(await askPage(listening.contents, listening.protocol)).toBe("it asks before it is left (a beforeunload listener)");
  for (const failure of ["throws", "exception"] as const) {
    const broken = asked(["", ""], failure);
    expect(await askPage(broken.contents, broken.protocol)).toMatch(/^it could not be asked/);
    expect(broken.held()).toBe(0);
  }
});

it("the listener question walks the page's window and its same-origin frames, skipping the ones it cannot reach", () => {
  type W = { frames: W[] & { length: number }; document?: unknown; listeners: Record<string, unknown[]> };
  const win = (listeners: Record<string, unknown[]> = {}, frames: W[] = [], reachable = true): W => {
    const w = { frames, listeners } as W;
    Object.defineProperty(w, "document", { get: () => { if (!reachable) throw new Error("cross-origin"); return {}; } });
    return w;
  };
  const ask = (top: W) => new Function("window", "getEventListeners", `return ${UNLOAD_QUESTION}`)(top, (w: W) => w.listeners);
  expect(ask(win())).toBe(false);
  expect(ask(win({ beforeunload: [{}] }))).toBe(true);
  expect(ask(win({}, [win({}), win({ beforeunload: [{}] })]))).toBe(true);
  expect(ask(win({}, [win({ beforeunload: [{}] }, [], false)]))).toBe(false);
  expect(ask(win({ click: [{}] }, [win({}, [win({ beforeunload: [{}] })])]))).toBe(true);
});

it("the question reads fields against their defaults, checkedness, files, selects, editing hosts, shadow roots and onbeforeunload", () => {
  // A small stand-in for a document: enough of the DOM's shape for the question's own rules.
  class El {
    attributes: { name: string; value: string }[] = [];
    shadowRoot: Root | null = null;
    parentElement: El | null = null;
    isContentEditable = false;
    textContent = "";
    querySelector() { return null; }
    setAttribute(name: string, value: string) { this.attributes.push({ name, value }); }
  }
  class HTMLInputElement extends El {
    type = "text";
    value = "";
    checked = false;
    files: unknown[] | null = null;
    setAttribute(name: string, value: string) {
      super.setAttribute(name, value);
      if (name === "type") this.type = value;
      if (name === "value") this.value = value;
      if (name === "checked") this.checked = true;
      if (this.type === "range" && !this.attributes.some((a) => a.name === "value")) this.value = "50";
    }
  }
  class HTMLTextAreaElement extends El { value = ""; defaultValue = ""; }
  class HTMLSelectElement extends El {
    multiple = false;
    size = 0;
    selectedIndex = 0;
    options: { selected: boolean; defaultSelected: boolean; disabled: boolean }[] = [];
  }
  class Root { constructor(readonly els: El[]) {} querySelectorAll() { return this.els; } }
  const input = (attrs: Record<string, string>, now: Partial<HTMLInputElement> = {}) => {
    const el = new HTMLInputElement();
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
    return Object.assign(el, now);
  };
  const ask = (els: El[], onbeforeunload: unknown = null) => {
    const document = Object.assign(new Root(els), { createElement: () => new HTMLInputElement() });
    return new Function("window", "document", "HTMLInputElement", "HTMLTextAreaElement", "HTMLSelectElement", `return ${INPUT_QUESTION}`)(
      { onbeforeunload }, document, HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement,
    );
  };
  expect(ask([])).toBe("");
  // A field at its default, a range at its own default, a hidden field's value: nothing to lose.
  expect(ask([input({ value: "prefilled" }), input({ type: "range" }), input({ type: "hidden" }, { value: "token" })])).toBe("");
  expect(ask([input({ value: "prefilled" }, { value: "edited" })])).toBe("a field of its holds input");
  expect(ask([input({ type: "range" }, { value: "70" })])).toBe("a field of its holds input");
  expect(ask([input({ type: "checkbox" }, { checked: true })])).toBe("a field of its holds input");
  expect(ask([input({ type: "checkbox", checked: "" }, { checked: true })])).toBe("");
  expect(ask([input({ type: "file" }, { files: [{}] })])).toBe("a field of its holds input");
  const area = Object.assign(new HTMLTextAreaElement(), { defaultValue: "a", value: "ab" });
  expect(ask([area])).toBe("a field of its holds input");
  const option = (defaultSelected = false, disabled = false) => ({ selected: false, defaultSelected, disabled });
  const select = Object.assign(new HTMLSelectElement(), { options: [option(true, true), option(), option()], selectedIndex: 0 });
  expect(ask([select])).toBe("");
  select.selectedIndex = 2;
  expect(ask([select])).toBe("a field of its holds input");
  // No option chosen by default: the first one that can be is the default.
  const plain = Object.assign(new HTMLSelectElement(), { options: [option(false, true), option()], selectedIndex: 1 });
  expect(ask([plain])).toBe("");
  const editor = Object.assign(new El(), { isContentEditable: true, textContent: "draft" });
  expect(ask([editor])).toBe("a field of its holds input");
  const empty = Object.assign(new El(), { isContentEditable: true, textContent: "  " });
  expect(ask([empty])).toBe("");
  const host = Object.assign(new El(), { shadowRoot: new Root([input({}, { value: "inside" })]) });
  expect(ask([host])).toBe("a field of its holds input");
  expect(ask([], () => "leave?")).toBe("it asks before it is left (beforeunload)");
});
