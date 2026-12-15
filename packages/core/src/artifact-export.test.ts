import { afterEach, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { crc32, inflateRawSync } from "node:zlib";
import { coreRoute } from "../../shared/src/core-routes";
import { requestActor } from "./request-actor";
import { CanvasStore } from "./canvas";
import { SpazioStore } from "./spazio";
import { attachmentDisposition, downloadName, sendDownload, zipBuffer } from "./zip";

/** Artefatti v3: a canvas as a zip, a page as Markdown (the export roads). */
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function folder() {
  const root = await mkdtemp(join(tmpdir(), "cadrega-artifact-export-"));
  roots.push(root);
  return root;
}

/** What an unzip reads: the central directory, each entry's bytes inflated and checked against its CRC. */
function unzip(zip: Buffer): Map<string, Buffer> {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(end).toBeGreaterThan(0);
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    expect(zip.readUInt32LE(at)).toBe(0x02014b50);
    const method = zip.readUInt16LE(at + 10);
    const crc = zip.readUInt32LE(at + 16);
    const packed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extra = zip.readUInt16LE(at + 30);
    const comment = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    expect(zip.readUInt32LE(local)).toBe(0x04034b50);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const body = zip.subarray(start, start + packed);
    const data = method === 0 ? Buffer.from(body) : inflateRawSync(body);
    expect(data.length).toBe(size);
    expect(crc32(data) >>> 0).toBe(crc);
    out.set(name, data);
    at += 46 + nameLength + extra + comment;
  }
  return out;
}
/** A response the export writes into, as the server's would be. */
function response() {
  const body = new PassThrough();
  const chunks: Buffer[] = [];
  body.on("data", (c: Buffer) => chunks.push(c));
  const res = Object.assign(body, {
    status: 0,
    headers: {} as Record<string, unknown>,
    destroyed: false,
    writeHead(status: number, headers: Record<string, unknown> = {}) {
      res.status = status;
      res.headers = headers;
      return res;
    },
  });
  const done = new Promise<Buffer>((resolve) => body.on("finish", () => resolve(Buffer.concat(chunks))));
  return { res: res as unknown as import("node:http").ServerResponse & { status: number; headers: Record<string, unknown> }, done };
}

it("writes a zip that opens: names in UTF-8, deflated text, stored pictures, each checked by its CRC", async () => {
  const text = Buffer.from("ciao ".repeat(1000));
  const picture = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const zip = await zipBuffer([
    { name: "canvas.json", data: text },
    { name: "assets/Città.png", data: picture },
    { name: "../fuori/../x.txt", data: Buffer.from("x") },
    { name: "vuoto.txt", data: Buffer.alloc(0) },
  ]);
  const files = unzip(zip);
  expect([...files.keys()]).toEqual(["canvas.json", "assets/Città.png", "fuori/x.txt", "vuoto.txt"]);
  expect(files.get("canvas.json")!.equals(text)).toBe(true);
  expect(files.get("assets/Città.png")!.equals(picture)).toBe(true);
  expect(zip.length).toBeLessThan(text.length);
  // The system's own unzip, where there is one, agrees.
  if (existsSync("/usr/bin/unzip")) {
    const root = await folder();
    await writeFile(join(root, "a.zip"), zip);
    expect(execFileSync("/usr/bin/unzip", ["-t", join(root, "a.zip")], { encoding: "utf8" })).toMatch(/No errors detected/);
  }
});

