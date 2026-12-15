import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { access, lstat, mkdir, realpath, rename, stat } from "node:fs/promises";
import { constants } from "node:fs";
import type { Conversation } from "@cadrega/contracts";
import { rowSource } from "../../persistence/src/row-source";
import { causeCode, words, type Params, type Reason } from "../../persistence/src/start-words";
import { InvalidStorageRow } from "../../persistence/src/decode";

/** A refusal of the relocation: the Bot's row, by its physical key, and closed words; `code` is
 * the OS's code the step met (or would meet), as the installed build's own error carried it. */
function refused(key: unknown, reason: Reason, params?: Params) {
  const row = new InvalidStorageRow("conversations", key, words(reason, undefined, params));
  return typeof params?.code === "string" ? Object.assign(row, { code: causeCode({ code: params.code }) }) : row;
}

/** Independent of the selected project AND of the development .cadrega folder. */
export function defaultBotsRoot(home: string, platform: string): string {
  return platform === "darwin"
    ? join(home, "Library", "Application Support", "Cadrega 3", "bots")
    : join(home, ".cadrega3", "bots");
}

/**
 * What the offline checker could not establish without doing it: the Bots folder to be created,
 * a workspace to be moved or created there. Nothing is done; the checker's verdict says so.
 */
export type UnprovenMove = { key: unknown; what: "root" | "rename" | "create" | "read" | "compare" | "data-dir" | "relative"; paths?: [string, string] };
/**
 * The offline checker's dry run: true reads only; a function also hears every unproven step; with
 * `dataDirUnknown`, the data folder was not given, and a Bot the product would move under some data
 * folder is told as such instead of being decided.
 */
export type DryRun = boolean | ((unproven: UnprovenMove) => void) | { tell: (unproven: UnprovenMove) => void; dataDirUnknown?: boolean };

/** Startup-only relocation of the first development build's project-contained folders. */
export async function relocateLegacyBot(
  c: Conversation,
  legacyRoot: string,
  root: string,
  // The offline checker: decide as the product decides, reading what exists, and move nothing.
  dryRun: DryRun = false,
): Promise<Conversation> {
  const told = typeof dryRun === "function" ? dryRun : typeof dryRun === "object" ? dryRun.tell : () => {};
  if (dryRun && c.bot) {
    // Where the product decides by its string comparison (below), on the very Bots the start sees
    // (after the worker's replay), the dry run tells each pair the strings call different, for the
    // disk to be asked about their identity. The checker asks it, outside this sandboxed process,
    // which may read only the folders it was given (a stored path spelled otherwise is outside).
    const legacy = resolve(c.cwd) === resolve(legacyRoot, c.id), roots = resolve(legacyRoot) === resolve(root);
    const key = rowSource(c);
    if (!isAbsolute(c.cwd)) { told({ key, what: "relative" }); return c; }
    if (typeof dryRun === "object" && dryRun.dataDirUnknown) {
      // Without the data folder: the product's condition over every data folder it could be given.
      const at = resolve(c.cwd), tail = resolve(sep, "bots", String(c.id));
      if (at === tail || at.endsWith(tail) || (isAbsolute(String(c.id)) && at === resolve(String(c.id)))) told({ key, what: "data-dir" });
      return c;
    }
    // The stored workspace first: only one whose path ends exactly in `/bots/<id>` could be moved
    // by the product under some data folder; for it, the data folder that would make it legacy is
    // compared with the one given. The two Bots folders, for a legacy Bot.
    if (!legacy) {
      const at = resolve(c.cwd), tail = resolve(sep, "bots", String(c.id));
      if (at !== tail && at.endsWith(tail)) told({ key, what: "compare", paths: [at.slice(0, at.length - tail.length) || sep, dirname(resolve(legacyRoot))] });
    } else if (!roots) told({ key, what: "compare", paths: [resolve(legacyRoot), resolve(root)] });
  }
  if (
    !c.bot ||
    resolve(c.cwd) !== resolve(legacyRoot, c.id) ||
    resolve(legacyRoot) === resolve(root)
  )
    return c;
  // The installed decisions, at the same points; the words name only the row and its field.
  const address = { table: "conversations", key: rowSource(c) };
  if (c.runId)
    throw refused(address.key, "Recover running turns before moving Bot workspaces");
  const target = resolve(root, c.id);
  // An operation of the file system that fails stops the start, as in the installed build; here
  // it is named by its row and its OS code (the installed build gave the OS's own message).
  const moved = (error: unknown) => refused(address.key, "A Bot's workspace could not be moved ({code})", { code: causeCode(error) });
  const dry = dryRun ? await provable(c, address, root, target, told) : undefined;
  if (!dry) await mkdir(root, { recursive: true, mode: 0o700 }).catch((e) => { throw moved(e); });
  // In the dry run, a path its own sandbox does not let the checker read (an id with `..` reaching
  // outside the folders it was given) establishes nothing: said as not read, never as a failure.
  let unread = false;
  const exists = (path: string) => stat(path).then(
    () => true,
    (e) => {
      if (e.code === "ENOENT") return false;
      if (dry && e.code === "ERR_ACCESS_DENIED") { unread = true; return false; }
      throw refused(address.key, "A Bot's workspace could not be moved");
    },
  );
  const sourceExists = await exists(c.cwd);
  const targetExists = await exists(target);
  if (unread) told({ key: address.key, what: "read" });
  else if (sourceExists && targetExists)
    throw refused(address.key, "A Bot's workspace exists in both places");
  if (dry) { if (!unread) await dry(sourceExists, targetExists); }
  else if (sourceExists) await rename(c.cwd, target).catch((e) => { throw moved(e); });
  else if (!targetExists) await mkdir(target, { mode: 0o700 }).catch((e) => { throw moved(e); });
  // If a crash followed rename but preceded the journal commit, target is already
  // present. Persist the same identity. Old native sessions remain scoped to the
  // old cwd; a new turn binds fresh sessions while the app's full history survives.
  return { ...c, cwd: target, resume: undefined };
}

