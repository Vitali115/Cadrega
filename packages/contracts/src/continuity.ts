import { z } from "zod";

/**
 * Wire 4, the continuity between two Computers (the stage 3 design, «Contratto 4»): what a window
 * says to a Computer's core so that a lost answer, a sleep or a second window never acts on the wrong
 * object, and what the core answers. The channel chooses the Computer; the gesture names the chat and
 * its object; the core checks, at the admission that takes effect, that the object belongs to that
 * chat NOW. A fence for correctness, not an authority: it names no pairing, keeps no receipt.
 *
 * - A recoverable creation: `conversation.create` with a `launchId`. The chat itself holds the id and
 *   the creation's immutable subject (`LaunchSubject`), made in the transaction that makes the chat;
 *   the same id with the same subject finds that chat and reconfigures nothing, with another subject
 *   it is a `conflict`.
 * - The Outbox's rows named with their chat (`queue.send`, `queue.edit`, `queue.remove`).
 * - «Letta»: two counters on the chat (`ReadState`), compared and moved by the core alone.
 * - Stop and an approval with their subject (`StopTarget`, `approval.resolve`'s chat and run).
 * - Pin and archive as absolute values, refused with a reason (sidebar-state.ts).
 */

/** What a recoverable creation was asked to be, kept on the chat it made and never changed. */
export interface LaunchSubject {
  /**
   * The folder as the request names it, in its normal form (an absolute path, resolved), never read
   * from the disk: a replay compares it with what is stored even when the folder was renamed since.
   * The folder is admitted (it exists, it is the Computer's) only when the chat is made. Null for a
   * chat without a project.
   */
  cwd: string | null;
  /** Omitted on ordinary launches, including every launch before managed worktrees. */
  worktree?: { baseBranch: string | null };
  /** Words naming a projectless folder or worktree branch; "" for none. */
  nameHint: string;
  title: string;
  provider: string;
  providerInstanceId: string | null;
  /** The model the launcher showed, as sent: the first create applies it, a replay compares it. */
  selection: { provider: string; providerInstanceId: string | null; model: string; effort: string; fast: boolean } | null;
  /** A local caller's initial permission levels, as sent (the embedded page never sends them). */
  permissions: unknown;
}

/**
 * The creation a chat came from: its id, unique among this Computer's chats, the id of the chat it
 * made (`chat`), and its subject. A launch belongs to its own chat: a record whose `launch.chat` is
 * not its own id (a copy: a fork of a build before wire 4, any copy that keeps the field) carries a
 * dead field that nothing reads (`launchOf`) and the journal's unique index does not bind.
 */
export interface ChatLaunch {
  id: string;
  chat: string;
  subject: LaunchSubject;
}

export { launchOf, readStateOf } from "./chat-record";

/** JSON with its object keys sorted: two subjects are the same when these are. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

export const sameLaunchSubject = (a: LaunchSubject, b: LaunchSubject) => canonicalJson(a) === canonicalJson(b);

/**
 * A chat's «letta» (wire 4): `outcome` counts its readable outcomes, `seen` is the outcome the person
 * was last shown; unread is `outcome > seen`. One increment in the transaction that makes ONE end
 * durable (a turn completed, failed, stopped, or closed as interrupted by the recovery) or a Bot's
 * message (by its identity). A Bot's chat counts its messages, and its turns' ends that are not a
 * success; a Bot's turn that completes counts nothing (its words were counted, or it said none).
 * No clock, no revision of the reading.
 */
export interface ReadState {
  outcome: number;
  seen: number;
}

/** A visit or «Segna come letta» up to the outcome the person was shown: `seen = max(seen, min(through, outcome))`. */
export const readThrough = (s: ReadState, through: number): ReadState => ({
  outcome: s.outcome,
  seen: Math.max(s.seen, Math.min(Math.max(0, Math.floor(through)), s.outcome)),
});

/** «Segna come non letta»: the last outcome is new again, `seen = max(0, outcome - 1)`. */
export const markedUnread = (s: ReadState): ReadState => ({ outcome: s.outcome, seen: Math.max(0, s.outcome - 1) });

/** `conversation.read`'s answer, once written: the pair as it now stands, for a repeated read too. */
export const readAnswerSchema = z.object({
  outcome: z.number().int().nonnegative(),
  seen: z.number().int().nonnegative(),
});
export type ReadAnswer = z.infer<typeof readAnswerSchema>;