it("exports a canvas as a zip of canvas.json and its current sources, readable as a folder of its own", async () => {
  const root = await folder();
  const store = new CanvasStore(join(root, "artifacts"));
  const made = await store.create({ title: "Home: v2/finale", project: "/progetti/demo", conversationId: "chat-1" });
  await store.putAsset(made.id, "Artboard-1.dc.html", Buffer.from("<h1>prima</h1>"));
  await store.putAsset(made.id, "Artboard-1.dc.html", Buffer.from("<h1>dopo</h1>"));
  await store.putAsset(made.id, "Foto.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  // A preview on disk is not part of it.
  await writeFile(join(made.path, "canvas.json.bak"), "x");
  const { res, done } = response();
  await store.serveExport(made.id, res);
  const zip = await done;
  expect(res.status).toBe(200);
  expect(res.headers["Content-Type"]).toBe("application/zip");
  expect(res.headers["Content-Disposition"]).toBe(attachmentDisposition("Home v2 finale.zip"));
  const files = unzip(zip);
  expect([...files.keys()]).toEqual(["canvas.json", "assets/Artboard-1.dc.html", "assets/Foto.png"]);
  expect(files.get("assets/Artboard-1.dc.html")!.toString()).toBe("<h1>dopo</h1>");
  const doc = JSON.parse(files.get("canvas.json")!.toString());
  expect(doc).toMatchObject({ id: made.id, config: { title: "Home: v2/finale" }, assetFiles: {}, receipts: {}, assetRevision: 0 });
  expect(doc).not.toHaveProperty("project");
  expect(doc).not.toHaveProperty("conversationId");
  // Unzipped beside the others, it is a canvas the store reads, sources included.
  const copy = new CanvasStore(join(root, "imported"));
  await mkdir(join(root, "imported", made.id, "assets"), { recursive: true });
  for (const [name, data] of files) await writeFile(join(root, "imported", made.id, name), data);
  const read = await copy.get(made.id);
  expect(read?.config.title).toBe("Home: v2/finale");
  expect((await copy.readAsset(made.id, "Artboard-1.dc.html")).toString()).toBe("<h1>dopo</h1>");
  // A canvas that is not there is a 404, an id of no canvas form too.
  for (const id of ["7c9e6679-7425-40de-944b-e07fc1f90ae7", "../x"]) {
    const missing = response();
    await store.serveExport(id, missing.res);
    expect(missing.res.status).toBe(404);
  }
});

it("exports a page as Markdown with its title as the heading", async () => {
  const root = await folder();
  const spazio = new SpazioStore(join(root, "spazio", "pages"));
  const page = await spazio.create({ title: "Brief: Q4", blocks: [{ type: "h2", text: "Obiettivi" }, { text: "corpo" }] }, { kind: "user" });
  const exported = await spazio.exportMarkdown(page.id);
  expect(exported).toEqual({ filename: "Brief Q4.md", markdown: "# Brief: Q4\n\n## Obiettivi\n\ncorpo\n" });
  expect(await spazio.exportMarkdown("missing")).toBeNull();
  expect(await spazio.exportMarkdown("../x")).toBeNull();
  const untitled = await spazio.create({ blocks: [{ text: "solo" }] }, { kind: "user" });
  expect((await spazio.exportMarkdown(untitled.id))!.filename).toBe("Pagina senza titolo.md");
  expect(await spazio.file(page.id)).toBe(join(root, "spazio", "pages", `${page.id}.json`));
  expect(await spazio.file("missing")).toBeNull();
});

it("names the download safely and routes both exports as this Mac's own", () => {
  expect(downloadName('a/b\\c:d*e?f"g<h>i|j\u0007', "zip")).toBe("a b c d e f g h i j.zip");
  expect(downloadName("   ", "md", "Pagina")).toBe("Pagina.md");
  expect(downloadName("...nascosto", "zip")).toBe("nascosto.zip");
  expect(attachmentDisposition("Città.zip")).toBe(`attachment; filename="Citt_.zip"; filename*=UTF-8''Citt%C3%A0.zip`);
  const id = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
  expect(coreRoute(`/canvas/${id}/export.zip`)?.route).toMatchObject({ id: "canvas.export", remote: false, methods: ["GET"], auth: "token-or-asset-key" });
  expect(coreRoute("/spazio/pg_1/export.md")?.route).toMatchObject({ id: "spazio.export", remote: false, methods: ["GET"], auth: "token" });
  // The boards' read key, which sandboxed pages hold, opens no page's export; the token does.
  const page = coreRoute("/spazio/pg_1/export.md")!.route;
  expect(requestActor(page, { credential: undefined, token: "t", remote: "r", scoped: false, assetRead: true, deviceTicket: false })).toBe(401);
  expect(requestActor(page, { credential: "t", token: "t", remote: "r", scoped: false, assetRead: false, deviceTicket: false })).toBe("local");
  expect(requestActor(page, { credential: "r", token: "t", remote: "r", scoped: false, assetRead: false, deviceTicket: false })).toBe(403);
  expect(coreRoute(`/canvas/${id}/exportXzip`)).toBeUndefined();
  expect(coreRoute("/spazio/../export.md")).toBeUndefined();
});

it("a long title of emoji is cut on a whole character, and both downloads answer with a name", async () => {
  const title = "a" + "😀".repeat(60);
  const name = downloadName(title, "zip");
  expect(name).toBe(`${title}.zip`);
  expect(() => encodeURIComponent(name)).not.toThrow();
  // Longer than the bound: 120 whole characters, never half of one.
  const long = downloadName("😀".repeat(130), "md");
  expect(Array.from(long.replace(/\.md$/, ""))).toHaveLength(120);
  expect(long).toBe(`${"😀".repeat(120)}.md`);
  // A lone surrogate in a title is replaced, never thrown on.
  expect(downloadName("x\uD83D", "zip")).toBe("x�.zip");
  expect(() => attachmentDisposition("y\uDE00.zip")).not.toThrow();
  // The canvas's zip with such a title: a download, named.
  const root = await folder();
  const store = new CanvasStore(join(root, "artifacts"));
  const made = await store.create({ title });
  const { res, done } = response();
  await store.serveExport(made.id, res);
  await done;
  expect(res.status).toBe(200);
  const disposition = String(res.headers["Content-Disposition"]);
  expect(decodeURIComponent(disposition.split("UTF-8''")[1]!)).toBe(`${title}.zip`);
  // The page's Markdown with such a title, through the same headers.
  const spazio = new SpazioStore(join(root, "spazio", "pages"));
  const page = await spazio.create({ title: "b" + "🙂".repeat(80), blocks: [{ text: "x" }] }, { kind: "user" });
  const exported = (await spazio.exportMarkdown(page.id))!;
  const sent = response();
  sendDownload(sent.res, { filename: exported.filename, type: "text/markdown; charset=utf-8", body: Buffer.from(exported.markdown) });
  expect((await sent.done).toString()).toBe(exported.markdown);
  expect(sent.res.status).toBe(200);
  expect(decodeURIComponent(String(sent.res.headers["Content-Disposition"]).split("UTF-8''")[1]!)).toBe(exported.filename);
});

it("never follows a link out of the canvas's folder, and refuses with words a source past its size", async () => {
  const root = await folder();
  const store = new CanvasStore(join(root, "artifacts"));
  const made = await store.create({ title: "Con link" });
  await store.putAsset(made.id, "Artboard-1.dc.html", Buffer.from("<h1>mia</h1>"));
  // Planted beside it: a link to a file outside, and a source folder that is a link.
  const outside = join(root, "segreto.txt");
  await writeFile(outside, "non deve uscire");
  await symlink(outside, join(made.path, "assets", "Evil.dc.html"));
  const elsewhere = join(root, "altrove");
  await mkdir(elsewhere);
  await writeFile(join(elsewhere, "Linked.dc.html"), "nemmeno questo");
  const hash = "b".repeat(64);
  await mkdir(join(made.path, "sources"), { recursive: true });
  await symlink(elsewhere, join(made.path, "sources", hash));
  const doc = JSON.parse(await readFile(join(made.path, "canvas.json"), "utf8"));
  doc.assetFiles["Linked.dc.html"] = hash;
  await writeFile(join(made.path, "canvas.json"), JSON.stringify(doc));
  const { res, done } = response();
  await store.serveExport(made.id, res);
  const files = unzip(await done);
  expect(res.status).toBe(200);
  expect([...files.keys()]).toEqual(["canvas.json", "assets/Artboard-1.dc.html"]);
  for (const data of files.values()) expect(data.toString()).not.toMatch(/non deve uscire|nemmeno questo/);
  // A source past the 20 MB a canvas keeps: refused before the first byte, with words.
  await writeFile(join(made.path, "assets", "Grande.png"), Buffer.alloc(20 * 1024 * 1024 + 1));
  const big = response();
  await store.serveExport(made.id, big.res);
  const answer = JSON.parse((await big.done).toString());
  expect(big.res.status).toBe(413);
  expect(answer.error).toMatch(/Grande\.png supera i 20 MB/);
});
