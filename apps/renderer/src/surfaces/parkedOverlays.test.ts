import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { dumpDom, headless } from "../test/headless-chromium";

/**
 * Once a chat goes behind, nothing it had opened over the page is left in the document
 * (composerSession.ts `useFrontOnly`: every overlay a parked footer owns is closed, none is kept
 * hidden). The conductor's decision of 22 November after GPT-6.2 Sol's spot check: a node mounted
 * but hidden still counted for the layer detectors (chatOverlay.ts `domOccluded`, emptyClick.ts
 * `watchEmptyClicks`), so the chat in front behaved as covered.
 *
 * Under real React in a headless Chromium (as voice/composer-react.test.ts runs one; no window, no
 * network), on the page's own components, each chat's box drawn as ComposerSurface's ChatBox draws
 * it (inert out of front, its gate): chat A opens the launcher's branch dialog, a menu with a
 * search, the Immagini tag menu with a name being typed, a plain menu, a Popover menu and a file's
 * preview; then B comes in front. The document then holds no node of any of them, domOccluded()
 * is false, and an empty click on B gives its request; back in front, A's overlays stay closed
 * and what was half-typed in them is gone (declared).
 */

const page = `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { ComposerSessionContext } from "./apps/renderer/src/composerSession";
import { BranchDialog } from "./apps/renderer/src/BranchDialog";
import { CxMenu } from "./apps/renderer/src/CxMenu";
import { Popover } from "./apps/renderer/src/Popover";
import { Attachments } from "./apps/renderer/src/Attachments";
import { ListMenu, NewTag } from "./apps/renderer/src/imagine/ImagineLibrary";
import { parkedGate } from "./apps/renderer/src/surfaces/parkedGate";
import { domOccluded } from "./apps/renderer/src/chatOverlay";
import { watchEmptyClicks } from "./apps/renderer/src/surfaces/emptyClick";

window.fetch = async () => { throw new Error("no network in this test"); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const setValue = (input, value) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const closed = new Set();
const anchor = document.createElement("button");
anchor.textContent = "anchor";
anchor.style.cssText = "position:fixed;left:900px;top:20px";
document.body.appendChild(anchor);
const client = { transport: { attachmentURL: (id) => "/attachments/" + id } };
const file = { id: "synthetic-a", name: "A.txt", type: "text/plain", size: 12 };

function Box({ chat, front, children }) {
  return React.createElement("div", { className: "cs-box", "data-chat": chat, inert: front ? undefined : true, ...parkedGate(front) },
    React.createElement(ComposerSessionContext.Provider, { value: { active: front, height: 800, alive() {} } }, children));
}
function FooterA() {
  const all = { branch: true, search: true, tag: true, plain: true, popover: true };
  const [open, setOpen] = useState(all);
  const closer = (key) => () => { closed.add(key); setOpen((o) => ({ ...o, [key]: false })); };
  return React.createElement(React.Fragment, null,
    open.branch && React.createElement(BranchDialog, { current: "main", onClose: closer("branch"), onCreate: async () => {} }),
    open.search && React.createElement(CxMenu, { anchor, onClose: closer("search"), label: "Progetti", className: "search-menu" },
      React.createElement("input", { id: "search" })),
    open.tag && React.createElement(ListMenu, { anchor, onClose: closer("tag"), label: "Aggiungi al tag" },
      React.createElement(NewTag, { onCreate() {} })),
    open.plain && React.createElement(CxMenu, { anchor, onClose: closer("plain"), label: "Azioni", className: "plain-menu", items: [{ label: "Una", onSelect() {} }] }),
    open.popover && React.createElement(Popover, { anchor, onClose: closer("popover"), label: "Livello", role: "menu", className: "popover-menu" },
      React.createElement("button", { type: "button" }, "Auto")),
    React.createElement(Attachments, { files: [file], client }),
  );
}
let setFront;
function Surface() {
  const [front, set] = useState("A");
  setFront = set;
  return React.createElement(React.Fragment, null,
    React.createElement(Box, { chat: "A", front: front === "A" }, React.createElement(FooterA)),
    React.createElement(Box, { chat: "B", front: front === "B" },
      React.createElement("div", { id: "b-empty", style: { position: "fixed", left: "0px", top: "300px", width: "400px", height: "200px" } })));
}
/** A press and a release on nothing in the middle of B's empty area. */
function emptyClickOnB() {
  const r = document.getElementById("b-empty").getBoundingClientRect();
  const at = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, isPrimary: true, bubbles: true, cancelable: true, pointerId: 1 };
  const target = document.elementFromPoint(at.clientX, at.clientY) ?? document.getElementById("b-empty");
  target.dispatchEvent(new PointerEvent("pointerdown", at));
  target.dispatchEvent(new PointerEvent("pointerup", at));
}
/** Every node of what chat A had opened over the page. */
const overlayNodes = () => document.querySelectorAll('.fc-branch-backdrop, [data-cx-menu], .ig-list-menu, .menu, .attachment-lightbox, [role="dialog"], [role="menu"]').length;
const seen = {};
(async () => {
  try {
    let emptyClicks = 0;
    watchEmptyClicks(() => emptyClicks++);
    const host = document.createElement("div");
    document.body.appendChild(host);
    flushSync(() => createRoot(host).render(React.createElement(Surface)));
    await wait(50);
    // A in front: half-type in its fields, open its file's preview.
    setValue(document.getElementById("fc-branch-name"), "feature/half");
    setValue(document.getElementById("search"), "proj");
    setValue(document.querySelector('input[aria-label="Nome del nuovo tag"]'), "draft-tag");
    document.querySelector('[data-chat="A"] .attachment-file').click();
    await wait(50);
    seen.open = { nodes: overlayNodes(), occluded: domOccluded() };
    // B comes in front.
    flushSync(() => setFront("B"));
    await wait(50);
    seen.parked = { nodes: overlayNodes(), occluded: domOccluded(), closed: [...closed].sort() };
    emptyClickOnB();
    seen.emptyClicks = emptyClicks;
    // A in front again: nothing comes back, the half-typed text with it.
    flushSync(() => setFront("A"));
    await wait(50);
    seen.back = {
      nodes: overlayNodes(),
      branch: !!document.getElementById("fc-branch-name"),
      search: !!document.getElementById("search"),
      tag: !!document.querySelector('input[aria-label="Nome del nuovo tag"]'),
    };
  } catch (error) {
    seen.error = String((error && error.stack) || error);
  }
  document.getElementById("result").textContent = btoa(unescape(encodeURIComponent(JSON.stringify(seen))));
})();
`;

