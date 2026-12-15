import { planJobContracts, planInputSchema, planSeedSchema, planCorrelation, remoteBindingSchema } from "./plan-job";
export * from "./plan-job";
import { z } from "zod";
import { JOB_ASKER_TITLE_PREFIX } from "./chat-record";
export { JOB_ASKER_TITLE_PREFIX } from "./chat-record";
import { CHAT_ID, COMPUTER_ID } from "./projects";
import { peerCatalogSchema, type PeerCatalog, type PeerReach } from "./peer";

/**
 * Delivery 4, WORK ENTRUSTED TO ANOTHER COMPUTER (the owner: «Da una chat normale o da un Bot devo
 * poter affidare un lavoro a un altro computer e riceverne il risultato nella conversazione di
 * partenza … anche attraverso riavvii»; «Mantieni netta la distinzione fra dove vive il Bot e dove
 * esegue un incarico»).
 *
 * Two states, two owners, nobody else holds a copy:
 * - the DELEGATION is the asking core's, durable on the asking chat (`Conversation.delegations`):
 *   its id is written BEFORE anything is dialled, so a crash or a lost answer between the two
 *   never makes a second job (`peer.job.start` with the same id answers the same job);
 * - the JOB is the owning core's: an ordinary root chat there with the immutable `jobOrigin`.
 *
 * The pages read `delegation.list` and its push; the shell reads the same rows through the helper.
 * The sidebar's catalog view of the job's chat is NOT the delegation's state: the row says the
 * delegation's own phase and since when its core last heard from the other Computer.
 *
 * Words the person reads (the phases, «da quando», the stop's states) are the pages'; this file
 * gives states and times, never sentences.
 */

const computerPin = z.string().regex(COMPUTER_ID);
const chatId = z.string().regex(CHAT_ID);
const time = z.number().finite().nonnegative();
/** In Unicode mode a paired surrogate is a scalar, so only lone units match. */
const wellFormed = (value: string) => value.replace(/\p{Surrogate}/gu, "�");
const text = (max: number) => z.string().max(max).transform(wellFormed);

/**
 * THE ONE SHAPER of the other side's strings (the security reading, F4, decided by the conductor):
 * every string that comes from the other Computer and enters a line this Mac presents as its own,
 * or a title (a job's title, the asking chat's title, a Computer's or a chat's display name, a
 * failure's class and words, a reason). Used on BOTH sides at the moment the line or the title is
 * composed: each side protects itself, whatever the other sent. It removes every control, format
 * and line or paragraph separator (\p{Cc}\p{Cf}\p{Zl}\p{Zp}, the class folder names refuse:
 * bidi overrides and line breaks above all), turns what could close or open a framing line into a
 * neutral look-alike ([ ] « » " → ( ) ‹ › '), collapses spaces and cuts to the field's bound.
 * Look-alikes first (the second reading): the text is normalised (NFKC), so fullwidth ［ ］ ＂ are
 * their plain forms before the mapping; every opening and closing bracket of any script (【 】 〔 〕
 * …, \p{Ps} \p{Pe}) becomes ( ), every other opening and closing quote (\p{Pi} \p{Pf}) ‹ ›, the
 * typographic apostrophes and double quotes '; and the invisible letters (\p{Default_Ignorable_Code_Point},
 * U+3164, U+115F…, as folder names refuse them, folder-rule.ts NAME_REFUSED) are removed.
 */
