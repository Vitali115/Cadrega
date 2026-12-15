import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { browserUrl } from "../../packages/browser/src/lifetime";
import { isEntryPoint } from "../../packages/shared/src/entry-points";
import { actor, granted, localOnly, need, needNow, remoteComputer, setComputer, setConsent } from "./computer";

/**
 * Rule 2 (docs/connect.md, «Cosa passa e dove si controlla»): a power of this Mac is guarded in
 * the operation, not in whoever calls it. The operations are powers.ts's, and it alone holds the
 * raw means of acting on this Mac; each operation asks the table as its first statement. This scan
 * confirms the structure: for each raw means, which files and functions reach it. Anything outside
 * powers.ts is an exception granted per operation (file, function, means) with its reason. It does
 * not look for guards near a call (a guard's name in dead code proves nothing: Astra's Q1c).
 */
const DESKTOP = "apps/desktop";
const FS = new Set(["fs", "node:fs", "fs/promises", "node:fs/promises", "original-fs"]);
const PROCESSES = new Set(["child_process", "node:child_process"]);
/** Electron's modules that act on this Mac whatever is done with them (its screens' pictures, a process of
 * its own, a scheme served from this Mac's files, the network from the main process). */
const ELECTRON = new Set(["shell", "clipboard", "globalShortcut", "desktopCapturer", "utilityProcess", "protocol", "net"]);
/** The rest of Electron the helper takes, each with why it is not a means by itself; any other name fails
 * until it is classified here or above (Astra's fourth reading: a list of what is bad lets the next one by). */
const ELECTRON_CLASSIFIED: Record<string, string> = {
  app: "the helper's lifecycle and its own paths; reading a path writes nothing",
  BrowserWindow: "a window of the helper's; what it loads goes through loadPage (loadURL is a means)",
  BaseWindow: "a window of the helper's; it loads nothing by itself",
  WebContentsView: "a view of the helper's; what it loads goes through loadPage (loadURL is a means)",
  webContents: "finds the helper's own pages by id; loading, saving and downloading are means by name",
  Menu: "the helper’s own application menu; dispatching an arbitrary native action is checked by name",
  ipcMain: "the helper's IPC with its pages",
  ipcRenderer: "the preload's IPC with the helper",
  contextBridge: "the preload's bridge to its page",
  session: "the helper's sessions; their permissions and downloads are means by name",
  screen: "reads the displays' geometry",
  safeStorage: "seals and opens the helper's own secrets (vault, sign-ins, wallet), which a Computer is refused",
  webUtils: "the preload's path of a dropped file, given to pages only for this Mac's own core (preload.ts)",
  systemPreferences: "reads the microphone's state; asking for it (askForMediaAccess) is a means by name",
  dialog: "a choice the person makes in this Mac's own dialog; what is written after goes through powers.ts",
  nativeImage: "pictures in memory; reading a file as one (createFromPath) is a means by name",
  nativeTheme: "reads and sets the helper's own light or dark look",
};
/** Electron's types for a means: a parameter of one of these types is a raw means received as a value. */
const ELECTRON_TYPES = new Set(["Clipboard", "Shell", "GlobalShortcut", "DesktopCapturer", "UtilityProcess", "Protocol", "Net"]);
/** Ways to reach a module without importing it (Astra's FQ1: process.getBuiltinModule), flagged on any
 * receiver; `require` and `binding` (also names of the helper's own members) on any receiver but `this`. */
const ACCESSORS = new Set(["getBuiltinModule", "_linkedBinding", "dlopen", "mainModule", "createRequire", "electronBinding"]);
const AMBIGUOUS_ACCESSORS = new Set(["require", "binding"]);
/** Identifiers that run code made at run time, which could name anything. */
const CODE_AT_RUN_TIME = new Set(["eval", "Function"]);
/** Methods that act on this Mac on whatever object they are called: a page loaded, a download's
 * path, a file read as a picture, the permissions of pages, the microphone, the apps for a file,
 * the Finder and the default browser. */
const METHODS = new Set([
  "loadURL", "loadFile", "downloadURL", "setSavePath", "createFromPath", "createThumbnailFromPath",
  "setPermissionCheckHandler", "setPermissionRequestHandler", "askForMediaAccess", "appsFor",
  "sendActionToFirstResponder", "openPath", "showItemInFolder", "openExternal", "trashItem",
  // The clipboard's, on whatever object it arrives as (Astra's FQ1b: a parameter).
  "readText", "readHTML", "readRTF", "readImage", "readBookmark", "readFindText", "readBuffer",
  "writeText", "writeHTML", "writeRTF", "writeImage", "writeBookmark", "writeFindText", "writeBuffer", "availableFormats",
  // A page saved to a path, the folder downloads land in, code loaded into pages, the Mac's login items
  // and links, a file of this Mac dragged out by a page.
  "savePage", "setDownloadPath", "loadExtension", "setPreloads", "registerPreloadScript",
  "setLoginItemSettings", "setAsDefaultProtocolClient", "writeShortcutLink", "readShortcutLink", "startDrag",
]);
/** A page's DevTools commands that act on this Mac: its files given to a page, where downloads land. */
const COMMANDS = new Set(["DOM.setFileInputFiles", "Page.setDownloadBehavior", "Browser.setDownloadBehavior"]);
/** Modules apps/desktop imports that reach nothing of this Mac by themselves (fs and child_process are counted as means). */
const MODULES = new Set(["electron", "zod", "vitest", "@cadrega/contracts", "node:path", "node:crypto", "node:os", "node:net", "node:readline", "node:timers/promises", "node:events"]);
const MEANS = "means";
/** What apps/desktop takes from modules elsewhere in the repository that reach this Mac's files or
 * processes themselves: a raw means, or why the binding it takes does not. */
const OUTSIDE: Record<string, Record<string, string>> = {
  "packages/workspace/src/save-drafts.ts": { SaveDrafts: MEANS },
  "packages/shared/src/io.ts": { atomicWrite: MEANS, boundedResponse: "reads a fetch response into memory; no file" },
  "packages/browser/src/upload.ts": { workspaceFiles: MEANS },
  "packages/shared/src/desktop-link.ts": { CoreLink: "the client end of the core's desktop link, a socket the shell names; the files the module touches are the server end's, in the core" },
  // Settings › Computer (computers.ts): Connect's own files, all in the data folder's connect/ (the
  // helper's userData), and its network (the bridge the person set). What computes only is said so.
  "packages/core/src/resident.ts": { buildOf: "reads the core's bundle beside the helper's own code, to say this Mac's version; nothing of the person's", releaseOf: "reads the app's package.json and the core bundle's date beside the helper's own code, to say this Mac's version" },
  "packages/core/src/folder-rule.ts": {
    admitDestination: "the one rule for a clone destination: the folder's own metadata read (lstat, realpath), nothing written",
    admitAddedRoot: "the one check for a folder added for the other Computers (delivery 2): the folder's own metadata read (lstat, realpath), nothing written",
  },
  "packages/core/src/chat-workspace.ts": { defaultChatsRoot: "a path computed; no file", defaultCloneDestination: "a path computed; no file" },
  "packages/connect/src/app-files.ts": { readConnectSettings: "reads Settings › Computer's switches from connect/settings.json (as the settings' reader does); writes nothing", adoptedWriter: MEANS, FOLDER_ROOTS_ADDED_MAX: "a number", appliedValues: "a digest of the switch and the bridge computed; no file", computersDir: "a path computed; no file", identityDir: "a path computed; no file", windowDir: "a path computed; no file", connectSettingsWriter: MEANS, contacts: MEANS, pairedComputers: MEANS, pairingSeen: MEANS, recordIfStillPaired: MEANS, thisMacName: "reads this Mac's name for the others: the one saved in connect/settings.json (as the settings' reader does), else the host name; writes nothing" },
  "packages/connect/src/computer-locks.ts": { holdComputerWindow: MEANS, holdInWindowProfile: MEANS, sameFolder: "reads a folder's identity (lstat, device and inode), never through a link; writes nothing" },
  "packages/connect/src/computer-file.ts": { computerName: "a name checked; no file", NAME_RULE: "a sentence", saveComputer: MEANS },
  "packages/connect/src/pairing.ts": { acceptPairing: MEANS, offerPairing: MEANS },
  "packages/connect/src/probe.ts": { probeComputer: MEANS, readableVersion: "a version made readable; no file" },
  "packages/connect/src/meter.ts": { liveRoad: MEANS },
  "packages/connect/src/room.ts": { readRoom: MEANS, relayOrigin: "an address checked; no file" },
  "packages/connect/src/trust.ts": { allowScreen: MEANS, forgetDevice: MEANS, readScreen: MEANS, readSeen: MEANS, readTrust: MEANS, renameDevice: MEANS },
  "packages/connect/src/screen.ts": { readScreenEvent: "a line of the viewing process's stdout read in exactly its form; no file" },
  // The one module that starts processes: its door `own`, a raw means (each reason bound there to its
  // exact executable and invocation), and an environment it fixes.
  "packages/shared/src/processes.ts": { own: MEANS, screenViewing: MEANS },
  "packages/browser/src/mcp.ts": { serveBrowser: "the browser tool's MCP server for one run, on this Mac's loopback with a token of its own (node:http); started by BrowserHost.bindNow, behind the browser power, and every page it acts on is a tab that create() made, which holds that power" },
};
/** powers.ts's operations that do not ask as their first statement, and why. */
const ASKED_INSIDE: Record<string, string> = {
  installPermissions: "asks for each request, in its handlers: who asks and what (audio alone) are looked at first, so that no dialog is shown for a page or a camera; then the table; then macOS",
  releaseShortcut: "gives back a shortcut registerShortcut took: it can only undo",
};
/** Raw means reached outside powers.ts, each for one operation (file › function › means), and why.
 * They are the helper's own files, in its own folders (userData, which for a window on a Computer
 * is the pairing's, and its temporary files), its own native addons, and this Mac's own core. */
