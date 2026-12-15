import { afterEach, expect, it } from "vitest";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CanvasStore } from "./canvas";
import {
  CANVAS_TOOL_DEFINITIONS,
  runCanvasTool,
  serveCanvasMcp,
} from "./canvas-mcp";
import quota from "../../contracts/src/fixtures/quota-canvas.json";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
});
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "cadrega-canvas-mcp-"));
  const store = new CanvasStore(root);
  const server = await serveCanvasMcp(store);
  cleanup.push(async () => {
    await server.close();
    await rm(root, { recursive: true, force: true });
  });
  return { root, store, server };
}
const text = (result: any) => JSON.parse(result.content[0].text);

it("resolves relative file inputs against each concurrent run's workspace", async () => {
  const { root, store, server } = await setup();
  const originalCwd = process.cwd();
  await Promise.all(
    ["one", "two"].map(async (identity) => {
      const cwd = join(root, identity);
      await mkdir(join(cwd, "design"), { recursive: true });
      await writeFile(
        join(cwd, "design", "index.html"),
        `<h1>${identity}</h1>`,
      );
      const a = await store.create({
        config: { pages: [{ id: "main", name: identity }] },
      });
      const run = server.issue(undefined, cwd);
      const client = new Client({ name: identity, version: "1" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(run.access.url), {
          requestInit: {
            headers: { Authorization: `Bearer ${run.access.token}` },
          },
        }),
      );
      try {
        const published = await client.callTool({
          name: "canvas_publish",
          arguments: {
            artifactId: a.id,
            baseVersion: store.version(a),
            requestId: "publish",
            boards: [
              {
                id: "index.html",
                sourcePath: "design/index.html",
                rootDirectory: "design",
              },
            ],
          },
        });
        expect(published.isError).not.toBe(true);
        expect(text(published).boards[0].geometry).toMatchObject({
          page: "main",
          x: 0,
          y: 0,
        });
        expect(text(published)).not.toHaveProperty("results");
        expect(text(published).boards[0]).not.toHaveProperty("manifest");
        expect(
          (await store.readAsset(a.id, "index.html")).toString(),
        ).toContain(identity);
        const applied = await client.callTool({
          name: "canvas_apply",
          arguments: {
            artifactId: a.id,
            baseVersion: text(published).version,
            operations: [
              {
                tool: "canvas_board_put",
                arguments: { id: "copy.html", sourcePath: "design/index.html" },
              },
            ],
          },
        });
        expect(applied.isError).not.toBe(true);
        expect((await store.readAsset(a.id, "copy.html")).toString()).toBe(
          `<h1>${identity}</h1>`,
        );
        const packed = await client.callTool({
          name: "canvas_pack",
          arguments: {
            artifactId: a.id,
            id: "packed.html",
            sourcePath: "design/index.html",
            rootDirectory: "design",
            dryRun: true,
          },
        });
        expect(packed.isError).not.toBe(true);
        expect(text(packed).entry).toBe(
          await realpath(join(cwd, "design", "index.html")),
        );
      } finally {
        await client.close();
        run.revoke();
      }
    }),
  );
  expect(process.cwd()).toBe(originalCwd);
});

