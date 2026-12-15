import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import { app } from "electron";
import { z } from "zod";
import { BROWSER_DOWNLOAD_MAX } from "../../packages/contracts/src/browser-remote";
import { dialogs, type AppHost } from "./app-host";
import type { BrowserObservation } from "./browser-observe";
import { BrowserViewers, doorRoad, trueName, type OpenRoad, type PictureFromPage, type PictureToPage, type SaveDownload, type ViewerShell } from "./browser-viewer";
import type { ChosenWrites } from "./chosen-writes";
import { actor, dialogMessage } from "./computer";
import { saveFromComputer } from "./powers";

/**
 * Delivery 3, the viewer's stream wired into this Mac's helper for that Computer (shell-host.ts
 * touches it by a few lines): the viewers on the observation, the page's road (`shell.picture`, one
 * IPC channel, from the surface's own main frame only), and «Salva qui…»: this Mac's save panel as a
 * sheet of the helper (app-host.ts `dialogs.save`, through ShellHost.modal: never in the background),
 * saying where the file comes from (computer.ts `dialogMessage`), the write counted by the quit's
 * chosen writes, the download fetched by its id on its own road and written by powers.ts
 * (`saveFromComputer`, `files.chosen`): bounded, whole or not at all.
 */

const box = z.object({ x: z.number(), y: z.number(), width: z.number().nonnegative(), height: z.number().nonnegative() });
const side = z.number().int().positive().max(8192);
const fromPage = z.discriminatedUnion("op", [
  z.object({ op: z.literal("open"), row: z.string().regex(/^[0-9a-f-]{36}$/), width: side, height: side }),
  z.object({ op: z.literal("size"), width: side, height: side }),
  z.object({ op: z.literal("ack"), frameId: z.number().int().nonnegative(), skipped: z.boolean().optional() }),
  z.object({ op: z.literal("box"), box: box.nullable(), css: z.object({ width: z.number().positive(), height: z.number().positive() }).nullable() }),
  z.object({ op: z.literal("save"), downloadId: z.string().min(1).max(200) }),
  z.object({ op: z.literal("close") }),
  z.object({ op: z.literal("retry") }),
  z.object({ op: z.literal("reload") }),
]);

/** The page's word, when it is one. */
export const pictureFromPage = (raw: unknown): PictureFromPage | null => {
  const parsed = fromPage.safeParse(raw);
  return parsed.success ? (parsed.data as PictureFromPage) : null;
};

/** The viewers of this helper, on its observation and the window's door; downloads offered and saved when the helper gives its sheet and its chosen writes. */
export function viewersFor(observation: BrowserObservation, url: string, token: string, saving?: { host: AppHost; writes: ChosenWrites }, shell?: ViewerShell): BrowserViewers {
  const road = doorRoad(url, token);
  const viewers = new BrowserViewers(observation, road, undefined, saving ? saveDownload(road, saving.writes, (name) => savePanel(saving.host, name), write) : undefined, shell);
  if (saving) observation.onDownload((offer) => viewers.offer(offer));
  return viewers;
}

/** This Mac's save panel, as a sheet of the helper, in this Mac's Downloads first, saying where the file comes from. */
async function savePanel(host: AppHost, name: string): Promise<string | null> {
  const message = dialogMessage(actor(), { save: true });
  const chosen = await dialogs.save(host, {
    defaultPath: join(app.getPath("downloads"), name),
    properties: ["createDirectory", "showOverwriteConfirmation"],
    ...(message ? { message } : {}),
  });
  return chosen.canceled || !chosen.filePath ? null : chosen.filePath;
}

const write: Write = (path, first, rest, length, limit, admit) => saveFromComputer(actor(), path, first, rest, length, limit, admit);
type Write = (path: string, first: Uint8Array, rest: AsyncIterable<Uint8Array>, length: number | null, limit: number, admit: () => void) => Promise<"saved" | "large" | "failed">;

/** A download's name as a file name here: its last part, nothing that climbs, hides or lies (browser-viewer.ts `trueName`). */
export function fileName(name: string) {
  const base = basename(trueName(name).replace(/\\/g, "/")).replace(/:/g, "_").replace(/^\.+/, "");
  return base.slice(0, 200) || "download";
}

