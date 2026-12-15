import { expect, it, vi } from "vitest";
import type { SurfaceQuery } from "@cadrega/contracts";
import { chooseMainField } from "./chosenField";

function page(surface: SurfaceQuery = { surface: "composer" }) {
  const doc = { body: { dataset: { composerHidden: "" } }, activeElement: null as unknown, querySelectorAll: () => fields };
  doc.activeElement = doc.body;
  function field(chat: string) {
    const box = { dataset: { composerChat: chat, slot: "a" } };
    const f = { dataset: { fieldChat: chat }, disabled: false, readOnly: false, hidden: false, rects: [1],
      closest: (s: string) => s === "[data-composer-chat]" ? box : f.hidden ? box : null,
      getClientRects: () => f.rects, focus: vi.fn(() => { doc.activeElement = f; }) };
    return f;
  }
  const fields = [field("a"), field("b")];
  const answer = vi.fn();
  const choose = chooseMainField(doc as unknown as Document, surface, answer);
  return { doc, fields, choose, answer };
}

it.each<SurfaceQuery>([{ surface: "composer" }, { surface: "chat", conversation: "a" }])(
  "an offer on $surface preserves every focused control, including one acquired while it travels", surface => {
    for (const active of ["body", "main", "other field", "permission", "question", "editor", "button", "no active element"]) {
      for (const beforeRender of [false, true]) {
        const f = page(surface), choice = { seq: 1, chat: "a" };
        if (beforeRender) f.choose(choice, null);
        const previous = active === "body" ? f.doc.body : active === "main" ? f.fields[0]
          : active === "other field" ? f.fields[1] : active === "no active element" ? null : { control: active };
        f.doc.activeElement = previous;
        f.choose(choice, "a");
        expect(f.doc.activeElement).toBe(active === "body" ? f.fields[0] : previous);
        expect(f.answer).toHaveBeenCalledExactlyOnceWith(choice, active === "body" || active === "main");
        expect(f.fields[0]!.focus).toHaveBeenCalledTimes(active === "body" ? 1 : 0);
        f.doc.activeElement = f.doc.body;
        f.choose(choice, "a");
        expect(f.doc.activeElement).toBe(f.doc.body);
        expect(f.answer).toHaveBeenCalledTimes(1);
      }
    }
});

it("waits for the destination's render; cancellation before that commit leaves its field alone", () => {
  for (const cancelled of [false, true]) {
    const f = page();
    const choice = { seq: 1, chat: "b" };
    f.choose(choice, "a");
    f.choose(choice, null);
    expect(f.answer).not.toHaveBeenCalled();
    f.choose(cancelled ? null : choice, "b");
    expect(f.fields[0]!.focus).not.toHaveBeenCalled();
    expect(f.answer).toHaveBeenCalledTimes(cancelled ? 0 : 1);
    expect(f.fields[1]!.focus).toHaveBeenCalledTimes(cancelled ? 0 : 1);
  }
});

it.each(["question", "disabled", "readonly", "inert", "hidden", "no rects", "focus refused"])("a rendered %s declines once and leaves the person's control active", reason => {
  const f = page(), field = f.fields[0]!;
  switch (reason) {
    case "question": f.fields.shift(); break;
    case "disabled": field.disabled = true; break;
    case "readonly": field.readOnly = true; break;
    case "inert": field.hidden = true; break;
    case "hidden": f.doc.body.dataset.composerHidden = "1"; break;
    case "no rects": field.rects = []; break;
    case "focus refused": field.focus.mockImplementation(() => {}); break;
  }
  const choice = { seq: 1, chat: "a" };
  f.choose(choice, "a");
  expect(f.answer).toHaveBeenCalledExactlyOnceWith(choice, false);
  expect(f.doc.activeElement).toBe(f.doc.body);
  field.disabled = field.readOnly = field.hidden = false;
  f.choose(choice, "a");
  expect(f.answer).toHaveBeenCalledTimes(1);
});

it("a full-web chat answers only for its own committed document", () => {
  const a = page({ surface: "chat", conversation: "a" });
  a.choose({ seq: 1, chat: "b" }, "b");
  expect(a.answer).not.toHaveBeenCalled();
  const b = page({ surface: "chat", conversation: "b" });
  b.choose({ seq: 1, chat: "b" }, "b");
  expect(b.answer).toHaveBeenCalledExactlyOnceWith({ seq: 1, chat: "b" }, true);
});
