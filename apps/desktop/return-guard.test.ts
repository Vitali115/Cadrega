import { expect, it } from "vitest";
import { installReturnGuard, type ReturnWord } from "./return-guard";

/**
 * The composer page's Return guard (return-guard.ts), real, on a stand-in window: listeners in
 * the order they were added (the guard's first, as the preload adds it before the page's own),
 * two chats' boxes, their fields, a field outside them, and the page's own listeners after the
 * guard's. A key event is the browser's own object, which the page's listeners get as it is.
 */
function page(front: string | undefined) {
  const listeners: Array<{ type: string; fn: (e: any) => void }> = [];
  const words: ReturnWord[] = [];
  let clock = 1_000;
  const box = (chat: string, inert = false) => ({ getAttribute: () => chat, hasAttribute: (n: string) => n === "inert" && inert });
  const element = (b: ReturnType<typeof box> | null) => ({ closest: () => b });
  const document = { body: { dataset: { composerFront: front } as Record<string, string | undefined> }, activeElement: null as unknown };
  const win = { addEventListener: (type: string, fn: (e: any) => void) => listeners.push({ type, fn }), document };
  const guard = installReturnGuard(win, (w) => words.push(w), () => clock);
  const fields = { A: element(box("A", front !== "A")), B: element(box("B", front !== "B")), other: element(null) };
  /** What the page's own listeners got: the event objects, as they were. */
  const got: any[] = [];
  for (const type of ["keydown", "keypress", "keyup"]) listeners.push({ type, fn: (e) => got.push(e) });
  /** A key the browser dispatches to the focused element: whether the page's own listeners got it, and its default kept. */
  const key = (type: "keydown" | "keypress" | "keyup", at: keyof typeof fields, extra: Record<string, unknown> = {}) => {
    let stopped = false,
      prevented = false;
    const event = { type, key: "Enter", code: "Enter", keyCode: 13, location: 0, isTrusted: true, target: fields[at], preventDefault: () => (prevented = true), stopImmediatePropagation: () => (stopped = true), ...extra };
    for (const l of listeners) if (l.type === type && !stopped) l.fn(event);
    return { reached: !stopped, prevented, event };
  };
  /** A whole Return: press, character, release, all with one tag (their `location`). */
  const ret = (at: keyof typeof fields, location = 0) => (["keydown", "keypress", "keyup"] as const).map((t) => key(t, at, { location }));
  const seen = () => [...words].reverse().find((w) => w.kind === "seen");
  return { guard, words, seen, got, key, ret, body: document.body, tick: (ms: number) => (clock += ms), expect: (chat: string, until = clock + 1600, ticket = 1, tag = 0) => guard.expect({ chat, until, ticket, tag }) };
}

it("a Return it was told to expect, for its chat in front, its field focused, goes through untouched", () => {
  const p = page("B");
  p.expect("B");
  expect(p.words).toEqual([{ kind: "expecting", ticket: 1 }]);
  const [down, press, up] = p.ret("B");
  expect([down.reached, press.reached, up.reached]).toEqual([true, true, true]);
  // Nothing of the browser's own: the field's handler, its default (a send, a new line) are its own.
  expect([down.prevented, press.prevented, up.prevented]).toEqual([false, false, false]);
  // Its press said to the helper, with its tag: let through.
  expect(p.seen()).toEqual({ kind: "seen", tag: 0, ticket: 1, chat: "B", passed: true, why: null });
});

it("a Return expected for B while the page has A in front is stopped, all of it, and «refused» is said", () => {
  const p = page("A");
  p.expect("B");
  const [down, press, up] = p.ret("A");
  expect([down.reached, press.reached, up.reached]).toEqual([false, false, false]);
  expect([down.prevented, press.prevented, up.prevented]).toEqual([true, true, true]);
  expect(p.got).toEqual([]);
  expect(p.seen()).toMatchObject({ kind: "seen", passed: false, ticket: 1, chat: "B", why: "A in front" });
});

it("a Return expected for B with the focus in A's composer is stopped, though B is in front", () => {
  const p = page("B");
  p.expect("B");
  expect(p.ret("A").map((r) => r.reached)).toEqual([false, false, false]);
  expect(p.seen()).toMatchObject({ kind: "seen", passed: false, why: "the focus in A's composer" });
});

