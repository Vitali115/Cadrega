import { afterEach, expect, it, vi } from "vitest";
import { Element, harness } from "./gate-harness";
import { openVisual, setVisualViewer, type VisualOpen } from "./viewer";

// A frame that takes the focus with no sign of the person (2026-11-17: seen in the app, a widget
// never pressed taking the keyboard after each press on the composer): the focus goes back.
let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  setVisualViewer(undefined);
});
async function setup() {
  const h = await harness();
  cleanup = h.cleanup;
  return h;
}

/** The composer's field: it takes the focus, and keeps a selection. */
class Field extends Element {
  value = "Ciao, ecco";
  selectionStart = 0;
  selectionEnd = 0;
  selectionDirection: "forward" | "backward" | "none" = "none";
  isConnected = true;
  focused = 0;
  constructor(private doc: { activeElement: unknown }) {
    super();
  }
  focus() {
    this.focused++;
    this.doc.activeElement = this;
  }
  setSelectionRange(start: number, end: number, direction?: "forward" | "backward" | "none") {
    Object.assign(this, { selectionStart: start, selectionEnd: end, selectionDirection: direction ?? "none" });
  }
}
/** A focus event of the page, as the browser sends it for `target`. */
function focusEvent(doc: EventTarget, type: "focusin" | "focusout", target: unknown) {
  const event = new Event(type);
  Object.defineProperty(event, "target", { value: target });
  doc.dispatchEvent(event);
}
/** The person types in `field`; then a frame takes the focus from it. */
function typeThenTaken(h: Awaited<ReturnType<typeof harness>>, field: Field, frame: unknown) {
  h.doc.activeElement = field;
  focusEvent(h.doc, "focusin", field);
  // Typing: the browser moves the caret; a field keeps it as it loses the focus.
  field.setSelectionRange(3, 7, "backward");
  focusEvent(h.doc, "focusout", field);
  // The browser moves the page's selection when a field is blurred: what the gate kept counts.
  field.setSelectionRange(0, 0);
  h.doc.activeElement = frame;
  h.dispatch(h.win, "blur");
  // Given back once the browser has finished moving the focus (one task later).
  vi.advanceTimersByTime(1);
}

it("a frame taking the focus by itself gives it back to the composer's field, its selection kept", async () => {
  const h = await setup(),
    a = h.host("thief"),
    field = new Field(h.doc);
  h.view(a, true);
  h.settle();
  typeThenTaken(h, field, h.frame(a));
  expect(h.doc.activeElement).toBe(field);
  expect([field.selectionStart, field.selectionEnd, field.selectionDirection]).toEqual([3, 7, "backward"]);
  expect(h.gate.pins).toBe(0);
  expect(h.gate.stats.taken).toBe(1);
  expect(a.stuck).not.toBe(true);
});

it("three takings within a minute give the widget up with its line; a press wakes it again", async () => {
  const h = await setup(),
    a = h.host("thief"),
    b = h.host("slow-thief"),
    field = new Field(h.doc);
  h.view(a, true);
  h.view(b, true);
  h.settle();
  for (let i = 0; i < 3; i++) {
    typeThenTaken(h, field, h.frame(a));
    vi.advanceTimersByTime(500);
  }
  expect(a.stuck).toBe(true);
  expect(h.frame(a)).toBeUndefined();
  const line = (a.element as unknown as Element).children.find((c) => c.className === "visual-stuck");
  expect(line?.textContent).toBe("Questo widget prendeva la tastiera · Ricarica");
  expect(h.doc.activeElement).toBe(field);
  // Two, then one past the minute: not given up.
  typeThenTaken(h, field, h.frame(b));
  typeThenTaken(h, field, h.frame(b));
  // A minute alive (its beats), then the third.
  for (let i = 0; i < 61; i++) {
    vi.advanceTimersByTime(1000);
    h.message(b, { type: "beat" });
  }
  typeThenTaken(h, field, h.frame(b));
  expect(b.stuck).not.toBe(true);
  // A press on the still wakes it, as any still; the line goes.
  h.dispatch(a.element as unknown as Element, "pointerdown");
  expect(h.frame(a)).toBeDefined();
  expect(a.stuck).toBe(false);
  expect((a.element as unknown as Element).children.some((c) => c.className === "visual-stuck")).toBe(false);
});

it("a real press in the widget leaves the focus there", async () => {
  const h = await setup(),
    a = h.host("used"),
    field = new Field(h.doc);
  h.view(a, true);
  h.settle();
  h.dispatch(h.frame(a), "pointerenter");
  typeThenTaken(h, field, h.frame(a));
  expect(h.doc.activeElement).toBe(h.frame(a));
  expect(field.focused).toBe(0);
  expect(h.gate.stats.taken).toBe(0);
  expect(h.gate.pins).toBe(1);
});

it("a widget in the Widget panel's viewer: the person's Tab into it keeps the focus there, a theft goes back", async () => {
  const h = await setup();
  // The viewer (codex/widget-pannello, WidgetViewer.tsx) takes «Apri» through viewer.ts as it is,
  // and shows the page with a VisualBlock of its own, in no `.chat-scroll`.
  const opened: VisualOpen[] = [];
  setVisualViewer((open) => {
    opened.push(open);
    return true;
  });
  const visual = { kind: "widget", sha256: "f".repeat(64), width: 400, height: 200, title: "Viewer page", posters: {} } as unknown as VisualOpen["visual"];
  expect(openVisual({ conversationId: "chat", visual })).toBe(true);
  expect(opened).toHaveLength(1);
  const page = h.host("viewer-page"),
    close = new Field(h.doc);
  h.view(page, true);
  h.settle();
  // Its Tab trap moves the focus by script after the person's Tab: the person's.
  h.dispatch(h.doc, "keydown", { key: "Tab" });
  typeThenTaken(h, close, h.frame(page));
  expect(h.doc.activeElement).toBe(h.frame(page));
  // Past the Tab, the page taking the focus by itself gives it back to the viewer's control.
  vi.advanceTimersByTime(2000);
  typeThenTaken(h, close, h.frame(page));
  expect(h.doc.activeElement).toBe(close);
  expect(h.gate.stats.taken).toBe(1);
});
