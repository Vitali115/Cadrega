import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Copies of files that could not be read, kept per file: the newest. */
const KEPT = 5;

/**
 * One small settings file in the data directory (`<name>.json`), replaced atomically.
 *
 * A file this build cannot read (a newer build's, a damaged one) is kept beside it before the
 * error goes on, as `<name>.unreadable-<time>-<hash>.json`, the same bytes once, the newest five
 * kept. The caller then starts the document over, and its next save would replace `<name>.json`:
 * so nothing replaces it until its bytes are safe. A copy that failed (a full disk) is tried
 * again before each save, and the save does not happen while it fails.
 *
 * Writes go one at a time, in the order they were asked (`save`, `update`): two requests in
 * flight for the same file used to write each on its own and rename in any order, so an older
 * whole save could land last. `update` applies a change to what the file holds now, inside that
 * order, so changes to different fields from different pages all stay; a file it cannot read is
 * not replaced (its bytes kept beside, as `get` does): the change fails instead. Every write
 * makes a new revision. A revision means something only within one run of the core: `run` is
 * made when the file is opened (once per run), revisions count from 0 under it, and an answer
 * carries both, so a page compares revisions only within the run it holds. No order here comes
 * from the clock (Sol's third review, 18 November 2026: a clock set back, or a restart within
 * the same tick after several writes, made a valid write's answer look old).
 */
export function jsonFile<T>(dataDir: string, name: string, schema: { parse(value: unknown): T }) {
  const path = join(dataDir, `${name}.json`);
  const prefix = `${name}.unreadable-`;
  /** The bytes of `<name>.json` that could not be read and are not kept beside it yet. */
  let unsafe: string | null = null;
  /** The writes asked, one after the other; and, within this run, the revision the last one made. */
  let queue: Promise<unknown> = Promise.resolve();
  const run = randomUUID();
  let revision = 0;
  const inTurn = <R>(job: () => Promise<R>): Promise<R> => {
    const run = queue.then(job);
    queue = run.catch(() => {});
    return run;
  };

  /** `<name>.json` as it is now, beside it: once for the same bytes. The copy of the bytes being
   * protected now is always kept, whatever its time (a clock set back, two in one millisecond);
   * pruning chooses among the others, the newest kept up to five in all. */
  const keepAside = async (text: string) => {
    const hash = createHash("sha256").update(text).digest("hex").slice(0, 12);
    const listed = (await readdir(dataDir).catch(() => [] as string[])).filter((f) => f.startsWith(prefix) && f.endsWith(".json"));
    let mine: string | undefined;
    for (const f of listed.filter((f) => f.endsWith(`-${hash}.json`)))
      if ((await readFile(join(dataDir, f), "utf8").catch(() => null)) === text) {
        mine = f;
        break;
      }
    if (!mine) {
      mine = `${prefix}${Date.now()}-${randomBytes(3).toString("hex")}-${hash}.json`;
      await copyFile(path, join(dataDir, mine), constants.COPYFILE_EXCL);
    }
    // The others, newest first by the time in their names (a copy keeps its source's dates), the
    // name breaking ties; the copy just made or found is never among them.
    const time = (f: string) => Number(f.slice(prefix.length).split("-")[0]) || 0;
    const others = (await readdir(dataDir)).filter((f) => f.startsWith(prefix) && f.endsWith(".json") && f !== mine).sort((a, b) => time(b) - time(a) || (a < b ? 1 : a > b ? -1 : 0));
    for (const old of others.slice(KEPT - 1)) await rm(join(dataDir, old), { force: true });
    // Safe only once it is there with these bytes.
    if ((await readFile(join(dataDir, mine), "utf8").catch(() => null)) !== text) throw new Error(`${name}.json: its copy beside it could not be checked`);
  };

  const get = async (): Promise<T | null> => {
      let text: string;
      try {
        text = await readFile(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
      try {
        const value = schema.parse(JSON.parse(text));
        unsafe = null;
        return value;
      } catch (error) {
        try {
          await keepAside(text);
          unsafe = null;
        } catch {
          unsafe = text;
        }
        throw error;
      }
  };
  const write = async (value: T) => {
    // What could not be read is kept beside first; while that fails, nothing replaces it.
    if (unsafe !== null) {
      await keepAside(unsafe);
      unsafe = null;
    }
    const temporary = join(dataDir, `${name}-${randomBytes(8).toString("hex")}.tmp`);
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
    await rename(temporary, path);
    return ++revision;
  };

  return {
    /** What the file holds now (null: no file yet); throws for a file it cannot read. */
    get,
    /** Replaces the whole document, in its turn among the writes. */
    async save(value: T): Promise<void> {
      await inTurn(() => write(value));
    },
    /** What the file holds, its revision and this run, read in turn: never halfway through a write. */
    read(): Promise<{ value: T | null; revision: number; run: string }> {
      return inTurn(async () => ({ value: await get(), revision, run }));
    },
    /**
     * Applies a change to what the file holds now, in turn, and writes the result. A file that
     * cannot be read is not replaced: its bytes are kept beside (as `get` does) and the change
     * fails, said to the page that asked.
     */
    update(change: (current: T | null) => T, skipUnchanged = false): Promise<{ value: T; revision: number; run: string }> {
      return inTurn(async () => {
        const current = await get();
        const value = change(current);
        if (skipUnchanged && JSON.stringify(current) === JSON.stringify(value)) return { value, revision, run };
        return { value, revision: await write(value), run };
      });
    },
  };
}