it("a Return past its expectation's bound is stopped", () => {
  const p = page("B");
  p.expect("B");
  p.tick(1601);
  expect(p.ret("B").map((r) => r.reached)).toEqual([false, false, false]);
  expect(p.seen()).toMatchObject({ kind: "seen", passed: false, why: "late" });
});

it("a Return nobody announced (none expected, as in a page loaded again) is stopped", () => {
  const p = page("B");
  expect(p.ret("B").map((r) => r.reached)).toEqual([false, false, false]);
  expect(p.words).toEqual([
    { kind: "seen", tag: 0, ticket: null, chat: null, passed: false, why: "none expected" },
    { kind: "ended", tag: 0, ticket: null, passed: false },
  ]);
});

it("an expectation covers one Return: a second press needs its own", () => {
  const p = page("B");
  p.expect("B");
  expect(p.ret("B").map((r) => r.reached)).toEqual([true, true, true]);
  expect(p.ret("B").map((r) => r.reached)).toEqual([false, false, false]);
  expect(p.seen()).toMatchObject({ kind: "seen", passed: false, why: "none expected" });
  p.expect("B", undefined, 2);
  expect(p.ret("B").map((r) => r.reached)).toEqual([true, true, true]);
});

it("a stopped Return reaches no other listener of the page, in any phase after the guard", () => {
  const p = page("A");
  p.expect("B");
  p.ret("B");
  expect(p.got).toEqual([]);
});

it("keys other than Return, and events the page made itself, are not the guard's", () => {
  const p = page("A");
  expect(p.key("keydown", "A", { key: "a", code: "KeyA", keyCode: 65 }).reached).toBe(true);
  expect(p.key("keydown", "A", { isTrusted: false }).reached).toBe(true);
  expect(p.words).toEqual([]);
});

// Sol's page cases of 5b42e6d0 (review-tests-sol/return-page-review.test.ts), which tested the
// scripted Return (`composer.send`), now gone: written again on the guard, the key being the
// browser's own. Their scenarios: a textarea with no handler of its own (its new line), a form
// whose default button is disabled (no submission), repeat and input method state, a late Return,
// and a menu's own Enter handler.

it("(Sol) an unhandled textarea's Return keeps its native new line: the guard lets the real key through, default and all", () => {
  const p = page("B");
  p.expect("B");
  const [down, press, up] = p.ret("other");
  // The browser's own default (the new line) is not prevented, and nothing is made in its stead.
  expect([down.prevented, press.prevented, up.prevented]).toEqual([false, false, false]);
  expect(p.got.map((e) => e.type)).toEqual(["keydown", "keypress", "keyup"]);
});

it("(Sol) a form whose default button is disabled is not submitted by the guard: it submits nothing, and keeps the browser's rules", () => {
  const p = page("B");
  let submitted = 0;
  const form = { requestSubmit: () => submitted++, querySelector: () => ({ disabled: true }) };
  p.expect("B");
  const down = p.key("keydown", "other", { form });
  expect([down.reached, down.prevented, submitted]).toEqual([true, false, 0]);
});

it("(Sol) repeat and input method state are the browser's own: the page gets the same event", () => {
  const p = page("B");
  p.expect("B");
  const down = p.key("keydown", "B", { repeat: true, isComposing: false });
  expect(p.got[0]).toBe(down.event);
  expect([p.got[0].repeat, p.got[0].isComposing]).toEqual([true, false]);
});

it("(Sol) a Return past its deadline never reaches the page", () => {
  const p = page("B");
  p.expect("B");
  p.tick(5_000);
  expect(p.ret("B").map((r) => r.reached)).toEqual([false, false, false]);
  expect(p.got).toEqual([]);
});

it("(Sol) a menu's own Enter handler gets the real key once, press and release", () => {
  const p = page("B");
  p.expect("B");
  p.key("keydown", "other");
  p.key("keyup", "other");
  expect(p.got.map((e) => e.type)).toEqual(["keydown", "keyup"]);
});

