import { afterEach, expect, it } from "vitest";
import { vi } from "vitest";
import { harness } from "./gate-harness";

// The second review's rules (2026-11-17) from the side the review did not try: what the
// person does still counts.
let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});
async function setup() {
  const h = await harness();
  cleanup = h.cleanup;
  return h;
}

it("a frame taking the focus with the pointer over it, or after a Tab, is pinned", async () => {
  const h = await setup(),
    a = h.host("pointed"),
    b = h.host("tabbed"),
    c = h.host("tabbed-long-ago");
  for (const x of [a, b, c]) h.view(x, true);
  h.settle();
  h.dispatch(h.frame(a), "pointerenter");
  h.doc.activeElement = h.frame(a);
  h.dispatch(h.win, "blur");
  expect(h.gate.pins).toBe(1);
  // The pointer left it: a focus it takes then is a script's.
  h.dispatch(h.frame(a), "pointerleave");
  h.doc.activeElement = h.frame(c);
  h.dispatch(h.win, "blur");
  expect(h.gate.pins).toBe(1);
  h.dispatch(h.doc, "keydown", { key: "Tab" });
  h.doc.activeElement = h.frame(b);
  h.dispatch(h.win, "blur");
  expect(h.gate.pins).toBe(2);
  vi.advanceTimersByTime(5000);
  h.doc.activeElement = h.frame(c);
  h.dispatch(h.win, "blur");
  expect(h.gate.pins).toBe(2);
  // Pinned, they stay live out of view; the third goes.
  for (const x of [a, b, c]) h.view(x, false);
  h.settle();
  expect([h.frame(a), h.frame(b), h.frame(c)].map(Boolean)).toEqual([true, true, false]);
});

it("the pointer's entry is spent by a scroll and by the window losing the focus", async () => {
  const h = await setup(),
    a = h.host("scrolled"),
    b = h.host("blurred");
  h.view(a, true);
  h.view(b, true);
  h.settle();
  h.dispatch(h.frame(a), "pointerenter");
  h.dispatch(h.doc, "scroll");
  h.doc.activeElement = h.frame(a);
  h.dispatch(h.win, "blur");
  expect(h.gate.pins).toBe(0);
  h.dispatch(h.frame(b), "pointerenter");
  h.doc.activeElement = null;
  h.dispatch(h.win, "blur");
  h.doc.activeElement = h.frame(b);
  h.dispatch(h.win, "blur");
  expect(h.gate.pins).toBe(0);
  // The host saw both frames take the focus (the checks read it), and pinned neither.
  expect(h.gate.stats.focus).toBe(2);
});

it("in an island of the native timeline a frame taking the focus pins nothing", async () => {
  const h = await setup(),
    a = h.host("island");
  h.view(a, true);
  h.settle();
  h.gate.judgeFocus = false;
  h.dispatch(h.frame(a), "pointerenter");
  h.doc.activeElement = h.frame(a);
  h.dispatch(h.win, "blur");
  expect(h.gate.pins).toBe(0);
  expect(h.gate.stats.focus).toBe(1);
});

it("a page's long task holds that page alone while the view moves", async () => {
  const h = await setup(),
    a = h.host("busy"),
    b = h.host("calm");
  h.view(a, true);
  h.view(b, true);
  h.settle();
  h.message(a, { type: "size", height: 200 });
  h.message(b, { type: "size", height: 200 });
  vi.advanceTimersByTime(850);
  h.message(a, { type: "busy", ms: 400 });
  h.dispatch(h.doc, "scroll");
  expect(a.element.dataset.live).toBe("held");
  expect(b.element.dataset.live).toBe("ready");
  // Settled, it shows again.
  h.settle();
  expect(a.element.dataset.live).toBe("ready");
});

it("a frame back in view has its silence counted from then", async () => {
  const h = await setup(),
    a = h.host("away");
  h.view(a, true);
  h.settle();
  h.gate.wake(a);
  h.view(a, false);
  vi.advanceTimersByTime(14_000);
  h.view(a, true);
  // Silent 14 s out of view and 1.5 s in view: not given up.
  vi.advanceTimersByTime(1500);
  expect(a.stuck).not.toBe(true);
  vi.advanceTimersByTime(13_600);
  expect(a.stuck).toBe(true);
});

it("a page the person woke keeps its place in view past the next settle, never a ninth frame", async () => {
  const h = await setup();
  const bare = Array.from({ length: 8 }, (_, i) => h.host(`bare${i}`));
  for (const x of bare) {
    x.still = false;
    h.view(x, true);
  }
  h.settle();
  const pressed = h.host("pressed");
  h.view(pressed, true);
  h.dispatch(pressed.element, "pointerdown");
  expect(h.gate.size).toBe(8);
  expect(h.frame(pressed)).toBeDefined();
  // Scrolled a little and settled again: the person's page, in view, comes before the others.
  h.dispatch(h.doc, "scroll");
  vi.advanceTimersByTime(400);
  expect(h.frame(pressed)).toBeDefined();
  expect(h.gate.size).toBe(8);
});