/**
 * What a Stop names (`run.cancel`): the run shown, the admission of one Outbox row at the revision of
 * its «sending» transition (`QueuedMessage.sendingRevision`), or the work a turn left running in its
 * session (`Conversation.backgroundTurnId`). Resolved before any effect; never the chat as a whole.
 */
export const stopTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("run"), runId: z.string().min(1).max(128) }),
  z.object({ kind: z.literal("admission"), queueId: z.string().uuid(), sendingRevision: z.number().int().positive() }),
  z.object({ kind: z.literal("background"), turnId: z.string().min(1).max(128) }),
]);
export type StopTarget = z.infer<typeof stopTargetSchema>;

/**
 * `run.cancel`'s answer: «arresto richiesto» (`requested`), «già in arresto» (`already`), «quel lavoro
 * non è più in corso» (`gone`), or «l'arresto mirato non è disponibile» (`unavailable`: the session
 * holds work of more than one turn and stops only as a whole). `cancelled`: a stop was or is under way.
 */
export const STOP_OUTCOMES = ["requested", "already", "gone", "unavailable"] as const;
export const stopAnswerSchema = z.object({
  cancelled: z.boolean(),
  stop: z.enum(STOP_OUTCOMES),
});
export type StopAnswer = z.infer<typeof stopAnswerSchema>;

/**
 * Why the core refused a command of wire 4 that names its subject: HTTP 409 with
 * `{ error, conflict: { code, current? } }`, the shape of the documents' conflicts. Nothing changed.
 * `current` is the object as it now is (a row of the Outbox), and only when it is of the chat named.
 */
export const SUBJECT_REFUSALS = [
  /** The same `launchId` with another subject, or the same Outbox id with other content (or another chat's). */
  "conflict",
  /** The object named is not of the chat named, or there is none. */
  "wrong_chat",
  /** The approval is of another run of that chat. */
  "wrong_run",
  /** The row moved: its revision is another. */
  "revision",
  /**
   * The row's state does not allow it: sending, removed, sent, uncertain without `retryUncertain`.
   * Or a new launch on an archive that cannot bind it (its launch index could not be made at open).
   */
  "state",
  /** The approval was decided, is being decided, changed or expired. */
  "gone",
  /** An option, an answer or a skipped question the request does not have. */
  "option",
  /** A pin on an archived chat. */
  "pin_archived",
  /** The 500 pinned chats are there: one more is refused. */
  "pins_full",
  /** The 5,000 archived chats are there: one more is refused. */
  "archived_full",
  /** A save «Per dopo» of an archived chat. */
  "later_archived",
  /** The 500 chats saved «Per dopo» are there: one more is refused. */
  "later_full",
  /** A save «Per dopo» of a chat it never lists: a Bot, a group, a chat an agent started that is no row. */
  "later_unsaveable",
] as const;
export type SubjectRefusalCode = (typeof SUBJECT_REFUSALS)[number];
export const SUBJECT_REFUSAL_STATUS = 409;
export const subjectRefusalSchema = z.object({
  error: z.string(),
  conflict: z.object({ code: z.enum(SUBJECT_REFUSALS), current: z.unknown().optional() }),
});
export type SubjectRefusalBody = z.infer<typeof subjectRefusalSchema>;

/** A refusal thrown by the core: the server answers it as `subjectRefusalSchema` says. */
export class SubjectRefusal extends Error {
  constructor(
    readonly code: SubjectRefusalCode,
    message: string,
    readonly current?: unknown,
  ) {
    super(message);
    this.name = "SubjectRefusal";
  }
  body(): SubjectRefusalBody {
    return { error: this.message, conflict: { code: this.code, ...(this.current !== undefined ? { current: this.current } : {}) } };
  }
}

/**
 * Delivery 1, ONE job stopped from a window (the owner: «Posso fermare selettivamente uno solo dei
 * due lavori»). Each press names what was drawn, and the core checks it before any effect.
 *
 * A chat started by Orchestra (`orchestra.stop`'s `subject`): the parent its row was drawn under
 * and the state it was drawn in: its turn at work, by its run (`run`; a turn waiting for an
 * approval, or lingering on what it left running, is a turn at work); its wait for a place, since
 * when (`queued`); or its hold on its own chats, by the turn that ended (`held`). Published on its
 * row (`ChatPresence.stop`, `childStopSubjectOf`) and sent back as drawn.
 */