const OWN = "in the helper's own folder (userData)";
/** Settings › Computer's files (computers.ts), behind the power `computer.admin` (refused to a window on a Computer). */
const CONNECT = "in the helper's own folder (userData/connect), behind the power computer.admin";
const EXCEPTIONS: Record<string, string> = {
  "check-admission.ts › verifyBundlePeer › fs.realpathSync": "resolves this helper executable and its enclosing app shell during native parent admission",
  "check-admission.ts › verifyBundlePeer › fs.lstatSync": "checks that the kernel-reported parent is the enclosing app shell file",
  "check-admission.ts › verifyShellPeer › fs.realpathSync": "verifies the kernel-reported shell executable and its expected installation root before loading the desktop",
  "check-admission.ts › verifyShellPeer › fs.lstatSync": "checks ownership of the shell executable and its receipt before loading the desktop",
  "check-admission.ts › verifyShellPeer › fs.readFileSync": "reads the kernel-reported shell executable and its receipt to verify admission before loading the desktop",
  "check-shield.ts › admitCheckPromptData › fs.realpathSync": "resolves the already authenticated shield profile before admitting prompt answers",
  "check-shield.ts › admitCheckPromptData › fs.lstatSync": "checks the shield profile's device, inode, owner and mode before admitting prompt answers",
  "check-shield.ts › requestCheckPrompt › fs.lstatSync": "checks that the fixed launcher endpoint is a private socket in the verified profile",
  "check-shield.ts › protectCheckSessions/protectProfile › .registerPreloadScript": "loads the fixed check print refusal into protected frame preloads",
  "check-shield.ts › refusePermissions › .setPermissionCheckHandler": "returns false for every permission check",
  "check-shield.ts › refusePermissions › .setPermissionRequestHandler": "denies every permission request without calling the system",
  "background.ts › collaudoHelper › fs.existsSync": "looks for the Collaudo's marker in its own bundle, to refuse a lone start (docs/collaudo.md)",
  "background-pages.ts › quietPages › fs.existsSync": "checks that the bundle carries the background's page guard",
  "background-pages.ts › quietPages/protect › .registerPreloadScript": "loads the fixed background page guard (no dialog, print, Picture-in-Picture or full screen) into a Collaudo's frames while it is in the background",
  "browser-downloads.ts › BrowserDownloads.read › fs.readFile": `the browser's list of downloads, ${OWN}`,
  "browser-downloads.ts › BrowserDownloads.save › fs.mkdir": `the browser's list of downloads, ${OWN}`,
  "browser-downloads.ts › BrowserDownloads.save › fs.writeFile": `the browser's list of downloads, ${OWN}`,
  "browser-downloads.ts › BrowserDownloads.save › fs.rename": `the browser's list of downloads, ${OWN}`,
  "browser-history.ts › BrowserHistory.read › fs.readFile": `the browser's history, ${OWN}`,
  "browser-history.ts › BrowserHistory.write › packages/shared/src/io.ts:atomicWrite": `the browser's history, ${OWN}`,
  "drafts-store.ts › durableWrite › fs.open": "another Computer's typed drafts and the attempts of its Returns, sealed, in that Computer's folder beside this helper's profile (userData's parent: computers/<pin>), only for its pages inside this window, held by this helper's main process as that Computer's one arbiter (stage 3): bozze.json written whole, its temporary file opened 0600 and fsynced, then its folder opened and fsynced, before any answer",
  "drafts-store.ts › durableWrite › fs.rename": "another Computer's typed drafts and the attempts of its Returns, sealed, in that Computer's folder beside this helper's profile (userData's parent: computers/<pin>), only for its pages inside this window, held by this helper's main process as that Computer's one arbiter (stage 3): the fsynced temporary file renamed over bozze.json",
  "drafts-store.ts › durableWrite › fs.unlink": "another Computer's typed drafts and the attempts of its Returns, sealed, in that Computer's folder beside this helper's profile (userData's parent: computers/<pin>), only for its pages inside this window, held by this helper's main process as that Computer's one arbiter (stage 3): the temporary file of a write that failed removed",
  "drafts-store.ts › draftsStore/reset › fs.rename": "another Computer's typed drafts and the attempts of its Returns, sealed, in that Computer's folder beside this helper's profile (userData's parent: computers/<pin>), only for its pages inside this window, held by this helper's main process as that Computer's one arbiter (stage 3): «Ricomincia da vuoto…», the person's own gesture after a warning, only for a bozze.json that cannot be read or does not open, and only for the unavailability the page saw: renamed aside as it is under a name never used before (bozze-messe-da-parte-<time>[-n].json), never read nor rewritten",
  "drafts-store.ts › exists › fs.access": "another Computer's typed drafts and the attempts of its Returns, sealed, in that Computer's folder beside this helper's profile (userData's parent: computers/<pin>), only for its pages inside this window, held by this helper's main process as that Computer's one arbiter (stage 3): «Ricomincia da vuoto…» asks whether a set-aside name is taken, so the file goes aside under a name never used before; reads nothing",
  "drafts-store.ts › draftsStore/migrated › fs.lstatSync": "only the presence of the native draft archive beside this store, with a fixed name and no link followed, to refuse writes after migration",
  "drafts-store.ts › draftsStore/start › fs.readFile": "another Computer's typed drafts and the attempts of its Returns, sealed, in that Computer's folder beside this helper's profile (userData's parent: computers/<pin>), only for its pages inside this window, held by this helper's main process as that Computer's one arbiter (stage 3): bozze.json read once, at the first page's call; one that cannot be read makes the store unavailable, never written over",
  "drafts-store.ts › draftsStore/setAside › fs.readFile": "another Computer's typed drafts and the attempts of its Returns, sealed, in that Computer's folder beside this helper's profile (userData's parent: computers/<pin>), only for its pages inside this window, held by this helper's main process as that Computer's one arbiter (stage 3): bozze-da-parte.json read to add to it",
  "drafts-store.ts › draftsStore/setAside › packages/shared/src/io.ts:atomicWrite": "another Computer's typed drafts and the attempts of its Returns, sealed, in that Computer's folder beside this helper's profile (userData's parent: computers/<pin>), only for its pages inside this window, held by this helper's main process as that Computer's one arbiter (stage 3): bozze-da-parte.json, 0600",
  "browser-stream.ts › socketPlace › fs.mkdir": `the folder of the socket serving this Computer's browser pictures, ${OWN} (s/), or, when that path would pass macOS's 104 bytes, a folder of this user's own in /tmp, owner-only`,
  "browser-stream.ts › socketPlace › fs.chmod": `that socket's folder owner-only, ${OWN} (s/)`,
  "browser-stream.ts › socketPlace › fs.lstat": `whether the short /tmp folder of that socket is this user's own, owner-only, not a link: read only`,
  "browser-stream.ts › BrowserStreams.listen › fs.rm": `a socket file this helper left at its last end, replaced`,
  "browser-stream.ts › BrowserStreams.listen › fs.chmod": `the pictures' socket owner-only`,
  "browser-stream.ts › BrowserStreams.close › fs.rm": `this helper's pictures' socket removed at its end`,
  "browser-host.ts › BrowserHost.keepEvidence › fs.mkdir": `a screenshot kept as a chat's evidence, ${OWN} (browser/evidence)`,
  "browser-host.ts › BrowserHost.keepEvidence › fs.writeFile": `a screenshot kept as a chat's evidence, ${OWN} (browser/evidence)`,
  "browser-host.ts › BrowserHost.openEvidence › fs.realpath": `an evidence link resolved inside the evidence folder, ${OWN}; opening it is powers.ts's`,
  "browser-migration.ts › migrateToSharedProfile › fs.existsSync": `the browser's profiles and the migration's marker, ${OWN}`,
  "browser-migration.ts › migrateToSharedProfile › fs.readdir": `the browser's profiles and the migration's marker, ${OWN}`,
  "browser-migration.ts › migrateToSharedProfile › fs.stat": `the browser's profiles and the migration's marker, ${OWN}`,
  "browser-migration.ts › migrateToSharedProfile › fs.mkdir": `the browser's profiles and the migration's marker, ${OWN}`,
  "browser-migration.ts › migrateToSharedProfile › fs.writeFile": `the browser's profiles and the migration's marker, ${OWN}`,
  "browser-migration.ts › removeMoved › fs.readFile": `the migration's marker and the profiles it moved, ${OWN}`,
  "browser-migration.ts › removeMoved › fs.rm": `the migration's marker and the profiles it moved, ${OWN}`,
  "browser-migration.ts › removeMoved › fs.writeFile": `the migration's marker and the profiles it moved, ${OWN}`,
  "browser-session.ts › SessionCookies.save › fs.rm": `the browser's sealed sign-ins, ${OWN}`,
  "browser-session.ts › SessionCookies.save › fs.mkdir": `the browser's sealed sign-ins, ${OWN}`,
  "browser-session.ts › SessionCookies.save › fs.writeFile": `the browser's sealed sign-ins, ${OWN}`,
  "browser-session.ts › SessionCookies.save › fs.rename": `the browser's sealed sign-ins, ${OWN}`,
  "browser-session.ts › SessionCookies.restore › fs.readFile": `the browser's sealed sign-ins, ${OWN}`,
  "browser-session.ts › SessionCookies.restore › fs.rm": `the browser's sealed sign-ins, ${OWN}`,
  "browser-vault.ts › BrowserVault.read › fs.readFile": `the saved passwords' sealed file, ${OWN}; a Computer is refused the vault (computer.ts)`,
  "browser-vault.ts › BrowserVault.set › fs.mkdir": `the saved passwords' sealed file, ${OWN}; a Computer is refused the vault (computer.ts)`,
  "browser-vault.ts › BrowserVault.set › fs.writeFile": `the saved passwords' sealed file, ${OWN}; a Computer is refused the vault (computer.ts)`,
  "browser-vault.ts › BrowserVault.set › fs.rename": `the saved passwords' sealed file, ${OWN}; a Computer is refused the vault (computer.ts)`,
  "browser-vault.ts › BrowserVault.merge › fs.mkdir": `the saved passwords' sealed file, ${OWN}; a Computer is refused the vault (computer.ts)`,
  "browser-vault.ts › BrowserVault.merge › fs.writeFile": `the saved passwords' sealed file, ${OWN}; a Computer is refused the vault (computer.ts)`,
  "browser-vault.ts › BrowserVault.merge › fs.rename": `the saved passwords' sealed file, ${OWN}; a Computer is refused the vault (computer.ts)`,
  "computers.ts › computers › packages/connect/src/app-files.ts:connectSettingsWriter": `Settings › Computer's switch, bridge and name, ${CONNECT} (settings.json): this helper is its one writer`,
  "computers.ts › computers/forget › packages/connect/src/app-files.ts:pairedComputers": `the Computer's name for «Dimentica»'s refusal, ${CONNECT} (computers/): read only`,
  "computers.ts › computers › packages/connect/src/app-files.ts:contacts": `when each paired Computer was last reached, ${CONNECT} (contacts/<key>.json)`,
  "computers.ts › computers/visitors › fs.existsSync": `whether this Mac's Connect key exists, ${CONNECT} (identity/): a read that makes nothing`,
  "computers.ts › computers/visitors › packages/connect/src/trust.ts:readTrust": `who may come in, this Mac's trust list, ${CONNECT} (identity/)`,
  "computers.ts › computers/visitors › packages/connect/src/trust.ts:readSeen": `when each came in last, beside the trust list, ${CONNECT} (identity/)`,
  "computers.ts › computers/others › packages/connect/src/app-files.ts:pairedComputers": `the Computers this Mac pairs with, ${CONNECT} (computers/): read only`,
  "computers.ts › computers/others › packages/connect/src/meter.ts:liveRoad": `the road each open window on a Computer is on, as that window's own process keeps it, ${CONNECT} (roads/<key>.chat.<pid>.json and the single window's helper's roads/<key>.helper.<pid>.json, one per process, 0600): read, and whether each writer is alive; a file of a writer that died and is stale is taken away (kill with signal 0: no signal is sent)`,
  "computers.ts › computers/checkOne › packages/connect/src/app-files.ts:pairedComputers": `the Computers this Mac pairs with, ${CONNECT} (computers/): read only`,
  "computers.ts › computers/checkOne › packages/connect/src/probe.ts:probeComputer": `a look at a paired Computer by its pairing's roads (its address, the bridge the person set), with this Mac's Connect key, ${CONNECT}`,
  "computers.ts › computers/removeVisitor › packages/connect/src/trust.ts:forgetDevice": `«Rimuovi»: one computer out of this Mac's trust list, ${CONNECT} (identity/)`,
  "computers.ts › computers/renameVisitor › packages/connect/src/trust.ts:renameDevice": `a computer of this Mac's trust list renamed, ${CONNECT} (identity/)`,
  "computers.ts › computers/visitors › packages/connect/src/trust.ts:readScreen": `which computers of the list may control this Mac's screen, beside the trust list, ${CONNECT} (identity/): read only`,
  "computers.ts › computers/setScreen › packages/connect/src/trust.ts:allowScreen": `«<nome> può controllare lo schermo»: the consent for one computer of this Mac's trust list, beside it, ${CONNECT} (identity/)`,
  "computers.ts › computers/stopScreen › packages/connect/src/trust.ts:allowScreen": `«Interrompi»: the consent for one computer of this Mac's trust list taken away before its viewing is ended, ${CONNECT} (identity/)`,
  "computers.ts › computers/openScreen › packages/connect/src/app-files.ts:pairedComputers": `the Computers this Mac pairs with, ${CONNECT} (computers/): read only, before «Schermo» starts its viewing`,
  "computers.ts › computers/rename › packages/connect/src/app-files.ts:pairedComputers": `the Computers this Mac pairs with, ${CONNECT} (computers/): read only`,
  "computers.ts › computers/rename › packages/connect/src/computer-file.ts:saveComputer": `a paired Computer renamed in its pairing file, ${CONNECT} (computers/), under its publication lock; an open «Dimentica» of it finished first (its window's folder, its contact, its mark: forget.ts)`,
  "computers.ts › computers/open › packages/connect/src/app-files.ts:pairedComputers": `the Computers this Mac pairs with, ${CONNECT} (computers/): read only`,
  "computers.ts › computers/check › packages/connect/src/app-files.ts:pairedComputers": `the Computers this Mac pairs with, ${CONNECT} (computers/): read only`,
  "computers.ts › computers/show › packages/connect/src/app-files.ts:pairedComputers": `the Computers this Mac pairs with, ${CONNECT} (computers/): read only, before «Mostra» asks the shell to list one again`,
  "computers.ts › computers/offer › packages/connect/src/room.ts:readRoom": `this Mac's room, ${CONNECT} (identity/room.json): read only`,
  "computers.ts › computers/roomBridge › fs.existsSync": `whether this Mac's Connect key exists, ${CONNECT} (identity/): a read that makes nothing`,
  "computers.ts › computers/adopt › fs.readFile": `a checkout's .git/config, in the folder the person chose on this Mac's own page, read to find its origin: read only`,
  "computers.ts › computers/foldersView › fs.lstat": `whether each folder added on this Mac's own page for the other Computers is still the directory it was (device and inode), never through a link: read only`,
  "computers.ts › computers › packages/connect/src/app-files.ts:adoptedWriter": `the checkouts adopted for the other Computers, ${CONNECT} (adopted.json): this helper is its one writer`,
  "computers.ts › computers/followTrust › fs.existsSync": `whether this Mac's Connect folder exists, ${CONNECT} (identity/): a read that makes nothing`,
  "computers.ts › computers/followTrust › fs.watch": `the trust list's folder watched, ${CONNECT} (identity/), so that an open page follows a pairing made elsewhere (the command line): reads nothing, writes nothing`,
  "computers.ts › computers/roomBridge › packages/connect/src/room.ts:readRoom": `the bridge this Mac's room is on, for the page's question before another bridge (S2), ${CONNECT} (identity/): read only`,
  "computers.ts › computers/offer › packages/connect/src/pairing.ts:offerPairing": `«Abbina un computer»: a pairing through the bridge the person set; trusts the other in this Mac's list, ${CONNECT} (identity/)`,
  "computers.ts › computers/accept › packages/connect/src/pairing.ts:acceptPairing": `«Aggiungi»: a pairing through the bridge the person set; saves the Computer's file, ${CONNECT} (computers/), finishing first an open «Dimentica» of the same Computer (forget.ts)`,
  "computers.ts › computers/accept › packages/connect/src/app-files.ts:pairingSeen": `which pairing file «Aggiungi» just saved, ${CONNECT} (computers/): a stat, read only`,
  "computers.ts › computers/accept › packages/connect/src/app-files.ts:recordIfStillPaired": `the contact of the pairing just saved, ${CONNECT} (contacts/<key>.json), only if that pairing is still on disk, under its publication lock`,
  "computers.ts › computers/checkOne › packages/connect/src/app-files.ts:pairingSeen": `which pairing file a check starts from, ${CONNECT} (computers/): a stat, read only`,
  "computers.ts › computers/checkOne › packages/connect/src/app-files.ts:recordIfStillPaired": `a check's contact, ${CONNECT} (contacts/<key>.json), only if the pairing it checked is still on disk, under its publication lock`,
  "computer.ts › fromEnvironment › fs.readFileSync": "the Computer's name, read from the pairing's file the shell names (CADREGA_COMPUTER); never written",
  "computer.ts › setConsent › fs.readFileSync": "the consents the table keeps in the window's folder (the pairing's): the table's own",
  "computer.ts › need › fs.writeFileSync": "a yes the table keeps in the window's folder (the pairing's): the table's own",
  "main.ts › holdThisComputer › packages/connect/src/computer-locks.ts:holdInWindowProfile": "another Computer's helper inside this Mac's single window holds that Computer's window folder as a window on it does (holdComputerWindow: the use lock, shared, for its whole life) and checks its own profile inside it (<window folder>/in-window, the very folder its shell made), never the mirror window's userData; writes nothing but the lock file",
  "main.ts › holdThisComputer › packages/connect/src/computer-locks.ts:holdComputerWindow": "a window on another Computer holds its own folder (this helper's userData) through that Computer's use lock, shared, for its whole life (connect/.locks/profiles/<key>.lock of the data folder that paired it); reads its pairing file and looks for an open «Dimentica», writes nothing but the lock file",
  "main.ts › forkCore › child_process.fork": "this Mac's own core (the app's, outside helper mode), run by Electron as Node: not an app, nothing a page names",
  "pill.ts › loadGlass › require() of a module named at run time": "the helper's own native addon (glass.node), beside its code",
  "main.ts › savedLanguage › fs.readFileSync": `only the language from appearance.json in this helper's userData at startup, ${OWN}`,
  "pill.ts › PillWindow.saved › fs.readFileSync": `where the pill was left (pill.json), ${OWN}`,
  "pill.ts › PillWindow.save › packages/shared/src/io.ts:atomicWrite": `where the pill was left (pill.json), ${OWN}`,
  "pip.ts › PipWindow.constructor › fs.readFileSync": `the deck's place and size (pip.json), ${OWN}`,
  "pip.ts › PipWindow.save › packages/shared/src/io.ts:atomicWrite": `the deck's place and size (pip.json), ${OWN}`,
  "remote.ts › loadRemote › require() of a module named at run time": "the helper's own native addon (remote.node, the surfaces' layers), beside its code",
  "shell-host.ts › ShellHost.dragStarted › fs.mkdtemp": "a drag's picture for the shell, in a temporary folder of the helper's own (cadrega-drag-)",
  "shell-host.ts › ShellHost.dragStarted › fs.writeFile": "a drag's picture for the shell, in a temporary folder of the helper's own (cadrega-drag-)",
  "shell-host.ts › ShellHost.unpicture › fs.rm": "a drag's picture the shell never took, removed from the helper's own temporary folder",
  "trackpad.ts › loadTrackpad › require() of a module named at run time": "the helper's own native addon (trackpad.node), beside its code",
};

