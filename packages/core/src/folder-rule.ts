import { lstatSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { t } from "@cadrega/i18n";
import { excluded, type FolderExclusion, type FolderScope } from "../../shared/src/folder-scope";

/**
 * Who a request speaks for, decided once in server.ts from the credential alone
 * (request-actor.ts), never from anything a command says: this Mac's own pages (`local`, the
 * core's token, and the core itself), or a window on another Mac reaching this Computer through
 * its Connect host (`remote`, the remote credential of remote-credential.ts).
 */
export type RequestActor = "local" | "remote";

/** What a request does with the folder it names: only a save asks more of this Mac's own pages. */
export type FolderPurpose = "read" | "change" | "save" | "register";

/** A folder this rule excludes for remote requests, with exceptions for workspaces the core
 * creates inside it, such as Bots' workspaces and forks' worktrees. */
export interface ReservedFolder {
  readonly path: string;
  readonly except?: readonly string[];
}

export interface FolderPlaces {
  /** Where a save may go, for every actor: a chat's folder or the default project, exactly. */
  readonly known: () => Iterable<string>;
  /** The Computer's own workspaces: the folders its chats work in, made here by its person, by
   * the core (a chat without a project, a Bot, a fork) or brought in from its own agents' history. */
  readonly workspaces: () => Iterable<string>;
  /** Paths the core's file operations exclude for remote requests, even inside a workspace.
   * Without this list, the rule refuses all remote paths. Agents and terminals run under the
   * host user's OS permissions (docs/connect.md). */
  readonly reserved?: readonly ReservedFolder[];
  /** The home folder (the places' rule: never its Library from above); the process's own when not given. */
  readonly home?: string;
}

declare const admitted: unique symbol;
/**
 * A folder the rule admitted for one actor: the only key to the file service (engine.ts,
 * `requireWorkspace` takes one) and to a walk of its tree (`readFolder` of
 * shared/src/folder-scope.ts, which applies `exclusions` to every entry). Made only by
 * `admitFolder`, and by `coreFolder` for the core's own folders; nothing else can make one, so a
 * new way to the file service cannot skip the rule (folder-rules.test.ts, folder-walks.test.ts).
 */
export interface AdmittedFolder extends FolderScope {
  /** The folder as the request named it: the file service works as before. */
  readonly cwd: string;
  /** The reserved folders under it, relative to it (with the workspaces kept inside them): what
   * every walk of its tree leaves out, entry by entry. Empty for this Mac's own pages. */
  readonly exclusions: readonly FolderExclusion[];
  /** Whether an answer may name this path (relative to `cwd`): never what is reserved. */
  shows(path: string): boolean;
  readonly [admitted]: true;
}

/** Said to the person on the other Mac, in the window's own words. */
export class FolderRefused extends Error {
  readonly code = "folder_refused";
}

const outsideMac = () => t("core.folder.outsideMac");
const reservedMac = () => t("core.folder.reservedMac");
const saveOnlyChat = () => t("core.folder.saveOnlyChat");

const within = (root: string, path: string) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
/**
 * A path as this disk compares names, case and Unicode normalisation folded (APFS by default takes
 * «LIBRARY» and «Library», «é» composed and decomposed, as one name). The Library and the reserved
 * places are decided on it, before anything is looked at: on a case-sensitive volume this refuses
 * too much, never too little (N1 of the second look).
 */
const fold = (path: string) => path.normalize("NFD").toLowerCase().normalize("NFD");
const withinFolded = (root: string, path: string) => within(fold(root), fold(path));

/** The real form of a path that may not exist yet: its deepest existing ancestor made real (links
 * followed, case and names as the disk has them), the rest as written. Null when a part of it
 * cannot be read (a loop of links, a permission). */
function realForm(path: string): string | null {
  let head = resolve(path);
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync.native(head), ...rest);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") return null;
      const parent = dirname(head);
      if (parent === head) return resolve(path);
      rest.unshift(basename(head));
      head = parent;
    }
  }
}

/** Both forms of a reserved folder, the written one and the real one: it may not exist yet, or
 * be reached through a link. */
const forms = (path: string) => [...new Set([resolve(path), realForm(path) ?? resolve(path)])];

/** The reserved folders under a real folder, relative to it: a folder the folder lies inside
 * leaves nothing out under it (the folder was admitted, so it is in a kept workspace). */
