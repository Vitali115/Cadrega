import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { defaultImagineSettings, type ImaginePush } from "@cadrega/contracts";
import { AttachmentStore, mp4Info } from "../attachments";
import { ImagineService } from "./service";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
async function temp() {
  const d = await mkdtemp(join(tmpdir(), "cadrega-imagine-"));
  dirs.push(d);
  return d;
}
function box(type: string, ...body: Buffer[]) {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(8 + body.reduce((n, b) => n + b.length, 0));
  return Buffer.concat([size, Buffer.from(type, "latin1"), ...body]);
}
/** ftyp + moov(mvhd 6 s at 1000/s, trak(tkhd 480×720)). */
function mp4() {
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12);
  mvhd.writeUInt32BE(6000, 16);
  const tkhd = Buffer.alloc(84);
  tkhd.writeUInt32BE(480 * 65536, 76);
  tkhd.writeUInt32BE(720 * 65536, 80);
  return Buffer.concat([box("ftyp", Buffer.from("isom")), box("moov", box("mvhd", mvhd), box("trak", box("tkhd", tkhd))), box("mdat", Buffer.alloc(64, 7))]);
}
function response() {
  const sink = new PassThrough() as PassThrough & { status?: number; headers?: Record<string, unknown> };
  const chunks: Buffer[] = [];
  sink.on("data", (c: Buffer) => chunks.push(c));
  Object.assign(sink, { writeHead(status: number, headers: Record<string, unknown>) { sink.status = status; sink.headers = headers; return sink; } });
  return { res: sink as unknown as ServerResponse, sink, body: () => Buffer.concat(chunks) };
}

describe("generated videos in the attachment store", () => {
  it("reads an MP4's size and length", () => {
    expect(mp4Info(mp4())).toEqual({ size: { width: 480, height: 720 }, duration: 6 });
    expect(mp4Info(Buffer.from("not a video at all"))).toBeNull();
  });
  it("keeps the video and serves the part a video element asks for", async () => {
    const store = new AttachmentStore(await temp());
    const data = mp4();
    const kept = await store.video(data, "clip")!;
    expect(kept).toMatchObject({ name: "clip.mp4", type: "video/mp4", size: data.length, width: 480, height: 720, duration: 6 });
    const whole = response();
    await store.serve(kept.id, whole.res);
    expect(whole.sink.status).toBe(200);
    expect(whole.sink.headers?.["Content-Type"]).toBe("video/mp4");
    const part = response();
    await store.serve(kept.id, part.res, "bytes=4-11");
    expect(part.sink.status).toBe(206);
    expect(part.sink.headers?.["Content-Range"]).toBe(`bytes 4-11/${data.length}`);
    expect(part.body().toString("latin1")).toBe("ftypisom");
  });
});

