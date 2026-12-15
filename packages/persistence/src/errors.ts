import { InvalidStorageRow,errorIs,errorData,isTable,problemCode,problemText } from "./decode";
import { EXPECTATIONS } from "./projection-violation";
import { checked, closedError, isReason, reasonOf, startLog, type Params, type Reason } from "./start-words";

/** SQLite's primary result codes by number (sqlite3.h): the bounded code of a SQLite failure. */
const SQLITE: Record<number, string> = { 1: "SQLITE_ERROR", 2: "SQLITE_INTERNAL", 3: "SQLITE_PERM", 4: "SQLITE_ABORT", 5: "SQLITE_BUSY", 6: "SQLITE_LOCKED", 7: "SQLITE_NOMEM", 8: "SQLITE_READONLY", 9: "SQLITE_INTERRUPT", 10: "SQLITE_IOERR", 11: "SQLITE_CORRUPT", 12: "SQLITE_NOTFOUND", 13: "SQLITE_FULL", 14: "SQLITE_CANTOPEN", 15: "SQLITE_PROTOCOL", 17: "SQLITE_SCHEMA", 18: "SQLITE_TOOBIG", 19: "SQLITE_CONSTRAINT", 20: "SQLITE_MISMATCH", 21: "SQLITE_MISUSE", 22: "SQLITE_NOLFS", 23: "SQLITE_AUTH", 25: "SQLITE_RANGE", 26: "SQLITE_NOTADB" };
/** A failure's bounded code: SQLite's result code, else an OS or Node code, else its class; never its message. */
export function storageCode(error: unknown): string {
  try {
    const errno = errorData(error, "errcode"), code = errorData(error, "code"), name = errorData(error, "name");
    if (typeof errno === "number") return SQLITE[errno & 255] ?? `SQLITE_${errno & 255}`;
    if (typeof code === "string" && /^[A-Z][A-Za-z0-9_]{1,40}$/.test(code)) return code;
    return typeof name === "string" && /^[A-Z][A-Za-z0-9_]{1,40}$/.test(name) ? name : "UNKNOWN";
  } catch { return "UNKNOWN"; }
}
const GENERIC: Reason = "Errore interno dell’archivio ({operation}, {code})";

/** Retry only failures that can succeed with the same immutable event identities. */
export function retryableStorageError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const errno=errorData(error,"errcode"), code=errorData(error,"code");
  return errorData(error,"retryable") === true || typeof errno === "number" && [5,6,10].includes(errno & 255)
    || typeof code === "string" && /^(SQLITE_(BUSY|LOCKED|IOERR)|EAGAIN|EINTR)(_|$)/.test(code);
}

/**
 * Only these error kinds leave the SQLite worker, and no text of an error crosses it: a row
 * diagnosis (its physical label and code text), or a reason of the closed list with its checked
 * parameters and its physical address, from which the receiver rebuilds the words (`made`).
 */
type Rebuilt = { reason: string; params?: Params; where?: { table: string; label: string } };
export type StorageReplyFailure =
  | { kind: "row"; table: string; key: string; problem: number; field?: string }
  | ({ kind: "conflict"; code: "conflict" | "stash_conflict"; current: string | null } & Rebuilt)
  | ({ kind: "internal"; retryable: boolean } & Rebuilt);

export class InternalStorageError extends Error {
  readonly remoteMessage =
    "Il Computer collegato non riesce a completare l’operazione sull’archivio.";
  /** The reason's stable code (start-words.ts `reasonCode`), set by `made`, for machine consumers. */
  declare readonly reasonCode?: string;
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

export function storageReplyFailure(error: unknown, operation?: string): StorageReplyFailure {
  try { return classify(error, operation); }
  catch {
    startLog("Impossibile descrivere il record");
    return { kind: "internal", reason: "Impossibile descrivere il record", retryable: false };
  }
}

function classify(error: unknown, operation?: string): StorageReplyFailure {
  if (errorIs(error,InvalidStorageRow.prototype)) {
    const table=errorData(error,"table"),key=errorData(error,"key"),problem=errorData(error,"problem");
    // The problem crosses as its code and its field, never as text.
    if (isTable(table) && typeof key==="string" && typeof problem==="string") {
      const { code, field } = problemCode(problem, EXPECTATIONS);
      return { kind: "row", table, key, problem: code, ...(field ? { field } : {}) };
    }
  }
  // Decision 2: only what the list made leaves the worker, as its reason; any other error as the
  // generic reason with the operation and the failure's bounded code, never its message.
  const code=errorData(error,"code"), current=errorData(error,"current");
  const list = reasonOf(error);
  if (code === "conflict" || code === "stash_conflict")
    return { kind: "conflict", code, current: typeof current === "string" ? current : null, ...(list ?? { reason: "Conflitto con lo stato salvato" }) };
  const sent: Rebuilt = list ?? { reason: GENERIC, params: { operation, code: storageCode(error) } };
  startLog(sent.reason as Reason, sent.where, sent.params);
  return { kind: "internal", retryable: retryableStorageError(error), ...sent };
}
/** The words rebuilt from a reply: a reason of the list, its parameters checked again, its label
 * accepted only in the formatter's own forms; anything else, the given reason. */
function rebuilt(failure: Rebuilt, otherwise: Reason) {
  const reason = isReason(failure.reason) ? failure.reason : otherwise;
  // A table only from the known set; a label only in the formatter's own forms (`words`).
  const where = failure.where && isTable(failure.where.table) && typeof failure.where.label === "string" ? { table: failure.where.table, label: failure.where.label } : undefined;
  return { reason, where, params: checked(failure.params) };
}
export function fromStorageReply(failure: StorageReplyFailure) {
  switch (failure.kind) {
    case "row":
      // Rebuilt here: a known table, the key as the formatter's label, the problem from its code.
      if (!isTable(failure.table)) return closedError((message) => new InternalStorageError(message, false), "Errore interno dell’archivio");
      return InvalidStorageRow.fromDetails({ table: failure.table, key: String(failure.key), problem: problemText(failure.problem, failure.field, EXPECTATIONS) });
    case "conflict": {
      const { reason, where, params } = rebuilt(failure, "Conflitto con lo stato salvato");
      return Object.assign(closedError((message) => new Error(message), reason, where, params), {
        code: failure.code,
        current: failure.current,
      });
    }
    case "internal": {
      const { reason, where, params } = rebuilt(failure, "Errore interno dell’archivio");
      return closedError((message) => new InternalStorageError(message, failure.retryable), reason, where, params);
    }
  }
}
