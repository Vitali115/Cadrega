import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { T4_WORK_PAGE, t4WorkPageOn, t4WorkPageRequest } from "./check-t4-work-page";
import { DelegationObservation, delegationDoorOf } from "./delegation-observe";

const pin = "K".repeat(43);

it("accepts the documented work observation request and its dedicated switch", () => {
  vi.stubEnv("CADREGA_CHECK_T4_WORK_PAGES", "1");
  vi.stubEnv("CADREGA_CHECK_T4_WORK", undefined);
  try {
    expect({
      shieldSwitch: t4WorkPageOn(true),
      request: t4WorkPageRequest({ type: "check.t4-work-page", id: "composer#1", label: "headless" }),
    }).toEqual({ shieldSwitch: true, request: { id: "composer#1", label: "headless", kind: "composer" } });
  } finally {
    vi.unstubAllEnvs();
  }
});

it("refuses sibling tab readers at the work observation door", () => {
  expect(t4WorkPageRequest({ type: "check.t4-work-page", id: `tab@${pin}/same/agents#2`, label: "siblings" })).toBeNull();
});

it("a covered but armed Apri has no aimable point in the work observation", () => {
  const topLayer = {};
  const button = {
    hasAttribute: (name: string) => name === "data-arm-control",
    closest: () => ({ hasAttribute: (name: string) => name === "data-armed" }),
    getBoundingClientRect: () => ({ x: 80, y: 40, width: 40, height: 20 }),
    contains: (node: unknown) => node === button,
  };
  const row = {
    getAttribute: () => null,
    querySelector: (selector: string) => selector === "[data-delegation-open]" ? button : null,
  };
  const document = {
    body: { dataset: { arming: "1" } },
    querySelectorAll: (selector: string) => selector === "[data-delegation-row]" ? [row] : [],
    querySelector: () => null,
    elementFromPoint: () => topLayer,
  };
  const seen = runInNewContext(T4_WORK_PAGE, { document, innerWidth: 500, innerHeight: 500 });
  expect(seen.delegations[0].open).toBeNull();
});

it("cancels the outstanding delegation HTTP read on owner null", () => {
  const fetcher = vi.fn((_url: string, _init?: RequestInit) => new Promise<Response>(() => {}));
  const fakeSocket = { close() {} } as WebSocket;
  const observer = new DelegationObservation(
    delegationDoorOf("http://127.0.0.1:1", "fixture-token", fetcher as typeof fetch, () => fakeSocket),
    () => {},
  );
  observer.observe("A", 1);
  const signal = fetcher.mock.calls[0]?.[1]?.signal;
  observer.observe(null, 2);
  expect(signal).toBeDefined();
  expect(signal?.aborted).toBe(true);
});

it("the work observation fingerprints the origin label without returning the words", () => {
  const words = "Affidato da MacBook · Piano";
  const header = {
    textContent: words,
    innerText: words,
    getAttribute: (name: string) => name === "data-origin-has-title" ? "1" : null,
    querySelector: (selector: string) => selector === "[data-origin-text]" ? { textContent: words } : null,
  };
  const document = {
    body: { dataset: {} },
    querySelectorAll: () => [],
    querySelector: (selector: string) => selector === "[data-job-origin]" ? header : null,
  };
  const seen = runInNewContext(T4_WORK_PAGE, { document });
  expect(seen.headerOrigin.text).toEqual({ length: words.length, hash: expect.stringMatching(/^[0-9a-f]{8}$/) });
  expect(JSON.stringify(seen)).not.toContain(words);
});
