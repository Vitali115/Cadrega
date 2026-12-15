import { z } from "zod";
import type { Event } from "@cadrega/contracts";
import { journalEvent } from "../../../contracts/src/journal";
import { InvalidStorageRow } from "../decode";
import { storedConversation, lintRow, storedTurn } from "./shapes";
const id = z.string().min(1),
  text = z.string(),
  number = z.number(),
  object = z.object({});
const chat = { conversationId: id },
  item = { ...chat, itemId: id },
  turn = { ...chat, turnId: id };
// The fields replay reads, by event type. Optional extensions stay in the original payload.
export const eventShapes = {
  conversation: z.object({ conversation: storedConversation }),
  "item.start": z.object({
    item: z.object({
      ...chat,
      id,
      runId: id,
      turnId: id.nullish(),
      kind: id,
      title: text,
      text,
      status: id,
      provider: id,
    }),
  }),
  "item.delta": z.object({ ...item, text }),
  "item.update": z.object({ ...item, patch: object }),
  "item.complete": z.object({ ...item, status: id }),
  "item.part": z.object(item), // journalEvent validates the part and its revisions.
  "context.updated": z.object({ ...chat, observation: object }), // journalEvent validates the observation.
  "turn.started": z.object({ ...chat, turn: storedTurn }),
  "turn.native": z.object({ ...turn, native: object }),
  "turn.phase": z.object({ ...turn, phase: id }),
  "turn.completed": z.object({ ...turn, status: id, endedAt: number }),
  session: z.object({ ...chat, provider: id, nativeId: id, watermark: number }),
  "session.bound": z.object({
    ...chat,
    session: z.object({
      ...chat,
      bindingId: id,
      nativeId: id,
      provider: id,
      providerInstanceId: id,
      workspace: text,
      generation: number,
    }),
  }),
  "workspace.diff": z.object({
    ...chat,
    diff: z.object({ ...chat, runId: id, turnId: id, revision: number }),
  }),
  "fork.updated": z.object({ ...chat, operation: z.object({ id }) }),
  "outbox.updated": z.object({
    ...chat,
    message: z.object({ ...chat, id, state: id, revision: number }),
  }),
  "question.opened": z.object({
    ...chat,
    checkpoint: z.object({
      approval: z.object({ ...chat, id, questions: z.array(object).min(1) }),
    }),
  }),
  "question.closed": z.object({ ...chat, requestId: id }),
  "history.read": z.object({
    ...chat,
    access: z.object({ sessionBindingId: id }),
  }),
} satisfies Record<Event["type"], z.ZodType>;

/** The primary key is still known here. Only schema field names may leave the decoder. */
export function lintIngress(
  sequence: unknown,
  eventId: unknown,
  data: unknown,
) {
  return lintEvent("event_ingress", sequence, data, eventId);
}

export function lintEvent(
  table: "events" | "history_reads" | "event_ingress",
  sequence: unknown,
  data: unknown,
  eventId?: unknown,
) {
  const event = lintRow<Event>(table, sequence, data);
  // The v1 journal predates the v2 envelope and its writer shapes.
  if (table !== "event_ingress" && event.schemaVersion === undefined)
    return event;
  const bad = (field: string) =>
    new InvalidStorageRow(
      table,
      sequence,
      `campo ${field} mancante o non valido`,
    );
  if (!Object.hasOwn(eventShapes, event.type)) throw bad("type");
  if (table === "event_ingress" && event.eventId !== eventId)
    throw bad("eventId");
  const shape = eventShapes[event.type].safeParse(event);
  if (!shape.success)
    throw bad(shape.error.issues[0]?.path.join(".") || "data");
  try {
    return journalEvent(event);
  } catch (error) {
    // A schema can report the name of an invalid key in a record. That key
    // is row content too; expose only these fields of the journal contract.
    const field =
      error instanceof z.ZodError ? error.issues[0]?.path[0] : undefined;
    if (
      typeof field === "string" &&
      ["schemaVersion", "eventId", "occurredAt", "context"].includes(field)
    )
      throw bad(field);
    throw bad(
      event.type === "context.updated"
        ? "observation"
        : event.type === "item.part"
          ? "part"
          : "data",
    );
  }
}
