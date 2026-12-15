// Whether two paths name the same entry, by identity, never by spelling (docs/archive-compatibility.md,
// "Paths the checker compares"). Read-only. Used by the offline checker wherever it decides whether
// two paths are the same or one lies inside another, and by the Bot relocation's dry run beside the
// product's own string comparison. Only node: imports, so the plain scripts load it as it is.
import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

/**
 * Where a path stands on disk: the entry itself if it exists (by lstat: a link is the entry it is),
 * else its nearest existing ancestor (by stat: path resolution follows a link on the way down) and
 * the names left below it. Undefined when the disk does not tell (a folder it may not read, a loop).
 */
export function anchor(path: string): { dev: bigint; ino: bigint; rest: string[] } | undefined {
  const full = resolve(path);
  try {
    const self = lstatSync(full, { bigint: true });
    return { dev: self.dev, ino: self.ino, rest: [] };
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== "ENOENT") return undefined;
  }
  const rest = [basename(full)];
  for (let dir = dirname(full); ; dir = dirname(dir)) {
    try {
      const at = statSync(dir, { bigint: true });
      return { dev: at.dev, ino: at.ino, rest };
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== "ENOENT" || dirname(dir) === dir) return undefined;
      rest.unshift(basename(dir));
    }
  }
}

/** Two names a volume may or may not tell apart: equal once case and Unicode form are set aside. */
const folded = (name: string) => name.normalize("NFC").toLowerCase();

/**
 * "same", "different", "ambiguous" or "unanswered": the same nearest existing ancestor (device and
 * inode) and the same names below it are the same entry; another ancestor, or names that differ
 * beyond case and Unicode form, another entry; names that differ only in case or form (which this
 * volume may or may not distinguish) are ambiguous; a disk that does not answer (a folder it may
 * not read, a file in the way, a name too long) leaves it unanswered. Never a fallback to strings.
 */
export type Identity = "same" | "different" | "ambiguous" | "unanswered";
export function sameEntry(a: string, b: string): Identity {
  const x = anchor(a), y = anchor(b);
  if (!x || !y) return "unanswered";
  if (x.dev !== y.dev || x.ino !== y.ino) return "different";
  if (x.rest.length !== y.rest.length) return "different";
  if (x.rest.every((name, i) => name === y.rest[i])) return "same";
  return x.rest.every((name, i) => folded(name) === folded(y.rest[i]!)) ? "ambiguous" : "different";
}

/** Whether `path` (or what it leads to) lies inside the existing folder `folder`, by identity. */
export function inside(path: string, folder: string): boolean {
  let seen: { dev: bigint; ino: bigint };
  try { seen = statSync(folder, { bigint: true }); } catch { return false; }
  const walk = (start: string) => {
    for (let dir = resolve(start); ; dir = dirname(dir)) {
      try {
        const at = statSync(dir, { bigint: true });
        if (at.dev === seen.dev && at.ino === seen.ino) return true;
      } catch { /* not there: its parent may be */ }
      if (dirname(dir) === dir) return false;
    }
  };
  let real: string | undefined;
  try { real = realpathSync(path); } catch { real = undefined; }
  return walk(dirname(resolve(path))) || (real !== undefined && walk(dirname(real)));
}

/** A name compared as a volume that ignores case and Unicode form would compare it. */
export const sameName = (a: string, b: string) => folded(a) === folded(b);