function exclusionsUnder(root: string, reserved: readonly ReservedFolder[]): FolderExclusion[] {
  const rel = (path: string) => relative(root, path).split(sep).join("/");
  const out = new Map<string, FolderExclusion>();
  for (const folder of reserved)
    for (const at of forms(folder.path)) {
      if (at === root || !within(root, at)) continue;
      const except = [...new Set((folder.except ?? []).flatMap(forms).filter((kept) => within(at, kept)).map(rel))];
      out.set(rel(at), { path: rel(at), except });
    }
  return [...out.values()];
}

/** Every entry under a folder the core itself made or chose for its own work: a staging copy, a
 * clone, a version of an app, a package found where the providers keep theirs. Nothing in it is
 * reserved. Never for a path a request names: folder-walks.test.ts says who may call it. */
export function coreFolder(cwd: string): AdmittedFolder {
  return { cwd, exclusions: [], shows: () => true } as unknown as AdmittedFolder;
}

/** Whether a path is inside a reserved place (and not in one of the workspaces kept there), on folded names (`fold`). */
function reservedTest(reserved: readonly ReservedFolder[]) {
  const folders = reserved.map((folder) => ({ at: forms(folder.path).map(fold), except: (folder.except ?? []).flatMap(forms).map(fold) }));
  return (path: string) => {
    const folded = fold(path);
    return folders.some((folder) => folder.at.some((at) => within(at, folded)) && !folder.except.some((except) => within(except, folded)));
  };
}

/**
 * THE rule for a path a request names (docs/connect.md, «Chi chiede: questo Mac o un altro Mac»),
 * called at the one place the file service is reached (engine.ts, `requireKnownFolder`).
 *
 * - This Mac's own pages: as before. A save goes only to a chat's folder (or the default
 *   project); everything else is admitted as named.
 * - A window on another Mac, in two steps (delivery 2, A1 of the aimed reading): the folder is
 *   EXACTLY an existing chat's folder, compared by real path; or it is a folder the places' rule
 *   (`admitRemotePlace`) admits under one of this Computer's projects only (never the «Cadrega
 *   projects» folder nor a folder added for browsing: a read from afar reaches no more than before),
 *   so never through a hidden folder, never into the home's Library from above, never through a
 *   link, decided on the path as written: the same refusal outside them whether the folder exists or
 *   not. Then neither it nor any path named in it (`paths`, relative to it) may be inside a reserved
 *   folder (the data folder, Connect's folder, the provider homes), even when a workspace holds them;
 *   a path that leads out of the folder is refused. A save asks, besides, what it asks of this Mac's
 *   own pages.
 */
export function admitFolder(
  actor: RequestActor,
  cwd: string,
  purpose: FolderPurpose,
  paths: readonly (string | undefined)[],
  places: FolderPlaces,
): AdmittedFolder {
  if (purpose === "save") {
    const target = resolve(cwd);
    if (![...places.known()].some((folder) => resolve(folder) === target)) throw new FolderRefused(saveOnlyChat());
  }
  if (actor === "local") return { cwd, exclusions: [], shows: () => true } as unknown as AdmittedFolder;
  if (actor !== "remote" || !places.reserved || !isAbsolute(cwd)) throw new FolderRefused(outsideMac());
  const reserved = reservedTest(places.reserved);
  const chats = [...new Set(places.workspaces())];
  if (!exactChatFolder(cwd, chats))
    try {
      admitRemotePlace(cwd, "list", { projects: chats, cadrega: null, added: [], reserved: places.reserved, home: places.home ?? homedir() });
    } catch (error) {
      const code = error instanceof RemotePlaceRefused ? error.code : "outside";
      throw new FolderRefused(code === "outside" ? outsideMac() : code === "reserved" && error instanceof Error && error.message === remotePlaceWord("reserved") ? reservedMac() : (error as Error).message);
    }
  let root: string;
  try {
    root = realpathSync.native(cwd);
    if (!statSync(root).isDirectory()) throw new Error("not a folder");
  } catch {
    throw new FolderRefused(outsideMac());
  }
  const workspaces = [...new Set(places.workspaces())].flatMap((folder) => {
    try {
      return [realpathSync.native(folder)];
    } catch {
      return [];
    }
  });
  if (!workspaces.some((workspace) => within(workspace, root))) throw new FolderRefused(outsideMac());
  if (reserved(root) || reserved(resolve(cwd))) throw new FolderRefused(reservedMac());
  for (const path of paths) {
    if (!path) continue;
    const lexical = resolve(root, path);
    if (!within(root, lexical)) throw new FolderRefused(outsideMac());
    const target = realForm(lexical);
    if (!target || !within(root, target)) throw new FolderRefused(outsideMac());
    if (reserved(lexical) || reserved(target)) throw new FolderRefused(reservedMac());
  }
  // Every descendant: what is reserved under the folder is left out of every walk of its tree
  // and of the names an answer lists, read without following links (`excluded`, one decision).
  const exclusions = exclusionsUnder(root, places.reserved);
  return { cwd, exclusions, shows: (path: string) => !excluded(exclusions, path) } as unknown as AdmittedFolder;
}