export function shapeForeign(value: unknown, max: number): string {
  const text = typeof value === "string" ? value : "";
  const shaped = wellFormedText(text)
    .normalize("NFKC")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .replace(/\p{Ps}/gu, "(")
    .replace(/\p{Pe}/gu, ")")
    .replace(/[‘’‚‛“”„‟"]/g, "'")
    .replace(/\p{Pi}/gu, "‹")
    .replace(/\p{Pf}/gu, "›")
    .replace(/\s+/gu, " ")
    .trim();
  const chars = Array.from(shaped);
  return chars.length > max ? chars.slice(0, max).join("").trimEnd() : shaped;
}

/**
 * WHOSE WORDS THESE ARE, for any agent that reads a job's chat (the second security reading, decided
 * by the conductor): the record of a job's incoming words (its first and every `job_send`) carries,
 * as its title, that they are the asking Computer's agent's, never the person's. The History tool
 * (`show`, `search`, `turns` as `askedBy`), `peer.history.read` and every other reader of the archive
 * hand that title to the agent; the person's window does not show a user message's title.
 */
/**
 * A folder path of the other side, shown to the agent as it is (it names it back to start a job):
 * only an absolute path with no control, format or line-separator character, which a real folder
 * never has; anything else is left out rather than altered.
 */
export function foreignPath(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("/") && value.length <= 4096 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
}

/**
 * `jobs.offer` (Impostazioni › Computer, the owner's change of course of 29 Nov): whether this Mac
 * takes jobs from its other Computers (`jobsFromOthers`, «off» or «auto»), and each provider it runs
 * in chat with whether a job can use it here and, if not, why in one sentence. No selection: a job
 * that names no provider uses this Mac's chat default.
 */
export interface JobsOfferAnswer {
  mode: "off" | "auto";
  providers: Array<{ provider: string; label: string; runs: boolean; why?: string }>;
}

export const jobAskerTitle = (computer: string) => `${JOB_ASKER_TITLE_PREFIX}${shapeForeign(computer, DELEGATION_LIMITS.name)}» (another Computer, which entrusted this job): not the person's words`;

const wellFormedText = (value: string) => value.replace(/\p{Surrogate}/gu, "\uFFFD");

/** A delegation's id: made by the asking core (a UUID), the job's key at both ends. */
export const DELEGATION_ID = /^[A-Za-z0-9_-]{8,64}$/;
export const delegationIdSchema = z.string().regex(DELEGATION_ID);

/** The bounds (said to the agent and to the person where they bite). */
export const DELEGATION_LIMITS = {
  /** Jobs working at once on one Computer for one asking Computer (`busy` past it, t4-decisioni.md §2). */
  jobsAtOnce: 4,
  /** A task's or a `job_send`'s text, in characters. */
  task: 32_000,
  /**
   * One report as it crosses, in UTF-8 BYTES of its JSON (`jobReportBytes`): a longer answer is cut
   * (`cutReportText`, `cut`) and said. Well under the road's answer (PEER_ANSWER_MAX_BYTES, 768
   * KiB), so one report always fits one `peer.job.state` answer, whatever its text.
   */
  reportBytes: 160 * 1024,
  /** The reports of one `peer.job.state` answer, in bytes: paged by BYTES (`more`), one report at least. */
  stateBytes: 512 * 1024,
  /** A schema's bound on the reports of one answer; the paging is by `stateBytes`. */
  reportsPerRead: 16,
  /** The sends a job remembers having taken (`peer.job.state`'s `sends`), and a record keeps unconfirmed. */
  sendsKept: 16,
  sendsPending: 8,
  /** The titles and names kept beside an origin or a target, for display. */
  title: 200,
  name: 64,
  /** Delegations kept on one asking chat (the oldest delivered ones go first). */
  perChat: 64,
} as const;

/**
 * Where a delegation stands, as its asking core last knew it.
 * - `asked`: its id is written, the start is not answered yet (or the answer was lost);
 * - `accepted`: the other Computer made the job, its first turn has not begun;
 * - `working`: a turn of the job is at work;
 * - `waitingForPerson`: the job waits for the person there (an approval, a question): answered by
 *   opening the job, never relayed through the agent;
 * - `done`: the job's last turn completed and nothing of it is at work;
 * - `failed`: the start was refused (`refusal`), or the job's last turn failed;
 * - `stopped`: stopped (from here, or by the person on the other Computer).
 * `job_send` can take a `done`, `failed` (once started) or `stopped` job back to `working`.
 */
export const DELEGATION_PHASES = ["asked", "accepted", "working", "waitingForPerson", "done", "failed", "stopped"] as const;
export const delegationPhaseSchema = z.enum(DELEGATION_PHASES);
export type DelegationPhase = (typeof DELEGATION_PHASES)[number];
/** The phases in which something of the job may be at work (a stop has something to stop). */
export const DELEGATION_OPEN_PHASES: ReadonlySet<DelegationPhase> = new Set(["asked", "accepted", "working", "waitingForPerson"]);

/** Whether the asking core can reach the job's Computer now, as its link says (never the broker's view). */
export const DELEGATION_REACH = ["reachable", "unreachable", "unknown"] as const;
export const delegationReachSchema = z.enum(DELEGATION_REACH);
export type DelegationReach = (typeof DELEGATION_REACH)[number];

/**
 * What the job used, as the OWNING core says it (its own usage records, never estimated here): it
 * spends that Computer's accounts and counts in none of the asking Mac's Orchestra budgets.
 * Same shape as `OrchestraSpent`.
 */
export const jobUsageSchema = z.object({
  tokens: z.number().int().nonnegative(),
  cost: z.number().finite().nonnegative(),
  unpriced: z.number().int().nonnegative().optional(),
});
export type JobUsage = z.infer<typeof jobUsageSchema>;

/**
 * What the ROW and the TOOL can say of a delegation that was refused or could not be made (the
 * row's `refusal`): `jobs-off` (that Computer does not accept work from others: «Lavori da altri
 * Computer» off there; a job already started goes on, and can be followed and stopped), `busy`
 * (`jobsAtOnce` of this Computer's jobs already work there), `selection` (a provider, model or effort
 * that Computer does not offer), `place` (a project or folder it does not admit for work from afar),
 * `stopped` (the delegation was stopped before its start arrived there: no job is made), `old` (an
 * older Cadrega there: no jobs at all), `not-found`, `not-yours`, `refused` (that Computer could not
 * do it for a reason of its own: its words say why), `not-paired-there` (the road's: that Computer's
 * host does not have this Mac in its trust list, a pairing removed there while this Mac still lists
 * it; inferred at the hello, so said as likely: pairing again there is the person's act, nothing is
 * asked again by itself). On a START it ends the delegation `failed`, as `old`; a delegation already
 * started that meets it is NOT failed (its job may work there, its reports are owed): it stays
 * followed as not reachable, its row says why (`reachWhy`), and once paired again it resumes.
 */
export const JOB_REFUSALS = ["jobs-off", "busy", "selection", "place", "stopped", "old", "not-found", "not-yours", "refused", "not-paired-there"] as const;
export type JobRefusalCode = (typeof JOB_REFUSALS)[number];
/**
 * The verbs' own refusals, as they CROSS: the road's generic `refused` with `reason` (one of these)
 * and `detail` (`jobRefusalDetailSchema`); `jobs-off`, `busy`, `not-found`, `not-yours` are the road's
 * own codes (peer.ts). The road's envelope gains no codes of this piece.
 */
export const JOB_REFUSAL_REASONS = ["selection", "place", "stopped"] as const;
export type JobRefusalReason = (typeof JOB_REFUSAL_REASONS)[number];

/**
 * TOLERANT READING on the asking side (the bench, 29 Nov): what another Computer sends is read by
 * the road's own schema, after keeping only the fields that schema knows, at every level. A newer
 * Computer's ADDITION is then no failure (it is not read), while a field missing or of another type
 * still is. Derived from the schema itself (zod's own shapes), never a second shape that crosses.
 */
export function knownFields(schema: z.ZodType, value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) return knownFields(schema.unwrap() as z.ZodType, value);
  if (schema instanceof z.ZodArray) return Array.isArray(value) ? value.map((v) => knownFields(schema.element as z.ZodType, v)) : value;
  if (schema instanceof z.ZodObject) {
    if (typeof value !== "object" || Array.isArray(value)) return value;
    const out: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(schema.shape)) if (Object.hasOwn(value, key)) out[key] = knownFields(field as z.ZodType, (value as Record<string, unknown>)[key]);
    return out;
  }
  return value;
}

