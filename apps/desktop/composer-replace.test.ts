import { afterEach, expect, it, vi } from "vitest";
import { installInput } from "./shell-input";

afterEach(() => vi.unstubAllGlobals());

/**
 * The page's own check of a replacement named for a chat (shell-input.ts `field.replace` with
 * `chat`), on the real isolated-world script: only the DOM is a stand-in (two chats' boxes, their
 * fields). Return is the real key, guarded by return-guard.ts (return-guard.test.ts).
 */
function page(front: string | undefined) {
  class Element {
    events: string[] = [];
    clicked = 0;
    shadowRoot = null;
    constructor(
      public tagName: string,
      public box: Box | null,
      private kinds: string[],
    ) {}
    matches(selector: string) {
      return selector.split(",").some((s) => this.kinds.includes(s.trim()));
    }
    closest(selector: string) {
      return selector === "[data-composer-chat]" ? this.box : null;
    }
    dispatchEvent(event: { type: string; init: { key: string } }) {
      this.events.push(`${event.type} ${event.init.key}`);
      return true;
    }
    click() {
      this.clicked++;
    }
  }
  class Box {
    constructor(
      public chat: string,
      public inert = false,
    ) {}
    getAttribute(name: string) {
      return name === "data-composer-chat" ? this.chat : null;
    }
    hasAttribute(name: string) {
      return name === "inert" && this.inert;
    }
  }
  class Area extends Element {
    value = "testo";
    selectionStart = 5;
    selectionEnd = 5;
    type = "textarea";
    setSelectionRange(start: number, end: number) {
      this.selectionStart = start;
      this.selectionEnd = end;
    }
    getBoundingClientRect() {
      return { width: 0, height: 0 };
    }
  }
  const window: any = {};
  const document: any = { activeElement: null, designMode: "off", addEventListener() {}, body: { dataset: { composerFront: front } }, execCommand: () => true };
  class KeyboardEvent {
    constructor(
      public type: string,
      public init: { key: string },
    ) {}
  }
  class Input {}
  for (const [name, value] of Object.entries({ window, document, HTMLTextAreaElement: Area, HTMLInputElement: Input, HTMLElement: Element, KeyboardEvent, addEventListener() {} })) vi.stubGlobal(name, value);
  installInput();
  const boxA = new Box("A", front !== "A"),
    boxB = new Box("B", front !== "B");
  const fieldA = new Area("TEXTAREA", boxA, ["textarea.composer-input"]),
    fieldB = new Area("TEXTAREA", boxB, ["textarea.composer-input"]),
    button = new Element("BUTTON", null, ["button"]);
  const until = Date.now() + 800;
  return {
    document,
    fieldA,
    fieldB,
    button,
    boxA,
    replace: (chat: string) => window.__cadrega.field.replace({ element: 0, start: 0, end: 1, was: null, text: "T", until, chat }),
    insert: (chat: string) => window.__cadrega.field.insert({ chat, text: "e" }),
    window,
  };
}

it("a replacement named for B is not made in A's field, nor with A in front", () => {
  const p = page("B");
  p.boxA.inert = false;
  p.document.activeElement = p.fieldA;
  expect(p.replace("B")).toBe(false);
  const q = page("A");
  q.document.activeElement = q.fieldB;
  expect(q.replace("B")).toBe(false);
  const r = page("B");
  r.document.activeElement = r.fieldB;
  expect(r.replace("B")).toBe(true);
});

it("text typed for B: refused in A's field, «read-only» in B's while a message goes, «nothing» with the focus on nothing", () => {
  const p = page("B");
  p.document.activeElement = p.fieldA;
  p.boxA.inert = false;
  expect(p.insert("B")).toBe("refused");
  const q = page("B");
  q.document.activeElement = q.fieldB;
  (q.fieldB as any).readOnly = true;
  let written = 0;
  q.document.execCommand = () => (written++, true);
  expect(q.insert("B")).toBe("read-only");
  expect(written).toBe(0);
  (q.fieldB as any).readOnly = false;
  expect(q.insert("B")).toBe("applied");
  expect(written).toBe(1);
  // The focus on nothing: the browser's insert takes nothing, and the helper is told it was lost.
  const r = page("B");
  r.document.activeElement = null;
  r.document.execCommand = () => false;
  expect(r.insert("B")).toBe("nothing");
  // On a button the person pressed: nothing typed, as in a browser, and no loss.
  r.document.activeElement = r.button;
  expect(r.insert("B")).toBe("not a field");
});

it("a deleting key for B: refused in A's field, the page's handlers first, else the page's own delete; nothing for a hidden composer", () => {
  const p = page("B");
  p.document.activeElement = p.fieldA;
  p.boxA.inert = false;
  const del = (q: ReturnType<typeof page>) => (q as any).window.__cadrega.field.delete({ chat: "B", key: "Backspace", direction: "backward", granularity: null });
  expect(del(p)).toBe("refused");
  const q = page("B");
  q.document.activeElement = q.fieldB;
  const run: string[] = [];
  (q as any).window.getSelection = () => ({ isCollapsed: true, modify: (...a: string[]) => run.push(`modify ${a.join(" ")}`) });
  q.document.execCommand = (c: string) => (run.push(c), true);
  expect(del(q)).toBe("applied");
  expect(run).toEqual(["delete"]);
  expect(q.fieldB.events).toEqual(["keydown Backspace"]);
  // A handler of the page took the key (the last chat attached): no delete of the page's own.
  (q.fieldB as any).dispatchEvent = () => false;
  expect(del(q)).toBe("applied");
  expect(run).toEqual(["delete"]);
  // The composer of the chat in front not meant to show: nothing, and no word.
  q.document.body.dataset.composerHidden = "1";
  expect(del(q)).toBe("hidden");
  expect(q.insert("B")).toBe("hidden");
});

// Delivery 1: two bands of another Computer's composer page. Text, a replacement, an Edit command and
// a delete named for the band generation the page has left (A → B → A) are refused, though their chat
// has the keys again; named for the generation the page has, they apply. Named for none, as before.
it("text, a replacement, an Edit command and a delete made for a band generation the page has left are refused", () => {
  const p = page("A");
  p.document.activeElement = p.fieldA;
  p.document.body.dataset.composerBand = "5";
  const field = p.window.__cadrega.field;
  const until = Date.now() + 800;
  expect(field.insert({ chat: "A", band: 3, text: "e" })).toBe("refused");
  expect(field.replace({ element: 0, start: 0, end: 1, was: null, text: "T", until, chat: "A", band: 3 })).toBe(false);
  expect(field.edit({ chat: "A", band: 3, action: "selectAll" })).toBe("refused");
  expect(field.delete({ chat: "A", band: 3, key: "Backspace", direction: "backward", granularity: null })).toBe("refused");
  expect(field.insert({ chat: "A", band: 5, text: "e" })).toBe("applied");
  expect(field.insert({ chat: "A", text: "e" })).toBe("applied");
  // The band with the keys is B now: A's text is not taken, whatever band it names.
  p.document.body.dataset.composerFront = "B";
  expect(field.insert({ chat: "A", band: 5, text: "e" })).toBe("refused");
});
