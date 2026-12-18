import { afterEach, expect, it } from "vitest";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { CanvasStore } from "./canvas";
import { runCanvasTool } from "./canvas-mcp";
import { CanvasShow, VISUAL_BOOTSTRAP, setVisualAppearance, type CanvasPosterJob } from "./canvas-show";
import { VISUAL_POLICY } from "@cadrega/contracts";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
  setVisualAppearance(null);
});
async function setup(height = 412) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-canvas-show-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const store = new CanvasStore(join(root, "artifacts"));
  const jobs: CanvasPosterJob[] = [];
  const show = new CanvasShow(
    store,
    async (job) => {
      jobs.push(job);
      return { height, dark: Buffer.from("dark"), light: Buffer.from("light") };
    },
    () => "http://127.0.0.1:1",
  );
  const call = (input: unknown, conversationId = "chat-1") =>
    runCanvasTool(store, "canvas_show", input, undefined, new AbortController().signal, conversationId, show) as Promise<any>;
  return { root, store, show, jobs, call };
}

it("puts a page on the chat's canvas, measured, with a still per theme", async () => {
  const { store, jobs, call } = await setup();
  const result = await call({ html: "<h1>Hi</h1>", title: "Greeting" });
  expect(result.shown).toBe(true);
  const { visual } = result;
  expect(visual).toMatchObject({ board: "visual-1.dc.html", width: 1008, height: 412, title: "Greeting" });
  expect(visual.posters.dark).toMatch(/\.1008x412\.dark\.jpg$/);
  expect(visual.posters.light).toMatch(/\.1008x412\.light\.jpg$/);
  // The still is taken from the immutable, hashed source at the visual's width.
  expect(jobs).toHaveLength(1);
  expect(jobs[0]!.url).toContain(`&hash=${visual.sha256}`);
  expect(jobs[0]!.width).toBe(1008);
  // The board takes the measured height; the canvas has no blank artboard.
  const a = (await store.get(visual.artifactId))!;
  expect(Object.keys(a.config.boards)).toEqual(["visual-1.dc.html"]);
  expect(a.config.boards["visual-1.dc.html"]).toMatchObject({ w: 1008, h: 412 });
  expect((await readdir(join(a.path, "posters"))).sort()).toEqual(
    [visual.posters.dark, visual.posters.light].sort(),
  );
});

it("keeps one canvas per chat, and measures a page once per source", async () => {
  const { jobs, call } = await setup();
  const [one, two] = await Promise.all([
    call({ html: "<p>one</p>" }),
    call({ html: "<p>two</p>" }),
  ]);
  expect(one.visual.artifactId).toBe(two.visual.artifactId);
  expect(new Set([one.visual.board, two.visual.board]).size).toBe(2);
  const other = await call({ html: "<p>one</p>" }, "chat-2");
  expect(other.visual.artifactId).not.toBe(one.visual.artifactId);
  // The same page again under its id: no new board, no new measure.
  const before = jobs.length;
  const again = await call({ html: "<p>one</p>", id: one.visual.board });
  expect(again.visual).toMatchObject({ board: one.visual.board, sha256: one.visual.sha256 });
  expect(jobs.length).toBe(before);
});

it("remembers the chat's canvas across restarts", async () => {
  const { root, call } = await setup();
  const first = await call({ html: "<p>one</p>" });
  const store = new CanvasStore(join(root, "artifacts"));
  const show = new CanvasShow(store, async () => ({ height: 100, dark: Buffer.from("d"), light: Buffer.from("l") }), () => "http://127.0.0.1:1");
  const second: any = await runCanvasTool(store, "canvas_show", { html: "<p>two</p>" }, undefined, new AbortController().signal, "chat-1", show);
  expect(second.visual.artifactId).toBe(first.visual.artifactId);
});