type Use = { file: string; operation: string; means: string; line: number; node: ts.Node };
const isFunction = (n: ts.Node | undefined) => !!n && (ts.isArrowFunction(n) || ts.isFunctionExpression(n));
/** The named functions around a node, outermost first: «Class.method/inner», or «(module)». */
function operationOf(node: ts.Node) {
  const names: string[] = [];
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    const owner = ts.isClassLike(n.parent) && n.parent.name ? n.parent.name.text + "." : "";
    let name: string | undefined;
    if (ts.isFunctionDeclaration(n) && n.name) name = n.name.text;
    else if (ts.isMethodDeclaration(n) || ts.isGetAccessor(n) || ts.isSetAccessor(n) || ts.isPropertyDeclaration(n)) name = owner + n.name.getText();
    else if (ts.isConstructorDeclaration(n)) name = owner + "constructor";
    else if ((ts.isVariableDeclaration(n) || ts.isPropertyAssignment(n)) && isFunction(n.initializer)) name = n.name.getText();
    if (name) names.unshift(name);
  }
  return names.join("/") || "(module)";
}
/** An identifier that names a value here, not a declaration's or a property's name. */
function isReference(id: ts.Identifier) {
  const p = id.parent;
  if (ts.isImportSpecifier(p) || ts.isImportClause(p) || ts.isNamespaceImport(p) || ts.isImportEqualsDeclaration(p)) return false;
  if (ts.isPropertyAccessExpression(p) && p.name === id) return false;
  if ((ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p) || ts.isPropertySignature(p) || ts.isMethodSignature(p) || ts.isGetAccessor(p) || ts.isSetAccessor(p) || ts.isEnumMember(p)) && p.name === id) return false;
  if ((ts.isBindingElement(p) && p.propertyName === id) || ((ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isFunctionDeclaration(p) || ts.isClassDeclaration(p)) && p.name === id)) return false;
  if (ts.isTypeReferenceNode(p) || ts.isQualifiedName(p) || ts.isLabeledStatement(p)) return false;
  return true;
}
function sourcesOf(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? entry.name === "node_modules" ? [] : sourcesOf(join(dir, entry.name))
      : /\.(m|c)?(t|j)sx?$/.test(entry.name) && !/\.test\.|\.d\.ts$/.test(entry.name) ? [join(dir, entry.name)] : [],
  );
}
const read = (file: string) => ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
/** A module of the repository by an import's specifier, from a file at `from` (null: not one of the repository's). */
function repositoryModule(from: string, spec: string, root: string): string | null {
  let base: string;
  if (spec.startsWith(".")) base = resolve(dirname(from), spec);
  else if (spec.startsWith("@cadrega/")) base = join(root, "packages", spec.slice(9).split("/")[0]!, "src", "index");
  else return null;
  for (const candidate of [base, base + ".ts", base + ".tsx", join(base, "index.ts")]) if (existsSync(candidate) && /\.tsx?$/.test(candidate)) return candidate;
  return base + ".ts";
}
/**
 * A member named literally, in any of its forms: `x.name`, `x["name"]`, `{ name } = x`, and whether
 * `x` is `this`. ONE recogniser for the helper's scan and for the one-level-out one (`reaches`), so
 * that the two cannot see different things (Astra's fifth reading: one saw the dot, not the bracket).
 */
