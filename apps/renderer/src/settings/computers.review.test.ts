import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { createComputersStore } from "./computersStore";

/**
 * GPT-6.2 Astra's reading of step A at 9831d712 (review-tests/app-boundaries.test.ts): the page's
 * proofs, as she wrote them (paths only).
 */
it("A3 reopening the sheet while its old ID is in flight cancels the old pairing", async () => {
  let finish!: (v: { id: string }) => void;
  const cancel = vi.fn(async () => {});
  const store = createComputersStore({ offer: () => new Promise((r) => { finish = r; }), cancel } as any);
  const attempt = store.offer();
  store.close();
  store.startAccept();
  finish({ id: "earlier" });
  await attempt;
  expect({ id: store.state.get().sheet?.id, cancelled: cancel.mock.calls }).toEqual({ id: null, cancelled: [["earlier"]] });
});

it("A15 the idle empty Settings page does not create a refresh interval", () => {
  const page = readFileSync(new URL("./ComputerSettings.tsx", import.meta.url), "utf8");
  expect(page).toMatch(/const now = useClock\(fixedNow\)/);
  const start = page.indexOf("function useClock(");
  const source = page.slice(start).replace("fixed?: number", "fixed");
  const setInterval = vi.fn(() => 1), clearInterval = vi.fn();
  let cleanup: (() => void) | undefined;
  runInNewContext(source + "\nuseClock()", { useState: () => [1, () => {}], useEffect: (f: () => () => void) => { cleanup = f(); }, setInterval, clearInterval });
  cleanup?.();
  expect(setInterval).not.toHaveBeenCalled();
});
