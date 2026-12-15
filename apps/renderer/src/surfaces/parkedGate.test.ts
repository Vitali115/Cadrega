import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import ts from "typescript";
import { expect, it } from "vitest";
import { drivePage, headless } from "../test/headless-chromium";
import { GESTURE_STARTS, parkedGate } from "./parkedGate";

/**
 * «A parked footer starts no new action» (parkedGate.ts), under real React and a real page driven
 * by real input: a headless Chromium (as voice/composer-react.test.ts runs one; no window, no
 * network, no clipboard) whose pointer, keys, touches and drops come through the DevTools protocol,
 * as the window's own input reaches its pages, so the page gets them as trusted events, a person's.
 * A pair of chats as the composer surface lays them out (ChatBox: inert out of front, its gate),
 * each with an overlay written by hand, portalled to the page's body, that uses neither
 * `useFrontOnly` nor the overlay primitives. In front every gesture reaches its handler; parked, no
 * start of a gesture does and its end does; a press held across the switch is released by its
 * owner and its click stopped; back in front, everything again. And an event raised by a script,
 * not by the person, passes as before the gate: an `input` dispatched on a parked chat's field
 * changes its draft (the typing scene empties every draft so). Once with this Mac's page, once
 * with Studio's.
 */

const page = `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { createPortal, flushSync } from "react-dom";
import { parkedGate } from "./apps/renderer/src/surfaces/parkedGate";

window.fetch = async () => { throw new Error("no network in this test"); };
const log = [];
const pressed = {};
const on = (chat, name) => (e) => {
  log.push(chat + ":" + name);
  if (name === "submit" || name === "dragover") e.preventDefault();
  if (name === "pointerdown") pressed[chat] = true;
  if (name === "pointerup") pressed[chat] = false;
};
const at = (top) => ({ position: "fixed", left: "20px", top: top + "px", width: "300px", height: "40px" });
// An overlay as nobody should write it: portalled to the body, no hook, no primitive.
function Overlay({ chat, top }) {
  const h = (name) => on(chat, name);
  return createPortal(
    React.createElement(React.Fragment, null,
      React.createElement("button", {
        id: chat + "-button", type: "button", style: at(top),
        onPointerDown: h("pointerdown"), onPointerUp: h("pointerup"), onMouseDown: h("mousedown"), onTouchStart: h("touchstart"),
        onClick: h("click"), onAuxClick: h("auxclick"), onDoubleClick: h("dblclick"), onContextMenu: h("contextmenu"),
      }, "Go"),
      React.createElement("input", {
        id: chat + "-input", style: at(top + 50),
        onKeyDown: h("keydown"), onKeyPress: h("keypress"), onKeyUp: h("keyup"), onBeforeInput: h("beforeinput"), onInput: h("input"), onChange: h("change"),
      }),
      React.createElement("form", { id: chat + "-form", onSubmit: h("submit") },
        React.createElement("button", { id: chat + "-submit", type: "submit", style: at(top + 100) }, "Send")),
      React.createElement("div", { id: chat + "-drop", style: { ...at(top + 150), background: "#eee" }, onDragOver: h("dragover"), onDrop: h("drop") }),
    ),
    document.body,
  );
}
// A chat's box as ComposerSurface's ChatBox has it, with the chat's own field as its composer has it.
function Box({ chat, front, draft, setDraft }) {
  return React.createElement("div", { className: "cs-box", "data-composer-chat": chat, inert: front ? undefined : true, ...parkedGate(front) },
    React.createElement("textarea", { className: "composer-input", value: draft, onChange: (e) => setDraft(e.target.value), style: { position: "fixed", left: "400px", top: (chat === "A" ? 20 : 120) + "px" } }),
    React.createElement(Overlay, { chat, top: chat === "A" ? 10 : 260 }));
}
let setFront;
const drafts = {};
function Surface() {
  const [front, set] = useState("A");
  const [a, setA] = useState("alfadue"), [b, setB] = useState("beta");
  setFront = set;
  drafts.A = a;
  drafts.B = b;
  return React.createElement(React.Fragment, null,
    React.createElement(Box, { chat: "A", front: front === "A", draft: a, setDraft: setA }),
    React.createElement(Box, { chat: "B", front: front === "B", draft: b, setDraft: setB }));
}
let root;
window.__t = {
  mount(desktop) {
    root?.unmount();
    window.cadregaDesktop = desktop;
    let host = document.getElementById("host");
    if (!host) { host = document.createElement("div"); host.id = "host"; document.body.appendChild(host); }
    root = createRoot(host);
    flushSync(() => root.render(React.createElement(Surface)));
  },
  front(chat) { flushSync(() => setFront(chat)); },
  take() { const x = [...new Set(log)].sort(); log.length = 0; return x; },
  center(id) { const r = document.getElementById(id).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; },
  focus(id) { document.getElementById(id).focus(); return document.activeElement && document.activeElement.id; },
  pressed(chat) { return !!pressed[chat]; },
  // The typing scene's CLEAR: every composer field emptied by a script, through the native setter
  // and an «input» event (scripts/shell/superfici-check.mjs).
  clear() {
    for (const field of document.querySelectorAll("[data-composer-chat] textarea.composer-input")) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, "");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return { ...drafts };
  },
  drafts() { return { ...drafts }; },
};
window.__ready = true;
`;

