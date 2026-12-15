import { fstatSync } from "node:fs";
import { stillHeld } from "../../shared/src/held";
import type { Turn } from "@cadrega/contracts";
import { valueDigest, type Table } from "../../persistence/src/decode";
import { explainStoredValue, InvalidStorageRow } from "../../persistence/src/stored-row";
import { isFixed, openingNotice, startError, startLog, words } from "../../persistence/src/start-words";
import type { Storage } from "../../persistence/src/client";
import type { Engine } from "./engine";

/** The inherited diagnostic stream must actually be the log the notice names.
 * The resident launcher can fall back to the null device or a file can move. */
function logsTo(path: string, fd: number) {
  try {
    const log = fstatSync(fd, { bigint: true });
    return log.isFile() && stillHeld({ path, dev: log.dev, ino: log.ino });
  } catch {
    return false;
  }
}

/** A required read with an invalid row leaves the engine closed to work. Its
 * retained error reaches both an attached window and the first one to open. */
export async function startWithStorage(
  engine: Engine,
  storage: Pick<Storage, "onFailure">,
  archive: string,
  log?: string,
  diagnosticFd: number = process.stderr.fd,
  // The product and the checker's child: an error nobody handles during the start (a rejected
  // promise, a timer that throws) prints fixed words and ends the process as Node would (exit 1),
  // instead of Node printing the raw error. Tests run inside a test runner and leave it off.
  guard = false,
) {
  const stray = () => { startLog("Avvio non riuscito: errore interno"); process.exit(1); };
  if (guard) { process.on("unhandledRejection", stray); process.on("uncaughtException", stray); }
  try { await start(); } finally {
    if (guard) { process.off("unhandledRejection", stray); process.off("uncaughtException", stray); }
  }
  async function start() {
  // A failure from the storage client already carries words of the closed list (errors.ts).
  const fail = (cause: Error) => {
    if (!(cause instanceof InvalidStorageRow))
      return engine.storageFailed(cause);
    return engine.storageFailed(new Error(openingNotice(cause, archive, log && logsTo(log, diagnosticFd) ? log : undefined), { cause }));
  };
  storage.onFailure(fail);
  try {
    await engine.init();
  } catch (error) {
    if (error instanceof InvalidStorageRow) fail(error);
    else if (!engine.storageFailure || error !== engine.storageFailure)
      // The installed decision (the start throws), with fixed words.
      throw isFixed(error) ? error : startError("Avvio non riuscito: errore interno");
    const cause = engine.storageFailure?.cause;
    startLog("Storage unavailable during startup", cause instanceof InvalidStorageRow ? { row: cause } : undefined);
  }
  }
}

/** Only these startup projections can be skipped. The installed build named the chat by
 * its decoded id and logged the caught value; both can carry stored content. The notice and
 * the log name the chat's physical SQLite key only, and a failure that is not a row's
 * diagnosis is described by its kind, never by its text. */
const notices = {
  "recent turns": "Could not load recent turns during startup",
  "session binding": "Could not load session binding during startup",
  "fork phase": "Could not load fork phase during startup",
  "execution summary": "Could not load execution summary during startup",
  "starter last turn": "Could not load starter last turn during startup",
} as const;
const optionalReads = {
  "recent turns": "turns",
  "session binding": "session_bindings",
  "fork phase": "fork_operations",
  "execution summary": "executions",
  "starter last turn": "turns",
} as const;
export async function startupRead<T>(
  source: unknown,
  description: keyof typeof optionalReads,
  result: Promise<T>,
  stopping: () => boolean,
  skipped: (notice: string) => void,
) {
  try {
    return await result;
  } catch (error) {
    if (stopping()) throw error;
    const reason = notices[description];
    const address = error instanceof InvalidStorageRow ? { row: error } : source === undefined ? undefined : { table: "conversations", key: source };
    startLog(reason, address);
    skipped(words(reason, address));
  }
}

/** A failure in the core's use of a reply's row, before its physical key is known. The reply
 * carries no key: the storage is asked for it afterwards (`placed`). */
export class Unplaced extends Error {
  constructor(readonly table: Table, readonly method: string, readonly args: unknown[], readonly index: number, readonly value: unknown, readonly reason: unknown) {
    super("riga non ancora individuata");
  }
}
/** The installed expression on a recent turn; only a failure asks where the turn is stored. */
export function readTurn<T>(recent:Turn[], index:number, read:()=>T, args: unknown[]):T {
  try { return read(); }
  catch(error) { throw new Unplaced("turns", "turns", args, index, recent[index], error); }
}
/** After a failure only: the storage locates the row by the same read, then the failure is named. */
export async function placed(storage: object, error: unknown) {
  if (!(error instanceof Unplaced)) return error;
  let key: unknown;
  // The value it failed on, by its identity: the storage names the row only if it still holds it.
  try { key = await (storage as { locate?: (method: string, args: unknown[], index: number, digest?: string) => Promise<unknown> }).locate?.(error.method, error.args, error.index, valueDigest(error.value)); }
  catch { key = undefined; }
  return explainStoredValue(error.table, key, error.value, error.reason);
}
