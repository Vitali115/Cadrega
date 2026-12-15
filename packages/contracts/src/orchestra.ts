import { z } from "zod";
import { providerInstanceSchema, type ProviderAccount } from "./accounts";
import type { RemoteRef } from "./plan-job";
import type { TurnFailure } from "./failure";
import type { ChildStopSubject } from "./continuity";

/**
 * Orchestra: an agent starts whole chats of its own, on any provider, and is
 * told how they end (docs/orchestra.md). A started chat is a conversation like
 * any other; this is what ties it to the chat whose agent started it.
 */

/**
 * How a started chat begins: with its prompt alone, with its starter's chat
 * attached to read through the history CLI, or as a native fork of its starter.
 */
export type OrchestraContext = "prompt" | "history" | "fork";

/** How a started chat's turn ended, kept until its starter has read it. */
export interface OrchestraReport {
  /** Stable identifier for this report instance, so acknowledgements match the exact report read. */
  id?: string;
  turnId: string;
  runId: string;
  status: "completed" | "failed" | "interrupted";
  startedAt: number;
  at: number;
  /**
   * Why an interrupted turn stopped, when Cadrega knows: the person, its
   * starter's agent, a restart, or its score (a task failed under on_failure "stop").
   * "fork": it is a copy a fork brought along of a chat that was at work at the
   * cut, which came up to its last ended turn and stopped there.
   * "lost": nobody stopped it; its session's own turn found the session gone,
   * and the work it had left in the background went with it.
   */
  reason?: "person" | "starter" | "restart" | "score" | "time" | "fork" | "lost";
  /** How long it waited for a place before this turn began, or before it was stopped. */
  queued?: number;
  /** Stopped while it still waited for a place: it never worked, and has nothing to say. */
  unstarted?: boolean;
  /** Released from a held turn whose wake was blocked (paused, failed, wakes exhausted): the answer is provisional, not a synthesis of its children. */
  partial?: boolean;
  /** The starter's agent has it: from a wait, a read, or the message that woke it. */
  read?: boolean;
  /**
   * Why a failed turn failed, as its turn keeps it (docs/limits.md): the class
   * (a usage limit, the account, the connection…) and, for a limit, when it
   * resets. Nothing moves a failed chat to another account or model by itself:
   * its starter, or the person, chooses to go on there, elsewhere, or in a fork.
   */
  failure?: TurnFailure;
  /**
   * Its native session could not be resumed (the resume's answer was larger than Cadrega reads,
   * docs/limits.md › «Frame dei provider»), and the turn went on in a fresh session of the same
   * provider, which reads the chat's earlier turns from Cadrega's history: not a failure, but
   * its starter is told, since the chat's agent no longer remembers them natively, and whether
   * it can read them (History off: it cannot).
   */
  freshSession?: {
    provider: string;
    bytes: number;
    limit: number;
    /** The fresh session can read the chat's earlier turns (Cadrega History on); absent on none written before. */
    history?: boolean;
  };
}

