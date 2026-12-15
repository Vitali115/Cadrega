import { describe, expect, it } from "vitest";
import { KEPT_NEW_TABS, readKept, writeKept } from "./newTabKept";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
};

// A browser new tab's own view comes back in a page the shell opened again (docs/shell.md, «Pages at rest»).
describe("a new tab's view, kept by its tab", () => {
  it("reads back the site «Più viste» had open and how far it was scrolled", () => {
    const store = memory();
    expect(readKept("t1", store)).toBeNull();
    writeKept("t1", { host: "example.test", top: 412.6 }, store);
    expect(readKept("t1", store)).toEqual({ host: "example.test", top: 413 });
    writeKept("t1", { host: null, top: 0 }, store);
    expect(readKept("t1", store)).toEqual({ host: null, top: 0 });
  });

  it("keeps the most recent tabs only, and takes nothing broken or missing as a view", () => {
    const store = memory();
    for (let i = 0; i <= KEPT_NEW_TABS; i++) writeKept(`t${i}`, { host: null, top: i }, store);
    expect(readKept("t0", store)).toBeNull();
    expect(readKept(`t${KEPT_NEW_TABS}`, store)).toEqual({ host: null, top: KEPT_NEW_TABS });
    expect([...store.m.keys()].filter((k) => k.startsWith("cadrega.newtab.t")).length).toBe(KEPT_NEW_TABS);
    store.setItem("cadrega.newtab.bad", "{nope");
    expect(readKept("bad", store)).toBeNull();
    expect(readKept(undefined, store)).toBeNull();
  });
});
