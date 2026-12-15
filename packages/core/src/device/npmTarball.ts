// An npm package's tarball, unpacked in pure Node and nothing else: gunzip (node:zlib), a strict
// tar reader (ustar, pax and GNU long names), files written below one folder. What npm publishes is
// regular files and folders under one top folder (`package/`), which is stripped as npm does.
// Anything else refuses the whole tarball: a link (symbolic or hard), a device, a FIFO, an unknown
// entry type, a path that is absolute, climbs (`..`), holds a NUL or a backslash, a header whose
// checksum is wrong, a size past the limits. Nothing is ever executed, no `.bin` link is made, no
// mode beyond rwx for the owner and r-x for the others is kept (no setuid, setgid, sticky).
import { constants as fsConstants } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { join, posix } from "node:path";
import { gunzip } from "node:zlib";
import { promisify } from "node:util";

const gunzipAsync = promisify(gunzip);
const BLOCK = 512;

export interface TarLimits {
  /** Most bytes the decompressed tar may weigh. */
  readonly maxUnpackedBytes: number;
  /** Most entries (files, folders, headers) it may hold. */
  readonly maxEntries: number;
}

export const DEFAULT_TAR_LIMITS: TarLimits = { maxUnpackedBytes: 512 * 1024 * 1024, maxEntries: 50_000 };

export class UnsafeTarballError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeTarballError";
  }
}

export interface TarEntry {
  /** Path inside the package, after the top folder is stripped (posix, never empty). */
  readonly path: string;
  readonly type: "file" | "directory";
  readonly mode: number;
  readonly data: Buffer;
}

function cString(block: Buffer, start: number, length: number): string {
  const slice = block.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString("utf8");
}

function octal(block: Buffer, start: number, length: number, field: string): number {
  const slice = block.subarray(start, start + length);
  // GNU base-256 for large numbers: the first byte's high bit set.
  if (slice[0]! & 0x80) {
    if (slice[0] === 0xff) throw new UnsafeTarballError(`Negative ${field} in a tar header`);
    let value = slice[0]! & 0x7f;
    for (let i = 1; i < slice.length; i++) {
      value = value * 256 + slice[i]!;
      if (!Number.isSafeInteger(value)) throw new UnsafeTarballError(`Oversized ${field} in a tar header`);
    }
    return value;
  }
  const text = cString(block, start, length).trim();
  if (text === "") return 0;
  if (!/^[0-7]+$/.test(text)) throw new UnsafeTarballError(`Malformed ${field} in a tar header`);
  const value = parseInt(text, 8);
  if (!Number.isSafeInteger(value)) throw new UnsafeTarballError(`Oversized ${field} in a tar header`);
  return value;
}

function checksumOk(header: Buffer): boolean {
  const stored = octal(header, 148, 8, "checksum");
  let unsigned = 0;
  let signed = 0;
  for (let i = 0; i < BLOCK; i++) {
    const byte = i >= 148 && i < 156 ? 0x20 : header[i]!;
    unsigned += byte;
    signed += byte > 127 ? byte - 256 : byte;
  }
  return stored === unsigned || stored === signed;
}

function isZeroBlock(block: Buffer): boolean {
  for (let i = 0; i < block.length; i++) if (block[i] !== 0) return false;
  return true;
}

/** Pax extended header records: `<length> <key>=<value>\n`. */
function parsePax(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let at = 0;
  while (at < data.length) {
    if (data[at] === 0) break;
    const space = data.indexOf(0x20, at);
    if (space === -1) throw new UnsafeTarballError("Malformed pax header");
    const length = Number(data.subarray(at, space).toString("ascii"));
    if (!Number.isSafeInteger(length) || length <= space - at + 1 || at + length > data.length) throw new UnsafeTarballError("Malformed pax header");
    const record = data.subarray(space + 1, at + length - 1).toString("utf8");
    const eq = record.indexOf("=");
    if (eq <= 0) throw new UnsafeTarballError("Malformed pax header");
    out[record.slice(0, eq)] = record.slice(eq + 1);
    at += length;
  }
  return out;
}

/**
 * The path below the package folder, or an error for one that could reach out of it. The top folder
 * (`package/`, or whatever single name the publisher's tool used) is stripped, as npm does.
 */
