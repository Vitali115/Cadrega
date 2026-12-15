import { afterEach, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync, crc32 } from "node:zlib";
import { imageHeader, inlineImages } from "./images";
import type { ResolvedAttachment } from "./types";

const directories: string[] = [];
afterEach(() => {
  for (const d of directories.splice(0)) rmSync(d, { recursive: true, force: true });
});
function png(width: number, height: number, extra = 0) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const length = Buffer.alloc(4), crc = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 0, 0, 0, 0], 8);
  const rows = Buffer.alloc((width + 1) * height);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    ...(extra ? [chunk("tEXt", Buffer.alloc(extra, 97))] : []),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
function file(name: string, bytes: Buffer, type = "image/png", inline?: Buffer) {
  const directory = mkdtempSync(join(tmpdir(), "cadrega-images-"));
  directories.push(directory);
  const path = join(directory, name);
  writeFileSync(path, bytes);
  let copy: ResolvedAttachment["inline"];
  if (inline) {
    writeFileSync(join(directory, "inline"), inline);
    copy = { path: join(directory, "inline"), type: "image/png", size: inline.length };
  }
  return {
    id: crypto.randomUUID(),
    name,
    size: bytes.length,
    type,
    path,
    ...(copy ? { inline: copy } : {}),
  } satisfies ResolvedAttachment;
}

it("reads format and size from the bytes of PNG, GIF, WebP and JPEG", () => {
  expect(imageHeader(png(3, 2))).toEqual({ type: "image/png", width: 3, height: 2 });
  const gif = Buffer.from("GIF89a\x05\x00\x07\x00\x00\x00\x00", "latin1");
  expect(imageHeader(gif)).toEqual({ type: "image/gif", width: 5, height: 7 });
  const webp = (chunk: string, fill: (b: Buffer) => void) => {
    const b = Buffer.alloc(32);
    b.write("RIFF", 0, "latin1");
    b.write("WEBP", 8, "latin1");
    b.write(chunk, 12, "latin1");
    fill(b);
    return b;
  };
  expect(imageHeader(webp("VP8X", (b) => { b.writeUIntLE(2999, 24, 3); b.writeUIntLE(1999, 27, 3); }))).toEqual({ type: "image/webp", width: 3000, height: 2000 });
  expect(imageHeader(webp("VP8L", (b) => b.writeUInt32LE(((20 - 1) << 14) | (10 - 1), 21)))).toEqual({ type: "image/webp", width: 10, height: 20 });
  expect(imageHeader(webp("VP8 ", (b) => { b.writeUInt16LE(640, 26); b.writeUInt16LE(480, 28); }))).toEqual({ type: "image/webp", width: 640, height: 480 });
  // SOI, an APP0 segment to skip, then a baseline frame of 4000×3000.
  const jpeg = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08, 0x0b, 0xb8, 0x0f, 0xa0, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  ]);
  expect(imageHeader(jpeg)).toEqual({ type: "image/jpeg", width: 4000, height: 3000 });
  expect(imageHeader(Buffer.from("not an image"))).toBeNull();
});

it("inlines what fits, prefers the provider-sized copy and leaves the rest to the agent's tools", async () => {
  const small = file("small.png", png(40, 30));
  const wide = file("wide.png", png(4000, 10));
  const copied = file("retina.png", png(2880, 1800), "image/png", png(1440, 900));
  const heavy = file("heavy.png", png(10, 10, 4_000_000));
  const mislabeled = file("fake.png", Buffer.from("text, not pixels"));
  const document = file("spec.pdf", Buffer.from("%PDF-1.7"), "application/pdf");
  const { images, skipped } = await inlineImages([small, wide, copied, heavy, mislabeled, document]);
  expect(images.map((i) => [i.attachment.name, i.type])).toEqual([
    ["small.png", "image/png"],
    ["retina.png", "image/png"],
  ]);
  expect(imageHeader(images[1]!.data)).toMatchObject({ width: 1440, height: 900 });
  expect(skipped.map((a) => a.name)).toEqual(["wide.png", "heavy.png", "fake.png"]);
});

it("inlines at most twenty images per message", async () => {
  const many = Array.from({ length: 23 }, (_, i) => file(`shot-${i}.png`, png(8, 8)));
  const { images, skipped } = await inlineImages(many);
  expect(images).toHaveLength(20);
  expect(skipped.map((a) => a.name)).toEqual(["shot-20.png", "shot-21.png", "shot-22.png"]);
});
