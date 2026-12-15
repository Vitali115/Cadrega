// Artefatti v3: what the helper's page script (shell-input.ts) keeps of an artifact's drag, on
// the real script with a stand-in page: the artifact belongs to the drag whose dragstart the
// page's own document heard, read once by the helper, and to no later drag.
import { afterEach, expect, it, vi } from "vitest";
import { installInput } from "./shell-input";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const TYPE = "application/x-cadrega-artifact";
const REF = JSON.stringify({ kind: "page", id: "p1", title: "Note" });

function page() {
  const listeners: Array<{ type: string; capture: boolean; run: (event: unknown) => void }> = [];
  const window: { __cadrega?: { drag: { take(): { artifact?: string; rect: number[] } | null } } } = {};
  const document = { activeElement: null, designMode: "off", addEventListener() {}, body: { dataset: {} }, execCommand: () => true };
  class Element {}
  class MutationObserver {
    observe() {}
  }
  for (const [name, value] of Object.entries({
    window,
    document,
    MutationObserver,
    HTMLTextAreaElement: class {},
    HTMLInputElement: class {},
    HTMLElement: Element,
    KeyboardEvent: class {},
    getSelection: () => null,
    addEventListener: (type: string, run: (event: unknown) => void, capture?: boolean) => listeners.push({ type, capture: !!capture, run }),
  }))
    vi.stubGlobal(name, value);
  installInput();
  /** An event at the window: its capture listeners, then (the page's handlers between) its bubble ones. */
  const fire = (type: string, event: unknown) => {
    for (const l of listeners.filter((l) => l.type === type && l.capture)) l.run(event);
    for (const l of listeners.filter((l) => l.type === type && !l.capture)) l.run(event);
  };
  const dragstart = (payload: string, cancelled = false) =>
    fire("dragstart", {
      clientX: 10,
      clientY: 20,
      target: { getBoundingClientRect: () => ({ x: 0, y: 0, width: 160, height: 120 }) },
      dataTransfer: { getData: (type: string) => (type === TYPE ? payload : "") },
      defaultPrevented: cancelled,
    });
  return { take: () => window.__cadrega!.drag.take(), dragstart, dragend: () => fire("dragend", {}) };
}

it("an artifact belongs to its own drag, read once", () => {
  const p = page();
  p.dragstart(REF);
  const taken = p.take();
  expect(taken?.artifact).toBe(REF);
  expect(taken?.rect).toEqual([0, 0, 160, 120]);
  // A later drag from a frame of the page (the window hears no dragstart): it inherits nothing.
  expect(p.take()).toBeNull();
});

it("a drag that never began leaves no artifact for a later one", () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
  const p = page();
  // Its dragstart heard, the drag never intercepted (the tile left the page, the drag aborted).
  p.dragstart(REF);
  now.mockReturnValue(1_000_000 + 2001);
  // The next interception is a frame's drag, seconds on: the picture's place maybe, never the artifact.
  expect(p.take()?.artifact).toBeUndefined();
  // Within the window it is still its own drag's.
  now.mockReturnValue(2_000_000);
  p.dragstart(REF);
  now.mockReturnValue(2_000_000 + 1500);
  expect(p.take()?.artifact).toBe(REF);
});

it("a dragstart the page cancelled, a drag ended, a drag without one: no artifact", () => {
  const p = page();
  p.dragstart(REF, true);
  expect(p.take()?.artifact).toBeUndefined();
  p.dragstart(REF);
  p.dragend();
  expect(p.take()?.artifact).toBeUndefined();
  p.dragstart(REF);
  p.dragstart("");
  expect(p.take()?.artifact).toBeUndefined();
  p.dragstart("x".repeat(16_385));
  expect(p.take()?.artifact).toBeUndefined();
});
