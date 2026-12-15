import { deserialize, serialize } from "node:v8";
import { unclonable } from "../packages/persistence/src/decode";
import type { DatabaseSync } from "node:sqlite";
import { archiveRecords } from "../packages/persistence/src/archive-records";
import { frozenParts } from "../packages/persistence/src/database";
import {
  decodeRow,
  InvalidStorageRow,
  type Table,
} from "../packages/persistence/src/decode";
import { committedEvent } from "../packages/persistence/src/stored-event";
import type { inspectAddresses } from "./archive-addresses";
import { useRow } from "../packages/persistence/src/stored-row";
import {
  lintIngress,
  lintEvent,
} from "../packages/persistence/src/lint/events";
import { lintRow } from "../packages/persistence/src/lint/shapes";

export type IssueKind = "diagnosis" | "lint";

/** The tables whose decoded values a worker reply carries to the core. */
const crossesWorker = (table: string) =>
  ["conversations", "turns", "session_bindings", "fork_operations", "pending_questions", "outbox", "workspace_diffs", "executions", "activations"].includes(table);
/** Whether a value survives the structured clone of a worker reply, as the core reads it. */
function clones(value: unknown) {
  try { deserialize(serialize(value)); return true; }
  catch (error) { if (error instanceof RangeError) return false; throw error; }
}

export function checkAllRecords(
  sql: DatabaseSync,
  phase: "writes" | "reads",
  rejected: (error: InvalidStorageRow, kind: IssueKind) => void,
  progress: (table: string, count: number) => void,
  checkAddress: ReturnType<typeof inspectAddresses>,
) {
  for (const table of Object.keys(archiveRecords) as Table[]) {
    const spec = archiveRecords[table],
      columns = spec[phase];
    if (!columns.length) continue;
    const select = [
      ...spec.keys,
      ...columns,
      ...(table === "event_ingress" ? ["event_id"] : []),
      ...(table === "events" && phase === "writes" ? ["conversation_id"] : []),
    ];
    let count = 0;
    progress(table, count);
    // Keys and payload columns only: a physical INTEGER key past 2^53 is read as a BigInt.
    const read = sql.prepare(`SELECT ${select.join(",")} FROM ${table}`);
    read.setReadBigInts(true);
    for (const row of read.iterate()) {
      const key =
        spec.keys.length === 1
          ? row[spec.keys[0]!]
          : spec.keys.map((k) => row[k]);
      for (const column of columns) {
        const raw = row[column];
        try {
          if (table === "event_ingress" && phase === "writes") {
            // Semantic replay below uses the actual database and its transaction ordering.
            checkAddress(
              table,
              Number(key),
              row.event_id,
              decodeRow(table, key, raw),
            );
          } else if (table === "events" && phase === "writes") {
            checkAddress(
              table,
              Number(key),
              row.conversation_id,
              committedEvent(String(raw), Number(key)),
            );
          } else if (
            (table === "events" || table === "history_reads") &&
            phase === "reads"
          )
            committedEvent(String(raw), Number(key), table);
          else if (table === "item_versions" && column === "parts")
            frozenParts(key, String(raw));
          else
            useRow(
              table,
              key,
              raw,
              () => {
                const value = decodeRow<Record<string, unknown>>(
                  table,
                  key,
                  raw,
                  column,
                );
                // These installed operations actually dereference a receiver. A missing
                // optional member returns undefined exactly as in a production read.
                if (table === "turns" || table === "workspace_diffs")
                  void value.conversationId;
                if (table === "activations") void value.nativeItemId;
                if (table === "item_overrides" && column === "detail")
                  void value.activity;
                if (table === "items" && column === "detail")
                  void value.activity;
                if (table === "session_bindings" && phase === "writes")
                  void value.bindingId;
                // A read's value crosses from the SQLite worker to the core by structured
                // clone. Past V8's deserialization depth the core never receives the reply
                // (the request waits for its 60 s deadline and the whole archive fails, in
                // 0a455ac9 as here). Offline, the row is named.
                if (phase === "reads" && crossesWorker(table) && !clones(value))
                  throw new InvalidStorageRow(table, key, unclonable(column));
              },
              column,
            );
        } catch (error) {
          if (!(error instanceof InvalidStorageRow)) throw error;
          rejected(error, "diagnosis");
          continue;
        }
        // Run the writer lint once even for columns used on both sides of admission.
        if (phase === "reads" && (spec.writes as string[]).includes(column))
          continue;
        try {
          if (table === "event_ingress") lintIngress(key, row.event_id, raw);
          else if (table === "events" || table === "history_reads")
            lintEvent(table, key, raw);
          else lintRow(table, key, raw, column);
        } catch (error) {
          rejected(error instanceof InvalidStorageRow ? error : new InvalidStorageRow(table, key, "impossibile descrivere il record"), "lint");
        }
      }
      if (++count % 10_000 === 0) progress(table, count);
    }
    progress(table, count);
  }
}