/** On a conversation an agent started: who started it, for what, and where it stands. */
export interface OrchestraLink {
  /** The chat whose agent started this one. */
  parent: string;
  /** The first chat of the tree, the one a person started: limits are counted there. */
  root: string;
  /** 1 for a chat started from a person's chat. */
  depth: number;
  /** The starter's own name for this work: starting it again with the same key finds this chat. */
  key: string;
  /** What it is there for, in a word or two: "review", "tests". */
  role?: string;
  context: OrchestraContext;
  /** Absent on older links, equivalent to "off". */
  handoff?: "off" | "prefer" | "required";
  /** Masked synthesis of the current result. */
  handoffSummary?: string;
  /** The row of the starter's chat that stands for its current turn. */
  row?: string;
  /**
   * No place was free: the words it starts with when one is, and since when
   * they wait. `order`, when earlier than `at`, is its place in the queue: a
   * score's task was asked for when the score was declared, not when what it
   * needed completed, so it goes before chats asked for after the score.
   */
  pending?: {
    text: string;
    at: number;
    attach?: boolean;
    order?: number;
    /**
     * A turn a restart cut while the work was past the person's budget: it goes
     * on (these words are a resume's) when the person allows more, as that same
     * turn, and a stop ends it as stopped, not as a chat that never worked.
     */
    resume?: { runId: string; turnId: string; startedAt: number; by: "starter" | "person" | "session" };
  };
  /** The turn it is in. Found still set after a restart, the turn was cut there. */
  live?: {
    /** Its admission order, kept if this turn needs to be queued again after restart. */
    order?: number;
    runId: string;
    turnId: string;
    startedAt: number;
    by: "starter" | "person" | "session";
    /** How long it waited for a place before this turn began. */
    queued?: number;
  };
  report?: OrchestraReport;
  /**
   * A turn it was given after `report` was stopped while it still waited for
   * a place: that turn never began, and `report` still says how the last one ended.
   */
  dropped?: { at: number; queued: number; reason: OrchestraReport["reason"] };
  /**
   * Its turn ended while chats it started still worked: it has not finished
   * until they have. Then it is woken with their answers, or this becomes its report.
   */
  held?: OrchestraReport;
  /**
   * Its report is not worth a message of its own: the person drove that turn,
   * or stopped it. It travels with the next thing its starter is told.
   */
  quiet?: boolean;
  /** Turns it was given so far. */
  turns?: number;
  /** A row of the sidebar too, not only under its starter. */
  shown?: boolean;
  /** When it went on by itself after a restart: a few times, never forever. */
  resumed?: number[];
  /** The score that started it and its task there. */
  score?: { id: string; task: string };
  /**
   * What its starter set for its branch (itself and everything under it) when it
   * started it. `chats`: chats set aside for it to start under it, whatever the
   * branches beside it take. `atOnce`: the most of its branch at work at once.
   * Without them a branch has an equal share of what its starter may still
   * start, and the branches take turns for the places.
   */
  grant?: { chats?: number; atOnce?: number };
  /** What it told its starter while it worked (orchestra_note), the newest last, a few dozen at most. */
  notes?: OrchestraNote[];
  /** The most a turn of it may last, in minutes, set by its starter: past it the turn is stopped ("time"). */
  minutes?: number;
  /** Absolute deadline of this logical turn, preserved through a hold or resume. */
  turnLimit?: { origin: number; deadlineAt: number; revision: number };
  /** Minimum minutes for one queued turn, consumed at first admission. */
  nextMinutes?: number;
  /** Its starter was told it has shown no step for a while: when, and for the turn that began then. */
  stalled?: { at: number; turnId: string };
  /**
   * Its turn among the queued chats of its branch: 1 goes before the others,
   * -1 after them; none is 0. The branches still take turns for the places:
   * this orders what waits where the branches' claims are equal.
   */
  priority?: number;
  /**
   * Dollars its starter set for its branch (itself and what it starts): past
   * them its starter is told, and decides; nothing is stopped by itself.
   */
  budget?: number;
  /** Its starter was told its branch is past its budget: when, and what it had spent then. */
  overBudget?: { at: number; spent: number };
  /**
   * It is the copy a fork of its starter brought along of that chat: it has that
   * chat's history up to the fork, and what that chat used is not its own.
   */
  copyOf?: string;
  /**
   * On a copy of a chat that had not started by the cut: the task its original
   * was given. Its first turn in the fork begins with it, when its starter
   * sends it something; nothing starts it by itself.
   */
  task?: string;
}

/**
 * What chats have used: tokens, and dollars where their models' prices are
 * known (`unpriced`: tokens of models without a known price, left out of
 * `cost`). From the app's usage records (contracts/usage.ts), never estimated.
 */
export interface OrchestraSpent {
  tokens: number;
  cost: number;
  unpriced?: number;
}

/**
 * On a fork of a chat whose tree had started chats by the cut: what came of
 * them (docs/orchestra.md, «Fork di una chat che ne ha avviate»). "copy": copies
 * came along under the fork, each with `orchestra.copyOf`; "leave": they stayed
 * with the original, and the fork's rows only remember them
 * (`ChatPresence.elsewhere`). The forks Orchestra makes itself always leave.
 */