/**
 * The dry run, read-only. A step the product would take that a read-only check proves impossible
 * stops the start, as the step itself would, with the code the OS gives: the Bots folder blocked
 * by a file (EEXIST, ENOTDIR) or not writable (EACCES), a workspace moved into itself (EINVAL), to
 * another volume (EXDEV), from or to a folder not writable (EACCES) or sticky and not its owner's
 * (EPERM). A step that passes every check is still not proven: it is told to `unproven`, and the
 * start goes on as if it had succeeded. A check the checker may not read is not established either.
 */
async function provable(
  c: Conversation,
  address: { table: string; key: unknown },
  given: string,
  target: string,
  unproven: (step: UnprovenMove) => void,
) {
  // The same folder `mkdir(root)` makes, as a path the walk up can end on.
  const root = resolve(given);
  const stops = (code: string) => refused(address.key, "A Bot's workspace could not be moved ({code})", { code });
  // A check the checker's own sandbox refused (ERR_ACCESS_DENIED) proves nothing about the product.
  const sandboxed = (error: unknown) => (error as { code?: unknown } | null)?.code === "ERR_ACCESS_DENIED";
  const writable = (dir: string) => access(dir, constants.W_OK | constants.X_OK).then(() => true, (e) => (sandboxed(e) ? undefined : false));
  // The Bots folder, as `mkdir(root, { recursive: true })` would meet it.
  let made: string | undefined, blocked: string | undefined, open = true;
  try {
    const found = await stat(root);
    if (!found.isDirectory()) blocked = "EEXIST";
    made = root;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (sandboxed(error)) open = false;
    else if (code !== "ENOENT") blocked = causeCode(error);
    else {
      // The nearest folder that exists: the Bots folder would be made inside it.
      for (let dir = dirname(root); ; dir = dirname(dir)) {
        try {
          const found = await stat(dir);
          if (!found.isDirectory()) blocked = "ENOTDIR";
          else if ((await writable(dir)) === false) blocked = "EACCES";
          else unproven({ key: address.key, what: "root" });
          made = dir;
        } catch (inner) {
          if (sandboxed(inner)) open = false;
          else if ((inner as { code?: unknown }).code === "ENOENT" && dirname(dir) !== dir) continue;
          // What stops the walk stops `mkdir` too, with the same code (EACCES, ENOTDIR, ELOOP…).
          else blocked = causeCode(inner);
        }
        break;
      }
    }
  }
  if (blocked) throw stops(blocked);
  if (!open || made === undefined) unproven({ key: address.key, what: "root" });
  return async (sourceExists: boolean, targetExists: boolean) => {
    if (!sourceExists && targetExists) return;
    if (!open || made === undefined) return unproven({ key: address.key, what: sourceExists ? "rename" : "create" });
    // Where the new folder's parent really is (the Bots folder, or the folder it would be made in).
    const place = await realpath(made).catch(() => undefined);
    const madeWritable = await writable(made);
    if (madeWritable === false) throw stops("EACCES");
    if (!sourceExists) return unproven({ key: address.key, what: "create" });
    // A path ending in `.` names no entry rename(2) can move.
    if (/(^|[\\/])\.[\\/]*$/.test(c.cwd)) throw stops("EINVAL");
    // rename(2) moves the directory entry. A link (named without a trailing separator) moves as
    // itself: its own place (its parent's real path and its name), its own device and owner. With a
    // trailing separator the kernel resolves the link first, and what moves is what it points to.
    const entry = await lstat(c.cwd).catch(() => undefined);
    const itself = !!entry?.isSymbolicLink() && !/[\\/]$/.test(c.cwd);
    const from = itself
      ? await realpath(dirname(resolve(c.cwd))).then((home) => join(home, basename(resolve(c.cwd))), () => undefined)
      : await realpath(c.cwd).catch(() => undefined);
    if (place !== undefined && from !== undefined) {
      const to = join(place, relative(made, target));
      if (to === from || to.startsWith(from + sep)) throw stops("EINVAL");
    }
    const parent = dirname(resolve(c.cwd));
    const [source, home, there] = await Promise.all([itself ? Promise.resolve(entry) : stat(c.cwd).catch(() => undefined), stat(parent).catch(() => undefined), stat(made).catch(() => undefined)]);
    if ((await writable(parent)) === false) throw stops("EACCES");
    if (source && there && source.dev !== there.dev) throw stops("EXDEV");
    // A sticky folder lets only the owner of the folder or of the entry move it.
    const uid = process.getuid?.();
    if (home && source && uid !== undefined && uid !== 0 && home.mode & 0o1000 && home.uid !== uid && source.uid !== uid) throw stops("EPERM");
    unproven({ key: address.key, what: "rename" });
  };
}
