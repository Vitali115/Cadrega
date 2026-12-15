import { basename, extname } from "node:path";
import { json } from "./activity";
import type { MediaRef } from "@cadrega/contracts";
import type { TurnEmitter } from "./types";

/** An image inside a provider's result: base64 bytes and the declared type. */
export interface ImageSource {
  data: string;
  type?: string;
}

/** The image a data URL holds: its declared type and base64 bytes. */
export const dataURL = (url: unknown): ImageSource | null => {
  const m =
    typeof url === "string" &&
    /^data:(image\/[a-z0-9.+-]+);base64,/i.exec(url.slice(0, 100));
  return m ? { type: m[1]!.toLowerCase(), data: url.slice(m[0].length) } : null;
};

/**
 * The image in one content block, in the shapes the protocols document:
 * Anthropic `{type:"image", source:{type:"base64", media_type, data}}`, MCP and
 * ACP `{type:"image", data, mimeType}`, OpenAI `input_image`/`image_url` data
 * URLs. Never a guess from a string that only looks like base64.
 */
export function imageOf(block: any): ImageSource | null {
  if (!block || typeof block !== "object") return null;
  if (block.type === "image") {
    if (
      block.source?.type === "base64" &&
      typeof block.source.data === "string"
    )
      return { data: block.source.data, type: block.source.media_type };
    if (typeof block.data === "string")
      return { data: block.data, type: block.mimeType ?? block.mime_type };
    return null;
  }
  if (block.type === "inputImage" || block.type === "input_image")
    return dataURL(block.imageUrl ?? block.image_url);
  if (block.type === "image_url")
    return dataURL(block.image_url?.url ?? block.image_url);
  return null;
}

/**
 * A result's images, in order, and what remains of it without their bytes: its
 * text when every other block is text, otherwise its JSON with each image named
 * in place. Null when the result holds no image, so callers keep their output.
 */
export function splitImages(
  content: unknown,
  name: (index: number, count: number, type?: string) => string,
): { images: { source: ImageSource; name: string }[]; rest: string } | null {
  if (!Array.isArray(content)) return null;
  const found = content.map(imageOf),
    count = found.filter(Boolean).length;
  if (!count) return null;
  const images: { source: ImageSource; name: string }[] = [];
  const rest = content.map((block, i) => {
    const source = found[i];
    if (!source) return block;
    images.push({ source, name: name(images.length, count, source.type) });
    return { type: "image", file: images.at(-1)!.name };
  });
  const others = content.filter((_, i) => !found[i]);
  return {
    images,
    rest: others.every(
      (b: any) => b?.type === "text" && typeof b.text === "string",
    )
      ? others.map((b: any) => b.text).join("\n\n")
      : json(rest),
  };
}

const EXTENSIONS: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
};
/** A file name for an image that came without one: the file it was read from,
 * else the tool that returned it, numbered when a result holds several. */
export function imageName(
  from: string | undefined,
  index: number,
  count: number,
  type?: string,
) {
  const file = from && /[\\/]|\.\w+$/.test(from) ? basename(from) : undefined;
  if (file && extname(file) && count === 1) return file;
  const stem =
    (file
      ? file.slice(0, file.length - extname(file).length)
      : from?.split("__").at(-1)
    )
      ?.replace(/[^\w.-]+/g, "-")
      .slice(0, 80) || "image";
  return `${stem}${count > 1 ? `-${index + 1}` : ""}${EXTENSIONS[type ?? ""] ?? ".png"}`;
}

/**
 * Keeps the images of a tool's result on its activity: a file it read keeps
 * that file's name (and the person's attachment its id), anything else is an
 * image the tool made. Returns the output that remains, possibly empty, or
 * null when nothing was kept and the caller writes its output as before.
 */
export function keepResultImages(
  emit: TurnEmitter,
  key: string,
  content: unknown,
  action: MediaRef["action"] = "created",
): string | null {
  const activity = emit.items.get(key)?.detail.activity,
    path = activity?.files?.[0]?.path || undefined;
  const split = splitImages(content, (i, n, type) =>
    imageName(path ?? activity?.tool, i, n, type),
  );
  if (!split) return null;
  const kept = emit.media(
    key,
    split.images.map(({ source, name }, i) => ({
      block: `result:${i}`,
      keep: (sink) =>
        sink.bytes(
          Buffer.from(source.data, "base64"),
          name,
          action === "read" ? path : undefined,
        ),
    })),
    action,
  );
  return kept ? split.rest : null;
}
