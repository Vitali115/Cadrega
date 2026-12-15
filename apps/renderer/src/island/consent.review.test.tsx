// Review of codex/isola-montata at 4a9a6b00 (GPT-6 Astra, review-tests/consent.review.test.tsx), N8 and
// its two controls, copied next to the code. Adapted:
// - the first control is rewritten for the fix: «Rifiuta» and «Consenti» are now actions of the
//   ask activity drawn by the island's one button (parts.tsx IslandButton), not a ConsentButton and
//   a bare button in AskCard, so it presses the old card's actions through the real `makeCtx`
//   (read from Island.tsx by the AST) after another approval took the chat's place, and also runs
//   them directly, past the press, to show the pill's own place check still refuses them;
//   a positive check that the new card answers was added;
// - the second control binds `useArming` (the arming rule now shared by ConsentButton and the
//   island, read from the same file with the same fake useRef) instead of `useRef` and the delay,
//   and, since the second review's R3, the two functions it reads (`pageInSight`, `pageShownSince`);
// - N8 is unchanged; a check that the web layer is above the Widget panel's viewer (950) was added.
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { named } from "../notch/review-source";
import { CONSENT_ARM_MS, pageInSight, pageShownSince } from "../pill/consent";
import { askActivity, askFromApproval } from "./kinds/ask";
import { DISMISS } from "./parts";
import { IslandQueue } from "./queue";
import { actionFace } from "./types";

afterEach(() => vi.useRealTimers());

it("control: an old allow or deny cannot answer a different approval shown in its place", () => {
  const q = new IslandQueue();
  const h = { onAllow: vi.fn(), onDeny: vi.fn(), onOpen: vi.fn() };
  const d = (id: string, detail: string) => askFromApproval({ id, title: "Command", detail }, { id: "c", title: "c" });
  const makeCtx = named("apps/renderer/src/island/Island.tsx", "makeCtx", { queue: q, reduced: false, onAction: undefined, dispatch: vi.fn(), actionFace, DISMISS });
  const draw = (id: string) => {
    const a = q.get(id)!;
    const ctx = makeCtx(a, "expanded");
    renderToStaticMarkup(<>{a.render.expanded(ctx)}</>);
    return { a, ctx };
  };
  q.push(askActivity(d("p1", "echo safe"), h));
  const old = draw("ask:p1");
  // Answered elsewhere; another approval of the same chat takes its place, and is drawn.
  q.remove("ask:p1");
  q.push(askActivity(d("p2", "echo new"), h));
  const fresh = draw("ask:p2");
  for (const id of ["allow", "deny"]) old.ctx.act(id);
  for (const id of ["allow", "deny"]) old.a.actions!.find((x: { id: string }) => x.id === id)!.run!(old.ctx);
  expect(h.onAllow).not.toHaveBeenCalled();
  expect(h.onDeny).not.toHaveBeenCalled();
  // The card in its place answers for itself.
  fresh.ctx.act("allow");
  expect(h.onAllow).toHaveBeenCalledTimes(1);
});

it("control: consent rearms for a new id or changed raw text, and on a new mount", () => {
  vi.useFakeTimers();
  vi.setSystemTime(10000);
  let ref: any = { current: null };
  const useArming = named("apps/renderer/src/pill/ConsentButton.tsx", "useArming", { useRef: () => ref, CONSENT_ARM_MS, pageInSight, pageShownSince });
  const Button = named("apps/renderer/src/pill/ConsentButton.tsx", "ConsentButton", { React, useArming });
  const action = vi.fn();
  const props = { id: "a", text: "echo a", label: "Consenti", className: "x", onConsent: action };
  const click = (p: any) => Button(p).props.onClick({ stopPropagation() {} });
  click(props);
  expect(action).not.toHaveBeenCalled();
  vi.advanceTimersByTime(500);
  click(props);
  expect(action).toHaveBeenCalledTimes(1);
  click({ ...props, id: "b" });
  click({ ...props, text: "echo b" });
  expect(action).toHaveBeenCalledTimes(1);
  ref = { current: null };
  vi.advanceTimersByTime(1000);
  click(props);
  expect(action).toHaveBeenCalledTimes(1);
});

it("N8: web notch must sit above the full-window image viewer", () => {
  const css = readFileSync("apps/renderer/src/notch/notch.css", "utf8"),
    viewer = readFileSync("apps/renderer/src/media/image-viewer.css", "utf8"),
    widgets = readFileSync("apps/renderer/src/widgets/widgets.css", "utf8");
  const z = (s: string, sel: string) => Number(s.slice(s.indexOf(sel)).match(/z-index:\s*(\d+)/)![1]);
  // ImageViewer portals its fixed .iv to document.body; the notch now has its own layer there too.
  expect(z(css, ".isl.notch {")).toBeGreaterThan(z(viewer, ".iv {"));
  // Added: the layer is above the Widget panel's viewer as well.
  expect(z(css, ".notch-layer {")).toBeGreaterThan(z(widgets, ".wv {"));
});
