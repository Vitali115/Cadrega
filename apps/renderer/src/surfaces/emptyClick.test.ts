import { describe, expect, it } from "vitest";
import { HOLD_MS, watchEmptyClicks } from "./emptyClick";

/** A document with only what the watcher touches: listeners, a layer or not, a selection. */
function page(options: { layer?: boolean; selected?: boolean } = {}) {
  const listeners = new Map<string, (e: unknown) => void>();
  const state = { layer: options.layer ?? false, selected: options.selected ?? false };
  const doc = {
    addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
    querySelector: () => (state.layer ? {} : null),
    getSelection: () => ({ isCollapsed: !state.selected }),
  } as unknown as Document;
  let clicks = 0;
  const stop = watchEmptyClicks(() => clicks++, doc, () => true);
  const at = (x: number, y: number, timeStamp: number, extra: Record<string, unknown> = {}) => ({ button: 0, isPrimary: true, clientX: x, clientY: y, timeStamp, detail: 1, target: {}, ...extra });
  return {
    state,
    stop,
    clicks: () => clicks,
    press: (x: number, y: number, t: number, extra?: Record<string, unknown>) => listeners.get("pointerdown")?.(at(x, y, t, extra)),
    move: (x: number, y: number, t: number) => listeners.get("pointermove")?.(at(x, y, t)),
    release: (x: number, y: number, t: number, extra?: Record<string, unknown>) => listeners.get("pointerup")?.(at(x, y, t, extra)),
  };
}

describe("a click on nothing", () => {
  it("is a press let go where it was, soon", () => {
    const p = page();
    p.press(100, 100, 0);
    p.move(102, 101, 50);
    p.release(102, 101, 120);
    expect(p.clicks()).toBe(1);
  });

  it("is not a hold, a drag, a double click, or a click with a key down", () => {
    const p = page();
    p.press(100, 100, 0);
    p.release(100, 100, HOLD_MS + 1);
    p.press(100, 100, 1000);
    p.move(120, 100, 1050);
    p.release(100, 100, 1100);
    p.press(100, 100, 2000);
    p.release(100, 100, 2050, { detail: 2 });
    p.press(100, 100, 3000, { metaKey: true });
    p.release(100, 100, 3050);
    p.press(100, 100, 4000, { button: 2 });
    p.release(100, 100, 4050, { button: 2 });
    expect(p.clicks()).toBe(0);
  });

  it("is not the press that closes a menu, nor one with text selected", () => {
    const p = page({ layer: true });
    p.press(10, 10, 0);
    p.release(10, 10, 50);
    p.state.layer = false;
    p.state.selected = true;
    p.press(10, 10, 100);
    p.release(10, 10, 150);
    expect(p.clicks()).toBe(0);
    p.state.selected = false;
    p.press(10, 10, 200);
    p.release(10, 10, 250);
    expect(p.clicks()).toBe(1);
    p.stop();
    p.press(10, 10, 300);
    p.release(10, 10, 350);
    expect(p.clicks()).toBe(1);
  });
});
