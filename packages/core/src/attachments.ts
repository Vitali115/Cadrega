import { own } from "../../shared/src/processes";
import { z } from "zod";
import { atomicWrite } from "../../shared/src/io";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile, readFile, rm, stat, copyFile, open, rename } from "node:fs/promises";
import {
  createWriteStream,
  createReadStream,
  constants,
} from "node:fs";
import { join, basename, extname, isAbsolute, relative, sep } from "node:path";
import { promisify } from "node:util";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  attachmentSchema,
  formatBytes,
  INLINE_IMAGE_MAX_BYTES,
  INLINE_IMAGE_MAX_EDGE,
  INLINE_IMAGE_TYPES,
  MAX_ATTACHMENT_BYTES,
  type Attachment,
} from "@cadrega/contracts";
import { imageHeader } from "../../providers/src/images";
import type { KeptImage, MediaSink, ResolvedAttachment } from "../../providers/src/types";

/** Types a browser often leaves empty: a paste, a drop from some apps, code. */
const EXTENSION_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".json": "application/json",
  ".zip": "application/zip",
  ".csv": "text/csv",
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".html": "text/html",
  ".css": "text/css",
};
export function attachmentType(name: string, declared?: string) {
  const type = (declared ?? "").split(";")[0]!.trim().toLowerCase().slice(0, 100);
  return type && type !== "application/octet-stream"
    ? type
    : (EXTENSION_TYPES[extname(name).toLowerCase()] ?? "application/octet-stream");
}
const cleanName = (value: string) => {
  const name =
    basename(value).replace(/[\x00-\x1f]/g, "_").slice(0, 200) || "attachment";
  if (name === "." || name === "..") throw new Error("Invalid filename");
  return name;
};
const IMAGE_EXTENSIONS: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
};
/** The name an image is kept under: its own, with the extension of what its bytes are. */
function imageFileName(name: string, type: string) {
  let clean: string;
  try {
    clean = cleanName(name);
  } catch {
    clean = "image";
  }
  const ext = extname(clean).toLowerCase();
  if (ext === IMAGE_EXTENSIONS[type] || (type === "image/jpeg" && ext === ".jpeg")) return clean;
  return (clean.slice(0, clean.length - ext.length) || "image") + IMAGE_EXTENSIONS[type];
}
/** An MP4's frame size and length, from its moov box; null when it is not one. */
export function mp4Info(data: Buffer): { size: { width?: number; height?: number }; duration?: number } | null {
  if (data.length < 16 || data.toString("latin1", 4, 8) !== "ftyp") return null;
  const out: { size: { width?: number; height?: number }; duration?: number } = { size: {} };
  const walk = (start: number, end: number) => {
    for (let at = start; at + 8 <= end; ) {
      let size = data.readUInt32BE(at);
      const type = data.toString("latin1", at + 4, at + 8);
      let body = at + 8;
      if (size === 1) { size = Number(data.readBigUInt64BE(at + 8)); body = at + 16; }
      else if (size === 0) size = end - at;
      if (size < 8 || at + size > end) return;
      if (type === "moov" || type === "trak") walk(body, at + size);
      else if (type === "mvhd" && body + 32 <= at + size) {
        const v1 = data[body] === 1,
          scale = data.readUInt32BE(body + (v1 ? 20 : 12)),
          length = v1 ? Number(data.readBigUInt64BE(body + 24)) : data.readUInt32BE(body + 16);
        if (scale) out.duration = Math.round((length / scale) * 1000) / 1000;
      } else if (type === "tkhd" && !out.size.width) {
        const tail = at + size - 8;
        const width = data.readUInt32BE(tail) / 65536, height = data.readUInt32BE(tail + 4) / 65536;
        if (width && height) out.size = { width: Math.round(width), height: Math.round(height) };
      }
      at += size;
    }
  };
  walk(0, data.length);
  return out;
}
const THUMB_FILE = "thumb.jpg";
const THUMB_EDGE = 768;
const THUMB_CONCURRENCY = 3;
/** Enough of a file to find its pixel size: JPEG metadata may come before it. */
const HEADER_BYTES = 256 * 1024;
const metadataSchema = attachmentSchema.extend({
  inline: z.object({ type: z.enum(INLINE_IMAGE_TYPES), size: z.number().int().nonnegative().max(INLINE_IMAGE_MAX_BYTES),
    file: z.string().regex(/^inline-[0-9a-f-]{36}$/).optional() }).optional(),
});
type Metadata = z.infer<typeof metadataSchema>;
function bounded(limit: number, message: string, count: (n: number) => void) {
  let size = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      count(size);
      callback(size > limit ? new Error(message) : null, chunk);
    },
  });
}

