import { InvalidStorageRow, errorData, errorIs, resolveAddress, undescribed, type Table } from "./decode";
import { ProjectionViolation } from "./projection-violation";
import { startLog } from "./start-words";
import { lintRow, lintValue } from "./lint/shapes";
import { lintIngress } from "./lint/events";

/** A database/OS availability error is never evidence that a record is malformed. */
export function explainFailure(table: Table, address: unknown, raw: unknown, column: string, error: unknown) {
  try {
    if (errorIs(error,InvalidStorageRow.prototype)) return error;
    return describe(table, resolveAddress(address), raw, column, error);
  }
  catch { startLog("Impossibile descrivere il record"); return error; }
}

function describe(
  table: Table,
  key: unknown,
  raw: unknown,
  column: string,
  error: unknown,
) {
  if (errorIs(error,InvalidStorageRow.prototype)) return error;
  if (
    errorIs(error,Error.prototype) &&
    errorData(error,"message") === "Context observation requires a native session binding"
  )
    return new InvalidStorageRow(
      table,
      key,
      "campo context.sessionBindingId o sessionGeneration mancante",
    );
  if (errorIs(error,ProjectionViolation.prototype)) {
    const expectation=errorData(error,"expectation");
    return new InvalidStorageRow(table,key,typeof expectation==="string" ? expectation : undescribed);
  }
  // The operation on this record ran out of stack: a value nested deeper than JSON.stringify or
  // a recursive read can walk. Its content is not inspected again.
  if (errorIs(error,RangeError.prototype) && errorData(error,"message") === "Maximum call stack size exceeded")
    return new InvalidStorageRow(table, key, `il campo ${column} è annidato troppo in profondità per questa operazione`);
  const code = errorData(error,"errcode");
  const constraint =
    typeof code === "number" && (code & 255) === 19;
  if (
    !(
      errorIs(error,TypeError.prototype) ||
      errorIs(error,SyntaxError.prototype) ||
      errorData(error,"name") === "ZodError" ||
      errorData(error,"code") === "ERR_INVALID_ARG_TYPE" ||
      constraint
    )
  )
    return error;
  try {
    if (typeof raw === "function") lintValue(table, key, raw(), column);
    else {
      if (typeof raw !== "string" || raw.length > 16_384) throw new RangeError();
      if (table === "event_ingress") lintIngress(key, JSON.parse(raw)?.eventId, raw);
      else lintRow(table, key, raw, column);
    }
  } catch (hint) {
    if (hint instanceof InvalidStorageRow) return hint;
    return new InvalidStorageRow(table, key, undescribed);
  }
  return new InvalidStorageRow(
    table,
    key,
    constraint
      ? "il record deve rispettare i vincoli della tabella di destinazione"
      : `il campo ${column} non può essere usato per questa operazione`,
  );
}
