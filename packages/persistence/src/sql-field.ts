import type { DatabaseSync } from "node:sqlite";
import { DIAGNOSTIC, InvalidStorageRow, type Table } from "./decode";

/** SQLite also accepts historical JSON5 and JSONB. Only its own failed operation
 * establishes a row error. Well-formed values use the native expression directly. */
export function registerSqlField(db: DatabaseSync) {
  // Runs only inside cadrega_archive_field, which a start runs only after SQLite refused a row:
  // prepared there, the first time, so a start that does not fail prepares nothing of it.
  let prepared: ReturnType<DatabaseSync["prepare"]> | undefined;
  const statement = () => {
    if (!prepared) {
      prepared = db.prepare(`${DIAGNOSTIC} SELECT json_extract(?,?) AS value`);
      prepared.setReadBigInts(true);
    }
    return prepared;
  };
  db.function(
    "cadrega_archive_field",
    // A physical INTEGER key past 2^53 arrives as a BigInt: naming a row never adds a failure.
    { deterministic: true, useBigIntArguments: true },
    (table, key, column, value, path) => {
      try {
        return statement().get(value, path)!.value!;
      } catch (error) {
        if (error instanceof Error && error.message === "malformed JSON")
          throw new InvalidStorageRow(
            String(table),
            key,
            `JSON non valido nella colonna ${column}`,
          );
        throw error;
      }
    },
  );
}

/** The arguments are SQL identifiers and JSON paths from the query, never row contents. */
export function sqlField(table: Table, field: string, alias?: string): string {
  const prefix = alias ? alias + "." : "";
  const column =
    table === "items" || table === "item_versions" ? "detail" : "data";
  const raw = prefix + column;
  const key =
    table === "item_versions"
      ? `json_array(${prefix}id,${prefix}seq_to)`
      : prefix + (table === "workspace_diffs" ? "run_id" : "id");
  const path = "'$." + field + "'";
  // The exceptional branch-history read also handles BLOBs. Validate all
  // of a JSONB value there, since a valid header can hide a corrupt field.
  const flags = table === "workspace_diffs" ? 10 : 6;
  return `CASE WHEN ${raw} IS NULL OR json_valid(${raw},${flags}) THEN json_extract(${raw},${path}) ELSE cadrega_archive_field('${table}',${key},'${column}',${raw},${path}) END`;
}