it.skipIf(!headless.binary)("under real React, once a chat goes behind the document holds no node of its overlays, nothing counts as open, and an empty click on the chat in front is a click on nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-parked-overlays-"));
  try {
    const bundle = await build({
      stdin: { contents: page, resolveDir: process.cwd(), loader: "tsx" },
      bundle: true,
      platform: "browser",
      format: "iife",
      write: false,
      loader: { ".css": "empty", ".svg": "text", ".png": "empty", ".woff2": "empty" },
      define: { "process.env.NODE_ENV": '"production"' },
      logLevel: "silent",
    });
    await writeFile(join(dir, "page.js"), bundle.outputFiles[0]!.text);
    await writeFile(join(dir, "page.html"), '<!doctype html><meta charset="utf-8"><pre id="result"></pre><script src="page.js"></script>');
    const run = await dumpDom(join(dir, "page.html"), { virtualTimeMs: 10_000, limitMs: 60_000 });
    const encoded = /<pre id="result">([^<]*)<\/pre>/.exec(run.stdout)?.[1];
    expect(encoded, run.stderr.slice(-800)).toBeTruthy();
    const seen = JSON.parse(Buffer.from(encoded!, "base64").toString("utf8"));
    expect(seen.error).toBeUndefined();
    // Open in front: they are there, and count as open (the check works).
    expect(seen.open.nodes).toBeGreaterThanOrEqual(6);
    expect(seen.open.occluded).toBe(true);
    // B in front: not one node of A's overlays, nothing counts as open, each closed by its owner.
    expect(seen.parked).toEqual({ nodes: 0, occluded: false, closed: ["branch", "plain", "popover", "search", "tag"] });
    // An empty click on B is a click on nothing: its request goes.
    expect(seen.emptyClicks).toBe(1);
    // A in front again: closed, and what was half-typed in them is gone.
    expect(seen.back).toEqual({ nodes: 0, branch: false, search: false, tag: false });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 90_000);
