import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { dumpDom, headless } from "./headless-chromium";

/**
 * Artefatti v3, the independent reading of round two, findings 2, 6 and 10, in a real page: an
 * artifact's tile whose picture does not load (an old preview's name, gone) draws its frame and asks
 * the core ONCE more, never again; a canvas that changes has its tiles asked again; the page's
 * appearance goes with the ask, and a change of it asks again in the new one.
 */
const page = `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Client } from "@cadrega/client";
import { ArtifactTile } from "./apps/renderer/src/ArtifactTile";

const after = (ms = 80) => new Promise((r) => setTimeout(r, ms));
const CANVAS = "4f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f";
const asked = [];
const client = new Client({
  request: (cmd) => {
    if (cmd.method === "canvas.access") return Promise.resolve({ key: "k" });
    if (cmd.method === "artifacts.thumb") {
      asked.push({ kind: cmd.ref.kind, board: cmd.ref.boardId ?? null, appearance: cmd.appearance });
      // A preview's name that no longer exists: the picture will not load.
      return Promise.resolve({ kind: "canvas", w: 400, h: 300, url: "/canvas/" + CANVAS + "/previews/b1.r" + asked.length + ".png" });
    }
    return Promise.resolve({});
  },
  subscribe: () => () => {},
  canvasPreviewURL: (id, file, key) => "/canvas/" + id + "/previews/" + file + "?key=" + key,
});
const board = { kind: "canvas", id: CANVAS, title: "Onboarding", pageId: "p1", boardId: "b1", boardTitle: "Login" };
const seen = {};
(async () => {
  try {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    flushSync(() => root.render(<ArtifactTile client={client} artifact={board} place="composer" />));
    for (let i = 0; i < 40 && asked.length < 2; i++) await after(25);
    await after(300);
    seen.afterBroken = asked.length;
    seen.sketch = !!document.querySelector(".artifact-tile-sketch");
    seen.img = !!document.querySelector(".artifact-tile-img");
    // The canvas changes: its tiles are asked again.
    client.pushes.forEach((l) => l({ type: "canvas", kind: "updated", artifactId: CANVAS, revision: 9, origin: "agent" }));
    await after(300);
    seen.afterUpdate = asked.length;
    // Another canvas's change: nothing asked.
    client.pushes.forEach((l) => l({ type: "canvas", kind: "updated", artifactId: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", revision: 1, origin: "ui" }));
    await after(200);
    seen.afterOther = asked.length;
    // Light mode: asked in the light appearance.
    document.body.classList.add("synara-light");
    await after(300);
    seen.appearances = asked.map((a) => a.appearance);
    root.unmount();
  } catch (error) {
    seen.error = String(error?.stack || error);
  }
  document.getElementById("result").textContent = btoa(unescape(encodeURIComponent(JSON.stringify(seen))));
})();
`;

const check = it.skipIf(!headless.binary);

async function inBrowser(page: string) {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-artifact-tile-"));
  try {
    const bundle = await build({
      stdin: { contents: page, resolveDir: process.cwd(), loader: "tsx" },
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
        "@cadrega/i18n": join(process.cwd(), "packages/i18n/src/index.ts"),
      },
      define: { "process.env.NODE_ENV": '"production"' },
      logLevel: "silent",
    });
    await writeFile(join(dir, "page.js"), bundle.outputFiles[0]!.text);
    const html = join(dir, "page.html");
    await writeFile(html, `<!doctype html><html><meta charset="utf-8"><body><pre id="result"></pre><script src="page.js"></script></body></html>`);
    const out = await dumpDom(html, { virtualTimeMs: 15_000, limitMs: 40_000 });
    const encoded = /<pre id="result">([^<]*)<\/pre>/.exec(out.stdout)?.[1];
    expect(encoded, out.stderr.slice(-800)).toBeTruthy();
    const seen = JSON.parse(Buffer.from(encoded!, "base64").toString("utf8"));
    expect(seen.error, out.stderr.slice(-1600)).toBeUndefined();
    return seen;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

check("a tile's picture that does not load: its frame and one more ask; a canvas changed or the theme changed: asked again", async () => {
  const seen = await inBrowser(page);
  // Asked, the picture broke, asked once more, broke again: the frame, and no third ask.
  expect(seen.afterBroken).toBe(2);
  expect(seen.sketch).toBe(true);
  expect(seen.img).toBe(false);
  // The canvas changed: asked again; another canvas's change: nothing.
  expect(seen.afterUpdate).toBe(3);
  expect(seen.afterOther).toBe(3);
  // The page went light: asked in the light appearance.
  expect(seen.appearances.slice(0, 3)).toEqual(["dark", "dark", "dark"]);
  expect(seen.appearances.at(-1)).toBe("light");
}, 60_000);

check("a canvas detail borrows one live frame for HTML and opens an image at source resolution", async () => {
  const seen = await inBrowser(`
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Client } from "@cadrega/client";
import { BoardDetail } from "./apps/renderer/src/artifacts/CanvasAlbum";
import { surfaceContext } from "./apps/renderer/src/surfaces/context";
const seen = { requests: [], sources: [] };
const tx = { query: "surface=tab&tab=album", request: async r => seen.requests.push(r) };
window.cadregaDesktop = { shell: tx };
const client = new Client({
  request: async () => ({ key: "key" }),
  subscribe: () => () => {},
  canvasAssetURL(id, name, key, options) {
    seen.sources.push({ name, options });
    if (name === "photo.svg") return "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="512"/>') + "#";
    return "data:text/html," + encodeURIComponent("<button>Test</button>") + "#";
  },
});
const after = () => new Promise(resolve => setTimeout(resolve, 50));
(async () => {
  try {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const show = (name, kind, settled, src) => flushSync(() => root.render(
      <BoardDetail client={client} board={{ canvas: "album", board: name, data: { w: 600, h: 300 }, title: "Test" }}
        asset={{ kind, updatedAt: 12 }} settled={settled} src={src} />
    ));
    const grant = (viewer) => flushSync(() => surfaceContext.set({ viewer }));
    const frames = () => host.querySelectorAll("iframe").length;
    show("a.dc.html", "html", false);
    await after();
    show("a.dc.html", "html", true);
    seen.waiting = frames();
    grant({ id: "viewer#1", layer: 0 });
    await after();
    const frame = host.querySelector("iframe");
    seen.sandbox = frame?.getAttribute("sandbox");
    seen.viewport = [frame?.style.width, frame?.style.height];
    show("a.dc.html", "html", true, "data:,late-thumbnail");
    seen.stable = frames() === 1 && host.querySelector("iframe") === frame;
    grant(null);
    seen.revoked = frames();
    show("photo.svg", "image", true);
    await after();
    seen.image = host.querySelector(".ar-original img:not([hidden])")?.naturalWidth;
    seen.frames = frames();
    root.unmount();
  } catch (error) {
    seen.error = String(error?.stack || error);
  }
  document.getElementById("result").textContent = btoa(unescape(encodeURIComponent(JSON.stringify(seen))));
})();
`);
  expect(seen.waiting).toBe(0);
  expect(seen.requests).toEqual([{ action: "artifact.preview", active: true }, { action: "artifact.preview", active: false }]);
  expect(seen.sources[0]).toEqual({ name: "a.dc.html", options: { bridge: true } });
  expect(seen.sandbox).toBe("allow-scripts allow-forms");
  expect(seen.viewport).toEqual(["600px", "300px"]);
  expect(seen.stable).toBe(true);
  expect(seen.revoked).toBe(0);
  expect(seen.image).toBe(1024);
  expect(seen.frames).toBe(0);
}, 60_000);
