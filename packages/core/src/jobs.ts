import { checkPlanInput, enqueueInput, finishPlanTurn, inputOf, maskPlanReport, ownerPlan, planSeed } from "./jobs-plan";
import { createHash } from "node:crypto";
import {
  DELEGATION_LIMITS, PEER_JOB_PLAN_VERBS,
  type PeerJobPlanStart, type PeerJobPlanSend, type PeerJobPlanStateAsk, type PeerJobPlanStateAnswer,
  type PlanSeed, type PlanInput,
  shapeForeign,
  PEER_JOB_PUSH,
  PEER_REFUSAL_DETAIL_MAX_BYTES,
  PeerRefused,
  cutReportText,
  jobReportBytes,
  peerJobSendAnswerSchema,
  peerJobSendSchema,
  peerJobStartAnswerSchema,
  peerJobStartSchema,
  peerJobStateAnswerSchema,
  peerJobStateSchema,
  peerJobStopAnswerSchema,
  peerJobStopSchema,
  type Conversation,
  type PermissionMode,
  type DelegationPhase,
  type JobOffered,
  type JobOriginMark,
  type JobRecord,
  type JobReport,
  type JobReportMeta,
  type JobRefusalReason,
  type JobState,
  type JobUsage,
  type PeerJobStartAnswer,
  type PeerJobStateAnswer,
  type PeerJobStopAnswer,
} from "@cadrega/contracts";
import type { PeerAsker, PeerTable } from "./peer-road";
import { scrubSecrets } from "../../shared/src/secrets";

/**
 * Delivery 4, WORK ENTRUSTED TO ANOTHER COMPUTER, the OWNING side: a job is an ordinary root chat of
 * this Computer with the immutable `jobOrigin` (who asked: the asker's pin as THIS Computer's pairing
 * knows it, never a value of the body), its own ledger and its own limits. The verbs of the fenced
 * road (`peer.job.start`, `state`, `send`, `stop`) are registered in the road's table; each checks
 * that the job's origin is THE PEER THAT ASKS (`not-yours`: a second paired Computer can neither see
 * nor touch it). Pushes (`peer.job.changed`) go to the asking Computer's stream only.
 *
 * The job's birth is the recoverable creation of stage 3 (`conversation.create` with a `launchId`
 * under the journal's unique index), keyed by (the asker's pin, the delegation id), with its origin
 * written in the creation's transaction; its words go through the Outbox with ids derived the same
 * way: a start asked twice, or a crash between the chat and its first turn, gives ONE chat and ONE
 * first turn. Each settled turn is ONE report (`Conversation.job.reports`), written with the turn's
 * end in its group; its text is read from the journal when asked, cut to fit one answer.
 */

/** What the owning core gives this module. */
export interface JobsHost {
  conversations: ReadonlyMap<string, Conversation>;
  closing(): boolean;
  flush(): Promise<void>;
  /** The job's chat by the recoverable creation, its origin and its record in the creation's transaction. */
  launch(input: {
    launchId: string;
    title: string;
    cwd: string | null;
    provider: string;
    selection?: { provider: string; model: string; effort: string };
    origin: JobOriginMark;
    /** Its first words, queued in the SAME record that makes the chat: one write for the birth. */
    first: { id: string; text: string; planSeed?: PlanSeed; input?: PlanInput };
    /** The identity of `cwd` as admitted (`<dev>:<ino>`); none: a fresh folder, recorded when it is made. */
    place?: string;
    /** The job chat's permissions: the asker's level adapted to the provider (`permissionsAt`). */
    permissions: Conversation["permissions"];
  }): Promise<Conversation>;
  /** The permissions of a chat started at a level, as Orchestra adapts a starter's (orchestra.ts `permissionsAt`). */
  permissionsAt(level: PermissionMode, provider: string): Conversation["permissions"];
  /** The job's words through the Outbox, by an id (the same id never twice); sent now or at its turn's end. */
  queue(chatId: string, id: string, text: string): Promise<"sent" | "queued">;
  /** Writes a job chat's record (`job`), through the one writer. */
  write(c: Conversation): void;
  /** What this Computer offers for a job (the same function `peer.catalog` says it with). */
  offered(): Promise<JobOffered>;
  /**
   * WHERE A JOB MAY WORK (the engine's `admitJobPlace`): a place named, admitted only if it is one the
   * catalogue offers for a job; none named, the catalogue's default place or null (a fresh folder of
   * the job's own). Throws with the person's words when refused.
   */
  place(named: string | undefined): Promise<{ cwd: string; identity: string } | null>;
  /** Whether a provider can run here now. */
  available(provider: string): boolean;
  /** Stops the chat's turn and ends its session (a stop from the asker). */
  stop(chatId: string): Promise<"requested" | "already" | "gone">;
  /** The chat's turn at work, if any, and since when. */
  running(chatId: string): { runId: string; startedAt: number } | undefined;
  /** Its open approvals: since when it waits for the person and whether for leave; never what. */
  asked(chatId: string): { since?: number; permission?: true } | undefined;
  /** A turn's last words, as Orchestra reads a started chat's answer. */
  answer(chatId: string, runId: string, status: JobReport["status"]): Promise<string>;
  /** What the chat used on this Computer's accounts, from its usage records; undefined when not known. */
  usage(chatId: string, since: number): Promise<JobUsage | undefined>;
  /** Takes up a turn a quit or a crash cut, as Orchestra takes up a started chat. */
  resume(chatId: string): Promise<boolean>;
  /** The chat's last turn as the journal holds it. */
  lastTurn(chatId: string): Promise<{ id: string; runId: string; status: string; startedAt: number; endedAt: number | null; inputQueueId?: string } | undefined>;
  /** Exact, untrimmed lookup by run, including old turns outside the legacy answer page. */
  planAnswer?(chatId: string, runId: string, status: JobReport["status"]): Promise<string | undefined>;
  /** Register the plan protocol only on a host that can distinguish a provisional turn. */
  awaitingSynthesis?(chatId: string): boolean;
  now?(): number;
}