/** A clone destination the rule admitted (docs/connect.md, «Lavorare su un progetto di un altro Computer», step 2): its real path and the directory it is. */
export interface AdmittedDestination {
  readonly path: string;
  readonly dev: number;
  readonly ino: number;
}
const destinationMissing = () => t("core.folder.destinationMissing");
const destinationLink = () => t("core.folder.destinationLink");
const destinationReserved = () => t("core.folder.destinationReserved");
const destinationReplaced = () => t("core.folder.destinationReplaced");

/**
 * THE rule for a clone destination: when the person chooses it (on the Computer's own page), and
 * again just before anything is published in it (a clone, step 3). It must be an absolute path to a
 * real directory: not a link, and reached through none (its real path is the path given); neither
 * a reserved folder (the data folder, its Connect folder, the providers' homes) nor inside one, nor
 * holding one; and, once chosen, the SAME directory (`expected`: its device and inode then), so a
 * folder replaced under the same name is refused. It authorises nothing inside it: the destination
 * is not a workspace (`FolderPlaces.workspaces`), and a window on another Computer reaches only the
 * checkouts Cadrega cloned there or the person adopted.
 */
export function admitDestination(path: string, reserved: readonly ReservedFolder[], expected?: { dev: number; ino: number } | null): AdmittedDestination {
  if (!isAbsolute(path)) throw new FolderRefused(destinationMissing());
  const given = resolve(path);
  let link;
  try {
    link = lstatSync(given);
  } catch {
    throw new FolderRefused(destinationMissing());
  }
  if (link.isSymbolicLink()) throw new FolderRefused(destinationLink());
  if (!link.isDirectory()) throw new FolderRefused(destinationMissing());
  let real: string;
  try {
    real = realpathSync.native(given);
  } catch {
    throw new FolderRefused(destinationMissing());
  }
  if (real !== given) throw new FolderRefused(destinationLink());
  for (const folder of reserved)
    for (const at of forms(folder.path)) if (within(at, real) || within(real, at)) throw new FolderRefused(destinationReserved());
  if (expected && (expected.dev !== link.dev || expected.ino !== link.ino)) throw new FolderRefused(destinationReplaced());
  return { path: real, dev: link.dev, ino: link.ino };
}

/**
 * Delivery 2: a parent folder its owner ADDED on this Computer for the other Computers (Settings ›
 * Computer, «Cartelle per gli altri computer», written by this Computer's own window alone), with
 * the directory it was when added (device and inode): a folder replaced under its name is no root.
 */
export interface AddedRoot {
  readonly path: string;
  readonly dev: number;
  readonly ino: number;
}

/** Where a window on another Computer may browse, choose and create folders (`admitRemotePlace`). */
export interface RemotePlaces {
  /** This Computer's projects' folders: the folders its chats work in (as `FolderPlaces.workspaces`). */
  readonly projects: Iterable<string>;
  /** The «Cadrega projects» folder: made by the first folder created into it, never by a read; none when the layout gives none. */
  readonly cadrega: string | null;
  readonly added: readonly AddedRoot[];
  readonly reserved: readonly ReservedFolder[];
  /** The home folder: a listing never descends into its Library from a root above it. */
  readonly home: string;
}

type Kind = "project" | "cadrega" | "added";
/** A root as this listing sees it: `ok`, or why it cannot be used (an added one replaced, the «Cadrega projects» place not made, a link or not a folder there, gone). */
type RootState = "ok" | "replaced" | "unmade" | "link" | "missing";
interface Root {
  kind: Kind;
  given: string;
  /** Its real path, only when `ok`. */
  real: string | null;
  state: RootState;
}

