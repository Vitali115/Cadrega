import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { P3_PAGE } from "../../../desktop/check-p3-page";
import { dumpDom, headless } from "../test/headless-chromium";

/**
 * Delivery 2, the bench's fault: AFTER «CREA E SCEGLI» THE KEYS WERE LOST. The REAL ContextBar of
 * another Computer's launcher (its project chip, its list, the folder browser) under REAL React in a
 * headless Chromium, a fake of that Computer's three folder commands, the page's own field beside
 * the bar as in the composer page. Each press as a pointer makes it (the control takes the focus,
 * unless the press says not to), then the scenes' own reader (check-p3-page.ts) and the element with
 * the focus. ONE exit for «a folder was chosen», whoever made it: the keys back with the launcher's
 * field after «Scegli» and after «Crea e scegli»; Esc in the name field back to the browser, on
 * «Nuova cartella»; a refused creation keeps the name field focused, the refusal said.
 */
const PIN = "S".repeat(43);
const page = (reader: string) => `
import React from "react";
import { createRoot } from "react-dom/client";
import { Cell } from "@cadrega/client";
import { ContextBar } from "./apps/renderer/src/ContextBar";
import { toldPlace } from "./apps/renderer/src/launcherPlace";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (check) => { for (let i = 0; i < 300 && !check(); i++) await wait(10); return check(); };
let refuse = false;
const client = {
  conversations: new Cell([]),
  error: new Cell(null),
  request: async (c) => {
    if (c.method === "folders.roots") return { roots: [{ path: "/m/Lavoro", name: "Lavoro", kind: "added" }, ...Array.from({ length: 8 }, (_, i) => ({ path: "/m/r" + i, name: "r" + i, kind: "project" }))], addedOn: "Su Studio: Impostazioni" };
    if (c.method === "folders.list") return { path: c.path, root: "/m/Lavoro", parent: c.path === "/m/Lavoro" ? null : "/m/Lavoro", folders: c.path === "/m/Lavoro" ? ["a"] : [], cut: false };
    if (c.method === "folders.create") { await wait(150); if (refuse) throw new Error("C'è già qualcosa con questo nome."); return { path: c.parent + "/" + c.name }; }
    return null;
  },
};
const place = toldPlace({ here: "Portatile", computers: [{ id: "${PIN}", name: "Studio" }], on: "${PIN}", draft: "new", visit: 1, folder: { cwd: "/m/Lavoro/a" }, projects: [{ cwd: "/m/Lavoro/a", pinned: false, branch: null }], folders: true }, "new");
const asked = [];
document.body.dataset.composerFront = "new";
document.body.dataset.composerInFront = "new";
function App() {
  return React.createElement("div", { "data-composer-chat": "new", "data-slot": "0" },
    React.createElement(ContextBar, { client, variant: "page", directory: "/m/Lavoro/a", projects: [], onDirectory() {}, onNewProject() {}, launcher: place, onLauncher() {}, place: { place, asking: false, onFolder: (f) => asked.push(f) } }),
    React.createElement("textarea", { className: "composer-input", "data-field-chat": "new" }));
}
createRoot(document.getElementById("root")).render(React.createElement(App));
const q = (s) => document.querySelector(s);
// A pointer's press: the control takes the focus unless its mousedown says not to, then the click.
const press = (el) => {
  if (el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))) el.focus();
  el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
  el.click();
};
const type = (el, text) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, text);
  el.dispatchEvent(new Event("input", { bubbles: true }));
};
const active = () => {
  const a = document.activeElement;
  if (!a || a === document.body) return "nothing";
  if (a.matches("textarea.composer-input")) return "field";
  if (a.dataset.folderNew !== undefined) return "new";
  if (a.tagName === "INPUT" && a.closest(".folder-create")) return "name";
  return a.tagName.toLowerCase() + (a.dataset.folderCreate !== undefined ? ":create" : a.dataset.folderChoose !== undefined ? ":choose" : "");
};
const points = () => { const r = ${reader}; return r.place && r.place.browser ? r.place.browser.roots.map((x) => !!x.at) : null; };
const read = () => { const r = ${reader}; return { focused: r.focused, browser: r.place && r.place.browser ? { focused: r.place.browser.focused, name: r.place.browser.name, line: !!r.place.browser.line } : null }; };
async function browse() {
  press(q("[data-place-chip]"));
  await until(() => q("[data-place-browse]"));
  press(q("[data-place-browse]"));
  await until(() => q("[data-folder-root]"));
  press(q("[data-folder-root]"));
  await until(() => q("[data-folder-new]") && active() !== "nothing");
}
const seen = {};
// Each exit on its own, the browser shut before the next: one exit failing never hides another's.
const step = async (name, run) => {
  try {
    await run();
  } catch (error) {
    seen[name] = { error: String((error && error.message) || error) };
  }
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await until(() => !q("[data-cx-menu]"));
};
const need = (selector) => { const el = q(selector); if (!el) throw new Error("missing " + selector); return el; };
(async () => {
  await until(() => q("textarea.composer-input") && q("[data-place-chip]"));
  // 1. «Scegli» on the folder shown.
  await step("choose", async () => {
    q("textarea.composer-input").focus();
    await browse();
    press(need("[data-folder-choose]"));
    await until(() => !q("[data-folder-browser]"));
    await wait(50);
    seen.choose = { active: active(), read: read(), asked: asked.at(-1) };
  });
  // 2. «Nuova cartella» → the name → «Crea e scegli».
  await step("create", async () => {
    await browse();
    press(need("[data-folder-new]"));
    await until(() => q(".folder-create input"));
    type(need(".folder-create input"), "nuova");
    await wait(20);
    press(need("[data-folder-create]"));
    await wait(30);
    seen.making = { active: active() };
    await until(() => !q("[data-folder-browser]"));
    await wait(50);
    seen.create = { active: active(), read: read(), asked: asked.at(-1) };
  });
  // 3. Esc in the name field: back to the browser, on «Nuova cartella».
  await step("escape", async () => {
    await browse();
    press(need("[data-folder-new]"));
    await until(() => q(".folder-create input"));
    need(".folder-create input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await until(() => !q(".folder-create input") && active() === "new");
    await wait(50);
    seen.escape = { active: active(), open: !!q("[data-folder-browser]"), read: read() };
  });
  // 4. A refused creation: the name field keeps the focus, the refusal said.
  await step("refused", async () => {
    refuse = true;
    const before = asked.length;
    await browse();
    press(need("[data-folder-new]"));
    await until(() => q(".folder-create input"));
    type(need(".folder-create input"), "esiste");
    await wait(20);
    press(need("[data-folder-create]"));
    await until(() => q(".folder-line"));
    await wait(50);
    seen.refused = { active: active(), open: !!q("[data-folder-browser]"), read: read(), chosen: asked.length - before };
  });
  // 5. Nine roots in a list at most 264 points high: a root below its view has no point; the keys
  // bring it into view, and then it has one.
  await step("long", async () => {
    press(need("[data-place-chip]"));
    await until(() => q("[data-place-browse]"));
    press(need("[data-place-browse]"));
    await until(() => document.querySelectorAll("[data-folder-root]").length === 9);
    await wait(50);
    const before = points();
    const rows = [...document.querySelectorAll("[data-folder-root]")];
    rows[0].focus();
    for (let i = 0; i < 8; i++) { document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })); await wait(10); }
    await wait(50);
    seen.long = { before, after: points(), focused: document.activeElement === rows[8] };
  });
  document.getElementById("result").textContent = btoa(unescape(encodeURIComponent(JSON.stringify(seen))));
})();
`;