/**
 * WHAT A JOB'S CHAT IS ISSUED (the owner's change of course, 29 Nov: a job is an ordinary chat of
 * that Mac, started from afar): everything an ordinary chat of that Mac is issued (the apps: browser,
 * canvas, pages, styles, pull requests, the managed terminal; the Wallet; History and Bots as that
 * Mac's settings say; Orchestra; the folder of the chats' attachments), with ONE exception the owner
 * keeps by name («stop ai loop di ri-affidi»): `cadrega_computers`, offered to no job and to nothing
 * under a job, and refused at the core (delegations.ts `underJob`).
 */
export const JOB_TURN_WITHHELD: ReadonlySet<string> = new Set(["computers"]);
/** Whether a chat's turn may be issued `tool`: every tool to every chat, but a job's `cadrega_computers`. */
export function jobTurnMay(c: Pick<Conversation, "jobOrigin">, tool: string) {
  return !c.jobOrigin || !JOB_TURN_WITHHELD.has(tool);
}

/**
 * WHICH PROVIDERS RUN A JOB ON THIS COMPUTER (the owner's change of course, 29 Nov: «Riabilita Codex
 * (e gli altri provider che Cadrega già esegue normalmente in chat, come Antigravity) usando gli
 * adattatori standard esistenti, esattamente come le chat normali di quel Mac»): every provider
 * Cadrega runs in chat, on its standard adapter, with that Mac's configuration. The one place that
 * says so, read by the catalogue's offer, by `peer.job.start` and before each job's turn. What is left
 * of a «no»: a provider Cadrega does not know; and one not usable here at all (not installed, not
 * signed in), which the offer does not list and a start naming it is refused for (`selection`).
 */
const JOB_RUNNERS: Readonly<Record<string, { runs: true } | { runs: false; why: string }>> = {
  claude: { runs: true },
  codex: { runs: true },
  antigravity: { runs: true },
  grok: { runs: true },
  meta: { runs: true },
  opencode: { runs: true },
  mistral: { runs: true },
  demo: { runs: true },
};
const LABELS: Readonly<Record<string, string>> = { claude: "Claude", codex: "Codex", grok: "Grok", meta: "Meta", antigravity: "Antigravity", opencode: "OpenCode", mistral: "Mistral Vibe", demo: "il provider diagnostico" };
export const providerLabel = (provider: string) => (Object.hasOwn(LABELS, provider) ? LABELS[provider]! : shapeForeign(provider, 40));
/** Whether `provider` runs a job here, and why not (one place: `JOB_RUNNERS`). */
export function jobRunner(provider: string): { runs: true } | { runs: false; why: string } {
  return (Object.hasOwn(JOB_RUNNERS, provider) ? JOB_RUNNERS[provider] : undefined) ?? { runs: false, why: "Cadrega non esegue quel provider" };
}
/** The offer for a job (`peer.catalog`, the jobs' own reads): its providers that run jobs; the saved default as it is, said apart. */
export function offerForJobs<T extends { providers: Array<{ provider: string }> }>(offer: T): T {
  return { ...offer, providers: offer.providers.filter((p) => jobRunner(p.provider).runs) };
}
/** The providers of an offer that run jobs, in words: «claude (opus, sonnet); demo (…)». */
export function offeredWords(offer: Pick<JobOffered, "providers">) {
  return offerForJobs(offer).providers.map((p) => `${p.provider} (${p.models.slice(0, 12).map((m) => m.model).join(", ")}${p.models.length > 12 ? ", …" : ""})`).join("; ") || "nessuno, per ora";
}