const WORDS = {
  outside: "Da un altro computer si raggiungono solo le cartelle che questo Computer permette: i suoi progetti, la cartella «Progetti» di Cadrega e quelle aggiunte su questo Computer.",
  reserved: "Da un altro computer questa cartella non si raggiunge: tiene i dati di Cadrega o dei provider.",
  library: "Da un altro computer la Libreria di questo Mac non si raggiunge.",
  link: "Questa cartella è un collegamento, o si raggiunge attraverso uno: da un altro computer non si segue.",
  hidden: "Le cartelle nascoste non si raggiungono da un altro computer.",
  missing: "Questa cartella non c'è più, o non è una cartella.",
  replaced: "Questa cartella non è più quella aggiunta su questo Computer: aggiungila di nuovo in Impostazioni › Computer.",
  exists: "C'è già qualcosa con questo nome in questa cartella.",
  name: "Il nome non va bene per una cartella: niente «/», «\\» né «:», niente caratteri invisibili, di controllo o che girano il testo, non fatto solo di spazi o segni che non si vedono, non comincia con un punto o uno spazio, non finisce con un punto o uno spazio, al più 255 byte.",
  cadrega: "La cartella «Progetti» di Cadrega su questo Computer è un collegamento, o non è una cartella: da un altro computer non si usa. Va sistemata sul Computer stesso.",
} as const;

/** The words a refusal of the rule says (the core throws contracts' `FolderRefusal` with them). */
export type RemotePlaceRefusal = { code: "outside" | "reserved" | "link" | "hidden" | "missing" | "replaced" | "exists" | "name"; words: string };
export class RemotePlaceRefused extends Error {
  constructor(readonly code: RemotePlaceRefusal["code"], words: string) {
    super(words);
    this.name = "RemotePlaceRefused";
  }
}
const refuse = (code: RemotePlaceRefusal["code"], words?: string) => new RemotePlaceRefused(code, words ?? remotePlaceWord(code));

function realOf(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}
/** The home folder's Library in its real form (a home named through a link or an alias is compared as the disk has it). */
const libraryOf = (home: string) => join(realOf(home) ?? resolve(home), "Library");
/**
 * A path in the real form of its parent: the folder above made real (links followed, case and names
 * as the disk has them), its own name as written, never followed. For a place that may not exist yet,
 * and that must not be followed if it is a link.
 */
function realParentForm(path: string): string {
  const at = resolve(path);
  const parent = dirname(at);
  return parent === at ? at : join(realForm(parent) ?? parent, basename(at));
}

/**
 * Whether a chat's folder may be a ROOT a paired Computer browses and creates in (A1 of the aimed
 * reading): what the rule would admit as a root, as `admitAddedRoot` checks an added one: an existing
 * directory, not a link nor reached through one (its real path is its path), no hidden folder in its
 * path, not under the home's Library, not reserved nor inside a reserved place, not the disk's root nor
 * a folder holding the home folder. A chat's folder that is none of these still works from afar by the
 * exact-folder rule (`exactChatFolder`); it is not browsable.
 */
function projectRoot(path: string, reserved: (path: string) => boolean, library: string, homeReal: string): string | null {
  const given = resolve(path);
  let info;
  try {
    info = lstatSync(given);
  } catch {
    return null;
  }
  if (info.isSymbolicLink() || !info.isDirectory() || realOf(given) !== given) return null;
  if (given.split(sep).some((part) => part.startsWith("."))) return null;
  if (withinFolded(library, given) || reserved(given)) return null;
  if (dirname(given) === given || (given !== homeReal && within(given, homeReal))) return null;
  return given;
}

function rootsOf(places: RemotePlaces): Root[] {
  const reserved = reservedTest(places.reserved);
  const homeReal = realOf(places.home) ?? resolve(places.home);
  const library = join(homeReal, "Library");
  const roots: Root[] = [];
  for (const path of new Set([...places.projects].filter((p) => typeof p === "string" && isAbsolute(p)).map((p) => resolve(p)))) {
    const root = projectRoot(path, reserved, library, homeReal);
    if (root) roots.push({ kind: "project", given: root, real: root, state: "ok" });
  }
  if (places.cadrega && isAbsolute(places.cadrega)) {
    // In the real form of the folder that holds it, and never followed: a link there is not used (A6, A7).
    const given = realParentForm(places.cadrega);
    let state: RootState = "unmade";
    try {
      const info = lstatSync(given);
      state = info.isSymbolicLink() ? "link" : !info.isDirectory() ? "link" : realOf(given) === given ? "ok" : "link";
    } catch {}
    roots.push({ kind: "cadrega", given, real: state === "ok" ? given : null, state });
  }
  for (const added of places.added) {
    if (!isAbsolute(added.path)) continue;
    const given = resolve(added.path);
    let state: RootState = "replaced";
    try {
      const info = lstatSync(given);
      if (!info.isSymbolicLink() && info.isDirectory() && info.dev === added.dev && info.ino === added.ino && realOf(given) === given) state = "ok";
    } catch {}
    roots.push({ kind: "added", given, real: state === "ok" ? given : null, state });
  }
  return roots;
}