export interface OrchestraForked {
  mode: "copy" | "leave";
  /**
   * The chats the forked chat itself had started by the cut, the oldest first:
   * the original's id, key and title, its copy when one came along, and its
   * state (the copy's, for one that came along; the original's at the cut, for
   * one that stayed). `error`: its copy could not be made, and why.
   */
  chats: Array<{
    id: string;
    key: string;
    title: string;
    copy?: string;
    state?: ChatPresence["state"];
    error?: string;
  }>;
  /** The fork's agent has been told, with the first message it got. */
  told?: boolean;
}

/** A chat of a tree that asks the person something: a question, or a permission. */
export interface OrchestraAsk {
  /** The chat that asks. */
  chat: string;
  at: number;
  kind: "question" | "permission";
  /** The approval that carries it (`Approval.id`), for the places that answer it. */
  approval?: string;
  /** Its first question, in a line; for a permission, what it asks leave for. */
  question?: string;
  /** Its starter's agent was asked first and may still answer (`answers: "starter"`). */
  offered?: boolean;
}

/** Why unread answers from a chat's started chats are waiting instead of being auto-delivered. */
export type OrchestraHeldReason =
  | "paused"
  | "failed"
  | "quota"
  | "wakes"
  | "quiet"
  | "manual"
  | "budget"
  | "retry_failed";

/**
 * Unread answers from a chat's started chats that are not being auto-delivered right now.
 * Derived live when the conversation record is published (never stored).
 */
export interface OrchestraHeld {
  count: number;
  since: number;
  reason: OrchestraHeldReason;
  retryAt?: number;
}

/**
 * Where a tree stands against the person's limits, for the starter's summaries
 * and for the person, who may allow it more (`orchestra.more`).
 */
export interface OrchestraTreeState {
  /**
   * Chats started in the tree so far, the most it may hold, and how many of those the person allowed past the setting.
   * Here and in `atOnce` and `depth`, a `limit` of 0 is no limit at all (`isUnlimitedLimit`): the
   * person unlocked it («Senza limiti»), as a budget of 0 is no budget. Never a ceiling of zero.
   */
  chats: { used: number; limit: number; more: number };
  atOnce: { working: number; queued: number; limit: number };
  /** How deep it goes now, and how deep it may. */
  depth: { used: number; limit: number };
  /** A start was refused because the tree is full, and nothing was allowed since: when. */
  full?: { at: number };
  /**
   * The work as a whole: when its first chat was started, how many chats it has
   * in all and how many have not settled, and when the last one settled once
   * all have (absent while any is at work, queued or waiting).
   */
  work?: { startedAt: number; chats: number; atWork: number; endedAt?: number };
  /** What the chats started in the tree have used so far. */
  spent?: OrchestraSpent;
  /**
   * The dollars the tree's started chats may use (the tree's own budget or
   * the setting's, and what the person allowed past it), when there is a
   * budget; `reached` once they have used them: no chat starts and no turn
   * opens until the person allows more. `own`: the tree has a budget of its own.
   * A tree whose own is 0 (no budget for this work) reads `{ limit: 0, more: 0,
   * own: true }`; absent, it follows the setting, which has none.
   */
  budget?: { limit: number; more: number; own?: boolean; reached?: { at: number } };
  /** The chats of the tree that ask the person something now. */
  asks?: OrchestraAsk[];
}

/**
 * A score: work an agent declares whole, as tasks and what each needs first.
 * The core carries it out: a task starts when what it needs has completed, as
 * a started chat that is given their answers, and the agent that wrote the
 * score is told when all of it has ended (docs/orchestra.md).
 */