/** A UUID made of words: the same (pin, delegation, part) always gives the same id. */
export function derivedId(...parts: string[]) {
  const h = createHash("sha256").update(parts.join("\u0000")).digest();
  h[6] = (h[6]! & 0x0f) | 0x50;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

/**
 * A verb's own refusal, as the road carries it: `refused` with a reason and a detail. A detail over
 * the road's bound is not sent (the road never cuts one): the words then say it all.
 */
export function jobRefused(reason: JobRefusalReason, words: string, detail?: Record<string, unknown>): PeerRefused {
  const fits = detail && Buffer.byteLength(JSON.stringify(detail)) <= PEER_REFUSAL_DETAIL_MAX_BYTES;
  return new PeerRefused("refused", words, { reason, ...(fits ? { detail } : {}) });
}

const RESUME_WINDOW_MS = 5 * 60_000;
const RESUME_MAX = 3;
/** A stop that arrived before its start, remembered this long: the start, if it comes, makes nothing. */
const TOMBSTONE_MS = 10 * 60_000;
/** «Stopped before it started» records kept for ONE asking Computer (F5): its own flood evicts only its own. */
const TOMBSTONES = 512;
const REPORTS_KEPT = 32;

/** This Mac's own framing line of a job's words: the asker's strings shaped as it is composed (F4). */
const firstLine = (askingName: string, askingTitle: string) => {
  const name = shapeForeign(askingName, DELEGATION_LIMITS.name);
  const title = shapeForeign(askingTitle, DELEGATION_LIMITS.title);
  return `[Lavoro affidato da «${name}»${title ? ` · «${title}»` : ""}: the chat on that Computer that asked for this job. Your final answer is sent back to it as this job's report; the person can open this job on either Computer. If you need a clarification from the person at this Computer, ask it with your question tool (the turn waits for the answer) instead of ending your turn with a question: whatever your turn ends with is this job's result.]`;
};

export class Jobs {
  private table?: PeerTable;
  private locks = new Map<string, Promise<unknown>>();
  /** By asking Computer (its pin), then delegation id: each asker's own records, bounded each. */
  private tombstones = new Map<string, Map<string, number>>();
  /** What was last pushed for each job, to push a change once. */
  private pushed = new Map<string, string>();
  private timers = new Map<string, NodeJS.Timeout>();
  private closed = false;

  /**
   * Each job's turn at work, when it opened, and whether it is the asker's (never stored: a quit's
   * cut turn is taken up again, as the asker's).
   */
  private opened = new Map<string, { runId: string; at: number; asked: boolean; resumed?: true }>();
  /** Jobs whose last turn was the person's own after the job concluded (B1): nothing of it is counted for the asker. */
  private ownEnded = new Set<string>();
  /** Jobs this core is taking up again (a turn the quit cut): that turn is the asker's. */
  private resuming = new Set<string>();
  /** Jobs whose turn this core is stopping for their asker: their report says so. */
  private stops = new Set<string>();

  constructor(private host: JobsHost) {}

  /**
   * A job's turn opened (B1, replacing «a turn the person drives is quiet»). It REPORTS when its words
   * came through the job's own Outbox rows (the first words, a `peer.job.send`), when it takes up a
   * turn a quit cut, or whenever the job is OPEN as it starts, whoever started it. Once the job has
   * concluded, a turn the person starts in its chat is their own conversation: no result, no cut to
   * take up, the job's row unmoved.
   */
  /**
   * Whether a queued message of a job's chat holds its ASKER's words (its first, or a `job_send`):
   * its Outbox id is one the job derived for them. Then the asking Computer's name, else undefined.
   */
  askersWords(chatId: string, queueId: string): { pin: string; name: string } | undefined {
    const c = this.host.conversations.get(chatId);
    const o = c?.jobOrigin;
    if (!o) return undefined;
    const ours = queueId === derivedId(o.askingPin, o.delegationId, "first") || (c?.job?.queued ?? []).some((q) => q.id === queueId) || (c?.job?.sends ?? []).some((sendId) => queueId === derivedId(o.askingPin, o.delegationId, "send", sendId));
    return ours ? { pin: o.askingPin, name: o.askingName } : undefined;
  }
  /**
   * Whether the job is OPEN for its asker (B1, the owner's direction of 29 Nov): no result yet, or a
   * turn of its cut by a quit and waiting to be taken up; never once stopped from afar since.
   */
  private openNow(c: Conversation): boolean {
    const job = this.record(c), last = job.reports.at(-1);
    if (job.stopped !== undefined && job.stopped >= (last?.at ?? 0)) return false;
    if (job.plan) return !!job.plan.awaitingSynthesis || !!job.cut;
    return !!job.cut || !last;
  }
  turnOpened(chatId: string, runId: string, by: { admittedFrom?: string; answers?: boolean } = {}) {
    const resumed = this.resuming.delete(chatId);
    const c = this.host.conversations.get(chatId);
    // B1: a turn reports whenever the job is OPEN when it starts, whoever started it (the person's
    // answer to its question, a clarification, a turn taken up); the asker's own words always (a
    // job_send after the end reopens it). Once concluded, a turn the person starts is their own.
    const asked = resumed || (!!by.admittedFrom && !!this.askersWords(chatId, by.admittedFrom)) || (!!c && this.openNow(c));
    if (asked && c?.jobOrigin) {
      const job = this.record(c);
      if (job.plan) this.host.write({ ...c, job: { ...job, plan: { ...job.plan, revision: job.plan.revision + 1 } } });
    }
    this.opened.set(chatId, { runId, at: this.now(), asked, ...(resumed ? { resumed: true as const } : {}) });
    this.changed(chatId);
  }
  startedAt(chatId: string, runId: string) {
    const o = this.opened.get(chatId);
    return o?.runId === runId ? o.at : this.now();
  }
  /** The asker asked this stop. */
  stopping(chatId: string) {
    this.stops.add(chatId);
  }
  /** Who stopped a job's turn: its asker, or the person on this Computer. */
  stoppedBy(chatId: string): string {
    return this.stops.delete(chatId) ? "asker" : "person";
  }

  private now() {
    return this.host.now?.() ?? Date.now();
  }

  /** For an engine which attaches Orchestra after Connect. */
  enablePlans(awaiting: NonNullable<JobsHost["awaitingSynthesis"]>) {
    this.host.awaitingSynthesis = awaiting;
    const table = this.table;
    if (table && !table.served().includes("peer.job.plan.state")) {
      const verbs = PEER_JOB_PLAN_VERBS;
      const start = verbs["peer.job.plan.start"], send = verbs["peer.job.plan.send"], state = verbs["peer.job.plan.state"];
      table.register("peer.job.plan.start", { schema: start.ask, answer: start.answer, gate: "jobs",
        handle: (body, asker) => this.start(body, asker) });
      table.register("peer.job.plan.send", { schema: send.ask, answer: send.answer, gate: "jobs",
        handle: (body, asker) => this.send(body, asker) });
      table.register("peer.job.plan.state", { schema: state.ask, answer: state.answer,
        handle: (body, asker) => this.serial(asker.pin + "\0" + body.delegationId, () => this.planState(body, asker)) });
    }
  }

  /** The four verbs in the road's table: start and send behind the jobs switch, state and stop never. */
  register(table: PeerTable) {
    this.table = table;
    if (this.host.awaitingSynthesis) this.enablePlans(this.host.awaitingSynthesis);
    // Each with its declared answer: the road's table never sends one that does not read
    // (`answer-invalid`, said in this Computer's log), after the verb RAN: its asker asks the state.
    table.register("peer.job.start", { schema: peerJobStartSchema, answer: peerJobStartAnswerSchema, gate: "jobs", handle: (body, asker) => this.start(body, asker) });
    table.register("peer.job.state", { schema: peerJobStateSchema, answer: peerJobStateAnswerSchema, handle: (body, asker) => this.state(body.delegationId, body.afterSeq, asker) });
    table.register("peer.job.send", { schema: peerJobSendSchema, answer: peerJobSendAnswerSchema, gate: "jobs", handle: (body, asker) => this.send(body, asker) });
    table.register("peer.job.stop", { schema: peerJobStopSchema, answer: peerJobStopAnswerSchema, handle: (body, asker) => this.stop(body.delegationId, asker) });
  }

  /**
   * At the core's start: a job whose turn a quit or a crash cut is taken up again (at most
   * `RESUME_MAX` times in `RESUME_WINDOW_MS`), else that turn becomes its report; words that waited
   * for a turn's end are sent.
   */
  /** Whether this Computer runs a job for another (a chat with an origin): only then has `init` work. */
  any() {
    for (const c of this.host.conversations.values()) if (c.jobOrigin && !c.botDeletedAt) return true;
    return false;
  }

  async init() {
    for (const c of [...this.host.conversations.values()]) {
      if (!c.jobOrigin || c.botDeletedAt) continue;
      try {
        await this.recover(c.id);
      } catch {
        /* the job stays as it is; its asker reads its state */
      }
    }
  }

  close() {
    this.closed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
  alive() {
    return { timers: this.timers.size };
  }

  // ── Who asks, which job ──────────────────────────────────────────────────────────────────────

  private jobOf(delegationId: string, asker: PeerAsker): Conversation | undefined {
    let other: Conversation | undefined;
    for (const c of this.host.conversations.values()) {
      if (c.jobOrigin?.delegationId !== delegationId) continue;
      if (c.jobOrigin.askingPin === asker.pin) return c;
      other = c;
    }
    // A job of that id from ANOTHER Computer is not this one's to see or touch.
    if (other) throw new PeerRefused("not-yours", "Quel lavoro non è stato chiesto da questo Computer.");
    return undefined;
  }
  private jobsFrom(pin: string) {
    return [...this.host.conversations.values()].filter((c) => c.jobOrigin?.askingPin === pin && !c.botDeletedAt);
  }
  private serial<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(work);
    this.locks.set(key, next);
    return next.finally(() => {
      if (this.locks.get(key) === next) this.locks.delete(key);
    });
  }

  // ── The job's state ──────────────────────────────────────────────────────────────────────────

  private record(c: Conversation): JobRecord {
    const job = c.job ?? { reports: [], sends: [] };
    const plan = ownerPlan(job);
    return plan && !job.plan ? { ...job, plan } : job;
  }

  /** Where the job stands, from its chat: at work, waiting for the person, or as its last report says. */
  stateOf(c: Conversation): JobState {
    const job = this.record(c);
    const last = job.reports.at(-1);
    // A turn of the person's own after the job concluded (B1) is no work of the job's: its row stays.
    const opened = this.opened.get(c.id);
    const live = this.host.running(c.id);
    const run = live && !(opened?.runId === live.runId && !opened.asked) ? live : undefined;
    const asked = run ? this.host.asked(c.id) : undefined;
    let phase: DelegationPhase, since: number;
    if (run) {
      phase = asked ? "waitingForPerson" : "working";
      since = Math.max(asked?.since ?? run.startedAt, (last?.at ?? 0) + 1);
    } else if (job.stopped !== undefined && job.stopped >= (last?.at ?? 0)) {
      phase = "stopped";
      since = job.stopped;
    } else if (job.plan?.pendingInputs.length && (last || job.cut)) {
      phase = "working";
      since = last?.at ?? c.jobOrigin!.at;
    } else if (!last) {
      phase = "accepted";
      since = c.jobOrigin!.at;
    } else {
      phase = last.status === "completed" ? "done" : last.status === "failed" ? "failed" : "stopped";
      since = last.at;
    }
    return {
      delegationId: c.jobOrigin!.delegationId,
      jobChatId: c.id,
      title: scrubSecrets(c.title ?? "").slice(0, DELEGATION_LIMITS.title),
      phase,
      since,
      lastSeq: last?.seq ?? 0,
      ...(job.usage ? { usage: job.usage } : {}),
      ...(asked ? { asked } : {}),
    };
  }

  /** A job's chat changed: its asker's stream is told once per change (state only, never a report's text). */
  changed(chatId: string) {
    if (this.closed || !this.table || this.timers.has(chatId)) return;
    const timer = setTimeout(() => {
      this.timers.delete(chatId);
      const c = this.host.conversations.get(chatId);
      if (!c?.jobOrigin || this.closed) return;
      const state = this.stateOf(c);
      const json = JSON.stringify(state);
      if (this.pushed.get(chatId) === json) return;
      this.pushed.set(chatId, json);
      try {
        // Titles can be derived from the prompt. A plan push is a wake signal only.
        this.table!.push(c.jobOrigin.askingPin, PEER_JOB_PUSH, this.record(c).plan ? { ...state, title: "" } : state);
      } catch {
        /* its asker reads the state */
      }
    }, 20);
    timer.unref?.();
    this.timers.set(chatId, timer);
  }

  // ── The turn's end: ONE report, in the group that writes the end ─────────────────────────────

  /**
   * The record of a job chat at its turn's end, with that turn's report: what the engine passes to
   * its `endTurn` (one transaction). A turn the quit itself cut is no report: it is taken up at the
   * next start (`init`). Pure: nothing is awaited or written here.
   */
  atTurnEnd(
    record: Conversation,
    end: { turnId: string; runId: string; status: "completed" | "failed" | "interrupted"; startedAt: number; at: number; quit: boolean; reason?: string; failure?: { class: string; message?: string; resetsAt?: number }; fresh?: { provider: string; history?: boolean }; usage?: JobUsage },
  ): Conversation {
    if (!record.jobOrigin) return record;
    const job = this.record(record);
    // The person's own turn after the job concluded (B1): no result, no cut to take up, the job as it was.
    const own = this.opened.get(record.id);
    if (own?.runId === end.runId && !own.asked) {
      this.ownEnded.add(record.id);
      return record;
    }
    if (job.plan && !job.plan.pendingInputs.length) return record;
    if (end.quit) return { ...record, job: { ...job, cut: { turnId: end.turnId, runId: end.runId, startedAt: end.startedAt } } };
    if (job.reports.some((r) => r.turnId === end.turnId)) return record;
    const seq = (job.reports.at(-1)?.seq ?? 0) + 1;
    const opened = this.opened.get(record.id);
    // No quiet result any more (B1): a turn that reports is the job's. The field stays readable for older owners.
    const resumed = opened?.runId === end.runId && !!opened.resumed;
    const report: JobReportMeta = {
      seq,
      turnId: end.turnId,
      runId: end.runId,
      status: end.status,
      startedAt: end.startedAt,
      at: Math.max(end.at, (job.reports.at(-1)?.at ?? 0) + 1),
      ...(end.reason ? { reason: end.reason } : {}),
      ...(end.failure ? { failure: end.failure } : {}),
      ...(end.fresh ? { freshSession: end.fresh } : {}),
      ...(resumed ? { resumed: true as const } : {}),
    };
    const { cut: _cut, ...rest } = job;
    if (job.plan) {
      const waiting = end.status === "completed" && !!this.host.awaitingSynthesis?.(record.id);
      rest.plan = finishPlanTurn(job.plan, report, waiting);
      // A crash after admission can leave the consumed queue row alongside the result.
      rest.queued = job.queued?.filter(q => q.input?.inputId !== job.plan!.pendingInputs[0]!.inputId);
    }
    return { ...record, job: { ...rest, reports: [...job.reports, report].slice(-REPORTS_KEPT), ...(end.usage ? { usage: end.usage } : {}) } };
  }

  /** After a turn's end: words that waited for it are sent, and the asker is told. */
  async turnEnded(chatId: string) {
    const c = this.host.conversations.get(chatId);
    if (!c?.jobOrigin) return;
    this.changed(chatId);
    if (c.job?.plan) await this.serial(c.jobOrigin.askingPin + "\0" + c.jobOrigin.delegationId, () => this.drain(chatId)).catch(() => {});
    else await this.drain(chatId).catch(() => {});
  }

  /** What it used, read after its turn: kept on its record for the asker (never estimated). */
  async counted(chatId: string) {
    const c = this.host.conversations.get(chatId);
    if (!c?.jobOrigin) return;
    // After a turn of the person's own (B1): the job's row does not move.
    if (this.ownEnded.delete(chatId)) return;
    const usage = await this.host.usage(chatId, c.jobOrigin.at).catch(() => undefined);
    const now = this.host.conversations.get(chatId);
    if (!usage || !now) return;
    const job = this.record(now);
    if (JSON.stringify(job.usage) === JSON.stringify(usage)) return;
    this.host.write({ ...now, job: { ...job, usage } });
    this.changed(chatId);
  }

  /** The job's words not sent yet (its turn was at work): sent in order, each by its own id. */
  private async drain(chatId: string) {
    const c = this.host.conversations.get(chatId);
    const queued = c?.job?.queued ?? [];
    for (const q of queued) {
      const current = this.host.conversations.get(chatId);
      if (!current || this.host.running(chatId)) return;
      const plan = this.record(current).plan;
      if (plan && (plan.awaitingSynthesis || plan.pendingInputs[0]?.inputId !== q.input?.inputId)) return;
      const how = await this.host.queue(chatId, q.id, q.text);
      if (how !== "sent") return;
      const now = this.host.conversations.get(chatId)!;
      this.host.write({ ...now, job: { ...this.record(now), queued: (now.job?.queued ?? []).filter((x) => x.id !== q.id) } });
      await this.host.flush();
    }
  }

  private async recover(chatId: string) {
    const c = this.host.conversations.get(chatId)!;
    const job = this.record(c);
    const last = await this.host.lastTurn(chatId);
    const reported = new Set(job.reports.map((r) => r.turnId));
    // A turn a crash cut (no `cut` written) is the job's only if it would have reported (B1): the job
    // still open when it started (no result yet), or the asker's own words. Never the person's own.
    const fromQueue = !!last?.inputQueueId && !!this.askersWords(chatId, last.inputQueueId);
    const jobs = job.plan
      ? job.plan.pendingInputs.length > 0 && (!!job.plan.awaitingSynthesis || fromQueue)
      : !job.reports.length || fromQueue;
    const cut = job.cut ?? (last && jobs && !reported.has(last.id) && last.status !== "running" ? { turnId: last.id, runId: last.runId, startedAt: last.startedAt } : undefined);
    if (cut && !this.host.running(chatId)) {
      const recent = (job.resumed ?? []).filter((at) => this.now() - at < RESUME_WINDOW_MS);
      if (recent.length < RESUME_MAX) {
        this.host.write({ ...c, job: { ...job, resumed: [...recent, this.now()] } });
        await this.host.flush();
        this.resuming.add(chatId);
        if (await this.host.resume(chatId).catch(() => false)) return;
        this.resuming.delete(chatId);
      }
      // Not taken up: that turn is its report, cut by a restart.
      const now = this.host.conversations.get(chatId)!;
      this.host.write(this.atTurnEnd(now, { turnId: cut.turnId, runId: cut.runId, status: "interrupted", startedAt: cut.startedAt, at: this.now(), quit: false, reason: "restart" }));
      await this.host.flush();
      this.changed(chatId);
      if (job.plan) await this.drain(chatId);
      return;
    }
    if (job.plan?.awaitingSynthesis && !this.host.running(chatId) && this.host.awaitingSynthesis?.(chatId) === false) {
      await this.synthesisInterrupted(chatId);
      return;
    }
    await this.drain(chatId);
  }

  /** A synthesis wake became impossible, e.g. its children were stopped on the owner. */
  async synthesisInterrupted(chatId: string) {
    const c = this.host.conversations.get(chatId);
    const plan = c?.job?.plan, last = plan?.unacked.at(-1);
    if (!c || !plan?.awaitingSynthesis || this.host.running(chatId)) return;
    const turnId = derivedId(plan.awaitingSynthesis.inputId, "interrupted");
    this.host.write(this.atTurnEnd(c, { turnId, runId: last?.runId ?? turnId, status: "interrupted",
      reason: "synthesis", startedAt: last?.startedAt ?? this.now(), at: this.now(), quit: false }));
    await this.host.flush();
    await this.turnEnded(chatId);
  }

  // ── The verbs ────────────────────────────────────────────────────────────────────────────────

  private async start(body: ReturnType<typeof peerJobStartSchema.parse> | PeerJobPlanStart, asker: PeerAsker): Promise<PeerJobStartAnswer> {
    return this.serial(asker.pin + "\0" + body.delegationId, () => this.serial("capacity:" + asker.pin, () => this.serial("birth:" + body.delegationId, async () => {
      const input = "generation" in body ? body : undefined;
      const found = this.jobOf(body.delegationId, asker);
      if (found) {
        const plan = this.record(found).plan;
        if ((input || plan) && found.jobOrigin!.askingChatId !== body.askingChatId)
          throw new PeerRefused("not-yours", "Different origin.");
        checkPlanInput(plan, input, true);
        // Asked again (a lost answer, a restart): the same job, its first words sent if a crash cut them.
        await this.drain(found.id).catch(() => {});
        return { ...this.stateOf(this.host.conversations.get(found.id)!), created: false };
      }
      if (input && input.generation !== 1) throw new PeerRefused("refused", "First generation required.");
      const stoppedAt = this.tombstones.get(asker.pin)?.get(body.delegationId);
      if (stoppedAt !== undefined && this.now() - stoppedAt < TOMBSTONE_MS)
        throw jobRefused("stopped", "Questo lavoro è stato fermato prima che arrivasse: non è stato avviato.");
      const open = this.jobsFrom(asker.pin).filter((c) => {
        const phase = this.stateOf(c).phase;
        return phase === "accepted" || phase === "working" || phase === "waitingForPerson";
      });
      if (open.length >= DELEGATION_LIMITS.jobsAtOnce)
        throw new PeerRefused("busy", `Ci sono già ${DELEGATION_LIMITS.jobsAtOnce} lavori di quel Computer al lavoro qui.`, { bound: DELEGATION_LIMITS.jobsAtOnce });
      const selection = await this.selection(body.selection);
      // Its place: exactly what this Computer's catalogue offers for a job, decided before anything is made.
      let place: { cwd: string; identity: string } | null;
      try {
        place = await this.host.place(body.place?.project);
      } catch (error) {
        throw jobRefused("place", error instanceof Error ? error.message : "Questo Computer non offre quella cartella per un lavoro da un altro Computer.");
      }
      // Shaped at its birth (F4): the sidebar and notifications never get the raw one.
      const title = shapeForeign(body.title ?? body.task, 72) || "Lavoro affidato";
      const origin: JobOriginMark = {
        askingPin: asker.pin,
        askingChatId: body.askingChatId,
        delegationId: body.delegationId,
        askingName: shapeForeign(asker.name, DELEGATION_LIMITS.name),
        askingTitle: shapeForeign(body.askingTitle, DELEGATION_LIMITS.title),
        at: this.now(),
      };
      // The first words, the task with one line that says who asked: queued in the record that makes
      // the chat (ONE write: a crash leaves nothing, and the start is asked again, or the chat with its
      // words waiting, which the drain at the next start sends), then sent through the Outbox by an id.
      const first = { ...(input ? { planSeed: planSeed(input), input: inputOf(input) } : {}), id: derivedId(asker.pin, body.delegationId, "first"), text: `${firstLine(origin.askingName, origin.askingTitle)}\n\n${body.task}` };
      let c: Conversation;
      try {
        // The asker's permission level (an older asker sends none: «ask»), adapted to this provider as
        // Orchestra adapts a starter's; changeable afterwards from the job chat's picker, as any chat's.
        const permissions = this.host.permissionsAt(body.permissionMode ?? "ask", selection.provider);
        c = await this.host.launch({ launchId: derivedId(asker.pin, body.delegationId, "chat"), title, cwd: place?.cwd ?? null, ...(place ? { place: place.identity } : {}), permissions, provider: selection.provider, ...(selection.model ? { selection: { provider: selection.provider, model: selection.model, effort: selection.effort } } : {}), origin, first });
      } catch (error) {
        if (error instanceof PeerRefused) throw error;
        if (body.place) throw jobRefused("place", error instanceof Error ? error.message : "Questa cartella non è ammessa per un lavoro da un altro Computer.");
        throw error;
      }
      await this.drain(c.id).catch(() => {});
      this.changed(c.id);
      return { ...this.stateOf(this.host.conversations.get(c.id)!), created: true };
    })));
  }

  /** A selection the asker named, against what this Computer offers; none: its saved default. */
  private async selection(named?: { provider: string; model?: string; effort?: string }) {
    // Only providers that run jobs (`jobRunner`): the offer as the catalogue says it.
    const offered = offerForJobs(await this.host.offered());
    const refuse = () =>
      jobRefused("selection", `Questo Computer non offre quel provider, modello o sforzo per un lavoro. Per i lavori offre: ${offeredWords(offered)}.`.slice(0, 1000), { offered });
    // A provider Cadrega does not run: said with its reason and what is offered.
    const cannot = (provider: string, why: string, saved: boolean) =>
      jobRefused(
        "selection",
        `${saved ? `Il provider predefinito di questo Computer è ${providerLabel(provider)}, ma i` : "I"} lavori su questo Computer non possono usare ${providerLabel(provider)}: ${why}. Nomina un provider che questo Computer offre per i lavori: ${offeredWords(offered)}.`.slice(0, 1000),
        { offered },
      );
    if (named) {
      const runner = jobRunner(named.provider);
      if (!runner.runs) throw cannot(named.provider, runner.why, false);
    }
    if (!named) {
      const d = offered.defaultSelection;
      // No selection named: this Mac's chat default, as an ordinary chat would (the owner's change of
      // course); on a provider Cadrega does not run, refused rather than switched silently.
      const runner = d ? jobRunner(d.provider) : undefined;
      if (d && runner && !runner.runs) throw cannot(d.provider, runner.why, true);
      // A default that names no model is its provider's own default here (empty: the chat's provider default).
      if (d && this.host.available(d.provider)) return { provider: d.provider, model: d.model ?? "", effort: d.effort ?? "" };
      const p = offered.providers.find((x) => this.host.available(x.provider));
      if (!p) throw refuse();
      return { provider: p.provider, model: "", effort: "" };
    }
    const p = offered.providers.find((x) => x.provider === named.provider);
    // Not usable here at all (not installed, not signed in): said so, with what IS offered.
    if (!p || !this.host.available(p.provider))
      throw jobRefused("selection", `Su questo Computer ${providerLabel(named.provider)} non si può usare per un lavoro: non è installato o non ha un accesso. Per i lavori offre: ${offeredWords(offered)}.`.slice(0, 1000), { offered });
    if (!named.model) {
      const d = offered.defaultSelection?.provider === p.provider ? offered.defaultSelection : undefined;
      // An effort named with no model (F6, decided by the conductor) is checked against the efforts of
      // the model that will really run, this provider's default here; none known to check it: refused.
      if (named.effort) {
        const runs = d?.model ? p.models.find((x) => x.model === d.model) : undefined;
        if (!runs || !runs.efforts.includes(named.effort)) throw refuse();
      }
      return { provider: p.provider, model: d?.model ?? "", effort: named.effort ?? d?.effort ?? "" };
    }
    const m = p.models.find((x) => x.model === named.model);
    if (!m) throw refuse();
    if (named.effort && !m.efforts.includes(named.effort)) throw refuse();
    return { provider: p.provider, model: m.model, effort: named.effort ?? "" };
  }

  private async planState(body: PeerJobPlanStateAsk, asker: PeerAsker): Promise<PeerJobPlanStateAnswer> {
    const c = this.jobOf(body.delegationId, asker);
    if (!c) throw new PeerRefused("not-found", "Unknown job.");
    const job = this.record(c), state = this.stateOf(c);
    let plan = job.plan;
    if (!plan || body.ackedThrough > state.lastSeq) throw new PeerRefused("refused", "Invalid plan prefix.");
    const ackedThrough = Math.max(plan.ackedThrough, body.ackedThrough);
    const fingerprint = createHash("sha256").update(JSON.stringify(state)).digest("hex");
    if (ackedThrough > plan.ackedThrough || fingerprint !== plan.fingerprint) {
      plan = { ...plan, fingerprint, revision: plan.revision + 1, ackedThrough,
        unacked: plan.unacked.filter(r => r.seq > ackedThrough) };
      this.host.write({ ...c, job: { ...job, plan } });
      await this.host.flush();
    }
    const reports: PeerJobPlanStateAnswer["reports"] = [];
    let bytes = 0;
    for (const { runId, ...meta } of plan.unacked) {
      if (meta.seq <= body.afterSeq) continue;
      if (reports.length === DELEGATION_LIMITS.reportsPerRead) break;
      // A failed journal read must not be interpreted as an empty successful result.
      const text = meta.reason === "synthesis" ? "" : this.host.planAnswer
        ? await this.host.planAnswer(c.id, runId, meta.status)
        : await this.host.answer(c.id, runId, meta.status);
      if (text === undefined || (!this.host.planAnswer && !text && meta.status === "completed"))
        throw new PeerRefused("refused", "Report body unavailable.");
      const report = maskPlanReport({ ...meta, text });
      const size = jobReportBytes(report);
      if (bytes + size > DELEGATION_LIMITS.stateBytes) break;
      reports.push(report);
      bytes += size;
    }
    return { ...state, revision: plan.revision, settledGeneration: plan.settledGeneration,
      firstAvailableSeq: plan.unacked[0]?.seq ?? state.lastSeq + 1, pendingInputs: plan.pendingInputs,
      sends: job.sends, reports, ...((reports.at(-1)?.seq ?? body.afterSeq) < state.lastSeq ? { more: true } : {}) };
  }

  private async state(delegationId: string, afterSeq: number, asker: PeerAsker): Promise<PeerJobStateAnswer> {
    const c = this.jobOf(delegationId, asker);
    if (!c) throw new PeerRefused("not-found", "Questo Computer non ha quel lavoro.");
    if (this.record(c).plan) throw new PeerRefused("refused", "Plan state required.");
    const state = this.stateOf(c);
    const reports: JobReport[] = [];
    let bytes = 0,
      more = false;
    for (const meta of this.record(c).reports) {
      if (meta.seq <= afterSeq) continue;
      if (reports.length >= DELEGATION_LIMITS.reportsPerRead) {
        more = true;
        break;
      }
      // What goes to another Computer's core is MASKED (F3.1, one rule for this delivery, as
      // peer.history.read): the report's text before it is cut, and its failure's words.
      const text = scrubSecrets(await this.host.answer(c.id, meta.runId, meta.status).catch(() => ""));
      const { runId: _r, ...kept } = meta;
      const masked = kept.failure?.message ? { ...kept, failure: { ...kept.failure, message: scrubSecrets(kept.failure.message) } } : kept;
      const report = cutReportText({ ...masked, text });
      const size = jobReportBytes(report);
      // Paged by bytes: one report at least (each fits alone), then as many as fit.
      if (reports.length && bytes + size > DELEGATION_LIMITS.stateBytes) {
        more = true;
        break;
      }
      reports.push(report);
      bytes += size;
    }
    return { ...state, reports, ...(more ? { more: true as const } : {}), sends: (this.record(c).sends ?? []).slice(-DELEGATION_LIMITS.sendsKept) };
  }

  private async send(body: ReturnType<typeof peerJobSendSchema.parse> | PeerJobPlanSend, asker: PeerAsker) {
    return this.serial(asker.pin + "\0" + body.delegationId, () => this.serial("capacity:" + asker.pin, async () => {
      const input = "generation" in body ? body : undefined;
      const c = this.jobOf(body.delegationId, asker);
      if (!c) throw new PeerRefused("not-found", "Questo Computer non ha quel lavoro.");
      const job = this.record(c);
      const duplicate = checkPlanInput(job.plan, input, false);
      if (duplicate) return { ...this.stateOf(c), duplicate: true as const };
      if (job.plan && ["done", "stopped", "failed"].includes(this.stateOf(c).phase) &&
          this.jobsFrom(asker.pin).filter(x => ["working", "accepted", "waitingForPerson"].includes(this.stateOf(x).phase)).length >= DELEGATION_LIMITS.jobsAtOnce)
        throw new PeerRefused("busy", "Too many active jobs.");
      if (job.sends.includes(body.sendId) || job.queued?.some((q) => q.id === derivedId(asker.pin, body.delegationId, "send", body.sendId)))
        return { ...this.stateOf(c), duplicate: true as const };
      const entry = { ...(input ? { input: inputOf(input) } : {}), id: derivedId(asker.pin, body.delegationId, "send", body.sendId), text: `${firstLine(c.jobOrigin!.askingName, c.jobOrigin!.askingTitle)}\n\n${body.text}` };
      // Taken: remembered with the words that wait for their turn, in one write (a stop before is over).
      const { stopped: _stopped, ...kept } = job;
      this.host.write({ ...c, job: { ...kept, ...(job.plan && input ? { plan: enqueueInput(job.plan, input) } : {}), sends: [...job.sends, body.sendId].slice(-DELEGATION_LIMITS.sendsKept), queued: [...(job.queued ?? []), entry] } });
      await this.host.flush();
      await this.drain(c.id).catch(() => {});
      this.changed(c.id);
      return this.stateOf(this.host.conversations.get(c.id)!);
    }));
  }

  private async stop(delegationId: string, asker: PeerAsker): Promise<PeerJobStopAnswer> {
    return this.serial(`${asker.pin}\u0000${delegationId}`, async () => {
      const c = this.jobOf(delegationId, asker);
      if (!c) {
        // Its start never arrived (or is on its way): it will make nothing.
        // Its own asker's record, bounded for that asker alone: another Computer's stops never evict it.
        let mine = this.tombstones.get(asker.pin);
        if (!mine) this.tombstones.set(asker.pin, (mine = new Map()));
        mine.delete(delegationId);
        mine.set(delegationId, this.now());
        for (const [id, at] of mine) if (this.now() - at > TOMBSTONE_MS) mine.delete(id);
        while (mine.size > TOMBSTONES) mine.delete(mine.keys().next().value!);
        return { stop: "gone" };
      }
      // Words still waiting for a turn will not open one; with no turn at work, the job is stopped as of now.
      const privateTurn = this.opened.get(c.id);
      if (this.record(c).plan && privateTurn && !privateTurn.asked && this.host.running(c.id)?.runId === privateTurn.runId) {
        const job = this.record(c);
        if (job.queued?.length) {
          this.host.write({ ...c, job: { ...job, queued: [], stopped: Math.max(this.now(), (job.reports.at(-1)?.at ?? 0) + 1),
            plan: { ...job.plan!, revision: job.plan!.revision + 1, pendingInputs: [] } } });
          await this.host.flush();
        }
        return { stop: "gone", state: this.stateOf(this.host.conversations.get(c.id)!) };
      }
      const at = this.host.running(c.id) ? undefined : this.now();
      if (c.job?.queued?.length || at !== undefined) {
        const now = this.host.conversations.get(c.id)!;
        const job = this.record(now);
        const ended = !this.host.running(c.id) && !["accepted", "working"].includes(this.stateOf(now).phase);
        if (job.plan) {
          const pendingInputs = at === undefined ? job.plan.pendingInputs.slice(0, 1) : [];
          const plan = { ...job.plan, revision: job.plan.revision + 1, pendingInputs, awaitingSynthesis: undefined };
          this.host.write({ ...now, job: { ...job, plan, cut: undefined, queued: [],
            ...(at !== undefined && !ended ? { stopped: Math.max(at, (job.reports.at(-1)?.at ?? 0) + 1) } : {}) } });
        } else {
          this.host.write({ ...now, job: { ...job, queued: [], ...(at !== undefined && !ended ? { stopped: Math.max(at, (job.reports.at(-1)?.at ?? 0) + 1) } : {}) } });
        }
        await this.host.flush();
      }
      const stop = await this.host.stop(c.id);
      this.changed(c.id);
      return { stop, state: this.stateOf(this.host.conversations.get(c.id)!) };
    });
  }
}