function literalMember(n: ts.Node): { name: string; at: ts.Node; onThis: boolean } | undefined {
  if (ts.isPropertyAccessExpression(n)) return { name: n.name.text, at: n.name, onThis: n.expression.kind === ts.SyntaxKind.ThisKeyword };
  if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression)) return { name: n.argumentExpression.text, at: n, onThis: n.expression.kind === ts.SyntaxKind.ThisKeyword };
  if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)) {
    const key = n.propertyName ?? n.name;
    if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) return { name: key.text, at: n, onThis: false };
  }
  return undefined;
}
/** A string that literalMember reads as a member's name: not counted again as a string. */
const isMemberKey = (n: ts.Node) => (ts.isElementAccessExpression(n.parent) && n.parent.argumentExpression === n) || (ts.isBindingElement(n.parent) && n.parent.propertyName === n);
/** A way to a module without importing it, or code made at run time, at this node: what it is, or nothing. Shared by both scans. */
function moduleWithoutImport(n: ts.Node): string | undefined {
  const member = literalMember(n);
  if (member && (ACCESSORS.has(member.name) || (AMBIGUOUS_ACCESSORS.has(member.name) && !member.onThis))) return `module accessor .${member.name}`;
  // Named as a string elsewhere (Reflect.get(process, "getBuiltinModule")).
  if (ts.isStringLiteralLike(n) && ACCESSORS.has(n.text) && !isMemberKey(n)) return `"${n.text}"`;
  if (ts.isIdentifier(n) && isReference(n)) {
    // `require` anywhere but called with a module's name (Astra's FQ1c: `const take = require`).
    if (n.text === "require" && !(ts.isCallExpression(n.parent) && n.parent.expression === n)) return "require (as a value)";
    if (CODE_AT_RUN_TIME.has(n.text)) return `${n.text} (code made at run time)`;
  }
  return undefined;
}

/** Whether a module of the repository reaches this Mac's files or processes, itself or through what it imports. */
function reaches(file: string, root: string, seen = new Map<string, boolean>()): boolean {
  if (seen.has(file)) return seen.get(file)!;
  seen.set(file, false);
  if (!existsSync(file)) return false;
  const s = read(file);
  let found = false;
  const visit = (n: ts.Node) => {
    if (found) return;
    let spec: string | undefined;
    if ((ts.isImportDeclaration(n) && !n.importClause?.isTypeOnly) || (ts.isExportDeclaration(n) && !n.isTypeOnly)) spec = n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier) ? n.moduleSpecifier.text : undefined;
    else if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require"))) spec = n.arguments[0] && ts.isStringLiteralLike(n.arguments[0]) ? n.arguments[0].text : "(dynamic)";
    if (spec !== undefined) {
      const module = repositoryModule(file, spec, root);
      // A Node module the helper has not classified (node:module, node:vm, node:worker_threads…) counts as one that reaches.
      const builtin = isBuiltin(spec) && !MODULES.has(spec) && !MODULES.has("node:" + spec);
      if (FS.has(spec) || PROCESSES.has(spec) || builtin || spec === "electron" || spec === "(dynamic)" || (module && reaches(module, root, seen))) found = true;
    }
    // A module reached without importing it, or code made at run time: the same recogniser as the helper's scan.
    if (moduleWithoutImport(n)) found = true;
    ts.forEachChild(n, visit);
  };
  visit(s);
  seen.set(file, found);
  return found;
}