it("a key with another tag is someone else's: stopped, and the armed expectation stays for its own key", () => {
  const p = page("B");
  p.expect("B", undefined, 7, 2);
  // A key still on its way from before (tag 0), then one by the other road (tag 1).
  expect(p.ret("B", 0).map((r) => r.reached)).toEqual([false, false, false]);
  expect(p.seen()).toEqual({ kind: "seen", tag: 0, ticket: null, chat: null, passed: false, why: "another Return's key" });
  expect(p.ret("B", 1).map((r) => r.reached)).toEqual([false, false, false]);
  // Its own key comes after them, and passes.
  expect(p.ret("B", 2).map((r) => r.reached)).toEqual([true, true, true]);
  expect(p.seen()).toEqual({ kind: "seen", tag: 2, ticket: 7, chat: "B", passed: true, why: null });
});

it("the rest of a Return goes through only with its press's tag", () => {
  const p = page("B");
  p.expect("B", undefined, 1, 1);
  expect(p.key("keydown", "B", { location: 1 }).reached).toBe(true);
  expect(p.key("keypress", "B", { location: 2 }).reached).toBe(false);
  expect(p.key("keyup", "B", { location: 2 }).reached).toBe(false);
});

it("an expectation armed after another takes its place: the first one's key, coming late, is someone else's", () => {
  const p = page("B");
  p.expect("B", undefined, 1, 0);
  p.expect("B", undefined, 2, 1);
  expect(p.ret("B", 0).map((r) => r.reached)).toEqual([false, false, false]);
  expect(p.ret("B", 1).map((r) => r.reached)).toEqual([true, true, true]);
});

it("the release of every Return is said as its end, let through or stopped, with its tag", () => {
  const p = page("B");
  p.expect("B", undefined, 4, 1);
  p.ret("B", 1);
  expect(p.words.at(-1)).toEqual({ kind: "ended", tag: 1, ticket: 4, passed: true });
  p.ret("B", 2);
  expect(p.words.at(-1)).toEqual({ kind: "ended", tag: 2, ticket: null, passed: false });
});

it("another tag's character or release is stopped and leaves the Return being handled as it is", () => {
  const p = page("B");
  p.expect("B", undefined, 5, 1);
  expect(p.key("keydown", "B", { location: 1 }).reached).toBe(true);
  // An old Return's character and release, tag 0, between this one's press and release.
  expect(p.key("keypress", "B", { location: 0 }).reached).toBe(false);
  expect(p.key("keyup", "B", { location: 0 }).reached).toBe(false);
  expect(p.words.at(-1)).toEqual({ kind: "ended", tag: 0, ticket: null, passed: false });
  // This one's own go on.
  expect(p.key("keypress", "B", { location: 1 }).reached).toBe(true);
  expect(p.key("keyup", "B", { location: 1 }).reached).toBe(true);
  expect(p.words.at(-1)).toEqual({ kind: "ended", tag: 1, ticket: 5, passed: true });
});

it("an expectation let go unsent says its Return ended, with its tag", () => {
  const p = page("B");
  p.expect("B", undefined, 6, 2);
  p.guard.cancel(6, 2);
  expect(p.words.at(-1)).toEqual({ kind: "ended", tag: 2, ticket: 6, passed: false });
  expect(p.ret("B", 2).map((r) => r.reached)).toEqual([false, false, false]);
});

// Delivery 1: two bands of another Computer's composer page. A Return made for a band generation the
// page has left (the keys moved to the chat beside and back, A → B → A) is stopped, though its chat is
// the one with the keys again; one made for the generation the page has goes through.
it("a Return made for a band generation the page has left is stopped, and one for the band it has goes through", () => {
  const p = page("B");
  p.guard.expect({ chat: "B", until: Number.MAX_SAFE_INTEGER, ticket: 1, tag: 0, band: 3 });
  // The page has applied band 5 (A → B → A since the key was made).
  p.body.dataset.composerBand = "5";
  const stale = p.ret("B");
  expect(stale.map((k) => k.reached)).toEqual([false, false, false]);
  expect(p.seen()).toMatchObject({ kind: "seen", passed: false, chat: "B", why: "the bands changed" });
  p.guard.expect({ chat: "B", until: Number.MAX_SAFE_INTEGER, ticket: 2, tag: 1, band: 5 });
  const fresh = p.ret("B", 1);
  expect(fresh.map((k) => k.reached)).toEqual([true, true, true]);
  expect(p.seen()).toMatchObject({ kind: "seen", passed: true, chat: "B" });
});
