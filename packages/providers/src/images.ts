import { open, readFile, stat } from "node:fs/promises";
import {
  INLINE_IMAGE_MAX_BYTES,
  INLINE_IMAGE_MAX_EDGE,
  INLINE_IMAGE_TYPES,
} from "@cadrega/contracts";
import type { ResolvedAttachment } from "./types";

/** Claude takes up to 100 images and 32 MB per request, history included:
 * one message inlines at most this much, the rest goes by path. */
const MAX_INLINE_IMAGES = 20;
const MAX_INLINE_TOTAL_BYTES = 12_000_000;
/** Codex decodes and resizes the file itself; a bound on what it decodes. */
const MAX_CODEX_IMAGE_BYTES = 50 * 1024 * 1024;

export interface ImageHeader {
  type: string;
  width: number;
  height: number;
}
/** Format and pixel size from the file's own bytes, not its declared type. */
export function imageHeader(b: Buffer): ImageHeader | null {
  if (
    b.length >= 24 &&
    b.readUInt32BE(0) === 0x89504e47 &&
    b.toString("latin1", 12, 16) === "IHDR"
  )
    return {
      type: "image/png",
      width: b.readUInt32BE(16),
      height: b.readUInt32BE(20),
    };
  if (b.length >= 10 && b.toString("latin1", 0, 4).startsWith("GIF8"))
    return {
      type: "image/gif",
      width: b.readUInt16LE(6),
      height: b.readUInt16LE(8),
    };
  if (
    b.length >= 30 &&
    b.toString("latin1", 0, 4) === "RIFF" &&
    b.toString("latin1", 8, 12) === "WEBP"
  ) {
    const chunk = b.toString("latin1", 12, 16);
    if (chunk === "VP8X")
      return {
        type: "image/webp",
        width: 1 + b.readUIntLE(24, 3),
        height: 1 + b.readUIntLE(27, 3),
      };
    if (chunk === "VP8L") {
      const bits = b.readUInt32LE(21);
      return {
        type: "image/webp",
        width: (bits & 0x3fff) + 1,
        height: ((bits >>> 14) & 0x3fff) + 1,
      };
    }
    if (chunk === "VP8 ")
      return {
        type: "image/webp",
        width: b.readUInt16LE(26) & 0x3fff,
        height: b.readUInt16LE(28) & 0x3fff,
      };
    return null;
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1]!;
      if (marker === 0xff) {
        i++;
        continue;
      }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        i += 2;
        continue;
      }
      // Start of frame (baseline, progressive, …); C4, C8 and CC are not frames.
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      )
        return {
          type: "image/jpeg",
          height: b.readUInt16BE(i + 5),
          width: b.readUInt16BE(i + 7),
        };
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}
async function head(path: string, bytes = 512 * 1024) {
  const file = await open(path, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await file.read(buffer, 0, bytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}
const inlineType = (type: string) =>
  (INLINE_IMAGE_TYPES as readonly string[]).includes(type);
/** What the user meant as a picture: declared so, or an inline copy exists. */
export const isImage = (a: ResolvedAttachment) =>
  !!a.inline || a.type.startsWith("image/");

/** The bytes of one file if a provider can take them as pixels. */
async function fit(path: string) {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile() || !info.size || info.size > INLINE_IMAGE_MAX_BYTES)
    return null;
  const data = await readFile(path);
  const header = imageHeader(data);
  if (
    !header ||
    !inlineType(header.type) ||
    !header.width ||
    !header.height ||
    Math.max(header.width, header.height) > INLINE_IMAGE_MAX_EDGE
  )
    return null;
  return { type: header.type, data };
}

/**
 * The images of one message as a provider can receive them, never failing
 * the turn: the provider-sized copy when there is one, else the original if
 * it already fits; whatever does not fit is left to the agent's own tools,
 * which already have every path.
 */
export async function inlineImages(attachments: ResolvedAttachment[]) {
  const images: { attachment: ResolvedAttachment; type: string; data: Buffer }[] = [];
  const skipped: ResolvedAttachment[] = [];
  let total = 0;
  for (const a of attachments) {
    if (!isImage(a)) continue;
    let found: Awaited<ReturnType<typeof fit>> = null;
    for (const path of [a.inline?.path, a.path])
      if (path && (found = await fit(path).catch(() => null))) break;
    if (
      !found ||
      images.length >= MAX_INLINE_IMAGES ||
      total + found.data.length > MAX_INLINE_TOTAL_BYTES
    ) {
      skipped.push(a);
      continue;
    }
    total += found.data.length;
    images.push({ attachment: a, ...found });
  }
  return { images, skipped };
}

/** Codex's `localImage` input: a path it can decode, or null for path-only. */
export async function codexImages(attachments: ResolvedAttachment[]) {
  const paths: string[] = [];
  const skipped: ResolvedAttachment[] = [];
  for (const a of attachments) {
    if (!isImage(a)) continue;
    let path: string | undefined;
    try {
      const info = await stat(a.path);
      const header = info.size <= MAX_CODEX_IMAGE_BYTES ? imageHeader(await head(a.path)) : null;
      if (header && inlineType(header.type)) path = a.path;
    } catch {
      /* A missing original falls back to the copy below. */
    }
    path ??= a.inline?.path;
    if (path && paths.length < MAX_INLINE_IMAGES) paths.push(path);
    else skipped.push(a);
  }
  return { paths, skipped };
}

/** The line that tells an agent which pictures it must open itself. */
export function skippedImagesText(skipped: ResolvedAttachment[]) {
  return skipped.length
    ? `\nNot shown inline (format, size or count): ${skipped
        .map((a) => JSON.stringify(a.name))
        .join(", ")}. Inspect these images from their paths with your own tools; do not read image bytes as text.`
    : "";
}
