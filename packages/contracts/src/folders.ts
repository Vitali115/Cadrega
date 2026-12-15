import { z } from "zod";

/**
 * Delivery 2, a Computer's FOLDERS for a paired Computer (the owner: «scegliere una cartella
 * esistente sul mini o crearne una, rispettando le regole di sicurezza del mini»). Three commands
 * served by that Computer's core, under ONE rule decided on it (packages/core/src/folder-rule.ts),
 * re-checked at each use and by `conversation.create`; absent on an older Computer (its catalog then
 * has no `projects.folders`).
 *
 * - `folders.roots {}`: the places this Computer lets another Computer browse, choose and create in:
 *   its existing projects' folders, ONE «Cadrega projects» folder made for the purpose (named before
 *   it exists: made by the first folder created into it, never by a read), and the parent folders its
 *   owner ADDED on this Computer, in its own Settings › Computer. `addedOn`: where on this Computer
 *   another is added, in the words the page shows at its foot.
 * - `folders.list {path}`: the SUBFOLDERS of one folder under a root: names only, sorted, bounded
 *   (`cut` past the bound), never files, hidden folders, links, `~/Library` or a reserved place;
 *   `parent` inside the same root, null at the root.
 * - `folders.create {parent, name}`: ONE new folder inside a root, one level, a checked name, never
 *   over something that exists; answers its whole path.
 *
 * Anything else is refused with this Computer's own words (`FolderRefusal`, HTTP 403), nothing done.
 */

/** A folder's whole path: absolute, at most 4,096 UTF-16 units (catalog.ts `PROJECT_CWD`). */
const folderPath = z.string().min(1).max(4096).refine((p) => p.startsWith("/"), "An absolute folder");
/** A folder's name as `folders.list` gives it and `folders.create` takes it (checked again on the Computer). */
export const FOLDER_NAME_MAX = 255;
const folderName = z.string().min(1).max(FOLDER_NAME_MAX);
/** The most roots, and the most subfolders one listing gives (past it, `cut`). */
export const FOLDER_ROOTS_MAX = 512;
export const FOLDERS_LIST_MAX = 1000;

export const FOLDER_ROOT_KINDS = ["project", "cadrega", "added"] as const;
export const folderRootSchema = z.object({
  path: folderPath,
  /** Its last component, as the browser lists it. */
  name: z.string().max(FOLDER_NAME_MAX),
  /** `project`: a folder a chat of this Computer works in; `cadrega`: the «Cadrega projects» folder; `added`: a parent its owner added. */
  kind: z.enum(FOLDER_ROOT_KINDS),
  /** Only for `cadrega`: false while it does not exist yet (made at the first folder created into it). */
  made: z.boolean().optional(),
});
export type FolderRoot = z.infer<typeof folderRootSchema>;

export const foldersRootsAnswerSchema = z.object({
  roots: z.array(folderRootSchema).max(FOLDER_ROOTS_MAX),
  /** Where on this Computer another parent folder is added, said at the browser's foot. */
  addedOn: z.string().max(200),
});
export type FoldersRootsAnswer = z.infer<typeof foldersRootsAnswerSchema>;

export const foldersListAnswerSchema = z.object({
  /** The folder listed, as this Computer resolved it. */
  path: folderPath,
  /** The root it is under. */
  root: folderPath,
  /** One level up, inside the same root; null at the root. */
  parent: folderPath.nullable(),
  /** Its subfolders' names, sorted; never a file, a hidden folder, a link or a reserved place. */
  folders: z.array(folderName).max(FOLDERS_LIST_MAX),
  /** More subfolders than `FOLDERS_LIST_MAX`: the first ones only. */
  cut: z.boolean(),
});
export type FoldersListAnswer = z.infer<typeof foldersListAnswerSchema>;

export const foldersCreateAnswerSchema = z.object({ path: folderPath });
export type FoldersCreateAnswer = z.infer<typeof foldersCreateAnswerSchema>;

/** The three requests, as the command schema reads them (index.ts) and the door admits them, exactly. */
export const foldersRootsRequestSchema = z.strictObject({ method: z.literal("folders.roots") });
export const foldersListRequestSchema = z.strictObject({ method: z.literal("folders.list"), path: folderPath });
export const foldersCreateRequestSchema = z.strictObject({ method: z.literal("folders.create"), parent: folderPath, name: folderName });

/**
 * Why a folder command, or a creation in a folder, was refused (HTTP 403 with
 * `{ error, folder: { code } }`), nothing done:
 */
export const FOLDER_REFUSALS = [
  /** Not under any root this Computer allows. */
  "outside",
  /** A reserved place: Cadrega's data, the Connect folder, a provider's home, `~/Library`. */
  "reserved",
  /** A symbolic link, or a path that goes through one out of its root. */
  "link",
  /** A hidden folder (its name begins with a dot). */
  "hidden",
  /** Nothing is there, or it is not a folder. */
  "missing",
  /** An added root that is no longer the same folder (replaced under its name). */
  "replaced",
  /** `folders.create`: something of that name is already there. */
  "exists",
  /** `folders.create`: a name with a separator, `.` or `..`, a leading dot, or too long. */
  "name",
] as const;
export type FolderRefusalCode = (typeof FOLDER_REFUSALS)[number];
export const FOLDER_REFUSAL_STATUS = 403;
export const folderRefusalSchema = z.object({
  error: z.string(),
  folder: z.object({ code: z.enum(FOLDER_REFUSALS) }),
});
export type FolderRefusalBody = z.infer<typeof folderRefusalSchema>;

/** A refusal thrown by the core's folder rule: the server answers it as `folderRefusalSchema` says. */
export class FolderRefusal extends Error {
  constructor(
    readonly code: FolderRefusalCode,
    message: string,
  ) {
    super(message);
    this.name = "FolderRefusal";
  }
  body(): FolderRefusalBody {
    return { error: this.message, folder: { code: this.code } };
  }
}
