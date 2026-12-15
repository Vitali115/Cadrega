import { createWindow, requireCheckNetwork } from "./check-shield";
import { actor } from "./computer";
import {
  BrowserWindow,
  session,
  type NativeImage,
} from "electron";
import { imageFromPath, loadPage, refusePermissions } from "./powers";
import { randomUUID } from "node:crypto";
import type { CoreChannel } from "../../packages/shared/src/desktop-link";
import { helperWork } from "./helper-quiescence";
import type { CanvasPreviewJob } from "../../packages/core/src/canvas-previews";
import type {
  CanvasPosterJob,
  CanvasPosterResult,
} from "../../packages/core/src/canvas-show";
import { abortable } from "../../packages/browser/src/lifetime";
import { VISUAL_CDN } from "../../packages/contracts/src/visual";

/** The long edge of a preview: sharp in the grid's 255 px cards on a 2× screen. */
const EDGE = 640;
const QUALITY = 78;
const LOAD_TIMEOUT = 15000;
/** A render left idle this long gives its window and renderer process back. */
const IDLE = 20000;
const POSTER_QUALITY = 84;
/** Fonts and images first, three seconds at most, then a beat for layout and effects. */
const SETTLE =
  "Promise.race([Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.complete ? 0 : i.decode().catch(() => 0))]), new Promise((r) => setTimeout(r, 3000))]).then(() => new Promise((r) => setTimeout(r, 250))).then(() => 0)";
const MEASURE =
  "Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)";
/** The height once it stops changing: a page drawn by a script (React from a
 * CDN) is empty at load and draws after its modules arrive. 400 ms still, 5 s at most. */
const STABLE =
  "new Promise((done) => { let last = -1, still = 0; const end = performance.now() + 5000; const tick = () => { const n = " +
  "Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)" +
  "; if (n === last) still += 100; else { still = 0; last = n; } if (still >= 400 || performance.now() > end) done(n); else setTimeout(tick, 100); }; tick(); })";
const FRAMES =
  "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 120)))).then(() => 0)";

/**
 * Board previews for the canvas's page gutter and grid view. One hidden offscreen
 * window in a partition of its own, one board at a time, never a slot of the agents'
 * render pool. A board loads at its own size and, once its fonts and images are in,
 * is captured and scaled to a JPEG with a 640 px long edge. PNG and JPEG boards are
 * only scaled, without a window.
 */
