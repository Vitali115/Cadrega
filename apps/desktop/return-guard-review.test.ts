// Sol's check of 8d7a5702 (review-tests-sol/guard-review.test.ts), copied next to the code.
// ADAPTED, nothing else: the import path, and «two already acknowledged expectations…» arms the
// second after the first Return (one Return at a time).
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
    const event = { type, key: "Enter", code: "Enter", keyCode: 13, isTrusted: true, target: fields[at], preventDefault: () => (prevented = true), stopImmediatePropagation: () => (stopped = true), ...extra };
    for (const l of listeners) if (l.type === type && !stopped) l.fn(event);
    return { reached: !stopped, prevented, event };
  };
  /** A whole Return: press, character, release. */
  const ret = (at: keyof typeof fields) => (["keydown", "keypress", "keyup"] as const).map((t) => key(t, at));
  return { guard, words, got, key, ret, document, fields, tick: (ms: number) => (clock += ms), expect: (chat: string, until = clock + 1600, ticket = 1) => guard.expect({ chat, until, ticket }) };
}


it("keypress for B cannot act in A after a chat switch between keydown and character",()=>{const p=page("B");p.expect("B");expect(p.key("keydown","B").reached).toBe(true);p.document.body.dataset.composerFront="A";expect(p.key("keypress","A").reached).toBe(false);});
it("keyup for B cannot reach A after the chat switches",()=>{const p=page("B");p.expect("B");expect(p.key("keydown","B").reached).toBe(true);p.document.body.dataset.composerFront="A";expect(p.key("keyup","A").reached).toBe(false);});
it("an allowed press cannot allow later character past its bound",()=>{const p=page("B");p.expect("B");p.key("keydown","B");p.tick(1601);expect(p.key("keypress","B").reached).toBe(false);});
// ADAPTED (78025d08 review): the helper arms one Return at a time, so the second expectation is
// armed once the first Return's press was seen (it armed both before the first key).
it("two already acknowledged expectations must cover two real Returns",()=>{const p=page("B");p.expect("B",undefined,1);expect(p.ret("B").every(e=>e.reached)).toBe(true);p.expect("B",undefined,2);expect(p.ret("B").every(e=>e.reached)).toBe(true);});
it("each press of a held Return with its own expectation preserves repeat and reaches a newline field",()=>{const p=page("B");p.expect("B",undefined,1);expect(p.key("keydown","other",{repeat:false}).reached).toBe(true);p.expect("B",undefined,2);expect(p.key("keydown","other",{repeat:true}).reached).toBe(true);});
it("a key before expecting is stored is stopped",()=>{const p=page("B");expect(p.key("keydown","B").reached).toBe(false);p.expect("B");expect(p.ret("B").every(e=>e.reached)).toBe(true);});
