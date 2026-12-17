import { z } from "zod";
import {
  TURN_GOALS_TOOL,
  TURN_QUESTION_TOOL,
  TURN_PLAN_MAX_STEPS,
  TURN_PLAN_STEP_CHARS,
  TURN_PLAN_TOOL,
  TURN_SERVER,
  WORK_DECISION_CHARS,
  WORK_GOAL_CHARS,
  WORK_MAX_DECISIONS,
  WORK_MAX_MILESTONES,
  WORK_MILESTONE_CHARS,
  WORK_NOTE_CHARS,
  type ConversationWork,
  type Provider,
  type TurnProvider,
  type TurnPlanStep,
  type WorkLink,
  type WorkMilestone,
  type WorkMilestoneStatus,
} from "@cadrega/contracts";
import { createHash } from "node:crypto";
import { serveMcpAuthority, toolDefinitions, type McpCall, type McpTool } from "./mcp-authority";

/**
 * The cadrega_turn MCP server provides turn plans, durable goals and deferred questions.
 * The engine controls the tools offered to each provider and publishes their effects.
 */

const status = z.enum(["pending", "in_progress", "completed"]);
const INPUT = z.object({
  items: z
    .array(
      // Room for more on a step later (a link to an Orchestra chat): unknown keys are kept out, not refused.
      z.object({ content: z.string().describe("The step, a short imperative phrase"), status }).loose(),
    )
    .optional()
    .describe(`The whole plan in order (1–${TURN_PLAN_MAX_STEPS} steps): it replaces the list`),
  advance: z.boolean().optional().describe("Complete the step in progress and start the next one"),
  done: z.array(z.int()).optional().describe("Steps to mark completed, 1-based"),
  start: z.int().optional().describe("The step to mark in progress, 1-based"),
  // Unknown fields reach the reducer, which says where the list goes instead (`reducePlan`).
}).loose();
export type TurnPlanInput = z.output<typeof INPUT>;

const workStatus = z.enum(["pending", "in_progress", "completed", "blocked"]);
const workLinkInput = z
  .object({
    kind: z.enum(["chat", "score"]).describe("Link target type: Orchestra child 'chat' or 'score'"),
    key: z.string().optional().describe("Orchestra child chat key (required when kind is 'chat')"),
    conversationId: z.string().optional().describe("Optional Orchestra child conversation id"),
    score: z.string().optional().describe("Orchestra score id (required when kind is 'score')"),
    task: z.string().optional().describe("Optional Orchestra score task id"),
  })
  .loose();
const SET_GOALS_INPUT = z
  .object({
    expectedRevision: z
      .int()
      .min(0)
      .optional()
      .describe("Expected current revision (0 when no goals exist yet). Rejects stale writes."),
    goal: z.string().optional().describe(`Overarching durable goal for this chat (max ${WORK_GOAL_CHARS} chars).`),
    milestones: z
      .array(
        z
          .object({
            id: z.string().optional().describe("Short stable milestone id (e.g. 'm1', 'api'); generated if omitted"),
            title: z.string().describe("Short milestone title"),
            status: workStatus.optional().describe("pending, in_progress, completed, or blocked"),
            note: z.string().optional().describe("Brief status note"),
            link: workLinkInput.optional().describe("Optional link to an Orchestra chat or score"),
          })
          .loose(),
      )
      .optional()
      .describe(`Replaces the full milestone list (1–${WORK_MAX_MILESTONES} milestones).`),
    update: z
      .array(
        z
          .object({
            id: z.string().describe("Existing milestone id to update"),
            title: z.string().optional().describe("Updated title"),
            status: workStatus.optional().describe("Updated status"),
            note: z.string().nullable().optional().describe("Updated note, or null to clear"),
            link: workLinkInput.nullable().optional().describe("Updated Orchestra link, or null to clear"),
          })
          .loose(),
      )
      .optional()
      .describe("Incremental updates to existing milestones by id."),
    decisions: z
      .array(z.string())
      .optional()
      .describe(`Short durable decisions or constraints (max ${WORK_MAX_DECISIONS}) kept across turns and switches.`),
    clear: z.boolean().optional().describe("Clear the durable goal state when the effort is finished."),
  })
  .loose();
export type SetGoalsInput = z.output<typeof SET_GOALS_INPUT>;