/** What `admitRemotePlace` gives: the folder's real path, and the root it is under. */
export interface AdmittedPlace {
  readonly path: string;
  readonly root: string;
  readonly kind: Kind;
  /** Only for the «Cadrega projects» root not made yet (`create` into it makes it first). */
  readonly unmade?: true;
}

/** The rule's view of the places, built ONCE for a request (a listing re-admits its entries with it, A3). */
export interface PlacesView {
  readonly roots: readonly Root[];
  readonly reserved: (path: string) => boolean;
  readonly library: string;
}
export function placesView(places: RemotePlaces): PlacesView {
  return { roots: rootsOf(places), reserved: reservedTest(places.reserved), library: libraryOf(places.home) };
}

/**
 * THE rule for what a window on another Computer may BROWSE, CHOOSE and CREATE IN on this Computer
 * (delivery 2; docs/connect.md, «Lavorare su un progetto di un altro Computer»), decided here, on the
 * Computer, at each use: `folders.list`, `folders.create`, `conversation.create` from afar in a folder
 * that is not exactly a chat's folder (`admitRemoteChat`), and every read from afar of a folder that is
 * not exactly a chat's folder (`admitFolder`, projects only). NARROW by default, widened only on this
 * Computer by its own window.
 *
 * - The places (roots): this Computer's projects' folders, each only if it could be a root
 *   (`projectRoot`: not hidden, not under the home's Library, not reserved, not a link, not the disk's
 *   root nor holding the home; a chat's folder that is none of these still works from afar exactly,
 *   and is not browsable); ONE «Cadrega projects» folder (the 19 November design's clone destination:
 *   the one chosen in Settings › Computer, else the place the installation's layout gives, as the core
 *   learns it from installation.rs's environment, never inside Cadrega's data: beside the chats' folder
 *   for the app and a repository's installation (`~/Documents/Cadrega Progetti`,
 *   `~/Documents/Cadrega 3 Progetti`) and for a scene (in its own folder, beside the chats' folder it
 *   names there); for the Collaudo, whose chats' folder lies inside its data, `<root>/progetti` in its
 *   own root beside its workspace, and a destination chosen there outside that root does not count
 *   (chat-workspace.ts `projectsPlace`; no environment name of its own); taken in the real form of the
 *   folder that holds it; NAMED before it exists and MADE only by the first folder created into it,
 *   never by a read; a link or something not a folder at its place is never followed nor used); and the
 *   parent folders its owner ADDED here, each still the same directory (device and inode) or `replaced`.
 * - Every answer about a path outside the places is decided on the path as written, before the disk is
 *   looked at beyond a root: the same refusal whether the path exists or not. `missing` is said only
 *   inside a place.
 * - A path is admitted when it is the root or under it, through no hidden folder (`hidden`), with no
 *   link between the root and it (`link`, said at the first link, walking from the root with lstat,
 *   before anything beyond it is looked at), an existing directory (`missing`, at the first part absent).
 * - «Never ~/Library» means: a path under the home folder's Library (in its real form) is refused when
 *   its root is not itself there (a listing never descends into it, as into a hidden folder); a root
 *   that IS under ~/Library (a folder added there, the «Cadrega projects» place there) is listed and
 *   created in like any other; a project there is no root (above).
 * - The reserved places (Cadrega's data but the workspaces the core makes in it, the Connect folder,
 *   the providers' homes) are refused wherever they are, also when a root holds them (`reserved`), and
 *   never listed nor created.
 * - Anything else: `outside`. When in doubt, refused, and the words say where on this Computer more
 *   is allowed. This Mac's own pages never pass here.
 */
