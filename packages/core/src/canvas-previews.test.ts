import { afterEach, expect, it } from "vitest";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerResponse } from "node:http";
import type { CanvasPush } from "@cadrega/contracts";
import { CanvasStore } from "./canvas";
import {
  CanvasPreviews,
  previewName,
  type CanvasPreviewJob,
} from "./canvas-previews";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function setup(render = true) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-previews-"));
  roots.push(root);
  const store = new CanvasStore(root);
  const pushes: CanvasPush[] = [];
  store.listeners.add((push) => pushes.push(push));
  const jobs: CanvasPreviewJob[] = [];
  const previews = new CanvasPreviews(
    store,
    render
      ? async (job) => {
          jobs.push(job);
          return Buffer.from(`jpeg of ${job.url}`);
        }
      : undefined,
    () => "http://127.0.0.1:9",
    (push) => store.announce(push),
  );
  const created = await store.create({ title: "Prova" });
  await store.save(created.id, {
    config: {
      ...created.config,
      boards: {
        ...created.config.boards,
        "Cover.dc.html": { x: 0, y: 0, w: 800, h: 600, page: "page-1" },
      },
    },
  });
  await store.putAsset(created.id, "Cover.dc.html", Buffer.from("<h1>1</h1>"));
  const folder = join(root, created.id, "previews");
  return { store, previews, pushes, jobs, id: created.id, folder };
}

it("names a preview after the board, its source and its size", () => {
  const a = previewName("Cover.dc.html", { sha256: "a".repeat(64), updatedAt: 1 }, 800, 600);
  expect(a).toMatch(/^[a-f0-9]{16}\.a{20}\.800x600\.v1\.jpg$/);
  expect(previewName("Cover.dc.html", { sha256: "b".repeat(64), updatedAt: 1 }, 800, 600)).not.toBe(a);
  expect(previewName("Cover.dc.html", { sha256: "a".repeat(64), updatedAt: 1 }, 801, 600)).not.toBe(a);
  expect(previewName("Other.dc.html", { sha256: "a".repeat(64), updatedAt: 1 }, 800, 600).slice(0, 16)).not.toBe(a.slice(0, 16));
  // A legacy source without a hash is known by its mtime.
  expect(previewName("Cover.dc.html", { updatedAt: 1234 }, 800, 600)).toMatch(/\.t[0-9a-z]+\.800x600\.v1\.jpg$/);
});

it("makes a missing preview when asked, serves it and says so", async () => {
  const { previews, pushes, jobs, id, folder } = await setup();
  expect(await previews.list(id, ["Cover.dc.html"], true)).toEqual({ "Cover.dc.html": null });
  await previews.settled();
  expect(jobs).toHaveLength(1);
  expect(jobs[0]).toMatchObject({ kind: "html", width: 800, height: 600 });
  expect(jobs[0]!.url).toContain(`/canvas/${id}/assets/Cover.dc.html?key=`);
  expect(jobs[0]!.url).toMatch(/&hash=[a-f0-9]{64}$/);
  const [file] = await readdir(folder);
  expect(pushes.at(-1)).toEqual({ type: "canvas", kind: "preview", artifactId: id, board: "Cover.dc.html", file });
  expect(await previews.list(id, ["Cover.dc.html"])).toEqual({ "Cover.dc.html": { file, current: true } });
  await previews.settled();
  expect(jobs).toHaveLength(1);
  // Served as an immutable JPEG; anything else under previews/ is not found.
  const served = await serve(previews, id, file!);
  expect(served.status).toBe(200);
  expect(served.headers["Content-Type"]).toBe("image/jpeg");
  expect(served.headers["Cache-Control"]).toContain("immutable");
  expect((await serve(previews, id, "../canvas.json")).status).toBe(404);
});

it("keeps one preview per board however many times an agent rewrites it", async () => {
  const { store, previews, jobs, id, folder } = await setup();
  await previews.list(id, undefined, true);
  await previews.settled();
  for (let i = 2; i <= 5; i++) {
    await store.putAsset(id, "Cover.dc.html", Buffer.from(`<h1>${i}</h1>`));
    const listed = await previews.list(id, ["Cover.dc.html"]);
    // The last preview shows, marked out of date, until the new one lands.
    expect(listed["Cover.dc.html"]).toMatchObject({ current: false });
    await previews.settled();
    const files = (await readdir(folder)).filter((f) => f.endsWith(".jpg"));
    expect(files).toHaveLength(1);
  }
  expect(jobs).toHaveLength(5);
  const detail = await store.get(id);
  expect((await readdir(folder))[0]).toBe(
    previewName("Cover.dc.html", detail!.assets["Cover.dc.html"]!, 800, 600),
  );
});

it("renders a burst of edits once, at its latest version", async () => {
  const { store, previews, jobs, id } = await setup();
  for (let i = 0; i < 4; i++) {
    await store.putAsset(id, "Cover.dc.html", Buffer.from(`<p>${i}</p>`));
    await previews.list(id, ["Cover.dc.html"]);
  }
  await previews.settled();
  expect(jobs).toHaveLength(1);
  const detail = await store.get(id);
  expect(jobs[0]!.url).toContain(detail!.assets["Cover.dc.html"]!.sha256!);
});

it("drops the previews of boards that are gone", async () => {
  const { store, previews, id, folder } = await setup();
  await previews.list(id, undefined, true);
  await previews.settled();
  expect((await readdir(folder)).length).toBe(1);
  const a = (await store.get(id))!;
  const { "Cover.dc.html": _gone, ...boards } = a.config.boards;
  await store.save(id, { config: { ...a.config, boards } });
  await previews.list(id, undefined);
  expect(await readdir(folder)).toEqual([]);
});

it("asks nothing of a core without a desktop, and keeps no failures looping", async () => {
  const none = await setup(false);
  expect(await none.previews.list(none.id, undefined, true)).toMatchObject({ "Cover.dc.html": null });
  await none.previews.settled();
  const root = await mkdtemp(join(tmpdir(), "cadrega-previews-"));
  roots.push(root);
  const store = new CanvasStore(root);
  let calls = 0;
  const failing = new CanvasPreviews(store, async () => { calls++; throw new Error("no display"); }, () => "http://127.0.0.1:9", () => {});
  const created = await store.create({ title: "Prova" });
  await store.save(created.id, { config: { ...created.config, boards: { ...created.config.boards, "Cover.dc.html": { x: 0, y: 0, w: 10, h: 10, page: "page-1" } } } });
  await store.putAsset(created.id, "Cover.dc.html", Buffer.from("x"));
  await failing.list(created.id, undefined, true);
  await failing.settled();
  await failing.list(created.id, undefined, true);
  await failing.settled();
  expect(calls).toBe(1);
});

async function serve(previews: CanvasPreviews, id: string, file: string) {
  const out: { status?: number; headers: Record<string, unknown>; body: Buffer[] } = { headers: {}, body: [] };
  await new Promise<void>((resolve) => {
    const res = {
      writeHead(status: number, headers: Record<string, unknown>) {
        out.status = status;
        out.headers = headers;
        return res;
      },
      end() {
        resolve();
        return res;
      },
      write(chunk: Buffer) {
        out.body.push(chunk);
        return true;
      },
      on() { return res; },
      once() { return res; },
      emit() { return true; },
      removeListener() { return res; },
    } as unknown as ServerResponse;
    void previews.serve(id, file, res).then(() => { if (out.status !== 200) resolve(); else setTimeout(resolve, 50); });
  });
  return out;
}
