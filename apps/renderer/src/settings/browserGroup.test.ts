import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { BROWSER_SAY, ComputerSettingsPanel, browserOn } from "./ComputerSettings";
import { computersFake } from "./computersFake";
import { createComputersStore } from "./computersStore";

/**
 * Delivery 3, Settings › Computer «Browser da altri Computer» on this Computer's own page: one switch,
 * off by default, written by this window's helper; the plain words of what it allows and why it is
 * off; in a window on another Computer, a notice and no control.
 */
const NOW = new Date(2026, 10, 24, 12, 0).getTime();
const decode = (s: string) => s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const original = (globalThis as { window?: unknown }).window;
afterEach(() => {
  (globalThis as { window?: unknown }).window = original;
});

function withSwitch(served = true) {
  const fake = computersFake({ now: NOW });
  let on = false;
  const calls: boolean[] = [];
  const view = fake.view.bind(fake);
  fake.view = async () => ({ ...(await view()), browserFromOthers: on });
  if (served)
    fake.setBrowserFromOthers = async (next: boolean) => {
      calls.push(next);
      on = next;
    };
  return { store: createComputersStore(fake), calls };
}
const page = (store: ReturnType<typeof createComputersStore>) => decode(renderToStaticMarkup(createElement(ComputerSettingsPanel, { store, now: NOW })));

describe("«Browser da altri Computer»", () => {
  it("off by default, with what it allows and why it is off; switched on and off by this window's helper", async () => {
    const { store, calls } = withSwitch();
    await store.load();
    const html = page(store);
    expect(html).toContain(BROWSER_SAY.title);
    expect(html).toContain(BROWSER_SAY.can);
    expect(html).toContain(BROWSER_SAY.why);
    expect(store.state.get().view?.browserFromOthers).toBe(false);
    await store.setBrowserFromOthers(true);
    expect(calls).toEqual([true]);
    expect(store.state.get().view?.browserFromOthers).toBe(true);
    await store.setBrowserFromOthers(false);
    expect(calls).toEqual([true, false]);
    expect(store.state.get().view?.browserFromOthers).toBe(false);
  });

  it("a helper that does not keep it: the switch is off and says why", async () => {
    const { store } = withSwitch(false);
    await store.load();
    expect(page(store)).toContain(BROWSER_SAY.older);
  });

  it("in a window on another Computer: a notice of where it is turned on, no control", () => {
    (globalThis as { window?: unknown }).window = { cadregaDesktop: { computer: "Mac mini" } };
    const html = decode(renderToStaticMarkup(createElement(ComputerSettingsPanel, { bridge: null, now: NOW })));
    expect(html).toContain(browserOn("Mac mini"));
    expect(html).not.toContain(BROWSER_SAY.label);
  });
});