it("publishes flat tool schemas and validates every call through the real MCP SDK", async () => {
  const { store, server } = await setup();
  for (const tool of CANVAS_TOOL_DEFINITIONS) {
    expect(tool.inputSchema.type).toBe("object");
    expect(tool.inputSchema).not.toHaveProperty("anyOf");
  }
  const checkSchema = CANVAS_TOOL_DEFINITIONS.find(
    (t) => t.name === "canvas_check",
  )!.inputSchema;
  expect(checkSchema.required).toEqual(["artifactId", "boardIds"]);
  expect((checkSchema.properties as any).viewports.default).toHaveLength(2);
  expect((await fetch(server.url, { method: "POST" })).status).toBe(403);
  const run = server.issue(undefined, undefined, "chat-1");
  expect(
    (
      await fetch(server.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${run.access.token}`,
          Origin: "https://evil.example",
        },
      })
    ).status,
  ).toBe(403);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(run.access.url), {
      requestInit: { headers: { Authorization: `Bearer ${run.access.token}` } },
    }),
  );
  expect((await client.listTools()).tools.map((t) => t.name)).toContain(
    "canvas_board_put",
  );
  const created = text(
    await client.callTool({
      name: "canvas_create",
      arguments: { title: "Quota" },
    }),
  );
  expect(created.pages).toEqual([{ id: "page-1", name: "Page 1" }]);
  const board = text(
    await client.callTool({
      name: "canvas_board_put",
      arguments: {
        artifactId: created.artifactId,
        title: "Copertina",
        detail: true,
        html: "<!doctype html><h1>Quota</h1>",
        w: 1440,
        h: 900,
      },
    }),
  );
  expect(board.boardId).toBe("Copertina.dc.html");
  expect(board.board).toMatchObject({
    x: 880,
    y: 0,
    w: 1440,
    h: 900,
    is_interactive: true,
  });
  expect(board.board.source).toMatchObject({ kind: "html", bytes: 29 });
  const note = text(
    await client.callTool({
      name: "canvas_note_put",
      arguments: {
        artifactId: created.artifactId,
        x: 0,
        y: 950,
        text: "Decisione: B",
        detail: true,
        kind: "sticky",
        color: "blue",
        size: "l",
      },
    }),
  );
  expect(note.note).toMatchObject({
    page: "page-1",
    w: 240,
    color: "blue",
    size: "l",
  });
  const invalid = await client.callTool({
    name: "canvas_note_put",
    arguments: {
      artifactId: created.artifactId,
      x: 0,
      y: 0,
      text: "x",
      page: "ghost",
    },
  });
  expect(invalid.isError).toBe(true);
  expect((invalid as any).content[0].text).toMatch(/Unknown page/);
  const read = text(
    await client.callTool({
      name: "canvas_read",
      arguments: { artifactId: created.artifactId },
    }),
  );
  expect(read.order).toEqual(["Artboard-1.dc.html", "Copertina.dc.html"]);
  expect(read.boards["Copertina.dc.html"].source.path).toBe(
    (await store.get(created.artifactId))!.assets["Copertina.dc.html"]!.path,
  );
  expect(read.boards["Artboard-1.dc.html"].source).toBeNull();
  const ordered = text(
    await client.callTool({
      name: "canvas_order",
      arguments: {
        artifactId: created.artifactId,
        order: ["Copertina.dc.html"],
      },
    }),
  );
  expect(ordered.order).toEqual(["Copertina.dc.html", "Artboard-1.dc.html"]);
  await client.callTool({
    name: "canvas_remove",
    arguments: {
      artifactId: created.artifactId,
      kind: "board",
      id: "Artboard-1.dc.html",
    },
  });
  const after = await store.get(created.artifactId);
  expect(Object.keys(after!.config.boards)).toEqual(["Copertina.dc.html"]);
  const opened: unknown[] = [];
  store.listeners.add((push) => opened.push(push));
  await client.callTool({
    name: "canvas_open",
    arguments: { artifactId: created.artifactId, page: "page-1" },
  });
  expect(opened).toEqual([
    {
      type: "canvas",
      kind: "open",
      artifactId: created.artifactId,
      page: "page-1",
      // The canvas opens in the panel of the chat whose run asked.
      conversationId: "chat-1",
    },
  ]);
  await client.close();
  run.revoke();
  expect(
    (
      await fetch(server.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${run.access.token}` },
      })
    ).status,
  ).toBe(403);
  await server.close();
  expect(server.diagnostics()).toEqual({ tokens: 0, requests: 0 });
});
it("places images by their size, edits pages and keeps the whole Files export intact", async () => {
  const { root, store } = await setup();
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
    Buffer.from("IHDR"),
    Buffer.from([0, 0, 2, 0, 0, 0, 1, 0, 8, 6, 0, 0, 0]),
  ]);
  const source = join(root, "reference.png");
  await writeFile(source, png);
  const artifact = await store.create(
    { title: "Quota", config: quota },
    "agent",
  );
  const shot: any = await runCanvasTool(store, "canvas_board_put", {
    artifactId: artifact.id,
    title: "Riferimento",
    page: "sistema",
    sourcePath: source,
  });
  expect(shot.boardId).toBe("Riferimento.png");
  expect(shot.board).toMatchObject({
    w: 512,
    h: 256,
    page: "sistema",
    x: 1702 + 80,
    y: 300,
  });
  const moved: any = await runCanvasTool(store, "canvas_board_put", {
    artifactId: artifact.id,
    id: "Riferimento.png",
    x: 10,
    y: 20,
    position: "first",
  });
  expect(moved.order[0]).toBe("Riferimento.png");
  expect(moved.board).toMatchObject({ x: 10, y: 20, w: 512 });
  await expect(
    runCanvasTool(store, "canvas_board_put", {
      artifactId: artifact.id,
      id: "Riferimento.png",
      html: "<p>",
    }),
  ).rejects.toThrow(/image sources/);
  const page: any = await runCanvasTool(store, "canvas_page", {
    artifactId: artifact.id,
    action: "add",
    name: "Nuova pagina",
    index: 1,
  });
  expect(page.pages[1]).toEqual({ id: "nuova-pagina", name: "Nuova pagina" });
  expect(page.currentPage).toBe("nuova-pagina");
  await runCanvasTool(store, "canvas_page", {
    artifactId: artifact.id,
    action: "delete",
    id: "stampa",
  });
  const detail = await store.get(artifact.id);
  expect(detail!.config.pages.map((p) => p.id)).not.toContain("stampa");
  expect(
    Object.values(detail!.config.boards).some((b) => b.page === "stampa"),
  ).toBe(false);
  expect(detail!.config.order).not.toContain("Stampa-Poster.dc.html");
  expect(detail!.config.order[0]).toBe("Riferimento.png");
  expect(detail!.config.notes.leggi).toEqual(quota.notes.leggi);
  await expect(
    runCanvasTool(store, "canvas_page", {
      artifactId: artifact.id,
      action: "rename",
      id: "nope",
      name: "x",
    }),
  ).rejects.toThrow(/Unknown page/);
  const title: any = await runCanvasTool(store, "canvas_note_put", {
    artifactId: artifact.id,
    page: "panoramica",
    x: 0,
    y: -200,
    text: "Copertina",
    kind: "title",
  });
  expect(title.note).toMatchObject({
    kind: "title1",
    size: 72,
    bold: true,
    maxW: 1800,
  });
  const shape: any = await runCanvasTool(store, "canvas_shape_put", {
    artifactId: artifact.id,
    page: "panoramica",
    type: "arrow",
    x: 0,
    y: 0,
    w: 100,
    h: 50,
  });
  expect(shape.shape).toMatchObject({ type: "arrow", strokeWidth: 3 });
  const listed: any = await runCanvasTool(store, "canvas_list", {});
  expect(listed.artifacts[0]).toMatchObject({
    title: "Quota",
    origin: "agent",
  });
  const copy: any = await runCanvasTool(store, "canvas_duplicate", {
    artifactId: artifact.id,
    title: "Quota v2",
  });
  expect(copy.boards["Riferimento.png"].source.bytes).toBe(png.length);
  await runCanvasTool(store, "canvas_delete", { artifactId: copy.artifactId });
  expect((await store.list()).map((a) => a.id)).toEqual([artifact.id]);
});