export interface ScoreTask {
  id: string;
  title: string;
  prompt: string;
  /** Tasks of the same score that must complete before this one starts. */
  needs: string[];
  provider?: string;
  model?: string;
  effort?: string;
  account?: string;
  role?: string;
  context?: OrchestraContext;
  workspace?: "same" | "worktree";
  handoff?: OrchestraLink["handoff"];
  /** Remote placement and binding stay in the mixed plan, outside Conversation.scores. */
  computer?: string;
  project?: string;
  remote?: RemoteRef;
  /** What its chat's branch is given when it starts, as `OrchestraLink.grant`. */
  grant?: { chats?: number; atOnce?: number };
  /** The most a turn of its chat may last, in minutes, as `OrchestraLink.minutes`. */
  minutes?: number;
  /** One-off minimum carried to the link when the task starts. */
  nextMinutes?: number;
  /** Its chat's turn in the queue and its branch's dollars, as `OrchestraLink.priority` and `.budget`. */
  priority?: number;
  budget?: number;
  /** blocked: it waits for what it needs. started: a chat or remote job carries it out. skipped: something it needed did not complete, or the score was stopped. */
  state: "blocked" | "started" | "skipped";
  /** The local chat that carries it out, mutually exclusive with remote. */
  chat?: string;
  /** Why it could not start, when starting it failed. */
  error?: string;
  /**
   * Skipped only because this task it needs did not complete. If that task's
   * chat is given more work and completes, this one starts after all; a stop
   * of the score, or on_failure "stop", takes the field away (it never starts).
   */
  skippedFor?: string;
}
export interface OrchestraScore {
  /** The agent's own name for it: declaring it again adds to it instead of starting a second one. */
  id: string;
  title: string;
  tasks: ScoreTask[];
  /** A task failed: only what needed it is skipped, or everything else stops. */
  onFailure: "continue" | "stop";
  /** Its writer is told once, when the whole score has ended, or as each task ends. */
  tell: "end" | "each";
  createdAt: number;
  /** The score's place among requests. Older records use createdAt. */
  order?: number;
  endedAt?: number;
  /**
   * How far it has got, in `orchestra.chats`' answer only (never stored), so
   * that the places that show «2 di 5» count alike instead of each by itself:
   * `completed`, its tasks whose chat completed and has settled; `ended`, its
   * tasks whose chat has settled whatever the outcome (completed, failed,
   * stopped), or that is no longer the score's (detached, gone). A task never
   * started (blocked, skipped) is in neither; both are of `tasks.length`.
   */
  progress?: { completed: number; ended: number };
}
export const MAX_SCORE_TASKS = 24;
export const MAX_SCORES = 8;

/** On a row of the starter's chat: the chat it stands for, and what runs it. */
export interface StartedChat {
  id: string;
  key: string;
  model?: string;
  effort?: string;
  role?: string;
  /** Its depth in the tree: 1 under a person's chat. */
  depth?: number;
  /**
   * It is the person's own chat now: detached from its starter, or started for
   * the person in the first place. The row still opens it; nothing more is
   * awaited from it.
   */
  detached?: boolean;
}

/**
 * On a chat that another chat's agent started and that is tied to it no longer:
 * where it came from. It is a chat like any other now, a row of the sidebar,
 * and its turns are told to nobody.
 */
export interface OrchestraOrigin {
  parent: string;
  key: string;
  at: number;
  /** It was started for the person, never orchestrated. */
  born?: boolean;
  /** Its starter's agent has been told it is gone. */
  told?: boolean;
}

/**
 * What a started chat is doing now, for its starter's summaries. Never stored:
 * the core composes it when it tells the summaries, a few times a second at most.
 */
