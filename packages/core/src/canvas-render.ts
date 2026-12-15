import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  CanvasVisualResult,
  CanvasVisualService,
} from "../../contracts/src/canvas-tools";
import type { CanvasPreviewRender } from "./canvas-previews";
import type { CanvasPosterRender, CanvasPosterResult } from "./canvas-show";
import type { DesktopLink } from "../../shared/src/desktop-link";
/** Render capability travels only over the trusted desktop link. */
export function canvasRenderBridge(
  link: DesktopLink,
  origin: () => string,
  assetKey: string,
  evidenceRoot: string,
): CanvasVisualService {
  const pending = new Map<
    string,
    { resolve(value: CanvasVisualResult): void; reject(error: Error): void }
  >();
  link.onMessage((message: any) => {
    if (message?.type !== "canvas.render.reply") return;
    const request = pending.get(message.id);
    if (message.error) request?.reject(new Error(message.error));
    else request?.resolve(message.result);
  });
  link.onDown(() => {
    for (const request of pending.values())
      request.reject(new Error("Canvas renderer disconnected"));
    pending.clear();
  });
  return async (artifact, options, signal) => {
    signal.throwIfAborted();
    const id = randomUUID();
    let cancel!: () => void;
    const result = await new Promise<CanvasVisualResult>((resolve, reject) => {
      const timer = setTimeout(() => cancel(), 45000);
      const done = () => {
        clearTimeout(timer);
        pending.delete(id);
        signal.removeEventListener("abort", cancel);
      };
      cancel = () => {
        link.post({ type: "canvas.render.cancel", id });
        done();
        reject(
          new Error(
            signal.aborted
              ? "Canvas render cancelled"
              : "Canvas render timed out",
          ),
        );
      };
      pending.set(id, {
        resolve(value) {
          done();
          resolve(value);
        },
        reject(error) {
          done();
          reject(error);
        },
      });
      signal.addEventListener("abort", cancel, { once: true });
      link
        .send({
          type: "canvas.render.request",
          id,
          request: { artifact, options, origin: origin(), assetKey },
        })
        .catch((error) => pending.get(id)?.reject(error));
    });
    if (result.image) {
      await mkdir(evidenceRoot, { recursive: true, mode: 0o700 });
      const path = join(evidenceRoot, id + ".png");
      await writeFile(path, Buffer.from(result.image, "base64"), {
        mode: 0o600,
      });
      result.screenshotPath = path;
    }
    return result;
  };
}

/** Board previews go to the desktop's previewer over the same channel, in a queue
 * of their own: they never take a slot from the agents' renders. */
export function canvasPreviewBridge(link: DesktopLink): CanvasPreviewRender {
  const pending = new Map<
    string,
    { resolve(value: Buffer): void; reject(error: Error): void }
  >();
  link.onMessage((message: any) => {
    if (message?.type !== "canvas.preview.reply") return;
    const request = pending.get(message.id);
    if (message.error || !message.image)
      request?.reject(new Error(message.error ?? "No preview"));
    else request?.resolve(Buffer.from(message.image, "base64"));
  });
  link.onDown(() => {
    for (const request of pending.values())
      request.reject(new Error("Canvas previewer disconnected"));
    pending.clear();
  });
  return (job, signal) =>
    new Promise<Buffer>((resolve, reject) => {
      signal.throwIfAborted();
      const id = randomUUID();
      const done = () => {
        pending.delete(id);
        signal.removeEventListener("abort", cancel);
      };
      const cancel = () => {
        link.post({ type: "canvas.preview.cancel", id });
        done();
        reject(new Error("Canvas preview cancelled or timed out"));
      };
      pending.set(id, {
        resolve(value) {
          done();
          resolve(value);
        },
        reject(error) {
          done();
          reject(error);
        },
      });
      signal.addEventListener("abort", cancel, { once: true });
      link.send({ type: "canvas.preview.request", id, job }).catch((error) => pending.get(id)?.reject(error));
    });
}

/** Stills of the pages shown in the chat, from the same previewer and queue:
 * one window, one page at a time, never a slot of the agents' renders. */
export function canvasPosterBridge(link: DesktopLink): CanvasPosterRender {
  const pending = new Map<
    string,
    { resolve(value: CanvasPosterResult): void; reject(error: Error): void }
  >();
  link.onMessage((message: any) => {
    if (message?.type !== "canvas.poster.reply") return;
    const request = pending.get(message.id);
    if (message.error || !message.dark || !message.light)
      request?.reject(new Error(message.error ?? "No poster"));
    else
      request?.resolve({
        height: Number(message.height),
        dark: Buffer.from(message.dark, "base64"),
        light: Buffer.from(message.light, "base64"),
        errors: Array.isArray(message.errors)
          ? message.errors.slice(0, 10).map(String)
          : [],
      });
  });
  link.onDown(() => {
    for (const request of pending.values())
      request.reject(new Error("Canvas previewer disconnected"));
    pending.clear();
  });
  return (job, signal) =>
    new Promise<CanvasPosterResult>((resolve, reject) => {
      signal.throwIfAborted();
      const id = randomUUID();
      const timer = setTimeout(() => cancel(), 30000);
      const done = () => {
        clearTimeout(timer);
        pending.delete(id);
        signal.removeEventListener("abort", cancel);
      };
      const cancel = () => {
        link.post({ type: "canvas.poster.cancel", id });
        done();
        reject(new Error("Canvas poster cancelled or timed out"));
      };
      pending.set(id, {
        resolve(value) {
          done();
          resolve(value);
        },
        reject(error) {
          done();
          reject(error);
        },
      });
      signal.addEventListener("abort", cancel, { once: true });
      link.send({ type: "canvas.poster.request", id, job }).catch((error) => pending.get(id)?.reject(error));
    });
}
