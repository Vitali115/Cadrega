import { afterEach, beforeEach, expect, it, vi } from "vitest";
// The renderer's modules read the page's globals as they load: another Computer's page.
vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>;
  const media = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  g.window ??= { cadregaDesktop: { inWindow: true, computer: "Studio" }, location: { search: "" }, matchMedia: media, addEventListener() {}, removeEventListener() {} };
  g.matchMedia ??= media;
  g.location ??= { search: "", hash: "" };
});
import { ARM_ARMED, ARM_MS, armAnchor, armControl, installArming, onArmRefused } from "./arming";
import { LIST_MOVED, stopStartedChat, stopSaid, type StopSaid } from "../orchestraChats";

// The arming rule (arming.ts), the real gate on a stand-in DOM: elements with their attributes and
// boxes, `closest` for the selectors the gate uses, events that go through the document's capture
// listeners and then bubble from their target, a clock the test moves, a mutation observer the test
// fires (as React's commit would), frames the test runs.

type Rect = { x: number; y: number; width: number; height: number };
type Listener = (event: Ev) => void;
class Ev {
  defaultPrevented = false;
  stopped = false;
  halted = false;
  constructor(public type: string, public target: El, public detail = 1, public extra: Record<string, unknown> = {}) {}
  preventDefault() {
    this.defaultPrevented = true;
  }
  stopPropagation() {
    this.stopped = true;
  }
  stopImmediatePropagation() {
    this.stopped = this.halted = true;
  }
}
const matches = (el: El, selector: string) =>
  selector.split(",").some((part) => {
    const s = part.trim();
    const m = /^([a-z]*)((?:\[[^\]]+\])*)$/.exec(s);
    if (!m) return false;
    if (m[1] && el.tag !== m[1]) return false;
    for (const [, name, value] of m[2].matchAll(/\[([\w-]+)(?:='([^']*)')?\]/g)) {
      if (!el.attrs.has(name!)) return false;
      if (value !== undefined && el.attrs.get(name!) !== value) return false;
    }
    return true;
  });
class El {
  attrs = new Map<string, string>();
  children: El[] = [];
  parent: El | null = null;
  listeners = new Map<string, Listener[]>();
  rect: Rect = { x: 0, y: 0, width: 100, height: 20 };
  visible = true;
  dataset: Record<string, string> = {};
  constructor(public tag: string, attrs: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
  }
  add(child: El) {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  getAttribute(n: string) {
    return this.attrs.get(n) ?? null;
  }
  setAttribute(n: string, v: string) {
    this.attrs.set(n, v);
  }
  removeAttribute(n: string) {
    this.attrs.delete(n);
  }
  hasAttribute(n: string) {
    return this.attrs.has(n);
  }
  /** Its box in the page: its own place inside its parent's, as a layout would place it. */
  getBoundingClientRect(): Rect {
    const p = this.parent?.getBoundingClientRect();
    return { ...this.rect, x: this.rect.x + (p?.x ?? 0), y: this.rect.y + (p?.y ?? 0) };
  }
  /** Drawn: itself and every parent (visibility is inherited). */
  checkVisibility(): boolean {
    return this.visible && (this.parent ? this.parent.checkVisibility() : true);
  }
  closest(selector: string): El | null {
    for (let at: El | null = this; at; at = at.parent) if (matches(at, selector)) return at;
    return null;
  }
  addEventListener(type: string, fn: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  removeEventListener(type: string, fn: Listener) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn));
  }
  dispatchEvent(event: Ev) {
    for (let at: El | null = this; at && !event.stopped; at = at.parent) for (const fn of at.listeners.get(event.type) ?? []) if (!event.halted) fn(event);
    return !event.defaultPrevented;
  }
  all(): El[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
}
function page() {
  const body = new El("body");
  const capture = new Map<string, Listener[]>();
  let observer: ((records: unknown[]) => void) | null = null;
  let frames: Array<() => void> = [];
  let clock = 1_000;
  const doc = {
    body,
    defaultView: null as unknown,
    querySelectorAll: (selector: string) => body.all().filter((el) => matches(el, selector)),
    addEventListener: (type: string, fn: Listener) => capture.set(type, [...(capture.get(type) ?? []), fn]),
    removeEventListener: (type: string, fn: Listener) => capture.set(type, (capture.get(type) ?? []).filter((f) => f !== fn)),
  };
  const view = {
    MutationObserver: class {
      constructor(fn: (records: unknown[]) => void) {
        observer = fn;
      }
      observe() {}
      disconnect() {}
    },
    CustomEvent: class extends Ev {
      constructor(type: string, init: { detail?: unknown }) {
        super(type, null as unknown as El, 0, { detail: init.detail });
      }
    },
    requestAnimationFrame: (fn: () => void) => (frames.push(fn), frames.length),
    cancelAnimationFrame: () => {},
    addEventListener() {},
    removeEventListener() {},
  };
  // The gate's refusal event is fired at an element: its target is that element.
  const realDispatch = El.prototype.dispatchEvent;
  El.prototype.dispatchEvent = function (this: El, event: Ev) {
    if (!event.target) event.target = this;
    return realDispatch.call(this, event);
  };
  const gate = installArming(doc as never, () => clock, view as never);
  /** The person's press and release on `el`: the document's capture listeners first, then the target's own, then up. */
  const fire = (type: string, el: El, detail = 1) => {
    const event = new Ev(type, el, detail);
    for (const fn of capture.get(type) ?? []) if (!event.halted) fn(event);
    if (!event.halted) el.dispatchEvent(event);
    return event;
  };
  const click = (el: El) => {
    fire("pointerdown", el);
    return fire("click", el);
  };
  return {
    body,
    gate,
    click,
    fire,
    /** React committed a change (a redraw): the observer hears it at once. */
    commit: () => observer?.([{ type: "childList" }]),
    frame: () => {
      const run = frames;
      frames = [];
      for (const fn of run) fn();
    },
    tick: (ms: number) => {
      clock += ms;
      vi.advanceTimersByTime(ms);
    },
    restore: () => (El.prototype.dispatchEvent = realDispatch),
  };
}
let restore: (() => void) | undefined;
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  restore?.();
  vi.useRealTimers();
});
const mark = (attrs: Record<string, string | undefined>) => Object.fromEntries(Object.entries(attrs).filter(([, v]) => v !== undefined)) as Record<string, string>;