export interface ChatPresence extends StartedChat {
  /** Absent only when the chat itself is gone. */
  title?: string;
  provider?: string;
  /** "waiting": its own turn ended, the chats it started still work. "detached": the person's own chat now. */
  state?:
    | "queued"
    | "running"
    | "waiting"
    | "approval"
    | "completed"
    | "failed"
    | "interrupted"
    | "idle"
    | "detached";
  /** The last thing its agent did, in a few words. */
  doing?: string;
  /** Its own agents: how many still run, and how many it has had in all. */
  agents?: number;
  agentsTotal?: number;
  /** The commands and watchers it left in the background, apart from its agents: still running, and in all. */
  jobs?: number;
  jobsTotal?: number;
  /** Its agent has answered and only waits for what it left running: its turn, and its report, stay open until then. */
  lingers?: boolean;
  chats?: number;
  /** How many of the chats it started, at any depth, have not ended: at work, queued, or waiting for their own. */
  chatsAtWork?: number;
  /**
   * It and everything under it has ended: its turn, its own agents and jobs, the
   * chats it started (each settled too). Only then is it one of the finished;
   * until then it is at work, or waits for what it left running (`lingers`,
   * state "waiting"). The three places that list chats file it by this, so
   * that «finite» means the same in each (the owner, 15 November 2026: «vanno a
   * finire in terminati quando finiscono proprio tutti»).
   */
  settled?: boolean;
  /** Its own agents and jobs that ended badly (failed or stopped), when the core knows. */
  agentsFailed?: number;
  jobsFailed?: number;
  /**
   * Its own agents and background jobs that run now, the oldest first, so that
   * its starter's places can draw each with its OWN mark, as its own chat does
   * (an agent's mark is drawn from its execution's id), and not a sign with a
   * number (the owner, 15 November 2026: «invece dell'icona dell'agente
   * generico, proprio quelli dei subagenti che sto usando, così se sono animati
   * li vedo, e idem dei terminali»). `agents` and `jobs` still say how many.
   */
  running?: Array<{ id: string; kind: "agent" | "background-command" | "background-task"; name?: string }>;
  /**
   * Delivery 1: what a press of «stop» on this row names (`orchestra.stop`'s `subject`): its parent
   * and the state it is in, its run at work, its wait for a place or its hold on its own chats
   * (continuity.ts `childStopSubjectOf`). Absent when nothing of it is at work.
   */
  stop?: ChildStopSubject;
  /** It waits for an answer or a permission. */
  asks?: boolean;
  /** What it asks, when it is a question: its first, in a line. */
  question?: string;
  /** Its files changed since it began, when the workspace says. */
  files?: { changed: number; additions: number; deletions: number };
  shown?: boolean;
  /** Its starter's agent has not read how its last turn ended. */
  unread?: boolean;
  /** The score it is a task of. */
  score?: { id: string; task: string };
  /** The account it runs on, by name, when its provider has more than one the person lets Orchestra use. */
  account?: string;
  /** Notes it sent its starter that its starter's agent has not read yet. */
  notes?: number;
  /** It has shown no step for a while (the settings' `stallMinutes`): since when. */
  stalled?: number;
  /** What its own turns have used so far, when the app's usage records say. */
  spent?: OrchestraSpent;
  /** What its branch has used: itself and everything it started. Absent when that is `spent`. */
  branch?: OrchestraSpent;
  /** The dollars its starter set for its branch, and whether the branch is past them. */
  budget?: number;
  overBudget?: boolean;
  /** Its turn in the queue, when not the usual one: 1 before the others, -1 after. */
  priority?: number;
  /** Why its last turn failed, when it did (`OrchestraReport.failure`). */
  failure?: TurnFailure;
  /**
   * A fork's memory of a chat that stayed with the original: that chat's id.
   * The row shows it as it was at the fork and opens it there; it is not one
   * of this chat's, and none of its tools reach it.
   */
  elsewhere?: string;
}

/**
 * What a started chat tells its starter while it works, without ending its turn
 * (orchestra_note): a finding, a blocker, where it has got to. `urgent` ones
 * wake the starter; the others travel with the next thing it is told, and show
 * in its list.
 */
export interface OrchestraNote {
  id: string;
  at: number;
  text: string;
  urgent?: boolean;
  /** Its starter's agent has it. */
  read?: boolean;
}

export const ORCHESTRA_DEFAULTS = {
  parallel: 4,
  depth: 2,
  total: 24,
  wakes: 24,
  answersPerTurn: 3,
} as const;

/**
 * The sizes a tree may be given (Settings › Orchestra), named as a game names
 * its graphics: how many chats work at once, how deep the tree goes, how many
 * chats it may hold before the person is asked, how often results wake a chat
 * by themselves. "recommended" is what the app starts with; "custom" is any
 * other numbers, up to the schema's bounds. "unlimited" («Senza limiti») is the
 * fifth: none of the four holds, each written as 0 (`ORCHESTRA_UNLIMITED`), the
 * way `budget` and `stallMinutes` write "none".
 */
