import { afterEach, expect, it } from "vitest";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { esbuildService, packCanvas } from "./canvas-pack";
import { processes } from "../../terminal/src/processes";
import { CanvasStore } from "./canvas";
import { runCanvasTool } from "./canvas-mcp";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((p) => rm(p, { recursive: true, force: true })),
  );
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "canvas-pack-test-"));
  roots.push(root);
  await mkdir(join(root, "css"));
  await mkdir(join(root, "images"));
  await writeFile(
    join(root, "images", "dot.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="red"/></svg>',
  );
  await writeFile(join(root, "css", "base.css"), "body{color:rgb(1,2,3)}");
  await writeFile(
    join(root, "css", "theme.css"),
    '@import "base.css"; body{background-image:url("../images/dot.svg")}',
  );
  await writeFile(join(root, "message.js"), 'export const message="Packed";');
  await writeFile(
    join(root, "main.js"),
    'import "./css/theme.css";import {message} from "./message.js";document.querySelector("p").textContent=message;',
  );
  await writeFile(
    join(root, "index.html"),
    '<link rel="stylesheet" href="css/theme.css"><img src="images/dot.svg"><p>Initial</p><script type="module" src="main.js"></script>',
  );
  return root;
}
it("embeds CSS imports/images and JS modules, then atomically publishes provenance with safe retries", async () => {
  const root = await fixture();
  const packed = await packCanvas(join(root, "index.html"));
  expect(packed.diagnostics).toEqual([]);
  expect(packed.manifest).toHaveLength(6);
  expect(packed.html).toContain("data:image/svg+xml;base64,");
  expect(packed.html).toContain("data:text/javascript;base64,");
  expect(packed.html).not.toContain("@import");
  const store = new CanvasStore(join(root, "store"));
  const a = await store.create({ title: "Packed" });
  const args = {
    artifactId: a.id,
    id: "pack.html",
    sourcePath: join(root, "index.html"),
    baseVersion: store.version(a),
    requestId: "pack-1",
  };
  const dry: any = await runCanvasTool(store, "canvas_pack", {
    ...args,
    dryRun: true,
  });
  expect(dry.published).toBe(false);
  expect((await store.get(a.id))!.revision).toBe(a.revision);
  const result: any = await runCanvasTool(store, "canvas_pack", args);
  expect(result.published).toBe(true);
  const artifact = (await store.get(a.id))!;
  expect(
    artifact.config.boards["pack.html"]!.sourceInfo?.manifest,
  ).toHaveLength(6);
  expect(await readFile(artifact.assets["pack.html"]!.path, "utf8")).toBe(
    packed.html,
  );
  expect(
    ((await runCanvasTool(store, "canvas_pack", args)) as any).replayed,
  ).toBe(true);
  await runCanvasTool(store, "canvas_board_put", {
    artifactId: a.id,
    id: "pack.html",
    html: "<p>replacement</p>",
  });
  expect(
    (await store.get(a.id))!.config.boards["pack.html"]!.sourceInfo,
  ).toBeUndefined();
});
it("reports remote, missing, unsupported and escaping dependencies without publishing", async () => {
  const root = await fixture();
  const outside = await mkdtemp(join(tmpdir(), "canvas-outside-"));
  roots.push(outside);
  await writeFile(join(outside, "private.svg"), "sensitive");
  await symlink(join(outside, "private.svg"), join(root, "escape.svg"));
  await writeFile(
    join(root, "bad.html"),
    '<img src="https://example.com/x.png"><img src="missing.png"><img src="escape.svg"><img srcset="images/dot.svg 2x"><iframe src="index.html"></iframe>',
  );
  const result = await packCanvas(join(root, "bad.html"));
  expect(result.ok).toBe(false);
  expect(result.diagnostics).toHaveLength(5);
  expect(result.manifest).toHaveLength(1);
  expect(result.html).not.toContain("sensitive");
  const store = new CanvasStore(join(root, "store"));
  const a = await store.create({ title: "No publication" });
  const report: any = await runCanvasTool(store, "canvas_pack", {
    artifactId: a.id,
    id: "bad.html",
    sourcePath: join(root, "bad.html"),
  });
  expect(report.published).toBe(false);
  expect((await store.get(a.id))!.revision).toBe(a.revision);
});
it("detects cyclic CSS and aborts cancelled packaging", async () => {
  const root = await fixture();
  await writeFile(join(root, "css", "base.css"), '@import "theme.css";');
  expect(
    (await packCanvas(join(root, "index.html"))).diagnostics.join(),
  ).toContain("Cyclic CSS");
  const controller = new AbortController();
  controller.abort();
  await expect(
    packCanvas(join(root, "index.html"), undefined, controller.signal),
  ).rejects.toThrow();
});

/** This process's children that are esbuild (each test file has a process of its own): names only, through the terminal package's listing. */
async function esbuildChildren() {
  return (await processes()).filter((p) => p.ppid === process.pid && p.command.split("/").pop() === "esbuild").length;
}
it("lets esbuild's service go once packs are quiet, and starts it again for the next", async () => {
  const before = esbuildService.idleMs;
  esbuildService.idleMs = 100;
  try {
    const root = await fixture();
    expect((await packCanvas(join(root, "index.html"))).diagnostics).toEqual([]);
    expect(await esbuildChildren()).toBe(1);
    // Before 26 Nov 2026 it stayed for the core's whole life, pinging it every second.
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await esbuildChildren()).toBe(0);
    expect((await packCanvas(join(root, "index.html"))).diagnostics).toEqual([]);
  } finally {
    esbuildService.idleMs = before;
  }
});