// ── The module ─────────────────────────────────────────────────────────────────────────────────

it("a new anchor is unarmed until ARM_MS; the same subject moved is unarmed again; still, it stays armed across redraws that change nothing", () => {
  const p = page();
  restore = p.restore;
  const row = p.body.add(new El("div", armAnchor("job:A")));
  const stop = row.add(new El("button", mark(armControl)));
  const acted: string[] = [];
  stop.addEventListener("click", () => acted.push("A"));
  p.commit();
  expect(p.click(stop).defaultPrevented).toBe(true);
  expect(acted).toEqual([]);
  p.tick(ARM_MS - 1);
  expect(p.click(stop).defaultPrevented, "still unarmed one ms before").toBe(true);
  p.tick(1);
  expect(row.hasAttribute(ARM_ARMED), "marked armed for the readers").toBe(true);
  p.click(stop);
  expect(acted).toEqual(["A"]);
  // A redraw that changes nothing keeps it armed.
  p.commit();
  p.frame();
  p.click(stop);
  expect(acted).toEqual(["A", "A"]);
  // Moved (another row left above it): unarmed again, and its mark goes.
  row.rect = { ...row.rect, y: 60 };
  p.commit();
  expect(row.hasAttribute(ARM_ARMED)).toBe(false);
  p.click(stop);
  expect(acted).toHaveLength(2);
  p.tick(ARM_MS);
  p.click(stop);
  expect(acted).toHaveLength(3);
});

it("a scroll disarms; a control revealed by hover follows its row's clock, not its own", () => {
  const p = page();
  restore = p.restore;
  const row = p.body.add(new El("div", armAnchor("job:A")));
  p.commit();
  p.tick(ARM_MS);
  // The hover reveals the stop now: the row has been still, so the stop acts at once.
  const stop = row.add(new El("button", mark(armControl)));
  const acted: string[] = [];
  stop.addEventListener("click", () => acted.push("stop"));
  p.commit();
  p.click(stop);
  expect(acted).toEqual(["stop"]);
  // A scroll moves every row: the press right after it is refused.
  row.rect = { ...row.rect, y: row.rect.y - 30 };
  p.fire("scroll", row);
  p.click(stop);
  expect(acted).toEqual(["stop"]);
});

it("a press refused is refused through its click; a click whose press began on another control is refused too; a keyboard activation checks the anchor", () => {
  const p = page();
  restore = p.restore;
  const a = p.body.add(new El("div", armAnchor("job:A")));
  const b = p.body.add(new El("div", armAnchor("job:B")));
  b.rect = { ...b.rect, y: 40 };
  const stopA = a.add(new El("button", mark(armControl)));
  const stopB = b.add(new El("button", mark(armControl)));
  const acted: string[] = [];
  stopA.addEventListener("click", () => acted.push("A"));
  stopB.addEventListener("click", () => acted.push("B"));
  p.commit();
  p.tick(ARM_MS);
  // Pressed on A, released on B: no click for either.
  p.fire("pointerdown", stopA);
  p.fire("click", stopB);
  expect(acted).toEqual([]);
  // Space on a focused stop (a click with no press): acts when its row has been still.
  p.fire("click", stopA, 0);
  expect(acted).toEqual(["A"]);
});