/** Every raw means of acting on this Mac that the sources of `desktop` reach, file by file. */
function scan(desktop: string, root = process.cwd()) {
  const uses: Use[] = [];
  // A copy of apps/desktop (the controls below) still imports the repository's own modules.
  const copyRoot = resolve(desktop, "../..");
  for (const path of sourcesOf(desktop)) {
    const file = relative(desktop, path);
    const s = read(path);
    const tracked = new Map<string, string>();
    const namespaces = new Map<string, string>();
    const use = (node: ts.Node, means: string, operation = operationOf(node)) => {
      // The shield must finish its last diagnostic before exiting. The launcher
      // owns this stderr destination. This call cannot choose a file or seek.
      const call = node.parent;
      if (file === "check-shield.ts" && operation === "failShield" && means === "fs.writeSync" &&
          ts.isCallExpression(call) && call.expression === node && call.arguments.length === 2) {
        const [fd, message] = call.arguments;
        if (fd && message && ts.isNumericLiteral(fd) && fd.text === "2" && !ts.isSpreadElement(message)) return;
      }
      uses.push({ file, operation, means, line: s.getLineAndCharacterOfPosition(node.getStart(s)).line + 1, node });
    };
    const moduleKind = (spec: string) => (FS.has(spec) ? "fs" : PROCESSES.has(spec) ? "child_process" : spec);
    const imported = (node: ts.Node, spec: string, clause: { names: Array<[string, string]>; namespace?: string }) => {
      const kind = moduleKind(spec);
      if (kind === "fs" || kind === "child_process") {
        for (const [name, local] of clause.names) tracked.set(local, `${kind}.${name}`);
        if (clause.namespace) namespaces.set(clause.namespace, kind);
        return;
      }
      if (spec === "electron") {
        for (const [name, local] of clause.names)
          if (ELECTRON.has(name)) {
            use(node, `electron.${name}`, "(import)");
            tracked.set(local, `electron.${name}`);
          } else if (!ELECTRON_CLASSIFIED[name]) use(node, `electron.${name} (not classified)`, "(import)");
        if (clause.namespace) namespaces.set(clause.namespace, "electron");
        return;
      }
      const module = repositoryModule(path, spec, copyRoot);
      if (module) {
        const inRepository = relative(copyRoot, module);
        const own = !inRepository.startsWith(DESKTOP + "/") ? join(root, inRepository) : module;
        if (inRepository.startsWith(DESKTOP + "/") || !reaches(own, root)) return;
        const allowed = OUTSIDE[inRepository] ?? {};
        for (const [name, local] of clause.names) {
          if (allowed[name] === MEANS) tracked.set(local, `${inRepository}:${name}`);
          else if (!allowed[name]) use(node, `${inRepository}:${name} (not classified)`, "(import)");
        }
        if (clause.namespace) use(node, `${inRepository}:* (not classified)`, "(import)");
        return;
      }
      if (!MODULES.has(spec)) use(node, `module ${spec} (not classified)`, "(import)");
    };
    const visit = (n: ts.Node) => {
      // A means received as a value: Electron's type for it, imported or named (Electron.Clipboard).
      if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && n.moduleSpecifier.text === "electron" && n.importClause?.namedBindings && ts.isNamedImports(n.importClause.namedBindings))
        for (const e of n.importClause.namedBindings.elements)
          if (ELECTRON_TYPES.has((e.propertyName ?? e.name).text)) use(n, `electron.${(e.propertyName ?? e.name).text} (a means's type)`, "(import)");
      if (ts.isQualifiedName(n) && ts.isIdentifier(n.left) && n.left.text === "Electron" && ELECTRON_TYPES.has(n.right.text)) use(n, `Electron.${n.right.text} (a means's type)`);
      if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && !n.importClause?.isTypeOnly) {
        const clause = n.importClause;
        const bindings = clause?.namedBindings;
        imported(n, n.moduleSpecifier.text, {
          names: [
            ...(bindings && ts.isNamedImports(bindings) ? bindings.elements.filter((e) => !e.isTypeOnly).map((e): [string, string] => [(e.propertyName ?? e.name).text, e.name.text]) : []),
          ],
          namespace: bindings && ts.isNamespaceImport(bindings) ? bindings.name.text : clause?.name?.text,
        });
      } else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference) && ts.isStringLiteral(n.moduleReference.expression))
        imported(n, n.moduleReference.expression.text, { names: [], namespace: n.name.text });
      else if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier) && !n.isTypeOnly) {
        const kind = moduleKind(n.moduleSpecifier.text);
        if (kind === "fs" || kind === "child_process" || kind === "electron") use(n, `${kind} (re-exported)`, "(module)");
        else imported(n, n.moduleSpecifier.text, { names: [] });
      } else if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require"))) {
        const how = n.expression.kind === ts.SyntaxKind.ImportKeyword ? "import()" : "require()";
        const argument = n.arguments[0];
        if (!argument || !ts.isStringLiteralLike(argument)) use(n, `${how} of a module named at run time`);
        else {
          const kind = moduleKind(argument.text);
          if (kind === "fs" || kind === "child_process" || kind === "electron") use(n, `${kind} (${how})`);
          else imported(n, argument.text, { names: [] });
        }
      } else if (ts.isIdentifier(n) && isReference(n)) {
        if (tracked.has(n.text)) use(n, tracked.get(n.text)!);
        else if (namespaces.has(n.text)) {
          const kind = namespaces.get(n.text)!;
          const member = ts.isPropertyAccessExpression(n.parent) && n.parent.expression === n ? n.parent.name.text : "*";
          if (kind !== "electron" || ELECTRON.has(member) || member === "*") use(n, `${kind}.${member}`);
          else if (!ELECTRON_CLASSIFIED[member]) use(n, `electron.${member} (not classified)`);
        }
      }
      // Members named literally, ways to a module without importing it, strings that name a means:
      // the recognisers shared with `reaches`.
      const member = literalMember(n);
      if (member && METHODS.has(member.name)) use(member.at, `.${member.name}`);
      const without = moduleWithoutImport(n);
      if (without) use(n, without);
      if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && ELECTRON.has(n.expression.text) && !tracked.has(n.expression.text)) use(n, `electron.${n.expression.text}`);
      if (ts.isStringLiteralLike(n) && (COMMANDS.has(n.text) || METHODS.has(n.text)) && !isMemberKey(n) && !ts.isImportDeclaration(n.parent) && !ts.isExternalModuleReference(n.parent))
        use(n, COMMANDS.has(n.text) ? `devtools ${n.text}` : `"${n.text}"`);
      ts.forEachChild(n, visit);
    };
    visit(s);
  }
  return uses;
}

/** powers.ts's own structure: each raw means inside an exported operation, which takes its actor
 * first and asks the table (computer.ts's, not a look-alike) as its first statement. */
function powersProblems(desktop: string, uses: Use[]) {
  const problems: string[] = [];
  const s = read(join(desktop, "powers.ts"));
  const fromTable = new Set<string>();
  for (const statement of s.statements)
    if (ts.isImportDeclaration(statement) && (statement.moduleSpecifier as ts.StringLiteral).text === "./computer" && statement.importClause?.namedBindings && ts.isNamedImports(statement.importClause.namedBindings))
      for (const e of statement.importClause.namedBindings.elements) if (!e.propertyName) fromTable.add(e.name.text);
  const declared = new Set<string>();
  const visit = (n: ts.Node) => {
    if ((ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n)) && n.name && ts.isIdentifier(n.name)) declared.add(n.name.text);
    ts.forEachChild(n, visit);
  };
  visit(s);
  const asks = ["need", "needNow", "localOnly", "granted"].filter((name) => fromTable.has(name) && !declared.has(name));
  const isAsk = (e: ts.Expression, awaited: boolean): boolean => {
    if (ts.isAwaitExpression(e)) return isAsk(e.expression, true);
    if (!ts.isCallExpression(e) || !ts.isIdentifier(e.expression) || !asks.includes(e.expression.text)) return false;
    const last = e.arguments.at(-1);
    if (!last || !ts.isIdentifier(last) || last.text !== "who") return false;
    // need() answers later: not awaited, it would not stop what follows.
    return e.expression.text === "need" ? awaited : e.expression.text !== "granted";
  };
  const asksFirst = (fn: ts.FunctionDeclaration) => {
    const who = fn.parameters[0];
    if (!who || !ts.isIdentifier(who.name) || who.name.text !== "who" || who.questionToken || who.initializer || who.type?.getText() !== "Actor") return false;
    const first = fn.body?.statements[0];
    if (!first) return false;
    if (ts.isExpressionStatement(first)) return isAsk(first.expression, false);
    if (!ts.isIfStatement(first) || first.elseStatement) return false;
    const c = first.expression;
    const then = ts.isBlock(first.thenStatement) && first.thenStatement.statements.length === 1 ? first.thenStatement.statements[0]! : first.thenStatement;
    return (
      ts.isPrefixUnaryExpression(c) && c.operator === ts.SyntaxKind.ExclamationToken && ts.isCallExpression(c.operand) && ts.isIdentifier(c.operand.expression) &&
      c.operand.expression.text === "granted" && asks.includes("granted") && ts.isIdentifier(c.operand.arguments.at(-1)!) && (c.operand.arguments.at(-1) as ts.Identifier).text === "who" &&
      (ts.isReturnStatement(then) || ts.isThrowStatement(then))
    );
  };
  const operations = new Set<ts.FunctionDeclaration>();
  for (const u of uses.filter((u) => u.file === "powers.ts")) {
    let top: ts.Node = u.node;
    while (top.parent && !ts.isSourceFile(top.parent)) top = top.parent;
    const exported = ts.isFunctionDeclaration(top) && top.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (u.operation === "(import)" && ts.isImportDeclaration(top)) continue;
    if (!exported) problems.push(`powers.ts:${u.line} ${u.means} outside an exported operation`);
    else operations.add(top as ts.FunctionDeclaration);
  }
  for (const fn of operations) {
    const name = fn.name!.text;
    if (ASKED_INSIDE[name]) continue;
    if (!asksFirst(fn)) problems.push(`powers.ts ${name}: does not take its actor first and ask the table as its first statement`);
  }
  for (const name of Object.keys(ASKED_INSIDE)) if (![...operations].some((fn) => fn.name!.text === name)) problems.push(`powers.ts ${name}: listed as asking inside, but reaches no raw means`);
  return problems;
}

