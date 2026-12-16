import { opendir, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, sep } from "node:path";

/**
 * What a folder's rule leaves out under it (packages/core/src/folder-rule.ts; docs/connect.md,
 * «Chi chiede: questo Mac o un altro Mac»), as plain data: it crosses to the workspace worker.
 * A reserved folder under the admitted one, relative to it, with the folders inside it that stay
 * reachable (the workspaces the core makes in the data folder). Empty for this Mac's own pages.
 */
export interface FolderExclusion {
  readonly path: string;
  readonly except: readonly string[];
}

/** A folder and what its rule leaves out: what an admitted folder carries, and all a walk needs. */
export interface FolderScope {
  readonly cwd: string;
  readonly exclusions: readonly FolderExclusion[];
}

const under = (folder: string, path: string) => path === folder || path.startsWith(folder + "/");

/** Whether the rule leaves out a path (relative to the folder, `/` between names): the one
 * per-entry decision, for walks, listings and the names an answer gives. */
export function excluded(exclusions: readonly FolderExclusion[], path: string) {
  const clean = path.replace(/\/+$/, "");
  return exclusions.some((exclusion) => under(exclusion.path, clean) && !exclusion.except.some((kept) => under(kept, clean)));
}

export interface FolderEntry {
  readonly name: string;
  /** Relative to the folder, `/` between names. */
  readonly path: string;
  readonly absolute: string;
  /** As the directory says it: a link is a link, never followed here. */
  readonly kind: "file" | "directory" | "link" | "other";
}

/**
 * THE read of a directory under a folder a request named, for every walk of its tree (the copy of
 * a package, a folder's listing): the entries the rule leaves out are not given, nor anything
 * under them, and a link is given as a link, never followed. A walk goes down only through the
 * directories this gives it; a link's target is the walk's to admit, by the same rule
 * (`excluded`), before it reads there. folder-walks.test.ts holds every walk to it.
 */
export async function readFolder(scope: FolderScope, relative = "", limit?: number): Promise<FolderEntry[]> {
  const clean = relative.replace(/\/+$/, "");
  // Exclusions are compared against slash-separated names. Do not let join()
  // turn a different spelling into a reserved directory after that comparison.
  if (isAbsolute(relative) || (sep === "\\" && clean.includes("\\")) ||
      (clean && clean.split("/").some((part) => !part || part === "." || part === "..")))
    throw new Error("The path is outside the folder");
  if (clean && excluded(scope.exclusions, clean)) throw new Error("That folder is reserved");
  const directory = join(scope.cwd, clean);
  // A directory can have been replaced with a link since its parent was listed.
  if (clean) {
    const actual = await realpath(directory);
    if (actual !== directory && actual !== join(await realpath(scope.cwd), clean))
      throw new Error("The path is outside the folder or follows a link");
  }
  // Bound the enumeration itself for a command palette. Other walks need every entry.
  const entries = limit === undefined ? await readdir(directory, { withFileTypes: true }) : [];
  if (limit !== undefined && limit > 0) {
    for await (const entry of await opendir(directory)) {
      entries.push(entry);
      if (entries.length >= limit) break;
    }
  }
  return entries.flatMap((entry) => {
    const path = clean ? `${clean}/${entry.name}` : entry.name;
    if (excluded(scope.exclusions, path)) return [];
    const kind = entry.isSymbolicLink() ? "link" : entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other";
    return [{ name: entry.name, path, absolute: join(scope.cwd, path), kind } as const];
  });
}

/** The same exclusions for a walk Git makes (`ls-files`, `diff`): each reserved folder whole, its
 * kept folders included (Git cannot take a folder back once excluded), so a Git answer names at
 * most what the rule shows. Needs `magicPathspecs`; nothing to add when there is nothing reserved. */
export const excludeSpecs = (exclusions: readonly FolderExclusion[]) => exclusions.map((exclusion) => `:(exclude,literal)${exclusion.path}`);
