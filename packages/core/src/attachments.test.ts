import { it, expect, vi } from "vitest";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { AttachmentStore, ThumbnailFailures } from "./attachments";
it("streams files to unique paths, preserves them on reopen and rejects traversal", async () => {
  const root = await mkdtemp(join(tmpdir(), "cadrega-attachments-"));
  try {
    const store = new AttachmentStore(root);
    const request = () =>
      Object.assign(Readable.from([Buffer.from("hello 🪑")]), {
        headers: { "content-type": "text/plain" },
      }) as IncomingMessage;
    const first = await store.upload(
      request(),
      new URL("http://local/attachments?name=../../.metadata.json"),
    );
    const second = await store.upload(
      request(),
      new URL("http://local/attachments?name=.metadata.json"),
    );
    expect(first.id).not.toBe(second.id);
    const [resolved] = await new AttachmentStore(root).resolve([first.id]);
    expect(await readFile(resolved!.path, "utf8")).toBe("hello 🪑");
    expect(resolved!.path.startsWith(root + "/")).toBe(true);
    await expect(store.resolve(["../../private"])).rejects.toThrow(
      "Invalid attachment",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("imports a local file by path, infers its type and keeps a provider-sized copy beside it", async () => {
  const root = await mkdtemp(join(tmpdir(), "cadrega-attachments-"));
  try {
    const store = new AttachmentStore(root);
    const source = join(root, "Screen Shot.png");
    // A 1×1 PNG; the declared type is inferred from the name.
    const pixel = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aM3sAAAAASUVORK5CYII=",
      "base64",
    );
    await writeFile(source, pixel);
    const imported = await store.importPath(source);
    if (process.platform === "linux") expect(await store.thumbnail(imported.id)).toBeNull();
    expect(imported).toMatchObject({ name: "Screen Shot.png", size: pixel.length, type: "image/png" });
    await expect(store.importPath("relative.txt")).rejects.toThrow("absolute");
    await expect(store.importPath(root)).rejects.toThrow("Only files");
    const body = (bytes: Buffer) =>
      Object.assign(Readable.from([bytes]), { headers: {} }) as IncomingMessage;
    await expect(store.putInline(imported.id, body(Buffer.from("no pixels")))).rejects.toThrow(
      "provider-sized",
    );
    expect((await store.resolve([imported.id]))[0]!.inline).toBeUndefined();
    await store.putInline(imported.id, body(pixel));
    const [resolved] = await store.resolve([imported.id]);
    expect(resolved!.inline).toMatchObject({ type: "image/png", size: pixel.length });
    expect(await readFile(resolved!.inline!.path)).toEqual(pixel);
    // Uploads with no declared type still get one from their extension.
    const upload = await store.upload(
      Object.assign(Readable.from([Buffer.from("{}")]), {
        headers: { "content-type": "application/octet-stream" },
      }) as IncomingMessage,
      new URL("http://local/attachments?name=data.json"),
    );
    expect(upload.type).toBe("application/json");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("keeps the previous inline image when a replacement stream fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "inline-atomic-"));
  try {
    const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aM3sAAAAASUVORK5CYII=", "base64");
    const source = join(root, "source.png");
    await writeFile(source, pixel);
    const store = new AttachmentStore(root), file = await store.importPath(source);
    const body = (stream: Readable) => Object.assign(stream, { headers: {} }) as IncomingMessage;
    await store.putInline(file.id, body(Readable.from([pixel])));
    const broken = Readable.from((async function* () { yield pixel.subarray(0, 20); throw new Error("upload interrupted"); })());
    await expect(store.putInline(file.id, body(broken))).rejects.toThrow("upload interrupted");
    const [resolved] = await store.resolve([file.id]);
    expect(await readFile(resolved!.inline!.path)).toEqual(pixel);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("rejects a FIFO without blocking the core or waiting for a writer", async () => {
  if (process.platform === "win32") return;
  const { execFileSync } = await import("node:child_process");
  const root = await mkdtemp(join(tmpdir(), "attachment-fifo-"));
  try {
    const path = join(root, "pipe");
    execFileSync("mkfifo", [path]);
    const store = new AttachmentStore(root);
    await expect(store.file(path)).resolves.toBeNull();
    await store.drain();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("rejects disk metadata pointing outside its attachment", async () => {
  const root = await mkdtemp(join(tmpdir(), "attachment-metadata-"));
  try {
    const source = join(root, "source.txt");
    await writeFile(source, "data");
    const store = new AttachmentStore(root), file = await store.importPath(source);
    await writeFile(join(root, file.id, ".metadata.json"), JSON.stringify({ ...file, name: "../source.txt" }));
    await expect(store.resolve([file.id])).rejects.toThrow("metadata");
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("limits failed previews and retries them after ten minutes without extending misses on read", () => {
  const failures = new ThumbnailFailures();
  const clock = vi.spyOn(Date, "now").mockReturnValue(0);
  try {
    for (let i = 0; i <= 1024; i++) failures.add(String(i));
    expect(failures.has("0")).toBe(false);
    expect(failures.has("1")).toBe(true);
    clock.mockReturnValue(599_999);
    expect(failures.has("1")).toBe(true);
    failures.add("2");
    clock.mockReturnValue(600_000);
    expect(failures.has("1")).toBe(false);
    expect(failures.has("2")).toBe(true);
    failures.delete("2");
    expect(failures.has("2")).toBe(false);
  } finally { clock.mockRestore(); }
});
