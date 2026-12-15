import { z } from "zod";
import { readJournalEvent } from "../../contracts/src/journal";
import { InvalidStorageRow } from "./decode";

/** The committed journal also contains v1 events. Its reader owns those legacy semantics. */
export function committedEvent(
  data: string,
  sequence: number,
  table: "events" | "history_reads" = "events",
) {
  try {
    return readJournalEvent(data, sequence);
  } catch (error) {
    const issue =
      error instanceof z.ZodError ? error.issues[0]?.path[0] : undefined;
    const field =
      typeof issue === "string" &&
      [
        "schemaVersion",
        "eventId",
        "occurredAt",
        "context",
        "part",
        "observation",
      ].includes(issue)
        ? issue
        : "data";
    const problem =
      error instanceof SyntaxError
        ? "JSON non valido nella colonna data"
        : error instanceof Error &&
            error.message === "Unsupported event schema version"
          ? "campo schemaVersion non supportato"
          : `campo ${field} mancante o non valido`;
    throw new InvalidStorageRow(table, sequence, problem);
  }
}
