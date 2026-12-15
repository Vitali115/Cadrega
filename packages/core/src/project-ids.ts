import { randomBytes } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { jsonFile } from "./json-file";

/**
 * A STABLE LOCAL id for each checkout this Computer works in (docs/connect.md, «Lavorare su un
 * progetto di un altro Computer»; N1(1)): what a window on another Computer names a project by,
 * qualified with this Computer's id (packages/contracts/src/projects.ts `ProjectRef`). A local
 * window sees nothing of it: its projects are its chats' folders, as before.
 *
 * Kept by the core in `<data>/project-ids.json` (the data folder: no window on another Computer
 * reaches it, folder-rule.ts). A folder is the same checkout when it is the same directory: its
 * device, its inode and its birth time, read from the disk. So a folder renamed or moved on the
 * same disk keeps its id (its path is noted again); a folder replaced at the same path (deleted and
 * cloned again, restored from a copy) or moved to another disk is another directory, and gets a
 * new id. Nothing here guesses from a name.
 */
export interface ProjectIdEntry {
  id: string;
  path: string;
  dev: number;
  ino: number;
  born: number;
}

const ID = /^p_[A-Za-z0-9_-]{22}$/;
function entriesOf(value: unknown): ProjectIdEntry[] {
  const list = (value as { entries?: unknown } | null)?.entries;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (e): e is ProjectIdEntry =>
      !!e && typeof e === "object" && ID.test((e as ProjectIdEntry).id) && typeof (e as ProjectIdEntry).path === "string" && [(e as ProjectIdEntry).dev, (e as ProjectIdEntry).ino, (e as ProjectIdEntry).born].every((n) => typeof n === "number"),
  );
}

export function projectIds(dataDir: string) {
  const file = jsonFile(dataDir, "project-ids", { parse: (value: unknown) => ({ entries: entriesOf(value) }) });
  return {
    /**
     * The id of the checkout at `path` (made the first time it is asked), or null if it is not a
     * directory that can be read. One write at a time (json-file.ts), so two asks agree.
     */
    async idOf(path: string): Promise<string | null> {
      let real: string;
      let identity: { dev: number; ino: number; born: number };
      try {
        real = realpathSync.native(path);
        const stats = statSync(real, { bigint: false });
        if (!stats.isDirectory()) return null;
        identity = { dev: stats.dev, ino: stats.ino, born: Math.round(stats.birthtimeMs) };
      } catch {
        return null;
      }
      const same = (e: ProjectIdEntry) => e.dev === identity.dev && e.ino === identity.ino && e.born === identity.born;
      const found = (await file.read()).value?.entries.find((e) => same(e) && e.path === real);
      if (found) return found.id;
      const { value } = await file.update((current) => {
        const entries = (current?.entries ?? []).filter((e) => !(e.path === real && !same(e)));
        const known = entries.find(same);
        if (known) {
          // Renamed or moved on the same disk: the same directory, the same id, noted at its path now.
          known.path = real;
          return { entries };
        }
        // A folder replaced at this path is another directory: its old entry goes, a new id comes.
        return { entries: [...entries, { id: "p_" + randomBytes(16).toString("base64url"), path: real, ...identity }] };
      });
      return value.entries.find((e) => same(e))?.id ?? null;
    },
  };
}
export type ProjectIds = ReturnType<typeof projectIds>;
