import type { ServerResponse } from "node:http";
import { promisify } from "node:util";
import { crc32, deflateRaw } from "node:zlib";

/** In zlib's own threads: a big source never holds the event loop. */
const deflate = promisify(deflateRaw);

/**
 * A small zip writer (PKWARE APPNOTE 6.3, no Zip64): what a canvas's export needs and nothing more,
 * so no dependency comes for it. Entries are written one after the other as they arrive, each
 * deflated (or stored, for pictures already compressed), with its CRC-32; the central directory
 * closes the archive. Names are UTF-8 (general purpose bit 11).
 */
export interface ZipEntry {
  /** The path inside the archive, with forward slashes. */
  name: string;
  data: Buffer;
  /** When it was last changed (DOS time, local, two-second steps). */
  modified?: Date;
}

const LIMIT = 0xffffffff;
/** Already compressed: stored as they are. */
const STORED = /\.(png|jpe?g|gif|webp|zip|gz|mp4|woff2?)$/i;

function dosTime(date: Date) {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/** A safe name inside the archive: forward slashes, no leading slash, no `..` segment. */
export function zipName(name: string) {
  const parts = name.replace(/\\/g, "/").split("/").filter((p) => p && p !== "." && p !== "..");
  if (!parts.length) throw new Error("A zip entry needs a name");
  return parts.join("/");
}

/** The archive's bytes, piece by piece, for entries given in order. */
export async function* zipChunks(entries: AsyncIterable<ZipEntry> | Iterable<ZipEntry>): AsyncGenerator<Buffer> {
  const central: Buffer[] = [];
  let offset = 0;
  let count = 0;
  for await (const entry of entries) {
    const name = Buffer.from(zipName(entry.name), "utf8");
    const stored = STORED.test(entry.name);
    const body = stored ? entry.data : await deflate(entry.data);
    const crc = crc32(entry.data) >>> 0;
    if (entry.data.length > LIMIT || body.length > LIMIT || offset > LIMIT) throw new Error("The archive would be larger than 4 GB");
    if (++count > 0xffff) throw new Error("The archive would hold more than 65,535 files");
    const { time, date } = dosTime(entry.modified ?? new Date());
    const method = stored ? 0 : 8;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed: 2.0
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(0x0314, 4); // made by: Unix, 2.0
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(method, 10);
    header.writeUInt16LE(time, 12);
    header.writeUInt16LE(date, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(body.length, 20);
    header.writeUInt32LE(entry.data.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt16LE(0, 30); // extra
    header.writeUInt16LE(0, 32); // comment
    header.writeUInt16LE(0, 34); // disk
    header.writeUInt16LE(0, 36); // internal attributes
    header.writeUInt32LE((0o100644 << 16) >>> 0, 38); // a regular file, rw-r--r--
    header.writeUInt32LE(offset, 42);
    central.push(header, name);
    yield Buffer.concat([local, name]);
    yield body;
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  if (offset > LIMIT || directory.length > LIMIT) throw new Error("The archive would be larger than 4 GB");
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  yield directory;
  yield end;
}

/** The whole archive in memory (tests, small exports). */
export async function zipBuffer(entries: AsyncIterable<ZipEntry> | Iterable<ZipEntry>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of zipChunks(entries)) parts.push(chunk);
  return Buffer.concat(parts);
}

/** A string with every lone surrogate replaced (U+FFFD): what encodeURIComponent and a file system take. */
export const wellFormed = (text: string) =>
  text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");

/** A file name for a download from a title: what a file system takes, never empty, cut on a whole character. */
export function downloadName(title: string, extension: string, fallback = "Senza titolo") {
  const clean = Array.from(
    wellFormed(title)
      .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^\.+/, ""),
  )
    .slice(0, 120)
    .join("")
    .trim();
  return `${clean || fallback}.${extension}`;
}

/** `Content-Disposition` for a download, with an ASCII fallback and the UTF-8 name (RFC 6266); never throws. */
export function attachmentDisposition(filename: string) {
  const name = wellFormed(filename);
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * A whole download in one answer (a page's Markdown): its headers made before anything is written,
 * so a name that cannot be said is never an error halfway through; a 500 when they cannot be made.
 */
export function sendDownload(res: ServerResponse, download: { filename: string; type: string; body: Buffer }) {
  let headers: Record<string, string | number>;
  try {
    headers = {
      "Content-Type": download.type,
      "Content-Length": download.body.length,
      "Content-Disposition": attachmentDisposition(download.filename),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    };
  } catch {
    res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "The download could not be named" }));
    return;
  }
  res.writeHead(200, headers).end(download.body);
}