/** What a Computer offers for a job: the road's `peer.catalog` shape, never a second one that crosses. */
export const jobOfferedSchema = peerCatalogSchema.pick({ providers: true, defaultSelection: true });
export type JobOffered = Pick<PeerCatalog, "providers" | "defaultSelection">;

/** A `refused` refusal's detail: `selection` says what that Computer offers. */
export const jobRefusalDetailSchema = z.object({ offered: jobOfferedSchema.optional() });
export type JobRefusalDetail = z.infer<typeof jobRefusalDetailSchema>;

// ---------------------------------------------------------------------------------------------
// The job's origin, at the Computer that runs it
// ---------------------------------------------------------------------------------------------

/**
 * Immutable on the job's root chat: which Computer asked (its stable public key, never a name),
 * from which of its chats, for which delegation. A chat with it is not offered the tool and cannot
 * entrust work to another Computer (refused at its own core): no loops. The shell opens a job beside
 * its asker only when this equals what the asking chat publishes (`t4-guscio-disegno.md` §5).
 */
export const jobOriginSchema = z.strictObject({
  askingPin: computerPin,
  askingChatId: chatId,
  delegationId: delegationIdSchema,
});
export type JobOrigin = z.infer<typeof jobOriginSchema>;

/**
 * The mark as the job's chat keeps it (`Conversation.jobOrigin`): the origin plus the names as they
 * were when asked, for display («Affidato da MacBook · nome della chat»): the asking Computer's
 * name as THIS Computer's pairing called it, the asking chat's title as the asker said it.
 */
export const jobOriginMarkSchema = jobOriginSchema.extend({
  askingName: text(DELEGATION_LIMITS.name),
  askingTitle: text(DELEGATION_LIMITS.title),
  at: time,
});
export type JobOriginMark = z.infer<typeof jobOriginMarkSchema>;

/** The origin as a catalog row carries it (catalog.ts `CatalogRow.jobOrigin`): the mark without its time. */
export const catalogJobOriginSchema = jobOriginSchema.extend({
  askingName: text(DELEGATION_LIMITS.name),
  askingTitle: text(DELEGATION_LIMITS.title),
});
export type CatalogJobOrigin = z.infer<typeof catalogJobOriginSchema>;

export const sameJobOrigin = (a: JobOrigin, b: JobOrigin) =>
  a.askingPin === b.askingPin && a.askingChatId === b.askingChatId && a.delegationId === b.delegationId;

// ---------------------------------------------------------------------------------------------
// A report: one settled turn of the job
// ---------------------------------------------------------------------------------------------

/**
 * Every settled turn of the job is ONE report with a sequence number (1, 2, …), its last answer as
 * Orchestra's report says it. The asking side delivers each exactly once: its record keeps
 * `deliveredSeq`, written in the same transaction as the message.
 */
export const jobReportSchema = z.object({
  seq: z.number().int().positive(),
  turnId: z.string().min(1).max(128),
  status: z.enum(["completed", "failed", "interrupted"]),
  /** Why an interrupted turn stopped, when known (OrchestraReport's reasons, as a word). */
  reason: z.string().max(32).optional(),
  startedAt: time,
  at: time,
  /** The turn's last answer, cut so the whole report is at most `reportBytes` as JSON (`cutReportText`, `cut`). */
  text: text(DELEGATION_LIMITS.reportBytes),
  cut: z.literal(true).optional(),
  /** A failed turn: its class (docs/limits.md) and the words its turn kept. */
  failure: z.object({ class: z.string().max(32), message: text(2_000).optional(), resetsAt: time.optional() }).optional(),
  /** The turn went on in a fresh native session (OrchestraReport.freshSession). */
  freshSession: z.object({ provider: z.string().max(32), history: z.boolean().optional() }).optional(),
  /**
   * A turn the PERSON drove in the job's chat on its Computer (not the asker's words, a taking up of
   * them, nor the answer to the job's own question): delivered quietly, the asker's agent is not
   * woken by it, as Orchestra does not wake a starter for a turn the person gave its started chat.
   */
  quiet: z.literal(true).optional(),
  /**
   * The turn that reports was TAKEN UP after a restart of the owning Computer (its turn had been cut):
   * its answer may not hold the whole result (the cut turn may have written it before). The asking
   * side says so in its own framing line (gate-and-say, no stitching of turns).
   */
  resumed: z.literal(true).optional(),
});
export type JobReport = z.infer<typeof jobReportSchema>;

const utf8 = new TextEncoder();
/** A value's bytes as it crosses: UTF-8 of its JSON. */
export const jsonBytes = (value: unknown) => utf8.encode(JSON.stringify(value) ?? "null").byteLength;
/** A report's bytes as it crosses. */
export const jobReportBytes = (report: JobReport) => jsonBytes(report);

/**
 * A report whose whole JSON is at most `reportBytes`: its text cut (whole characters, never a lone
 * surrogate) and `cut` set when it had to be. Whatever the text (escapes, multibyte), the result fits.
 */
export function cutReportText(report: Omit<JobReport, "cut">): JobReport {
  const whole = report as JobReport;
  if (jobReportBytes(whole) <= DELEGATION_LIMITS.reportBytes) return whole;
  const chars = Array.from(report.text);
  let lo = 0,
    hi = chars.length;
  // The longest prefix that fits, by bisection on whole code points.
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (jobReportBytes({ ...report, text: chars.slice(0, mid).join(""), cut: true }) <= DELEGATION_LIMITS.reportBytes) lo = mid;
    else hi = mid - 1;
  }
  return { ...report, text: chars.slice(0, lo).join(""), cut: true };
}

