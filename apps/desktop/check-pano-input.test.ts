import { afterEach, expect, it, vi } from "vitest";
import { composerInputReporter, observeComposerInput, type MeasuredInput } from "./check-pano-input";

afterEach(() => vi.unstubAllGlobals());

it("dates a changed, single-character native input in its actual field, including an input with no beforeinput", () => {
  const box = { dataset: { composerChat: "a", slot: "0" }, hasAttribute: () => false };
  class Field {
    value = "draft";
    matches() { return true; }
    closest() { return box; }
  }
  vi.stubGlobal("HTMLTextAreaElement", Field);
  const f = new Field(), report = vi.fn(), handlers = new Map<string, (e: object) => void>();
  observeComposerInput({
    addEventListener: (name: string, cb: (e: object) => void) => handlers.set(name, cb),
    body: { dataset: { composerFront:"a" } }, activeElement:f,
  } as unknown as Document, report);
  const input = (data: string, isTrusted = true) => handlers.get("input")!({target:f, isTrusted, data, inputType:"insertText"});
  handlers.get("focusin")!({target:f});
  input("x"); // same value
  f.value += "x";
  input("x");
  f.value += "y";
  input("y", false);
  expect(report).toHaveBeenCalledTimes(1);
  expect(report.mock.calls[0][0]).toEqual({at_ms:expect.any(Number), wall_ms:expect.any(Number), chat:"a", front:"a", shown:true});
});

const pin = "P".repeat(43);
const sample: MeasuredInput = {at_ms:110.5, wall_ms:110, chat:"same", front:"same", shown:true};
it("arms both primary surface.open wire IDs, including a new generation after a cold restart", () => {
  for (const generation of ["#1", "#19"]) {
    expect(composerInputReporter("composer" + generation)?.(sample)?.field).toBe("same");
    expect(composerInputReporter("composer@" + pin + generation)?.(sample)?.field).toBe(pin + "/chat/same");
  }
  expect(composerInputReporter("composer:side#7")).toBeUndefined();
  expect(composerInputReporter("composer#7")?.({ ...sample, chat:"invalid/id" })).toBeUndefined();
});