export const ORCHESTRA_UNLIMITED = 0;
export const ORCHESTRA_SIZES = {
  light: { parallel: 2, depth: 1, total: 8, wakes: 12 },
  recommended: {
    parallel: ORCHESTRA_DEFAULTS.parallel,
    depth: ORCHESTRA_DEFAULTS.depth,
    total: ORCHESTRA_DEFAULTS.total,
    wakes: ORCHESTRA_DEFAULTS.wakes,
  },
  large: { parallel: 8, depth: 3, total: 64, wakes: 48 },
  max: { parallel: 16, depth: 4, total: 200, wakes: 100 },
  unlimited: {
    parallel: ORCHESTRA_UNLIMITED,
    depth: ORCHESTRA_UNLIMITED,
    total: ORCHESTRA_UNLIMITED,
    wakes: ORCHESTRA_UNLIMITED,
  },
} as const;
export type OrchestraSize = keyof typeof ORCHESTRA_SIZES;
/** The four numbers a size is made of. */
export type OrchestraLimits = Pick<OrchestraSettings, "parallel" | "depth" | "total" | "wakes">;
const LIMIT_KEYS = ["parallel", "depth", "total", "wakes"] as const;
/** The size these numbers are, or "custom". */
export function orchestraSizeOf(
  limits: OrchestraLimits,
): OrchestraSize | "custom" {
  const found = (Object.keys(ORCHESTRA_SIZES) as OrchestraSize[]).find(
    (id) => {
      const size = ORCHESTRA_SIZES[id];
      return (
        size.parallel === limits.parallel &&
        size.depth === limits.depth &&
        size.total === limits.total &&
        size.wakes === limits.wakes
      );
    },
  );
  return found ?? "custom";
}

/** One of the four numbers says "no limit": the person unlocked it. Never a ceiling of zero. */
export function isUnlimitedLimit(limit: number): boolean {
  return limit === ORCHESTRA_UNLIMITED;
}
/** All four are unlocked: the size «Senza limiti». */
export function isUnlimitedOrchestra(limits: OrchestraLimits): boolean {
  return LIMIT_KEYS.every((key) => isUnlimitedLimit(limits[key]));
}
/**
 * A limit as the ceiling to compare a count with: itself, or `Infinity` when it
 * is unlocked, so `count >= ceiling` is never true and `count < ceiling` always.
 * For comparing only: `Infinity` is not written to a file or sent on a wire
 * (JSON has no word for it), where an unlocked limit stays 0.
 */
export function orchestraCeiling(limit: number): number {
  return isUnlimitedLimit(limit) ? Infinity : limit;
}
/**
 * These numbers with every unlocked one given Max's: what the hand-set sliders
 * start from when one of them is moved on «Senza limiti» (they begin at 1, and
 * a slider left at "none" beside one set by hand would be a size nobody chose).
 */
export function finiteOrchestraLimits(limits: OrchestraLimits): OrchestraLimits {
  const next = { parallel: limits.parallel, depth: limits.depth, total: limits.total, wakes: limits.wakes };
  for (const key of LIMIT_KEYS) if (isUnlimitedLimit(next[key])) next[key] = ORCHESTRA_SIZES.max[key];
  return next;
}

