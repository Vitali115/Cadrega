import { z } from "zod";
import { orchestraKey, placementSchema, type Placement } from "@cadrega/contracts";
import { CURSOR_MAX_CHARS, LIST_LIMIT, ORCHESTRA_BOUNDS } from "./orchestra-pages";
import {
  serveMcpAuthority,
  toolDefinitions,
  type McpCall,
  type McpTool,
} from "./mcp-authority";
// The providers pre-approve these names (they cannot import from the core): the table below must declare each one.
import type { OrchestraTool } from "../../providers/src/orchestra-tools";

/**
 * The agent's side of Orchestra: the cadrega_orchestra MCP tools, with which a
 * chat's agent starts whole chats of its own and follows them (docs/orchestra.md).
 * Few tools and short words: every session that has them reads them at every turn.
 */

const ORCHESTRA_TOOLS_TEXT = `You can start other chats that work for you through the cadrega_orchestra MCP tools, on any provider and model the person is signed in to (orchestra_catalog lists them). Each is a full agent with its own context, tools and sub-agents. orchestra_start starts one from a complete prompt and a key you choose; orchestra_send gives a started chat more work or corrects it; orchestra_list shows where each one stands, with the notes they send you while they work (orchestra_note; an urgent one reaches you at once); orchestra_stop stops them. When the parts depend on each other, orchestra_score declares them all at once with what each needs first, and Cadrega starts each one when its turn comes.`;
/**
 * What a chat that fails comes to. The owner, after the first real use (14
 * November 2026): a failed chat must not pass from one account to another by
 * itself; its starter goes on with it there, elsewhere in the same chat, or in a fork.
 */
const ORCHESTRA_FAILED = `A chat that fails stays where it is, on its account and model: nothing moves it by itself, and the message that tells you says why and what can work. orchestra_send gives it more work there; orchestra_send with provider, model or account goes on in the same chat elsewhere; orchestra_start with context fork and from starts a copy of it beside it, on another model.`;
const orchestraWhen = (historyOn: boolean) =>
  `Start chats when the person asks for it, when the work splits into independent parts worth running at once, or when another provider or model is the right one for a part (a second opinion, a review, a comparison). For a small side task on your own model, your own sub-agents cost less. Give each chat a complete prompt naming the files, the goal and what done means.${historyOn ? " You can attach this chat's history. To read everything a started chat did, use the history CLI with --chat and its id." : " Include any context it needs in the prompt."}`;
/**
 * Priorities, what chats use and budgets, said once (the owner, 14 November
 * 2026: "you have 15 euros of budget"; past it, stop them or write to them).
 * The person's chat alone sets the whole work's budget.
 */
const orchestraBudgets = (started: boolean) =>
  `orchestra_start takes a priority (high or low) for when chats wait for a place, and a budget: the dollars a chat and the chats it starts may use. orchestra_set changes them later${started ? "" : `, and sets the budget of the whole work when the person names one ("you have 15 euros": in dollars, converted, and say so)`}. orchestra_list and orchestra_catalog say what the chats have used, in tokens and in dollars where the model's price is known. Past a budget you are told and decide (write to them, stop them, or raise it): nothing stops by itself, except that past the whole work's budget no chat starts and no started chat opens a new turn until the person allows more.`;

/**
 * What a started chat reads about telling its starter something while it
 * works. Three rounds of real agents (13 and 14 November 2026) had no way to
 * say a blocker or a finding before their final answer, hours later.
 */
export const ORCHESTRA_NOTE_TEXT = `While you work, orchestra_note (cadrega_orchestra) tells the chat that started you something without ending your turn: a blocker, a decision that is its to make, a finding that changes its plan, or where you have got to on long work. urgent reaches it at once: only when it should act now. Your final answer still goes in your answer, not in a note.`;

/**
 * What a session with the tools reads once. A chat the person talks to ends
 * its turn and is woken; a started chat must also read that ending its turn
 * while its own chats work does not report it as finished, or it waits inside
 * its turn and keeps a place its chats need (the review of 13 November 2026).
 */
