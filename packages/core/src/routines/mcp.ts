import type { IncomingMessage, ServerResponse } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  ROUTINE_DEFAULT_CATCH_UP_HOURS,
  ROUTINE_DEFAULT_PER_HOUR,
  ROUTINE_MIN_EVERY_MINUTES,
  ROUTINE_RUN_WORDS,
  ROUTINES_SERVER,
  routineDraftSchema,
  routinePatchSchema,
  type Routine,
  type RoutineAuthor,
} from "@cadrega/contracts";
import type { WalletOwner } from "../wallet/proxy";
import { RoutineError, type Routines } from "./routines";

export type RoutinesRouteDeps = {
  routines: Routines;
  /** The turn at work in the caller's chat, for `routine_finish`. */
  currentTurn(conversationId: string): string | undefined;
  /** The caller's chat, named for the record («scritta dall'agente di …»). */
  author(conversationId: string): RoutineAuthor;
  timeZone(): string;
  computerName(): string;
};

const json = (schema: z.ZodType) => {
  const { $schema: _drop, ...rest } = z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown>;
  return rest;
};
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object" as const, properties, required, additionalProperties: false });
const ID = { type: "string", description: "The routine's id (rt_…), from routines_list" };

export const ROUTINE_TOOLS = [
  {
    name: "routines_catalog",
    description: "What a routine of this chat can be woken by on this Computer, with an example of each trigger, this Computer's time zone and the limits. Read it before creating a routine.",
    inputSchema: object({}),
    annotations: { readOnlyHint: true },
  },
  {
    name: "routines_list",
    description: "This chat's routines: id, name, on/off, revision, triggers in words, next start and last run.",
    inputSchema: object({ includeDeleted: { type: "boolean" } }),
    annotations: { readOnlyHint: true },
  },
  {
    name: "routines_get",
    description: "One routine in full: instruction, triggers, revision, next starts, recent revisions.",
    inputSchema: object({ id: ID }, ["id"]),
    annotations: { readOnlyHint: true },
  },
  {
    name: "routines_preview",
    description: "Check a definition without saving it: errors, triggers in words and the next three starts.",
    inputSchema: object({ definition: json(routineDraftSchema) }, ["definition"]),
    annotations: { readOnlyHint: true },
  },
  {
    name: "routines_create",
    description: "Create a routine for THIS chat: an instruction you will run by yourself, in this chat, whenever one of its triggers fires. Write the instruction as the person's standing request in plain words (what to look at, what to write, when to stay silent). Answer the person in one sentence: what it does and when it first runs.",
    inputSchema: json(routineDraftSchema),
  },
  {
    name: "routines_update",
    description: "Change a routine of this chat: send only the fields that change; triggers are replaced as a list (keep a trigger's id to keep its place in time). expectedRevision is the revision you read: another one is refused with the current definition.",
    inputSchema: object({ id: ID, expectedRevision: { type: "integer" }, patch: json(routinePatchSchema) }, ["id", "expectedRevision", "patch"]),
  },
  {
    name: "routines_restore",
    description: "Undo: bring a routine back to an earlier revision (the last change if none is given), as a new revision. Also brings back a deleted routine, paused.",
    inputSchema: object({ id: ID, revision: { type: "integer" } }, ["id"]),
  },
  {
    name: "routines_set_enabled",
    description: "Pause or resume a routine. Resuming starts from now: missed times are not run.",
    inputSchema: object({ id: ID, enabled: { type: "boolean" } }, ["id", "enabled"]),
  },
  {
    name: "routines_run",
    description: "Run a routine now, for real (it uses the model and its tools), through the same limits. A paused routine stays paused.",
    inputSchema: object({ id: ID }, ["id"]),
  },
  {
    name: "routines_history",
    description: "A routine's recent runs: when, what woke it, how it ended and why (also the ones that did not start).",
    inputSchema: object({ id: ID }, ["id"]),
    annotations: { readOnlyHint: true },
  },
  {
    name: "routines_delete",
    description: "Delete a routine of this chat (it can be restored for 30 days with routines_restore).",
    inputSchema: object({ id: ID }, ["id"]),
  },
  {
    name: "routine_finish",
    description: "Only inside a routine's run: say how it ends. outcome report when you wrote something for the person in this chat; silent when there was nothing to say (the run stays in the routine's Activity only).",
    inputSchema: object({ outcome: { type: "string", enum: ["report", "silent"] }, text: { type: "string", description: "One line on what you did, kept in the routine's Activity" } }, ["outcome"]),
  },
];
/** Read-only and the run's own ending: no prompt for them (claude-session.ts). */
export const ROUTINE_TOOLS_WITHOUT_PROMPT = ["routines_catalog", "routines_list", "routines_get", "routines_preview", "routines_history", "routine_finish"];