/**
 * The OWNING side's record of a job, on the job's chat (`Conversation.job`): each settled turn's
 * report WITHOUT its text (written with the turn's end, in its group; the text is read from the
 * journal when asked), the sends it took, the words waiting for a turn (each by its Outbox id),
 * what it used, a turn a quit cut and when it was taken up again, a stop of words that never began.
 * Never crosses as such: the asker reads it through `peer.job.state`.
 */
export const jobReportMetaSchema = jobReportSchema.omit({ text: true, cut: true }).extend({ runId: z.string().min(1).max(128) });
export type JobReportMeta = z.infer<typeof jobReportMetaSchema>;
export const planJobMetaSchema = jobReportMetaSchema.extend(planCorrelation).strict();
export type PlanJobMeta = z.infer<typeof planJobMetaSchema>;
export const ownerPlanSchema = z.strictObject({
  seed: planSeedSchema, fingerprint: z.string().max(64).optional(), revision: z.number().int().nonnegative(),
  // Ordered UUIDs are the durable idempotency index, generation = index + 1.
  inputs: z.array(z.string().uuid()), pendingInputs: z.array(planInputSchema).max(DELEGATION_LIMITS.sendsPending + 1),
  settledGeneration: z.number().int().nonnegative(), ackedThrough: z.number().int().nonnegative(),
  unacked: z.array(planJobMetaSchema), awaitingSynthesis: planInputSchema.optional(),
  resumed: z.literal(true).optional(),
});
export type OwnerPlan = z.infer<typeof ownerPlanSchema>;
export const jobRecordSchema = z.object({
  plan: ownerPlanSchema.optional(),
  reports: z.array(jobReportMetaSchema).max(32),
  sends: z.array(delegationIdSchema).max(DELEGATION_LIMITS.sendsKept),
  queued: z.array(z.object({ id: z.string().uuid(), text: z.string().max(DELEGATION_LIMITS.task + 1_000), planSeed: planSeedSchema.optional(), input: planInputSchema.optional() })).max(DELEGATION_LIMITS.sendsPending + 1).optional(),
  usage: jobUsageSchema.optional(),
  cut: z.object({ turnId: z.string().max(128), runId: z.string().max(128), startedAt: time }).optional(),
  resumed: z.array(time).max(8).optional(),
  /** Stopped from afar while no turn was at work (its waiting words dropped): since then. */
  stopped: time.optional(),
  /**
   * The identity on disk of the job's folder when it was born (`<dev>:<ino>`, point 2 of 29 Nov):
   * before each of its turns the folder's path must still name it, else the turn does not run.
   */
  place: z.string().regex(/^\d{1,24}:\d{1,24}$/).optional(),
});
export type JobRecord = z.infer<typeof jobRecordSchema>;

/** The job as its owning core reads it now (the push and `peer.job.state` share this). */
export const jobStateSchema = z.object({
  delegationId: delegationIdSchema,
  jobChatId: chatId,
  title: text(DELEGATION_LIMITS.title),
  phase: delegationPhaseSchema,
  /** When this phase began, on the owning Computer's clock. */
  since: time,
  /** The highest report sequence the job has (0: none yet). */
  lastSeq: z.number().int().nonnegative(),
  usage: jobUsageSchema.optional(),
  /** `waitingForPerson`: since when, and whether for leave rather than an answer; never what. */
  asked: z.object({ since: time.optional(), permission: z.literal(true).optional() }).optional(),
});
export type JobState = z.infer<typeof jobStateSchema>;

// ---------------------------------------------------------------------------------------------
// peer.job.*: the verbs of the fenced road (the asking Computer → the owning core)
// Who asks ({pin, name}) is the road's, from the owning Computer's own pairing: never a body field.
// ---------------------------------------------------------------------------------------------

/** A selection the asker names, out of `peer.catalog`; absent fields take that Computer's default. */
export const jobSelectionSchema = z.strictObject({
  provider: z.string().min(1).max(32),
  model: z.string().max(160).optional(),
  effort: z.string().max(32).optional(),
});
export type JobSelection = z.infer<typeof jobSelectionSchema>;

/** Where the job works: a project of that Computer (its folder as `peer.catalog` lists it), else its default folder for work from afar. */
export const jobPlaceSchema = z.strictObject({ project: z.string().min(1).max(4096) });
export type JobPlace = z.infer<typeof jobPlaceSchema>;

/**
 * `peer.job.start`: make the job (or answer the one already made for this delegation id by this
 * Computer: asked twice, ONE job; a different task under the same id is still that job). The first
 * message is `task`, after one line that says who asked.
 */
/**
 * The asking chat's (or Bot's) permission level, carried by `peer.job.start` (the owner's direction of
 * 29 Nov): the job's chat on the other Mac takes it, adapted to the nearest mode its provider has
 * there, as a chat Orchestra starts takes its starter's (orchestra.ts `starterMode`, `permissionsAt`).
 * The same values as `permissionModeSchema` (index.ts). An older asker sends none: `ask`.
 */
export const jobPermissionModeSchema = z.enum(["ask", "auto", "acceptEdits", "fullAccess"]);
export const peerJobStartSchema = z.strictObject({
  delegationId: delegationIdSchema,
  askingChatId: chatId,
  askingTitle: text(DELEGATION_LIMITS.title),
  task: z.string().min(1).max(DELEGATION_LIMITS.task).transform(wellFormed),
  /** The job chat's title, when the asker names one; else made from the task. */
  title: text(DELEGATION_LIMITS.title).optional(),
  selection: jobSelectionSchema.optional(),
  place: jobPlaceSchema.optional(),
  /** The asking chat's permission level (`jobPermissionModeSchema`); absent from an older asker: `ask`. */
  permissionMode: jobPermissionModeSchema.optional(),
});
export type PeerJobStart = z.infer<typeof peerJobStartSchema>;
export const peerJobStartAnswerSchema = jobStateSchema.extend({
  /** False when the job already existed for this delegation id (a retry, a lost answer). */
  created: z.boolean(),
});
export type PeerJobStartAnswer = z.infer<typeof peerJobStartAnswerSchema>;