describe("ImagineService", () => {
  it("makes the expected outputs, pushes each one, and keeps them across a restart", async () => {
    const dir = await temp();
    const attachments = new AttachmentStore(join(dir, "attachments"));
    const file = join(dir, "imagine", "generations.json");
    const service = new ImagineService({ file, attachments, fake: true });
    await service.load();
    const pushes: ImaginePush[] = [];
    service.listeners.add((p) => pushes.push(p));
    const started = service.generate({ prompt: "un gatto", settings: { ...defaultImagineSettings, speed: "speed", count: 2 }, sources: [] });
    expect(started).toMatchObject({ status: "running", expected: 2, model: "grok-imagine-image", outputs: [] });
    for (let i = 0; i < 200 && service.get(started.id).status === "running"; i++) await new Promise((r) => setTimeout(r, 50));
    const done = service.get(started.id);
    expect(done.status).toBe("done");
    expect(done.outputs).toHaveLength(2);
    expect(done.outputs[0]).toMatchObject({ type: "image/png", width: 512, height: 768 });
    expect(pushes.filter((p) => p.type === "imagine" && p.generation.outputs.length > 0).length).toBeGreaterThanOrEqual(2);
    // An edit names where it came from: the viewer's strip is built from it.
    const edit = service.generate({ prompt: "con un cappello", settings: { ...defaultImagineSettings, count: 1 }, sources: [done.outputs[0]!.id], parentId: done.id, parentOutputId: done.outputs[0]!.id });
    // From an image: one result, the edit model, whatever the count says (grok.com).
    expect(edit).toMatchObject({ parentId: done.id, expected: 1, model: "grok-imagine-image-quality" });
    await service.close();
    const saved = JSON.parse(await readFile(file, "utf8")) as { generations: { id: string; status: string }[] };
    expect(saved.generations.map((g) => g.id)).toContain(done.id);
    const again = new ImagineService({ file, attachments, fake: true });
    await again.load();
    expect(again.get(done.id).outputs).toHaveLength(2);
    // What was still running when Cadrega closed is not left spinning.
    expect(again.get(edit.id).status).not.toBe("running");
    expect(again.list().map((g) => g.id)[0]).toBe(edit.id);
  });
  it("makes Grok's Automatico count: 8 with Velocità, 4 with Qualità", async () => {
    const service = new ImagineService({ file: join(await temp(), "g.json"), attachments: new AttachmentStore(await temp()), fake: true });
    expect(service.generate({ prompt: "a", settings: { ...defaultImagineSettings, speed: "speed", count: "auto" }, sources: [] }).expected).toBe(8);
    expect(service.generate({ prompt: "a", settings: { ...defaultImagineSettings, speed: "quality", count: "auto" }, sources: [] }).expected).toBe(4);
    await service.close();
  });
  it("keeps likes and tags, and deletes selected images with the generations they empty", async () => {
    const dir = await temp();
    const file = join(dir, "g.json"), attachments = new AttachmentStore(join(dir, "a"));
    const service = new ImagineService({ file, attachments, fake: true });
    const g = service.generate({ prompt: "gatti", settings: { ...defaultImagineSettings, count: 2 }, sources: [] });
    for (let i = 0; i < 200 && service.get(g.id).status === "running"; i++) await new Promise((r) => setTimeout(r, 50));
    const [a, b] = service.get(g.id).outputs.map((o) => o.id) as [string, string];
    service.like([a], true);
    const tag = service.createTag("Caleido", [a, b]);
    service.assignTag(tag.id, [b], true);
    expect(service.library()).toMatchObject({ liked: [a], tags: [{ name: "Caleido", outputIds: [a] }] });
    service.deleteOutputs([a]);
    expect(service.get(g.id).outputs.map((o) => o.id)).toEqual([b]);
    expect(service.library()).toMatchObject({ liked: [], tags: [{ outputIds: [] }] });
    service.deleteOutputs([b]);
    expect(() => service.get(g.id)).toThrow();
    // Their files leave the disk with them.
    await attachments.drain();
    await new Promise((r) => setTimeout(r, 50));
    await expect(attachments.resolve([a])).rejects.toThrow();
    await expect(attachments.resolve([b])).rejects.toThrow();
    await service.close();
    const again = new ImagineService({ file, attachments, fake: true });
    await again.load();
    expect(again.library().tags.map((t) => t.name)).toEqual(["Caleido"]);
  });
  it("makes a thumbnail once, beside the image, and serves it", async () => {
    const dir = await temp();
    const attachments = new AttachmentStore(dir);
    const service = new ImagineService({ file: join(dir, "g.json"), attachments, fake: true });
    const g = service.generate({ prompt: "miniatura", settings: { ...defaultImagineSettings, count: 1 }, sources: [] });
    for (let i = 0; i < 200 && service.get(g.id).status === "running"; i++) await new Promise((r) => setTimeout(r, 50));
    const id = service.get(g.id).outputs[0]!.id;
    const first = await attachments.thumbnail(id);
    expect(first).toMatch(/thumb\.jpg$/);
    expect(await attachments.thumbnail(id)).toBe(first);
    const head = (await readFile(first!)).subarray(0, 3);
    expect([...head]).toEqual([0xff, 0xd8, 0xff]);
    const sent = response();
    await attachments.serveThumbnail(id, sent.res);
    expect(sent.sink.headers?.["Content-Type"]).toBe("image/jpeg");
    await service.close();
  });
  it("answers no thumbnail for a folder that is gone, without rejecting", async () => {
    const attachments = new AttachmentStore(await temp());
    await expect(attachments.thumbnail("00000000-0000-4000-8000-000000000000")).resolves.toBeNull();
  });
  it("does not bring back a generation deleted while it runs, nor keep its files", async () => {
    const dir = await temp();
    const attachments = new AttachmentStore(join(dir, "a"));
    const service = new ImagineService({ file: join(dir, "g.json"), attachments, fake: true });
    const pushes: ImaginePush[] = [];
    service.listeners.add((p) => pushes.push(p));
    const g = service.generate({ prompt: "via", settings: { ...defaultImagineSettings, speed: "speed", count: 2 }, sources: [] });
    service.delete(g.id);
    await new Promise((r) => setTimeout(r, 4500));
    await attachments.drain();
    const after = pushes.slice(pushes.findIndex((p) => p.type === "imagine" && p.deleted) + 1);
    expect(after.filter((p) => p.type === "imagine" && p.generation.id === g.id)).toEqual([]);
    expect(service.list().map((x) => x.id)).not.toContain(g.id);
    const { readdir } = await import("node:fs/promises");
    expect(await readdir(join(dir, "a")).catch(() => [])).toEqual([]);
    await service.close();
  });
  it("leaves what runs as running when Cadrega closes, for the next start to settle", async () => {
    const dir = await temp();
    const file = join(dir, "g.json"), attachments = new AttachmentStore(join(dir, "a"));
    const service = new ImagineService({ file, attachments, fake: true });
    const g = service.generate({ prompt: "chiusura", settings: { ...defaultImagineSettings, speed: "speed", count: 1 }, sources: [] });
    await service.close();
    const saved = JSON.parse(await readFile(file, "utf8")) as { generations: { id: string; status: string }[] };
    expect(saved.generations.find((x) => x.id === g.id)?.status).toBe("running");
    const again = new ImagineService({ file, attachments, fake: true });
    await again.load();
    expect(again.get(g.id).status).toBe("failed");
    await again.close();
  });
  it("sets an unreadable archive aside instead of overwriting it", async () => {
    const dir = await temp();
    const file = join(dir, "g.json");
    const { writeFile, readdir } = await import("node:fs/promises");
    await writeFile(file, "{ not json");
    const service = new ImagineService({ file, attachments: new AttachmentStore(join(dir, "a")), fake: true });
    await service.load();
    expect((await readdir(dir)).some((n) => n.startsWith("g.json.unreadable-"))).toBe(true);
    await service.close();
  });
  it("refuses an empty prompt with no image to start from", () => {
    const service = new ImagineService({ file: join(tmpdir(), "unused.json"), attachments: new AttachmentStore(tmpdir()), fake: true });
    expect(() => service.generate({ prompt: "  ", settings: defaultImagineSettings, sources: [] })).toThrow();
  });
});
