import { z } from "zod";
import type { Event, JournalEvent, SavedEvent } from "./index";
import { contextObservationSchema } from "./context";

const metadata = z.object({
  schemaVersion: z.literal(2),
  eventId: z.string().min(1).max(300),
  occurredAt: z.number().int().nonnegative(),
  context: z
    .object({
      turnId: z.string().min(1),
      runId: z.string().min(1),
      sessionBindingId: z.string().min(1).optional(),
      sessionGeneration: z.number().int().positive().optional(),
      scope: z.string().max(64).optional(),
    })
    .optional(),
});

/** Assign once, retain across transport/storage retries. No payload hashing. */
const partPayload = z
  .object({
    itemId: z.string().min(1),
    conversationId: z.string().min(1),
    part: z.object({
      id: z.string().min(1).max(300),
      kind: z.enum([
        "text",
        "reasoning",
        "input",
        "output",
        "progress",
        "diff",
        "plan",
        "error",
        "summary",
        "metadata",
      ]),
      format: z.enum(["text", "json", "diff"]),
      label: z.string().max(4096).optional(),
    }),
    operation: z.enum(["append", "replace"]),
    baseRevision: z.number().int().nonnegative(),
    revision: z.number().int().positive(),
    text: z.string().max(8_000_000),
  })
  .refine((e) => e.revision > e.baseRevision, "Part revision must advance");
export function journalEvent(event: Event): JournalEvent {
  if (event.type === "context.updated") {
    contextObservationSchema.parse(event.observation);
    if (!event.context?.sessionBindingId || !event.context.sessionGeneration)
      throw new Error("Context observation requires a native session binding");
  }
  if (event.type === "item.part") partPayload.parse(event);
  const hasMetadata =
    event.schemaVersion !== undefined || event.eventId !== undefined;
  const stamp = metadata.parse(
    hasMetadata
      ? event
      : {
          schemaVersion: 2,
          eventId: crypto.randomUUID(),
          occurredAt: Date.now(),
          context: event.context,
        },
  );
  const { seq: _seq, ...payload } = event as Event & { seq?: number };
  return { ...payload, ...stamp } as JournalEvent;
}

export function eventConversationId(event: Event): string {
  if (event.type === "conversation") return event.conversation.id;
  if (event.type === "item.start") return event.item.conversationId;
  return event.conversationId;
}

/** Read v1 without rewriting its journal or inventing native provenance. */
export function readJournalEvent(data: string, seq: number): SavedEvent {
  const event = JSON.parse(data) as Event;
  if (event.schemaVersion === undefined)
    return {
      ...event,
      schemaVersion: 1,
      eventId: `legacy:${seq}`,
      seq,
    };
  if (event.schemaVersion !== 2)
    throw new Error("Unsupported event schema version");
  return { ...journalEvent(event), seq };
}