const CATALOG = {
  triggers: [
    { kind: "schedule", about: "Cron, five fields (minute hour day-of-month month day-of-week) in timeZone. window > 0 means «verso le»: it starts within that many minutes after the time (prefer 10 for things like a morning summary); no window means «alle», exactly.", example: { kind: "schedule", cron: "0 9 * * 1-5", timeZone: "Europe/Rome", window: 10 } },
    { kind: "every", about: `Every N minutes from now (N ≥ ${ROUTINE_MIN_EVERY_MINUTES}).`, example: { kind: "every", minutes: 30 } },
    { kind: "once", about: "Once, at a local time in timeZone. After it fires the routine pauses itself.", example: { kind: "once", at: "2026-12-03T09:00", timeZone: "Europe/Rome" } },
    { kind: "chat-turn", about: "When a turn of this chat (or another chat of this Computer, by id) ends. by: person (default) counts only turns the person started; any counts every turn but this routine's own runs. outcome filters completed or failed.", example: { kind: "chat-turn", outcome: "completed" } },
  ],
  notYet: "Services of the Wallet (Vercel, Cloudflare, GitHub), webhooks, other Computers and mail are not triggers yet: say so plainly if asked, and offer a time trigger that checks them instead.",
  defaults: { catchUpHours: ROUTINE_DEFAULT_CATCH_UP_HOURS, perHour: ROUTINE_DEFAULT_PER_HOUR },
};

function view(routine: Routine, deps: RoutinesRouteDeps, full = false) {
  const tz = deps.timeZone();
  const local = (ms?: number) => (ms ? new Date(ms).toLocaleString("it-IT", { dateStyle: "medium", timeStyle: "short", timeZone: tz }) : undefined);
  const last = routine.runs?.at(-1);
  return {
    id: routine.id,
    name: routine.name,
    enabled: routine.enabled,
    revision: routine.revision,
    triggers: full ? routine.triggers : undefined,
    words: deps.routines.words(routine),
    next: local(routine.nextAt),
    nextThree: full ? deps.routines.preview(routine).map(local) : undefined,
    lastRun: last ? { state: ROUTINE_RUN_WORDS[last.state], when: local(last.startedAt ?? last.queuedAt), reason: last.reason } : undefined,
    ...(full ? { instruction: routine.instruction, catchUpHours: routine.catchUpHours ?? ROUTINE_DEFAULT_CATCH_UP_HOURS, perHour: routine.perHour ?? ROUTINE_DEFAULT_PER_HOUR, revisions: routine.history?.map((h) => ({ revision: h.revision, at: local(h.at), by: h.by.kind })) } : {}),
    ...(routine.deletedAt ? { deleted: local(routine.deletedAt) } : {}),
  };
}

