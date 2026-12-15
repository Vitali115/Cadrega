import { describe, expect, it } from "vitest";
import { KEPT_VIEWS, readView, writeView } from "./tabView";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
};

// A tool tab's view comes back in a page the shell opened again (docs/shell.md, «What a page nobody sees keeps»).
describe("a tab's view, kept by tab", () => {
  it("merges each field as it changes and reads back the whole view", () => {
    const store = memory();
    expect(readView("media:t1", store)).toBeNull();
    writeView("media:t1", { filter: "agent" }, store);
    writeView("media:t1", { kinds: ["generated"] }, store);
    writeView("media:t1", { top: 240 }, store);
    expect(readView("media:t1", store)).toEqual({ filter: "agent", kinds: ["generated"], top: 240 });
    // Another tab's view is its own.
    expect(readView("media:t2", store)).toBeNull();
  });

  it("keeps the most recent views only, and nothing broken or missing", () => {
    const store = memory();
    for (let i = 0; i <= KEPT_VIEWS; i++) writeView(`w:${i}`, { top: i }, store);
    expect(readView("w:0", store)).toBeNull();
    expect(readView(`w:${KEPT_VIEWS}`, store)).toEqual({ top: KEPT_VIEWS });
    store.setItem("cadrega.view.bad", "[1,2]");
    expect(readView("bad", store)).toBeNull();
    store.setItem("cadrega.view.worse", "{nope");
    expect(readView("worse", store)).toBeNull();
    expect(readView(undefined, store)).toBeNull();
  });
});