export function orchestraInstruction(started: boolean, startsChats = true, historyOn = true) {
  // A started chat at the deepest level starts nothing: it has only the note.
  if (!startsChats) return ORCHESTRA_NOTE_TEXT;
  return [
    ORCHESTRA_TOOLS_TEXT,
    started
      ? "You do not wait for the chats you start. You are a started chat yourself: ending your turn while chats you started still work does not report you as finished, and your starter is told nothing yet. Their answers reach you by themselves, once each, as messages that begin with [Orchestra: ...], each in a new turn of yours; you are reported only when a turn of yours ends with none of your chats still working, and the answer you give in that turn is what your starter receives. Ending your turn also frees your place for your chats: the chats of this work share the places at once, unless the person set no limit on them (orchestra_catalog says). So after starting chats, do what you can do yourself and end your turn: do not poll and do not sleep. orchestra_wait is only for a short wait when your very next step needs a result."
      : "You do not wait for them. When a started chat finishes, its answer reaches you by itself, once, as a message that begins with [Orchestra: ...], while you work or as a new turn. So after starting chats, do what you can do yourself and end your turn: do not poll and do not sleep. orchestra_wait is only for a short wait when your very next step needs a result.",
    orchestraWhen(historyOn),
    ORCHESTRA_FAILED,
    orchestraBudgets(started),
    ...(started ? [ORCHESTRA_NOTE_TEXT] : []),
  ].join("\n");
}

/** Chats, scores and score tasks, as the tools that take several name them. */
const refs = z.array(z.string().trim().min(1).max(200)).min(1).max(32);

const paging = {
  cursor: z.string().min(1).max(CURSOR_MAX_CHARS).optional()
    .describe("Pass page.next_cursor alone to continue with the same options"),
  view: z.enum(["compact", "full"]).optional()
    .describe("Use compact for an overview or full for details"),
};

const execution = {
  role: z.string().trim().optional()
    .describe("Short label beside the title. Longer roles are shortened for display"),
  handoff: z.enum(["off", "prefer", "required"]).optional()
    .describe("Request a structured final summary. Off by default. Prefer accepts ordinary answers. Required blocks dependents unless done with no blockers"),
  computer: placementSchema.shape.computer.describe(
    "Run on this Computer by pin or unique name. Use prompt context and same workspace. Only send work authorized for that Computer",
  ),
  project: placementSchema.shape.project.describe(
    "Project path offered by that Computer. Requires computer",
  ),
};
const validPlacement = (input: Placement) => !input.project || !!input.computer;

const target = {
  provider: z
    .string()
    .trim()
    .max(40)
    .optional()
    .describe(
      "Provider from orchestra_catalog. Omit to use the default or infer it from a unique model match",
    ),
  model: z
    .string()
    .trim()
    .max(120)
    .optional()
    .describe(
      "A model id of that provider, as orchestra_catalog names it in model. Omitted with a provider named: that provider's default_model. Omitted with no provider named: your own model and effort",
    ),
  effort: z
    .string()
    .trim()
    .max(40)
    .optional()
    .describe(
      "One of the efforts orchestra_catalog lists for that model. Omitted: the model's own default (yours, when you name neither provider nor model)",
    ),
  account: z
    .string()
    .trim()
    .max(100)
    .optional()
    .describe(
      "Omit unless the person explicitly asked for a specific account: Cadrega spreads work across subscriptions automatically. Only where orchestra_catalog lists accounts for that provider: one of their ids; a model only one account has runs there",
    ),
};

/**
 * What a starter may set for a chat's branch (docs/orchestra.md, "L'albero
 * elastico"). Asked for by the conductor of the review of 13 November 2026:
 * a child of its first reviewer took the place the fourth needed, and the
 * reviewers' own chats spent the work's whole budget.
 */
const grant = {
  reserve: z
    .number()
    .int()
    .min(0)
    .max(500)
    .optional()
    .describe(
      "Set it when this chat will start chats of its own: 5 if it will start five. They are kept for it, whatever the chats beside it do. Omitted: the chats you start share equally what you may still start. More than you may give is cut, and a chat at the deepest level gets none; the result says so",
    ),
  at_once: z
    .number()
    .int()
    .min(1)
    .max(32)
    .optional()
    .describe(
      "Set it to keep this chat and its own chats from taking many places: 1 lets only one of them work at a time. It holds also where the person set no limit on chats at work at once. Omitted: the branches take turns for the places",
    ),
};

