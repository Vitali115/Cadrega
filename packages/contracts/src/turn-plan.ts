import type { Activity } from "./activity";
import type { Provider } from "./index";

/**
 * The turn plan (docs/piano-di-turno.md): the short list of steps an agent keeps while it works,
 * which the person follows in the Activity panel («Piano») and above the live row of the timeline.
 *
 * Two kinds of list, side by side and never mixed:
 * - Cadrega's own: the agent's tool, `update_plan` of the built-in MCP server `cadrega_turn`
 *   (offered to `TURN_PROVIDERS`), whose calls the core reduces (packages/core/src/turn-plan.ts)
 *   and publishes as a plan item of the run;
 * - a provider's own plan (Codex's `turn/plan/updated`, Claude's TodoWrite, Grok's list), which its
 *   normalizer publishes as a plan item, untouched by this feature.
 * The chat's record (`Conversation.plan`) is a read-only derivation of them: the run's last-created
 * root plan item that is a list, the very rule of the timeline's checklist (`latestChecklist`).
 */

export const TURN_SERVER = "cadrega_turn";
export const TURN_PLAN_TOOL = "update_plan";
export const TURN_GOALS_TOOL = "set_goals";
export const TURN_QUESTION_TOOL = "ask_async";
/** Cadrega's own list keeps at most this many steps; a longer list sent to the tool is cut. */
export const TURN_PLAN_MAX_STEPS = 12;
/** A step's words in Cadrega's own list, at most (code points): a step is a short phrase. */
export const TURN_PLAN_STEP_CHARS = 200;
/** Durable conversation work bounds (`Conversation.work`, `set_goals`). */
export const WORK_MAX_MILESTONES = 20;
export const WORK_GOAL_CHARS = 400;
export const WORK_MILESTONE_CHARS = 200;
export const WORK_NOTE_CHARS = 240;
export const WORK_MAX_DECISIONS = 12;
export const WORK_DECISION_CHARS = 200;
/**
 * The record's bounds, for any list it is derived from (the journal keeps the list whole): this
 * many steps, kept around where the list stands (`turnPlanWindow`), and this many characters a step.
 */
export const TURN_RECORD_MAX_STEPS = 100;
export const TURN_RECORD_STEP_CHARS = 300;

/**
 * The providers whose sessions are offered Cadrega's own `update_plan` tool: one place, to widen.
 * Claude, whose calls the core can tell apart (its PreToolUse hook names a sub-agent; its MCP calls
 * name their tool use), and the diagnostic provider. The others show their own list (docs/piano-di-turno.md).
 * All providers may be offered `set_goals` on the same `cadrega_turn` server.
 */
export const TURN_PROVIDERS = ["claude", "demo"] as const satisfies readonly Provider[];
export type TurnProvider = (typeof TURN_PROVIDERS)[number];
export const turnProvider = (provider: Provider): provider is TurnProvider => (TURN_PROVIDERS as readonly Provider[]).includes(provider);
/** The raw call of our tool as each provider that has it reports it: server and tool, exactly. */
const TURN_RAW_CALL: Record<TurnProvider, { server: string; tool: string }> = {
  claude: { server: TURN_SERVER, tool: `mcp__${TURN_SERVER}__${TURN_PLAN_TOOL}` },
  demo: { server: TURN_SERVER, tool: TURN_PLAN_TOOL },
};
/** What a sub-agent's call of the tool is told (Claude's PreToolUse hook denies it before it runs). */
export const TURN_SUBAGENT = "This list belongs to the chat's main agent, not to a sub-agent: go on with your own task, and report to the agent that started you.";

/**
 * The raw call of Cadrega's own plan tool, by its exact name for the provider that has it. It is
 * never drawn as a tool row: the plan it keeps is. Nothing else is ever kept out of the transcript.
 */
export function isTurnPlanTool(activity: Pick<Activity, "tool" | "server"> | undefined, provider: Provider) {
  if (!activity || !turnProvider(provider)) return false;
  const raw = TURN_RAW_CALL[provider];
  return activity.server === raw.server && activity.tool === raw.tool;
}

/**
 * The raw call of Cadrega's durable goals tool (`set_goals`), offered to all providers on `cadrega_turn`.
 */
export function isTurnGoalsTool(activity: Pick<Activity, "tool" | "server"> | undefined, provider: Provider) {
  return matchesTurnTool(activity, provider, TURN_GOALS_TOOL);
}

export function isTurnQuestionTool(activity: Pick<Activity, "tool" | "server"> | undefined, provider: Provider) {
  return matchesTurnTool(activity, provider, TURN_QUESTION_TOOL);
}

function matchesTurnTool(activity: Pick<Activity, "tool" | "server"> | undefined, provider: Provider, name: string) {
  if (!activity) return false;
  // Antigravity and OpenCode name an MCP tool `<server>_<tool>`.
  if (
    (provider === "antigravity" || provider === "opencode") &&
    (!activity.server || activity.server === TURN_SERVER) &&
    activity.tool === `${TURN_SERVER}_${name}`
  ) {
    return true;
  }
  // Mistral Vibe names an MCP tool `mcp_<server>.<tool>` (its `_meta.tool_name`).
  if (
    provider === "mistral" &&
    (!activity.server || activity.server === TURN_SERVER) &&
    activity.tool === `mcp_${TURN_SERVER}.${name}`
  ) {
    return true;
  }
  if (activity.server !== TURN_SERVER) return false;
  if (provider === "claude") return activity.tool === `mcp__${TURN_SERVER}__${name}`;
  return (
    activity.tool === name ||
    activity.tool === `${TURN_SERVER}__${name}` ||
    activity.tool === `mcp__${TURN_SERVER}__${name}`
  );
}

