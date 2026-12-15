import type { Client } from "@cadrega/client";
import {
  formatBytes,
  INLINE_IMAGE_MAX_BYTES,
  INLINE_IMAGE_MAX_EDGE,
  INLINE_IMAGE_TYPES,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  MAX_MESSAGE_ATTACHMENT_BYTES,
  type Attachment,
} from "@cadrega/contracts";

/**
 * A file to attach and, in the desktop app, where it lives: the core then
 * copies (or clones) it from disk instead of receiving it over HTTP.
 */
export interface AttachSource {
  file: File;
  path?: string;
}

export const ATTACHMENT_LIMITS = `Attachments: up to ${MAX_ATTACHMENTS} files, ${formatBytes(MAX_ATTACHMENT_BYTES)} per file and ${formatBytes(MAX_MESSAGE_ATTACHMENT_BYTES)} per message.`;

/** Pasted text this long becomes a file, as in T3 Code; ⇧⌘V / Ctrl+Shift+V keeps it text. */
export const PASTED_TEXT_FILE_CHARS = 32_000;
/** The message text limit of run.start and the queue. */
export const MAX_MESSAGE_CHARS = 100_000;

/** A window on another Computer: its files are on this Mac, the core on that one. */
export const onAnotherComputer = () => {
  try {
    return !!window.cadregaDesktop?.computer;
  } catch {
    return false;
  }
};

const desktopPath = (file: File) => {
  try {
    // A path of this Mac means nothing on another Computer: no path, the bytes go.
    if (onAnotherComputer()) return undefined;
    return window.cadregaDesktop?.pathForFile?.(file) || undefined;
  } catch {
    return undefined;
  }
};
const isImageFile = (file: File) => file.type.startsWith("image/");

/**
 * The files a paste carries. Chromium already turns a Finder or Explorer copy
 * into the real files (without their icon or names as text), and the desktop
 * bridge knows their paths. Text wins over a picture of itself: cells copied
 * from a spreadsheet arrive as text plus a rendering of them.
 */
export function clipboardSources(data: DataTransfer): AttachSource[] {
  const files = [...data.files];
  if (!files.length)
    for (const item of data.items)
      if (item.kind === "file") {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
  const text = !!data.getData("text/plain").trim();
  return files
    .filter((file) => !(text && isImageFile(file)))
    .map((file) => ({ file, path: desktopPath(file) }));
}

/** Dropped files, and dropped folders as paths to mention (desktop only). */
export function dropSources(data: DataTransfer) {
  const sources: AttachSource[] = [],
    folders: string[] = [];
  let unnamedFolders = 0;
  const items = [...data.items].filter((item) => item.kind === "file");
  if (!items.length)
    for (const file of data.files) sources.push({ file, path: desktopPath(file) });
  for (const item of items) {
    const file = item.getAsFile();
    if (!file) continue;
    if (item.webkitGetAsEntry?.()?.isDirectory) {
      const path = desktopPath(file);
      if (path) folders.push(path);
      else unnamedFolders++;
      continue;
    }
    sources.push({ file, path: desktopPath(file) });
  }
  return { sources, folders, unnamedFolders };
}

/** Puts one source in the attachment store. */
export async function storeSource(
  client: Client,
  source: AttachSource,
  signal?: AbortSignal,
): Promise<Attachment> {
  const transport = client.transport;
  // Importing by path is for this Mac's own core only (core-routes.ts, attachments.import): a
  // window on another Computer reads the file here and sends its bytes (attachments.upload).
  if (source.path && transport.importPath && !onAnotherComputer())
    try {
      return await transport.importPath(source.path, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      // A path the core cannot read (a remote core, a sandbox): send bytes.
    }
  if (!transport.upload) throw new Error("File uploads unavailable");
  return transport.upload(source.file, signal);
}

/** Originals under this size that already fit are sent as they are. */
const REENCODE_BYTES = 1_500_000;
/** Larger "images" are not decoded in the page; the agent opens them by path. */
const MAX_DECODE_BYTES = 200 * 1024 * 1024;

/**
 * A provider-sized copy of an image, or null when the original already fits
 * or cannot be decoded here (HEIC, for instance): providers then inline the
 * original if it fits, and otherwise tell the agent to open it by path.
 */
export async function inlineCopy(blob: Blob, type: string): Promise<Blob | null> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    return null;
  }
  try {
    const edge = Math.max(bitmap.width, bitmap.height);
    if (
      (INLINE_IMAGE_TYPES as readonly string[]).includes(type) &&
      edge <= INLINE_IMAGE_MAX_EDGE &&
      blob.size <= REENCODE_BYTES
    )
      return null;
    let scale = Math.min(1, INLINE_IMAGE_MAX_EDGE / edge);
    for (const quality of [0.9, 0.82, 0.74, 0.66, 0.6]) {
      const width = Math.max(1, Math.floor(bitmap.width * scale)),
        height = Math.max(1, Math.floor(bitmap.height * scale));
      const canvas = new OffscreenCanvas(width, height);
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0, width, height);
      const copy = await canvas.convertToBlob({ type: "image/webp", quality });
      if (
        copy.size <= INLINE_IMAGE_MAX_BYTES &&
        (INLINE_IMAGE_TYPES as readonly string[]).includes(copy.type)
      )
        return copy;
      scale *= 0.8;
    }
    return null;
  } finally {
    bitmap.close();
  }
}

/** Derives and stores the inline copy of an image attachment; never fails the attach. */
export async function prepareInline(
  client: Client,
  attachment: Attachment,
  source?: Blob,
  signal?: AbortSignal,
) {
  const transport = client.transport;
  if (
    !attachment.type.startsWith("image/") ||
    attachment.size > MAX_DECODE_BYTES ||
    !transport.uploadInline
  )
    return;
  try {
    const blob =
      source ??
      (transport.attachmentURL
        ? await (await fetch(transport.attachmentURL(attachment.id), { signal })).blob()
        : null);
    if (!blob) return;
    const copy = await inlineCopy(blob, attachment.type);
    if (copy) await transport.uploadInline(attachment.id, copy, signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    // The original remains attached; the agent reads it by path.
  }
}