it("shows an existing board at its own width without moving it", async () => {
  const { store, call } = await setup(300);
  const a = await store.create({ title: "Mine" });
  await runCanvasTool(store, "canvas_board_put", { artifactId: a.id, id: "card.dc.html", html: "<p>card</p>", w: 1024, h: 900, x: 10, y: 20 });
  const { visual } = await call({ artifactId: a.id, boardId: "card.dc.html" });
  expect(visual).toMatchObject({ artifactId: a.id, board: "card.dc.html", width: 1024, height: 300 });
  expect((await store.get(a.id))!.config.boards["card.dc.html"]).toMatchObject({ w: 1024, h: 900, x: 10, y: 20 });
});

it("asks for exactly one source", async () => {
  const { call } = await setup();
  await expect(call({})).rejects.toThrow(/exactly one source/);
  await expect(call({ html: "<p>x</p>", sourcePath: "/tmp/x.html" })).rejects.toThrow(/exactly one source/);
});

it("shows a page without the desktop: no stills, the page tells its height", async () => {
  const root = await mkdtemp(join(tmpdir(), "cadrega-canvas-show-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const store = new CanvasStore(join(root, "artifacts"));
  const show = new CanvasShow(store, undefined, () => "http://127.0.0.1:1");
  const signal = new AbortController().signal;
  const board: any = await runCanvasTool(store, "canvas_show", { html: "<p>x</p>" }, undefined, signal, "c", show);
  expect(board.visual).toMatchObject({ kind: "board", width: 1008, posters: {} });
  expect(board.visual.height).toBeUndefined();
  const widget: any = await runCanvasTool(store, "show_widget", { title: "W", html: "<p>x</p>" }, undefined, signal, "c", show);
  expect(widget.visual).toMatchObject({ kind: "widget", width: 1008, posters: {}, title: "W" });
  expect(widget.visual.height).toBeUndefined();
});

it("keeps a widget by its hash, with no canvas, measured and stilled", async () => {
  const { root, store, show, jobs } = await setup(300);
  const call = (input: unknown) =>
    runCanvasTool(store, "show_widget", input, undefined, new AbortController().signal, "chat-1", show) as Promise<any>;
  const { visual } = await call({ title: "Chart", html: "<svg width='10' height='10'></svg>" });
  expect(visual).toMatchObject({ kind: "widget", width: 1008, height: 300, title: "Chart" });
  expect(visual.artifactId).toBeUndefined();
  expect(await store.list()).toEqual([]);
  // A fragment becomes the body of a page that follows the theme.
  const page = await readFile(join(root, "widgets", `${visual.sha256}.html`), "utf8");
  expect(page).toMatch(/^<!doctype html>.*color-scheme.*<body><svg/s);
  expect(jobs[0]!.url).toContain(`/widgets/${visual.sha256}.html?key=`);
  // The same page again: no new measure.
  await call({ title: "Chart", html: "<svg width='10' height='10'></svg>" });
  expect(jobs).toHaveLength(1);
  // Served with the gate's script first in its head when asked, by hash only.
  const res = response();
  await show.serveWidget(`${visual.sha256}.html`, res as any, true);
  expect(res.status).toBe(200);
  // The CDNs of Claude's own visuals, and nothing else.
  const policy = String(res.headers["Content-Security-Policy"]);
  expect(policy).toContain("script-src 'unsafe-inline' 'unsafe-eval' data: blob: https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com https://esm.sh;");
  expect(policy).toContain("connect-src https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com https://esm.sh;");
  expect(policy).not.toMatch(/\*|https:(?!\/\/)/);
  expect(res.body()).toContain(`<head>${VISUAL_BOOTSTRAP}`);
  const missing = response();
  await show.serveWidget("../artifacts/chat-visuals.json", missing as any, false);
  expect(missing.status).toBe(404);
});

it("compiles a widget written in TypeScript, entry included", async () => {
  const { root, store, show } = await setup(200);
  const dir = join(root, "mvp");
  await mkdir(dir);
  await writeFile(join(dir, "index.html"), `<!doctype html><html><head></head><body><div id="out"></div><script type="module" src="./main.ts"></script></body></html>`);
  await writeFile(join(dir, "main.ts"), `import { label } from "./label";\nconst n: number = 3;\ndocument.getElementById("out")!.textContent = label(n);`);
  await writeFile(join(dir, "label.ts"), `export const label = (n: number): string => "items: " + n;`);
  const { visual } = (await runCanvasTool(store, "show_widget", { title: "MVP", sourcePath: join(dir, "index.html") }, undefined, new AbortController().signal, "c", show)) as any;
  const page = await readFile(join(root, "widgets", `${visual.sha256}.html`), "utf8");
  // The module lands as a data URL: compiled, its import bundled, its types gone.
  const code = Buffer.from(/src="data:text\/javascript;base64,([^"]+)"/.exec(page)![1]!, "base64").toString();
  expect(code).toContain('"items: "');
  expect(code).not.toMatch(/: number|: string/);
});

function response() {
  const chunks: Buffer[] = [];
  const res: any = {
    status: 0,
    headers: {} as Record<string, unknown>,
    writeHead(status: number, headers: Record<string, unknown>) {
      res.status = status;
      res.headers = headers ?? {};
      return res;
    },
    end(chunk?: Buffer | string) {
      if (chunk) chunks.push(Buffer.from(chunk));
      return res;
    },
    body: () => Buffer.concat(chunks).toString(),
  };
  return res;
}

it("serves stills by name only, immutable", async () => {
  const { show, call } = await setup();
  const { visual } = await call({ html: "<p>x</p>" });
  const serve = async (file: string) => {
    const chunks: Buffer[] = [];
    let head: { status: number; headers: Record<string, unknown> } = { status: 0, headers: {} };
    const res = Object.assign(
      new Writable({
        write(chunk, _encoding, done) {
          chunks.push(Buffer.from(chunk));
          done();
        },
      }),
      {
        writeHead(status: number, headers: Record<string, unknown>) {
          head = { status, headers };
          return res;
        },
      },
    );
    const finished = new Promise((r) => res.on("finish", r));
    await show.serve(visual.artifactId, file, res as any);
    await finished;
    return { ...head, body: Buffer.concat(chunks).toString() };
  };
  const ok = await serve(visual.posters.dark);
  expect(ok.status).toBe(200);
  expect(ok.headers["Cache-Control"]).toContain("immutable");
  expect(ok.body).toBe("dark");
  expect((await serve("../canvas.json")).status).toBe(404);
});

it("puts the long-task report first in the page's head, never before its doctype", async () => {
  const { withVisualBootstrap, visualHead } = await import("./canvas-show");
  const head = visualHead();
  expect(withVisualBootstrap("<!doctype html><html><head><title>x</title></head>")).toBe(
    `<!doctype html><html><head>${head}<title>x</title></head>`,
  );
  expect(withVisualBootstrap("<!DOCTYPE html><p>x</p>")).toBe(`<!DOCTYPE html>${head}<p>x</p>`);
  expect(withVisualBootstrap("<p>x</p>")).toBe(`${head}<p>x</p>`);
});

it("keeps a widget's CDN scripts remote and refuses any other host", async () => {
  const { root, store, show } = await setup(200);
  const dir = join(root, "cdn");
  await mkdir(dir);
  const page = (src: string) =>
    `<!doctype html><html><head><script src="${src}"></script><link rel="stylesheet" href="https://unpkg.com/x@1/x.css"></head><body><script type="module">import confetti from "https://esm.sh/canvas-confetti@1"; confetti;</script></body></html>`;
  await writeFile(join(dir, "ok.html"), page("https://cdn.jsdelivr.net/npm/chart.js@4"));
  await writeFile(join(dir, "bad.html"), page("https://evil.example/x.js"));
  const run = (file: string) =>
    runCanvasTool(store, "show_widget", { title: "CDN", sourcePath: join(dir, file) }, undefined, new AbortController().signal, "c", show) as Promise<any>;
  const { visual } = await run("ok.html");
  const html = await readFile(join(root, "widgets", `${visual.sha256}.html`), "utf8");
  expect(html).toContain('src="https://cdn.jsdelivr.net/npm/chart.js@4"');
  expect(html).toContain('href="https://unpkg.com/x@1/x.css"');
  // The module stays a module that imports from the CDN.
  expect(html).toMatch(/import \w+ from "https:\/\/esm\.sh\/canvas-confetti@1"/);
  await expect(run("bad.html")).rejects.toThrow(/could not be packed/);
  // A board packs the same way: the canvas reaches the same CDNs.
  const a = await store.create({ title: "Board" });
  const pack = (file: string) =>
    runCanvasTool(store, "canvas_pack", { artifactId: a.id, id: file, sourcePath: join(dir, file) }) as Promise<any>;
  expect((await pack("ok.html")).published).toBe(true);
  expect((await pack("bad.html")).published).toBe(false);
});

it("serves a canvas board under a widget's policy: the CDNs and nothing else", async () => {
  const { store, call } = await setup();
  const { visual } = await call({ html: '<script src="https://cdn.jsdelivr.net/npm/chart.js@4"></script>' });
  const res = response();
  await store.serveAsset(visual.artifactId, visual.board, res as any, visual.sha256, true);
  expect(res.headers["Content-Security-Policy"]).toBe(VISUAL_POLICY);
});

it("puts a chat's widgets in its canvas once, as boards of the same page", async () => {
  const { store, show } = await setup(300);
  const run = (name: string, input: unknown, chat = "chat-1") =>
    runCanvasTool(store, name, input, undefined, new AbortController().signal, chat, show) as Promise<any>;
  const a = (await run("show_widget", { title: "Vendite", html: "<p>a</p>" })).visual;
  const b = (await run("show_widget", { title: "Costi", html: "<p>b</p>" })).visual;
  await run("show_widget", { title: "Altro", html: "<p>c</p>" }, "chat-2");
  // Every widget of the chat, in the order it showed them.
  const all = await run("canvas_add_widgets", {});
  expect(all.boards.map((x: any) => [x.sha256, x.title])).toEqual([
    [a.sha256, "Vendite"],
    [b.sha256, "Costi"],
  ]);
  const canvas = (await store.get(all.artifactId))!;
  for (const x of all.boards) {
    expect(canvas.assets[x.board]!.sha256).toBe(x.sha256);
    expect(canvas.config.boards[x.board]).toMatchObject({ w: 1008, h: 300, title: x.title });
  }
  // Asked again, by the agent or by the chat's button: the same board.
  const again = await run("canvas_add_widgets", { widgets: [b.sha256] });
  expect(again.boards[0].board).toBe(all.boards[1].board);
  expect((await store.get(all.artifactId))!.revision).toBe(canvas.revision);
  const button = await show.toCanvas("chat-1", [{ sha256: a.sha256, title: "Vendite" }], async () => {
    throw new Error("nothing to write");
  });
  expect(button.boards[0].board).toBe(all.boards[0].board);
  // The chat's canvas_show pages land in the same canvas.
  expect((await run("canvas_show", { html: "<p>d</p>" })).visual.artifactId).toBe(all.artifactId);
  await expect(run("canvas_add_widgets", { widgets: ["f".repeat(64)] })).rejects.toThrow(/No widget/);
  await expect(run("canvas_add_widgets", {}, "chat-3")).rejects.toThrow(/no widget/);
});

it("tells the agent what its page threw, and that it drew nothing", async () => {
  const root = await mkdtemp(join(tmpdir(), "cadrega-canvas-show-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const store = new CanvasStore(join(root, "artifacts"));
  const show = new CanvasShow(
    store,
    async () => ({ height: 24, dark: Buffer.from("d"), light: Buffer.from("l"), errors: ["Uncaught Error: Minified React error #62"] }),
    () => "http://127.0.0.1:1",
  );
  const result: any = await runCanvasTool(store, "show_widget", { title: "UI", html: "<div id=root></div>" }, undefined, new AbortController().signal, "c", show);
  expect(result.errors).toEqual(["Uncaught Error: Minified React error #62"]);
  expect(result.warning).toMatch(/1 error while loading.*measured 24 px tall.*does not show it: fix the page/);
  expect(result.visual.empty).toBe(true);
  // A clean page says nothing more.
  const clean = new CanvasShow(store, async () => ({ height: 300, dark: Buffer.from("d"), light: Buffer.from("l"), errors: [] }), () => "http://127.0.0.1:1");
  const ok: any = await runCanvasTool(store, "show_widget", { title: "OK", html: "<p>ok</p>" }, undefined, new AbortController().signal, "c", clean);
  expect(ok.errors).toBeUndefined();
  expect(ok.warning).toBeUndefined();
  expect(ok.visual.empty).toBeUndefined();
});

it("recalls a visual by the call that asked for it, however the provider wraps it", () => {
  const show = new CanvasShow(new CanvasStore(join(tmpdir(), "unused")), undefined, () => "");
  const ref = { kind: "widget" as const, sha256: "d".repeat(64), width: 760, posters: {} };
  show.remember({ title: "Chart", html: "<p>x</p>" }, ref);
  expect(show.recall(JSON.stringify({ html: "<p>x</p>", title: "Chart" }))).toEqual(ref);
  expect(show.recall(JSON.stringify({ arguments: { title: "Another title", html: "<p>x</p>" } }))).toEqual(ref);
  // Grok's use_tool: the arguments under "tool_input".
  expect(show.recall(JSON.stringify({ variant: "UseTool", tool_name: "cadrega_canvas__show_widget", tool_input: { title: "Chart", html: "<p>x</p>" } }))).toEqual(ref);
  expect(show.recall(JSON.stringify({ html: "<p>y</p>" }))).toBeUndefined();
  expect(show.recall("{not json")).toBeUndefined();
});

it("recalls a visual shown through the gate (cadrega_tools · call) by the arguments the gate sent", () => {
  const show = new CanvasShow(new CanvasStore(join(tmpdir(), "unused")), undefined, () => "");
  const ref = { kind: "widget" as const, sha256: "d".repeat(64), width: 760, posters: {} };
  const args = { title: "Chart", sourcePath: "/tmp/chart.html" };
  // The canvas server remembers the arguments it was called with: the gate's, read out of JSON text if sent so.
  show.remember(JSON.parse(JSON.stringify(args)), ref);
  const gate = { server: "cadrega_canvas", tool: "show_widget", arguments: args };
  expect(show.recall(JSON.stringify(gate))).toEqual(ref);
  expect(show.recall(JSON.stringify({ ...gate, arguments: JSON.stringify(args) }))).toEqual(ref);
  // agy's own record of the gate's call, and of a direct one (PascalCase and camelCase); Grok's use_tool of the gate.
  expect(show.recall(JSON.stringify({ Arguments: { ...gate, arguments: JSON.stringify(args) }, ServerName: "cadrega_tools", ToolName: "call" }))).toEqual(ref);
  expect(show.recall(JSON.stringify({ arguments: { ...gate, arguments: JSON.stringify(args) }, serverName: "cadrega_tools", toolName: "call" }))).toEqual(ref);
  expect(show.recall(JSON.stringify({ Arguments: args, ServerName: "cadrega_canvas", ToolName: "show_widget" }))).toEqual(ref);
  expect(show.recall(JSON.stringify({ arguments: JSON.stringify(args), serverName: "cadrega_canvas", toolName: "show_widget" }))).toEqual(ref);
  expect(show.recall(JSON.stringify({ variant: "UseTool", tool_name: "cadrega_tools__call", tool_input: gate }))).toEqual(ref);
  // The same arguments given to another tool through the gate or Grok's use_tool are no page's.
  expect(show.recall(JSON.stringify({ ...gate, tool: "canvas_board_put" }))).toBeUndefined();
  expect(show.recall(JSON.stringify({ ...gate, server: "wallet_vercel" }))).toBeUndefined();
  expect(show.recall(JSON.stringify({ Arguments: gate, ServerName: "cadrega_tools", ToolName: "schema" }))).toBeUndefined();
  expect(show.recall(JSON.stringify({ variant: "UseTool", tool_name: "cadrega_canvas__canvas_board_put", tool_input: args }))).toBeUndefined();
});

it("serves every page in the person's theme, and stills it on their surface", async () => {
  const { root, store, show, jobs } = await setup(200);
  const run = (input: unknown) =>
    runCanvasTool(store, "show_widget", input, undefined, new AbortController().signal, "chat-1", show) as Promise<any>;
  const first = (await run({ title: "T", html: "<p>x</p>" })).visual;
  expect(jobs[0]!.surfaces).toEqual({ dark: "#141414", light: "#f9f9f9" });
  // Settings › Appearance saved with Nord: pages and stills take it.
  setVisualAppearance({ themes: { dark: { surface: "#2e3440", ink: "#eceff4", accent: "#88c0d0" } } });
  const res = response();
  await show.serveWidget(`${first.sha256}.html`, res as any, true);
  expect(res.body()).toContain(`<head>${VISUAL_BOOTSTRAP}<style id="cadrega-theme">`);
  expect(res.body()).toContain("--color-text-primary:light-dark(#212121, #eceff4)");
  // The same page shown again is stilled again, in the new theme.
  const again = (await run({ title: "T", html: "<p>x</p>" })).visual;
  expect(jobs).toHaveLength(2);
  expect(jobs[1]!.surfaces).toEqual({ dark: "#2e3440", light: "#f9f9f9" });
  expect(again.posters.dark).not.toBe(first.posters.dark);
  expect(again.posters.dark).toMatch(/^[a-f0-9]{20}-[a-f0-9]{8}\.1008x200\.dark\.jpg$/);
  // A board in the canvas gets the theme, not the chat's script.
  const { visual } = (await runCanvasTool(store, "canvas_show", { html: "<p>b</p>" }, undefined, new AbortController().signal, "chat-1", show)) as any;
  const board = response();
  await store.serveAsset(visual.artifactId, visual.board, board as any, undefined, false);
  expect(board.body()).toContain('<style id="cadrega-theme">');
  expect(board.body()).not.toContain("data-cadrega");
  void root;
});

it("lays new pages out as wide as the chat's text, and keeps a page's own width", async () => {
  const { store, show, jobs } = await setup(200);
  const run = (input: unknown) =>
    runCanvasTool(store, "show_widget", input, undefined, new AbortController().signal, "chat-1", show) as Promise<any>;
  show.setWidth(748);
  const narrow = (await run({ title: "N", html: "<p>n</p>" })).visual;
  expect(narrow.width).toBe(748);
  expect(jobs[0]!.width).toBe(748);
  expect(narrow.posters.dark).toMatch(/\.748x200\.dark\.jpg$/);
  // Out of range: held to what a page can be laid out at.
  show.setWidth(40);
  expect((await run({ title: "S", html: "<p>s</p>" })).visual.width).toBe(320);
  // Into the canvas at the width it was shown at.
  show.setWidth(1008);
  const { artifactId, boards } = await show.toCanvas("chat-1", [{ sha256: narrow.sha256 }], (tool, input) =>
    runCanvasTool(store, tool, input, undefined, new AbortController().signal, "chat-1", show),
  );
  expect((await store.get(artifactId))!.config.boards[boards[0]!.board]).toMatchObject({ w: 748, h: 200 });
});
