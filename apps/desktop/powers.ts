import { t } from "@cadrega/i18n";
import { refusedInBackground } from "./background";
import { isShielded, nativeInteraction, neutralizeCheck, relayPairedShieldExit, failShield, refusePermissions } from "./check-shield";
import { SaveDrafts } from "../../packages/workspace/src/save-drafts";
import {
  app,
  clipboard,
  globalShortcut,
  nativeImage,
  session,
  shell,
  systemPreferences,
  type DownloadItem,
  type Session,
  type WebContents,
} from "electron";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { accessSync, chmodSync, createReadStream, realpathSync, closeSync, constants as fsConstants, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, renameSync, rmSync, statSync, watch } from "node:fs";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { access, copyFile, open as openFile, readdir, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from "node:path";
import { folderIdentity, hold, identityOf, publishExclusive, removeHeld, republish, stillHeld, type Held } from "../../packages/shared/src/held";
import { workspaceFiles } from "../../packages/browser/src/upload";
import { finishOpenForgets, forgetComputer } from "../../packages/connect/src/forget";
import { SCREEN_VIEWER_APP } from "../../packages/connect/src/code-identity";
import { own, screenViewing } from "../../packages/shared/src/processes";
import { isEntryPoint } from "../../packages/shared/src/entry-points";
import { granted, localOnly, need, needNow, type Actor, type Power } from "./computer";
import { holdComputerWindow } from "../../packages/connect/src/computer-locks";
import { CORE_READY_PREFIX } from "../../packages/contracts/src/shell";
import { BROKER_READY_PREFIX, brokerReadySchema } from "../../packages/connect/src/control-protocol";
import { fileManagerName, launchPlan, programCandidates, type Opener } from "./openers";
import { connectClientArguments, readClientReady, standaloneComputerLaunch, type ClientReady } from "./standalone";

/**
 * The helper's means of acting on this Mac, and the only place that holds them (docs/connect.md,
 * «Cosa passa e dove si controlla», rule 2): its files and apps, its default browser, a window's
 * page, a download, the microphone and the clipboard's permissions, global shortcuts. Each
 * operation takes the actor it acts for and asks the table of powers (computer.ts) for it as its
 * first statement, whoever calls it: a page's IPC, the shell's own request, a restored workspace.
 * Everything else in apps/desktop calls these; connect-rules.test.ts fails when something else
 * reaches the raw means.
 */

// ---- Files and folders of this Mac: the `files` row (refused for a Computer, whose files are there).

/** Only this desktop's install and its private staging area can be used to update it. */
export function updateFile(who: Actor, path: string, writableParent = false) {
  localOnly("Aggiornare Cadrega", who);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("Invalid update file");
  if (writableParent) accessSync(dirname(path), fsConstants.W_OK | fsConstants.X_OK);
  return { path: realpathSync(path), size: stat.size, changed: stat.ctimeMs, inode: stat.ino };
}

export function updateRoot(who: Actor, dataDir: string) {
  localOnly("Aggiornare Cadrega", who);
  return realpathSync(dataDir);
}

export async function verifyUpdateFile(who: Actor, path: string, sha256: string) {
  localOnly("Aggiornare Cadrega", who);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (!timingSafeEqual(hash.digest(), Buffer.from(sha256, "hex"))) throw new Error("Staged update SHA-256 mismatch");
}

// Run under Electron as Node. Only argv carries paths. A private directory on the
// destination filesystem keeps rename atomic even when staging lives on another disk.
export const APPIMAGE_INSTALL = `
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const [parent, image, staged, expected] = process.argv.slice(1);
(async () => {
  const deadline = Date.now() + 30000;
  for (;;) {
    try { process.kill(Number(parent), 0); }
    catch (error) { if (error.code === "ESRCH") break; throw error; }
    if (Date.now() >= deadline) throw new Error("Cadrega is still running");
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!fs.lstatSync(image).isFile() || !fs.lstatSync(staged).isFile()) throw new Error("Invalid AppImage");
  const work = fs.mkdtempSync(path.join(path.dirname(image), ".cadrega-update-"));
  const next = path.join(work, "next");
  const prev = path.join(work, "app.AppImage.prev");
  let replaced = false;
  try {
    fs.copyFileSync(staged, next, fs.constants.COPYFILE_EXCL);
    const hash = crypto.createHash("sha256");
    for await (const bytes of fs.createReadStream(next)) hash.update(bytes);
    if (!crypto.timingSafeEqual(hash.digest(), Buffer.from(expected, "hex"))) throw new Error("AppImage SHA-256 mismatch");
    fs.chmodSync(next, 0o755);
    try { fs.linkSync(image, prev); }
    catch { fs.copyFileSync(image, prev, fs.constants.COPYFILE_EXCL); }
    fs.renameSync(next, image);
    replaced = true;
    const env = { ...process.env };
    for (const key of ["ELECTRON_RUN_AS_NODE", "APPIMAGE", "APPDIR", "OWD", "ARGV0"]) delete env[key];
    await new Promise((resolve, reject) => {
      const child = spawn(image, [], { env, detached: true, stdio: "ignore" });
      child.once("error", reject);
      child.once("spawn", () => { child.unref(); resolve(); });
    });
  } catch (error) {
    // If restoration itself fails, leave the backup in place for recovery.
    if (replaced) fs.renameSync(prev, image);
    fs.rmSync(work, { recursive: true, force: true });
    throw error;
  }
  fs.rmSync(work, { recursive: true, force: true });
  fs.unlinkSync(staged);
})()
`;

export function launchDesktopUpdate(who: Actor, staged: string, sha256: string, appImage?: string) {
  localOnly("Aggiornare Cadrega", who);
  nativeInteraction(() => {
    const options = { detached: true, stdio: "ignore", windowsHide: true } as const;
    if (appImage) chmodSync(staged, 0o755);
    const child = appImage
      ? spawn(process.execPath, ["-e", APPIMAGE_INSTALL, String(process.pid), appImage, staged, sha256], {
          ...options, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        })
      : spawn(staged, ["/S", "/RELAUNCH"], options);
    child.once("error", error => console.error("Update launch failed", error));
    child.unref();
  }, "install verified update");
}

/** A file or folder of this Mac opened with its default app (a folder in the Finder). */
export async function openPath(who: Actor, path: string) {
  localOnly("Aprire un file o una cartella di questo Mac", who);
  const error = await nativeInteraction(() => shell.openPath(path), "open file or folder");
  if (error) throw new Error(error);
}

/** A file or folder of this Mac shown in the Finder. */
export function revealPath(who: Actor, path: string) {
  localOnly("Mostrare un file di questo Mac nel Finder", who);
  nativeInteraction(() => shell.showItemInFolder(path), "reveal in Finder");
}

/** A file or folder of this Mac given to one of its apps (`open -a`, by name or by bundle path). */
export async function openWithApp(who: Actor, application: string, path: string) {
  localOnly("Aprire un file o una cartella di questo Mac con un'app", who);
  await nativeInteraction(
    () => new Promise<void>((done, fail) => {
      execFile("open", ["-a", application, path], (error) => error ? fail(error) : done());
    }),
    "open file with another application",
  );
}

/**
 * Windows and Linux (openers.ts): a file or folder of this computer given to one of its programs,
 * found where its installer puts it or on PATH, started detached on its own, never through a
 * shell: the target is one argument as it is, or only the program's working folder (a terminal).
 * Cadrega's own variables are not passed on to it.
 */
export async function openWithProgram(who: Actor, opener: Opener, target: string, folder: string, platform: NodeJS.Platform = process.platform) {
  localOnly("Aprire un file o una cartella di questo Mac con un'app", who);
  const program = programCandidates(opener, platform, process.env).find((candidate) => {
    try {
      if (!statSync(candidate).isFile()) return false;
      if (platform !== "win32") accessSync(candidate, fsConstants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  if (!program) throw new Error(`${opener.name} non si trova su questo computer`);
  const plan = launchPlan(opener, program, target, folder);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:CADREGA_|ELECTRON_)/.test(name)));
  await nativeInteraction(
    () => new Promise<void>((done, fail) => {
      const child = spawn(plan.command, plan.args, { cwd: plan.cwd, env, detached: true, stdio: "ignore" });
      child.once("error", fail);
      child.once("spawn", () => {
        child.unref();
        done();
      });
    }),
    "open file with another application",
  );
}

/**
 * A path of a chat's folder, checked: the folder is absolute and exists, the file exists and, links
 * resolved, is still inside it (`only: "file"`: and is a file). The renderer only names files the
 * core listed, but this is the last gate before an app or the Finder. Every opening, showing and
 * saving of such a file comes here.
 */
export async function fileInside(who: Actor, cwd: unknown, path: unknown, only?: "file") {
  localOnly("Aprire o mostrare un file di questo Mac", who);
  if (typeof cwd !== "string" || typeof path !== "string" || !isAbsolute(cwd) || isAbsolute(path) || !path)
    throw new Error(t("desktop.powers.invalidPath"));
  const root = await realpath(cwd);
  const file = await realpath(resolve(root, path));
  if (file !== root && !file.startsWith(root + sep)) throw new Error(t("desktop.powers.fileOutsideChat"));
  if (only === "file" && !(await stat(file)).isFile()) throw new Error("Only files can be opened here");
  return file;
}

/** A chat's folder as «Apri con» takes it: absolute, there, a folder. */
export function folderOf(who: Actor, path: unknown) {
  localOnly("Aprire la cartella con un'app", who);
  if (typeof path !== "string" || !isAbsolute(path) || !existsSync(path) || !statSync(path).isDirectory())
    throw new Error("The chat's folder no longer exists");
  return path;
}

/** A chat's attachment as a file of this Mac (the core keeps it under <userData>/attachments, by id). */
export async function attachmentFile(who: Actor, id: unknown) {
  localOnly("Aprire, mostrare o salvare un allegato come file di questo Mac", who);
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) throw new Error(t("desktop.powers.imageInvalid"));
  const folder = join(app.getPath("userData"), "attachments", id, "content");
  const [name] = await readdir(folder).catch(() => [] as string[]);
  if (!name) throw new Error(t("desktop.powers.imageUnavailable"));
  return join(folder, name);
}

/** A picture of a file of this Mac (a canvas board's PNG or JPEG, for its preview). */
export function imageFromPath(who: Actor, path: string) {
  localOnly("L'anteprima di un'immagine del canvas", who);
  return nativeImage.createFromPath(path);
}

/**
 * A download of this Mac's browser starts: it lands in the Downloads folder, under a name that
 * overwrites nothing ("name (2).ext" once "name.ext" is taken). Refused for a Computer before any
 * path is given: the download is cancelled and nothing is returned. Electron needs the path
 * before the `will-download` handler returns, so this never waits.
 */
export function startDownload(who: Actor, item: DownloadItem, filename: string) {
  if (!granted("files", who)) return void item.cancel();
  const folder = app.getPath("downloads"),
    ext = extname(filename),
    stem = basename(filename, ext).replace(/[/\\]/g, "_") || "download";
  for (let n = 1; ; n++) {
    const path = join(folder, n === 1 ? `${stem}${ext}` : `${stem} (${n})${ext}`);
    // Reserved before Electron is given anything: created exclusively, empty (a name taken fails,
    // never reused), so two downloads of one name get two names.
    try {
      closeSync(openSync(path, "wx", 0o600));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    // Electron writes into a private folder this helper makes beside it (Sol's tenth reading), never
    // at the reserved name: what it publishes there is put at the name by `downloadEnded`.
    const staging = mkdtempSync(join(folder, ".cadrega-download-"));
    pending.set(path, { reservation: hold(path), staging: hold(staging), staged: join(staging, basename(path)), stem, ext });
    item.setSavePath(join(staging, basename(path)));
    return path;
  }
}

/** The downloads still going, by their reserved names: the reservation, the private folder Electron writes into. */
const pending = new Map<string, { reservation: Held; staging: Held; staged: string; stem: string; ext: string }>();

/** Where a completed download is: at its name, or, when it could not be put there, still where Electron wrote it, with why. */
export interface DownloadLanded {
  readonly path: string;
  readonly failed?: string;
}

/**
 * A download that ended (browser-downloads.ts), called from Electron's `done`: it never throws.
 * Completed: it is put at its reserved name by the no-clobber rule (packages/shared/src/held.ts
 * `publishExclusive`, a link or, on a volume without links, an exclusive verified copy) if the
 * reservation is still the empty file this helper made there; if it is not (a file restored at the
 * name meanwhile), that is left as it is and the download takes a new exclusive name, said. Its
 * private folder goes only once it is published. Whatever fails (Sol's eleventh reading), a
 * completed download is never removed: it stays where Electron wrote it, and what is returned says
 * where and why. Not completed (cancelled, or interrupted with nothing to resume it): the reservation
 * goes, if still that empty file, and the private folder with what Electron left in it, by the rule.
 */
export function downloadEnded(who: Actor, path: string, completed: boolean): DownloadLanded | undefined {
  if (!granted("files", who)) return undefined;
  const ended = pending.get(path);
  pending.delete(path);
  if (!ended) return undefined;
  const reservedOurs = () => {
    try {
      return stillHeld(ended.reservation) && statSync(path).size === 0;
    } catch {
      return false;
    }
  };
  if (!completed) {
    try {
      if (reservedOurs()) removeHeld(ended.reservation, "the empty file reserved for a download that did not complete");
      removeHeld(ended.staging, "the private folder a download that did not complete was written into");
    } catch (error) {
      console.error(`Cadrega: what a download that did not complete left in ${ended.staging.path} could not be removed`, error);
    }
    return undefined;
  }
  const kept = (why: string): DownloadLanded => {
    console.error(`Cadrega: the download is kept at ${ended.staged}: ${why}`);
    return { path: ended.staged, failed: why };
  };
  if (!stillHeld(ended.staging)) return kept(`${ended.staging.path} is no longer the folder this download was written into, so it was not put at ${path}`);
  let download;
  try {
    download = hold(ended.staged);
  } catch (error) {
    return kept(`Electron's file is not where it was to be written (${(error as Error).message})`);
  }
  let landed: string | undefined;
  try {
    if (reservedOurs() && removeHeld(ended.reservation, "the empty file reserved for this download")) {
      try {
        landed = publishExclusive(download, path).path;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    for (let n = 2; !landed; n++) {
      const other = join(dirname(path), `${ended.stem} (${n})${ended.ext}`);
      try {
        landed = publishExclusive(download, other).path;
        console.warn(`Cadrega: ${path} is no longer the name reserved for this download (a file was put there): it is left as it is, and the download is at ${other}`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
  } catch (error) {
    return kept(`it could not be put in ${dirname(path)} (${(error as Error).message})`);
  }
  // Published and verified: only now does its private folder go, by the rule.
  try {
    removeHeld(ended.staging, "the private folder this download was written into");
  } catch (error) {
    console.error(`Cadrega: the private folder ${ended.staging.path} of a published download could not be removed`, error);
  }
  return { path: landed };
}

/** Whether a download this browser made is still where it landed: part of the browser's own list. */
export async function downloadPresent(who: Actor, path: string) {
  if (!granted("browser", who)) return false;
  return access(path).then(
    () => true,
    () => false,
  );
}

// ---- What the person picks on this Mac: the `files.chosen` row (allowed for a Computer too: the
// place is the person's own choice here, in this Mac's dialog or by their own drop, never the page's).

/** Recovery files belong to this Mac and live only under its private data folder. */
export function recoveredFileSaves(who: Actor): Pick<SaveDrafts, "directory" | "read" | "discard"> {
  localOnly("Recupero dei file", who);
  return new SaveDrafts(app.getPath("userData"));
}

/** «Salva con nome»: the text, as shown, written where the person chose in this Mac's dialog. */
export async function saveChosenFile(who: Actor, path: string, text: string, admit: () => void, exclusive = false) {
  await need("files.chosen", who);
  admit();
  await writeFile(path, text, { encoding: "utf8", flag: exclusive ? "wx" : "w" });
}

/** An attachment copied where the person chose in this Mac's dialog. */
export async function copyToChosen(who: Actor, from: string, path: string, admit: () => void) {
  await need("files.chosen", who);
  admit();
  await copyFile(from, path);
}

/**
 * «Salva qui…» (delivery 3): a download of a page of another Computer this window holds, its bytes as
 * they come on their own road, written where the person chose in this Mac's dialog. Beside it first,
 * renamed only once whole: at most `limit` bytes, and exactly `length` when the road said it;
 * otherwise nothing is left behind and the outcome says why.
 */
export async function saveFromComputer(
  who: Actor,
  path: string,
  first: Uint8Array,
  rest: AsyncIterable<Uint8Array>,
  length: number | null,
  limit: number,
  admit: () => void,
): Promise<"saved" | "large" | "failed"> {
  await need("files.chosen", who);
  admit();
  const part = `${path}.cadrega-part`;
  let received = 0,
    outcome: "saved" | "large" | "failed" = "failed";
  const file = await openFile(part, "wx", 0o600).catch(() => null);
  if (!file) return "failed";
  try {
    const take = async (chunk: Uint8Array) => {
      received += chunk.length;
      if (received > limit) throw new RangeError("over the bound");
      await file.write(chunk);
    };
    if (first.length) await take(first);
    for await (const chunk of rest) await take(chunk);
    outcome = length === null || received === length ? "saved" : "failed";
  } catch (error) {
    outcome = error instanceof RangeError ? "large" : "failed";
  } finally {
    await file.close().catch(() => {});
  }
  if (outcome === "saved") {
    const moved = await rename(part, path).then(() => true, () => false);
    if (moved) return "saved";
    outcome = "failed";
  }
  await unlink(part).catch(() => {});
  return outcome;
}

/**
 * A dragged image's file, written where the person dropped it: the Finder or an app asked AppKit for
 * the file at the end of the person's own drag (apps/shell dnd.rs). Never over a file already there.
 */
export async function exportDropped(who: Actor, path: string, bytes: Uint8Array, admit: () => void) {
  await need("files.chosen", who);
  admit();
  await writeFile(path, bytes, { flag: "wx" });
}

/** A picture of this window's own page, written where this Mac's shell asked (its checks). */
export async function windowPicture(who: Actor, path: string, png: Uint8Array, folder: string): Promise<string> {
  needNow("window", who);
  // A reader does not trust the writer: a destination that is not an absolute path (one relative
  // to this helper's working folder) is never written, whatever the shell sent.
  if (!path.startsWith("/") || path.split("/").some((part) => part === "." || part === "..")) throw new Error(`a picture is never written to ${JSON.stringify(path)}: not an absolute path`);
  // «Still what I hold», before the first write and again at publication: the folder the destination
  // is in IS the folder the shell made and holds (its identity, sent with the destination), not one
  // put at its path since (a data folder restored from a copy).
  const inHeldFolder = () => !!folder && folderIdentity(dirname(path)) === folder;
  if (!inHeldFolder()) throw new Error(`a picture is never written into ${dirname(path)}: it is no longer the folder the shell holds`);
  // Written under a new name beside it, exclusively (`wx` fails on anything at that name).
  const fresh = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(fresh, png, { flag: "wx", mode: 0o600 });
  const made = hold(fresh);
  try {
    if (!inHeldFolder()) throw new Error(`a picture is never published into ${dirname(path)}: it is no longer the folder the shell holds`);
    // Published without clobbering (packages/shared/src/held.ts): a name taken by anything but the
    // picture this helper published there before is left alone, and nothing is published.
    const published = republish(made, path, pictures.get(path));
    pictures.set(path, published);
    return identityOf(published);
  } catch (error) {
    removeHeld(made, "the picture this helper wrote");
    throw error;
  }
}

/** The pictures this helper published, by their names: a still refreshed in place replaces only its own. */
const pictures = new Map<string, Held>();

declare const GIVEN: unique symbol;
/** Files of this Mac a page's file field may be given: made only here, by an operation that asked. */
export interface PageFiles {
  readonly paths: readonly string[];
  readonly power: Power;
  readonly [GIVEN]: true;
}
/** Frozen: what was allowed is what is given. */
const given = (paths: readonly string[], power: Power) => Object.freeze({ paths: Object.freeze([...paths]), power }) as PageFiles;

/** Files of a chat's folder an agent uploads into a page (`files`: a Computer's paths are not this Mac's files). */
export async function workspaceUpload(who: Actor, cwd: string, paths: string[]): Promise<PageFiles> {
  localOnly("Caricare un file in una pagina", who);
  return given(await workspaceFiles(cwd, paths), "files");
}

/** Files the person chose in this Mac's own dialog, for the page's file field that asked. */
export function chosenFiles(who: Actor, paths: string[]): PageFiles {
  needNow("files.chosen", who);
  return given(paths, "files.chosen");
}

/** Files given to a page's file field, over the page's DevTools protocol (`send`). */
export async function giveFiles(
  who: Actor,
  files: PageFiles,
  send: (method: string, params: Record<string, unknown>) => Promise<unknown>,
  backendNodeId: number,
) {
  needNow(files.power, who);
  return send("DOM.setFileInputFiles", { files: [...files.paths], backendNodeId });
}

// ---- This Mac's apps: the `apps.list` row (none listed to a Computer, whoever asks).

type Offered = { id: string; name: string; app?: string } & Partial<Opener>;
let installed: Promise<{ id: string; name: string; icon?: string }[]> | undefined;
/**
 * Of the apps «Apri con» offers, those installed in the usual application folders, after the
 * Finder, each with its own icon (Quick Look's thumbnail of a bundle is the application's icon).
 * Read once. On Windows and Linux (openers.ts): the file manager, then each program found where
 * its installer puts it or on PATH (a file, and on Linux one this user may run), with the icon
 * the system gives that file.
 */
export function listApps(who: Actor, offered: readonly Offered[], platform: NodeJS.Platform = process.platform) {
  if (!granted("apps.list", who)) return Promise.resolve([]);
  return (installed ??= (async () => {
    const roots = ["/Applications", "/System/Applications/Utilities", "/Applications/Utilities", join(homedir(), "Applications")];
    const icon = async (path: string) => {
      try {
        const image = await nativeImage.createThumbnailFromPath(path, { width: 64, height: 64 });
        return image.isEmpty() ? undefined : image.toDataURL();
      } catch {
        return undefined;
      }
    };
    if (platform !== "darwin") {
      const runnable = (candidate: string) => {
        try {
          if (!statSync(candidate).isFile()) return false;
          if (platform !== "win32") accessSync(candidate, fsConstants.X_OK);
          return true;
        } catch {
          return false;
        }
      };
      const fileIcon = async (path: string) => {
        try {
          const image = await app.getFileIcon(path, { size: "normal" });
          return image.isEmpty() ? undefined : image.toDataURL();
        } catch {
          return undefined;
        }
      };
      const found = offered.flatMap((o) => {
        const program = programCandidates(o as Opener, platform, process.env).find(runnable);
        return program ? [{ id: o.id, name: o.name, program }] : [];
      });
      return [
        { id: "finder", name: fileManagerName(platform) },
        ...(await Promise.all(found.map(async ({ id, name, program }) => ({ id, name, icon: await fileIcon(program) })))),
      ];
    }
    const found = offered.flatMap((o) => {
      const root = roots.find((r) => existsSync(join(r, o.app + ".app")));
      return root ? [{ ...o, path: join(root, o.app + ".app") }] : [];
    });
    return Promise.all(
      [{ id: "finder", name: "Finder", path: "/System/Library/CoreServices/Finder.app" }, ...found].map(async ({ id, name, path }) => ({
        id,
        name,
        icon: await icon(path),
      })),
    );
  })());
}

type OpenWith = { appsFor(path: string): { path: string; name: string; default: boolean; icon?: string }[] };
let openWithAddon: OpenWith | null | undefined;
/** The apps macOS offers for a file of this Mac, the default first (native/openwith.mm); without it, none. */
export function appsForFile(who: Actor, path: string) {
  if (!granted("apps.list", who)) return [];
  if (openWithAddon === undefined)
    try {
      openWithAddon = process.platform === "darwin" ? (require(join(__dirname, "openwith.node")) as OpenWith) : null;
    } catch {
      openWithAddon = null;
    }
  return openWithAddon?.appsFor(path) ?? [];
}

// ---- This Mac's default browser.

/** A page of the web opened in this Mac's default browser: https only (`web.open`: a Computer is asked once). */
export async function openWebPage(who: Actor, url: string) {
  await need("web.open", who);
  if (new URL(url).protocol !== "https:") throw new Error("Solo una pagina https");
  await nativeInteraction(() => shell.openExternal(url), "open URL");
}

/** A sign-in page opens in the person's browser only over https, or on this machine. */
export function openableSignInUrl(value: unknown) {
  if (typeof value !== "string") throw new Error("Not a sign-in address");
  const url = new URL(value);
  const local = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !local) throw new Error("Not a sign-in address");
  return url.href;
}

/** A provider's sign-in page in this Mac's default browser (`provider.signin`: one signs in on the Computer itself). */
export async function openSignIn(who: Actor, url: string) {
  await need("provider.signin", who);
  openableSignInUrl(url);
  await nativeInteraction(() => shell.openExternal(url), "open URL");
}

// ---- Pages a window of the helper loads.

/** What a window of the helper may load, by kind, and the power each kind needs. */
const PAGES = {
  /** This Mac's own entry point (entry-points.ts) at the core's address: the app's window and surfaces, the floating chat, the pill, the deck. */
  app: { power: "window", allows: (url: string, core?: string) => !!core && isEntryPoint(url, core) },
  /** A page of the helper's own, written here (`data:`): the agent's pointer, a blank page that starts a renderer, the app check's host. */
  own: { power: "window", allows: (url: string) => url.startsWith("data:") },
  /** A tab of this Mac's browser (create() makes every tab and holds the same power): a web address, or a blank page. */
  tab: { power: "browser", allows: (url: string) => url === "about:blank" || /^https?:\/\//i.test(url) },
  /** A board of this Mac's own core drawn offscreen (render, previews, stills): a bridge, which only this Mac's own core has. */
  board: { power: "bridges", allows: (url: string) => /^https?:\/\//i.test(url) },
} as const satisfies Record<string, { power: Power; allows(url: string, core?: string): boolean }>;

/** A page loaded in a window of the helper, of one of the kinds above (`core`: the core's address, for `app`). */
export async function loadPage(who: Actor, contents: WebContents, url: string, kind: keyof typeof PAGES, core?: string) {
  needNow(PAGES[kind].power, who);
  if (!PAGES[kind].allows(url, core)) throw new Error(`Una pagina che una finestra dell'helper non carica (${kind})`);
  return contents.loadURL(url);
}

// ---- Global shortcuts: the `shortcuts` row.

/** A global shortcut of this Mac; false when Electron or macOS does not give it. */
export function registerShortcut(who: Actor, accelerator: string, run: () => void) {
  if (!granted("shortcuts", who)) return false;
  // Never in the background (background.ts): the pill registers its own once the person has it.
  if (refusedInBackground("a global shortcut")) return false;
  // False leaves the pill's registered list empty, as when the binding is taken.
  if (neutralizeCheck("register a global shortcut")) return false;
  return globalShortcut.register(accelerator, run);
}

/** A shortcut registerShortcut gave, given back: it can only undo, so it asks nothing. */
export function releaseShortcut(accelerator: string) {
  nativeInteraction(() => globalShortcut.unregister(accelerator), "unregister a global shortcut");
}

// ---- Delivery 3: the clipboard and a browser page of another Computer.
// In a window that holds a page of another Computer: this Mac's text for «Incolla» there, and a copy
// made there into this Mac's clipboard. In a Computer's own helper (browser-stream.ts): what a page
// held from a window elsewhere copied, read here to be offered to that window (`clipboardTextFor`
// with this Computer's own actor, whose `clipboard.read` is its own: no consent asked).

/** «Incolla» there: this Mac's clipboard text, read only with that Computer's consent (`clipboard.read`). */
export async function clipboardTextFor(who: Actor): Promise<string> {
  await need("clipboard.read", who);
  return await clipboard.readText();
}

/** A copy made there by the person who holds the page from here: into this Mac's clipboard, with that Computer's consent (`clipboard.write`). */
export async function copyFromPage(who: Actor, text: string) {
  await need("clipboard.write", who);
  await clipboard.writeText(text);
}

// ---- Permissions of pages: the microphone and the clipboard's contents.

export { refusePermissions };

/** What the app's pages may have without asking: the code editor's paste reads the clipboard. */
const UI_PERMISSIONS = new Set(["clipboard-sanitized-write", "clipboard-read"]);

/**
 * The app's own pages' permissions (the default session): dictation and calls get the microphone;
 * a video call (Voce & Chiamate 3.5: the call layer, `?surface=call`, and the Voce tab) the camera
 * too, as its own power; a shared screen only through macOS's own picker; the clipboard's contents
 * are read for the code editor's paste; anything else is denied.
 * `trusted`: the page is the app's, in its main frame, from its origin. A request is looked at
 * first (who asks, and what: audio and video alone, each its own power), so no dialog is shown for a
 * page or a camera it may not have; then the table, for this actor; then macOS, asked first for
 * each device, or a refusal reaches the page as a silent stream rather than NotAllowedError. A
 * check, which cannot wait, takes the table as it is.
 */
export function installPermissions(who: Actor, trusted: (contents: WebContents | null, origin: string, mainFrame: boolean) => boolean) {
  if (isShielded()) return refusePermissions(session.defaultSession);
  session.defaultSession.setPermissionCheckHandler((contents, permission, origin, details) => {
    if (!trusted(contents, origin, details.isMainFrame)) return false;
    if (permission === "media") return (details.mediaType === "audio" && granted("microphone", who)) || (details.mediaType === "video" && granted("camera", who));
    if (permission === "clipboard-read") return granted("clipboard.read", who);
    return UI_PERMISSIONS.has(permission);
  });
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (!trusted(contents, details.requestingUrl, details.isMainFrame)) return callback(false);
    if (permission === "clipboard-read") return void need("clipboard.read", who).then(() => callback(true), () => callback(false));
    if (permission !== "media") return callback(UI_PERMISSIONS.has(permission));
    const types = "mediaTypes" in details ? (details.mediaTypes ?? []) : [];
    if (!types.length || types.some((type) => type !== "audio" && type !== "video")) return callback(false);
    // Each device its own power and its own macOS question: the microphone's consent is not the camera's.
    const devices = [...(types.includes("audio") ? (["microphone"] as const) : []), ...(types.includes("video") ? (["camera"] as const) : [])];
    const mac = (device: "microphone" | "camera") =>
      process.platform !== "darwin" || systemPreferences.getMediaAccessStatus(device) === "granted" ? Promise.resolve(true) : systemPreferences.askForMediaAccess(device);
    void Promise.all(devices.map((device) => need(device, who))).then(
      async () => {
        if (refusedInBackground("a microphone request")) return callback(false);
        for (const device of devices) if (!(await mac(device).catch(() => false))) return callback(false);
        callback(true);
      },
      () => callback(false),
    );
  });
  // A shared screen in a video call: only what the person picks in macOS's own picker, for this
  // Mac's own window (a window on another Computer has none, `screen.share`); where that picker
  // cannot show, nothing is shared rather than a screen chosen for the person.
  if (granted("screen.share", who))
    session.defaultSession.setDisplayMediaRequestHandler(
      (request, callback) => {
        console.warn("Cadrega: a screen to share was asked where macOS's own picker cannot show; nothing is shared", request.securityOrigin);
        callback({});
      },
      { useSystemPicker: true },
    );
}

// ---- Connect: Settings › Computer (computers.ts). The `computer.admin` row: refused to a window on
// another Computer, so that only this Mac's own window makes it reachable, opens or forgets.

/**
 * The environment a process of Connect started from here runs in: this helper's, without what this
 * window's shell told this helper alone (its socket, its core, its executable) nor what made this
 * process Node. A shielded check stays shielded (CADREGA_SHELL_SHIELD is kept).
 */
function connectEnvironment(extra: Record<string, string>) {
  // CADREGA_DATA_DIR stays: in a repository's run it is this Mac's app's data folder, where the
  // window's shell finds the pairing and makes the window's folder (from a bundle it counts for nothing).
  const ours = new Set(["CADREGA_SHELL_SHIELD_CONTROL", "CADREGA_SHELL_SOCKET", "CADREGA_SHELL_EXE", "CADREGA_CORE_RESIDENT", "CADREGA_DESKTOP_LINK", "CADREGA_COMPUTER", "ELECTRON_RUN_AS_NODE"]);
  return { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !ours.has(key))), ...extra };
}

/**
 * A paired Computer in a window of its own: the shell's executable, given the door's one argument.
 * Its output is this helper's only until it is up (to say why it could not open); then the window
 * keeps its own log in its folder, opened by its shell once it holds that folder
 * (apps/shell/src/window_log.rs), so this helper's going never cuts it.
 */
export async function openComputerWindow(who: Actor, shell: string | undefined, key: string): Promise<ChildProcess & { said(): string; started: Promise<void> }> {
  await need("computer.admin", who);
  // A window of its own, never in the background (background.ts): only once the person has the Collaudo.
  if (refusedInBackground("a window on another Computer")) throw new Error("In the background no window opens");
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw new Error(t("core.computer.notPaired"));
  // One door, the same from a repository and from a bundle: the argument (apps/shell/src/core.rs
  // `open_door`); the shell finds the pairing and the window's folder in its own data folder. What
  // it says goes to this helper only until it is up (it says why it cannot open, then looks away).
  const check = isShielded();
  let child: ChildProcess;
  if (check) {
    try {
      // The repository module uses the supervisor's verified image. The caller's shell path
      // is not used, and the second window stays in the first window's supervised group.
      const launcher = pathToFileURL(join(__dirname, "../../scripts/check-shell.mjs")).href;
      const { launchPairedShell } = await import(launcher);
      child = launchPairedShell(key, connectEnvironment({ CADREGA_SHELL_SHIELD: "1", CADREGA_LOGIN_SHELL: "0" }));
    } catch (error) {
      failShield(`refused paired Computer window: ${error}`);
    }
  } else if (shell) {
    child = spawn(shell, ["--computer", key], { detached: true, stdio: ["ignore", "ignore", "pipe"], env: connectEnvironment({}) });
  } else {
    // Windows and Linux, no native shell (standalone.ts): this same Electron again, a window of its
    // own on that Computer, its folder and pairing named as the shell names them on macOS. Never
    // on macOS, where a window on a Computer is the shell's.
    if (process.platform === "darwin") throw new Error(t("desktop.powers.cannotOpenAnother"));
    const launch = standaloneComputerLaunch({ execPath: process.execPath, appPath: app.isPackaged ? undefined : app.getAppPath(), data: app.getPath("userData"), key });
    child = spawn(launch.command, launch.args, { detached: true, stdio: ["ignore", "ignore", "pipe"], env: connectEnvironment(launch.env) });
  }
  if (check) relayPairedShieldExit(child);
  // Its outcome heard before anything can fire (GPT-6.2 Astra's eighth reading, D3): `started`
  // settles once, on `spawn` (the process is there) or on `error` (it never was: ENOENT, EACCES…).
  const started = new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", (error) => reject(new Error(t("desktop.powers.windowDidNotStart", { detail: (error as NodeJS.ErrnoException).code ?? error.message }))));
  });
  started.catch(() => {});
  let said = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (text: string) => (said = (said + text).slice(-4000)));
  child.stderr?.on("error", () => {});
  (child.stderr as { unref?: () => void } | null)?.unref?.();
  child.unref();
  return Object.assign(child, { said: () => said, started });
}

/**
 * A standalone window on another Computer (Windows, Linux: standalone.ts) holds its own folder, as
 * macOS's shell holds it before making it (apps/shell/src/computer_hold.rs): that Computer's use
 * lock, shared, for this process's whole life (its descriptor is never closed: the process's end
 * lets it go), then the folder made under the hold, owner-only, if it is not there yet. Returns the
 * folder's identity (device:inode), which main.ts checks again once Electron is ready.
 */
export function holdStandaloneWindow(who: Actor, folder: string, pairing: string): string {
  needNow("window", who);
  holdComputerWindow(folder, pairing);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const id = folderIdentity(folder);
  if (!id) throw new Error(`this window's folder (${folder}) is not a folder`);
  return id;
}

/**
 * A standalone window on another Computer's core: its own Connect client (packages/connect/src/main.ts
 * `client`), this installation's `dist/connect/connect.mjs` run by this Electron as Node, for the
 * pairing this window was named, on this window's life line (its stdin: this window's end ends it).
 * What macOS's shell starts for a window there (apps/shell/src/core.rs). Its ready line gives the
 * door the pages load from and the desktop link main.ts connects to; its words go to this window's log.
 * The one window of Windows and Linux (unified-window.ts) starts one the same way for each Computer
 * shown inside it, giving the port its client had before (`port`), so its page keeps its origin.
 */
export async function startComputerClient(who: Actor, pairing: string, module = join(__dirname, "../connect/connect.mjs"), port?: number): Promise<{ child: ChildProcess; ready: ClientReady }> {
  needNow("window", who);
  if (isShielded()) failShield("refused system handoff (start a Connect client)");
  const child = spawn(process.execPath, [module, ...connectClientArguments(pairing, port)], {
    env: connectEnvironment({ ELECTRON_RUN_AS_NODE: "1" }),
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  try {
    const ready = await readClientReady(child, CORE_READY_PREFIX);
    // Whatever it prints after is not this window's: read and let go, so its pipe never fills.
    child.stdout?.resume();
    return { child, ready };
  } catch (error) {
    child.kill();
    throw error;
  }
}

// ---- The one window of Windows and Linux (unified-window.ts): this installation's broker, the
// pairings it serves, and the permissions of the Computers' pages shown inside the window. Each is
// `computer.admin` (refused to a window on another Computer) or the window's own.

/** A pairing's file in `connect/computers` (its pin, then `.json`). */
const PAIRING_FILE = /^([A-Za-z0-9_-]{43})\.json$/;

/**
 * The pins paired here now: the regular files of `<data>/connect/computers` named as pairings (a
 * link, a folder, any other name is none). A missing folder is no pairing. What each file holds is
 * the broker's to read and check (broker.ts `pairingIncarnation`): this only says whether there are any.
 */
export function pairedComputerKeys(who: Actor, data: string): string[] {
  needNow("computer.admin", who);
  try {
    return readdirSync(join(data, "connect", "computers"), { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .flatMap((entry) => PAIRING_FILE.exec(entry.name)?.[1] ?? [])
      .sort();
  } catch {
    return [];
  }
}

/**
 * `changed` called when the pairings' folder may have changed: `<data>/connect/computers` watched,
 * or, until it exists, the nearest folder above it inside the data folder (a first pairing makes
 * it). Reads nothing, writes nothing; the function returned stops watching.
 */
export function watchPairings(who: Actor, data: string, changed: () => void): () => void {
  needNow("computer.admin", who);
  const places = [join(data, "connect", "computers"), join(data, "connect"), data];
  let watcher: ReturnType<typeof watch> | undefined;
  let deepest = false;
  let closed = false;
  const arm = () => {
    if (closed || deepest) return;
    for (const [index, place] of places.entries()) {
      let next: ReturnType<typeof watch>;
      try {
        next = watch(place, { persistent: false }, () => {
          // A folder made below: watched where the pairings are, from now on.
          if (!deepest) arm();
          changed();
        });
      } catch {
        continue;
      }
      next.on("error", () => {});
      watcher?.close();
      watcher = next;
      deepest = index === 0;
      return;
    }
  };
  arm();
  return () => {
    closed = true;
    watcher?.close();
    watcher = undefined;
  };
}

/**
 * This installation's broker (packages/connect/src/broker.ts): `connect.mjs broker`, run by this
 * Electron as Node, on this window's life line (its stdin), its control socket in a folder of this
 * user's own made for it (mkdtemp: an unpredictable name; on Windows the named pipe made from that
 * path, local-socket.ts). Its control token comes once, on its ready line on a pipe only this
 * process reads, and is never written anywhere else. `cleanup` removes the socket's folder once
 * the broker has ended.
 */
export async function startConnectBroker(who: Actor, data: string, module = join(__dirname, "../connect/connect.mjs"), timeout = 30_000): Promise<{ child: ChildProcess; socket: string; token: string; cleanup(): void }> {
  needNow("computer.admin", who);
  if (isShielded()) failShield("refused system handoff (start the Connect broker)");
  const folder = mkdtempSync(join(tmpdir(), "cadrega-broker-"));
  const cleanup = () => rmSync(folder, { recursive: true, force: true });
  const socket = join(folder, "broker.sock");
  const child = spawn(process.execPath, [module, "broker", "--data", data, "--socket", socket, "--until-stdin-ends"], {
    env: connectEnvironment({ ELECTRON_RUN_AS_NODE: "1" }),
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  try {
    const token = await new Promise<string>((resolve, reject) => {
      if (!child.stdout) return reject(new Error("the Connect broker has no stdout"));
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
      let settled = false;
      const settle = (outcome: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        lines.close();
        outcome();
      };
      const timer = setTimeout(() => settle(() => reject(new Error("the Connect broker did not say it was ready"))), timeout);
      timer.unref();
      lines.on("line", (line) => {
        if (!line.startsWith(BROKER_READY_PREFIX)) return;
        try {
          const read = brokerReadySchema.safeParse(JSON.parse(line.slice(BROKER_READY_PREFIX.length)));
          if (read.success) settle(() => resolve(read.data.control.token));
        } catch {
          // Not its ready line.
        }
      });
      child.once("exit", (code, signal) => settle(() => reject(Object.assign(new Error(`the Connect broker ended before it was ready (${signal ?? code})`), { code }))));
      child.once("error", (error) => settle(() => reject(new Error(`the Connect broker did not start (${(error as NodeJS.ErrnoException).code ?? error.message})`))));
    });
    // Whatever it prints after is not this window's: read and let go, so its pipe never fills.
    child.stdout?.resume();
    return { child, socket, token, cleanup };
  } catch (error) {
    child.kill();
    cleanup();
    throw error;
  }
}

/**
 * The permissions of another Computer's page shown inside the one window (its own partition): what
 * the app's pages may have without asking, except reading the clipboard (copying out of it stays);
 * never the microphone nor anything else. A window on a Computer asks the person once for those
 * (computer.ts consents); a page inside this window has no consent of its own yet, so they are
 * refused, never assumed from this machine's own. `trusted`: that view's page, in its main frame,
 * from its client's origin. In a shielded check, every permission is refused.
 */
export function installEmbeddedPermissions(who: Actor, profile: Session, trusted: (contents: WebContents | null, origin: string, mainFrame: boolean) => boolean) {
  needNow("window", who);
  if (isShielded()) return refusePermissions(profile);
  profile.setPermissionCheckHandler((contents, permission, origin, details) => trusted(contents, origin, details.isMainFrame) && permission === "clipboard-sanitized-write");
  profile.setPermissionRequestHandler((contents, permission, callback, details) => callback(trusted(contents, details.requestingUrl, details.isMainFrame) && permission === "clipboard-sanitized-write"));
}

/**
 * «Dimentica»: a pairing's file (`connect/computers/<key>.json`), its window's folder
 * (`computers/<key>/`: its browser profile, its consents) and its contact (`connect/contacts/<key>.json`),
 * in that order, under the key's publication lock and its window folder's use lock, both held to the
 * end (packages/connect/src/forget.ts, GPT-6.2 Astra's third reading). Every path is checked before
 * the first thing is touched (real folders of the data folder, never a link); a window on that
 * Computer (its shell or its helper, which hold the use lock shared for their whole lives) refuses
 * it with nothing changed (after `patience` ms, for a window the caller has just closed), and so
 * does a lock that cannot be taken. Interrupted after the pairing went, the mark it leaves is
 * finished by `finishForgetting`, or by the next save of that Computer.
 */
export async function removeComputerFiles(who: Actor, data: string, pin: string, name: string, patience = 0) {
  await need("computer.admin", who);
  await forgetComputer(data, pin, name, patience);
}

/** At the helper's start: every «Dimentica» an interruption left open is finished (its folder, its contact, then its mark), unless a window still holds that folder. */
export async function finishForgetting(who: Actor, data: string) {
  await need("computer.admin", who);
  await finishOpenForgets(data);
}

/**
 * «Schermo» (docs/connect.md, «Lo schermo di un Computer»): one viewing of a paired Computer's
 * screen, a process of its own (`connect.mjs screen`), on this helper's life line: its stdin is a
 * pipe this helper holds, and its end (this helper going, whatever way) ends the viewing. It reads
 * the pairing `<data>/connect/computers/<key>.json` and nothing this helper tells it beyond that path.
 */
export async function startScreenViewer(who: Actor, data: string, key: string): Promise<ChildProcess> {
  await need("computer.admin", who);
  if (isShielded()) failShield("refused system handoff (start Screen Sharing client)");
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw new Error(t("core.computer.notPaired"));
  const file = join(data, "connect", "computers", `${key}.json`);
  // The pairing, opened here and handed over by descriptor, as the window's shell hands the client
  // its own (packages/connect/src/main.ts `namedComputer`): each folder from the data folder down a
  // real one, never a link, and the file opened without following one; the viewing checks the
  // descriptor (a regular file, this user's, exactly 0600) and closes it.
  let pairing: number;
  try {
    for (const dir of [join(data, "connect"), join(data, "connect", "computers")]) if (!lstatSync(dir).isDirectory()) throw new Error("not a folder");
    pairing = openSync(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  } catch {
    throw new Error(t("core.computer.notPaired"));
  }
  // Its free words (who it verified or refused, how it ended) go to the viewings' own log,
  // `connect/screen.log` beside the host's `host.log`, read by nothing (docs/connect.md, «La prova a
  // mano»); bounded: past SCREEN_LOG_MAX it becomes `screen.log.1`, replacing the one before.
  let log: number | undefined;
  try {
    const logFile = join(data, "connect", "screen.log");
    mkdirSync(join(data, "connect"), { recursive: true, mode: 0o700 });
    if (existsSync(logFile) && statSync(logFile).size > SCREEN_LOG_MAX) renameSync(logFile, `${logFile}.1`);
    log = openSync(logFile, "a", 0o600);
  } catch {
    // No log: the viewing runs all the same.
  }
  try {
    // Cadrega's own, by its one door in the one module that starts processes
    // (packages/shared/src/processes.ts `screenViewing`, the reason «screen viewing»): this
    // installation's Connect module, exactly `screen --computer <file> --computer-fd 3
    // --until-stdin-ends`, the pairing as descriptor 3, an environment of one name made there (the
    // Node switch), none of this helper's.
    return screenViewing(file, pairing, log ?? "ignore");
  } finally {
    // The child holds its own copies.
    closeSync(pairing);
    if (log !== undefined) closeSync(log);
  }
}

/** The viewings' log's bound (startScreenViewer): this file and the one before it. */
export const SCREEN_LOG_MAX = 1 << 20;

/**
 * macOS's own Screen Sharing app, opened EXPLICITLY by its path on the sealed system volume (never
 * whatever handles `vnc:`), on the viewing's port of this Mac's loopback. The port is the only thing
 * that varies; the viewing hands it to that app alone (it verifies who connects).
 */
export async function showScreenViewer(who: Actor, port: number) {
  await need("computer.admin", who);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Not a port");
  await nativeInteraction(() => new Promise<void>((resolve, reject) =>
    // The reason «screen app» of processes.ts, bound to exactly this invocation; its environment
    // (PATH=/usr/bin:/bin) made there.
    own("screen app").execFile("/usr/bin/open", ["-a", SCREEN_VIEWER_APP, `vnc://127.0.0.1:${port}`], { timeout: 10_000 }, (error) => (error ? reject(new Error(t("desktop.powers.screenShareDidNotOpen"))) : resolve())),
  ), "open Screen Sharing");
}