export function admitRemotePlace(path: string, purpose: "list" | "create" | "chat", places: RemotePlaces | PlacesView): AdmittedPlace {
  const view = "roots" in places ? places : placesView(places);
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\u0000")) throw refuse("outside");
  const lexical = resolve(path);
  const containing = view.roots.filter((root) => within(root.given, lexical)).sort((a, b) => b.given.length - a.given.length);
  const root = containing[0];
  if (!root) throw refuse(view.reserved(lexical) ? "reserved" : "outside");
  if (root.state === "replaced") throw refuse("replaced");
  if (root.state === "link") throw refuse("link", remotePlaceWord("cadrega"));
  if (root.state === "unmade") {
    // Named, not made: only a creation into it, which makes it first.
    if (purpose === "create" && lexical === root.given) {
      if (view.reserved(lexical)) throw refuse("reserved");
      return { path: root.given, root: root.given, kind: "cadrega", unmade: true };
    }
    throw refuse("missing");
  }
  if (root.real === null) throw refuse("missing");
  const rel = relative(root.given, lexical);
  const parts = rel ? rel.split(sep) : [];
  // On the path as written: the same answer whether anything is there.
  if (parts.some((part) => part.startsWith("."))) throw refuse("hidden");
  const expected = join(root.real, ...parts);
  // The Library and the reserved places on folded names, before anything is looked at (N1).
  if (withinFolded(view.library, expected) && !withinFolded(view.library, root.real)) throw refuse("reserved", remotePlaceWord("library"));
  if (view.reserved(lexical) || view.reserved(expected)) throw refuse("reserved");
  // Walking from the root, one name at a time, never through a link: «link» at the first link or at
  // the first name the disk has in another case or normalisation (not the folder named), «missing» at
  // the first part absent; nothing beyond any of them looked at. Every part walked is in a folder the
  // asker may list: no answer depends on anything it could not list.
  let at = root.real;
  for (const part of parts) {
    at = join(at, part);
    let info;
    try {
      info = lstatSync(at);
    } catch {
      throw refuse("missing");
    }
    if (info.isSymbolicLink()) throw refuse("link");
    if (!info.isDirectory()) throw refuse("missing");
    if (realOf(at) !== at) throw refuse("link");
  }
  // The disk's own form of the whole (the root itself included): not the folder named otherwise.
  if (realOf(expected) !== expected) throw refuse("link");
  return { path: expected, root: root.real, kind: root.kind };
}

/** The roots as `folders.roots` lists them: the projects (in the order given), the «Cadrega projects» folder, the added ones still the same directory. */
export function remoteRoots(projectsInOrder: readonly string[], places: RemotePlaces): Array<{ path: string; name: string; kind: Kind; made?: boolean }> {
  const view = placesView(places);
  const out: Array<{ path: string; name: string; kind: Kind; made?: boolean }> = [];
  const seen = new Set<string>();
  const add = (path: string, kind: Kind, made?: boolean) => {
    if (seen.has(path) || view.reserved(path)) return;
    seen.add(path);
    out.push({ path, name: basename(path) || path, kind, ...(made === undefined ? {} : { made }) });
  };
  const projects = new Map(view.roots.filter((r) => r.kind === "project").map((r) => [r.given, r]));
  for (const path of projectsInOrder) {
    const root = projects.get(resolve(path));
    if (root) add(root.given, "project");
  }
  // Named also when it cannot be used: listing or creating in it then says why.
  const cadrega = view.roots.find((r) => r.kind === "cadrega");
  if (cadrega) add(cadrega.given, "cadrega", cadrega.state !== "unmade");
  for (const r of view.roots) if (r.kind === "added" && r.state === "ok") add(r.given, "added");
  return out;
}

/**
 * Whether a subfolder found in a listing of an admitted place is admitted too, decided on its name
 * with the view built once for the listing (A3): a directory entry that is not a link (the listing
 * reads entries without following them) under a place already admitted is admitted unless it is
 * hidden, under the home's Library from a root that is not there, or reserved.
 */
export function childAdmitted(at: AdmittedPlace, view: PlacesView): (name: string) => boolean {
  const rootInLibrary = withinFolded(view.library, at.root);
  return (name) => {
    if (!name || name.startsWith(".") || name.includes(sep) || name.includes("\u0000")) return false;
    const child = join(at.path, name);
    if (!rootInLibrary && withinFolded(view.library, child)) return false;
    return !view.reserved(child);
  };
}