/** `peer.job.state`: the job's state and its reports after `afterSeq` (the asker's `deliveredSeq`). */
export const peerJobStateSchema = z.strictObject({
  delegationId: delegationIdSchema,
  afterSeq: z.number().int().nonnegative(),
});
export type PeerJobStateAsk = z.infer<typeof peerJobStateSchema>;
export const peerJobStateAnswerSchema = jobStateSchema.extend({
  /** Oldest first, paged by BYTES (`stateBytes`, one report at least: each fits alone). */
  reports: z.array(jobReportSchema).max(DELEGATION_LIMITS.reportsPerRead),
  /** Reports after the last one here remain: ask again from its `seq`. */
  more: z.literal(true).optional(),
  /**
   * The `sendId`s this job has taken, the newest last (at most `sendsKept`): after an `unknown`
   * the asker sends again only a send that is not here (the road's jobs gate stays before the
   * handler: a send taken and asked again after the switch went off would read `jobs-off`).
   */
  sends: z.array(delegationIdSchema).max(DELEGATION_LIMITS.sendsKept),
});
export type PeerJobStateAnswer = z.infer<typeof peerJobStateAnswerSchema>;

/**
 * `peer.job.changed`, the owning core's push to the asking Computer's link, for a job whose origin
 * is THAT Computer only: the state, never a report's text (the asker reads reports with
 * `peer.job.state`, so a push and a read arriving in either order converge).
 */
export const peerJobChangedSchema = jobStateSchema;
export type PeerJobChanged = JobState;

/**
 * `peer.job.send`: more work for the same job (a new turn there, a new report). `sendId` is the
 * asker's: the same id sent twice gives the job the words once. Refused `jobs-off` when that
 * Computer no longer accepts work from others.
 */
export const peerJobSendSchema = z.strictObject({
  delegationId: delegationIdSchema,
  sendId: delegationIdSchema,
  text: z.string().min(1).max(DELEGATION_LIMITS.task).transform(wellFormed),
});
export type PeerJobSend = z.infer<typeof peerJobSendSchema>;
export const peerJobSendAnswerSchema = jobStateSchema.extend({ duplicate: z.literal(true).optional() });
export type PeerJobSendAnswer = z.infer<typeof peerJobSendAnswerSchema>;

/**
 * `peer.job.stop`: idempotent. `requested` (stopped now), `already` (a stop under way), `gone`
 * (nothing of it at work). A delegation id that never reached that Computer is remembered as
 * stopped there: a start that arrives after it makes no job (`stopped`).
 */
export const peerJobStopSchema = z.strictObject({ delegationId: delegationIdSchema });
export type PeerJobStop = z.infer<typeof peerJobStopSchema>;
export const peerJobStopAnswerSchema = z.object({
  stop: z.enum(["requested", "already", "gone"]),
  /** The job's state after the stop; absent when no job was ever made for that id. */
  state: jobStateSchema.optional(),
});
export type PeerJobStopAnswer = z.infer<typeof peerJobStopAnswerSchema>;

/** The verbs this piece registers in the road's table, and the push it sends. */
export const {
  planJobReportSchema, peerJobPlanStartSchema, peerJobPlanStartAnswerSchema, peerJobPlanSendSchema,
  peerJobPlanSendAnswerSchema, peerJobPlanStateSchema, peerJobPlanStateAnswerSchema,
} = planJobContracts({
  peerJobStartSchema, peerJobSendSchema, peerJobStateSchema, peerJobStateAnswerSchema,
  peerJobStartAnswerSchema, peerJobSendAnswerSchema, jobReportSchema, DELEGATION_LIMITS, jsonBytes,
});
export type PlanJobReport = z.infer<typeof planJobReportSchema>;
export type PeerJobPlanStart = z.infer<typeof peerJobPlanStartSchema>;
export type PeerJobPlanSend = z.infer<typeof peerJobPlanSendSchema>;
export type PeerJobPlanStateAsk = z.infer<typeof peerJobPlanStateSchema>;
export type PeerJobPlanStateAnswer = z.infer<typeof peerJobPlanStateAnswerSchema>;
export type PeerJobPlanStartAnswer = z.infer<typeof peerJobPlanStartAnswerSchema>;
export type PeerJobPlanSendAnswer = z.infer<typeof peerJobPlanSendAnswerSchema>;
export const PEER_JOB_PLAN_VERBS = {
  "peer.job.plan.start": { ask: peerJobPlanStartSchema, answer: peerJobPlanStartAnswerSchema },
  "peer.job.plan.send": { ask: peerJobPlanSendSchema, answer: peerJobPlanSendAnswerSchema },
  "peer.job.plan.state": { ask: peerJobPlanStateSchema, answer: peerJobPlanStateAnswerSchema },
} as const;
export const PEER_JOB_VERBS = {
  ...PEER_JOB_PLAN_VERBS,
  "peer.job.start": { ask: peerJobStartSchema, answer: peerJobStartAnswerSchema },
  "peer.job.state": { ask: peerJobStateSchema, answer: peerJobStateAnswerSchema },
  "peer.job.send": { ask: peerJobSendSchema, answer: peerJobSendAnswerSchema },
  "peer.job.stop": { ask: peerJobStopSchema, answer: peerJobStopAnswerSchema },
} as const;
export type PeerJobVerb = keyof typeof PEER_JOB_VERBS;
export const PEER_JOB_PUSH = "peer.job.changed" as const;

// ---------------------------------------------------------------------------------------------
// The delegation, at the asking core
// ---------------------------------------------------------------------------------------------

