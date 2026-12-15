import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { named } from "../notch/review-source";
import { CONSENT_ARM_MS, pageInSight } from "./consent";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The pill's real «Consenti» (ConsentButton.tsx) and its arming, read by the AST, one mounted button. */
function pill(shownSince: () => number) {
  const ref = { current: null };
  const useArming = named("apps/renderer/src/pill/ConsentButton.tsx", "useArming", { useRef: () => ref, CONSENT_ARM_MS, pageInSight, pageShownSince: shownSince });
  const Button = named("apps/renderer/src/pill/ConsentButton.tsx", "ConsentButton", { React, useArming });
  const onConsent = vi.fn();
  const render = () => Button({ id: "p1", text: "pnpm test", label: "Consenti", className: "x", onConsent });
  const click = () => render().props.onClick({ stopPropagation() {} });
  return { onConsent, click, render };
}

it("the pill's «Consenti» keeps its 500 ms in sight, as before", () => {
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
  const p = pill(() => 0);
  p.click();
  expect(p.onConsent).not.toHaveBeenCalled();
  vi.advanceTimersByTime(CONSENT_ARM_MS);
  p.click();
  expect(p.onConsent).toHaveBeenCalledTimes(1);
});

it("drawn while the pill was hidden, it arms only from when it is seen", () => {
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
  const doc = { visibilityState: "hidden" };
  vi.stubGlobal("document", doc);
  const p = pill(() => 0);
  p.render();
  vi.advanceTimersByTime(60_000);
  p.click();
  expect(p.onConsent).not.toHaveBeenCalled();
  doc.visibilityState = "visible";
  // Back in sight without a new render: the first press only starts its time.
  p.click();
  expect(p.onConsent).not.toHaveBeenCalled();
  vi.advanceTimersByTime(CONSENT_ARM_MS);
  p.click();
  expect(p.onConsent).toHaveBeenCalledTimes(1);
});

it("seen, then hidden and back: it arms again from the return", () => {
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
  let back = 0;
  const p = pill(() => back);
  p.render();
  vi.advanceTimersByTime(5_000);
  back = Date.now();
  p.click();
  expect(p.onConsent).not.toHaveBeenCalled();
  vi.advanceTimersByTime(CONSENT_ARM_MS);
  p.click();
  expect(p.onConsent).toHaveBeenCalledTimes(1);
});
