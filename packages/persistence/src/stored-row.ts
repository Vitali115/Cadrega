import { rowSource } from "./row-source";
import { diagnosticJSON, type Table } from "./decode";
import { explainFailure } from "./explain-failure";
export { decodeRow as storedRow, InvalidStorageRow } from "./decode";

/** Apply the installed operation to this record. Diagnostics run only if it actually throws. */
export function explainStoredValue(
  table: Table,
  key: unknown,
  value: unknown,
  error: unknown,
) {
  return explainFailure(table, rowSource(value, key), () => diagnosticJSON(value), "data", error);
}

export function useRow<T>(
  table: Table,
  key: unknown,
  raw: unknown,
  use: () => T,
  column = "data",
): T {
  try {
    return use();
  } catch (error) {
    throw explainFailure(table, key, raw, column, error);
  }
}