/**
 * The delegation record, durable on the asking chat (`Conversation.delegations`). Written with its
 * id and `start` BEFORE the first call: at startup a record still `asked` is asked again with the
 * same id (one job), or, when a stop was asked meanwhile, only stopped.
 */
export const delegationSchema = z.object({
  orchestra: remoteBindingSchema.optional(),
  id: delegationIdSchema,
  /** The job's Computer: its stable key and its name when asked (this Computer's name for it). */
  target: z.object({ pin: computerPin, name: text(DELEGATION_LIMITS.name) }),
  /** What `peer.job.start` carries (asked again with it, unchanged, until it is answered). */
  start: z.object({
    task: z.string().max(DELEGATION_LIMITS.task),
    title: text(DELEGATION_LIMITS.title).optional(),
    selection: jobSelectionSchema.optional(),
    place: jobPlaceSchema.optional(),
    /** The asking chat's permission level when it entrusted the job: sent again, unchanged, with every re-send. */
    permissionMode: jobPermissionModeSchema.optional(),
  }),
  createdAt: time,
  /** The asker's turn that entrusted it (its turn is held while the job is out, as for a started chat). */
  turnId: z.string().max(128).optional(),
  jobChatId: chatId.optional(),
  jobTitle: text(DELEGATION_LIMITS.title).optional(),
  phase: delegationPhaseSchema,
  /**
   * When this phase began, on THIS Computer's clock (when its core learnt it), strictly greater at
   * every change of phase (`max(now, since + 1)`): a stop drawn on an earlier phase never matches a later one.
   */
  since: time,
  /** When this core last heard from the job's Computer about it (an answer or a push). */
  lastHeardAt: time.optional(),
  /** The highest report the job has, as last heard; reports up to `deliveredSeq` are in this chat. */
  lastSeq: z.number().int().nonnegative().default(0),
  deliveredSeq: z.number().int().nonnegative().default(0),
  usage: jobUsageSchema.optional(),
  /** `waitingForPerson`: as the owning core said it. */
  asked: z.object({ since: time.optional(), permission: z.literal(true).optional() }).optional(),
  /** A stop asked from here and not yet confirmed there: since when. */
  stopAskedAt: time.optional(),
  /** `failed` (or `stopped`) at the start: why it was not made (`JOB_REFUSALS`), and what that Computer offers for `selection`. */
  refusal: z.object({ code: z.enum(JOB_REFUSALS), at: time, detail: jobRefusalDetailSchema.optional() }).optional(),
  /** Sends a confirmed stop dropped before they were confirmed: never sent after the stop (it would start the job again). */
  droppedSends: z.number().int().positive().optional(),
  /** `job_send`s written before their call, until that Computer confirms them (the state's `sends`): never sent twice. */
  sends: z.array(z.object({ id: delegationIdSchema, text: z.string().max(DELEGATION_LIMITS.task), at: time, previous: remoteBindingSchema.optional() })).max(DELEGATION_LIMITS.sendsPending).optional(),
  /** The asking chat was gone when a report came: the report was kept here, not delivered (Orchestra's rule for a starter that is gone). */
  orphaned: z.literal(true).optional(),
});
export type Delegation = z.infer<typeof delegationSchema>;

/**
 * What a page drew a delegation's Stop from, sent back as drawn: the asking chat, the delegation
 * and the phase with since when. The core checks it before any effect (409 `state` when the
 * delegation is no longer what was drawn, `wrong_chat` when it is no delegation of that chat).
 */
export const delegationStopSubjectSchema = z.strictObject({
  kind: z.literal("job"),
  parent: chatId,
  delegationId: delegationIdSchema,
  phase: delegationPhaseSchema,
  since: time,
});
export type DelegationStopSubject = z.infer<typeof delegationStopSubjectSchema>;

/** A delegation's stop subject now: only while something of it may be at work. */
export function delegationStopSubjectOf(conversationId: string, d: Pick<Delegation, "id" | "phase" | "since">): DelegationStopSubject | undefined {
  if (!DELEGATION_OPEN_PHASES.has(d.phase)) return undefined;
  return { kind: "job", parent: conversationId, delegationId: d.id, phase: d.phase, since: d.since };
}

export const sameDelegationStopSubject = (a: DelegationStopSubject, b: DelegationStopSubject) =>
  a.kind === b.kind && a.parent === b.parent && a.delegationId === b.delegationId && a.phase === b.phase && a.since === b.since;

/**
 * One row of «work out» beside the asking chat, in the shell's contract's names
 * (`t4-guscio-disegno.md` §4): the delegation's OWN state and since when its core last heard,
 * never the catalog's view of the job's chat.
 */
export const delegationRowSchema = z.object({
  delegationId: delegationIdSchema,
  /** A bound Orchestra task, including a direct remote start outside a score.
   * Keep the plan, input and report off the row. Absent for ordinary jobs. */
  orchestraKey: text(256).optional(),
  targetPin: computerPin,
  targetName: text(DELEGATION_LIMITS.name),
  jobChatId: chatId.optional(),
  jobTitle: text(DELEGATION_LIMITS.title).optional(),
  phase: delegationPhaseSchema,
  /** When this phase began, on this Computer's clock. */
  since: time,
  reach: delegationReachSchema,
  /** Since when `reach` is what it is, as the link says (also before anything was ever heard). */
  reachSince: time.optional(),
  /** Why it is not reachable when known: that Computer's host no longer knows this Mac (inferred: said as likely). */
  reachWhy: z.enum(["not-paired-there"]).optional(),
  lastHeardAt: time.optional(),
  /** The delegation has ended there (no open phase) and every report it has is in the asking chat. */
  delivered: z.boolean(),
  createdAt: time,
  usage: jobUsageSchema.optional(),
  /** `waitingForPerson`: since when, and whether for leave; never what. */
  asked: z.object({ since: time.optional(), permission: z.literal(true).optional() }).optional(),
  /** A stop asked from here and not confirmed yet: «Arresto richiesto», or with `reach` not reachable «… non confermato». */
  stopAskedAt: time.optional(),
  /** Messages to the job a confirmed stop dropped before they were confirmed there: never delivered. */
  droppedSends: z.number().int().positive().optional(),
  /** Why it was not made (`JOB_REFUSALS`: `jobs-off`, `busy`, `selection`, `place`, `stopped`, `old`, …). */
  refusal: z.enum(JOB_REFUSALS).optional(),
  /** What the Stop sends back as drawn; absent when nothing of the job may be at work. */
  stopSubject: delegationStopSubjectSchema.optional(),
});
export type DelegationRow = z.infer<typeof delegationRowSchema>;