it.skipIf(!headless.binary)("one exit for «a folder was chosen»: the keys back with the launcher's field after «Scegli» and «Crea e scegli»; Esc in the name back to the browser; a refusal keeps the name field", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-folder-focus-"));
  try {
    const bundle = await build({
      stdin: { contents: page(P3_PAGE), resolveDir: process.cwd(), loader: "tsx" },
      bundle: true,
      platform: "browser",
      format: "iife",
      write: false,
      outdir: dir,
      loader: { ".css": "empty", ".svg": "text", ".png": "dataurl" },
      define: { "process.env.NODE_ENV": '"production"' },
      alias: { "@cadrega/contracts": "./packages/contracts/src/index.ts", "@cadrega/client": "./packages/client/src/index.ts" },
    });
    const js = bundle.outputFiles.find((f) => f.path.endsWith(".js"))!;
    await writeFile(join(dir, "page.js"), js.text);
    // Another Computer's page (attach.ts, workWhere.ts): set before the page's modules run.
    await writeFile(join(dir, "page.html"), `<!doctype html><meta charset="utf-8"><script>window.cadregaDesktop = { computer: "Studio", inWindow: true };</script><style>.fc-menu-list{max-height:264px;overflow-y:auto}.cx-item{display:flex;box-sizing:border-box;height:33px;width:280px}</style><div id="root"></div><pre id="result"></pre><script src="page.js"></script>`);
    const run = await dumpDom(join(dir, "page.html"), { virtualTimeMs: 30_000, limitMs: 60_000 });
    const encoded = /<pre id="result">([^<]*)<\/pre>/.exec(run.stdout)?.[1];
    expect(encoded, run.stderr.slice(-800)).toBeTruthy();
    const seen = JSON.parse(Buffer.from(encoded!, "base64").toString("utf8"));
    // «Scegli»: the folder asked for, the browser gone, the keys with the launcher's field.
    expect(seen.choose).toEqual({ active: "field", read: { focused: true, browser: null }, asked: { cwd: "/m/Lavoro" } });
    // «Crea e scegli»: while the folder is made the name field keeps the focus; then the same exit.
    expect(seen.making).toEqual({ active: "name" });
    expect(seen.create).toEqual({ active: "field", read: { focused: true, browser: null }, asked: { cwd: "/m/Lavoro/nuova" } });
    // Esc in the name field: back to the browser, on «Nuova cartella», never nowhere.
    expect(seen.escape).toEqual({ active: "new", open: true, read: { focused: false, browser: { focused: "new", name: null, line: false } } });
    // A refused creation: the name field keeps the focus, the refusal said, nothing chosen.
    // A root below the list's view: no point until the keys bring it into view.
    expect(seen.long.before.slice(0, 3)).toEqual([true, true, true]);
    expect(seen.long.before[8]).toBe(false);
    expect(seen.long).toMatchObject({ focused: true });
    expect(seen.long.after[8]).toBe(true);
    expect(seen.refused).toEqual({ active: "name", open: true, read: { focused: false, browser: { focused: "name", name: { focused: true, length: 6 }, line: true } }, chosen: 0 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 90_000);