export function safeEntryPath(raw: string): string | null {
  if (raw.includes("\0")) throw new UnsafeTarballError(`Tar entry with a NUL byte in its path`);
  if (raw.includes("\\")) throw new UnsafeTarballError(`Tar entry with a backslash in its path: ${JSON.stringify(raw)}`);
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) throw new UnsafeTarballError(`Tar entry with an absolute path: ${JSON.stringify(raw)}`);
  const parts = raw.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.some((part) => part === "..")) throw new UnsafeTarballError(`Tar entry climbing out of its folder: ${JSON.stringify(raw)}`);
  const inside = parts.slice(1);
  if (!inside.length) return null;
  const path = inside.join("/");
  if (posix.normalize(path) !== path || path.startsWith("../")) throw new UnsafeTarballError(`Tar entry with an unsafe path: ${JSON.stringify(raw)}`);
  return path;
}

/** Every entry of a (decompressed) tar, checked; an unsafe one throws. */
export function readTar(tar: Buffer, limits: TarLimits = DEFAULT_TAR_LIMITS): TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;
  let count = 0;
  let pax: Record<string, string> = {};
  let longName: string | undefined;
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (isZeroBlock(header)) break;
    if (++count > limits.maxEntries) throw new UnsafeTarballError(`Tarball has more than ${limits.maxEntries} entries`);
    if (!checksumOk(header)) throw new UnsafeTarballError("Tar header checksum mismatch");
    const typeflag = String.fromCharCode(header[156]!);
    let size = octal(header, 124, 12, "size");
    if (pax.size !== undefined) {
      if (!/^\d+$/.test(pax.size)) throw new UnsafeTarballError("Malformed pax size");
      size = Number(pax.size);
    }
    const dataStart = offset + BLOCK;
    const dataEnd = dataStart + size;
    if (!Number.isSafeInteger(dataEnd) || dataEnd > tar.length) throw new UnsafeTarballError("Truncated tarball");
    const data = tar.subarray(dataStart, dataEnd);
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    if (typeflag === "x") {
      if (size > 1024 * 1024) throw new UnsafeTarballError("Oversized pax header");
      pax = parsePax(data);
      continue;
    }
    if (typeflag === "g") continue; // global pax header: nothing in it applies to the files' paths
    if (typeflag === "L") {
      if (size > 64 * 1024) throw new UnsafeTarballError("Oversized long name");
      longName = cString(data, 0, data.length);
      continue;
    }

    const magic = header.subarray(257, 263).toString("latin1");
    const prefix = magic.startsWith("ustar") ? cString(header, 345, 155) : "";
    const name = cString(header, 0, 100);
    const raw = pax.path ?? longName ?? (prefix ? `${prefix}/${name}` : name);
    pax = {};
    longName = undefined;

    let type: TarEntry["type"];
    // Old tar tools marked a folder as a regular entry whose name ends in "/": a folder, as node-tar reads it.
    if ((typeflag === "0" || typeflag === "\0") && raw.endsWith("/")) type = "directory";
    else if (typeflag === "0" || typeflag === "\0" || typeflag === "7") type = "file";
    else if (typeflag === "5") type = "directory";
    else if (typeflag === "1") throw new UnsafeTarballError(`Tarball holds a hard link: ${JSON.stringify(raw)}`);
    else if (typeflag === "2") throw new UnsafeTarballError(`Tarball holds a symbolic link: ${JSON.stringify(raw)}`);
    else if (typeflag === "3" || typeflag === "4") throw new UnsafeTarballError(`Tarball holds a device node: ${JSON.stringify(raw)}`);
    else if (typeflag === "6") throw new UnsafeTarballError(`Tarball holds a FIFO: ${JSON.stringify(raw)}`);
    else throw new UnsafeTarballError(`Tarball holds an entry of unknown type ${JSON.stringify(typeflag)}: ${JSON.stringify(raw)}`);

    const path = safeEntryPath(raw);
    if (path === null) continue; // the top folder itself
    const headerMode = octal(header, 100, 8, "mode");
    const mode = type === "directory" ? 0o755 : headerMode & 0o111 ? 0o755 : 0o644;
    entries.push({ path, type, mode, data: type === "file" ? data : Buffer.alloc(0) });
  }
  return entries;
}