/** The page driven through the tests' headless browser (its pipe, headless-chromium.ts): what a test needs of it. */
async function devtools(page: string) {
  const driven = await drivePage(page, { limitMs: 110_000 });
  try {
    const send = driven.send;
    const evaluate = async (expression: string) => {
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    for (let i = 0; i < 200 && !(await evaluate("window.__ready === true")); i++) await new Promise((r) => setTimeout(r, 25));
    return { send, evaluate, close: () => driven.close() };
  } catch (error) {
    await driven.close();
    throw error;
  }
}

it.skipIf(!headless.binary)("with a person's real input, a parked chat's hand-made overlay starts nothing, the chat in front hears everything, and a script's event passes as before (local and Studio pairs)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-parked-gate-"));
  let tab: Awaited<ReturnType<typeof devtools>> | undefined;
  try {
    const bundle = await build({
      stdin: { contents: page, resolveDir: process.cwd(), loader: "tsx" },
      bundle: true,
      platform: "browser",
      format: "iife",
      write: false,
      define: { "process.env.NODE_ENV": '"production"' },
    });
    await writeFile(join(dir, "page.js"), bundle.outputFiles[0]!.text);
    await writeFile(join(dir, "page.html"), '<!doctype html><meta charset="utf-8"><body style="margin:0"><script src="page.js"></script>');
    tab = await devtools(join(dir, "page.html"));
    const { send, evaluate } = tab;
    const center = (id: string) => evaluate(`__t.center(${JSON.stringify(id)})`) as Promise<{ x: number; y: number }>;
    const mouse = async (id: string, button: "left" | "middle" | "right" = "left", clickCount = 1, phases: Array<"mousePressed" | "mouseReleased"> = ["mousePressed", "mouseReleased"]) => {
      const { x, y } = await center(id);
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      for (const type of phases) await send("Input.dispatchMouseEvent", { type, x, y, button, clickCount, buttons: type === "mousePressed" ? (button === "left" ? 1 : button === "right" ? 2 : 4) : 0 });
    };
    const type = async (id: string) => {
      await evaluate(`__t.focus(${JSON.stringify(id)})`);
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", text: "a", unmodifiedText: "a", windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65 });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65 });
    };
    const touch = async (id: string) => {
      const { x, y } = await center(id);
      await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    const drop = async (id: string) => {
      const { x, y } = await center(id);
      const data = { items: [{ mimeType: "text/plain", data: "dropped" }], dragOperationsMask: 1 };
      for (const kind of ["dragEnter", "dragOver", "drop"]) await send("Input.dispatchDragEvent", { type: kind, x, y, data });
    };
    /** Every gesture on `chat`'s overlay, by real input; what its handlers heard. */
    const gestures = async (chat: string) => {
      await evaluate("__t.take()");
      await mouse(`${chat}-button`);
      await mouse(`${chat}-button`, "left", 2);
      await mouse(`${chat}-button`, "middle");
      await mouse(`${chat}-button`, "right");
      await touch(`${chat}-button`);
      await type(`${chat}-input`);
      await mouse(`${chat}-submit`);
      await drop(`${chat}-drop`);
      return (await evaluate("__t.take()")) as string[];
    };
    const only = (heard: string[], chat: string) => heard.filter((x) => x.startsWith(chat + ":")).map((x) => x.slice(2));
    const STARTS = ["auxclick", "beforeinput", "change", "click", "contextmenu", "dblclick", "drop", "input", "keydown", "keypress", "mousedown", "pointerdown", "submit", "touchstart"];
    const ENDS = ["keyup", "pointerup"];

    for (const [pair, desktop] of [["local", {}], ["studio", { inWindow: true, computer: "Studio" }]] as const) {
      await evaluate(`__t.mount(${JSON.stringify(desktop)})`);
      // A in front: every gesture reaches its handler.
      const front = only(await gestures("A"), "A");
      for (const name of [...STARTS, ...ENDS]) expect(front, `${pair}: A in front hears ${name}`).toContain(name);
      // B parked: no start of a gesture reaches its overlay; its ends do.
      const parked = only(await gestures("B"), "B");
      expect(parked.filter((n) => STARTS.includes(n)), `${pair}: B parked`).toEqual([]);
      for (const name of ENDS) expect(parked, `${pair}: B parked still hears ${name}`).toContain(name);
      // A press held across the switch: begun on A in front, A parked, then let go.
      await evaluate("__t.take()");
      await mouse("A-button", "left", 1, ["mousePressed"]);
      await evaluate('__t.front("B")');
      await mouse("A-button", "left", 1, ["mouseReleased"]);
      const held = only((await evaluate("__t.take()")) as string[], "A");
      expect(held, `${pair}: a press held across the switch`).toEqual(["mousedown", "pointerdown", "pointerup"]);
      expect(await evaluate('__t.pressed("A")'), `${pair}: nothing left pressed`).toBe(false);
      // A parked now: nothing it starts; B in front hears everything.
      expect(only(await gestures("A"), "A").filter((n) => STARTS.includes(n)), `${pair}: A parked`).toEqual([]);
      const frontB = only(await gestures("B"), "B");
      for (const name of [...STARTS, ...ENDS]) expect(frontB, `${pair}: B in front hears ${name}`).toContain(name);
      // An event raised by a script on a parked chat's field passes as on the line: the typing
      // scene empties every draft so, A's (parked) and B's (in front).
      expect(await evaluate("__t.clear()"), `${pair}: a script's input empties both drafts`).toEqual({ A: "", B: "" });
      // A in front again: everything again.
      await evaluate('__t.front("A")');
      const back = only(await gestures("A"), "A");
      for (const name of STARTS) expect(back, `${pair}: A back in front hears ${name}`).toContain(name);
    }
  } finally {
    await tab?.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 120_000);

it("the gate is ChatBox's, on the box itself, and gives the chat in front nothing", () => {
  const path = "apps/renderer/src/surfaces/ComposerSurface.tsx";
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let box: ts.JsxOpeningElement | undefined;
  const walk = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "ChatBox")
      ts.forEachChild(node, function find(n: ts.Node): void {
        if (!box && ts.isJsxOpeningElement(n) && n.tagName.getText(source) === "div") box = n;
        else ts.forEachChild(n, find);
      });
    else ts.forEachChild(node, walk);
  };
  walk(source);
  expect(box, "ChatBox's box").toBeDefined();
  const attributes = box!.attributes.properties.map((a) => a.getText(source));
  expect(attributes).toContain("{...parkedGate(front)}");
  expect(attributes).toContain("inert={!front || undefined}");
  expect(parkedGate(true)).toEqual({});
  expect(Object.keys(parkedGate(false)).sort()).toEqual([...GESTURE_STARTS].sort());
});