/** Provider wording varies (Codex's inProgress, Claude's in_progress, «done»): three states here. */
export function turnPlanStatus(status: unknown): TurnPlanStatus {
  const s = typeof status === "string" ? status.toLowerCase() : "";
  if (/^(done|completed?|complete)$/.test(s)) return "completed";
  if (/^(in_progress|inprogress|in-progress|running|active)$/.test(s)) return "in_progress";
  return "pending";
}

export type TurnPlanStatus = "pending" | "in_progress" | "completed";
export interface TurnPlanStep {
  content: string;
  status: TurnPlanStatus;
}
export interface TurnPlan {
  /** The run the list belongs to: a new run of the chat starts with none. */
  runId: string;
  turnId: string;
  /** Whose item it was read from: Cadrega's tool, or the provider's own plan. */
  source: "cadrega" | "provider";
  /** At most `TURN_RECORD_MAX_STEPS`, around where the list stands; `offset` and `total` when cut. */
  steps: TurnPlanStep[];
  /** Steps of the list before `steps[0]`, when the list was longer than the record keeps. */
  offset?: number;
  /** The list's whole length, when the list was longer than the record keeps. */
  total?: number;
  /** Set when the run ended, and how; absent while it is open. `"waiting"` when waiting for Orchestra work. */
  ended?: "completed" | "failed" | "interrupted" | "waiting";
  updatedAt: number;
}

export type WorkMilestoneStatus = "pending" | "in_progress" | "completed" | "blocked";
export type WorkLink =
  | { kind: "chat"; key: string; conversationId?: string }
  | { kind: "score"; score: string; task?: string };
export interface WorkMilestone {
  id: string;
  title: string;
  status: WorkMilestoneStatus;
  note?: string;
  link?: WorkLink;
}
/**
 * Durable multi-turn objectives for a chat (`set_goals` on `cadrega_turn`): survives turns,
 * Orchestra delegation, and provider/account switches. Read-only for leaf Orchestra children.
 */
export interface ConversationWork {
  goal: string;
  milestones: WorkMilestone[];
  decisions?: string[];
  rev: number;
  updatedAt: number;
}

const clip = (text: string, chars: number) => {
  const all = Array.from(text.replace(/\s+/g, " ").trim());
  return all.length > chars ? `${all.slice(0, chars - 1).join("")}…` : all.join("");
};

/**
 * The steps of a plan item's JSON part, as the timeline's checklist reads them (`planOf`): an
 * array, or an object with `steps` or `plan`; a step's words in `content` or `step`. EVERY step is
 * kept, in order (where the list stands never moves), its words cut to `TURN_RECORD_STEP_CHARS`
 * for the record. Undefined when the text is no list (a partial JSON while streaming).
 */
export function turnPlanSteps(text: string): TurnPlanStep[] | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const list = Array.isArray(value) ? value : (value as { steps?: unknown; plan?: unknown } | null)?.steps ?? (value as { plan?: unknown } | null)?.plan;
  if (!Array.isArray(list)) return undefined;
  return list.map((raw) => {
    const step = (raw && typeof raw === "object" ? raw : {}) as { content?: unknown; step?: unknown; status?: unknown };
    const words = typeof step.content === "string" ? step.content : typeof step.step === "string" ? step.step : "";
    return { content: clip(words, TURN_RECORD_STEP_CHARS), status: turnPlanStatus(step.status) };
  });
}

/** Where a list stands, 0-based: the first step in progress, else the first still to do, else the last. */
const standing = (steps: readonly TurnPlanStep[]) => {
  const working = steps.findIndex((s) => s.status === "in_progress");
  const next = steps.findIndex((s) => s.status !== "completed");
  return working >= 0 ? working : next >= 0 ? next : steps.length - 1;
};

/** A list as the record keeps it: at most `TURN_RECORD_MAX_STEPS` steps, always the ones around where it stands. */
export function turnPlanWindow(steps: TurnPlanStep[]): Pick<TurnPlan, "steps" | "offset" | "total"> {
  if (steps.length <= TURN_RECORD_MAX_STEPS) return { steps };
  const at = standing(steps);
  const offset = Math.max(0, Math.min(at - Math.floor(TURN_RECORD_MAX_STEPS / 2), steps.length - TURN_RECORD_MAX_STEPS));
  return { steps: steps.slice(offset, offset + TURN_RECORD_MAX_STEPS), offset, total: steps.length };
}

/**
 * Where a list stands, 1-based over the whole list: the first step in progress, else the first
 * still to do, else the last. «2 di 5» while it runs, «fermo a 3 di 5» after a stop or a failure.
 */
export function turnPlanPosition(plan: Pick<TurnPlan, "steps" | "offset" | "total">) {
  const offset = plan.offset ?? 0;
  const total = plan.total ?? plan.steps.length;
  const at = offset + standing(plan.steps) + 1;
  return { at, total, done: offset + plan.steps.length === total && plan.steps.every((s) => s.status === "completed") };
}
