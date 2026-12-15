import type { ChosenWrites } from "./chosen-writes";
import { zoomCommand, type ZoomCommand } from "../renderer/src/appZoom";
// The chat's images on disk, for the image viewer's «Apri» menu, its download
// button and the Media tab's ⋯: kept by the core under <userData>/attachments
// (packages/core/src/attachments.ts), addressed here only by their id. What acts
// on this Mac (the file, its apps, the Finder) is powers.ts's.
import { actor } from "./computer";
import {
  app,
  ipcMain,
  type IpcMainInvokeEvent,
  type WebContents,
} from "electron";
import { join } from "node:path";
import { dialogs, type AppHost } from "./app-host";
import { appsForFile, attachmentFile, copyToChosen, openPath, openWithApp, revealPath } from "./powers";

/** The app pages whose image viewer is open. */
const viewing = new WeakSet<WebContents>();
export function zoomViewer(contents: WebContents, command: ZoomCommand) {
  if (!viewing.has(contents)) return false;
  contents.send("image-viewer.zoom", command);
  return true;
}

/** The viewer owns its keys in every app page. Only the standalone window
 * supplies a handler for the app itself, leaving surface shortcuts to GPUI. */
export function watchViewerZoom(contents: WebContents, standalone?: (command: ZoomCommand) => void) {
  contents.on("did-navigate", () => viewing.delete(contents));
  contents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || !(input.meta || input.control) || input.alt) return;
    const command = zoomCommand(input.key);
    if (command === null) return;
    if (standalone) standalone(command);
    else if (!zoomViewer(contents, command)) return;
    event.preventDefault();
  });
}

export function installMediaFiles(host: () => AppHost | undefined, writes: ChosenWrites) {
  const allowed = (event: IpcMainInvokeEvent) => !!host()?.owns(event.sender);
  ipcMain.on("image-viewer.open", (event, open: unknown) => {
    if (!host()?.owns(event.sender)) return;
    if (open === true) viewing.add(event.sender);
    else viewing.delete(event.sender);
  });
  /** The apps macOS offers for the image, the default first, with their icons. */
  // Apps installed where apps live, not helpers bundled in caches and tools.
  const home = app.getPath("home");
  const installed = (path: string) =>
    ["/Applications/", "/System/Applications/", `${home}/Applications/`].some(
      (root) => path.startsWith(root),
    );
  const apps = async (path: string) =>
    Promise.all(
      appsForFile(actor(), path)
        .filter((a) => a.default || installed(a.path))
        .map(async (a) => ({
          id: a.path,
          name: a.name,
          default: a.default,
          icon: a.icon,
        })),
    );
  ipcMain.handle("media.apps", async (event, id: unknown) =>
    allowed(event) ? attachmentFile(actor(), id).then(apps, () => []) : [],
  );
  ipcMain.handle("media.open", async (event, id: unknown, appPath: unknown) => {
    if (!allowed(event)) return;
    const file = await attachmentFile(actor(), id);
    if (appPath === undefined || appPath === null) return openPath(actor(), file);
    // Only an app macOS itself offers for this file.
    if (!appsForFile(actor(), file).some((a) => a.path === appPath))
      throw new Error("Applicazione non disponibile");
    await openWithApp(actor(), appPath as string, file);
  });
  ipcMain.handle("media.reveal", async (event, id: unknown) => {
    if (!allowed(event)) return;
    revealPath(actor(), await attachmentFile(actor(), id));
  });
  ipcMain.handle("media.saveAs", async (event, id: unknown) => {
    const pages = host();
    if (!allowed(event) || !pages) return null;
    return writes.run(String(id), async (admit, rename, check) => {
      const file = await attachmentFile(actor(), id);
      rename(file);
      check();
      const result = await dialogs.save(pages, {
        defaultPath: join(app.getPath("downloads"), file.split("/").at(-1)!),
        properties: ["createDirectory", "showOverwriteConfirmation"],
      });
      if (result.canceled || !result.filePath) return null;
      rename(result.filePath);
      check();
      await copyToChosen(actor(), file, result.filePath, admit);
      return result.filePath;
    });
  });
  ipcMain.handle("media.path", async (event, id: unknown) =>
    allowed(event) ? attachmentFile(actor(), id).catch(() => null) : null,
  );
}