it("publishes a batch in one revision, rejects stale edits and retries exactly once across restart", async () => {
  const { store, root } = await setup();
  const a = await store.create({ title: "Batch" });
  const pushes: unknown[] = [];
  store.listeners.add((p) => pushes.push(p));
  const input = {
    artifactId: a.id,
    baseVersion: "1:0",
    requestId: "publish-1",
    operations: [
      {
        tool: "canvas_page",
        arguments: { action: "add", id: "new", name: "New" },
      },
      {
        tool: "canvas_board_put",
        arguments: { id: "hello.html", page: "new", html: "<h1>Hello</h1>" },
      },
      {
        tool: "canvas_note_put",
        arguments: { id: "decision", page: "new", x: 900, y: 0, text: "Ready" },
      },
    ],
  };
  const result: any = await runCanvasTool(store, "canvas_apply", input);
  expect(result).toMatchObject({ revision: 2, version: "2:1" });
  expect(result.results[1]).toEqual({ boardId: "hello.html", ok: true });
  expect(pushes).toHaveLength(1);
  expect((await store.readAsset(a.id, "hello.html")).toString()).toBe(
    "<h1>Hello</h1>",
  );
  const restarted = new CanvasStore(root);
  expect(await runCanvasTool(restarted, "canvas_apply", input)).toEqual({
    ...result,
    replayed: true,
  });
  expect((await restarted.get(a.id))!.revision).toBe(2);
  await expect(
    runCanvasTool(store, "canvas_apply", { ...input, requestId: "stale" }),
  ).rejects.toThrow("VERSION_CONFLICT");
  await expect(
    runCanvasTool(store, "canvas_apply", {
      ...input,
      operations: [{ tool: "canvas_rename", arguments: { title: "Changed" } }],
    }),
  ).rejects.toThrow("IDEMPOTENCY_CONFLICT");
});
it("leaves metadata and sources unchanged when any batch operation fails", async () => {
  const { store } = await setup();
  const a = await store.create();
  await runCanvasTool(store, "canvas_board_put", {
    artifactId: a.id,
    id: "hello.html",
    html: "old",
  });
  const before = await store.get(a.id);
  const pushes: unknown[] = [];
  store.listeners.add((p) => pushes.push(p));
  await expect(
    runCanvasTool(store, "canvas_apply", {
      artifactId: a.id,
      operations: [
        {
          tool: "canvas_board_put",
          arguments: { id: "hello.html", html: "new" },
        },
        {
          tool: "canvas_note_put",
          arguments: { id: "bad", page: "missing", x: 0, y: 0, text: "Bad" },
        },
      ],
    }),
  ).rejects.toThrow(
    "Canvas operation 2 (canvas_note_put id=bad): Unknown page",
  );
  expect(await store.get(a.id)).toEqual(before);
  expect((await store.readAsset(a.id, "hello.html")).toString()).toBe("old");
  expect(pushes).toHaveLength(0);
  await expect(
    runCanvasTool(store, "canvas_apply", {
      artifactId: a.id,
      operations: [
        { tool: "canvas_rename", arguments: { title: "Should not publish" } },
        {
          tool: "canvas_note_put",
          arguments: { id: "wrong-ink", color: "yellow" },
        },
      ],
    }),
  ).rejects.toThrow("Canvas operation 2 (canvas_note_put id=wrong-ink)");
  expect(await store.get(a.id)).toEqual(before);
  expect(pushes).toHaveLength(0);
  // UI uploads keep config revisions compatible, but invalidate publication versions.
  await store.putAsset(a.id, "hello.html", Buffer.from("ui"));
  expect((await store.get(a.id))!.revision).toBe(before!.revision);
  await expect(
    runCanvasTool(store, "canvas_apply", {
      artifactId: a.id,
      baseVersion: store.version(before!),
      operations: [{ tool: "canvas_rename", arguments: { title: "stale" } }],
    }),
  ).rejects.toThrow("VERSION_CONFLICT");
});
