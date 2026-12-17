import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { ItemDetail, MediaRef } from "@cadrega/contracts";
import { imageHeader } from "./images";
import type { MediaSink, ProviderContext } from "./types";

/** Read Markdown, not snippets of Markdown in code, quotes escaped with a backslash or raw HTML. */
async function imageSources(text: string) {
  const { fromMarkdown } = await import("mdast-util-from-markdown");
  const root = fromMarkdown(text);
  type Child = (typeof root.children)[number];
  const definitions = new Map<string, string>();
  const images: { url?: string; identifier?: string }[] = [];
  function visit(node: Child) {
    if (node.type === "image" || node.type === "imageReference") images.push(node);
    else if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    else if ("children" in node) node.children.forEach(visit);
  }
  root.children.forEach(visit);
  return new Set(images.map((i) => i.url ?? definitions.get(i.identifier!)));
}

/** A file reference, never a network request. No matching by basename. */
function imagePath(cwd: string, src: string) {
  try {
    const path = /^file:\//i.test(src)
      ? fileURLToPath(src)
      : decodeURIComponent(src.split(/[?#]/, 1)[0]!);
    if (!/\.(?:png|jpe?g|gif|webp)$/i.test(path) || /[\0-\x1f\\]|^\/\/|^[a-z][a-z\d.+-]*:/i.test(path)) return;
    if (path.split("/").includes("..")) return;
    return resolve(cwd, path);
  } catch {
    return;
  }
}

/**
 * A picture the provider only named (for example one just written by a command). Stay inside
 * the chat's own visible files. No directory links or final symlink, devices or unbounded
 * reads. Check the same open file we copy, including its type and dimensions.
 */
async function keepLocal(cwd: string, path: string, sink: MediaSink, remaining: number): Promise<MediaRef | undefined> {
  const rel = relative(cwd, path);
  if (!rel || isAbsolute(rel) || rel.split(sep).some((part) => part.startsWith("."))) return;
  const root = await realpath(cwd);
  const info = await lstat(path);
  if (!info.isFile() || !info.size || info.size > remaining || (await realpath(path)) !== resolve(root, rel)) return;
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await file.stat();
    if (opened.dev !== info.dev || opened.ino !== info.ino || opened.size !== info.size) return;
    const bytes = Buffer.alloc(info.size);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== bytes.length) return;
    const header = imageHeader(bytes);
    if (!header?.width || !header.height || header.width * header.height > 50_000_000) return;
    const stored = await sink.bytes(bytes, basename(path));
    if (stored) return { ...stored, origin: "agent", action: "read" };
  } finally {
    await file.close();
  }
}

/**
 * Bind only what the answer explicitly embeds. A tool's read stays on its activity. The
 * answer reuses that id only for the very same path. Neither client opens a path for pixels.
 */
export async function replyImages(context: ProviderContext, text: string, items: Iterable<{ detail: ItemDetail; media?: Set<string> }>) {
  const { media, cwd, attachments, signal } = context;
  const out: MediaRef[] = [];
  if (!media || !isAbsolute(cwd)) return out;
  const paths = new Map<string, MediaRef>();
  for (const { detail, media: blocks } of items) {
    if (detail.media?.length !== 1 || detail.agent || detail.parentItemId) continue;
    const files = detail.activity?.files;
    const block = blocks?.size === 1 ? [...blocks][0] : undefined;
    const source = block?.startsWith("path:") ? block.slice(5) : files?.length === 1 ? files[0].path : undefined;
    if (!source) continue;
    const path = resolve(cwd, source);
    // A generation followed by a view of its file should appear just once.
    const image = detail.media[0];
    if (image.action === "generated" || paths.get(path)?.action !== "generated") paths.set(path, image);
  }
  for (const { path, id, type, name, size } of attachments ?? []) {
    if (!paths.has(path)) paths.set(path, { id, type, name, size, origin: "user", action: "read" });
  }
  let remaining = 32 * 1024 * 1024;
  let attempts = 0;
  for (const src of await imageSources(text)) {
    if (signal.aborted || attempts >= 12) break;
    if (!src || Buffer.byteLength(src) > 1024) continue;
    const path = imagePath(cwd, src);
    if (!path) continue;
    attempts++;
    let image = paths.get(path);
    if (!image) {
      image = await keepLocal(cwd, path, media, remaining).catch(() => undefined);
      if (!image) continue;
      paths.set(path, image);
      remaining -= image.size;
    }
    if (/^image\/(png|jpeg|gif|webp)$/.test(image.type)) out.push({ ...image, src });
  }
  return out;
}