const SUBJECT_ID = z.string().min(1).max(128);
export const childStopSubjectSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("run"), parent: SUBJECT_ID, runId: SUBJECT_ID }),
  z.strictObject({ kind: z.literal("queued"), parent: SUBJECT_ID, since: z.number().finite() }),
  z.strictObject({ kind: z.literal("held"), parent: SUBJECT_ID, turnId: SUBJECT_ID }),
]);
export type ChildStopSubject = z.infer<typeof childStopSubjectSchema>;

/**
 * A started chat's stop subject now, from its `orchestra` link: its turn at work, else its wait for
 * a place, else its hold on its own chats; none when nothing of it is at work (it ended, it is idle,
 * it is the person's own chat now). The one derivation: the row's `stop` and the core's check.
 */
export function childStopSubjectOf(c: {
  orchestra?: { parent: string; live?: { runId: string }; pending?: { at: number }; held?: { turnId: string } };
}): ChildStopSubject | undefined {
  const link = c.orchestra;
  if (!link) return undefined;
  if (link.live) return { kind: "run", parent: link.parent, runId: link.live.runId };
  if (link.pending) return { kind: "queued", parent: link.parent, since: link.pending.at };
  if (link.held) return { kind: "held", parent: link.parent, turnId: link.held.turnId };
  return undefined;
}

/** Two subjects are the same press's when every field is. */
export const sameChildStopSubject = (a: ChildStopSubject, b: ChildStopSubject) =>
  a.kind === b.kind && a.parent === b.parent && canonicalJson(a) === canonicalJson(b);

/**
 * `orchestra.stop` with a subject: the chats stopped (that chat and what is under it), and the
 * outcome in `run.cancel`'s words: `requested` (stopped), `already` (a stop under way), `gone`
 * (nothing of it is at work now: nothing stopped). A chat that is no longer what was drawn is
 * refused (409 `state`), and one that is no chat of that Computer (409 `wrong_chat`).
 */
export const childStopAnswerSchema = z.object({
  stopped: z.array(z.string()),
  cancelled: z.boolean(),
  stop: z.enum(STOP_OUTCOMES),
});
export type ChildStopAnswer = z.infer<typeof childStopAnswerSchema>;

/**
 * A provider's subagent (`execution.stop`'s `subject`): an AGENT of that chat, at the activation
 * its row was drawn with (`ExecutionSummary.activations`, the last). Never a background command or
 * task, never a row that stands for a started chat.
 */
export const agentStopSubjectSchema = z.strictObject({ kind: z.literal("agent"), activationId: SUBJECT_ID });
export type AgentStopSubject = z.infer<typeof agentStopSubjectSchema>;

/**
 * `execution.stop` with a subject: `requested` (the provider took the stop of that subagent alone),
 * `already` (a stop of it was asked and it still runs), `gone` (it is not at work: nothing stopped),
 * `unavailable` (this provider cannot stop one subagent alone, or its stop failed: `reason`; the
 * run is never stopped instead). Refused (409): `wrong_chat` (no execution of that chat), `state`
 * (not an agent, a started chat's row, or another activation since).
 */
export const agentStopAnswerSchema = z.object({
  accepted: z.boolean(),
  reason: z.string().optional(),
  cancelled: z.boolean(),
  stop: z.enum(STOP_OUTCOMES),
});
export type AgentStopAnswer = z.infer<typeof agentStopAnswerSchema>;

/**
 * What the Stop of a chat's row or composer names, from the chat as the page holds it: the run shown,
 * else the residual work of a turn when the core published it as provably that turn's. Nothing
 * else: an admission without a row is never stopped by resemblance, and with nothing named the Stop
 * is not armed. A stop-gap for the pages that name only the chat (their owners pass the object
 * actually drawn: a row's admission, `QueuedMessage.sendingRevision`).
 */
export function shownStopTarget(c: { runId?: string | null; backgroundTurnId?: string }): StopTarget | undefined {
  if (c.runId) return { kind: "run", runId: c.runId };
  if (c.backgroundTurnId) return { kind: "background", turnId: c.backgroundTurnId };
  return undefined;
}

/**
 * The chat and run of an open request as the page holds it, for an `approval.resolve` whose caller
 * knows only the request's id. A request the page no longer holds names none, and the core refuses it.
 */
export function approvalSubject(approvals: ReadonlyArray<{ id: string; conversationId: string; runId: string }>, id: string) {
  const open = approvals.find((a) => a.id === id);
  return { conversationId: open?.conversationId ?? "", runId: open?.runId ?? "" };
}