it("a page of THIS Mac: no gate is installed, and a click right after a redraw acts as before", async () => {
  vi.resetModules();
  const listeners: string[] = [];
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: false } });
  vi.stubGlobal("document", { addEventListener: (type: string) => listeners.push(type), body: { dataset: {} } });
  const { armingGate } = await import("./arming");
  expect(armingGate()).toBeNull();
  expect(listeners).toEqual([]);
  vi.unstubAllGlobals();
});

// ── Rows: the Subagenti page and the Riepilogo's card ───────────────────────────────────────────

it("a redraw that puts B's row where A's was: a click inside ARM_MS sends NO orchestra.stop and says «moved»; after it, B's own subject", async () => {
  const p = page();
  restore = p.restore;
  const requests: unknown[] = [];
  const client = { request: async (command: unknown) => (requests.push(command), { stop: "requested" }) } as never;
  const subjectA = { kind: "run", parent: "M", runId: "ra" } as never;
  const subjectB = { kind: "run", parent: "M", runId: "rb" } as never;
  /** A row as OrchestraRows draws it: the anchor with its job, its actions with the stop and the said slot. */
  const row = (id: string, stop: never, y: number) => {
    const el = p.body.add(new El("div", armAnchor(`job:${id}:${JSON.stringify(stop)}`)));
    el.rect = { ...el.rect, y };
    const actions = el.add(new El("span"));
    let said: StopSaid = null;
    onArmRefused(actions as never, () => (said = stopSaid("moved", LIST_MOVED)));
    const button = actions.add(new El("button", mark(armControl)));
    button.addEventListener("click", () => void stopStartedChat(client, { id, stop }).then((s) => (said = s)));
    return { el, button, said: () => said };
  };
  const a = row("A", subjectA, 100);
  const b = row("B", subjectB, 140);
  p.commit();
  p.tick(ARM_MS * 3);
  // A finishes and goes into the fold: B's row comes up where A's was, just before the press lands.
  a.el.remove();
  b.el.rect = { ...b.el.rect, y: 100 };
  p.commit();
  p.click(b.button);
  await Promise.resolve();
  expect(requests, "nothing sent").toEqual([]);
  expect(b.said()).toEqual({ key: "moved", words: LIST_MOVED });
  // The person has now seen B there: a press acts, with B's own subject.
  p.tick(ARM_MS);
  p.click(b.button);
  await Promise.resolve();
  expect(requests).toEqual([{ method: "orchestra.stop", conversationId: "B", subject: subjectB }]);
});

// ── A band of the composer page ──────────────────────────────────────────────────────────────────

it("the chat beside goes from A to B in slot 1: a click on B's «Consenti» inside ARM_MS sends NO approval.resolve; after it, B's ids; the keys moving disarm nothing", () => {
  const p = page();
  restore = p.restore;
  const resolved: unknown[] = [];
  /** A band as ComposerSurface lays it out, with a permission card as PermissionCard draws it. */
  const band = (chat: string, request: string, slot: "1" | "none") => {
    const box = p.body.add(new El("div", armAnchor(`band:${chat}`)));
    const place = () => {
      box.rect = slot === "1" ? { x: 0, y: 400, width: 474, height: 400 } : { x: 0, y: 0, width: 474, height: 400 };
      box.visible = slot === "1";
    };
    place();
    let said = 0;
    onArmRefused(box as never, () => said++);
    const card = box.add(new El("section", { ...armAnchor(`card:${chat}:${request}`), ...mark(armControl) }));
    const allow = card.add(new El("button"));
    allow.addEventListener("click", () => resolved.push({ method: "approval.resolve", conversationId: chat, id: request }));
    return { box, allow, said: () => said, show: (to: "1" | "none") => ((slot = to), place()) };
  };
  const a = band("A", "req-a", "1");
  const b = band("B", "req-b", "none");
  p.commit();
  p.tick(ARM_MS * 3);
  // B shown beside the parent where A was: B's box takes slot 1, A's is kept out of sight.
  a.show("none");
  b.show("1");
  p.commit();
  p.click(b.allow);
  expect(resolved, "nothing sent").toEqual([]);
  expect(b.said(), "said on B's band").toBe(1);
  p.tick(ARM_MS);
  // The keys moving between the bands (the parent's field, then the child's) change no band.
  p.body.dataset.composerFront = "parent";
  p.commit();
  p.body.dataset.composerFront = "B";
  p.commit();
  p.click(b.allow);
  expect(resolved).toEqual([{ method: "approval.resolve", conversationId: "B", id: "req-b" }]);
});
