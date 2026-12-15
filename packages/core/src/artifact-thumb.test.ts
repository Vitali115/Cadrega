import { afterEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ArtifactReference, ArtifactThumb } from "@cadrega/contracts";
import { Engine } from "./engine";
import { CanvasStore } from "./canvas";
import { CanvasPreviews, previewName } from "./canvas-previews";
import { CanvasShow, visualTheme } from "./canvas-show";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import type { Adapter } from "../../providers/src/types";

/** Artefatti v3: a picture for a reference (`artifacts.thumb`). */
const MEDIA = "0b7c2f3e-1d4a-4c5b-8e6f-7a8b9c0d1e2f";
const VIDEO = "1b7c2f3e-1d4a-4c5b-8e6f-7a8b9c0d1e2f";
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
async function setup(options: { render?: boolean; fail?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-artifact-thumb-"));
  const db = new Database(join(root, "test.sqlite"));
  const storage = new Proxy({}, {
    get: (_, method: keyof Database) => async (...args: any[]) => (db[method] as any).apply(db, args),
  }) as AsyncPersistence;
  const canvas = new CanvasStore(join(root, "artifacts"));
  let renders = 0;
  const previews = new CanvasPreviews(
    canvas,
    options.render === false
      ? undefined
      : async () => {
          renders++;
          if (options.fail) throw new Error("the desktop could not render it");
          return Buffer.from("jpg");
        },
    () => "http://127.0.0.1",
    () => {},
  );
  const show = new CanvasShow(canvas, undefined, () => "http://127.0.0.1", join(root, "widgets"));
  const stills: unknown[] = [];
  let releaseStill = () => {};
  const resolved: string[] = [];
  const adapter: Adapter = async () => {};
  const engine = new Engine(storage, { codex: adapter }, {
    defaultCwd: root,
    maxRuns: 2,
    canvas,
    canvasPreviews: previews,
    history: () => ({ instruction: "", env: {}, revoke() {} }),
    widgetSource: (sha256) => show.widgetSource(sha256),
    widgetStillFile: (input) => show.existingStill(input),
    widgetStill: async (input) => {
      stills.push(input);
      await new Promise<void>((go) => (releaseStill = go));
      return { posters: {} };
    },
    attachments: async (ids) => {
      resolved.push(...ids);
      return ids.map((id) => {
        if (id === MEDIA) return { id, name: "foto.png", size: 3, type: "image/png", path: join(root, "attachments", id, "content", "foto.png") };
        if (id === VIDEO) return { id, name: "clip.mp4", size: 3, type: "video/mp4", path: join(root, "attachments", id, "content", "clip.mp4") };
        throw new Error("Attachment not found");
      });
    },
  });
  await engine.init();
  cleanup.push(async () => {
    releaseStill();
    await engine.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  const thumb = (ref: ArtifactReference) => engine.request({ method: "artifacts.thumb", ref }) as Promise<ArtifactThumb>;
  return { engine, canvas, previews, show, root, thumb, stills, resolved, renders: () => renders, releaseStill: () => releaseStill() };
}
const html = (text: string) => Buffer.from(`<h1>${text}</h1>`);
const exists = (path: string) => stat(path).then(() => true, () => false);

it("a page is a sheet of its shape, with no picture", async () => {
  const s = await setup();
  expect(await s.thumb({ kind: "page", id: "pg_1", title: "Brief" })).toEqual({ kind: "page", w: 760, h: 1013 });
});

it("a board takes its own shape at once, asks for its preview without making it, and names it once it exists", async () => {
  const s = await setup();
  const made = await s.canvas.create({ title: "Home" });
  await s.canvas.putAsset(made.id, "Artboard-1.dc.html", html("uno"));
  const ref: ArtifactReference = { kind: "canvas", id: made.id, title: "Home", pageId: "page-1", boardId: "Artboard-1.dc.html" };
  const first = await s.thumb(ref);
  expect(first).toEqual({ kind: "canvas", w: 800, h: 600, pending: true });
  // Nothing was rendered nor written by the command itself.
  expect(s.renders()).toBe(0);
  expect(await exists(join(made.path, "previews"))).toBe(false);
  await s.previews.settled();
  expect(s.renders()).toBe(1);
  const second = await s.thumb(ref);
  expect(second).toMatchObject({ kind: "canvas", w: 800, h: 600 });
  expect(second.pending).toBeUndefined();
  expect(second.url).toMatch(new RegExp(`^/canvas/${made.id}/previews/[a-f0-9]{16}\\.[a-z0-9]+\\.800x600\\.v1\\.jpg$`));
  expect(second.path).toBe(join(made.path, "previews", decodeURIComponent(second.url!.split("/").at(-1)!)));
  expect(await exists(second.path!)).toBe(true);
  expect(second).not.toHaveProperty("stack");
});

it("a whole canvas is its first cover board with a stack of up to three", async () => {
  const s = await setup();
  const made = await s.canvas.create({
    title: "Mazzo",
    config: {
      v: 3,
      title: "Mazzo",
      pages: [{ id: "p1", name: "Uno" }],
      boards: Object.fromEntries(["A", "B", "C", "D"].map((id, i) => [`${id}.dc.html`, { x: i * 900, y: 0, w: 400 + i * 10, h: 300, page: "p1" }])),
      order: ["A.dc.html", "B.dc.html", "C.dc.html", "D.dc.html"],
    },
  });
  for (const id of ["A", "B", "C", "D"]) await s.canvas.putAsset(made.id, `${id}.dc.html`, html(id));
  const deck = await s.thumb({ kind: "canvas", id: made.id, title: "Mazzo", pages: 1, boards: 4 });
  expect(deck).toMatchObject({ kind: "canvas", w: 400, h: 300, pending: true });
  expect(deck.stack).toEqual([{ w: 400, h: 300 }, { w: 410, h: 300 }, { w: 420, h: 300 }]);
  expect(s.renders()).toBe(0);
  await s.previews.settled();
  const ready = await s.thumb({ kind: "canvas", id: made.id, title: "Mazzo" });
  expect(ready.pending).toBeUndefined();
  expect(ready.stack).toHaveLength(3);
  for (const card of ready.stack!) expect(await exists(card.path!)).toBe(true);
  expect(ready.url).toBe(ready.stack![0]!.url);
});

it("a blank board, an unknown canvas or board, and a core that renders nothing answer with the shape alone", async () => {
  const s = await setup({ render: false });
  const made = await s.canvas.create({ title: "Vuoto" });
  // The blank artboard has no source: its shape, no picture, nothing asked.
  expect(await s.thumb({ kind: "canvas", id: made.id, title: "Vuoto", pageId: "page-1", boardId: "Artboard-1.dc.html" })).toEqual({ kind: "canvas", w: 800, h: 600 });
  expect(await s.thumb({ kind: "canvas", id: made.id, title: "Vuoto", boardId: "Nope.dc.html" })).toEqual({ kind: "canvas", w: 800, h: 600 });
  expect(await s.thumb({ kind: "canvas", id: "7c9e6679-7425-40de-944b-e07fc1f90ae7", title: "Via" })).toEqual({ kind: "canvas", w: 800, h: 600 });
  // With a source but no desktop to render: no promise of a picture.
  await s.canvas.putAsset(made.id, "Artboard-1.dc.html", html("x"));
  expect(await s.thumb({ kind: "canvas", id: made.id, title: "Vuoto", boardId: "Artboard-1.dc.html" })).toEqual({ kind: "canvas", w: 800, h: 600 });
});

it("a widget is its still when one exists, else its width and a ratio, its still asked for once", async () => {
  const s = await setup();
  const sha = "c".repeat(64);
  const widget: ArtifactReference = { kind: "widget", conversationId: "chat-1", itemId: "item-1", title: "Grafico", sha256: sha, width: 640 };
  // No page file: the shape alone, nothing asked.
  expect(await s.thumb(widget)).toEqual({ kind: "widget", w: 640, h: 400 });
  expect(s.stills).toEqual([]);
  // Its page kept, no still yet: asked once, however many times the thumb is.
  await mkdir(join(s.root, "widgets"), { recursive: true });
  await writeFile(join(s.root, "widgets", `${sha}.html`), "<h1>x</h1>");
  expect(await s.thumb(widget)).toEqual({ kind: "widget", w: 640, h: 400, pending: true });
  expect(await s.thumb(widget)).toEqual({ kind: "widget", w: 640, h: 400, pending: true });
  expect(s.stills).toEqual([{ sha256: sha, width: 640 }]);
  // It came back with no still (no desktop here): not promised again, the shape alone.
  s.releaseStill();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(await s.thumb(widget)).toEqual({ kind: "widget", w: 640, h: 400 });
  expect(s.stills).toHaveLength(1);
  // Its stills on disk (the theme's, both modes, and an older width): the theme's dark one at its width.
  const key = visualTheme().key;
  const posters = join(s.root, "widgets", "posters");
  await mkdir(posters, { recursive: true });
  for (const name of [`${sha.slice(0, 20)}-${key}.640x420.light.jpg`, `${sha.slice(0, 20)}-${key}.640x420.dark.jpg`, `${sha.slice(0, 20)}.500x300.dark.jpg`, `${"d".repeat(20)}-${key}.640x999.dark.jpg`])
    await writeFile(join(posters, name), "jpg");
  const still = await s.thumb(widget);
  expect(still).toEqual({
    kind: "widget",
    w: 640,
    h: 420,
    url: `/widgets/posters/${sha.slice(0, 20)}-${key}.640x420.dark.jpg`,
    path: join(posters, `${sha.slice(0, 20)}-${key}.640x420.dark.jpg`),
  });
  // Without a width it reads the still's own; a malformed hash is never looked up (the schema refuses it first).
  expect((await s.thumb({ ...widget, width: undefined })).h).toBe(420);
});

it("never lists a linked preview folder, prunes its target or follows a linked artifact", async () => {
  const { root, canvas, previews, show } = await setup({ render: false });
  const a = await canvas.create({ title: "Test" });
  const board = "Artboard-1.dc.html";
  await canvas.putAsset(a.id, board, html("ok"));
  const file = previewName(board, (await canvas.assets(a.id))[board]!, 800, 600);
  const old = previewName(board, { updatedAt: 123 }, 800, 600);
  const outside = join(root, "outside");
  await mkdir(outside);
  for (const name of [file, old]) await writeFile(join(outside, name), "private");
  const folder = join(a.path, "previews");
  await symlink(outside, folder, "dir");
  expect((await canvas.list())[0]!.cover[0]!.preview).toBeUndefined();
  expect((await previews.list(a.id, [board]))[board]).toBeNull();
  expect(await exists(join(outside, old))).toBe(true);
  await rm(folder);
  await mkdir(folder);
  await symlink(join(outside, file), join(folder, file));
  expect((await canvas.list())[0]!.cover[0]!.preview).toBeUndefined();
  await rename(a.path, join(outside, a.id));
  await symlink(join(outside, a.id), a.path, "dir");
  expect(await canvas.list()).toEqual([]);
  expect(await canvas.get(a.id)).toBeNull();
  expect(await canvas.folder(a.id)).toBeNull();
  expect(await show.existingStill({ sha256: "a".repeat(64), artifactId: "../outside" })).toBeUndefined();
});

it("does not read or stage a board through a linked sources directory", async () => {
  const { root, canvas } = await setup({ render: false });
  const a = await canvas.create({ title: "Test" });
  const board = "Artboard-1.dc.html";
  await canvas.putAsset(a.id, board, html("ok"));
  const outside = join(root, "outside");
  const sources = join(a.path, "sources");
  await rename(sources, outside);
  await symlink(outside, sources, "dir");
  expect(await canvas.assets(a.id)).toEqual({});
  await expect(canvas.readAsset(a.id, board)).rejects.toThrow(/not found/);
  await expect(canvas.putAsset(a.id, board, html("changed"))).rejects.toThrow(/Invalid canvas folder/);
});

it("checks widget and board posters again after a cached name becomes a link", async () => {
  const { root, canvas, show } = await setup();
  const a = await canvas.create({ title: "Test" });
  const sha256 = "a".repeat(64);
  const name = `${sha256.slice(0, 20)}-${visualTheme().key}.700x350.dark.jpg`;
  const outside = join(root, "outside");
  await mkdir(outside);
  await writeFile(join(outside, name), "private");
  for (const artifactId of [undefined, a.id]) {
    const folder = join(artifactId ? a.path : join(root, "widgets"), "posters");
    const file = join(folder, name);
    await mkdir(folder, { recursive: true });
    await writeFile(file, "poster");
    expect((await show.existingStill({ sha256, artifactId }))?.path).toBe(file);
    await rm(file);
    await symlink(join(outside, name), file);
    expect(await show.existingStill({ sha256, artifactId })).toBeUndefined();
    await rm(folder, { recursive: true });
    await symlink(outside, folder, "dir");
    expect(await show.existingStill({ sha256, artifactId })).toBeUndefined();
  }
});

it("a widget shown as a board reads its still from the canvas's posters", async () => {
  const s = await setup();
  const made = await s.canvas.create({ title: "Visivi" });
  const sha = "e".repeat(64);
  const key = visualTheme().key;
  await mkdir(join(made.path, "posters"), { recursive: true });
  await writeFile(join(made.path, "posters", `${sha.slice(0, 20)}-${key}.700x350.dark.jpg`), "jpg");
  const thumb = await s.thumb({ kind: "widget", conversationId: "c", itemId: "i", title: "Tavola", sha256: sha, visualKind: "board", artifactId: made.id, board: "chart.dc.html", width: 700 });
  expect(thumb).toEqual({ kind: "widget", w: 700, h: 350, url: `/canvas/${made.id}/posters/${sha.slice(0, 20)}-${key}.700x350.dark.jpg`, path: join(made.path, "posters", `${sha.slice(0, 20)}-${key}.700x350.dark.jpg`) });
});

it("a media is its attachment's own road when it is an image, a square when its size is not known; nothing is read", async () => {
  const s = await setup();
  const image = await s.thumb({ kind: "media", id: MEDIA, name: "foto.png", mimeType: "image/png" });
  expect(image).toEqual({ kind: "media", w: 512, h: 512, image: true, url: `/attachments/${MEDIA}`, path: join(s.root, "attachments", MEDIA, "content", "foto.png") });
  // A video: its shape, no picture (its own road is not a picture).
  expect(await s.thumb({ kind: "media", id: VIDEO, name: "clip.mp4" })).toEqual({ kind: "media", w: 512, h: 512 });
  // Gone, or an id of no attachment form: the shape alone, the second never looked up.
  expect(await s.thumb({ kind: "media", id: "9b7c2f3e-1d4a-4c5b-8e6f-7a8b9c0d1e2f", name: "via.png" })).toEqual({ kind: "media", w: 512, h: 512 });
  expect(await s.thumb({ kind: "media", id: "../../etc/passwd", name: "strana" })).toEqual({ kind: "media", w: 512, h: 512 });
  expect(s.resolved).not.toContain("../../etc/passwd");
  // The command read, copied or made nothing: no attachment folder, no widget folder, no still.
  expect(await exists(join(s.root, "attachments"))).toBe(false);
  expect(await exists(join(s.root, "widgets"))).toBe(false);
  expect(s.stills).toEqual([]);
});

it("a widget's width is what a still is made at: a whole number of points, 1 to 4096", async () => {
  const s = await setup();
  const sha = "f".repeat(64);
  await mkdir(join(s.root, "widgets"), { recursive: true });
  await writeFile(join(s.root, "widgets", `${sha}.html`), "<h1>x</h1>");
  const widget: ArtifactReference = { kind: "widget", conversationId: "c", itemId: "i", title: "Stretto", sha256: sha, width: 0.4 };
  // Under a point: one point, never a still 0 wide.
  expect(await s.thumb(widget)).toEqual({ kind: "widget", w: 1, h: 1, pending: true });
  expect(s.stills).toEqual([{ sha256: sha, width: 1 }]);
  // Wider than a still is made at: refused by the reference's own bound, nothing asked.
  for (const width of [4097, 1e6]) await expect(s.thumb({ ...widget, width })).rejects.toThrow();
  expect(s.stills).toHaveLength(1);
  // At the bound, a still 4096 points wide is asked for.
  s.releaseStill();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(await s.thumb({ ...widget, itemId: "j", width: 4096 })).toMatchObject({ w: 4096, pending: true });
  expect(s.stills.at(-1)).toEqual({ sha256: sha, width: 4096 });
});

it("a board whose preview failed is not promised again", async () => {
  const s = await setup({ fail: true });
  const made = await s.canvas.create({ title: "Rotto" });
  await s.canvas.putAsset(made.id, "Artboard-1.dc.html", html("x"));
  const ref: ArtifactReference = { kind: "canvas", id: made.id, title: "Rotto", boardId: "Artboard-1.dc.html" };
  // Queued: promised.
  expect(await s.thumb(ref)).toEqual({ kind: "canvas", w: 800, h: 600, pending: true });
  await s.previews.settled();
  expect(s.renders()).toBe(1);
  // It failed: not queued again for that version, so no promise, and nothing rendered again.
  expect(await s.thumb(ref)).toEqual({ kind: "canvas", w: 800, h: 600 });
  expect(await s.thumb({ kind: "canvas", id: made.id, title: "Rotto" })).toEqual({ kind: "canvas", w: 800, h: 600, stack: [{ w: 800, h: 600 }] });
  await s.previews.settled();
  expect(s.renders()).toBe(1);
});

it("a widget's still follows the mode the caller paints in", async () => {
  const s = await setup();
  const sha = "a".repeat(64);
  const key = visualTheme().key;
  const posters = join(s.root, "widgets", "posters");
  await mkdir(posters, { recursive: true });
  for (const mode of ["dark", "light"]) await writeFile(join(posters, `${sha.slice(0, 20)}-${key}.640x420.${mode}.jpg`), "jpg");
  const ref: ArtifactReference = { kind: "widget", conversationId: "c", itemId: "i", title: "Due modi", sha256: sha, width: 640 };
  const ask = (appearance?: "dark" | "light") => s.engine.request({ method: "artifacts.thumb", ref, ...(appearance ? { appearance } : {}) }) as Promise<ArtifactThumb>;
  expect((await ask("light")).url).toBe(`/widgets/posters/${sha.slice(0, 20)}-${key}.640x420.light.jpg`);
  expect((await ask("dark")).url).toBe(`/widgets/posters/${sha.slice(0, 20)}-${key}.640x420.dark.jpg`);
  // Not said: the dark one, as before.
  expect((await ask()).url).toBe(`/widgets/posters/${sha.slice(0, 20)}-${key}.640x420.dark.jpg`);
  await expect(s.engine.request({ method: "artifacts.thumb", ref, appearance: "sepia" })).rejects.toThrow();
});

it("a widget's still that came back with none is asked for again after a while", async () => {
  const s = await setup();
  const sha = "9".repeat(64);
  await mkdir(join(s.root, "widgets"), { recursive: true });
  await writeFile(join(s.root, "widgets", `${sha}.html`), "<h1>x</h1>");
  const widget: ArtifactReference = { kind: "widget", conversationId: "c", itemId: "i", title: "Tardi", sha256: sha, width: 500 };
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  try {
    expect((await s.thumb(widget)).pending).toBe(true);
    s.releaseStill();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // None came: not promised for a while…
    clock.mockReturnValue(start + 60_000);
    expect((await s.thumb(widget)).pending).toBeUndefined();
    expect(s.stills).toHaveLength(1);
    // …then asked for again.
    clock.mockReturnValue(start + 11 * 60_000);
    expect((await s.thumb(widget)).pending).toBe(true);
    expect(s.stills).toHaveLength(2);
  } finally {
    clock.mockRestore();
  }
});

it("a canvas's thumb reads the canvas once, and many thumbs at once go a few at a time", async () => {
  const s = await setup();
  const made = await s.canvas.create({
    title: "Letture",
    config: {
      v: 3,
      title: "Letture",
      pages: [{ id: "p1", name: "Uno" }],
      boards: Object.fromEntries(["A", "B", "C"].map((id, i) => [`${id}.dc.html`, { x: i * 900, y: 0, w: 400, h: 300, page: "p1" }])),
      order: ["A.dc.html", "B.dc.html", "C.dc.html"],
    },
  });
  for (const id of ["A", "B", "C"]) await s.canvas.putAsset(made.id, `${id}.dc.html`, html(id));
  const reads = vi.spyOn(s.canvas as unknown as { read(id: string): Promise<unknown> }, "read");
  await s.thumb({ kind: "canvas", id: made.id, title: "Letture" });
  expect(reads).toHaveBeenCalledTimes(1);
  reads.mockRestore();
  // Twelve tiles ask together: never more than four at work.
  const get = s.canvas.get.bind(s.canvas);
  let active = 0,
    most = 0;
  const slow = vi.spyOn(s.canvas, "get").mockImplementation(async (id: string) => {
    active++;
    most = Math.max(most, active);
    await new Promise((resolve) => setTimeout(resolve, 15));
    active--;
    return get(id);
  });
  const answers = await Promise.all(Array.from({ length: 12 }, () => s.thumb({ kind: "canvas", id: made.id, title: "Letture" })));
  slow.mockRestore();
  expect(answers.every((a) => a.w === 400 && a.stack?.length === 3)).toBe(true);
  expect(most).toBeLessThanOrEqual(4);
  expect(most).toBeGreaterThan(1);
});

it("says a media is an image only when it has a picture", async () => {
  const s = await setup();
  expect(await s.thumb({ kind: "media", id: MEDIA, name: "foto" })).toMatchObject({ image: true, url: `/attachments/${MEDIA}` });
  // A video named without a type: no picture, and not an image.
  const video = await s.thumb({ kind: "media", id: VIDEO, name: "clip" });
  expect(video).not.toHaveProperty("image");
  expect(video).not.toHaveProperty("url");
});
