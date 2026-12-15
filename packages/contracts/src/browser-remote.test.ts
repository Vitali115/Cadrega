import { describe, expect, it } from "vitest";
import {
  BROWSER_FIELD_TEXT_MAX,
  BROWSER_REMOTE_REFUSALS,
  browserHolderSchema,
  browserPageStateSchema,
  browserRemoteRequestSchema,
  browserStreamInSchema,
  browserStreamOpenSchema,
  browserTargetSchema,
} from "./browser-remote";

/**
 * Delivery 3, the helper↔core link for a page seen and used from a window elsewhere: the holder
 * named, the target every input and command names, the commands with exact fields, the stream's
 * opening and what the viewer sends.
 */
const PIN = "M".repeat(43);
const target = { pageId: "p1", pageLife: 1, document: 3, geometry: 2, controlGeneration: 5 };

describe("the browser of a Computer from a window elsewhere", () => {
  it("names the holder: the agents, the person at this Computer, or a window elsewhere by its Computer and session", () => {
    expect(browserHolderSchema.parse({ kind: "agent" })).toEqual({ kind: "agent" });
    expect(browserHolderSchema.parse({ kind: "local" })).toEqual({ kind: "local" });
    expect(browserHolderSchema.parse({ kind: "remote", computer: PIN, window: "w1" })).toEqual({ kind: "remote", computer: PIN, window: "w1" });
    expect(browserHolderSchema.safeParse({ kind: "remote", computer: "x", window: "w1" }).success).toBe(false);
    expect(browserHolderSchema.safeParse({ kind: "remote", computer: PIN }).success).toBe(false);
  });

  it("a target names page, life, document, geometry and control generation, all of them", () => {
    expect(browserTargetSchema.parse(target)).toEqual(target);
    for (const key of Object.keys(target)) {
      const { [key]: _, ...without } = target as Record<string, unknown>;
      expect(browserTargetSchema.safeParse(without).success, key).toBe(false);
    }
  });

  it("a page's state as the shell's contract names it", () => {
    const state = {
      pageId: "p1",
      pageLife: 1,
      conversationId: "c1",
      url: "http://localhost:5173/",
      title: "Vite",
      document: 3,
      geometry: 2,
      viewport: { width: 1280, height: 800, scale: 2 },
      controlGeneration: 5,
      holder: { kind: "remote", computer: PIN, window: "w1" },
      held: null,
      takenOver: false,
      agentWaiting: true,
      back: true,
      forward: false,
      loading: false,
    };
    expect(browserPageStateSchema.parse(state)).toEqual(state);
  });

  it("the core's commands, each with who asks, and those acting on a page with its target", () => {
    const asker = { computer: PIN, window: "w1" };
    const ok = [
      { op: "state", conversationId: "c1" },
      { op: "take", ...asker, pageId: "p1", pageLife: 1, controlGeneration: 5 },
      { op: "release", ...asker, pageId: "p1", pageLife: 1, controlGeneration: 6 },
      { op: "navigate", ...asker, target, url: "http://localhost:5173/admin" },
      { op: "back", ...asker, target },
      { op: "reload", ...asker, target },
      { op: "close", ...asker, target },
      { op: "paste", ...asker, target, text: "ciao" },
      { op: "open", ...asker, conversationId: "c1", port: 5173, requestId: "r1" },
      { op: "download", ...asker, downloadId: "d1" },
      { op: "gone", ...asker },
    ];
    for (const request of ok) expect(browserRemoteRequestSchema.parse({ type: "browser.remote", id: "1", request }).request).toEqual(request);
    expect(browserRemoteRequestSchema.safeParse({ type: "browser.remote", id: "1", request: { op: "navigate", ...asker, url: "x" } }).success, "no target").toBe(false);
    expect(browserRemoteRequestSchema.safeParse({ type: "browser.remote", id: "1", request: { op: "open", ...asker, conversationId: "c1", port: 70000, requestId: "r" } }).success).toBe(false);
    expect(browserRemoteRequestSchema.safeParse({ type: "browser.remote", id: "1", request: { op: "take", pageId: "p1", pageLife: 1, controlGeneration: 5 } }).success, "no asker").toBe(false);
    expect(BROWSER_REMOTE_REFUSALS).toContain("control");
  });

  it("a stream opens for one viewer and one page; the viewer sends acks, its size and the holder's input", () => {
    const open = { token: "t", computer: PIN, window: "w1", stream: "s1", pageId: "p1", pageLife: 1, width: 1200, height: 800 };
    expect(browserStreamOpenSchema.parse(open)).toEqual(open);
    expect(browserStreamInSchema.parse({ t: "ack", frameId: 4 })).toEqual({ t: "ack", frameId: 4 });
    const inputs = [
      { kind: "mouse", type: "mouseDown", x: 10, y: 20, button: "left", clickCount: 1, modifiers: [] },
      { kind: "wheel", x: 10, y: 20, deltaX: 0, deltaY: -40, phase: "began", modifiers: [] },
      { kind: "key", type: "keyDown", key: "a", code: "KeyA", keyCode: 65, modifiers: ["meta"], commands: ["selectAll"] },
      { kind: "text", text: "ciao" },
      { kind: "compose", text: "は", start: 0, end: 1 },
      { kind: "commit", text: "は" },
      { kind: "edit", command: "paste" },
    ];
    for (const input of inputs) expect(browserStreamInSchema.parse({ t: "input", seq: 1, target, input })).toMatchObject({ input });
    expect(browserStreamInSchema.safeParse({ t: "input", seq: 1, input: inputs[0] }).success, "no target").toBe(false);
  });

  it("the IME road: a composition or a commit may name the range it replaces, its field and the text it holds; the viewer asks where the caret is", () => {
    const compose = { kind: "compose", text: "漢字", start: 0, end: 2, replace: [3, 5], field: 7, was: "かん" };
    expect(browserStreamInSchema.parse({ t: "input", seq: 2, target, input: compose })).toMatchObject({ input: compose });
    const commit = { kind: "commit", text: "perché", replace: [0, 6], field: 7, was: "perche" };
    expect(browserStreamInSchema.parse({ t: "input", seq: 3, target, input: commit })).toMatchObject({ input: commit });
    // A range backwards, a field 0, a text over the bound: not an input.
    for (const bad of [{ ...commit, replace: [6, 0] }, { ...commit, field: 0 }, { ...commit, was: "x".repeat(BROWSER_FIELD_TEXT_MAX + 1) }])
      expect(browserStreamInSchema.safeParse({ t: "input", seq: 4, target, input: bad }).success).toBe(false);
    expect(browserStreamInSchema.parse({ t: "caret", ask: 9 })).toEqual({ t: "caret", ask: 9 });
    expect(browserStreamInSchema.parse({ t: "caret", ask: 10, composition: { length: 2, caret: 2 } })).toEqual({ t: "caret", ask: 10, composition: { length: 2, caret: 2 } });
    expect(BROWSER_REMOTE_REFUSALS).toContain("field");
  });
});