/** The `/routines` route of the Wallet's proxy: stateless, named by the session's own token (its chat). */
export function routinesRoute(deps: RoutinesRouteDeps) {
  return async (owner: WalletOwner, req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1_000_000) {
        res.writeHead(413).end();
        return;
      }
      chunks.push(chunk);
    }
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      res.writeHead(400).end();
      return;
    }
    const mcp = new Server({ name: ROUTINES_SERVER, version: "1.0.0" }, { capabilities: { tools: {} } });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.once("close", () => void mcp.close().catch(() => {}));
    const chat = owner.conversationId;
    const { routines } = deps;
    const text = (value: unknown): CallToolResult => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });
    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: ROUTINE_TOOLS }));
    mcp.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
      const args = (request.params.arguments ?? {}) as Record<string, unknown>;
      const id = typeof args.id === "string" ? args.id : "";
      const author = deps.author(chat);
      try {
        switch (request.params.name) {
          case "routines_catalog":
            return text({ ...CATALOG, computer: deps.computerName(), timeZone: deps.timeZone(), now: new Date().toLocaleString("it-IT", { dateStyle: "full", timeStyle: "short", timeZone: deps.timeZone() }) });
          case "routines_list":
            return text(routines.list(chat, args.includeDeleted === true).map((r) => view(r, deps)));
          case "routines_get":
            return text(view(routines.get(chat, id, true), deps, true));
          case "routines_preview": {
            const parsed = routineDraftSchema.safeParse(args.definition);
            if (!parsed.success) return { isError: true, content: [{ type: "text", text: parsed.error.message }] };
            const probe = { id: "rt_preview", triggers: parsed.data.triggers.map((t, i) => ({ ...t, id: t.id || `t${i + 1}` })) };
            // The same checks create makes (a cron, a zone, a time already past).
            routines.check(probe.triggers);
            const tz = deps.timeZone();
            return text({ words: routines.words(probe), nextThree: routines.preview(probe).map((ms) => new Date(ms).toLocaleString("it-IT", { dateStyle: "medium", timeStyle: "short", timeZone: tz })) });
          }
          case "routines_create": {
            const routine = routines.create(chat, args as never, author);
            return text({ created: view(routine, deps, true) });
          }
          case "routines_update": {
            if (!Number.isInteger(args.expectedRevision)) throw new RoutineError("invalid", "expectedRevision è il numero intero della revisione letta (routines_get).");
            if (!args.patch || typeof args.patch !== "object" || Array.isArray(args.patch)) throw new RoutineError("invalid", "patch è un oggetto con i soli campi che cambiano.");
            const { routine, changes } = routines.update(chat, id, Number(args.expectedRevision), (args.patch ?? {}) as never, author);
            return text({ updated: view(routine, deps, true), changes });
          }
          case "routines_restore":
            return text({ restored: view(routines.restore(chat, id, typeof args.revision === "number" ? args.revision : undefined, author), deps, true) });
          case "routines_set_enabled":
            if (typeof args.enabled !== "boolean") throw new RoutineError("invalid", "enabled è true (riprendi) o false (sospendi).");
            return text({ routine: view(routines.setEnabled(chat, id, args.enabled === true, author), deps) });
          case "routines_run": {
            const run = routines.runNow(chat, id, author);
            return text({ queued: run.id, note: "It starts as soon as this chat is free: after your turn ends." });
          }
          case "routines_history": {
            const routine = routines.get(chat, id, true);
            const tz = deps.timeZone();
            const local = (ms?: number) => (ms ? new Date(ms).toLocaleString("it-IT", { dateStyle: "medium", timeStyle: "short", timeZone: tz }) : undefined);
            return text((routine.runs ?? []).slice().reverse().map((run) => ({ id: run.id, state: ROUTINE_RUN_WORDS[run.state], woke: run.trigger.label, due: local(run.dueAt), started: local(run.startedAt), ended: local(run.endedAt), reason: run.reason, report: run.report, count: run.count })));
          }
          case "routines_delete":
            routines.remove(chat, id, author);
            return text({ deleted: id, note: "routines_restore brings it back within 30 days." });
          case "routine_finish": {
            if (args.outcome !== "silent" && args.outcome !== "report") throw new RoutineError("invalid", 'outcome è "report" o "silent".');
            const outcome = args.outcome;
            return text(routines.finish(chat, deps.currentTurn(chat), outcome, typeof args.text === "string" ? args.text : undefined));
          }
          default:
            return { isError: true, content: [{ type: "text", text: `Unknown tool ${request.params.name}` }] };
        }
      } catch (error) {
        if (error instanceof RoutineError)
          return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: error.code, message: error.message, ...(error.current ? { current: view(error.current, deps, true) } : {}) }) }] };
        if (error instanceof z.ZodError) return { isError: true, content: [{ type: "text", text: error.message }] };
        return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] };
      }
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  };
}

/** Said to every chat's agent once per turn (engine.ts, beside the Wallet's words). */
export function routinesInstruction(routines: Routine[] | undefined, timeZone: string) {
  const live = (routines ?? []).filter((r) => !r.deletedAt);
  const list = live.length ? ` This chat has: ${live.map((r) => `«${r.name}» (${r.id}, rev ${r.revision}${r.enabled ? "" : ", paused"})`).join(", ")}.` : "";
  return `\nRoutine: with the ${ROUTINES_SERVER} MCP server you can give THIS chat routines, instructions you run by yourself when a trigger fires (a time, a turn of a chat ending). The person never fills a form: when they ask for something recurring or for a change to a routine, do it with the tools, then confirm in one sentence when it next runs. Their time zone is ${timeZone}.${list}`;
}
