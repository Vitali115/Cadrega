import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { dumpDom, headless } from "./headless-chromium";

/**
 * Artefatti v3, the independent reading of round two, finding 1: the tile's right-click menu acts
 * on the tile that was clicked, whatever the list does while it is open. The Artefatti view, the
 * Media tab and the Widget tab all draw their tiles' menus through the gallery (Gallery.tsx `menu`,
 * GalleryGrid.tsx), so the real gallery is driven here, in a headless browser: right-click page B,
 * the list re-sorts under the open menu (a pin, an agent's edit, a push), then «Elimina» and «Fissa»
 * must still act on B; and when B leaves the list, its menu closes.
 */
const page = (css: string) => `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Gallery } from "./apps/renderer/src/gallery/Gallery";

const style = document.createElement("style");
style.textContent = ${JSON.stringify(css)};
document.head.append(style);
const after = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const acted = [];
const item = (id) => ({ id, title: "Pagina " + id, width: 300, height: 400 });
const actions = (it) => [
  { id: "pin", label: "Fissa", icon: "pin", group: "keep", onSelect: () => acted.push("pin " + it.id) },
  { id: "trash", label: "Elimina", icon: "trash", group: "danger", onSelect: () => acted.push("trash " + it.id) },
];
function View({ items }) {
  return (
    <Gallery
      label="Artefatti"
      title="Artefatti"
      items={items}
      thumb={(it) => <span className="thumb">{it.id}</span>}
      actions={actions}
      empty={{ icon: "artifacts", title: "Niente", text: "" }}
    />
  );
}
const seen = {};
(async () => {
  try {
    const host = document.createElement("div");
    host.style.cssText = "position:relative;width:900px;height:700px";
    document.body.append(host);
    const root = createRoot(host);
    const show = (ids) => flushSync(() => root.render(<View items={ids.map(item)} />));
    const tile = (id) => document.querySelector('.gl-tile[data-id="' + id + '"]');
    const row = (label) => [...document.querySelectorAll("button")].find((b) => b.querySelector(".cx-item-label")?.textContent === label);
    const rightClick = (el) => {
      const box = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: box.left + 10, clientY: box.top + 10 }));
    };
    show(["A", "B", "C"]);
    for (let i = 0; i < 50 && !tile("B"); i++) await after(20);
    seen.tiles = !!tile("B");
    // Right-click B, at the second place.
    rightClick(tile("B"));
    await after();
    seen.menuOpen = !!row("Elimina");
    // The list re-sorts while the menu is open: B goes last, A takes its place.
    show(["C", "A", "B"]);
    await after();
    row("Elimina")?.click();
    await after();
    // Again, the list moving under the open menu, then «Fissa».
    rightClick(tile("B"));
    await after();
    show(["B", "C", "A"]);
    await after();
    row("Fissa")?.click();
    await after();
    seen.acted = acted.slice();
    // B leaves the list while its menu is open: the menu closes, nothing of another tile offered.
    rightClick(tile("B"));
    await after();
    seen.openBeforeLeaving = !!row("Elimina");
    show(["C", "A"]);
    await after();
    seen.openAfterLeaving = !!row("Elimina");
    root.unmount();
  } catch (error) {
    seen.error = String(error?.stack || error);
  }
  document.getElementById("result").textContent = btoa(unescape(encodeURIComponent(JSON.stringify(seen))));
})();
`;

const check = it.skipIf(!headless.binary);

check("the right-click menu acts on the tile clicked while the list re-sorts, and closes when it leaves", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-gallery-menu-"));
  try {
    const css = (await Promise.all(["apps/renderer/src/gallery/gallery.css", "apps/renderer/src/cx.css"].map((f) => readFile(f, "utf8")))).join("\n");
    const bundle = await build({
      stdin: { contents: page(css), resolveDir: process.cwd(), loader: "tsx" },
      bundle: true,
      platform: "browser",
      format: "iife",
      write: false,
      jsx: "automatic",
      loader: { ".css": "empty", ".svg": "text", ".png": "empty", ".woff2": "empty", ".html": "text", ".wgsl": "text", ".json": "json" },
      alias: {
        react: join(process.cwd(), "node_modules/react"),
        "react-dom": join(process.cwd(), "node_modules/react-dom"),
        "@cadrega/contracts": join(process.cwd(), "packages/contracts/src/index.ts"),
        "@cadrega/client": join(process.cwd(), "packages/client/src/index.ts"),
      },
      define: { "process.env.NODE_ENV": '"production"' },
      logLevel: "silent",
    });
    await writeFile(join(dir, "page.js"), bundle.outputFiles[0]!.text);
    const html = join(dir, "page.html");
    await writeFile(html, `<!doctype html><html><meta charset="utf-8"><body><pre id="result"></pre><script src="page.js"></script></body></html>`);
    const out = await dumpDom(html, { virtualTimeMs: 12_000, limitMs: 40_000 });
    const encoded = /<pre id="result">([^<]*)<\/pre>/.exec(out.stdout)?.[1];
    expect(encoded, out.stderr.slice(-800)).toBeTruthy();
    const seen = JSON.parse(Buffer.from(encoded!, "base64").toString("utf8"));
    expect(seen.error, out.stderr.slice(-1600)).toBeUndefined();
    expect(seen.tiles).toBe(true);
    expect(seen.menuOpen).toBe(true);
    expect(seen.acted).toEqual(["trash B", "pin B"]);
    expect(seen.openBeforeLeaving).toBe(true);
    expect(seen.openAfterLeaving).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