/**
 * The new folder `folders.create` would make in an admitted place, checked BEFORE anything is made
 * (the unmade «Cadrega projects» folder included): its name (`checkFolderName`), and its own path as
 * the rule decides any path, so that a reserved place that does not exist yet, or the home's Library,
 * is never creatable.
 */
export function newFolderIn(at: AdmittedPlace, name: unknown, view: PlacesView): string {
  const checked = checkFolderName(name);
  const target = join(at.path, checked);
  if (!withinFolded(view.library, at.root) && withinFolded(view.library, target)) throw refuse("reserved", remotePlaceWord("library"));
  if (view.reserved(target)) throw refuse("reserved");
  return target;
}

/**
 * A folder a request from afar names that is EXACTLY an existing chat's folder (A1, A8, and the
 * replaced chat folder of the second look): the path asked is that chat's folder as written, or the
 * same folder in another case or normalisation the disk takes for it, never a link elsewhere that
 * leads there; and the folder the chat was born in is STILL a real directory at use (lstat: not a
 * link, not reached through one). What is admitted is that path, never a link's target. Anything
 * else, a subfolder of a project included, goes through `admitRemotePlace`. Null for anything that is
 * not one, whether it exists or not.
 */
export function exactChatFolder(cwd: string, chats: Iterable<string>): string | null {
  if (typeof cwd !== "string" || !isAbsolute(cwd) || cwd.includes("\u0000")) return null;
  const asked = resolve(cwd);
  const key = fold(asked);
  for (const chat of new Set([...chats].filter((c) => typeof c === "string" && isAbsolute(c)).map((c) => resolve(c)))) {
    if (fold(chat) !== key) continue;
    let info;
    try {
      info = lstatSync(chat);
    } catch {
      continue;
    }
    if (info.isSymbolicLink() || !info.isDirectory() || realOf(chat) !== chat) continue;
    if (asked === chat || realOf(asked) === chat) return chat;
  }
  return null;
}

/**
 * Where a chat started from afar may start (`conversation.create`, both forms): exactly an existing
 * chat's folder (its real path), or a folder `admitRemotePlace` admits for a chat; decided before the
 * folder is looked at otherwise, so that outside the places the answer is one refusal whether
 * anything is there.
 */
export function admitRemoteChat(cwd: string, places: RemotePlaces): string {
  const exact = exactChatFolder(cwd, places.projects);
  if (exact === null) return admitRemotePlace(cwd, "chat", places).path;
  // A chat's folder inside a reserved place (not one of the workspaces the core makes there) stays refused, as before.
  if (reservedTest(places.reserved)(exact) || reservedTest(places.reserved)(resolve(cwd))) throw refuse("reserved");
  return exact;
}