/** Decompresses a `.tgz` within the limits (a gzip bomb stops at `maxUnpackedBytes`). */
export async function gunzipTarball(tgz: Buffer, limits: TarLimits = DEFAULT_TAR_LIMITS): Promise<Buffer> {
  try {
    return await gunzipAsync(tgz, { maxOutputLength: limits.maxUnpackedBytes });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ERR_BUFFER_TOO_LARGE") throw new UnsafeTarballError(`Tarball unpacks past ${limits.maxUnpackedBytes} bytes`);
    throw new UnsafeTarballError(`Tarball is not valid gzip: ${(error as Error).message}`);
  }
}

/** Most bytes a package's own `package.json` may weigh (real ones are a few kilobytes). */
export const MAX_PACKAGE_JSON_BYTES = 1024 * 1024;

/**
 * The `package.json` at the top of a package's (verified) tarball, parsed: the package's own word on
 * its name, version and dependencies, which the registry's metadata cannot change.
 */
export function packageJsonOf(entries: readonly TarEntry[]): Record<string, unknown> {
  let found: TarEntry | undefined;
  for (const entry of entries) if (entry.type === "file" && entry.path === "package.json") found = entry; // the last copy, as unpacked
  if (!found) throw new UnsafeTarballError("Tarball has no package.json at its top");
  if (found.data.length > MAX_PACKAGE_JSON_BYTES) throw new UnsafeTarballError(`package.json is larger than ${MAX_PACKAGE_JSON_BYTES} bytes`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(found.data.toString("utf8").replace(/^\uFEFF/, ""));
  } catch {
    throw new UnsafeTarballError("package.json in the tarball is not JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new UnsafeTarballError("package.json in the tarball is not an object");
  return parsed as Record<string, unknown>;
}

/**
 * Writes checked tar entries into `target` (made if missing). The caller hands a folder of its own
 * (a fresh staging folder): files are opened with O_NOFOLLOW and O_EXCL never to write through a
 * link nor over one another, and every path is checked to stay below `target`. A cancellation is
 * read between entries: nothing more is written once `signal` is aborted.
 */
export async function writeTarEntries(entries: readonly TarEntry[], target: string, signal?: AbortSignal): Promise<number> {
  signal?.throwIfAborted();
  await mkdir(target, { recursive: true, mode: 0o755 });
  const written = new Set<string>();
  const made = new Set<string>([""]);
  const ensureDir = async (relative: string) => {
    if (made.has(relative)) return;
    if (written.has(relative)) throw new UnsafeTarballError(`Tar entry is both a file and a folder: ${JSON.stringify(relative)}`);
    await mkdir(join(target, ...relative.split("/")), { recursive: true, mode: 0o755 });
    let at = relative;
    while (at && !made.has(at)) {
      made.add(at);
      at = posix.dirname(at) === "." ? "" : posix.dirname(at);
    }
  };
  for (const entry of entries) {
    signal?.throwIfAborted();
    if (entry.type === "directory") {
      await ensureDir(entry.path);
      continue;
    }
    const parent = posix.dirname(entry.path);
    await ensureDir(parent === "." ? "" : parent);
    if (made.has(entry.path)) throw new UnsafeTarballError(`Tar entry is both a file and a folder: ${JSON.stringify(entry.path)}`);
    // A path published twice (or twice but for case, on a case-insensitive volume): npm keeps the
    // last one; so does this, never through a link (O_NOFOLLOW; and none is ever made here).
    const filePath = join(target, ...entry.path.split("/"));
    const base = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_NOFOLLOW;
    const file = await open(filePath, base | fsConstants.O_EXCL, entry.mode).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
      return open(filePath, base | fsConstants.O_TRUNC, entry.mode);
    });
    try {
      await file.writeFile(entry.data);
      await file.chmod(entry.mode);
    } finally {
      await file.close();
    }
    written.add(entry.path);
  }
  return entries.length;
}

/** Unpacks a package's `.tgz` into `target` (`writeTarEntries`), every entry checked first. */
export async function extractTarball(tgz: Buffer, target: string, limits: TarLimits = DEFAULT_TAR_LIMITS, signal?: AbortSignal): Promise<number> {
  const entries = readTar(await gunzipTarball(tgz, limits), limits);
  return writeTarEntries(entries, target, signal);
}