const key = (u: Pick<Use, "file" | "operation" | "means">) => `${u.file} › ${u.operation} › ${u.means}`;
/** What breaks rule 2 in a copy of apps/desktop (or in apps/desktop itself). */
function violations(desktop: string, root = process.cwd()) {
  const uses = scan(desktop, root);
  const outside = uses.filter((u) => u.file !== "powers.ts");
  const found = new Set(outside.map(key));
  return [
    ...powersProblems(desktop, uses),
    ...outside.filter((u) => !EXCEPTIONS[key(u)]).map((u) => `${u.file}:${u.line} ${u.operation} › ${u.means}`),
    ...Object.keys(EXCEPTIONS).filter((k) => !found.has(k)).map((k) => `an exception no longer used: ${k}`),
  ];
}

it("only powers.ts reaches the raw means of acting on this Mac, and each of its operations asks the table first", () => {
  const uses = scan(DESKTOP);
  // The scan finds what it looks for (it cannot pass on nothing).
  const held = new Set(uses.filter((u) => u.file === "powers.ts").map((u) => u.means));
  for (const means of ["electron.shell", "child_process.execFile", ".loadURL", ".setSavePath", "electron.globalShortcut", ".createFromPath", ".createThumbnailFromPath", ".setPermissionCheckHandler", ".setPermissionRequestHandler", ".askForMediaAccess", "fs.writeFile", "fs.realpath", "fs.existsSync", "devtools DOM.setFileInputFiles", ".appsFor"])
    expect(held, means).toContain(means);
  expect(violations(DESKTOP)).toEqual([]);
});

it("every exception names one operation and says why", () => {
  for (const [name, reason] of Object.entries(EXCEPTIONS)) {
    expect(name.split(" › ")).toHaveLength(3);
    expect(name.split(" › ")[1]).not.toBe("(module)");
    expect(reason.length).toBeGreaterThan(20);
  }
});

// ---- GPT-6 Astra's three mutations (review-tests/third-scans.review.test.ts, Q1), kept as negative
// controls. Adapted: the product's scan runs as a function on a temporary copy of apps/desktop
// (Astra's harness extracted the old `sinks()` and the test's body with the AST and bound
// readdirSync/readFileSync to the copy); the mutations are Astra's, word for word; the expectation
// is that the copy has violations (Astra's: that the old test throws). Added: the same for an
// alias, a namespace import, a require, a sub-folder, and an operation of powers.ts that asks late.
function onCopy(mutate: (desktop: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "connect-scan-"));
  try {
    const desktop = join(dir, DESKTOP);
    cpSync(DESKTOP, desktop, { recursive: true, filter: (from) => !from.includes("node_modules") && (!extname(from) || /\.(m|c)?(t|j)sx?$/.test(from)) });
    mutate(desktop);
    return violations(desktop);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}
it("control: a copy of apps/desktop as it is passes, and an ordinary unguarded openPath fails", () => {
  expect(onCopy(() => {})).toEqual([]);
  expect(onCopy((d) => writeFileSync(join(d, "review-added.ts"), "function unsafe(p:string){return shell.openPath(p)}"))).not.toEqual([]);
});
it.each([
  ["stdout", "writeSync(1, line)"],
  ["a chosen descriptor", "writeSync(fd, line)"],
  ["a path", "writeSync(path, line)"],
  ["an explicit position", "writeSync(2, line, 0)"],
  ["spread arguments", "writeSync(2, ...args)"],
])("the shield stderr diagnostic does not exempt a synchronous write to %s", (_, replacement) => {
  expect(onCopy((d) => {
    const path = join(d, "check-shield.ts");
    const source = readFileSync(path, "utf8");
    const diagnostic = 'writeSync(2, line + "\\n")';
    expect(source).toContain(diagnostic);
    writeFileSync(path, source.replace(diagnostic, replacement));
  })).toEqual([expect.stringMatching(/check-shield\.ts:\d+ failShield › fs\.writeSync/)]);
});

