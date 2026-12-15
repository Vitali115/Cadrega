import { z } from "zod";
import { decodeRow, InvalidStorageRow, type Table } from "../decode";

/** Check the fields startup relies on. Additional and older optional fields are retained. */
const fields: Partial<Record<Table, string[]>> = {
  conversations: ["id", "cwd"],
  pending_questions: ["approval.id"],
  outbox: ["id", "conversationId", "state"],
  event_ingress: ["type"],
  events: ["type"],
  fork_operations: [],
  session_bindings: ["bindingId"],
  executions: [],
  activations: [],
  item_overrides: [],
  workspace_diffs: ["conversationId", "state"],
  turns: ["id", "conversationId", "runId"],
  items: [],
};
// Validate containers before startup iterates them or hands them to recovery.
// Older optional fields and extensions remain in the original decoded value.
const id = z.string().min(1),
  text = z.string(),
  num = z.number();
const run = z.looseObject({
  runId: id,
  turnId: id,
  startedAt: num,
  queued: num.optional(),
  order: num.optional(),
});
const reply = z.looseObject({ itemId: id, author: id, text });
const reportBase = run.extend({
  id: id.optional(),
  status: z.enum(["completed", "failed", "interrupted"]),
  at: num,
  read: z.boolean().optional(),
  partial: z.boolean().optional(),
});
// A queued task stopped before admission has no turn identifiers (both stop writers).
const report = z.discriminatedUnion("unstarted", [
  reportBase.extend({ unstarted: z.literal(false).optional() }),
  reportBase.extend({ unstarted: z.literal(true), runId: text, turnId: text }),
]);
const link = z.looseObject({
  parent: id,
  root: id,
  key: id,
  depth: num,
  priority: num.optional(),
  budget: num.optional(),
  minutes: num.optional(),
  grant: z
    .looseObject({ chats: num.optional(), atOnce: num.optional() })
    .optional(),
  live: run.optional(),
  held: report.optional(),
  report: report.optional(),
  resumed: z.array(num).optional(),
  copyOf: id.optional(),
  row: id.optional(),
  pending: z
    .looseObject({
      text,
      at: num,
      order: num.optional(),
      resume: run.optional(),
    })
    .optional(),
  score: z.looseObject({ id, task: id }).optional(),
  notes: z.array(z.looseObject({ id, text, at: num })).optional(),
});
const task = z.looseObject({
  id,
  title: text,
  prompt: text,
  needs: z.array(id),
  state: z.enum(["blocked", "started", "skipped"]),
});
export const storedTurn = z.looseObject({
  id,
  conversationId: id,
  runId: id,
  resumedQuestion: z.looseObject({ id }).optional(),
  selection: z.looseObject({
    provider: id,
    model: text.default(""),
    effort: text.default(""),
    fast: z.boolean().default(false),
    providerInstanceId: text.optional(),
  }),
  workspace: text,
  providerInstanceId: id,
  status: z.enum(["running", "completed", "failed", "interrupted", "unknown"]),
  native: z.looseObject({}),
  effectiveModel: text.nullish(),
  sessionBindingId: id.nullish(),
});
export const storedConversation = z.looseObject({
  id,
  cwd: text,
  forkOperationId: id.optional(),
  forkOf: id.optional(),
  forkRoot: id.optional(),
  runId: id.nullish(),
  orchestra: link.optional(),
  updatedAt: num,
  createdAt: num.optional(),
  botDeletedAt: num.optional(),
  orchestraOver: z.looseObject({ at: num }).optional(),
  orchestraPaused: z.boolean().optional(),
  provider: id,
  title: text,
  model: text.optional(),
  providerInstanceId: id.optional(),
  bot: z
    .looseObject({
      name: text.default("Nuovo Bot"),
      label: text.default(""),
      description: text.default(""),
    })
    .optional(),
  group: z
    .looseObject({
      members: z.array(id),
      createdBy: id,
      budget: num.default(0),
    })
    .optional(),
  contacts: z.array(id).optional(),
  base: z.looseObject({ conversationId: id, cutoff: num }).optional(),
  inbox: z
    .array(
      z.looseObject({
        id,
        from: id,
        text,
        hop: num,
        at: num,
        group: id.optional(),
        author: id.optional(),
        replyTo: reply.optional(),
      }),
    )
    .optional(),
  scores: z
    .array(
      z.looseObject({ id, title: text, tasks: z.array(task), createdAt: num }),
    )
    .optional(),
  orchestraAsks: z
    .array(z.looseObject({ chat: id, at: num, kind: id }))
    .optional(),
  orchestraForked: z
    .looseObject({
      chats: z.array(z.looseObject({ id, key: id, title: text })),
    })
    .optional(),
  work: z
    .looseObject({
      goal: text,
      milestones: z.array(
        z.looseObject({
          id,
          title: text,
          status: id,
        }),
      ),
      rev: num,
      updatedAt: num,
    })
    .optional(),
});
export const storedForkSource = z.object({
  sourceConversationId: id.optional(),
});
const startupShapes: Partial<Record<Table, z.ZodType>> = {
  turns: storedTurn,
  conversations: storedConversation,
  fork_operations: z.looseObject({
    phase: z.enum([
      "preparing",
      "history_ready",
      "workspace_ready",
      "native_ready",
      "ready",
      "failed",
    ]),
  }),
};
/** A schema path as a field name: its keys come from the schema, but a segment that does not look
 * like one (never expected: the shapes are loose objects) is not printed. */
function safePath(path: readonly PropertyKey[] | undefined) {
  return (path ?? []).map(part => typeof part === "number" || (typeof part === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(part)) ? String(part) : "*").join(".");
}
export function lintRow<T>(
  table: Table,
  key: unknown,
  raw: unknown,
  column = "data",
  projection = startupShapes[table],
): T {
  return lintValue<T>(table, key, decodeRow<unknown>(table, key, raw, column), column, projection);
}

export function lintValue<T>(table: Table, key: unknown, value: unknown, column = "data", projection = startupShapes[table]): T {
  const fail = (problem: string): never => {
    throw new InvalidStorageRow(table, key, problem);
  };
  if (column === "attachments" || column === "parts") {
    if (!Array.isArray(value))
      return fail(`la colonna ${column} deve contenere un elenco`);
    return value as T;
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    return fail(`la colonna ${column} deve contenere un oggetto JSON`);
  for (const path of fields[table] ?? []) {
    let field: unknown = value;
    for (const name of path.split("."))
      field =
        field && typeof field === "object"
          ? (field as Record<string, unknown>)[name]
          : undefined;
    if (typeof field !== "string" || !field.length)
      return fail(`campo ${path} mancante o non valido`);
    if ((path === "id" || path === "approval.id") && field !== key)
      return fail(`il campo ${path} non corrisponde alla chiave della riga`);
  }
  const shape = projection?.safeParse(value);
  if (shape && !shape.success)
    return fail(
      `campo ${safePath(shape.error.issues[0]?.path) || column} mancante o non valido`,
    );
  return (shape?.data ?? value) as T;
}