/** Every report of an ended delegation is in the asking chat: never true while it is open. */
export const delegationDelivered = (d: Pick<Delegation, "phase" | "deliveredSeq" | "lastSeq">) => !DELEGATION_OPEN_PHASES.has(d.phase) && d.deliveredSeq >= d.lastSeq;

/**
 * THE KEEP PREDICATE, the one the follower gives the link (`PeerAsking.keep`): a Computer is kept
 * while a delegation to it is open, has a report not delivered, a stop asked and not confirmed, or a
 * send not confirmed. A delegation whose asking chat is gone (a Bot deleted: Orchestra neither tells
 * a gone starter nor goes on for it) keeps nothing; it is followed again if that Bot is restored.
 */
export function delegationKeeps(d: Pick<Delegation, "phase" | "deliveredSeq" | "lastSeq" | "stopAskedAt" | "sends" | "orchestra" | "refusal">, chatGone = false) {
  if (chatGone) return false;
  if (d.orchestra && !d.refusal && (d.orchestra.waiting || (d.orchestra.ackedThrough ?? 0) < d.deliveredSeq)) return true;
  return !delegationDelivered(d) || d.stopAskedAt !== undefined || (d.sends?.length ?? 0) > 0;
}
/** The Computers to keep a session to: the whole set, from every asking chat's delegations. */
export function keptComputers(chats: Iterable<{ delegations?: Delegation[]; botDeletedAt?: number | null }>): Set<string> {
  const pins = new Set<string>();
  for (const c of chats) for (const d of c.delegations ?? []) if (delegationKeeps(d, !!c.botDeletedAt)) pins.add(d.target.pin);
  return pins;
}