export class CanvasPreviewer {
  private window: BrowserWindow | undefined;
  /** Stills for the chat: drawn at 2×, as the timeline shows them on a Retina screen. */
  private posterWindow: BrowserWindow | undefined;
  private readonly partition = session.fromPartition(
    `canvas-preview-${randomUUID()}`,
  );
  private chain: Promise<unknown> = Promise.resolve();
  private jobs = new Map<string, AbortController>();
  private idle: NodeJS.Timeout | undefined;
  private origin = "";
  private closed = false;
  constructor() {
    const p = this.partition;
    refusePermissions(p);
    p.on("will-download", (event) => event.preventDefault());
    // A page reaches nothing but the core that serves it and the CDNs its
    // policy allows (VISUAL_POLICY), a board as a widget.
    p.webRequest.onBeforeRequest((details, callback) => {
      requireCheckNetwork(details.url);
      const url = new URL(details.url);
      callback({
        cancel: !(
          ["data:", "blob:", "about:"].includes(url.protocol) ||
          url.origin === this.origin ||
          (VISUAL_CDN as readonly string[]).includes(url.origin)
        ),
      });
    });
  }
  preview(id: string, job: CanvasPreviewJob): Promise<Buffer> {
    const controller = new AbortController();
    this.jobs.set(id, controller);
    const run = this.chain
      .catch(() => {})
      .then(() => this.capture(job, controller.signal));
    this.chain = run;
    return run.finally(() => this.jobs.delete(id));
  }
  /** A page shown in the chat: its height at a width, and one still per theme. */
  poster(id: string, job: CanvasPosterJob): Promise<CanvasPosterResult> {
    const controller = new AbortController();
    this.jobs.set(id, controller);
    const run = this.chain
      .catch(() => {})
      .then(() => this.still(job, controller.signal));
    this.chain = run;
    return run.finally(() => this.jobs.delete(id));
  }
  cancel(id: string) {
    this.jobs.get(id)?.abort();
  }
  close() {
    this.closed = true;
    for (const job of this.jobs.values()) job.abort();
    this.release();
  }
  private async capture(
    job: CanvasPreviewJob,
    signal: AbortSignal,
  ): Promise<Buffer> {
    if (this.closed) throw new Error("Canvas previewer closed");
    signal.throwIfAborted();
    // A board's image is a file of this Mac (on another Computer the path is that Computer's):
    // powers.ts reads it, and asks; any other board is drawn, a bridge of this Mac's own core.
    const file = job.kind === "image" && /^image\/(png|jpeg)$/.test(job.type) ? imageFromPath(actor(), job.path) : undefined;
    clearTimeout(this.idle);
    try {
      const image = file ?? (await this.page(job, signal));
      if (image.isEmpty()) throw new Error("Empty preview");
      const { width, height } = image.getSize(),
        scale = Math.min(1, EDGE / Math.max(width, height));
      return (
        scale < 1
          ? image.resize({
              width: Math.max(1, Math.round(width * scale)),
              height: Math.max(1, Math.round(height * scale)),
              quality: "good",
            })
          : image
      ).toJPEG(QUALITY);
    } finally {
      this.idle = setTimeout(() => this.release(), IDLE);
    }
  }
  private async still(
    job: CanvasPosterJob,
    signal: AbortSignal,
  ): Promise<CanvasPosterResult> {
    if (this.closed) throw new Error("Canvas previewer closed");
    signal.throwIfAborted();
    clearTimeout(this.idle);
    this.origin = new URL(job.url).origin;
    try {
      const limit = AbortSignal.any([signal, AbortSignal.timeout(LOAD_TIMEOUT)]);
      if (!this.posterWindow || this.posterWindow.isDestroyed()) {
        this.posterWindow = this.offscreen(job.width, job.minHeight, 2);
        // A fresh window has no renderer until it navigates, and CDP waits for one forever.
        await abortable(
          loadPage(actor(), this.posterWindow.webContents, "data:text/html,<html></html>", "own"),
          limit,
        );
      }
      const window = this.posterWindow,
        wc = window.webContents;
      const run = <T>(code: string) =>
        abortable(wc.executeJavaScript(code) as Promise<T>, limit);
      const clamp = (n: number) =>
        Math.max(job.minHeight, Math.min(job.maxHeight, Math.ceil(n)));
      // Libraries that animate their charts in honour reduced motion: the still
      // shows the chart drawn, not halfway there.
      // A block has no card: a page that leaves its background transparent sits
      // on the chat, so its still is taken on the chat's own background
      // (--bg in design.css), dark or light.
      const scheme = async (value: "dark" | "light") => {
        const surface =
          job.surfaces?.[value] ?? (value === "dark" ? "#141414" : "#fafafa");
        const [r, g, b] = [1, 3, 5].map((i) =>
          parseInt(surface.slice(i, i + 2), 16),
        );
        await abortable(
          wc.debugger.sendCommand("Emulation.setDefaultBackgroundColorOverride", {
            color: { r, g, b, a: 1 },
          }),
          limit,
        );
        await abortable(
          wc.debugger.sendCommand("Emulation.setEmulatedMedia", {
            features: [
              { name: "prefers-color-scheme", value },
              { name: "prefers-reduced-motion", value: "reduce" },
            ],
          }),
          limit,
        );
      };
      // As short as a page can be: the document is then exactly as tall as its content.
      window.setContentSize(job.width, job.minHeight);
      if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
      // What the page says went wrong while it loads: the agent gets it back.
      const errors: string[] = [];
      const listen = (_event: unknown, method: string, params: any) => {
        if (errors.length >= 10) return;
        const text =
          method === "Runtime.exceptionThrown"
            ? (params.exceptionDetails?.exception?.description ??
              params.exceptionDetails?.text)
            : method === "Runtime.consoleAPICalled" && params.type === "error"
              ? (params.args ?? [])
                  .map((a: any) => a.value ?? a.description ?? "")
                  .join(" ")
              : method === "Log.entryAdded" && params.entry?.level === "error"
                ? params.entry.text
                : undefined;
        if (text && !errors.includes(String(text).slice(0, 400)))
          errors.push(String(text).slice(0, 400));
      };
      wc.debugger.on("message", listen);
      try {
        await abortable(wc.debugger.sendCommand("Runtime.enable"), limit);
        await abortable(wc.debugger.sendCommand("Log.enable"), limit);
        await scheme("dark");
        await abortable(loadPage(actor(), wc, job.url, "board"), limit);
        await run(SETTLE);
        let height = clamp(await run<number>(STABLE));
        window.setContentSize(job.width, height);
        await run(FRAMES);
        // A layout that follows the viewport settles once at the page's own height.
        const again = clamp(await run<number>(MEASURE));
        if (again !== height) {
          height = again;
          window.setContentSize(job.width, height);
          await run(FRAMES);
        }
        const shot = async () => {
          const image = await abortable(wc.capturePage(undefined, { stayHidden: true }), limit);
          if (image.isEmpty()) throw new Error("Empty poster");
          return image.toJPEG(POSTER_QUALITY);
        };
        const dark = await shot();
        await scheme("light");
        // Two frames for the new colours, and a beat for their transitions.
        await run(
          "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 300)))).then(() => 0)",
        );
        const light = await shot();
        return { height, dark, light, errors };
      } finally {
        wc.debugger.removeListener("message", listen);
        try {
          wc.debugger.detach();
        } catch {}
      }
    } finally {
      this.idle = setTimeout(() => this.release(), IDLE);
    }
  }
  private offscreen(width: number, height: number, scale?: number) {
    const window = createWindow({
      show: false,
      focusable: false,
      skipTaskbar: true,
      hiddenInMissionControl: true,
      width,
      height,
      useContentSize: true,
      webPreferences: {
        session: this.partition,
        offscreen: scale ? { deviceScaleFactor: scale } : true,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    const wc = window.webContents;
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-navigate", (event) => event.preventDefault());
    wc.on("will-redirect", (event) => event.preventDefault());
    wc.on("before-input-event", (event) => event.preventDefault());
    return window;
  }
  private async page(
    job: CanvasPreviewJob,
    signal: AbortSignal,
  ): Promise<NativeImage> {
    this.origin = new URL(job.url).origin;
    if (!this.window || this.window.isDestroyed())
      this.window = this.offscreen(job.width, job.height);
    const window = this.window;
    window.setContentSize(job.width, job.height);
    const limit = AbortSignal.any([signal, AbortSignal.timeout(LOAD_TIMEOUT)]);
    await abortable(loadPage(actor(), window.webContents, job.url, "board"), limit);
    await abortable(window.webContents.executeJavaScript(SETTLE), limit);
    return abortable(window.webContents.capturePage(undefined, { stayHidden: true }), limit);
  }
  private release() {
    clearTimeout(this.idle);
    for (const window of [this.window, this.posterWindow])
      if (window && !window.isDestroyed()) window.destroy();
    this.window = this.posterWindow = undefined;
    void this.partition.clearStorageData().catch(() => {});
    void this.partition.clearCache().catch(() => {});
  }
}

export function connectCanvasPreviewer(
  core: CoreChannel,
  previewer: CanvasPreviewer,
) {
  core.on("message", (message: any) => {
    if (
      message?.type === "canvas.preview.cancel" ||
      message?.type === "canvas.poster.cancel"
    )
      previewer.cancel(message.id);
    if (message?.type === "canvas.poster.request") {
      const reply = (result?: CanvasPosterResult, error?: unknown) => {
        if (core.connected)
          core.send(
            {
              type: "canvas.poster.reply",
              id: message.id,
              height: result?.height,
              dark: result?.dark.toString("base64"),
              light: result?.light.toString("base64"),
              errors: result?.errors,
              error: error ? String(error) : undefined,
            },
            () => {},
          );
      };
      // Counted until answered: the helper is not retired under a poster (helper-quiescence.ts).
      void helperWork.track("canvas poster", previewer.poster(message.id, message.job)).then(
        (result) => reply(result),
        (error) => reply(undefined, error),
      );
      return;
    }
    if (message?.type !== "canvas.preview.request") return;
    const reply = (image?: Buffer, error?: unknown) => {
      if (core.connected)
        core.send(
          {
            type: "canvas.preview.reply",
            id: message.id,
            image: image?.toString("base64"),
            error: error ? String(error) : undefined,
          },
          () => {},
        );
    };
    void helperWork.track("canvas preview", previewer.preview(message.id, message.job)).then(
      (image) => reply(image),
      (error) => reply(undefined, error),
    );
  });
  core.once("exit", () => previewer.close());
  core.once("disconnect", () => previewer.close());
}
