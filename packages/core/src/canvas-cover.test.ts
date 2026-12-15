import { afterEach, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CanvasStore } from "./canvas";
import { CanvasPreviews, previewName } from "./canvas-previews";
import { runCanvasTool } from "./canvas-mcp";

/** Artefatti v3: a canvas's cover, its creation time, its project and its chat in `canvas.list`. */
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function store() {
  const root = await mkdtemp(join(tmpdir(), "cadrega-canvas-cover-"));
  roots.push(root);
  return new CanvasStore(root);
}
const html = (text: string) => Buffer.from(`<h1>${text}</h1>`);

it("lists up to four boards, by page then board order, those with a source first; previews only from disk", async () => {
  const s = await store();
  const made = await s.create({
    title: "Copertina",
    project: "/progetti/demo",
    conversationId: "chat-1",
    config: {
      v: 3,
      title: "Copertina",
      pages: [
        { id: "p1", name: "Uno" },
        { id: "p2", name: "Due" },
      ],
      boards: {
        // Page order first: p1's boards before p2's, whatever the record's order.
        "Late.dc.html": { x: 0, y: 0, w: 300, h: 200, page: "p2", title: "Tardi" },
        "Blank.dc.html": { x: 0, y: 0, w: 800, h: 600, page: "p1", blank: true },
        "B.dc.html": { x: 0, y: 0, w: 400, h: 300, page: "p1", title: "B" },
        "A.dc.html": { x: 0, y: 0, w: 640, h: 480, page: "p1", title: "A" },
        "Nosource.dc.html": { x: 0, y: 0, w: 100, h: 100, page: "p1" },
        "C.dc.html": { x: 0, y: 0, w: 500, h: 500, page: "p2" },
        "D.dc.html": { x: 0, y: 0, w: 500, h: 500, page: "p2" },
      },
      order: ["Blank.dc.html", "A.dc.html", "B.dc.html", "Nosource.dc.html", "Late.dc.html", "C.dc.html", "D.dc.html"],
    },
  });
  for (const board of ["A.dc.html", "B.dc.html", "Late.dc.html", "C.dc.html", "D.dc.html"]) await s.putAsset(made.id, board, html(board));
  // No previews folder yet: boards without a preview, nothing made.
  let [summary] = await s.list();
  expect(summary).toMatchObject({ id: made.id, createdAt: made.createdAt, project: "/progetti/demo", conversationId: "chat-1" });
  expect(summary!.cover.map((b) => b.id)).toEqual(["A.dc.html", "B.dc.html", "Late.dc.html", "C.dc.html"]);
  expect(summary!.cover[0]).toEqual({ id: "A.dc.html", page: "p1", title: "A", w: 640, h: 480 });
  expect(await readdir(join(s.root, made.id)).then((names) => names.includes("previews"))).toBe(false);

  // A's current preview and an older one of B are on disk: both are named, nothing is rendered.
  const detail = (await s.get(made.id))!;
  const folder = join(s.root, made.id, "previews");
  await mkdir(folder, { recursive: true });
  const current = previewName("A.dc.html", detail.assets["A.dc.html"]!, 640, 480);
  const older = previewName("B.dc.html", { sha256: "f".repeat(64), updatedAt: 0 }, 400, 300);
  await writeFile(join(folder, current), "jpg");
  await writeFile(join(folder, older), "jpg");
  await writeFile(join(folder, "notes.txt"), "not a preview");
  [summary] = await s.list();
  expect(summary!.cover.map((b) => b.preview)).toEqual([current, older, undefined, undefined]);
  expect((await readdir(folder)).sort()).toEqual([current, older, "notes.txt"].sort());

  // An agent's list has no cover.
  const listed = (await runCanvasTool(s, "canvas_list", {})) as { artifacts: Record<string, unknown>[] };
  expect(listed.artifacts[0]).not.toHaveProperty("cover");
  expect(listed.artifacts[0]).toMatchObject({ createdAt: made.createdAt, project: "/progetti/demo" });
});

it("falls back to blank boards when fewer than four have a source, and reads older canvases as they are", async () => {
  const s = await store();
  const empty = await s.create({ title: "Vuoto" });
  const [summary] = await s.list();
  expect(summary!.cover).toEqual([{ id: "Artboard-1.dc.html", page: "page-1", title: "Artboard 1", w: 800, h: 600 }]);
  expect(summary).not.toHaveProperty("project");
  expect(summary).not.toHaveProperty("conversationId");
  // A canvas.json from before the new fields: read without migration, written back as it was.
  const file = join(s.root, empty.id, "canvas.json");
  const raw = JSON.parse(await readFile(file, "utf8"));
  expect(raw).not.toHaveProperty("project");
  const legacy = await s.create({ title: "Legacy" });
  const legacyFile = join(s.root, legacy.id, "canvas.json");
  const { project: _p, conversationId: _c, ...old } = JSON.parse(await readFile(legacyFile, "utf8"));
  await writeFile(legacyFile, JSON.stringify(old));
  expect((await s.list()).find((a) => a.id === legacy.id)).toMatchObject({ title: "Legacy", cover: [expect.objectContaining({ id: "Artboard-1.dc.html" })] });
});

it("listing never queues a render, while canvas.previews still does", async () => {
  const s = await store();
  const made = await s.create({ title: "Render" });
  await s.putAsset(made.id, "Artboard-1.dc.html", html("x"));
  let renders = 0;
  const previews = new CanvasPreviews(s, async () => (renders++, Buffer.from("jpg")), () => "http://127.0.0.1", () => {});
  await s.list();
  await previews.settled();
  expect(renders).toBe(0);
  await previews.list(made.id, undefined, true);
  await previews.settled();
  expect(renders).toBe(1);
  const [summary] = await s.list();
  expect(summary!.cover[0]!.preview).toMatch(/\.v1\.jpg$/);
});

it("keeps the project and the chat on a duplicate, and the agent's canvases take its chat and project", async () => {
  const s = await store();
  const made = await s.create({ title: "Sorgente", project: "/progetti/demo", conversationId: "chat-1" });
  const copy = await s.duplicate(made.id);
  expect(copy).toMatchObject({ project: "/progetti/demo", conversationId: "chat-1", origin: "duplicated" });
  const created = (await runCanvasTool(s, "canvas_create", { title: "Dall'agente" }, undefined, undefined, "chat-9", undefined, "/progetti/altro")) as { artifactId?: string; id?: string };
  const id = created.artifactId ?? created.id!;
  expect(await s.get(id)).toMatchObject({ project: "/progetti/altro", conversationId: "chat-9", origin: "agent" });
  // Without a chat or a project: neither.
  const bare = (await runCanvasTool(s, "canvas_create", { title: "Nessuno" })) as { artifactId?: string; id?: string };
  expect(await s.get(bare.artifactId ?? bare.id!)).not.toHaveProperty("project");
});