/** The row of a record, with the reach the link says now (its state and since when). */
export function delegationRow(conversationId: string, d: Delegation, reach: Pick<PeerReach, "state" | "since"> & { why?: "not-paired-there" }): DelegationRow {
  const subject = delegationStopSubjectOf(conversationId, d);
  return {
    delegationId: d.id,
    ...(d.orchestra ? { orchestraKey: d.orchestra.key } : {}),
    targetPin: d.target.pin,
    targetName: d.target.name,
    ...(d.jobChatId ? { jobChatId: d.jobChatId } : {}),
    ...(d.jobTitle !== undefined ? { jobTitle: d.jobTitle } : {}),
    phase: d.phase,
    since: d.since,
    reach: reach.why ? "unreachable" : reach.state,
    ...(reach.state !== "unknown" && reach.since > 0 ? { reachSince: reach.since } : {}),
    ...(reach.why ? { reachWhy: reach.why } : {}),
    ...(d.lastHeardAt !== undefined ? { lastHeardAt: d.lastHeardAt } : {}),
    delivered: delegationDelivered(d),
    createdAt: d.createdAt,
    ...(d.usage ? { usage: d.usage } : {}),
    ...(d.asked ? { asked: d.asked } : {}),
    ...(d.stopAskedAt !== undefined ? { stopAskedAt: d.stopAskedAt } : {}),
    ...(d.droppedSends ? { droppedSends: d.droppedSends } : {}),
    ...(d.refusal ? { refusal: d.refusal.code } : {}),
    ...(subject ? { stopSubject: subject } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// delegation.*: the pages' commands and push (commandSchema in index.ts)
// ---------------------------------------------------------------------------------------------

/** `delegation.list {conversationId}` answers this. `revision` grows with every change of that chat's delegations. */
export const delegationListSchema = z.object({
  revision: z.number().int().nonnegative(),
  rows: z.array(delegationRowSchema).max(DELEGATION_LIMITS.perChat),
});
export type DelegationList = z.infer<typeof delegationListSchema>;

/** The push to every window that may read the chat: read `delegation.list` again past `revision`. */
export interface DelegationChangedPush {
  type: "delegation.changed";
  conversationId: string;
  revision: number;
}

/**
 * «FERMA TUTTE» HAS NO COMMAND OF ITS OWN, and must not gain one: the page takes the subjects SHOWN
 * at the gesture and sends, for each, its own kind's command (`orchestra.stop` with its subject for a
 * started chat, `delegation.stop` for each job); each answers for itself, and the page shows the
 * outcomes per Computer. A job born after the gesture is in no subject drawn, so it is not stopped.
 *
 * `delegation.stop {conversationId, subject}` answers this: `asked` (written on the record: the
 * stop goes to that Computer now, or when it is reachable again; the row says `stopAskedAt` until it
 * confirms), `already` (a stop was asked and is not confirmed yet), `gone` (nothing of it at work).
 */
export const delegationStopAnswerSchema = z.object({
  stop: z.enum(["asked", "already", "gone"]),
  row: delegationRowSchema.optional(),
});
export type DelegationStopAnswer = z.infer<typeof delegationStopAnswerSchema>;

// ---------------------------------------------------------------------------------------------
// The agent's tool: the MCP server cadrega_computers (t4-decisioni.md §4)
// ---------------------------------------------------------------------------------------------

export const COMPUTERS_SERVER = "cadrega_computers";
export const COMPUTERS_TOOLS = ["computers_list", "job_start", "job_list", "job_send", "job_stop", "job_wait"] as const;
export type ComputersTool = (typeof COMPUTERS_TOOLS)[number];

/** A job as the agent names it: its delegation id, as `job_start` and `job_list` give it. */
const jobRef = z.string().trim().min(1).max(64);

export const COMPUTERS_TOOL_INPUTS = {
  computers_list: z.object({}),
  job_start: z.object({
    /** The Computer by its name as computers_list gives it (or its key). */
    computer: z.string().trim().min(1).max(128),
    task: z.string().trim().min(1).max(DELEGATION_LIMITS.task),
    title: z.string().trim().min(1).max(DELEGATION_LIMITS.title).optional(),
    provider: z.string().trim().min(1).max(32).optional(),
    model: z.string().trim().min(1).max(160).optional(),
    effort: z.string().trim().min(1).max(32).optional(),
    /** A project of that Computer, by its folder as computers_list gives it. */
    project: z.string().trim().min(1).max(4096).optional(),
  }),
  job_list: z.object({}),
  job_send: z.object({ job: jobRef, text: z.string().trim().min(1).max(DELEGATION_LIMITS.task) }),
  job_stop: z.object({ job: jobRef }),
  job_wait: z.object({
    jobs: z.array(jobRef).min(1).max(16).optional(),
    /** At most 120: a short wait when the very next step needs a result. */
    seconds: z.number().int().min(1).max(120).optional(),
  }),
} as const satisfies Record<ComputersTool, z.ZodTypeAny>;

/** One Computer as `computers_list` answers it to the agent: derived from the road's catalog by `computerForJobs` alone. */
export interface ComputerForJobs {
  name: string;
  pin: string;
  reach: DelegationReach;
  /** Since when it is reachable or not, as the link says. */
  since?: number;
  /** Whether it accepts work from others (`jobsFromOthers` there); absent until it was reached. */
  acceptsJobs?: boolean;
  /** Where the person turns it on there, in that Computer's words. */
  acceptsJobsWhere?: string;
  /** An older Cadrega: it has no jobs at all. */
  old?: true;
  /** It answered, but what it offers does not read here (likely another version): asked again by the ordinary rhythm. */
  unreadable?: true;
  providers?: Array<{ provider: string; label?: string; models: Array<{ model: string; label?: string; efforts: string[] }> }>;
  /** Its saved default: `model` absent when it names none (that provider's own default there), as the road's peer.catalog says it. */
  defaultSelection?: { provider: string; model?: string; effort?: string };
  /**
   * Its saved default names a provider it does not offer for jobs (delivery 4, point 1: one whose
   * session would inherit that Mac's owner's settings): a start must name a provider, and a start
   * that names none is refused there `selection`. The default is then not given as `defaultSelection`.
   */
  defaultNotForJobs?: string;
  /** Its projects a job may name (by their folder), and its default folder for work from afar. */
  projects?: Array<{ name: string; folder: string }>;
  defaultFolder?: string;
}

/**
 * THE ONE MAPPING from what crosses (the road's `peer.catalog`, its reach) to what the agent reads.
 * `catalog` absent: not read (unreachable, or not asked yet); `old`: that Computer has no jobs.
 */
export function computerForJobs(target: { pin: string; name: string }, reach: Pick<PeerReach, "state" | "since">, catalog?: PeerCatalog | "old" | "unreadable"): ComputerForJobs {
  const out: ComputerForJobs = { name: target.name, pin: target.pin, reach: reach.state, ...(reach.state !== "unknown" && reach.since > 0 ? { since: reach.since } : {}) };
  if (catalog === "old") return { ...out, old: true };
  if (catalog === "unreadable") return { ...out, unreadable: true };
  if (!catalog) return out;
  const jobsServed = catalog.verbs.includes("peer.job.start");
  if (!jobsServed) return { ...out, old: true };
  const d = catalog.defaultSelection;
  // Every string of the other side shaped (point 5 of 29 Nov): its words, labels, names and ids,
  // each in its own field; a folder is a path, kept only when it holds nothing to shape away.
  const f = shapeForeign;
  return {
    ...out,
    acceptsJobs: catalog.jobs.accepted,
    ...(catalog.jobs.accepted ? {} : { acceptsJobsWhere: f(catalog.jobs.setOn, 400) }),
    providers: catalog.providers.map((p) => ({
      provider: f(p.provider, 40),
      ...(p.label ? { label: f(p.label, 200) } : {}),
      models: p.models.map((m) => ({ model: f(m.model, 200), ...(m.label ? { label: f(m.label, 200) } : {}), efforts: m.efforts.map((e) => f(e, 40)) })),
    })),
    // A default that names no model (its key absent) is its provider's own default there. One on a
    // provider not offered for jobs there is said apart: a start must name a provider (point 1).
    ...(d && !catalog.providers.some((p) => p.provider === d.provider)
      ? { defaultNotForJobs: f(d.provider, 40) }
      : d
        ? { defaultSelection: { provider: f(d.provider, 40), ...(d.model ? { model: f(d.model, 200) } : {}), ...(d.effort ? { effort: f(d.effort, 40) } : {}) } }
        : {}),
    projects: catalog.folders.projects.flatMap((p) => (foreignPath(p.cwd) ? [{ name: f(p.name, 200), folder: p.cwd }] : [])),
    ...(catalog.folders.defaultCwd && foreignPath(catalog.folders.defaultCwd) ? { defaultFolder: catalog.folders.defaultCwd } : {}),
  };
}

/** One job as `job_list`, `job_start`, `job_send`, `job_stop` and `job_wait` answer it to the agent. */
export interface JobForAgent {
  job: string;
  computer: string;
  phase: DelegationPhase;
  since: number;
  reach: DelegationReach;
  lastHeardAt?: number;
  title?: string;
  usage?: JobUsage;
  /** Reports the job has that were not yet delivered into this chat. */
  undelivered?: number;
  stopAsked?: true;
  refusal?: string;
}