/** What the person lets agents do with chats of their own (Settings › Orchestra). */
export const orchestraSettingsSchema = z.object({
  /** Agents may start chats. Off: the tools are not given to any session. */
  enabled: z.boolean().default(false),
  /**
   * The tree's size as the person chose it: one of `ORCHESTRA_SIZES`, or
   * "custom" once a number was set by hand. The four numbers below are what
   * holds; this only says which card is lit.
   */
  size: z
    .enum(["light", "recommended", "large", "max", "unlimited", "custom"])
    .default("recommended"),
  /**
   * Started chats working at once under one first chat; the others wait for a place.
   * 0 (here and in the three numbers below): no limit, the person unlocked it.
   */
  parallel: z
    .number()
    .int()
    .min(0)
    .max(32)
    .default(ORCHESTRA_DEFAULTS.parallel),
  /** How deep a tree goes: 1 lets only a person's chat start chats; 0, as deep as its chats take it. */
  depth: z.number().int().min(0).max(6).default(ORCHESTRA_DEFAULTS.depth),
  /** Chats one tree may hold in all before a person has to step in; 0, they are never asked for this. */
  total: z.number().int().min(0).max(500).default(ORCHESTRA_DEFAULTS.total),
  /** Times results wake a chat by themselves before the person writes there again; 0, as often as they come. */
  wakes: z.number().int().min(0).max(200).default(ORCHESTRA_DEFAULTS.wakes),
  /** The providers a chat may be started on; empty means every one that is signed in. */
  providers: z.array(z.string().max(40)).max(12).default([]),
  /** Started chats are rows of the sidebar from the start, instead of living under their starter. */
  shown: z.boolean().default(false),
  /** After a restart, started chats that were working go on by themselves. */
  resume: z.boolean().default(true),
  /**
   * Who answers a started chat's question: the person, or its starter's agent
   * when it can. Permissions are never the agent's to give.
   */
  answers: z.enum(["person", "starter"]).default("person"),
  /** Questions of one turn of a started chat its starter's agent may answer; the next ones are the person's. */
  answersPerTurn: z
    .number()
    .int()
    .min(1)
    .max(20)
    .default(ORCHESTRA_DEFAULTS.answersPerTurn),
  /**
   * Which account runs a started chat when its starter names none: the one that
   * has fewest of the tree's chats ("spread", so they do not all draw on one
   * subscription), or its starter's own when they are of the same provider
   * ("starter").
   */
  accounts: z.enum(["spread", "starter"]).default("spread"),
  /**
   * Accounts the person turned on or off for started chats, by id. One not
   * named here may be used unless it is an API key, which is billed per use:
   * those run started chats only when turned on here (`orchestraAllowsAccount`).
   */
  accountsAllowed: z.record(providerInstanceSchema, z.boolean()).default({}),
  /** Minutes without a step after which a started chat's starter is told it may be stuck; 0 never. */
  stallMinutes: z.number().int().min(0).max(240).default(10),
  /**
   * Dollars the chats started in one tree may use before the person is asked;
   * 0 for no budget. Counted from the app's usage records, where the models'
   * prices are known.
   */
  budget: z.number().min(0).max(100000).default(0),
  /**
   * What a fork of a chat does with the chats it started: copies of them come
   * along under the fork ("copy"), or they stay with the original and the
   * fork's rows only point at them ("leave"). The fork menu can say otherwise
   * for one fork.
   */
  forkChats: z.enum(["copy", "leave"]).default("copy"),
  /**
   * When a started chat finishes, whether its answer wakes its starter right away ("auto")
   * or waits visibly until the person writes or clicks «Consegna ora» ("person").
   */
  deliver: z.enum(["auto", "person"]).default("auto"),
});
export type OrchestraSettings = z.infer<typeof orchestraSettingsSchema>;

/**
 * A change the person made to Orchestra's settings, and nothing else (Sol's second review, 18
 * November 2026). The page used to send the whole settings, so it had to know them all first,
 * and whatever it knew late or not at all (a first read slow or failed, another window's change)
 * was overwritten with what it had. A patch names only what was changed: plain fields as they
 * are now, one key of `accountsAllowed`, a provider's switch. The core applies it to what the
 * file holds (`applyOrchestraPatch`), one patch at a time for the file, and answers with the
 * whole settings and their revision. Each field keeps the settings' bounds; none has a default,
 * so a patch never carries a value nobody chose.
 */
const plainPatch = Object.fromEntries(
  Object.entries(orchestraSettingsSchema.shape)
    .filter(([key]) => key !== "providers" && key !== "accountsAllowed")
    .map(([key, field]) => [key, (field instanceof z.ZodDefault ? field.unwrap() : field).optional()]),
) as unknown as { [K in Exclude<keyof OrchestraSettings, "providers" | "accountsAllowed">]: z.ZodOptional<z.ZodType<OrchestraSettings[K]>> };
export const orchestraSettingsPatchSchema = z.object({
  ...plainPatch,
  /** Accounts turned on or off, by id: merged key by key into the saved map, the others kept. */
  accountsAllowed: z.record(providerInstanceSchema, z.boolean()).optional(),
  /**
   * Providers turned on or off, by id, applied to the saved list (empty means every provider).
   * `known` is every provider the page shows: once they are all on, the list is empty again, so
   * a provider signed in later is allowed too. The last one allowed is never turned off.
   */
  providers: z
    .object({
      set: z.record(z.string().max(40), z.boolean()),
      known: z.array(z.string().max(40)).max(12),
    })
    .optional(),
});
export type OrchestraSettingsPatch = z.infer<typeof orchestraSettingsPatchSchema>;