const ASK_ASYNC = z.object({
  title: z.string().trim().min(1).max(600).describe("One self-contained question in the person's language"),
  options: z.array(z.string().trim().min(1).max(120)).min(2).max(6).optional().describe("Optional suggestions. Free text is always available."),
});
export type AskAsyncInput = z.output<typeof ASK_ASYNC>;

const TOOLS = {
  [TURN_PLAN_TOOL]: {
    description: [
      "Keep the short list of steps the person follows in Cadrega's Activity panel while you work on this turn. A request that edits files or runs more than one command gets one; a conversational reply, or an answer that takes a single command, does not.",
      "Never send this tool alone in a message: put it beside another tool call, in parallel, so it costs no extra round trip.",
      '- First call: in the same message as the turn\'s very first tool call, even one that only reads: {"items": [...]}, the whole plan in order, short imperative phrases in the person\'s language (about seven words, no numbers), the step you begin "in_progress", the rest "pending". If you must look around before you can plan, make that step one and send the refined list once you know.',
      '- Next step: {"advance": true} beside the call that begins it: the step in progress is completed and the next one starts.',
      '- Out of order, or one message whose calls do several steps: {"done": [2, 3], "start": 4} in that same message, numbers from 1.',
      '- The plan changed, or the person steered you mid-turn: {"items": [...]} again, the whole new list, finished steps "completed".',
      "Keep one step in progress while you work. Writing your answer is not a step: the last step is your last piece of work, and once it starts nothing is pending. When the turn ends normally the step in progress is completed and the list closes; send no closing update. Do not repeat the list in your answer: the panel shows it.",
    ].join("\n"),
    input: INPUT,
    // Never deferred behind Claude Code's tool search: the first call rides with the turn's first
    // tool call, so the schema must be in the prompt from the start (the server says so too, claude-session.ts).
    meta: { "anthropic/alwaysLoad": true },
    // Read-only: it changes no file, command or service, only the list Cadrega shows. Claude Code reads
    // a tool's isReadOnly from this hint, and plan mode lets read-only tools run: the list is kept
    // while the agent plans, too.
    annotations: {
      title: "Keep the turn's plan",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  [TURN_GOALS_TOOL]: {
    description: [
      "Record durable multi-turn objectives for this chat (goal, milestones, optional links to Orchestra chats/scores, and key decisions). Unlike the per-turn checklist, these survive across turns, Orchestra delegation, and provider/account switches.",
      "Use for multi-turn or multi-agent work; skip for simple single-turn replies. Put beside other tool calls when possible.",
      '- Initial/full update: {"goal": "...", "milestones": [{"id": "m1", "title": "...", "status": "in_progress"}], "decisions": ["..."]}.',
      '- Incremental milestone update: {"expectedRevision": 1, "update": [{"id": "m1", "status": "completed", "note": "..."}]}.',
      '- Clear when the overarching effort is finished: {"clear": true}.',
    ].join("\n"),
    input: SET_GOALS_INPUT,
    meta: { "anthropic/alwaysLoad": true },
    annotations: {
      title: "Keep durable chat goals",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  [TURN_QUESTION_TOOL]: {
    description: "Ask a non-blocking question in this chat. The person can reply later in a message. Continue independent work. Never use this for permission, a required decision or a status update.",
    input: ASK_ASYNC,
    meta: { "anthropic/alwaysLoad": true },
    annotations: { title: "Ask while working", readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
} as const satisfies Record<string, McpTool>;
export const TURN_TOOL_DEFINITIONS = toolDefinitions(TOOLS);

/** The tool's name as the agent sees it: Claude's MCP name, or the plain one (the diagnostic provider). */
export function turnPlanToolName(provider: TurnProvider) {
  return provider === "claude" ? `mcp__${TURN_SERVER}__${TURN_PLAN_TOOL}` : `${TURN_PLAN_TOOL} (MCP server ${TURN_SERVER})`;
}

/** The `set_goals` tool's name as the agent sees it on any provider. */
export function workGoalsToolName(provider: Provider) {
  return provider === "claude" ? `mcp__${TURN_SERVER}__${TURN_GOALS_TOOL}` : `${TURN_GOALS_TOOL} (MCP server ${TURN_SERVER})`;
}

/** Said to the agent of a session that has the tool, and only then (engine.ts). */
export function turnPlanInstruction(provider: TurnProvider) {
  return (
    `Turn plan: the person follows your work on a list of steps in Cadrega's Activity panel, so keeping it is part of the work; ${turnPlanToolName(provider)} keeps it. ` +
    "A request that edits files or runs more than one command gets a list; conversation and one-command answers do not. " +
    'The first call goes in the SAME message as the turn\'s very first tool call, even a read: the whole plan, the step you begin "in_progress", the others "pending". If you must look around first, make that step one and refine the list after. ' +
    'When a step ends, {"advance": true} rides in the same message as the call that begins the next one: never spend a message on this tool alone. A message whose calls do several steps marks them: {"done": [2, 3], "start": 4}. ' +
    "If the plan changes or the person steers you, send the whole new list. " +
    "Keep one step in progress. Writing your answer is not a step: the last step is your last piece of work, and once it starts nothing is pending. Steps are short imperative phrases in the person's language; do not repeat them in your answer."
  );
}

function workMilestonesSummary(work: ConversationWork): string {
  if (!work.milestones.length) return "";
  const list = work.milestones
    .slice(0, 12)
    .map((m) => `${m.id}:${m.status}`)
    .join(", ");
  const extra = work.milestones.length > 12 ? `, +${work.milestones.length - 12} more` : "";
  return ` [${list}${extra}]`;
}

/** Concise instruction for durable chat objectives (`set_goals`), offered to all providers on director/root chats. */
export function workGoalsInstruction(provider: Provider, current?: ConversationWork) {
  const state = current
    ? ` Current durable goals are at rev ${current.rev} ("${clipChars(current.goal, 90)}"${workMilestonesSummary(current)}). Pass expectedRevision: ${current.rev} when updating.`
    : "";
  return (
    `Durable goals: for multi-turn or multi-agent efforts (not trivial one-off replies), keep the overarching goal, milestones, and key decisions with ${workGoalsToolName(provider)}. ` +
    "Durable goals persist across turns, frame Orchestra child tasks automatically, and survive provider or account switches. Link milestones to Orchestra chats or scores when delegating." +
    state
  );
}

const clipChars = (text: string, max: number) => {
  const chars = Array.from(text.replace(/\s+/g, " ").trim());
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
};
const clip = (text: string) => clipChars(text, TURN_PLAN_STEP_CHARS);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Where a list stands, for the agent: what its next move can act on. */
export function planWords(steps: readonly TurnPlanStep[]) {
  const total = steps.length;
  const working = steps.flatMap((s, i) => (s.status === "in_progress" ? [i + 1] : []));
  const open = steps.filter((s) => s.status === "pending").length;
  if (working.length === 1) return `step ${working[0]} of ${total} is in progress.`;
  if (working.length > 1) return `steps ${working.join(", ")} of ${total} are in progress; keep one at a time.`;
  if (!open) return `all ${plural(total, "step is", "steps are")} done.`;
  return `no step is in progress, ${open} of ${total} still to do; start one with {"start": n} as you begin it.`;
}

export type TurnPlanResult =
  | { ok: true; steps: TurnPlanStep[]; message: string }
  | { ok: false; message: string };

/**
 * One call applied to a run's list, checked whole BEFORE anything changes: a refused call leaves
 * the list as it was (Claude Desktop's build resets first; this one does not). Pure: the caller
 * keeps the list and publishes what this returns.
 *
 * - `items` replaces the list: 1 to TURN_PLAN_MAX_STEPS steps, steps without words left out, words
 *   cut to TURN_PLAN_STEP_CHARS. With `advance`, `done` or `start` beside it, the list wins and the
 *   answer says the rest was not applied.
 * - otherwise `done`, then `start`, then `advance`, on the list there is; an index out of range
 *   refuses the whole call.
 * - `advance` completes the first step in progress and starts the next pending one after it, or the
 *   first pending before it; with none in progress it starts the first pending one.
 */
export function reducePlan(current: readonly TurnPlanStep[] | undefined, input: TurnPlanInput): TurnPlanResult {
  const incremental = !!input.advance || !!input.done?.length || input.start !== undefined;
  const unknown = Object.keys(input).filter((key) => !["items", "advance", "done", "start"].includes(key));
  if (input.items) {
    const words = input.items.map((item) => ({ content: clip(item.content), status: item.status }));
    const kept = words.filter((step) => step.content);
    const dropped = words.length - kept.length;
    if (!kept.length)
      return { ok: false, message: 'The list needs at least one step with words: send {"items": [{"content": "…", "status": "in_progress"}, …]}. Nothing changed.' };
    const steps = kept.slice(0, TURN_PLAN_MAX_STEPS);
    const notes = [
      kept.length > TURN_PLAN_MAX_STEPS ? `Only the first ${TURN_PLAN_MAX_STEPS} steps are kept.` : "",
      dropped ? `${plural(dropped, "step", "steps")} without words left out.` : "",
      incremental ? "advance, done and start were not applied: the whole list wins. Send them on their own if they are still needed." : "",
    ].filter(Boolean);
    const working = steps.filter((s) => s.status === "in_progress").length;
    const state = working === 1 ? "" : ` Now ${planWords(steps)}`;
    return { ok: true, steps, message: [`Plan shown (${plural(steps.length, "step", "steps")}).${state}`, ...notes].join(" ") };
  }
  if (!incremental)
    return {
      ok: false,
      message: unknown.length
        ? `${unknown.map((key) => `"${key}"`).join(", ")} ${unknown.length === 1 ? "is not a field" : "are not fields"} of this tool: the whole plan goes in "items", {"items": [{"content": "Read the code", "status": "in_progress"}, {"content": "Fix it", "status": "pending"}]}; then {"advance": true}, or {"done": [n], "start": m}. Nothing changed.`
        : 'Nothing to update: send {"items": [...]} with the whole plan, or {"advance": true}, or {"done": [n], "start": m}.',
    };
  if (!current?.length)
    return { ok: false, message: 'There is no list yet in this turn: send the whole plan first, {"items": [...]}, the step you begin "in_progress". Nothing changed.' };
  const total = current.length;
  const out = [...(input.done ?? []), ...(input.start !== undefined ? [input.start] : [])].filter((n) => n < 1 || n > total);
  if (out.length)
    return { ok: false, message: `${out.length === 1 ? `Step ${out[0]} does not exist` : `Steps ${out.join(", ")} do not exist`}: the list has ${plural(total, "step", "steps")}, numbered 1 to ${total}. Nothing changed.` };
  const steps = current.map((s) => ({ ...s }));
  for (const n of input.done ?? []) steps[n - 1]!.status = "completed";
  if (input.start !== undefined) steps[input.start - 1]!.status = "in_progress";
  if (input.advance) {
    const working = steps.findIndex((s) => s.status === "in_progress");
    if (working >= 0) steps[working]!.status = "completed";
    const after = steps.findIndex((s, i) => i > working && s.status === "pending");
    const next = after >= 0 ? after : steps.findIndex((s) => s.status === "pending");
    if (next >= 0) steps[next]!.status = "in_progress";
  }
  return { ok: true, steps, message: `Plan updated: ${planWords(steps)}` };
}

export type ReduceWorkResult =
  | { ok: true; work: ConversationWork | undefined; message: string }
  | { ok: false; message: string };

function normalizeWorkLink(raw: z.output<typeof workLinkInput> | undefined): { ok: true; link?: WorkLink } | { ok: false; message: string } {
  if (!raw) return { ok: true };
  if (raw.kind === "chat") {
    const key = clipChars(raw.key ?? "", 80);
    if (!key) return { ok: false, message: 'A "chat" link requires a non-empty "key". Nothing changed.' };
    const conversationId = raw.conversationId ? clipChars(raw.conversationId, 128) : undefined;
    return { ok: true, link: { kind: "chat", key, ...(conversationId ? { conversationId } : {}) } };
  }
  const score = clipChars(raw.score ?? "", 80);
  if (!score) return { ok: false, message: 'A "score" link requires a non-empty "score" id. Nothing changed.' };
  const task = raw.task ? clipChars(raw.task, 80) : undefined;
  return { ok: true, link: { kind: "score", score, ...(task ? { task } : {}) } };
}

/**
 * Pure reducer for durable chat goals (`set_goals`). Checks `expectedRevision` and validates all
 * fields atomically before mutating anything.
 */
export function reduceWork(
  current: ConversationWork | undefined,
  input: SetGoalsInput,
  now = Date.now(),
): ReduceWorkResult {
  const currentRev = current?.rev ?? 0;
  if (input.expectedRevision !== undefined && input.expectedRevision !== currentRev) {
    const state = current
      ? ` Current state: "${clipChars(current.goal, 100)}"${workMilestonesSummary(current)}.`
      : " No goals are set yet.";
    return {
      ok: false,
      message: `Revision conflict: expected rev ${input.expectedRevision}, current rev is ${currentRev}.${state} Retry with expectedRevision: ${currentRev}. Nothing changed.`,
    };
  }
  if (input.clear) {
    return { ok: true, work: undefined, message: "Durable goals cleared." };
  }
  const hasChange =
    input.goal !== undefined ||
    input.milestones !== undefined ||
    (input.update !== undefined && input.update.length > 0) ||
    input.decisions !== undefined;
  if (!hasChange) {
    return {
      ok: false,
      message: 'Nothing to update: provide "goal", "milestones", "update", "decisions", or {"clear": true}. Nothing changed.',
    };
  }
  const goal = input.goal !== undefined ? clipChars(input.goal, WORK_GOAL_CHARS) : (current?.goal ?? "");
  if (!goal) {
    return {
      ok: false,
      message: 'A non-empty "goal" is required when setting durable goals. Nothing changed.',
    };
  }

  let milestones: WorkMilestone[];
  if (input.milestones !== undefined) {
    const seen = new Set<string>();
    const next: WorkMilestone[] = [];
    for (let i = 0; i < input.milestones.length && next.length < WORK_MAX_MILESTONES; i++) {
      const raw = input.milestones[i]!;
      const title = clipChars(raw.title, WORK_MILESTONE_CHARS);
      if (!title) continue;
      const linkRes = normalizeWorkLink(raw.link);
      if (!linkRes.ok) return linkRes;
      let id = clipChars(raw.id ?? "", 64) || `m${next.length + 1}`;
      if (seen.has(id)) id = `${id}-${next.length + 1}`;
      seen.add(id);
      const statusVal: WorkMilestoneStatus = raw.status ?? "pending";
      const note = raw.note ? clipChars(raw.note, WORK_NOTE_CHARS) : undefined;
      next.push({
        id,
        title,
        status: statusVal,
        ...(note ? { note } : {}),
        ...(linkRes.link ? { link: linkRes.link } : {}),
      });
    }
    milestones = next;
  } else {
    milestones = (current?.milestones ?? []).map((m) => ({ ...m }));
  }

  if (input.update?.length) {
    const byId = new Map(milestones.map((m, i) => [m.id, i]));
    const missing = input.update.filter((u) => !byId.has(u.id)).map((u) => u.id);
    if (missing.length) {
      const known = milestones.length
        ? ` Valid ids: ${milestones.map((m) => m.id).join(", ")}.`
        : " No milestones exist yet; pass \"milestones\" first.";
      return {
        ok: false,
        message: `Unknown milestone ${missing.length === 1 ? `id "${missing[0]}"` : `ids ${missing.map((id) => `"${id}"`).join(", ")}`}.${known} Nothing changed.`,
      };
    }
    for (const patch of input.update) {
      const idx = byId.get(patch.id)!;
      const existing = milestones[idx]!;
      const title = patch.title !== undefined ? clipChars(patch.title, WORK_MILESTONE_CHARS) : existing.title;
      if (!title) return { ok: false, message: `Milestone "${patch.id}" title cannot be empty. Nothing changed.` };
      let link = existing.link;
      if (patch.link === null) {
        link = undefined;
      } else if (patch.link !== undefined) {
        const linkRes = normalizeWorkLink(patch.link);
        if (!linkRes.ok) return linkRes;
        link = linkRes.link;
      }
      const note =
        patch.note === null
          ? undefined
          : patch.note !== undefined
            ? clipChars(patch.note, WORK_NOTE_CHARS) || undefined
            : existing.note;
      milestones[idx] = {
        id: existing.id,
        title,
        status: patch.status ?? existing.status,
        ...(note ? { note } : {}),
        ...(link ? { link } : {}),
      };
    }
  }

  let decisions = current?.decisions;
  if (input.decisions !== undefined) {
    const cleaned = input.decisions
      .map((d) => clipChars(d, WORK_DECISION_CHARS))
      .filter(Boolean)
      .slice(0, WORK_MAX_DECISIONS);
    decisions = cleaned.length ? cleaned : undefined;
  }

  const work: ConversationWork = {
    goal,
    milestones,
    ...(decisions?.length ? { decisions } : {}),
    rev: currentRev + 1,
    updatedAt: now,
  };
  const doneCount = milestones.filter((m) => m.status === "completed").length;
  const summary = milestones.length
    ? `${doneCount}/${milestones.length} milestones completed${workMilestonesSummary(work)}`
    : "goal recorded";
  return { ok: true, work, message: `Goals saved (rev ${work.rev}): ${summary}.` };
}

/**
 * A run's regular end (completed, never stopped or failed): the model was on its steps in progress
 * and ended normally, so they are completed. Steps still pending stay pending: the core never
 * completes a step the model did not start (a turn may end to ask the person, with work left). The
 * list is closed with its run all the same (`TurnPlan.ended`). Undefined when nothing changes.
 */
export function closePlan(steps: readonly TurnPlanStep[]): TurnPlanStep[] | undefined {
  if (!steps.some((s) => s.status === "in_progress")) return undefined;
  return steps.map((s) => (s.status === "in_progress" ? { ...s, status: "completed" as const } : s));
}

export const TURN_NOT_AT_WORK = "No turn is at work in this chat, so there is no list to keep. Nothing changed.";
export const TURN_CANCELLED = "The call was cancelled before it was applied. Nothing changed.";
export const TURN_EARLIER_RUN = "This call was made in an earlier turn of this chat, whose list is closed. Nothing changed.";

/** Who calls: always the chat the token was issued to, never an argument. */
export interface TurnOwner {
  conversationId: string;
  /** Tools offered to this session (defaults to all tools when omitted). */
  tools?: readonly string[];
}
/**
 * Who a call is (engine.ts `turnPlanCall`): the tool use Claude Code names, else the transport's own
 * identity, its MCP session and JSON-RPC request id. The same identity again is the same call:
 * answered, never applied twice.
 */
export interface TurnCallMeta {
  toolUseId?: string;
  /** `rpc:<session>:<n|s>:<id>` (the id's type kept, a long id hashed whole), when the call came in a session. */
  request?: string;
}
export type TurnToolRunner = (owner: TurnOwner, args: TurnPlanInput, meta: TurnCallMeta, signal: AbortSignal) => Promise<string> | string;
export type TurnDispatchRunner = (owner: TurnOwner, name: string, args: unknown, meta: TurnCallMeta, signal: AbortSignal) => Promise<string> | string;

/** A JSON-RPC id as a key: its type kept (9999 is not "9999"), a long one hashed whole, never cut. */
export function requestKey(id: string | number) {
  if (typeof id === "number") return `n:${id}`;
  return id.length > 64 ? `h:${createHash("sha256").update(id).digest("hex")}` : `s:${id}`;
}
/** A call's identity from what the transport and the provider said of it. */
export function turnCallMeta(call: McpCall | undefined): TurnCallMeta {
  const meta = call?.meta;
  const id = meta && typeof meta === "object" ? (meta as Record<string, unknown>)["claudecode/toolUseId"] : undefined;
  return {
    ...(typeof id === "string" && id && id.length <= 200 ? { toolUseId: id } : {}),
    ...(call?.session && call.requestId !== undefined ? { request: `rpc:${call.session}:${requestKey(call.requestId)}` } : {}),
  };
}

export async function serveTurnMcp() {
  // Sessions: a request sent again is known by its session and its JSON-RPC id (`TurnCallMeta.request`).
  const authority = await serveMcpAuthority<TurnOwner>({
    name: TURN_SERVER,
    tools: TOOLS,
    offered: (owner) => owner.tools,
    requestTimeoutMs: 15_000,
    sessions: true,
  });
  return {
    ...authority,
    bind(run: TurnToolRunner) {
      authority.bind(async (owner, _name, args, signal, call) => run(owner, args as TurnPlanInput, turnCallMeta(call), signal));
    },
    bindTools(run: TurnDispatchRunner) {
      authority.bind(async (owner, name, args, signal, call) => run(owner, name, args, turnCallMeta(call), signal));
    },
  };
}
export type TurnMcp = Awaited<ReturnType<typeof serveTurnMcp>>;