/** Never in a name: «/», «\\», «:», and by Unicode property every invisible or text-turning character (N2): Default_Ignorable_Code_Point, Cc (control), Cf (format: the bidirectional marks, overrides and isolates among them), Zl, Zp. */
const NAME_REFUSED = /[/\\:\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/** What shows nothing on its own: White_Space, Default_Ignorable_Code_Point, the marks (M: combining characters with no base) and the Braille blank U+2800. A name made only of these is refused. */
const BLANK = /[\p{White_Space}\p{Default_Ignorable_Code_Point}\p{M}\u2800]/gu;
/**
 * A name `folders.create` accepts (the words say it to the person): one level; no «/», «\\» or «:»;
 * no character of Default_Ignorable_Code_Point, Cc, Cf, Zl or Zp; not made only of characters that
 * show nothing (`BLANK`); not starting with a dot or a space, not ending with a dot or a space; `.` and
 * `..` refused; at most 255 bytes.
 */
export function checkFolderName(name: unknown): string {
  if (typeof name !== "string" || !name || name === "." || name === ".." || NAME_REFUSED.test(name) || Buffer.byteLength(name) > 255) throw refuse("name");
  if (name.startsWith(".") || name.endsWith(".") || name.trim() !== name || /^\s|\s$/u.test(name) || !name.replace(BLANK, "")) throw refuse("name");
  return name;
}

export function remotePlaceWord(code: keyof typeof WORDS): string {
  switch (code) {
    case "outside": return t("core.folder.remote.outside");
    case "reserved": return t("core.folder.remote.reserved");
    case "library": return t("core.folder.remote.library");
    case "link": return t("core.folder.remote.link");
    case "hidden": return t("core.folder.remote.hidden");
    case "missing": return t("core.folder.remote.missing");
    case "replaced": return t("core.folder.remote.replaced");
    case "exists": return t("core.folder.remote.exists");
    case "name": return t("core.folder.remote.name");
    case "cadrega": return t("core.folder.remote.cadrega");
  }
}
/** The name rule as the person reads it (a refusal's words; the page shows them). */
export function folderNameWords() {
  return remotePlaceWord("name");
}
/** @deprecated Read `remotePlaceWord` at the moment the person sees the sentence. */
export const REMOTE_PLACE_WORDS = WORDS;
/** @deprecated Read `folderNameWords` at the moment the person sees the sentence. */
export const FOLDER_NAME_WORDS = WORDS.name;
/** A listing looks at no more entries than this, and takes no longer than this, before it says `cut` (A3). */
export const LIST_LOOK_MAX = 20_000;
export const LIST_TIME_MS = 1_500;

function addWords(code: "missing" | "link" | "hidden" | "reserved" | "wide"): string {
  switch (code) {
    case "missing": return t("core.folder.add.missing");
    case "link": return t("core.folder.add.link");
    case "hidden": return t("core.folder.add.hidden");
    case "reserved": return t("core.folder.add.reserved");
    case "wide": return t("core.folder.add.wide");
  }
}

/**
 * Delivery 2: THE check for a parent folder its owner adds on this Computer for the other Computers
 * (Settings › Computer, «Cartelle per gli altri computer»; the helper saves it): an absolute path to
 * a real directory, not a link and reached through none (its real path is the path given), no hidden
 * folder in its path (its own name included), not a reserved place nor inside one (it may HOLD one:
 * what is reserved stays refused under it, `admitRemotePlace`), not the volume's root nor a folder
 * holding the home folder (the users' folder); kept with its device and inode. The home folder itself
 * may be added (its Library and its hidden folders stay refused under it), and so may a folder under
 * ~/Library (its owner chose it).
 */
export function admitAddedRoot(path: string, reserved: readonly ReservedFolder[], home = homedir()): AddedRoot {
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\u0000")) throw new FolderRefused(addWords("missing"));
  const given = resolve(path);
  let info;
  try {
    info = lstatSync(given);
  } catch {
    throw new FolderRefused(addWords("missing"));
  }
  if (info.isSymbolicLink()) throw new FolderRefused(addWords("link"));
  if (!info.isDirectory()) throw new FolderRefused(addWords("missing"));
  if (realOf(given) !== given) throw new FolderRefused(addWords("link"));
  if (given.split(sep).some((part) => part.startsWith("."))) throw new FolderRefused(addWords("hidden"));
  if (reservedTest(reserved)(given)) throw new FolderRefused(addWords("reserved"));
  const homeReal = realOf(home) ?? resolve(home);
  if (dirname(given) === given || (homeReal !== given && within(given, homeReal))) throw new FolderRefused(addWords("wide"));
  return { path: given, dev: info.dev, ino: info.ino };
}

/**
 * Delivery 2: the «Cadrega projects» folder: the clone destination its owner chose (Settings ›
 * Computer), while it is still that directory and admitted, else the layout's place
 * (chat-workspace.ts `projectsPlace`) in the real form of the folder that holds it; never a reserved
 * place. In a contained installation (the
 * Collaudo) a chosen destination outside its own root (`within`, compared by real path) does not
 * count: the layout's `<root>/progetti` does.
 */
export function cadregaProjectsRoot(
  chosen: { destination: string | null; destinationId: { dev: number; ino: number } | null },
  place: { path: string | null; within: string | null },
  reserved: readonly ReservedFolder[],
): string | null {
  const root = place.within ? (realOf(place.within) ?? resolve(place.within)) : null;
  const inside = (path: string) => !root || within(root, path);
  if (chosen.destination)
    try {
      const path = admitDestination(chosen.destination, reserved, chosen.destinationId).path;
      if (inside(path)) return path;
    } catch {}
  if (!place.path) return null;
  // In the real form of the folder that holds it (the place itself never followed: a link there is
  // refused by `admitRemotePlace`), as the rule and folders.roots name it.
  const at = realParentForm(place.path);
  return reservedTest(reserved)(resolve(place.path)) || reservedTest(reserved)(at) ? null : at;
}
