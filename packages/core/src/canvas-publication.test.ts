import { it, expect } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CanvasStore } from "./canvas";
import { runCanvasTool } from "./canvas-mcp";

it("prepares several sources before one atomic commit, preserves provenance and replays", async () => {
  const root = await mkdtemp(join(tmpdir(), "canvas-publish-"));
  try {
    const store = new CanvasStore(join(root, "data"));
    const a = await store.create({
      config: { pages: [{ id: "p", name: "Page" }] },
    });
    await writeFile(
      join(root, "good.html"),
      '<link rel="stylesheet" href="theme.css"><h1>Good</h1>',
    );
    await writeFile(join(root, "theme.css"), "h1{color:red}");
    await writeFile(join(root, "bad.html"), '<img src="missing.png">');
    const input = {
      artifactId: a.id,
      baseVersion: "1:0",
      requestId: "publish",
      boards: [
        { id: "a.html", sourcePath: join(root, "good.html") },
        { id: "b.html", sourcePath: join(root, "bad.html") },
      ],
    };
    const pushes: unknown[] = [];
    store.listeners.add((p) => pushes.push(p));
    const bad: any = await runCanvasTool(store, "canvas_publish", input);
    expect(bad).toMatchObject({
      ok: false,
      published: false,
      written: false,
      version: "1:0",
    });
    expect(store.version((await store.get(a.id))!)).toBe("1:0");
    expect((await store.get(a.id))!.config.boards).toEqual({});
    expect(pushes).toHaveLength(0);
    const valid = {
      ...input,
      boards: [input.boards[0], { id: "b.html", html: "<h1>Other</h1>" }],
    };
    const done: any = await runCanvasTool(store, "canvas_publish", valid);
    expect(done).toMatchObject({ published: true, version: "2:1" });
    expect(pushes).toHaveLength(1);
    expect(
      (await store.get(a.id))!.config.boards["a.html"]!.sourceInfo!.manifest,
    ).toHaveLength(2);
    expect(
      ((await runCanvasTool(store, "canvas_publish", valid)) as any).replayed,
    ).toBe(true);
    expect(pushes).toHaveLength(1);
    await expect(
      runCanvasTool(store, "canvas_publish", {
        ...valid,
        requestId: "invalid",
        baseVersion: done.version,
        boards: [
          { id: "a.html", html: "Changed" },
          { id: "b.html", html: "Changed", page: "missing" },
        ],
      }),
    ).rejects.toThrow();
    expect((await store.readAsset(a.id, "b.html")).toString()).toBe(
      "<h1>Other</h1>",
    );
    const variant: any = await runCanvasTool(store, "canvas_publish", {
      artifactId: a.id,
      baseVersion: done.version,
      boards: [
        {
          id: "blue.html",
          variantOf: "a.html",
          html: "<h1>Blue</h1>",
          owner: "reviewer",
        },
      ],
    });
    expect(variant.version).toBe("3:2");
    const current = (await store.get(a.id))!;
    expect(current.assets["blue.html"]!.sha256).not.toBe(
      current.assets["a.html"]!.sha256,
    );
    expect(
      current.config.coordination!.assignments["board:blue.html"]!.variantOf,
    ).toEqual({ kind: "board", id: "a.html" });
    expect(current.config.boards["blue.html"]!.sourceInfo).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("publishes a parent and dependent variants in either order, rejecting cycles atomically", async () => {
  const root = await mkdtemp(join(tmpdir(), "canvas-publish-family-"));
  try {
    const store = new CanvasStore(root);
    const a = await store.create({
      config: { pages: [{ id: "main", name: "Main" }] },
    });
    const input = {
      artifactId: a.id,
      baseVersion: store.version(a),
      requestId: "family",
      boards: [
        {
          id: "variant.html",
          variantOf: "parent.html",
          html: "<h1>Alternative</h1>",
        },
        { id: "parent.html", html: "<h1>Parent</h1>" },
      ],
    };
    const done: any = await runCanvasTool(store, "canvas_publish", input);
    expect(done).toMatchObject({ published: true, version: "2:1" });
    const current = (await store.get(a.id))!;
    expect(current.config.boards["variant.html"]!.x).toBeGreaterThan(
      current.config.boards["parent.html"]!.x,
    );
    expect(
      current.config.coordination!.assignments["board:variant.html"],
    ).toMatchObject({
      variantOf: { kind: "board", id: "parent.html" },
      basedOnVersion: done.version,
    });
    expect(
      ((await runCanvasTool(store, "canvas_publish", input)) as any).replayed,
    ).toBe(true);
    await expect(
      runCanvasTool(store, "canvas_publish", {
        artifactId: a.id,
        baseVersion: done.version,
        boards: [
          { id: "cycle-a.html", variantOf: "cycle-b.html", html: "a" },
          { id: "cycle-b.html", variantOf: "cycle-a.html", html: "b" },
        ],
      }),
    ).rejects.toThrow("variant cycle");
    expect(store.version((await store.get(a.id))!)).toBe(done.version);
    expect(
      (await store.get(a.id))!.config.boards["cycle-a.html"],
    ).toBeUndefined();
    await expect(
      runCanvasTool(store, "canvas_publish", {
        artifactId: a.id,
        baseVersion: done.version,
        boards: [{ id: "missing.html", sourcePath: join(root, "absent.html") }],
      }),
    ).rejects.toThrow("Board missing.html: could not prepare source");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
