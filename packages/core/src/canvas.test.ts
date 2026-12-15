import { afterEach, expect, it } from "vitest";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CanvasStore, imageSize } from "./canvas";
import type { CanvasPush } from "@cadrega/contracts";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function store() {
  const root = await mkdtemp(join(tmpdir(), "cadrega-canvas-"));
  roots.push(root);
  const s = new CanvasStore(root);
  const pushes: CanvasPush[] = [];
  s.listeners.add((push) => pushes.push(push));
  return { store: s, pushes, root };
}
/** A 3×2 PNG: signature, IHDR with the size, nothing else is needed. */
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0, 0, 0, 13]),
  Buffer.from("IHDR"),
  Buffer.from([0, 0, 0, 3, 0, 0, 0, 2, 8, 6, 0, 0, 0]),
]);

it("keeps every artifact in its own folder with canvas.json and its assets", async () => {
  const { store: s, pushes, root } = await store();
  const created = await s.create({ title: "Prova" });
  expect(created.config.pages).toEqual([{ id: "page-1", name: "Page 1" }]);
  expect(created.path).toBe(join(root, created.id));
  expect(
    JSON.parse(await readFile(join(root, created.id, "canvas.json"), "utf8"))
      .config.title,
  ).toBe("Prova");
  await s.putAsset(created.id, "Cover.dc.html", Buffer.from("<h1>ciao</h1>"));
  const detail = await s.get(created.id);
  expect(detail?.assets["Cover.dc.html"]).toMatchObject({
    kind: "html",
    bytes: 13,
    path: expect.stringContaining(join(root, created.id, "sources")),
  });
  const saved = await s.save(created.id, {
    config: {
      ...created.config,
      title: "Prova 2",
      boards: {
        ...created.config.boards,
        "Cover.dc.html": { x: 900, y: 0, w: 400, h: 300, page: "page-1" },
      },
    },
  });
  expect(saved.revision).toBe(2);
  const list = await s.list();
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({ title: "Prova 2", boards: 2, revision: 2 });
  expect(pushes.map((p) => p.kind)).toEqual(["created", "updated", "updated"]);
});
it("duplicates with its sources and deletes the folder", async () => {
  const { store: s, root } = await store();
  const a = await s.create({ title: "A" });
  await s.putAsset(a.id, "shot.png", png);
  const b = await s.duplicate(a.id);
  expect(b.id).not.toBe(a.id);
  expect(b.config.title).toBe("A (copia)");
  expect(b.origin).toBe("duplicated");
  expect((await s.get(b.id))?.assets["shot.png"]?.bytes).toBe(png.length);
  await s.delete(a.id);
  expect(await s.get(a.id)).toBeNull();
  await expect(stat(join(root, a.id))).rejects.toThrow();
  expect((await s.list()).map((x) => x.id)).toEqual([b.id]);
});
it("validates ids, extensions, sizes and the config on every write", async () => {
  const { store: s } = await store();
  const a = await s.create();
  await expect(
    s.putAsset(a.id, "../escape.html", Buffer.from("x")),
  ).rejects.toThrow(/Invalid board ID/);
  await expect(s.putAsset(a.id, "noext", Buffer.from("x"))).rejects.toThrow(
    /needs an/,
  );
  await expect(
    s.putAsset(a.id, "big.png", Buffer.alloc(20 * 1024 * 1024 + 1)),
  ).rejects.toThrow(/20 MB/);
  await expect(
    s.save(a.id, {
      config: {
        ...a.config,
        boards: { "X.dc.html": { x: 0, y: 0, w: 1, h: 1, page: "ghost" } },
      },
    }),
  ).rejects.toThrow(/Unknown page/);
  await expect(s.get("not-a-uuid")).rejects.toThrow(/Invalid canvas ID/);
  await expect(
    s.mutate(a.id, (config) => {
      config.boards["X.dc.html"] = { x: 0, y: 0, w: 1, h: 1, page: "ghost" };
    }),
  ).rejects.toThrow(/Unknown page/);
  expect((await s.get(a.id))?.revision).toBe(1);
});
it("serializes agent and UI writes to the same artifact", async () => {
  const { store: s } = await store();
  const a = await s.create();
  await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      s.mutate(a.id, (config) => {
        config.notes[`n-${i}`] = {
          page: "page-1",
          x: i,
          y: 0,
          text: String(i),
        };
      }),
    ),
  );
  const detail = await s.get(a.id);
  expect(Object.keys(detail!.config.notes)).toHaveLength(12);
  expect(detail!.revision).toBe(13);
});
it("keeps camera saves outside the design version while rejecting stale UI documents", async () => {
  const { store: s, pushes, root } = await store();
  const a = await s.create();
  const ui = {
    pageId: "page-1",
    views: { "page-1": { x: 20, y: 30, z: 0.5 } },
  };
  await s.save(a.id, { config: a.config, ui, baseRevision: a.revision });
  const viewed = (await s.get(a.id))!;
  expect(s.version(viewed)).toBe(s.version(a));
  expect((await new CanvasStore(root).get(a.id))!.ui).toEqual(ui);
  const before = pushes.length;
  await s.save(a.id, { config: a.config, ui, baseRevision: a.revision });
  expect(pushes).toHaveLength(before);
  await s.transaction(
    a.id,
    { baseVersion: s.version(a), hash: "agent-edit" },
    async (draft) => {
      draft.config.title = "Agent edit after camera move";
    },
  );
  await expect(
    s.save(a.id, { config: a.config, ui, baseRevision: a.revision }),
  ).rejects.toThrow("changed elsewhere");
  expect((await s.get(a.id))!.config.title).toBe(
    "Agent edit after camera move",
  );
  expect((await s.get(a.id))!.revision).toBe(a.revision + 1);
});
it("reads image sizes from headers and imports files an agent produced elsewhere", async () => {
  const { store: s, root } = await store();
  expect(imageSize(png)).toEqual({ w: 3, h: 2 });
  expect(imageSize(Buffer.from("GIF89a\x10\x00\x08\x00", "binary"))).toEqual({
    w: 16,
    h: 8,
  });
  expect(imageSize(Buffer.from("nope"))).toBeNull();
  const a = await s.create();
  const source = join(root, "generated.png");
  await writeFile(source, png);
  const asset = await s.importAsset(a.id, "generated.png", source);
  expect(asset).toMatchObject({ kind: "image", bytes: png.length });
  await expect(
    s.importAsset(a.id, "x.png", join(root, "missing.png")),
  ).rejects.toThrow(/No file/);
});
