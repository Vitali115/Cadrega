import type { DatabaseSync } from "node:sqlite";
import type { Event } from "@cadrega/contracts";
import {
  decodeRow,
  InvalidStorageRow,
} from "../packages/persistence/src/decode";

export const addresses = {
  conversations: { id: "id" },
  turns: {
    id: "id",
    conversationId: "conversation_id",
    runId: "run_id",
    sessionBindingId: "session_binding_id",
  },
  outbox: { id: "id" },
  pending_questions: { "approval.id": "id" },
  session_bindings: { bindingId: "id", conversationId: "conversation_id" },
  fork_operations: { id: "id", "conversation.id": "conversation_id" },
  workspace_diffs: {
    runId: "run_id",
    conversationId: "conversation_id",
    turnId: "turn_id",
  },
} as const;

type Table = keyof typeof addresses;
const keyColumn = (table: Table) =>
  table === "workspace_diffs" ? "run_id" : "id";

type Report = (issue: InvalidStorageRow) => void;
/** The product can register a record under a copied address. Diagnose that risk
 * on the private clone before historical replay has a chance to change either row. */
export function inspectAddresses(db: DatabaseSync, report: Report) {
  db.exec(
    "CREATE TEMP TABLE check_addresses(t TEXT,k,field TEXT,UNIQUE(t,k,field))",
  );
  const remember = db.prepare("INSERT OR IGNORE INTO check_addresses VALUES(?,?,?)");
  let mismatches = false;
  for (const table of Object.keys(addresses) as Table[]) {
    const fields = Object.entries(addresses[table]);
    const key = keyColumn(table);
    // JSON1 has a nesting limit and selects the first of two identical keys.
    // This scan needs the same decoded address the product will actually use.
    const physical = fields.map(([, column], i) => `${column} AS actual${i}`);
    const read = db.prepare(`SELECT ${key} AS k,data,${physical.join(",")} FROM ${table}`);
    // A physical INTEGER key past 2^53 is read as a BigInt; one within range compares as a number.
    read.setReadBigInts(true);
    const exact = (value: unknown) =>
      typeof value === "bigint" && value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value;
    for (const row of read.iterate()) {
      let value: unknown;
      try {
        value = decodeRow(table, row.k, row.data);
      } catch (error) {
        if (!(error instanceof InvalidStorageRow)) throw error;
        // The startup/deep decoder reports syntax failures in the pass that reads this row.
        continue;
      }
      for (const [i, [field]] of fields.entries()) {
        let copy = value;
        for (const part of field.split(".")) {
          copy =
            copy !== null &&
            typeof copy === "object" &&
            Object.hasOwn(copy, part)
              ? (copy as Record<string, unknown>)[part]
              : undefined;
        }
        if (copy === undefined || copy === exact(row["actual" + i])) continue;
        remember.run(table, row.k!, field);
        mismatches = true;
        report(
          new InvalidStorageRow(
            table,
            row.k,
            `identità discordante: il campo ${field} indirizza la registrazione o scrittura a un’altra identità`,
          ),
        );
      }
    }
  }
  const copied = db.prepare(
    "SELECT field FROM check_addresses WHERE t=? AND k=?",
  );
  return (
    table: "events" | "event_ingress",
    key: number,
    physical: unknown,
    event: Event,
  ) => {
    if (!event || typeof event !== "object") return;
    const owner =
      event.type === "conversation"
        ? event.conversation?.id
        : event.type === "item.start"
          ? event.item?.conversationId
          : event.conversationId;
    const repeated = table === "events" ? owner : event.eventId;
    if (repeated !== undefined && repeated !== physical)
      report(
        new InvalidStorageRow(
          table,
          String(key),
          `identità discordante: la proiezione usa ${table === "events" ? "la conversazione" : "l’evento"} di un’altra riga`,
        ),
      );
    if (!mismatches) return;
    const check = (dest: Table, id: unknown) => {
      if (typeof id !== "string") return;
      for (const row of copied.iterate(dest, id))
        report(
          new InvalidStorageRow(
            table,
            String(key),
            `la proiezione riguarda ${dest}: il campo ${row.field} indirizza la registrazione o scrittura a un’altra identità`,
          ),
        );
    };
    check(
      "conversations",
      event.type === "conversation"
        ? event.conversation?.id
        : event.type === "item.start"
          ? event.item?.conversationId
          : event.conversationId,
    );
    check("turns", event.context?.turnId);
    check("session_bindings", event.context?.sessionBindingId);
    switch (event.type) {
      case "turn.started":
        check("turns", event.turn?.id);
        check("pending_questions", event.turn?.resumedQuestion?.id);
        break;
      case "turn.native":
      case "turn.phase":
      case "turn.completed":
        check("turns", event.turnId);
        break;
      case "session.bound":
        check("session_bindings", event.session?.bindingId);
        break;
      case "workspace.diff":
        check("workspace_diffs", event.diff?.runId);
        break;
      case "fork.updated":
        check("fork_operations", event.operation?.id);
        break;
      case "outbox.updated":
        check("outbox", event.message?.id);
        break;
      case "question.opened":
        check("pending_questions", event.checkpoint?.approval?.id);
        break;
      case "question.closed":
        check("pending_questions", event.requestId);
        break;
    }
  };
}