/** A download's road that sends nothing for this long is let go: the save is said stalled, nothing left behind. */
export const DOWNLOAD_IDLE_MS = 30_000;

/** The road's bytes as they come, ended with an error after `ms` without any (`stalled` is then called). */
export async function* idleBounded(source: AsyncIterable<Uint8Array>, ms: number, stalled: () => void): AsyncGenerator<Uint8Array> {
  const it = source[Symbol.asyncIterator]();
  for (;;) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = it.next();
    next.catch(() => {});
    const got = await Promise.race([next, new Promise<"idle">((resolve) => (timer = setTimeout(() => resolve("idle"), ms)))]);
    clearTimeout(timer);
    if (got === "idle") {
      stalled();
      throw new Error("the download's road sent nothing for too long");
    }
    if (got.done) return;
    yield got.value;
  }
}

/**
 * «Salva qui…»: the place chosen first (nothing is fetched for a cancelled panel), then the bytes on
 * the download's own road, written by `write` (powers.ts). Over the bound before anything is fetched
 * when the offer or the road says so.
 */
export function saveDownload(
  road: OpenRoad,
  writes: Pick<ChosenWrites, "run">,
  choose: (name: string) => Promise<string | null>,
  write: Write,
  idle = DOWNLOAD_IDLE_MS,
): SaveDownload {
  return (offer, said) => {
    const outcome = (o: Extract<PictureToPage, { t: "saved" }>["outcome"], path?: string) => said({ t: "saved", downloadId: offer.downloadId, outcome: o, ...(path ? { path } : {}) });
    if (offer.size !== null && offer.size > BROWSER_DOWNLOAD_MAX) return outcome("large");
    void writes
      .run(`download:${offer.downloadId}`, async (admit, rename, check) => {
        const path = await choose(fileName(offer.name));
        if (!path) return outcome("cancelled");
        rename(path);
        check();
        const opened = await road({ mode: "download", stream: randomUUID(), conversationId: offer.conversationId, pageId: offer.pageId, downloadId: offer.downloadId });
        if (!opened.ok) return outcome("failed");
        const announced = Number(opened.headers["content-length"] ?? NaN);
        if (Number.isFinite(announced) && announced > BROWSER_DOWNLOAD_MAX) {
          opened.socket.destroy();
          return outcome("large");
        }
        let stalled = false;
        const bytes = idleBounded(opened.socket, idle, () => {
          stalled = true;
          opened.socket.destroy();
        });
        const done = await write(path, opened.head, bytes, Number.isFinite(announced) ? announced : null, BROWSER_DOWNLOAD_MAX, admit);
        opened.socket.destroy();
        outcome(stalled ? "stalled" : done, done === "saved" ? path : undefined);
      })
      .catch(() => outcome("failed"));
  };
}

interface Sender {
  send(channel: string, message: unknown): void;
  isDestroyed(): boolean;
  once(event: "destroyed", listener: () => void): unknown;
}

/** The page's road: `shell.picture` from a viewer page's main frame; its going ends its stream. */
export function listenPictures(
  ipc: { on(channel: string, listener: (event: { sender: Sender; senderFrame: unknown }, raw: unknown) => void): unknown },
  viewers: BrowserViewers,
  surfaceOf: (sender: Sender) => { id: string; mainFrame: unknown } | undefined,
) {
  const surfaces = new WeakMap<Sender, string>();
  ipc.on("shell.picture", (event, raw) => {
    const surface = surfaceOf(event.sender);
    if (!surface || event.senderFrame !== surface.mainFrame) return;
    const message = pictureFromPage(raw);
    if (!message) return;
    const sender = event.sender;
    const was = surfaces.get(sender);
    if (was !== surface.id) {
      if (was) viewers.gone(was);
      else sender.once("destroyed", () => viewers.gone(surfaces.get(sender) ?? surface.id));
      surfaces.set(sender, surface.id);
    }
    viewers.fromPage(surface.id, message, (m: PictureToPage) => {
      if (!sender.isDestroyed()) sender.send("shell.picture", m);
    });
  });
}