/** The longest a turn of a started chat may be given, in minutes: ten hours. */
const minutes = z
  .number()
  .int()
  .min(1)
  .max(600)
  .optional()
  .describe(
    "The most a turn of it may work, in minutes (time queued not counted): past it the turn is stopped and you are told, with what it had written. Omitted: no limit",
  );

/**
 * A chat's turn in the queue and its branch's dollars (docs/orchestra.md,
 * "Priorità, consumi e budget"). Asked for by the owner after the first real
 * use (14 November 2026).
 */
const queueing = {
  priority: z
    .enum(["high", "low"])
    .optional()
    .describe(
      "When chats wait for a place: high puts it, and the chats it starts, before the other chats you start; low after them. It never passes the chats a starter above you put first. Omitted: in the order you start them",
    ),
  budget: z
    .number()
    .positive()
    .max(100_000)
    .optional()
    .describe(
      "Dollars this chat and the chats it starts may use, as the app's usage records count them. It is told its budget; past it you are told and decide: nothing stops by itself. An amount the person named in another currency: convert it to dollars, and say so. Omitted: none of its own",
    ),
};

const TOOLS = {
  orchestra_catalog: {
    description:
      'Lists providers, models, accounts, limits and usage. "unlimited" means no limit. Search with query, including secondary models. Use view "full" for details or pass page.next_cursor as cursor to continue.',
    input: z.object({
      ...paging,
      query: z
        .string()
        .trim()
        .max(80)
        .optional()
        .describe(
          "Words a model's id, name, provider or account must all contain",
        ),
    }),
    annotations: {
      title: "What chats can be started on",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  orchestra_start: {
    description:
      "Starts a chat that works for you and returns at once. A provider, model or effort it cannot run on is refused now, with the valid ones. Its final answer reaches you once: as a message starting with [Orchestra: ...], or in the result of an orchestra_wait that is waiting for it when it ends, never both. If it fails, that answer says failed, why, and how to go on with it. Do not wait for it: end your turn when you have nothing else to do. If every place is taken it queues, and the result says how many are ahead. Starting again with the same key returns the same chat instead of a second one. One call starts one chat: to compare models on the same task, call it once per model with different keys.",
    input: z.object({
      key: orchestraKey.describe(
        'Your short name for this work, unique among the chats you start: "review", "tests-api"',
      ),
      title: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .describe("What the person reads as the chat's title"),
      prompt: z
        .string()
        .trim()
        .min(1)
        .max(60_000)
        .describe(
          "The whole task, self-contained: the goal, the files, the constraints, what done means and what to report",
        ),
      ...target,
      ...execution,
      context: z
        .enum(["prompt", "history", "fork"])
        .default("prompt")
        .describe(
          "prompt (default) sends just the task. history attaches this chat when History is enabled. fork copies this chat or the one named in from at its last finished turn",
        ),
      from: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .optional()
        .describe(
          "With context fork: a chat you started, by key or id, not in a turn. The new chat begins as a copy of it at its last ended turn (or a failed one whose provider confirmed where it stopped), beside it, and it stays as it is. Provider, model and account default to that chat's. Include context in the prompt when changing provider",
        ),
      workspace: z
        .enum(["same", "worktree"])
        .default("same")
        .describe(
          "same (default) shares the folder. worktree gives a clean Git checkout even without a fork. For context fork, Cadrega makes a branch cadrega/fork-<id> and a Git worktree",
        ),
      ...grant,
      minutes,
      ...queueing,
      detached: z
        .boolean()
        .default(false)
        .describe(
          "true: a new chat of the person's own, not part of your work. It shows in their sidebar, its answer does not come back to you and you cannot write to it. Only when the person asks you to open a new chat for something. Default false",
        ),
    }).refine(validPlacement, { path: ["project"], message: "project requires computer" }),
    annotations: {
      title: "Start a chat",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  orchestra_send: {
    description:
      "Writes to a chat you started, or to a score task not started yet (score:task): more work, a correction, an answer. If it has finished, failed or was stopped, the message opens a new turn as soon as a place is free, on the same provider, account and session, whose answer reaches you like the first. If it is working, the message joins its turn where its provider can take one (Claude, Codex); elsewhere it opens its next turn when this one ends. If it is queued, or a task not started yet, the message is added to what it starts with. With provider, model, effort or account it goes on in the same chat on those, only between its turns: the result says what it runs on now and what it kept.",
    input: z.object({
      to: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .describe("The chat, by key or id, or a score task as score:task"),
      text: z
        .string()
        .trim()
        .min(1)
        .max(60_000)
        .describe("The message, self-contained"),
      provider: z
        .string()
        .trim()
        .max(40)
        .optional()
        .describe(
          "Continue on another provider from orchestra_catalog. Supply needed context in text. Omit to stay on the same provider",
        ),
      model: z
        .string()
        .trim()
        .max(120)
        .optional()
        .describe(
          "Go on on this model, as orchestra_catalog names it. Omitted: its model on the same provider, that provider's default_model on another",
        ),
      effort: z
        .string()
        .trim()
        .max(40)
        .optional()
        .describe("One of the efforts orchestra_catalog lists for that model"),
      account: z
        .string()
        .trim()
        .max(100)
        .optional()
        .describe(
          "Go on on this account of the provider (orchestra_catalog). Omitted: its own on the same provider, never another by itself",
        ),
    }),
    annotations: {
      title: "Write to a started chat",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  orchestra_wait: {
    description:
      "Waits a short time for started chats to finish and returns their answers, and the notes they sent you that you have not read. Each answer reaches you once: one this wait returns is not sent to you again as a message, and one that ends after the wait has returned comes as a message. Only when your next step needs them now: otherwise end your turn, the answers reach you anyway. A wait that runs out stops nothing.",
    input: z.object({
      of: refs
        .optional()
        .describe(
          "What to wait for: chats by key or id, a score by its key (all its tasks), or a score task as score:task, started or not yet. Omitted: every chat you started and every task of your scores",
        ),
      until: z
        .enum(["any", "all"])
        .default("all")
        .describe("Return when one has finished, or (default) when all have"),
      seconds: z
        .number()
        .int()
        .min(1)
        .max(45)
        .default(30)
        .describe("How long to wait at most; 30 by default"),
    }),
    annotations: {
      title: "Wait for started chats",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  orchestra_list: {
    description:
      'Lists chats, scores and jobs in compact pages. Use view "full" for details and unread notes. Use of to select work, answers to read final replies or tail with of for recent text. Returned answers count as read. Continue with cursor set to page.next_cursor.',
    input: z.object({
      ...paging,
      state: z.enum(["active", "unread", "failed", "all"]).optional()
        .describe("Filter by state. Defaults to all"),
      unread: z.boolean().optional()
        .describe("If true, show only unread results or notes within the selected state"),
      limit: z.number().int().min(LIST_LIMIT.min).max(LIST_LIMIT.max).optional()
        .describe(`Maximum rows per page, default ${LIST_LIMIT.default}`),
      of: refs
        .optional()
        .describe(
          "Only these: chats by key or id, scores by key, score tasks as score:task",
        ),
      answers: z
        .boolean()
        .default(false)
        .describe("Include the final answers (default false)"),
      tail: z
        .boolean()
        .default(false)
        .describe(
          "With of: the last 1,500 characters each named chat's agent has written so far, a score's tasks included (default false)",
        ),
    }),
    annotations: {
      title: "The chats you started",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  orchestra_stop: {
    description:
      "Stops chats you started, and everything they started. A score's key stops its tasks at work and starts none of the others; a score task not started yet (score:task) never starts, nor what needs it. The result says what each was (queued, working, waiting for its chats, or already finished: then nothing was stopped), which score tasks will never start because of it, and how each score stands. What they did stays in their chats; a stopped chat can be given work again with orchestra_send.",
    input: z.object({
      of: refs.describe(
        'What to stop: chats by key or id, scores by key, score tasks as score:task; ["all"] for every one',
      ),
    }),
    annotations: {
      title: "Stop started chats",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  orchestra_score: {
    description:
      "Declares a whole piece of work as tasks and what each needs first, and lets Cadrega carry it out: a task starts by itself, as a started chat keyed score:task, when the tasks it needs have completed, and is given their answers below its prompt (each under a line naming that task). Every model is checked now. A task waits for its needs outside the queue, then goes before the chats asked for after the score. With tell end you are told once, when all of it has ended, with every answer; with tell each, each task's answer comes as a message as it ends. An answer a wait has returned is not sent again; wait on the score's key to wait for all of it. Use it instead of several orchestra_start calls when tasks depend on each other, so you need not be woken between them. Declaring again with the same key adds tasks to a score that has not ended.",
    input: z.object({
      key: orchestraKey.describe(
        "Your short name for this score; its tasks' chats are keyed score:task",
      ),
      title: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .describe("What the person reads as the score's title"),
      tasks: z
        .array(
          z.object({
            id: z
              .string()
              .trim()
              .min(1)
              .max(40)
              .regex(/^[A-Za-z0-9_.-]+$/, "letters, digits, _ . -")
              .describe("A short id, unique in the score"),
            title: z.string().trim().min(1).max(120),
            prompt: z
              .string()
              .trim()
              .min(1)
              .max(60_000)
              .describe(
                "Give the whole task. An answer exceeding its share is cut, with a line saying where to read the rest when available",
              ),
            needs: z
              .array(z.string().trim().min(1).max(40))
              .max(12)
              .default([])
              .describe(
                "Tasks that must complete first. Their answers go to this task, including to its Computer if remote. Share only authorized data",
              ),
            ...target,
            ...execution,
            context: z
              .enum(["prompt", "history", "fork"])
              .default("prompt")
              .describe(
                "prompt (default): it knows its prompt and the answers it needed. history: attach this chat when History is enabled. fork: it begins as a copy of this chat",
              ),
            workspace: z
              .enum(["same", "worktree"])
              .default("same")
              .describe(
                "same (default) shares this folder. worktree gives a clean Git checkout and branch even without a fork",
              ),
            reserve: grant.reserve.describe(
              "Chats kept for this task's chat to start itself: 5 if it will start five. Omitted: an equal share",
            ),
            at_once: grant.at_once.describe(
              "The most of this task's chat and its own chats at work at once. Omitted: the branches take turns",
            ),
            minutes,
            priority: queueing.priority.describe(
              "When chats wait for a place: high before your other chats, low after them. Omitted: the score's order",
            ),
            budget: queueing.budget.describe(
              "Dollars this task's chat and the chats it starts may use; past them you are told. Omitted: none of its own",
            ),
          }).refine(validPlacement, { path: ["project"], message: "project requires computer" }),
        )
        .min(1)
        .max(24),
      on_failure: z
        .enum(["continue", "stop"])
        .default("continue")
        .describe(
          "A task failed (its error is in the message that tells you): skip only the tasks that needed it (continue, the default), or stop the tasks still at work and start no more (stop)",
        ),
      tell: z
        .enum(["end", "each"])
        .default("end")
        .describe(
          "Be told once when the whole score has ended (end, the default), or as each task ends",
        ),
    }),
    annotations: {
      title: "Declare a score",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  orchestra_answer: {
    description:
      "Answers a question a chat you started is asking, when you know the answer from the task or from what the person told you. Only where the person lets agents answer; a few per turn of that chat, and never a permission: those are the person's. If you are not sure, leave it: the person sees the question in that chat.",
    input: z.object({
      to: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .describe("The chat that asks, by key or id"),
      request_id: z.string().optional()
        .describe("Use the request id from the live question when more than one is pending"),
      answers: z
        .array(z.string().trim().min(1).max(8000))
        .min(1)
        .max(12)
        .describe(
          "One answer per question it asks, in their order: one of its options when it gives options, your own words otherwise",
        ),
    }),
    annotations: {
      title: "Answer a started chat's question",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  orchestra_note: {
    description:
      "Only for a chat another chat's agent started: tells your starter something now, without ending your turn. For a blocker, a decision that is its to make, a finding that changes its plan, or where you have got to on long work; not for your final answer, which your turn's end delivers. Not urgent (default): it shows in your starter's orchestra_list and travels with the next message it gets. urgent: it reaches your starter at once, inside its turn or waking it; three a turn at most, the next ones are kept as ordinary notes.",
    input: z.object({
      text: z
        .string()
        .trim()
        .min(1)
        .max(4_000)
        .describe("The note, self-contained: your starter reads it apart from your task"),
      urgent: z
        .boolean()
        .default(false)
        .describe(
          "true only when your starter should act now (a decision you wait for, work it should stop); default false",
        ),
    }),
    annotations: {
      title: "Tell your starter something",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  orchestra_set: {
    description:
      "Changes what you set on chats you started, or on score tasks not started yet: priority, budget, time limit. The result says what each has now and, for one queued, how many are ahead of it now. Raising a budget past which you were told clears it. Without of, budget is the whole work's: only the person's chat sets it, when the person names one, where there is none or lower than it was; raising it is the person's.",
    input: z.object({
      of: refs
        .optional()
        .describe(
          "Chats you started, by key or id, or score tasks not started yet as score:task. Omitted: the whole work, for budget only",
        ),
      priority: z
        .enum(["high", "normal", "low"])
        .optional()
        .describe(
          "When chats wait for a place: high before your other chats, low after them, normal in the order they were asked for",
        ),
      budget: z
        .number()
        .min(0)
        .max(100_000)
        .optional()
        .describe(
          "Dollars for each one's branch (itself and the chats it starts); 0 removes it. Without of: the whole work's. An amount the person named in another currency: convert it to dollars, and say so",
        ),
      minutes: z
        .number()
        .int()
        .min(0)
        .max(600)
        .optional()
        .describe(
          "Total minutes from turn start, also the default for later turns. Zero removes the limit",
        ),
      add_minutes: z.number().int().min(1).max(600).optional()
        .describe("With of, guarantee at least this many minutes from now or from first admission for a queued task. Applies once. Omit minutes"),
    }),
    annotations: {
      title: "Change a started chat's priority, budget or time limit",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
} as const satisfies Record<OrchestraTool, McpTool>;

export type OrchestraToolName = keyof typeof TOOLS;
export const ORCHESTRA_TOOL_NAMES = Object.keys(TOOLS) as OrchestraToolName[];
export const ORCHESTRA_TOOL_DEFINITIONS = toolDefinitions(TOOLS);
export type OrchestraToolArgs = {
  [N in OrchestraToolName]: z.infer<(typeof TOOLS)[N]["input"]>;
};
export type OrchestraTarget = Pick<
  OrchestraToolArgs["orchestra_start"],
  "provider" | "model" | "effort" | "account"
>;

/** Who is calling: always the chat the token was issued to, never an argument. */
export interface OrchestraOwner {
  conversationId: string;
  /** New sessions use compact pages. Unversioned tokens keep the legacy view. */
  listVersion?: 1 | 2;
  /** Caller's provider when attached to the owner context (optional; `orchestra.ts` also reads `c.provider`). */
  provider?: string;
}
export type OrchestraToolRunner = <N extends OrchestraToolName>(
  owner: OrchestraOwner,
  name: N,
  args: OrchestraToolArgs[N],
  signal: AbortSignal,
  call?: McpCall,
) => Promise<unknown>;

/** Parses a call; shared by the MCP server and the tests. */
export function parseOrchestraCall(name: string, input: unknown) {
  const tool = TOOLS[name as OrchestraToolName];
  if (!tool) throw new Error(`Unknown tool ${name}`);
  return {
    name: name as OrchestraToolName,
    args: tool.input.parse(input ?? {}),
  };
}

export async function serveOrchestraMcp() {
  // The tool that answers questions is shown only while the person lets agents answer.
  let answers = false;
  // The tools each chat has: a started chat at the deepest level has only orchestra_note.
  let offer: ((owner: OrchestraOwner) => readonly string[]) | undefined;
  const authority = await serveMcpAuthority<OrchestraOwner>({
    name: "cadrega_orchestra",
    tools: TOOLS,
    bounds: ORCHESTRA_BOUNDS,
    offered: (owner) =>
      (offer?.(owner) ?? ORCHESTRA_TOOL_NAMES).filter(
        (name) => answers || name !== "orchestra_answer",
      ),
  });
  return {
    ...authority,
    /** Whether agents may answer the questions of the chats they start. */
    allowAnswers(on: boolean) {
      answers = on;
    },
    /** Which tools a chat is offered, asked at each listing and call. */
    offer(tools: (owner: OrchestraOwner) => readonly string[]) {
      offer = tools;
    },
    bind(run: OrchestraToolRunner) {
      authority.bind((owner, name, args, signal, call) =>
        run(owner, name as OrchestraToolName, args as never, signal, call),
      );
    },
  };
}
export type OrchestraMcp = Awaited<ReturnType<typeof serveOrchestraMcp>>;