const NUMBERS = ["size", "parallel", "depth", "total", "wakes"] as const;

/** The settings with a patch applied: by the core on the file's content, by a page on what it shows. */
export function applyOrchestraPatch(settings: OrchestraSettings, patch: OrchestraSettingsPatch): OrchestraSettings {
  const { accountsAllowed, providers, ...plain } = patch;
  const next: OrchestraSettings = { ...settings };
  for (const [key, value] of Object.entries(plain)) if (value !== undefined) (next as Record<string, unknown>)[key] = value;
  if (accountsAllowed) next.accountsAllowed = { ...settings.accountsAllowed, ...accountsAllowed };
  if (providers) {
    const known = [...new Set([...providers.known, ...settings.providers])];
    const on = new Set(known.filter((p) => !settings.providers.length || settings.providers.includes(p)));
    for (const [id, allowed] of Object.entries(providers.set)) {
      if (allowed) on.add(id);
      else on.delete(id);
    }
    // None left would read as every provider: the last one stays.
    if (on.size) next.providers = known.every((p) => on.has(p)) ? [] : known.filter((p) => on.has(p));
  }
  // The size is the numbers' own: a tile's name, or "custom" once they are no tile's.
  if (NUMBERS.some((key) => plain[key] !== undefined)) next.size = orchestraSizeOf(next);
  return orchestraSettingsSchema.parse(next);
}

/** Two patches as one, the later winning field by field, account by account, provider by provider. */
export function mergeOrchestraPatches(a: OrchestraSettingsPatch | null, b: OrchestraSettingsPatch): OrchestraSettingsPatch {
  if (!a) return b;
  const merged: OrchestraSettingsPatch = { ...a, ...b };
  if (a.accountsAllowed || b.accountsAllowed) merged.accountsAllowed = { ...a.accountsAllowed, ...b.accountsAllowed };
  if (a.providers || b.providers)
    merged.providers = {
      set: { ...a.providers?.set, ...b.providers?.set },
      known: [...new Set([...(a.providers?.known ?? []), ...(b.providers?.known ?? [])])],
    };
  return merged;
}

/** An account that is an API key: what it runs is billed per use, not drawn from a subscription. */
export function isApiKeyAccount(
  account: Pick<ProviderAccount, "kind" | "authType">,
): boolean {
  return (
    account.kind === "apiKey" || /^api[_-]?key$/i.test(account.authType ?? "")
  );
}
/**
 * Whether started chats may run on an account: what the person said for it in
 * Settings › Orchestra, else yes for a subscription and no for an API key. One
 * the person disabled in Providers, or that is signed out, runs nothing anyway.
 */
export function orchestraAllowsAccount(
  settings: Pick<OrchestraSettings, "accountsAllowed">,
  account: Pick<ProviderAccount, "id" | "kind" | "authType">,
): boolean {
  return settings.accountsAllowed[account.id] ?? !isApiKeyAccount(account);
}

/** A started chat's permissions never exceed its starter's. */
const RANK = { ask: 0, acceptEdits: 1, auto: 2, fullAccess: 3 } as const;
export function ceilingMode<M extends keyof typeof RANK>(
  starter: keyof typeof RANK,
  offered: readonly M[],
): M | undefined {
  return [...offered]
    .filter((mode) => RANK[mode] <= RANK[starter])
    .sort((a, b) => RANK[b] - RANK[a])[0];
}

/** A key as an agent may write it: short, one line. */
export const orchestraKey = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\s][^\n\r]*$/, "one line");