it("Q1a: a new helper that writes a local file without the table fails", () => {
  expect(onCopy((d) => writeFileSync(join(d, "review-added.ts"), "import {writeFile} from 'node:fs/promises'; export async function saveFromPage(path:string,bytes:Uint8Array){await writeFile(path,bytes)}"))).not.toEqual([]);
});
it("Q1b: browser-host.ts's other loads do not excuse a new arbitrary loadURL", () => {
  expect(onCopy((d) => appendFileSync(join(d, "browser-host.ts"), "\nfunction unguardedNewPage(contents:any,url:string){return contents.loadURL(url)}\n"))).not.toEqual([]);
});
it("Q1c: a guard in dead code does not guard a power", () => {
  expect(onCopy((d) => writeFileSync(join(d, "review-added.ts"), "function unsafe(p:string){if(false){localOnly('files')}return shell.openPath(p)}"))).not.toEqual([]);
});
it.each([
  ["an alias", "import { writeFile as put } from 'fs'; export const save = (p: string) => put(p, '');"],
  ["a namespace", "import * as files from 'node:fs'; export const save = (p: string) => files.writeFileSync(p, '');"],
  ["a require", "export const save = (p: string) => require('node:fs').writeFileSync(p, '');"],
  ["a re-export", "export { writeFile } from 'node:fs/promises';"],
  ["Electron's shell renamed", "import { shell as s } from 'electron'; export const open = (p: string) => s.openPath(p);"],
  ["a process", "import { spawn } from 'node:child_process'; export const run = (app: string) => spawn('open', ['-a', app]);"],
  ["a module never classified", "import { outputFile } from 'fs-extra'; export const save = (p: string) => outputFile(p, '');"],
  ["a computed method", "export const load = (c: any, url: string) => c['loadURL'](url);"],
])("control: %s reaching this Mac outside powers.ts fails, in a sub-folder too", (_, text) => {
  expect(onCopy((d) => writeFileSync(join(d, "review-added.ts"), text))).not.toEqual([]);
  expect(onCopy((d) => (mkdirSync(join(d, "deeper")), writeFileSync(join(d, "deeper", "review-added.ts"), text)))).not.toEqual([]);
});
// ---- GPT-6 Astra's fourth reading (review-tests/fourth-scans.review.test.ts, FQ1): three literal ways
// past the scan. Its three mutations are copied word for word and run on a copy as above (Astra
// extracted the scanner's declarations from this file and ran them; here they are called directly).
// Added: their siblings, each a way to a module or a means without importing it by name.
it.each([
  ["FQ1: process.getBuiltinModule", "export const saveFromPage=(path:string,bytes:string)=>process.getBuiltinModule('node:fs').writeFileSync(path,bytes);"],
  ["FQ1b: Electron's clipboard received as a parameter", "export function readFromPage(e:Electron.Clipboard){return e.readText();}"],
  ["FQ1c: require through an alias", "const take = require; const files = take('node:fs'); export const saveFromPage=(p:string)=>files.writeFileSync(p,'');"],
  ["createRequire", "import { createRequire } from 'node:module'; const r = createRequire(__filename); export const f=(p:string)=>r('fs').writeFileSync(p,'');"],
  ["createRequire from the bare module", "import m from 'module'; export const f=(p:string)=>m.createRequire(__filename)('fs').writeFileSync(p,'');"],
  ["module.require", "export const f=(p:string)=>module.require('fs').writeFileSync(p,'');"],
  ["process.mainModule", "export const f=(p:string)=>(process as any).mainModule.require('fs').writeFileSync(p,'');"],
  ["process.binding", "export const f=()=>(process as any).binding('fs');"],
  ["process._linkedBinding", "export const f=()=>(process as any)._linkedBinding('electron_common_clipboard');"],
  ["process.dlopen", "export const f=(m:any,p:string)=>process.dlopen(m,p);"],
  ["getBuiltinModule destructured", "const { getBuiltinModule } = process; export const f=(p:string)=>getBuiltinModule('node:fs').writeFileSync(p,'');"],
  ["getBuiltinModule in brackets", "export const f=(p:string)=>(process as any)['getBuiltinModule']('fs').writeFileSync(p,'');"],
  ["getBuiltinModule from node:process", "import { getBuiltinModule } from 'node:process'; export const f=()=>getBuiltinModule('fs');"],
  ["import() of fs", "export const f=async(p:string)=>(await import('node:fs/promises')).writeFile(p,'');"],
  ["import() of node:module", "export const f=async()=>(await import('node:module')).createRequire(__filename);"],
  ["require passed as an argument", "function run(load:(m:string)=>any){return load('fs')} export const f=()=>run(require);"],
  ["eval", "export const f=(p:string)=>eval('require')('fs').writeFileSync(p,'');"],
  ["new Function", "export const f=()=>new Function('return process')();"],
  ["node:vm", "import { runInThisContext } from 'node:vm'; export const f=()=>runInThisContext('process');"],
  ["a worker", "import { Worker } from 'node:worker_threads'; export const f=()=>new Worker('x');"],
  ["Electron's clipboard type imported", "import type { Clipboard } from 'electron'; export function keep(c: Clipboard){ return c; }"],
  ["the clipboard's method on any object", "export function put(c:any){ return c.writeText('x'); }"],
  ["a picture of the screens", "import { desktopCapturer } from 'electron'; export const f=()=>desktopCapturer.getSources({types:['screen']});"],
  ["a process of Electron's", "import { utilityProcess } from 'electron'; export const f=(m:string)=>utilityProcess.fork(m);"],
  ["an Electron name never classified", "import { powerSaveBlocker } from 'electron'; export const f=()=>powerSaveBlocker.start('prevent-app-suspension');"],
  ["an Electron namespace's member", "import * as E from 'electron'; export const f=()=>E.desktopCapturer;"],
  ["a page saved to a path", "export const f=(c:any,p:string)=>c.savePage(p,'HTMLComplete');"],
  ["the downloads' folder moved", "export const f=(s:any,p:string)=>s.setDownloadPath(p);"],
])("control: %s outside powers.ts fails, in a sub-folder too", (_, text) => {
  expect(onCopy((d) => writeFileSync(join(d, "review-added.ts"), text))).not.toEqual([]);
  expect(onCopy((d) => (mkdirSync(join(d, "deeper")), writeFileSync(join(d, "deeper", "review-added.ts"), text)))).not.toEqual([]);
});
it("control: a module of the repository that reaches a module without importing it counts as reaching this Mac", () => {
  const dir = mkdtempSync(join(tmpdir(), "connect-reaches-"));
  try {
    const cases: Record<string, boolean> = {
      "plain.ts": false,
      "builtin.ts": true,
      "accessor.ts": true,
      "alias.ts": true,
      "vm.ts": true,
      "through.ts": true,
    };
    writeFileSync(join(dir, "plain.ts"), "import { join } from 'node:path'; export const f = (a: string) => join(a, 'b');");
    writeFileSync(join(dir, "builtin.ts"), "export const f = () => process.getBuiltinModule('node:fs');");
    writeFileSync(join(dir, "accessor.ts"), "export const f = () => (process as any).binding('fs');");
    writeFileSync(join(dir, "alias.ts"), "const take = require; export const f = () => take('fs');");
    writeFileSync(join(dir, "vm.ts"), "import { runInThisContext } from 'node:vm'; export const f = () => runInThisContext('1');");
    writeFileSync(join(dir, "through.ts"), "export { f } from './builtin';");
    for (const [file, expected] of Object.entries(cases)) expect(reaches(join(dir, file), dir), file).toBe(expected);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
// GPT-6.2 Astra's fifth reading (review-tests/fifth-scan-parity.review.test.ts): `reaches` saw a literal
// accessor in dot form and missed it in brackets. Copied (dot and bracket, inert references); added:
// the destructured and string forms, and the same forms through the helper's own scan, which must agree.
it("control: both scans see a literal accessor in every form, alike", () => {
  const forms = [
    "export const member = process.getBuiltinModule;",
    "export const member = process['getBuiltinModule'];",
    "export const { getBuiltinModule: member } = process;",
    "export const member = Reflect.get(process, 'getBuiltinModule');",
    "export const member = (process as any)['binding'];",
  ];
  const dir = mkdtempSync(join(tmpdir(), "connect-scan-parity-"));
  try {
    for (const text of forms) {
      writeFileSync(join(dir, "reference.ts"), text);
      expect(reaches(join(dir, "reference.ts"), dir, new Map()), text).toBe(true);
      expect(onCopy((d) => writeFileSync(join(d, "review-added.ts"), text)), text).not.toEqual([]);
    }
    // And neither takes the helper's own members for a module's way in.
    writeFileSync(join(dir, "reference.ts"), "export class A { require(x: string) { return x; } binding = new Map(); f() { return [this.require('a'), this['binding']]; } }");
    expect(reaches(join(dir, "reference.ts"), dir, new Map())).toBe(false);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
it("control: an operation of powers.ts that acts before asking, or asks in dead code, fails", () => {
  const swap = (d: string, from: string, to: string) => {
    const file = join(d, "powers.ts");
    const text = readFileSync(file, "utf8");
    expect(text).toContain(from);
    writeFileSync(file, text.replace(from, to));
  };
  expect(onCopy((d) => swap(d, `  localOnly("Mostrare un file di questo Mac nel Finder", who);\n  nativeInteraction(() => shell.showItemInFolder(path), "reveal in Finder");`, `  nativeInteraction(() => shell.showItemInFolder(path), "reveal in Finder");\n  localOnly("Mostrare un file di questo Mac nel Finder", who);`))).not.toEqual([]);
  expect(onCopy((d) => swap(d, `  localOnly("Mostrare un file di questo Mac nel Finder", who);`, `  if (false) localOnly("Mostrare un file di questo Mac nel Finder", who);`))).not.toEqual([]);
  expect(onCopy((d) => swap(d, `  await need("files.chosen", who);\n  admit();\n  await writeFile(path, text,`, `  need("files.chosen", who);\n  admit();\n  await writeFile(path, text,`))).not.toEqual([]);
  expect(onCopy((d) => writeFileSync(join(d, "powers.ts"), readFileSync(join(d, "powers.ts"), "utf8") + "\nfunction helper(p: string) { return shell.openPath(p); }\n"))).not.toEqual([]);
});

it("tab creation, the one way into this Mac's browser, holds the browser power", () => {
  const text = readFileSync("apps/desktop/browser-host.ts", "utf8");
  const create = text.slice(text.indexOf("  private create("), text.indexOf("): Runtime {", text.indexOf("  private create(")) + 400);
  expect(create).toMatch(/if \(!granted\("browser", actor\(\)\)\) throw/);
});

// ---- From GPT-6 Astra's second review (review-tests/second-boundary.review.test.ts and
// second-native.review.test.ts). The real handlers are extracted from the sources with the AST and
// run with stand-ins for Electron, as Astra wrote them. Adapted: the bindings hold the table of
// powers and the real operations of powers.ts (extracted the same way, with stand-ins for Electron,
// fs and child_process inside them); S9a runs showTab with create() refusing as the real one does;
// S9b lists apps through the real listApps, not a stand-in.
const source = (file: string) => ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
const code = (text: string, bindings: Record<string, unknown> = {}) =>
  new Function(...Object.keys(bindings), "return " + ts.transpileModule("(" + text + ")", { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText)(...Object.values(bindings));
function method(file: string, name: string, bindings: Record<string, unknown> = {}) {
  const s = source(file);
  let found: ts.MethodDeclaration | undefined;
  const visit = (n: ts.Node) => {
    if (ts.isMethodDeclaration(n) && n.name.getText(s) === name) found = n;
    ts.forEachChild(n, visit);
  };
  visit(s);
  if (!found?.body) throw Error(name);
  const isAsync = found.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ? "async " : "";
  return code(`${isAsync}function(${found.parameters.map((p) => p.getText(s)).join(",")}) ${found.body.getText(s)}`, bindings);
}
function functionDeclaration(file: string, name: string, bindings: Record<string, unknown>) {
  const s = source(file);
  const declaration = s.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === name)!;
  return code(declaration.getText(s).replace(/^export\s+/, ""), bindings);
}
function variable(file: string, name: string, bindings: Record<string, unknown> = {}) {
  const s = source(file);
  let text = "";
  const visit = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && n.name.getText(s) === name && n.initializer) text = n.initializer.getText(s);
    ts.forEachChild(n, visit);
  };
  visit(s);
  return code(text, bindings);
}
function callback(file: string, call: string, bindings: Record<string, unknown> = {}) {
  const s = source(file);
  let text = "";
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && n.expression.getText(s) === call) text = n.arguments[0]!.getText(s);
    ts.forEachChild(n, visit);
  };
  visit(s);
  return code(text, bindings);
}
const guards = { need, needNow, granted, localOnly, remoteComputer, actor, refusedInBackground: () => false };
/** One of powers.ts's real operations, with the table, and stand-ins for what it reaches. */
const power = (name: string, bindings: Record<string, unknown> = {}) => functionDeclaration("apps/desktop/powers.ts", name, { ...guards, ...bindings });
function remote(yes = false) {
  setComputer("Fixture remote");
  setConsent({ file: "/nonexistent/review-consents.json", ask: async () => yes });
}

it("S2: a first microphone consent does not authorize a camera request", async () => {
  remote(true);
  const contents = {};
  const result = vi.fn();
  const request = callback("apps/desktop/powers.ts", "session.defaultSession.setPermissionRequestHandler", {
    trusted: (v: unknown, _origin: string, mainFrame: boolean) => v === contents && mainFrame, who: actor(),
    UI_PERMISSIONS: variable("apps/desktop/powers.ts", "UI_PERMISSIONS"), ...guards,
    systemPreferences: { getMediaAccessStatus: () => "granted", askForMediaAccess: async () => true }, process: { platform: "darwin" },
  });
  request(contents, "media", result, { isMainFrame: true, requestingUrl: "http://127.0.0.1:1234", mediaTypes: ["video"] });
  await vi.waitFor(() => expect(result).toHaveBeenCalled());
  expect(result).toHaveBeenCalledWith(false);
  // And the microphone, consented, still goes through macOS's own check.
  const audio = vi.fn();
  request(contents, "media", audio, { isMainFrame: true, requestingUrl: "http://127.0.0.1:1234", mediaTypes: ["audio"] });
  await vi.waitFor(() => expect(audio).toHaveBeenCalledWith(true));
});

it("S3: a download of this Mac's browser is refused before it is given a path", () => {
  remote(true);
  const item = { getFilename: () => "fixture.command", getURL: () => "https://example.invalid/file", getTotalBytes: () => 10, setSavePath: vi.fn(), cancel: vi.fn(), on: vi.fn(), once: vi.fn() };
  const exists = vi.fn(() => false);
  const startDownload = power("startDownload", { app: { getPath: () => "/tmp/fixture-only/Downloads" }, existsSync: exists, basename, extname, join });
  const host: Record<string, unknown> = { items: new Map(), lists: new Map([["p", []]]), load: async () => {}, save: vi.fn() };
  method("apps/desktop/browser-downloads.ts", "start", { MAX: 1000, randomUUID: () => "id", ...guards, startDownload }).call(host, item, "p", "chat");
  expect(item.setSavePath).not.toHaveBeenCalled();
  expect(item.cancel).toHaveBeenCalled();
  // Not even the Downloads folder was looked at.
  expect(exists).not.toHaveBeenCalled();
});

it("S9a: a browser tab restored from a Computer's workspace does not open this Mac's browser without a consent", async () => {
  remote(false);
  const loadURL = vi.fn(async () => {});
  const contents = { loadURL, executeJavaScriptInIsolatedWorld: async () => true };
  const bfile = "apps/desktop/browser-host.ts";
  const browser: Record<string, any> = { tabs: new Map(), shown: new Map(), restored: Promise.resolve(), layout: () => {}, windowOf: () => ({ getNativeWindowHandle: () => Buffer.alloc(0) }), state: () => ({ tabs: [] }) };
  // create() as the real one begins: the browser power, or nothing.
  browser.create = () => {
    if (!granted("browser", actor())) throw new Error("refused");
    return { view: { webContents: contents } };
  };
  const loadPage = power("loadPage", { PAGES: variable("apps/desktop/powers.ts", "PAGES", { isEntryPoint }) });
  browser.showTab = method(bfile, "showTab", { ...guards, z, browserUrl, loadPage, ownerSchema: variable(bfile, "ownerSchema", { z }), sizeSchema: variable(bfile, "sizeSchema", { z }) }).bind(browser);
  const host: Record<string, any> = { browser, replace: async () => {}, surfaces: new Map(), follow: () => {}, chrome: () => {}, poll: () => {} };
  host.openBrowser = method("apps/desktop/shell-host.ts", "openBrowser", { ...guards, WORLD: 1, FRAMES: "", setTimeout: (fn: () => void) => (queueMicrotask(fn), 0) }).bind(host);
  const handle = method("apps/desktop/shell-host.ts", "handle", guards).bind(host);
  await handle({ type: "surface.browser", id: "tab:fixture", tabId: "00000000-0000-4000-8000-000000000001", conversationId: "00000000-0000-4000-8000-000000000002", url: "https://example.invalid/private-session", width: 800, height: 600 }).catch(() => {});
  expect(loadURL).not.toHaveBeenCalled();
});

it("S9b: the shell's own request for this Mac's apps lists none for a window on another Computer", async () => {
  remote(false);
  const exists = vi.fn(() => true);
  const listApps = power("listApps", { installed: undefined, existsSync: exists, join, homedir: () => "/tmp", nativeImage: {}, process: { platform: "darwin" } });
  const installedOpeners = functionDeclaration("apps/desktop/main.ts", "installedOpeners", { ...guards, listApps, OPENERS: [{ id: "finder", name: "Finder", app: "Finder" }] });
  const say = vi.fn();
  await method("apps/desktop/shell-host.ts", "handle", guards).call({ apps: { list: installedOpeners }, say }, { type: "openers" });
  expect(say).toHaveBeenCalledWith({ type: "openers", openers: [] });
  expect(exists).not.toHaveBeenCalled();
});

it("S9c: the shell's own «Apri con» does not act on a Computer's path as if it were this Mac's folder", async () => {
  remote(false);
  const openPath = vi.fn(async () => "");
  const execFile = vi.fn();
  const open = functionDeclaration("apps/desktop/main.ts", "openWith", {
    ...guards,
    OPENERS: [{ id: "vscode", name: "VS Code", app: "Visual Studio Code" }],
    process: { platform: "darwin" },
    folderOf: power("folderOf", { isAbsolute, existsSync: () => true, statSync: () => ({ isDirectory: () => true }) }),
    openPath: power("openPath", { shell: { openPath } }),
    openWithApp: power("openWithApp", { execFile }),
  });
  for (const id of ["finder", "vscode"]) await method("apps/desktop/shell-host.ts", "handle", guards).call({ apps: { open } }, { type: "open.with", id, path: "/tmp/fixture-only/remote-cwd" }).catch(() => {});
  expect(openPath).not.toHaveBeenCalled();
  expect(execFile).not.toHaveBeenCalled();
});


// ---- The pages' own uses of a value as HTML, a URL to open, or code (docs/connect.md, «Dove un
// dato diventa attivo nelle pagine»): each reviewed, counted per file. A new one fails here until
// it is reviewed and written in the list with its verdict.
const ACTIVE = /dangerouslySetInnerHTML|\.innerHTML\s*=|insertAdjacentHTML|outerHTML\s*=|srcdoc|srcDoc|window\.open\(|location\.(href|assign|replace)\b|document\.write|new Function\(|\beval\(/g;
const REVIEWED: Record<string, number> = {
  "AgentAvatar.tsx": 2,
  "AppearanceSettings.tsx": 1,
  // Static bundled SVG icon bodies from icons.ts (Wave R3 Cadrega icons; no runtime or remote strings).
  "EventIcons.tsx": 9,
  "ModelPicker.tsx": 1,
  // Static bundled SVG glyph map from icons.ts, indexed by a fixed permission mode key.
  "PermissionIcon.tsx": 1,
  "ProviderSettings.tsx": 1,
  // Static bundled SVG glyph map from icons.ts, indexed by fixed sidebar card keys.
  "SidebarCards.tsx": 1,
  // Static bundled icons.gauge SVG body.
  "UsageMenu.tsx": 1,
  // Private helper activityGlyph() only called with static bundled icons.* strings.
  "activity/glyphs.tsx": 1,
  // The Bot Cubo's still and its frames (bots/cubo): SVG made of numbers and the palette's
  // colours; a Bot's shape and colour arrive clamped (botShape, botColor), no text reaches it.
  "bots/BotAvatar3d.tsx": 1,
  "bots/GroupAvatar.tsx": 1,
  "bots/cubo/index.ts": 1,
  "canvas/canvasApp.js": 18,
  "canvas/pageGutter.js": 4,
  "chromeMotion.ts": 1,
  "code/ReviewCodeView.tsx": 1,
  "contextGlyphs.tsx": 1,
  // Private helper toolbarGlyph() only called with static bundled SVG markup from icons.ts / literals.
  "imagine/ImagineControls.tsx": 1,
  // Static bundled glyphs table from icons.ts, with static fallback glyphs.sparkle.
  "island/icons.tsx": 1,
  "media/mediaActions.ts": 1,
  // A helper of the island's review tests (it reads a source file with node:fs and TypeScript):
  // imported by *.test.ts alone, never bundled into a page (main line, merged 18 November).
  "notch/review-source.ts": 1,
  // 2 reviewed window.open(..., "_blank", "noopener,noreferrer") + 1 static bundled prGlyphs[shape] SVG body.
  "pullRequests.tsx": 3,
  "sidebarIcons.tsx": 1,
  // SpIcon inserts only the body from the bundled SPAZIO_ICONS table.
  "spazio/SpazioUI.tsx": 1,
  // A helper of stage 3's page tests (it reads Composer.tsx with node:fs and TypeScript, as
  // notch/review-source.ts does): imported by *.test.ts alone, never bundled into a page.
  "surfaces/continuityHarness.ts": 1,
  "ui.tsx": 2,
};
function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : /\.(tsx?|js)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [join(dir, entry.name)] : []));
}
it("every use in the pages of a value as HTML, an address to open or code is one reviewed", () => {
  const counted: Record<string, number> = {};
  for (const file of walk("apps/renderer/src")) {
    const n = (readFileSync(file, "utf8").match(ACTIVE) ?? []).length;
    if (n) counted[file.slice("apps/renderer/src/".length)] = n;
  }
  expect(counted).toEqual(REVIEWED);
});