/** Negative cache shared by the two kinds of preview. Fixed expiry keeps
 * insertion order equal to expiry order, with no background timer. */
export class ThumbnailFailures {
  private readonly until = new Map<string, number>();
  has(key: string) {
    const expiry = this.until.get(key);
    if (expiry === undefined) return false;
    if (expiry > Date.now()) return true;
    this.delete(key);
    return false;
  }
  delete(key: string) {
    this.until.delete(key);
  }
  add(key: string) {
    const now = Date.now();
    this.delete(key);
    for (const [oldest, expiry] of this.until) {
      if (this.until.size < 1024 && expiry > now) break;
      this.delete(oldest);
    }
    this.until.set(key, now + 10 * 60_000);
  }
}

export class AttachmentStore implements MediaSink {
  /** Agents' images still on their way to the disk: serving one waits for it. */
  private pending = new Set<Promise<unknown>>();
  private inlineWrites = new Map<string, Promise<unknown>>();
  constructor(readonly root: string) {}
  private directory(id: string) {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error("Invalid attachment ID");
    return join(this.root, id);
  }
  private async metadata(id: string): Promise<Metadata> {
    const value = metadataSchema.parse(JSON.parse(await readFile(join(this.directory(id), ".metadata.json"), "utf8")));
    if (value.id !== id || basename(value.name) !== value.name || value.name === "." || value.name === "..")
      throw new Error("Invalid attachment metadata");
    return value;
  }
  private track<T>(operation: Promise<T>): Promise<T> {
    this.pending.add(operation);
    void operation.then(() => this.pending.delete(operation), () => this.pending.delete(operation));
    return operation;
  }
  /** At shutdown: writes finish, the thumbnails already being made finish, those
   * still waiting for a turn give up (a long scroll can queue hundreds of them,
   * and the core has seven seconds to close). */
  async drain() {
    this.thumbStopped = true;
    for (const go of this.thumbQueue.splice(0)) go();
    await Promise.allSettled([...this.pending, ...this.thumbs.values(), ...this.inlineWrites.values()]);
  }
  private thumbStopped = false;
  /** Thumbnails being made, by attachment id: a second ask waits for the first. */
  private thumbs = new Map<string, Promise<string | null>>();
  private thumbQueue: (() => void)[] = [];
  private thumbFailed = new ThumbnailFailures();
  private thumbRunning = 0;
  /**
   * A JPEG of at most THUMB_EDGE px beside the image, for grids and strips: a 2K
   * edit decodes to 16 MB, its thumbnail to ~2.5 (docs/immagini.md). Made once,
   * by macOS's own converter, three at a time; null for what is not an image.
   */
  thumbnail(id: string): Promise<string | null> {
    const running = this.thumbs.get(id);
    if (running) return running;
    if (this.thumbFailed.has(id)) return Promise.resolve(null);
    // Never rejects: a missing folder or a file sips cannot read is "no
    // thumbnail", and the caller serves the file itself (or its 404).
    const made = (async () => {
      let temporary: string | undefined;
      try {
        const directory = this.directory(id), target = join(directory, THUMB_FILE);
        if (await stat(target).then((s) => s.isFile() && s.size > 0, () => false)) return target;
        if (process.platform !== "darwin") return null;
        const metadata = await this.metadata(id);
        if (!/^image\/(png|jpeg|gif|webp)$/.test(metadata.type)) return null;
        await new Promise<void>((go) => (this.thumbRunning < THUMB_CONCURRENCY ? (this.thumbRunning++, go()) : this.thumbQueue.push(() => (this.thumbRunning++, go()))));
        try {
          if (this.thumbStopped) return null;
          temporary = `${target}.${randomUUID()}.tmp.jpg`;
          await promisify(own("system images").execFile)("/usr/bin/sips", ["-s", "format", "jpeg", "-s", "formatOptions", "80", "-Z", String(THUMB_EDGE), join(directory, "content", basename(metadata.name)), "--out", temporary], { timeout: 30_000 });
          await rename(temporary, target);
          temporary = undefined;
          return target;
        } finally {
          this.thumbRunning--;
          this.thumbQueue.shift()?.();
        }
      } catch {
        // Hold off retries so every request does not respawn sips.
        this.thumbFailed.add(id);
        return null;
      } finally {
        if (temporary) await rm(temporary, { force: true }).catch(() => {});
      }
    })();
    this.thumbs.set(id, made);
    void made.then(() => this.thumbs.delete(id));
    return made;
  }
  async serveThumbnail(id: string, res: ServerResponse) {
    const path = await this.thumbnail(id);
    if (!path) return this.serve(id, res);
    const info = await stat(path);
    res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": info.size, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" });
    await pipeline(createReadStream(path), res);
  }
  /** An attachment nothing refers to any more: its folder goes, files and thumbnail. */
  async remove(id: string) {
    await this.thumbs.get(id);
    await rm(this.directory(id), { recursive: true, force: true });
  }
  private async create(
    name: string,
    type: string,
    write: (path: string) => Promise<number>,
    id: string = randomUUID(),
  ): Promise<Attachment> {
    const directory = this.directory(id);
    await mkdir(join(directory, "content"), { recursive: true, mode: 0o700 });
    try {
      const size = await write(join(directory, "content", name));
      const attachment: Attachment = { id, name, size, type };
      await writeFile(
        join(directory, ".metadata.json"),
        JSON.stringify(attachment),
        { mode: 0o600 },
      );
      return attachment;
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }
  private async stream(source: Readable, path: string, limit: number, message: string) {
    let size = 0;
    await pipeline(
      source,
      bounded(limit, message, (n) => (size = n)),
      createWriteStream(path, { flags: "wx", mode: 0o600 }),
    );
    return size;
  }
  async upload(req: IncomingMessage, url: URL): Promise<Attachment> {
    const name = cleanName(url.searchParams.get("name") ?? "attachment");
    return this.create(name, attachmentType(name, req.headers["content-type"]), (path) =>
      this.stream(
        req,
        path,
        MAX_ATTACHMENT_BYTES,
        `Attachment exceeds ${formatBytes(MAX_ATTACHMENT_BYTES)}`,
      ),
    );
  }
  /** A file already on this machine, by path: a Finder copy pasted into the chat. */
  async importPath(source: string): Promise<Attachment> {
    if (!isAbsolute(source)) throw new Error("An absolute path is required");
    const info = await stat(source);
    if (!info.isFile()) throw new Error("Only files can be attached; mention folders by path");
    if (info.size > MAX_ATTACHMENT_BYTES)
      throw new Error(`Attachment exceeds ${formatBytes(MAX_ATTACHMENT_BYTES)}`);
    const name = cleanName(source);
    return this.create(name, attachmentType(name), async (path) => {
      // A clone where the file system can (APFS): instant, whatever the size.
      await copyFile(source, path, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
      return (await stat(path)).size;
    });
  }
  /**
   * The renderer's re-encoded copy of an image a provider cannot take as it
   * is (too large, too many pixels, another format). The original stays the
   * attachment; providers inline this copy, agents still get the original.
   */
  putInline(id: string, req: IncomingMessage) {
    const operation = (this.inlineWrites.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const directory = this.directory(id), metadata = await this.metadata(id);
      const file = `inline-${randomUUID()}`, path = join(directory, file);
      try {
        const size = await this.stream(req, path, INLINE_IMAGE_MAX_BYTES, "The inline copy of an image must fit a provider's image limit");
        const header = imageHeader(await readFile(path));
        if (!header || !(INLINE_IMAGE_TYPES as readonly string[]).includes(header.type) || Math.max(header.width, header.height) > INLINE_IMAGE_MAX_EDGE)
          throw new Error("The inline copy is not a provider-sized image");
        // The metadata is the commit point. A failed upload never replaces the
        // last valid file, and readers already using it may finish normally.
        await atomicWrite(join(directory, ".metadata.json"), JSON.stringify({ ...metadata, inline: { type: header.type, size, file } }));
        return { inline: true };
      } catch (error) {
        await rm(path, { force: true }).catch(() => {});
        throw error;
      }
    });
    this.inlineWrites.set(id, operation);
    void operation.then(() => {}, () => {}).finally(() => {
      if (this.inlineWrites.get(id) === operation) this.inlineWrites.delete(id);
    });
    return operation;
  }
  private async attachmentAt(path: string, width: number, height: number): Promise<KeptImage | null> {
    const [id, folder, name, ...more] = relative(this.root, path).split(sep);
    if (!id || !/^[0-9a-f-]{36}$/.test(id) || folder !== "content" || !name || more.length) return null;
    const metadata = await this.metadata(id);
    if (metadata.name !== name) return null;
    const info = await stat(path);
    if (!info.isFile()) return null;
    return { id, name, size: info.size, type: metadata.type, width, height, attached: true };
  }
  /** A reference is published only after the complete image is on disk. */
  bytes(data: Buffer, name: string, path?: string): Promise<KeptImage> | null {
    const header = imageHeader(data);
    if (!header || !IMAGE_EXTENSIONS[header.type] || data.length > MAX_ATTACHMENT_BYTES) return null;
    return this.track((async () => {
      const own = path && isAbsolute(path) && await this.attachmentAt(path, header.width, header.height);
      if (own) return own;
      const attachment = await this.create(imageFileName(name, header.type), header.type, async target => {
        await writeFile(target, data, { flag: "wx", mode: 0o600 });
        return data.length;
      });
      return { ...attachment, width: header.width, height: header.height };
    })());
  }
  file(path: string): Promise<KeptImage | null> {
    return this.track(this.keepFile(path));
  }
  /**
   * An image under an id its caller derived from where it came from (an imported
   * chat's: docs/import.md). Keeping the same image again finds the one already
   * kept, so a turn written twice refers to the same attachment.
   */
  keepAs(id: string, data: Buffer, name: string): Promise<KeptImage> | null {
    const header = imageHeader(data);
    if (!/^[0-9a-f-]{36}$/.test(id) || !header || !IMAGE_EXTENSIONS[header.type] || data.length > MAX_ATTACHMENT_BYTES) return null;
    return this.track((async () => {
      const directory = this.directory(id);
      const kept = await this.metadata(id).catch(() => null);
      if (kept && (await stat(join(directory, "content", kept.name)).then((s) => s.isFile(), () => false)))
        return { ...kept, width: header.width, height: header.height };
      // Half made by a crash (the bytes without their metadata, or the other way): made again.
      // The file and then its metadata are each written beside and renamed into place, and the
      // metadata is the commit point: nothing refers to an attachment until it is whole.
      await rm(directory, { recursive: true, force: true });
      const file = imageFileName(name, header.type);
      await mkdir(join(directory, "content"), { recursive: true, mode: 0o700 });
      const target = join(directory, "content", file),
        temporary = `${target}.${randomUUID()}.tmp`;
      await writeFile(temporary, data, { flag: "wx", mode: 0o600 });
      await rename(temporary, target);
      const attachment: Attachment = { id, name: file, size: data.length, type: header.type };
      await atomicWrite(join(directory, ".metadata.json"), JSON.stringify(attachment));
      return { ...attachment, width: header.width, height: header.height };
    })());
  }
  /** A generated video (MP4), published once complete, like `bytes` for images. */
  video(data: Buffer, name: string): Promise<Attachment & { width?: number; height?: number; duration?: number }> | null {
    const info = mp4Info(data);
    if (!info || data.length > MAX_ATTACHMENT_BYTES) return null;
    return this.track((async () => {
      let clean: string;
      try { clean = cleanName(name); } catch { clean = "video.mp4"; }
      if (extname(clean).toLowerCase() !== ".mp4") clean = (clean.slice(0, clean.length - extname(clean).length) || "video") + ".mp4";
      const attachment = await this.create(clean, "video/mp4", async target => {
        await writeFile(target, data, { flag: "wx", mode: 0o600 });
        return data.length;
      });
      return { ...attachment, ...info.size, ...(info.duration ? { duration: info.duration } : {}) };
    })());
  }
  private async keepFile(path: string): Promise<KeptImage | null> {
    if (!isAbsolute(path)) return null;
    // O_NONBLOCK rejects a FIFO without waiting for a writer. Async regular
    // file reads never occupy the core's event loop, even on slow storage.
    const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > MAX_ATTACHMENT_BYTES) return null;
      const head = Buffer.alloc(Math.min(HEADER_BYTES, info.size));
      const { bytesRead } = await handle.read(head, 0, head.length, 0);
      const header = imageHeader(head.subarray(0, bytesRead));
      if (!header || !IMAGE_EXTENSIONS[header.type]) return null;
      const own = await this.attachmentAt(path, header.width, header.height);
      if (own) return own;
      const attachment = await this.create(imageFileName(basename(path), header.type), header.type,
        target => this.stream(handle.createReadStream({ start: 0, autoClose: false }), target, MAX_ATTACHMENT_BYTES, "Image exceeds attachment limit"));
      return { ...attachment, width: header.width, height: header.height };
    } finally { await handle.close(); }
  }
  async resolve(ids: string[]): Promise<ResolvedAttachment[]> {
    return Promise.all(
      ids.map(async (id) => {
        const directory = this.directory(id);
        const { inline, ...metadata } = await this.metadata(id);
        const path = join(directory, "content", basename(metadata.name));
        await stat(path);
        const inlinePath = join(directory, inline?.file ?? "inline");
        const copy = inline && (await stat(inlinePath).catch(() => null));
        if (inline && (!copy?.isFile() || copy.size !== inline.size)) throw new Error("The inline image is incomplete; attach the image again");
        return {
          id: metadata.id,
          name: metadata.name,
          size: metadata.size,
          type: metadata.type,
          path,
          ...(inline && copy
            ? { inline: { path: inlinePath, type: inline.type, size: inline.size } }
            : {}),
        };
      }),
    );
  }
  /** `range`: a video element asks for parts of the file, and plays only when it gets them. */
  async serve(id: string, res: ServerResponse, range?: string) {
    const [file] = await this.resolve([id]);
    const safeImage = /^(image\/(png|jpeg|gif|webp))$/.test(file!.type),
      video = file!.type === "video/mp4",
      inline = safeImage || video;
    const headers = {
      "Content-Type": inline ? file!.type : "application/octet-stream",
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file!.name)}`,
      ...(video ? { "Accept-Ranges": "bytes" } : {}),
    };
    const part = video && range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
    if (part && (part[1] || part[2])) {
      const size = file!.size,
        start = part[1] ? Number(part[1]) : Math.max(0, size - Number(part[2])),
        end = part[1] && part[2] ? Math.min(Number(part[2]), size - 1) : size - 1;
      if (start >= size || start > end) {
        res.writeHead(416, { "Content-Range": `bytes */${size}` });
        res.end();
        return;
      }
      res.writeHead(206, { ...headers, "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${size}` });
      await pipeline(createReadStream(file!.path, { start, end }), res);
      return;
    }
    res.writeHead(200, { ...headers, "Content-Length": file!.size });
    await pipeline(createReadStream(file!.path), res);
  }
}
