import {
  checkPlanStart, checkTarget, composeRemoteTask, preflightRemoteTask, reducedMode, resultReference, RemotePlanError,
  type BoundRequest, type RemotePlanBridge, type RemoteReportStore, type Settlement,
} from "./delegations-plan";
import { maskPlanReport } from "./jobs-plan";
import { matchesResult, newRemoteRef } from "./orchestra-remote";
import type { RemoteView } from "./work-compose";
import { randomUUID } from "node:crypto";
import { scrubSecrets } from "../../shared/src/secrets";
import {
  knownFields, remoteRefSchema, remoteBindingSchema, placementSchema, peerJobPlanStartAnswerSchema, peerJobPlanSendSchema,
  peerJobPlanSendAnswerSchema, peerJobPlanStateAnswerSchema, type RemoteRef, type ResultRef, type RemoteBinding,
  type PlanJobReport, type PeerJobPlanStateAnswer,
  shapeForeign,
  notPairedThereWords,
  COMPUTERS_TOOL_INPUTS,
  COMPUTERS_TOOLS,
  type ComputersTool,
  DELEGATION_LIMITS,
  DELEGATION_OPEN_PHASES,
  JOB_REFUSALS,
  PEER_CATALOG,
  SubjectRefusal,
  computerForJobs,
  delegationKeeps,
  delegationRow,
  delegationStopSubjectOf,
  jobRefusalDetailSchema,
  type JobRefusalDetail,
  keptComputers,
  peerCatalogSchema,
  peerJobChangedSchema,
  peerJobSendAnswerSchema,
  peerJobStartAnswerSchema,
  peerJobStateAnswerSchema,
  peerJobStopAnswerSchema,
  sameDelegationStopSubject,
  type ComputerForJobs,
  type Conversation,
  type Delegation,
  type DelegationList,
  type DelegationPhase,
  type DelegationStopAnswer,
  type DelegationStopSubject,
  type JobRefusalCode,
  type JobReport,
  type JobState,
  type PeerAnswer,
  type PeerCatalog,
  type PeerPush,
  type PeerReach,
} from "@cadrega/contracts";
import type { PeerAsking } from "./peer-road";
import type { OutsideReport, OutsideWork } from "./orchestra";

/**
 * Delivery 4, WORK ENTRUSTED TO ANOTHER COMPUTER, the ASKING side (contracts/src/delegation.ts).
 *
 * The delegation is this core's, on the asking chat (`Conversation.delegations`), written by this
 * module alone (the engine's `writeDelegations`). Its id is on disk before anything is dialled. The
 * FOLLOWER reads the job's state from its Computer: while both are up, by its pushes; at the start
 * and at every return of reach, by `peer.job.state` for every delegation not fully delivered. The
 * reports are delivered by ORCHESTRA's pipeline (this is its `OutsideWork`): into the asker's next
 * turn, or a turn opened for them, under its rules for a busy, stopped, failed, gone or too-often
 * woken asker, each with its `deliveredSeq` in the transaction of the message. The link is told
 * which Computers to keep (`keptComputers`, the one predicate).
 *
 * Words: the agent's are English (as Orchestra's), each message begins `[Lavoro affidato a «…»: …]`;
 * the person's words are the pages' (this module gives states and times).
 */

/** What the asking core gives this module. */
export interface DelegationsHost {
  planReports?: RemoteReportStore;
  /** The host checks both tool grants, the feature flag and any pause before a new operation. */
  planAllowed?(chatId: string): boolean;
  /** tell:end is held until the scheduler releases the score. */
  planDelivery?(chatId: string, scoreId: string): boolean;
  conversations: ReadonlyMap<string, Conversation>;
  /** A chat's permission level as Orchestra reads a starter's (orchestra.ts `starterMode`): what a job it entrusts takes. */
  permissionLevel(chatId: string): import("@cadrega/contracts").PermissionMode;
  /** Writes a chat's delegations (the engine's `writeDelegations`: the one writer). */
  write(c: Conversation): void;
  flush(): Promise<void>;
  closing(): boolean;
  /** `delegation.changed` to the windows. */
  changed(conversationId: string, revision: number): void;
  /** The Computers paired with this one, by this Computer's own pairing (never itself). */
  computers(): Promise<Array<{ pin: string; name: string }>>;
  /** Whether a chat's agent may entrust work: Connect on, not a group, not itself a job from afar. */
  now?(): number;
  /** One line to this core's log (never a body, never a secret). */
  log?(line: string): void;
}

/** What `job_start` and the others answer the agent: a job, or a refusal in words. */
export type ToolAnswer = Record<string, unknown>;

/** Not reached: `unreachable` since when, `old`, or the other Computer's own refusal. */
class Refusal extends Error {
  constructor(
    readonly code: JobRefusalCode | "unreachable" | "unknown" | "fields" | "too-large" | "timeout" | "refused",
    message: string,
    readonly detail?: unknown,
  ) {
    super(message);
  }
}

const STARTED_OR_LATER = new Set<DelegationPhase>(["accepted", "working", "waitingForPerson", "done", "failed", "stopped"]);
/** A state read that failed is asked again after these (while that Computer is kept), never more often. */
const RETRY_MS = [2_000, 10_000, 30_000, 60_000];
/** The pages' clip of a report in the chat (as Orchestra's rows). */
const SHOWN_CHARS = 4_000;

/** A catalogue that answered but does not read here: said as likely, with what the person can do. */
export const catalogUnreadableWords = (name: string) =>
  `${name} è raggiungibile, ma quello che offre per un lavoro non si legge da qui: probabilmente le due versioni di Cadrega sono diverse. Aggiorna Cadrega su questo Mac e su ${name}.`;
/**
 * The road's `refused` / `answer-invalid`: that Computer RAN the request but did not send its answer
 * (it would not read by its own contract). Said as likely, with what the person can do; the call is
 * taken as `unknown` (its state is asked), never as a failure.
 */
export const answerInvalidWords = (name: string) =>
  `${name} ha ricevuto la richiesta, ma la sua risposta non si legge: probabilmente le due versioni di Cadrega sono diverse. Cadrega ne chiede lo stato da sola; aggiorna Cadrega su questo Mac e su ${name}.`;
/** How often the line of an unreadable catalogue is said again for one Computer. */
const CATALOG_LINE_MS = 10 * 60_000;

/**
 * The road's `not-paired-there` said to the agent: the ONE sentence of the contracts
 * (peer.ts `notPairedThereWords`: as likely, what the person can do there, the Computer's name only),
 * then this piece's own words of context after it: nothing entrusted, or the job that stays followed.
 */
const notPairedStart = (name: string) => `${notPairedThereWords(name)} Non è stato affidato niente.`;
const notPairedJob = (name: string, title?: string) =>
  `${notPairedThereWords(name)} Il lavoro${title ? ` «${title}»` : ""} resta seguito: quello che deve ancora arrivare arriva quando lo abbini di nuovo.`;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
const span = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60} min`;
};

/** A refusal of the road or of the verb as the row and the tool keep it. */
function refusalOf(answer: Extract<PeerAnswer, { ok: false }>): { code: JobRefusalCode | null; words: string; detail?: unknown } {
  const r = answer.refusal as typeof answer.refusal & { reason?: string; detail?: unknown };
  if (r.code === "refused" && r.reason && (JOB_REFUSALS as readonly string[]).includes(r.reason))
    return { code: r.reason as JobRefusalCode, words: r.words, ...(r.detail !== undefined ? { detail: r.detail } : {}) };
  if ((JOB_REFUSALS as readonly string[]).includes(r.code)) return { code: r.code as JobRefusalCode, words: r.words };
  return { code: null, words: r.words };
}

/** The other side's own words for the agent (point 5): masked, shaped, in a field that says whose they are. */
function saidThere(words: unknown): { said_there?: string } {
  const shaped = shapeForeign(scrubSecrets(typeof words === "string" ? words : ""), 1000);
  return shaped ? { said_there: shaped } : {};
}
/** What a Computer offers for jobs, from a refusal's detail, in shaped words: «claude (opus, sonnet); demo». */
function offeredForAgent(offered: JobRefusalDetail["offered"]): string {
  const list = (offered?.providers ?? []).slice(0, 16).map((p) => {
    const models = p.models.slice(0, 12).map((m) => shapeForeign(m.model, 200)).filter(Boolean);
    return `${shapeForeign(p.provider, 40)}${models.length ? ` (${models.join(", ")}${p.models.length > 12 ? ", …" : ""})` : ""}`;
  });
  return list.join("; ") || "nothing it says";
}

export class Delegations implements OutsideWork, RemotePlanBridge {
  private notified = new Map<string, string>();
  private settlements = new Set<Settlement>();
  private sending = new Map<string, Promise<unknown>>();
  private acknowledged = new Map<string, number>();
  private dispatching = new Map<string, Promise<Delegation>>();
  private asking?: PeerAsking;
  private unsubscribe: Array<() => void> = [];
  /** Reports read from their Computer and not yet in the chat, by delegation. Never stored: read again after a restart. */
  private fetched = new Map<string, JobReport[]>();
  /** The newest state applied, by delegation (its Computer's `since` and `lastSeq`): an older push never moves it back. */
  private known = new Map<string, { since: number; lastSeq: number }>();
  /** One follow at a time per delegation. */
  /** The one follow at work per delegation, and whether another was asked while it ran (N3). */
  private following = new Map<string, { again: boolean; done: Promise<void> }>();
  private retries = new Map<string, { timer: NodeJS.Timeout; n: number }>();
  /** Each Computer's catalog as last read: what `computers_list` says of it. */
  private catalogs = new Map<string, { at: number; catalog: PeerCatalog | "old" | "unreadable" }>();
  /** When the line of an unreadable catalogue was last said, by Computer. */
  private catalogLines = new Map<string, number>();
  private waiters = new Set<{ chat: string; ready(): boolean; resolve(): void }>();
  private revision = Date.now();
  /** Computers whose host no longer knows this Mac, since when: cleared at the first answer or push that gets through. */
  private notPaired = new Map<string, number>();
  /** Computers whose last answer did not read by their own contract (`answer-invalid`), since when: cleared at the next good answer. */
  private answerInvalid = new Map<string, number>();
  private invalidLines = new Map<string, number>();
  private keptKey = "";
  private closed = false;
  private outsideChanged: (chatId: string) => void = () => {};

  constructor(private host: DelegationsHost) {}

  private now() {
    return this.host.now?.() ?? Date.now();
  }

  inspect(chatId: string): readonly Delegation[] {
    return this.gone(chatId) ? [] : this.host.conversations.get(chatId)?.delegations ?? [];
  }

  inspectRemoteViews(chatId: string): RemoteView[] {
    return this.inspect(chatId).filter(d => !d.orphaned).map(d => ({
      id: d.id, key: d.orchestra?.key, score: d.orchestra?.score?.id, computer: d.target.name,
      phase: d.phase, since: d.since, reach: this.seenReach(d.target.pin).state,
      lastSeq: d.lastSeq, deliveredSeq: d.deliveredSeq, sends: d.sends?.length ?? 0,
      stopPending: d.stopAskedAt !== undefined, gap: !!d.orchestra?.gap,
    }));
  }

  onSettled(callback: Settlement) {
    this.settlements.add(callback);
    return () => { this.settlements.delete(callback); };
  }

  private notifyPlan(chatId: string, binding: RemoteBinding, recovered = false) {
    for (const listener of this.settlements) listener(chatId, binding, recovered);
  }

  private async planChanged(chatId: string, id: string) {
    await this.host.flush();
    const d = this.find(chatId, id);
    if (!this.closed && d?.orchestra && !this.gone(chatId)) {
      const { phase, stopAskedAt, lastSeq, orchestra, usage, refusal } = d;
      const snapshot = JSON.stringify({ phase, stopAskedAt, lastSeq, orchestra, usage, refusal });
      if (this.notified.get(id) !== snapshot) {
        this.notified.set(id, snapshot);
        this.notifyPlan(chatId, orchestra);
      }
      this.outsideChanged(chatId);
    }
  }

  async result(ref: ResultRef) {
    const found = this.byId(ref.delegationId);
    if (!found?.[1].orchestra || this.gone(found[0])) return;
    const r = await this.host.planReports?.result(found[0], ref);
    return r && matchesResult(ref, r) ? r : undefined;
  }

  private allowed(chatId: string) {
    const c = this.host.conversations.get(chatId);
    return !!c && this.started && !this.closed && !this.host.closing() && !this.gone(chatId) &&
      !!this.host.planReports && this.offered(c) && !!this.host.planAllowed?.(chatId);
  }

  async prepareTarget(computer: string, project?: string, chatId?: string) {
    const placement = placementSchema.parse({ computer, project });
    if (!this.asking || this.closed || (chatId !== undefined && !this.allowed(chatId)))
      throw new RemotePlanError("remote_not_allowed");
    const target = await this.target(placement.computer!);
    const catalog = await this.catalog(target.pin, target.name, true);
    if (this.seenReach(target.pin).state !== "reachable") throw new RemotePlanError("unreachable");
    return checkTarget({ ...target, project: placement.project }, catalog);
  }

  private capacity(chatId: string, pin: string) {
    let chat = 0, peer = 0;
    for (const [parent, d] of this.all()) {
      if (!DELEGATION_OPEN_PHASES.has(d.phase) && !d.sends?.length && d.stopAskedAt === undefined) continue;
      if (parent === chatId) chat++;
      if (pin === d.target.pin) peer++;
    }
    if (chat >= DELEGATION_LIMITS.perChat || peer >= DELEGATION_LIMITS.jobsAtOnce) throw new RemotePlanError("busy");
  }

  /** Retain active work and small identity receipts even when the visible history rolls over. */
  private keptForNewJob(c: Conversation) {
    return (c.delegations ?? []).flatMap((d, i, all) => {
      if (delegationKeeps(d) || i >= all.length - (DELEGATION_LIMITS.perChat - 1)) return [d];
      if (!d.orchestra) return [];
      return [{ ...d, start: { task: "", place: d.start.place, permissionMode: d.start.permissionMode } }];
    });
  }

  /** No await here. The caller saves the plan link in this group or first writes its durable intent. */
  reserveBound(chatId: string, request: BoundRequest): RemoteRef {
    if (!this.allowed(chatId)) throw new RemotePlanError("remote_not_allowed");
    const { target, key, score, title, turnId, handoff } = request;
    const c = this.host.conversations.get(chatId)!;
    const old = c.delegations?.find(d => d.orchestra?.key === key);
    if (old) {
      if (old.target.pin !== target.pin || old.start.place?.project !== target.project ||
          old.orchestra?.score?.id !== score?.id || old.orchestra?.score?.task !== score?.task ||
          (request.ref && (request.ref.delegationId !== old.id || request.ref.inputId !== old.orchestra?.inputId ||
            request.ref.generation !== old.orchestra?.generation))) throw new RemotePlanError("binding_conflict");
      return { ...old.target, project: target.project, delegationId: old.id,
        inputId: old.orchestra!.inputId, generation: old.orchestra!.generation };
    }
    for (const child of this.host.conversations.values())
      if (child.orchestra?.parent === chatId && child.orchestra.key === key) throw new RemotePlanError("binding_conflict");
    const selection = preflightRemoteTask(target, request);
    this.capacity(chatId, target.pin);
    const ref = request.ref ? remoteRefSchema.parse(request.ref) : newRemoteRef(target);
    if (ref.generation !== 1 || ref.pin !== target.pin || ref.project !== target.project || this.byId(ref.delegationId) ||
        (score && key !== score.id + ":" + score.task)) throw new RemotePlanError("binding_conflict");
    const at = this.now();
    const d: Delegation = {
      id: ref.delegationId, target: { pin: target.pin, name: target.name }, turnId,
      start: { task: composeRemoteTask(request), title, selection, place: target.project ? { project: target.project } : undefined,
        permissionMode: reducedMode(request.permissionMode, this.host.permissionLevel(chatId)) },
      createdAt: at, since: at, phase: "asked", lastSeq: 0, deliveredSeq: 0,
      orchestra: remoteBindingSchema.parse({ version: 1, key, score, generation: 1, inputId: ref.inputId,
        expectedAfter: 0, waiting: "dispatch", handoff }),
    };
    checkPlanStart(chatId, d);
    this.host.write({ ...c, delegations: [...this.keptForNewJob(c), d] });
    this.touched(chatId);
    return ref;
  }

  private bound(chatId: string, ref: RemoteRef) {
    const d = this.ref(chatId, ref.delegationId);
    if (!d.orchestra || d.target.pin !== ref.pin || d.start.place?.project !== ref.project ||
        d.orchestra.generation !== ref.generation || d.orchestra.inputId !== ref.inputId)
      throw new RemotePlanError("binding_conflict");
    return d;
  }

  async dispatchBound(chatId: string, ref: RemoteRef, guard: () => boolean = () => true) {
    const d = this.bound(chatId, ref);
    const existing = this.dispatching.get(d.id);
    if (existing) return existing;
    if (d.orchestra!.waiting !== "dispatch" || !guard() || !this.allowed(chatId)) return d;
    const work = this.owned(chatId, d.id, async () => {
      await this.host.flush();
      await this.startPlan(chatId, d, guard);
      return this.ref(chatId, d.id);
    });
    this.dispatching.set(d.id, work);
    try { return await work; }
    finally { this.dispatching.delete(d.id); }
  }

  sendBound(chatId: string, ref: RemoteRef, text: string) {
    return this.send(chatId, this.bound(chatId, ref).id, text);
  }

  stopBound(chatId: string, ref: RemoteRef) {
    return this.stop(chatId, this.bound(chatId, ref).id);
  }

  private async failPlan(chatId: string, id: string, code: JobRefusalCode) {
    this.put(chatId, id, d => ({ ...this.phased(d, "failed"), refusal: { code, at: this.now() },
      orchestra: { ...d.orchestra!, waiting: undefined } }));
    await this.planChanged(chatId, id);
  }

  private async startPlan(chatId: string, snapshot: Delegation, guard: () => boolean = () => true) {
    const { id, target } = snapshot;
    if (!this.allowed(chatId) || !guard()) return;
    // Resolve only the saved pin. Never select a new peer by its display name on replay.
    const paired = (await this.host.computers()).find(p => p.pin === target.pin);
    const catalog = paired && await this.catalog(target.pin, target.name, true);
    let d = this.find(chatId, id);
    if (!d || d.stopAskedAt !== undefined || d.phase !== "asked" || !guard() || !this.allowed(chatId)) return;
    try {
      const prepared = checkTarget({ ...target, project: d.start.place?.project }, catalog);
      preflightRemoteTask(prepared, { ...d.start.selection, title: d.start.title, prompt: d.start.task });
    } catch (error) {
      const code = error instanceof RemotePlanError ? error.code : "";
      return this.failPlan(chatId, id, code === "remote_upgrade_required" ? "old" :
        code === "jobs-off" || code === "selection" || code === "place" ? code : "refused");
    }
    this.put(chatId, id, x => ({ ...x, orchestra: { ...x.orchestra!, waiting: "unconfirmed" },
      start: { ...x.start, permissionMode: reducedMode(x.start.permissionMode ?? "ask", this.host.permissionLevel(chatId)) } }));
    await this.host.flush();
    d = this.find(chatId, id);
    if (!d || d.stopAskedAt !== undefined || d.phase !== "asked") return;
    if (!guard() || !this.allowed(chatId)) {
      this.put(chatId, id, x => ({ ...x, orchestra: { ...x.orchestra!, waiting: "dispatch" } }));
      await this.host.flush();
      return;
    }
    const answer = await this.ask(target.pin, "peer.job.plan.start", checkPlanStart(chatId, d));
    if (this.closed || this.find(chatId, id)?.stopAskedAt !== undefined) return;
    if (!answer.ok) {
      if (["timeout", "unknown"].includes(answer.refusal.code)) return this.later(chatId, id);
      return this.failPlan(chatId, id, refusalOf(answer).code ?? "refused");
    }
    const state = peerJobPlanStartAnswerSchema.parse(answer.body);
    if (state.delegationId !== id) throw new RemotePlanError("binding_conflict");
    this.put(chatId, id, x => ({ ...this.phased(x, "accepted"), jobChatId: state.jobChatId,
      orchestra: { ...x.orchestra!, waiting: "settle" } }));
    await this.planChanged(chatId, id);
    void this.follow(chatId, id);
  }

  private async reserveSend(chatId: string, id: string, text: string): Promise<ToolAnswer> {
    const d = this.ref(chatId, id), previous = d.orchestra!;
    if (!this.allowed(chatId) || d.stopAskedAt !== undefined || d.sends?.length || previous.gap)
      throw new RemotePlanError("remote_not_allowed");
    if (this.seenReach(d.target.pin).state === "unreachable") throw new RemotePlanError("unreachable");
    if (!DELEGATION_OPEN_PHASES.has(d.phase)) this.capacity(chatId, d.target.pin);
    COMPUTERS_TOOL_INPUTS.job_send.parse({ job: id, text });
    const inputId = randomUUID();
    const binding: RemoteBinding = { ...previous, inputId, generation: previous.generation + 1,
      expectedAfter: d.lastSeq, result: undefined, waiting: "unconfirmed" };
    this.put(chatId, id, x => ({ ...this.phased(x, "working"), orchestra: binding,
      sends: [{ id: inputId, text, at: this.now(), previous }] }));
    await this.planChanged(chatId, id);
    await this.follow(chatId, id);
    const now = this.ref(chatId, id);
    if (now.orchestra!.inputId !== inputId) throw new RemotePlanError("send_refused");
    return { ...this.forAgent(chatId, now), sent: now.sends?.length ? "not confirmed" : true };
  }

  private async confirmPlanSend(chatId: string, d: Delegation, state: PeerJobPlanStateAnswer) {
    const pending = d.sends?.[0], b = d.orchestra!;
    if (!pending || !pending.previous || pending.id !== b.inputId || d.stopAskedAt !== undefined) return;
    const { id } = d;
    const taken = !!b.result || state.sends.includes(pending.id) || state.pendingInputs.some(i => i.inputId === pending.id && i.generation === b.generation);
    if (!taken) {
      if (!this.allowed(chatId)) return;
      const body = peerJobPlanSendSchema.parse({ delegationId: id, generation: b.generation, inputId: b.inputId,
        sendId: pending.id, text: pending.text });
      const reply = await this.ask(d.target.pin, "peer.job.plan.send", body);
      if (this.closed || this.find(chatId, id)?.stopAskedAt !== undefined) return;
      if (!reply.ok) {
        if (["unknown", "timeout", "unreachable", "not-paired-there"].includes(reply.refusal.code))
          throw new RemotePlanError("send_unconfirmed");
        this.put(chatId, id, x => ({ ...this.phased(x, state.phase), sends: undefined, orchestra: pending.previous }));
        await this.planChanged(chatId, id);
        return;
      }
      const accepted = peerJobPlanSendAnswerSchema.parse(reply.body);
      if (accepted.delegationId !== id || accepted.jobChatId !== d.jobChatId) throw new RemotePlanError("binding_conflict");
    }
    this.put(chatId, id, x => ({ ...x, sends: undefined, orchestra: { ...x.orchestra!, waiting: b.result ? undefined : "settle" } }));
    await this.planChanged(chatId, id);
    void this.follow(chatId, id);
  }

  /** afterSeq pages through data. Only a successful local flush raises this independent prefix. */
  private commitPrefix(chatId: string, id: string, seq: number) {
    void this.host.flush().then(() => {
      if (this.closed || (this.find(chatId, id)?.deliveredSeq ?? 0) < seq) return;
      this.acknowledged.set(id, Math.max(this.acknowledged.get(id) ?? 0, seq));
      void this.follow(chatId, id);
    }).catch(() => this.later(chatId, id));
  }

  private async followPlan(chatId: string, initial: Delegation) {
    const { id, target } = initial;
    if (initial.stopAskedAt !== undefined) {
      await this.host.flush();
      await this.sendStop(chatId, id);
    }
    let d = this.find(chatId, id);
    if (!d?.orchestra || d.orchestra.waiting === "dispatch" || !this.followable(chatId, d) || !this.host.planReports) return;
    let after = d.deliveredSeq;
    const ack = Math.min(after, this.acknowledged.get(id) ?? 0);
    let latest: PeerJobPlanStateAnswer;
    const generation = d.orchestra.generation;
    await this.host.flush();
    for (;;) {
      if (this.closed || this.gone(chatId)) return;
      const answer = await this.ask(target.pin, "peer.job.plan.state", { delegationId: id, afterSeq: after, ackedThrough: ack });
      d = this.find(chatId, id);
      if (this.closed || !d?.orchestra || d.stopAskedAt !== undefined || d.orchestra.generation !== generation) return;
      if (!answer.ok) {
        if (answer.refusal.code === "not-found" && d.phase === "asked" && !d.jobChatId)
          return this.startPlan(chatId, d);
        // A downgrade, link failure or missing job is never permission to start via v1.
        throw new RemotePlanError("plan_state_unavailable");
      }
      const state = peerJobPlanStateAnswerSchema.parse(answer.body);
      latest = state;
      if (state.delegationId !== id || (d.jobChatId && d.jobChatId !== state.jobChatId)) throw new RemotePlanError("binding_conflict");
      if (state.revision < (d.orchestra.revision ?? 0) || state.lastSeq < d.lastSeq) throw new RemotePlanError("stale_state");
      const missing = state.firstAvailableSeq > d.deliveredSeq + 1 ? state.firstAvailableSeq : undefined;
      let expected = after + 1;
      const hole = state.reports.find(r => r.seq !== expected++);
      if (missing || hole || (!state.reports.length && state.lastSeq > after)) {
        const from = missing ? d.deliveredSeq + 1 : hole ? expected - 1 : after + 1;
        const to = Math.max(from, (missing ?? hole?.seq ?? (state.lastSeq + 1)) - 1);
        this.put(chatId, id, x => ({ ...x, lastSeq: state.lastSeq,
          orchestra: { ...x.orchestra!, waiting: "gap", gap: { from, to } } }));
        await this.planChanged(chatId, id);
        return;
      }
      const reports = state.reports.map(maskPlanReport);
      for (const report of reports) await this.host.planReports.saveReport(chatId, id, report);
      d = this.find(chatId, id);
      if (this.closed || !d?.orchestra || d.stopAskedAt !== undefined || d.orchestra.generation !== generation) return;
      const fetched = this.fetched.get(id) ?? [];
      for (const r of reports)
        if (fetched.length < 32 && r.seq === (fetched.at(-1)?.seq ?? d.deliveredSeq) + 1) fetched.push(r);
      if (fetched.length) this.fetched.set(id, fetched);
      after = reports.at(-1)?.seq ?? after;
      const more = after < state.lastSeq;
      this.put(chatId, id, x => this.mergePlanState(x, state, reports, ack, more));
      if (!more) break;
    }
    this.tried.delete(id);
    const now = this.ref(chatId, id);
    await this.planChanged(chatId, id);
    const current = this.find(chatId, id);
    if (this.closed || !current || current.stopAskedAt !== undefined || current.orchestra?.generation !== generation) return;
    if (current.sends?.length) {
      // The reply includes the ordered send receipts. Re-read only if the binding changed.
      await this.confirmPlanSend(chatId, current, latest);
    }
    this.quietStops(chatId, id);
    const prefix = this.find(chatId, id)?.deliveredSeq ?? 0;
    if (prefix > now.deliveredSeq || prefix > (this.acknowledged.get(id) ?? 0)) this.commitPrefix(chatId, id, prefix);
  }

  private mergePlanState(d: Delegation, state: PeerJobPlanStateAnswer, reports: PlanJobReport[], ack: number, more: boolean): Delegation {
    const receipt = (b: RemoteBinding): RemoteBinding => {
      const matched = reports.find(r => r.inputId === b.inputId && r.generation === b.generation &&
        r.seq > b.expectedAfter && r.settled && r.generation <= state.settledGeneration);
      const result = matched ? resultReference(d.id, matched, b.handoff) : b.result;
      const pending = state.pendingInputs.some(i => i.generation <= b.generation) ||
        (state.phase === "done" && state.settledGeneration !== b.generation && !d.sends?.length);
      return { ...b, result, revision: state.revision, gap: undefined, ackedThrough: ack,
        waiting: more || pending || (!result && state.phase !== "failed" && state.phase !== "stopped") ? "settle" : undefined };
    };
    const binding = receipt(d.orchestra!);
    const sends = d.sends?.map(s => ({ ...s, previous: s.previous && receipt(s.previous) }));
    if (sends?.length) binding.waiting = "unconfirmed";
    const phase = sends?.length || more ? "working" : d.phase === "stopped" ? "stopped" : state.phase;
    return { ...this.phased(d, phase), orchestra: binding, sends, jobChatId: state.jobChatId,
      jobTitle: shapeForeign(scrubSecrets(state.title), DELEGATION_LIMITS.title), lastHeardAt: this.now(),
      lastSeq: state.lastSeq, asked: state.asked, usage: state.usage ?? d.usage };
  }

  /** Orchestra's side of the seam: told when a chat's outside work changed. */
  bind(orchestra: { outsideChanged(chatId: string): void }) {
    this.outsideChanged = (id) => orchestra.outsideChanged(id);
  }

  /** The link (the road's asking side): its pushes and its reach drive the follower. */
  attach(asking: PeerAsking) {
    if (this.asking) return;
    this.asking = asking;
    this.unsubscribe.push(asking.onPush((pin, push) => this.pushed(pin, push)));
    this.unsubscribe.push(asking.onReach((pin, reach) => this.reached(pin, reach)));
    // A link that comes after the core's start: what the start would have followed is followed now.
    if (this.started) void this.refreshPaired().then(() => this.resume());
    else void this.refreshPaired();
  }
  private started = false;
  private resume() {
    if (this.closed) return;
    this.keep();
    for (const [chatId, d] of this.all()) {
      if (d.orchestra && !this.gone(chatId)) {
        this.acknowledged.set(d.id, d.deliveredSeq);
        this.notifyPlan(chatId, d.orchestra, true);
      }
      if (this.followable(chatId, d)) void this.follow(chatId, d.id);
    }
  }

  /**
   * Whether a Computer is paired with this one, as last read: the tool is offered only then. Kept
   * here, read again when the link comes, at the start, at every change of reach and with the
   * list, so a turn never waits for the pairings and a kept session's key never flips on one bad read.
   */
  private paired = false;
  async refreshPaired() {
    try {
      this.paired = (await this.host.computers()).length > 0;
    } catch {
      /* as it was */
    }
  }

  /** At the core's start: keep the Computers a delegation needs, and follow every delegation not fully delivered. */
  /**
   * Without a link (Connect off, nothing paired, an archive's own check) it awaits NOTHING: a start
   * with none of delivery 4's work is exactly the start of before (archive-differential.test.ts).
   * With one, it reads first whether a Computer is paired, then follows.
   */
  init(): Promise<void> | undefined {
    if (!this.asking) {
      this.started = true;
      this.resume();
      return undefined;
    }
    return this.refreshPaired().then(() => {
      this.started = true;
      this.resume();
    });
  }

  /** Ends with the core: every timer, wait and listener of this module goes with it. */
  close() {
    this.closed = true;
    this.settlements.clear();
    this.notified.clear();
    this.acknowledged.clear();
    this.fetched.clear();
    for (const off of this.unsubscribe.splice(0)) off();
    for (const { timer } of this.retries.values()) clearTimeout(timer);
    this.retries.clear();
    for (const w of [...this.waiters]) w.resolve();
    this.waiters.clear();
  }

  /** For tests: what this module still holds alive (nothing after `close`). */
  alive() {
    return { timers: this.retries.size, waiters: this.waiters.size, listeners: this.unsubscribe.length };
  }

  // ── The records ────────────────────────────────────────────────────────────────────────────

  private *all(): Generator<[string, Delegation]> {
    for (const c of this.host.conversations.values()) for (const d of c.delegations ?? []) yield [c.id, d];
  }
  private gone(chatId: string) {
    const c = this.host.conversations.get(chatId);
    return !c || !!c.botDeletedAt;
  }
  private find(chatId: string, id: string) {
    return this.host.conversations.get(chatId)?.delegations?.find((d) => d.id === id);
  }
  private byId(id: string): [string, Delegation] | undefined {
    for (const [chatId, d] of this.all()) if (d.id === id) return [chatId, d];
    return undefined;
  }
  private followable(chatId: string, d: Delegation) {
    return !this.gone(chatId) && delegationKeeps(d);
  }

  /** Writes one delegation (or drops it, `null`) on its chat, through the one writer; the windows are told. */
  private put(chatId: string, id: string, change: (d: Delegation) => Delegation | null) {
    const c = this.host.conversations.get(chatId);
    if (!c) return undefined;
    const list = c.delegations ?? [];
    const at = list.findIndex((d) => d.id === id);
    if (at < 0) return undefined;
    const next = change(list[at]!);
    const delegations = next ? list.map((d, i) => (i === at ? next : d)) : list.filter((_, i) => i !== at);
    this.host.write({ ...c, delegations });
    this.touched(chatId);
    return next ?? undefined;
  }
  /** A phase that changes moves `since` strictly forward: a stop drawn on the earlier one never matches. */
  private phased(d: Delegation, phase: DelegationPhase): Delegation {
    return phase === d.phase ? d : { ...d, phase, since: Math.max(this.now(), d.since + 1) };
  }
  private touched(chatId: string) {
    this.revision++;
    if (!this.closed) this.host.changed(chatId, this.revision);
    this.keep();
    for (const w of [...this.waiters]) if (w.chat === chatId && w.ready()) w.resolve();
  }
  /** The link keeps a session to exactly the Computers the one predicate names. */
  private keep() {
    if (!this.asking || this.closed) return;
    const pins = keptComputers(this.host.conversations.values());
    const key = [...pins].sort().join(",");
    if (key === this.keptKey) return;
    this.keptKey = key;
    this.asking.keep(pins);
  }

  private reachOf(pin: string): PeerReach {
    return this.asking?.reach(pin) ?? { state: "unknown", since: 0, heard: null };
  }
  /** The reach a row and the tool say: the link's, or not reachable with its reason. */
  private seenReach(pin: string): PeerReach & { why?: "not-paired-there" } {
    const since = this.notPaired.get(pin);
    if (since !== undefined) return { state: "unreachable", since, heard: this.reachOf(pin).heard, why: "not-paired-there" };
    return this.reachOf(pin);
  }
  /** Every call of this module: what it answers says whether that Computer still knows this Mac. */
  private async ask(pin: string, verb: string, body: unknown): Promise<PeerAnswer & { invalid?: true }> {
    const answer = await this.asking!.call(pin, verb, body);
    if (!answer.ok && answer.refusal.code === "not-paired-there") this.markNotPaired(pin, true);
    else if (answer.ok || (answer.refusal.code !== "unreachable" && answer.refusal.code !== "unknown" && answer.refusal.code !== "timeout")) this.markNotPaired(pin, false);
    const reason = !answer.ok ? (answer.refusal as { reason?: string }).reason : undefined;
    if (!answer.ok && answer.refusal.code === "refused" && reason === "answer-invalid") {
      // It RAN there; its answer was withheld: as a lost answer (`unknown`), the state is asked.
      if (!this.answerInvalid.has(pin)) this.answerInvalid.set(pin, this.now());
      const said = this.invalidLines.get(pin);
      if (said === undefined || this.now() - said > CATALOG_LINE_MS) {
        this.invalidLines.set(pin, this.now());
        const name = this.nameOf(pin);
        this.host.log?.(`peer ${verb}: ${name ? `«${name.slice(0, 64)}» ` : ""}(${pin.slice(0, 8)}…) ran it but could not send its answer (answer-invalid)`);
      }
      return { ok: false, refusal: { code: "unknown", words: answer.refusal.words }, invalid: true };
    }
    if (answer.ok) this.answerInvalid.delete(pin);
    return answer;
  }
  private nameOf(pin: string) {
    for (const [, d] of this.all()) if (d.target.pin === pin) return d.target.name;
    return undefined;
  }
  private markNotPaired(pin: string, on: boolean) {
    if (on === this.notPaired.has(pin)) return;
    if (on) this.notPaired.set(pin, this.now());
    else this.notPaired.delete(pin);
    // Its rows say it: the windows read them again.
    for (const [chatId, d] of this.all())
      if (d.target.pin === pin) {
        this.revision++;
        if (!this.closed) this.host.changed(chatId, this.revision);
      }
  }

  // ── The follower ────────────────────────────────────────────────────────────────────────────

  private pushed(pin: string, push: PeerPush) {
    if (this.closed) return;
    this.markNotPaired(pin, false);
    if (push.dropped) for (const [chatId, d] of this.all()) if (d.target.pin === pin && this.followable(chatId, d)) this.follow(chatId, d.id);
    // The road's `peer.catalog.changed {jobs: {accepted, setOn}}`: whether it accepts jobs, without asking again.
    if (push.topic === "peer.catalog.changed") {
      const jobs = (push.body as { jobs?: { accepted?: unknown; setOn?: unknown } } | null)?.jobs;
      const kept = this.catalogs.get(pin);
      if (kept && kept.catalog !== "old" && kept.catalog !== "unreadable" && typeof jobs?.accepted === "boolean" && typeof jobs.setOn === "string")
        this.catalogs.set(pin, { at: kept.at, catalog: { ...kept.catalog, jobs: { accepted: jobs.accepted, setOn: jobs.setOn.slice(0, 400) } } });
      return;
    }
    if (push.topic !== "peer.job.changed") return;
    const state = peerJobChangedSchema.safeParse(push.body);
    if (!state.success) return;
    const found = this.byId(state.data.delegationId);
    // A push of another Computer for the same id is not this delegation's: never applied.
    if (!found || found[1].target.pin !== pin) return;
    const [chatId, d] = found;
    if (d.orchestra) {
      // Only a signal. A push carries neither an input id nor an ordered revision.
      void this.follow(chatId, d.id);
      return;
    }
    this.applied(chatId, d.id, state.data);
    const now = this.find(chatId, d.id);
    if (now && now.lastSeq > Math.max(now.deliveredSeq, this.fetchedMax(now.id))) this.follow(chatId, d.id);
  }

  private reached(pin: string, reach: PeerReach) {
    if (this.closed) return;
    void this.refreshPaired();
    const chats = new Set<string>();
    for (const [chatId, d] of this.all()) {
      if (d.target.pin !== pin) continue;
      chats.add(chatId);
      if (reach.state === "reachable" && this.followable(chatId, d)) this.follow(chatId, d.id);
    }
    // The rows say the reach and since when: the windows read them again.
    for (const chatId of chats) {
      this.revision++;
      this.host.changed(chatId, this.revision);
    }
  }

  private fetchedMax(id: string) {
    return this.fetched.get(id)?.at(-1)?.seq ?? 0;
  }

  /**
   * ONE running follow per delegation, and an «again» flag (N3, the second security reading): a
   * follow asked while one runs is one more pass after it, however many were asked, so an owner
   * that pushes fast and answers slowly costs at most one read at a time and one after it, never a
   * chain that grows. What is returned settles after a pass that began after the ask.
   */
  private follow(chatId: string, id: string): Promise<void> {
    if (this.closed) return Promise.resolve();
    const live = this.following.get(id);
    if (live) {
      live.again = true;
      return live.done;
    }
    const entry = { again: false, done: Promise.resolve() };
    this.following.set(id, entry);
    entry.done = (async () => {
      // Never inside the caller's own step: the pass starts once the entry is known.
      await Promise.resolve();
      do {
        entry.again = false;
        try {
          await this.followOnce(chatId, id);
        } catch {
          // Not read now: tried again later (`later`), which also covers what was asked meanwhile.
          this.later(chatId, id);
          break;
        }
      } while (entry.again && !this.closed);
    })().finally(() => {
      if (this.following.get(id) === entry) this.following.delete(id);
    });
    return entry.done;
  }

  /** A read that could not be made is tried again later, while the delegation is still followed; never forever at once. */
  private later(chatId: string, id: string) {
    if (this.closed || this.retries.has(id)) return;
    const d = this.find(chatId, id);
    if (!d || !this.followable(chatId, d)) return;
    const n = Math.min(RETRY_MS.length - 1, this.tried.get(id) ?? 0);
    this.tried.set(id, n + 1);
    const timer = setTimeout(() => {
      this.retries.delete(id);
      void this.follow(chatId, id);
    }, RETRY_MS[n]);
    timer.unref?.();
    this.retries.set(id, { timer, n });
  }
  private tried = new Map<string, number>();
  /** Delegations with a start or a send of the agent's on its way. */
  private calling = new Set<string>();
  private async owned<T>(chatId: string, id: string, work: () => Promise<T>): Promise<T> {
    this.calling.add(id);
    try {
      return await work();
    } finally {
      this.calling.delete(id);
      // What a follow asked meanwhile is read now, after the call's own answer was written.
      setImmediate(() => {
        const d = this.find(chatId, id);
        if (!this.closed && d && this.followable(chatId, d)) void this.follow(chatId, id);
      });
    }
  }

  /**
   * What a delegation needs now, in this order: a stop asked and not confirmed is sent first (nothing
   * starts after it); a start never answered is asked about (the state) and asked again only when
   * that Computer says no such job exists; sends not confirmed likewise; then its reports.
   */
  private async followOnce(chatId: string, id: string): Promise<void> {
    let d = this.find(chatId, id);
    if (!d || !this.followable(chatId, d) || !this.asking) return;
    // A call of its own still on its way answers for itself: the state is asked after it (never a
    // start sent again because the state was read before the first start arrived).
    if (this.calling.has(id)) return;
    if (d.orchestra) return this.followPlan(chatId, d);
    const pin = d.target.pin;
    if (this.reachOf(pin).state === "unreachable") return; // Its return of reach follows it again.
    if (d.stopAskedAt !== undefined) {
      await this.sendStop(chatId, id);
      d = this.find(chatId, id);
      if (!d || d.stopAskedAt !== undefined) return;
    }
    // Its state, with its reports after what is delivered.
    let after = d.deliveredSeq;
    for (let pages = 0; pages < 64; pages++) {
      const answer = await this.ask(pin, "peer.job.state", { delegationId: id, afterSeq: after });
      if (!answer.ok) {
        const r = refusalOf(answer);
        if (answer.refusal.code === "not-found" || r.code === "not-found") {
          // No such job there: a start that never arrived (asked again with the same id), or a job that is gone.
          d = this.find(chatId, id);
          if (d?.phase === "asked" && d.stopAskedAt === undefined) {
            await this.sendStart(chatId, id);
            return;
          }
          if (d && STARTED_OR_LATER.has(d.phase) && DELEGATION_OPEN_PHASES.has(d.phase))
            this.put(chatId, id, (x) => ({ ...this.phased(x, "failed"), refusal: { code: "not-found", at: this.now() }, lastHeardAt: this.now() }));
          return;
        }
        if (answer.refusal.code === "old") {
          this.put(chatId, id, (x) => ({ ...this.phased(x, "failed"), refusal: { code: "old", at: this.now() } }));
          return;
        }
        if (answer.refusal.code === "unreachable") return;
        // That Computer no longer knows this Mac: NOT failed (its job may work there, its reports are
        // owed): followed as not reachable, asked again later, resumed once it is paired again.
        if (answer.refusal.code === "not-paired-there") throw new Refusal("unreachable", answer.refusal.words);
        if (answer.refusal.code === "not-yours") {
          // Never this Computer's to follow: said once on the row, followed no more.
          this.put(chatId, id, (x) => ({ ...this.phased(x, "failed"), refusal: { code: "not-yours", at: this.now() } }));
          return;
        }
        throw new Refusal(answer.refusal.code as never, shapeForeign(answer.refusal.words, 1000));
      }
      const parsed = peerJobStateAnswerSchema.safeParse(answer.body);
      if (!parsed.success) throw new Refusal("fields", "An answer this Computer cannot read.");
      const state = parsed.data;
      this.tried.delete(id);
      this.applied(chatId, id, state);
      // Sends this delegation still holds: taken there (in `sends`), or sent again (same id).
      await this.confirmSends(chatId, id, state.sends);
      // Masked on arrival too (point 4 of 29 Nov): an owner that does not mask (another version, a
      // misbehaving core) never puts a secret in this chat. Its text, its failure's words.
      const reports = state.reports
        .filter((r) => r.seq > Math.max(after, this.fetchedMax(id)))
        .map((r) => ({ ...r, text: scrubSecrets(r.text), ...(r.failure?.message ? { failure: { ...r.failure, message: scrubSecrets(r.failure.message) } } : {}) }));
      if (reports.length) this.fetched.set(id, [...(this.fetched.get(id) ?? []), ...reports].sort((a, b) => a.seq - b.seq));
      if (!state.more || !state.reports.length) break;
      after = state.reports.at(-1)!.seq;
    }
    this.quietStops(chatId, id);
    if (this.unreadOf(chatId).length) this.outsideChanged(chatId);
  }

  /** A state of the job, applied when it is not older than what is known. */
  private applied(chatId: string, id: string, state: JobState) {
    const seen = this.known.get(id);
    if (seen && (state.since < seen.since || (state.since === seen.since && state.lastSeq < seen.lastSeq))) {
      // Older than what is known: it only says the Computer was heard.
      this.put(chatId, id, (d) => ({ ...d, lastHeardAt: this.now() }));
      return;
    }
    this.known.set(id, { since: state.since, lastSeq: state.lastSeq });
    const before = this.find(chatId, id);
    // A Stop the person asked and the job no longer at work there (it finished before the Stop
    // reached it, or the Stop stopped it): what it reported up to now is the ANSWER to the Stop
    // (the conductor, 29 Nov, the bench's 3c): never delivered, recorded as received, and the
    // delegation concludes as stopped by the person.
    const answersStop = before?.stopAskedAt !== undefined && !DELEGATION_OPEN_PHASES.has(state.phase);
    // Stopped here by the person, and still concluded there: a later read of that state keeps it stopped.
    const keepsStopped = before?.phase === "stopped" && !DELEGATION_OPEN_PHASES.has(state.phase);
    const after = this.put(chatId, id, (d) => {
      const next: Delegation = {
        ...this.phased(d, answersStop || keepsStopped ? "stopped" : state.phase),
        ...(answersStop ? { deliveredSeq: Math.max(d.deliveredSeq, d.lastSeq, state.lastSeq) } : {}),
        jobChatId: state.jobChatId,
        jobTitle: shapeForeign(scrubSecrets(state.title), DELEGATION_LIMITS.title),
        lastHeardAt: this.now(),
        lastSeq: Math.max(d.lastSeq, state.lastSeq),
      };
      if (state.usage) next.usage = state.usage;
      if (state.asked) next.asked = state.asked;
      else delete next.asked;
      // A stop is confirmed by a job that no longer works there.
      if (next.stopAskedAt !== undefined && !DELEGATION_OPEN_PHASES.has(state.phase)) delete next.stopAskedAt;
      // A job that exists there was made: a refusal of its start no longer stands.
      if (next.refusal && state.phase !== "failed" && state.phase !== "stopped") delete next.refusal;
      // A Stop answered: its sends not confirmed are dropped, as a confirmed Stop drops them.
      return answersStop ? this.withoutSends(next) : next;
    });
    if (answersStop && after) this.forgetFetched(id, after.deliveredSeq);
    // Its work out changed: a held turn may end, a report may be told.
    if (before && after && (before.phase !== after.phase || before.lastSeq !== after.lastSeq)) this.outsideChanged(chatId);
  }

  // ── Calls ───────────────────────────────────────────────────────────────────────────────────

  private startBody(chatId: string, d: Delegation) {
    const c = this.host.conversations.get(chatId);
    return {
      delegationId: d.id,
      askingChatId: chatId,
      askingTitle: (c?.title ?? "").slice(0, DELEGATION_LIMITS.title),
      task: d.start.task,
      ...(d.start.title ? { title: d.start.title } : {}),
      ...(d.start.selection ? { selection: d.start.selection } : {}),
      ...(d.start.place ? { place: d.start.place } : {}),
      ...(d.start.permissionMode ? { permissionMode: d.start.permissionMode } : {}),
    };
  }

  /** `peer.job.start` with the delegation's own id; what it answers is written. */
  private async sendStart(chatId: string, id: string): Promise<Delegation | undefined> {
    const d = this.find(chatId, id);
    if (!d || !this.asking) return d;
    const answer = await this.ask(d.target.pin, "peer.job.start", this.startBody(chatId, d));
    if (answer.ok) {
      const parsed = peerJobStartAnswerSchema.safeParse(answer.body);
      if (parsed.success) this.applied(chatId, id, parsed.data);
      return this.find(chatId, id);
    }
    const code = answer.refusal.code;
    // Written and its answer lost, or not answered in time: it may have been made. The state says.
    if (code === "unknown" || code === "timeout") {
      this.later(chatId, id);
      return this.find(chatId, id);
    }
    if (code === "unreachable") return this.find(chatId, id);
    const r = refusalOf(answer);
    const refusal = r.code ?? (code === "old" ? "old" : "refused");
    if (refusal === "stopped")
      return this.put(chatId, id, (x) => ({ ...this.phased(x, "stopped"), refusal: { code: "stopped", at: this.now() }, lastHeardAt: this.now() }));
    const detail = jobRefusalDetailSchema.safeParse(knownFields(jobRefusalDetailSchema, r.detail));
    return this.put(chatId, id, (x) => ({
      ...this.phased(x, "failed"),
      refusal: { code: refusal, at: this.now(), ...(detail.success && detail.data.offered ? { detail: detail.data } : {}) },
      ...(code !== "old" ? { lastHeardAt: this.now() } : {}),
    }));
  }

  private async sendStop(chatId: string, id: string) {
    const d = this.find(chatId, id);
    if (!d || !this.asking || d.stopAskedAt === undefined) return;
    const answer = await this.ask(d.target.pin, "peer.job.stop", { delegationId: id });
    if (d.orchestra) {
      if (!answer.ok) throw new RemotePlanError("stop_unconfirmed");
      const reply = peerJobStopAnswerSchema.parse(answer.body);
      if (reply.state && (reply.state.delegationId !== id || (d.jobChatId && reply.state.jobChatId !== d.jobChatId)))
        throw new RemotePlanError("binding_conflict");
      if (reply.state && DELEGATION_OPEN_PHASES.has(reply.state.phase)) throw new RemotePlanError("stop_unconfirmed");
      if (!reply.state && d.jobChatId) throw new RemotePlanError("stop_unconfirmed");
      this.put(chatId, id, x => ({ ...this.withoutSends(this.phased(x, "stopped")), stopAskedAt: undefined,
        lastSeq: Math.max(x.lastSeq, reply.state?.lastSeq ?? 0), jobChatId: reply.state?.jobChatId ?? x.jobChatId,
        orchestra: { ...x.orchestra!, waiting: undefined, stoppedThrough: Math.max(x.lastSeq, reply.state?.lastSeq ?? 0) } }));
      await this.planChanged(chatId, id);
      return;
    }
    if (!answer.ok) {
      const code = answer.refusal.code;
      if (code === "unknown" || code === "timeout") throw new Refusal(code, answer.refusal.words);
      // Not known there now: the stop stays asked, and is sent again once it is paired again.
      if (code === "not-paired-there") throw new Refusal("unreachable", answer.refusal.words);
      if (code === "not-found" || code === "not-yours" || code === "old")
        // Nothing of it there to stop: the delegation ends here, stopped (and what was not sent is not).
        this.put(chatId, id, (x) => {
          const { stopAskedAt: _s, ...rest } = this.phased(x, "stopped");
          return { ...this.withoutSends(rest), deliveredSeq: Math.max(x.deliveredSeq, x.lastSeq), lastHeardAt: this.now() };
        });
      return;
    }
    const parsed = peerJobStopAnswerSchema.safeParse(answer.body);
    if (!parsed.success) return;
    if (parsed.data.state) this.applied(chatId, id, parsed.data.state);
    // No job was ever made for it (stopped before its start arrived), or it is no longer at work. The
    // sends not confirmed by then are DROPPED, never sent after the stop (one would start the job the
    // person stopped), and the row says how many.
    this.put(chatId, id, (x) => {
      const { stopAskedAt: _s, ...rest } = DELEGATION_OPEN_PHASES.has(x.phase) ? this.phased(x, "stopped") : x;
      return { ...this.withoutSends(rest), lastHeardAt: this.now(), ...(parsed.data.state ? {} : { refusal: { code: "stopped" as const, at: this.now() } }) };
    });
    this.outsideChanged(chatId);
  }
  /** Fetched reports up to `seq` are no longer to deliver (received as a Stop's answer). */
  private forgetFetched(id: string, seq: number) {
    const left = (this.fetched.get(id) ?? []).filter((r) => r.seq > seq);
    if (left.length) this.fetched.set(id, left);
    else this.fetched.delete(id);
  }
  /** A delegation whose stop is confirmed: its unconfirmed sends dropped, counted on the record. */
  private withoutSends<T extends Delegation>(d: T): T {
    const n = d.sends?.length ?? 0;
    if (!n) return d;
    const { sends: _sends, ...rest } = d;
    return { ...rest, droppedSends: (d.droppedSends ?? 0) + n } as T;
  }

  /** Sends not confirmed: those the job took are dropped; the others are sent again, with the same id. */
  private async confirmSends(chatId: string, id: string, taken: readonly string[]) {
    let d = this.find(chatId, id);
    if (!d?.sends?.length || !this.asking) return;
    const done = new Set(taken);
    if (d.sends.some((s) => done.has(s.id))) this.put(chatId, id, (x) => ({ ...x, sends: (x.sends ?? []).filter((s) => !done.has(s.id)) }));
    d = this.find(chatId, id);
    for (const send of d?.sends ?? []) {
      // Read again after every await: once a stop is asked nothing more is sent (a send would start
      // the job the person stopped); the stop's confirmation drops it and says so.
      const now = this.find(chatId, id);
      if (!now || now.stopAskedAt !== undefined || !now.sends?.some((x) => x.id === send.id)) return;
      const answer = await this.ask(now.target.pin, "peer.job.send", { delegationId: id, sendId: send.id, text: send.text });
      if (answer.ok) {
        const parsed = peerJobSendAnswerSchema.safeParse(answer.body);
        this.put(chatId, id, (x) => ({ ...x, sends: (x.sends ?? []).filter((s) => s.id !== send.id) }));
        if (parsed.success) this.applied(chatId, id, parsed.data);
      } else if (answer.refusal.code === "unknown" || answer.refusal.code === "timeout") throw new Refusal(answer.refusal.code, answer.refusal.words);
      // Refused for good (the switch went off, the job is gone): it is not sent again. Not reachable,
      // or not known there now: kept, sent again later.
      else if (answer.refusal.code !== "unreachable" && answer.refusal.code !== "not-paired-there") this.put(chatId, id, (x) => ({ ...x, sends: (x.sends ?? []).filter((s) => s.id !== send.id) }));
    }
  }

  /**
   * Reports not worth a message, delivered quietly, in order: a turn stopped because this side asked
   * (`reason: "asker"`), as Orchestra does not tell a starter the chat it stopped itself; a turn the
   * person drove there in the job's chat (`quiet`), as Orchestra does not wake a starter for a turn
   * the person gave its started chat.
   */
  private quietStops(chatId: string, id: string) {
    const d = this.find(chatId, id);
    if (!d) return;
    let seq = d.deliveredSeq;
    for (const r of this.fetched.get(id) ?? []) {
      if (r.seq !== seq + 1) break;
      const provisional = d.orchestra && !(r as PlanJobReport).settled;
      const stopReceipt = r.seq <= (d.orchestra?.stoppedThrough ?? 0);
      if (!provisional && !stopReceipt && !r.quiet && (r.status !== "interrupted" || r.reason !== "asker")) break;
      seq = r.seq;
    }
    if (seq === d.deliveredSeq) return;
    this.put(chatId, id, (x) => ({ ...x, deliveredSeq: Math.max(x.deliveredSeq, seq) }));
    const left = (this.fetched.get(id) ?? []).filter((r) => r.seq > seq);
    if (left.length) this.fetched.set(id, left);
    else this.fetched.delete(id);
    this.outsideChanged(chatId);
  }

  // ── Orchestra's seam: the outside work of a chat ─────────────────────────────────────────────

  /** Work still at work there (an open phase). */
  out(chatId: string) {
    if (this.gone(chatId)) return false;
    return (this.host.conversations.get(chatId)?.delegations ?? []).some((d) => DELEGATION_OPEN_PHASES.has(d.phase));
  }
  /** A report not delivered yet, read or still to read. */
  pending(chatId: string) {
    if (this.gone(chatId)) return false;
    return (this.host.conversations.get(chatId)?.delegations ?? []).some((d) => d.deliveredSeq < d.lastSeq);
  }

  private unreadOf(chatId: string) {
    if (this.gone(chatId)) return [];
    const out: Array<{ d: Delegation; report: JobReport }> = [];
    for (const d of this.host.conversations.get(chatId)?.delegations ?? []) {
      // A Stop asked and not yet confirmed: what the job reports meanwhile waits; if the job no
      // longer works there when the Stop is answered, it is the Stop's answer (`applied`), not delivered.
      if (d.stopAskedAt !== undefined || d.orchestra?.gap) continue;
      if (d.orchestra?.score && !this.host.planDelivery?.(chatId, d.orchestra.score.id)) continue;
      let next = d.deliveredSeq + 1;
      for (const report of this.fetched.get(d.id) ?? []) {
        if (report.seq < next) continue;
        // Only in order: a report never goes before one still to read.
        if (report.seq !== next) break;
        // Never expose a provisional answer, even during the commit before quietStops runs.
        if (d.orchestra && (!(report as PlanJobReport).settled || report.seq <= (d.orchestra.stoppedThrough ?? 0))) break;
        out.push({ d, report });
        next++;
      }
    }
    return out;
  }

  unread(chatId: string): OutsideReport[] {
    return this.unreadOf(chatId).map(({ d, report }) => this.reportOf(d, report));
  }

  /** Called inside the group that writes the message: `deliveredSeq` with it, nothing else awaited. */
  told(chatId: string, keys: readonly string[]) {
    const c = this.host.conversations.get(chatId);
    if (!c?.delegations) return;
    const selected = new Set(keys);
    const upTo = new Map<string, number>();
    const delegations = c.delegations.map(d => {
      if (d.orchestra?.gap || d.stopAskedAt !== undefined ||
          (d.orchestra?.score && !this.host.planDelivery?.(chatId, d.orchestra.score.id))) return d;
      let seq = d.deliveredSeq;
      for (const report of this.fetched.get(d.id) ?? []) {
        if (d.orchestra && !(report as PlanJobReport).settled) break;
        if (report.seq !== seq + 1 || !selected.has(`${d.id}:${report.seq}`)) break;
        seq++;
      }
      if (seq === d.deliveredSeq) return d;
      upTo.set(d.id, seq);
      return { ...d, deliveredSeq: seq };
    });
    this.host.write({ ...c, delegations });
    for (const [id, seq] of upTo) this.forgetFetched(id, seq);
    // After the group: the windows, the link's keep-list, a held turn that may end now.
    queueMicrotask(() => {
      if (this.closed) return;
      this.touched(chatId);
      this.outsideChanged(chatId);
      for (const [id, seq] of upTo) if (this.find(chatId, id)?.orchestra) this.commitPrefix(chatId, id, seq);
    });
  }

  /** One report as the chat shows it and as the agent reads it. */
  private reportOf(d: Delegation, report: JobReport): OutsideReport {
    // Every string of the other side, shaped as this line is composed (F4): it cannot close or open Cadrega's own.
    const where = shapeForeign(d.target.name, DELEGATION_LIMITS.name);
    const title = shapeForeign(d.jobTitle ?? "", DELEGATION_LIMITS.title) || "Lavoro affidato";
    const failureClass = report.failure ? shapeForeign(report.failure.class, 32) : "";
    const failureWords = report.failure?.message ? shapeForeign(report.failure.message, 300) : "";
    const reason = report.reason ? shapeForeign(report.reason, 32) : "";
    const status =
      report.status === "completed"
        ? "completed"
        : report.status === "failed"
          ? `failed${report.failure ? ` (${failureClass}${failureWords ? `: ${failureWords}` : ""})` : ""}`
          : `was stopped${reason ? ` (${reason})` : ""}`;
    const working = DELEGATION_OPEN_PHASES.has(d.phase) && report.seq === d.lastSeq ? " It works again: its next report will reach you the same way." : "";
    // A turn taken up after a restart there: said in Cadrega's own line, in words the agent can act on.
    const resumed = report.resumed ? ` Resumed after a restart of «${where}»: this answer may not contain the whole result; if needed, ask the job to summarise it (job_send).` : "";
    const used = d.usage ? ` It used ${d.usage.tokens.toLocaleString("en-US")} tokens${d.usage.cost ? `, $${d.usage.cost.toFixed(2)}` : ""} on ${where}'s accounts, outside this Mac's Orchestra budgets.` : "";
    const head = `[Lavoro affidato a «${where}»: the job "${title}" (job ${d.id}, report ${report.seq}) ${status} after ${span(report.at - report.startedAt)}. This message is from Cadrega, not from the person; the job is a chat on ${where} and you cannot read it from here.${resumed}${used}${working}]`;
    const body = report.text.trim() || (report.status === "completed" ? "(it left no final answer)" : "(no answer)");
    return {
      key: `${d.id}:${report.seq}`,
      from: { id: `job:${d.id}`, title: `${title} · ${where}` },
      text: report.text.trim() ? clip(report.text.trim(), SHOWN_CHARS) : report.status === "completed" ? "Ha finito senza una risposta finale." : report.status === "failed" ? "Non è riuscito." : "È stato fermato.",
      block: [head, body, ...(report.cut ? [`[Cut here: the rest of this answer stays in that job's chat on ${where}.]`] : [])].join("\n"),
    };
  }

  // ── The pages: delegation.list, delegation.stop ───────────────────────────────────────────────

  list(conversationId: string): DelegationList {
    const c = this.host.conversations.get(conversationId);
    if (!c) throw new SubjectRefusal("wrong_chat", "Questa chat non è di questo Computer.");
    const rows = (c.delegations ?? []).slice(-DELEGATION_LIMITS.perChat).map((d) => delegationRow(conversationId, d, this.seenReach(d.target.pin)));
    return { revision: this.revision, rows };
  }

  /** A stop drawn on a page: checked before any effect, then asked (now, or when that Computer is back). */
  async stopDrawn(conversationId: string, subject: DelegationStopSubject): Promise<DelegationStopAnswer> {
    const c = this.host.conversations.get(conversationId);
    const d = c?.delegations?.find((x) => x.id === subject.delegationId);
    if (!c || subject.parent !== conversationId || !d) throw new SubjectRefusal("wrong_chat", "Questo lavoro non è di questa chat.");
    const now = delegationStopSubjectOf(conversationId, d);
    if (!now) return { stop: "gone", row: delegationRow(conversationId, d, this.seenReach(d.target.pin)) };
    if (!sameDelegationStopSubject(now, subject))
      throw new SubjectRefusal("state", "Il lavoro non è più quello mostrato: guarda di nuovo.", delegationRow(conversationId, d, this.seenReach(d.target.pin)));
    const stop = await this.stop(conversationId, d.id);
    const row = this.find(conversationId, d.id);
    return { stop, ...(row ? { row: delegationRow(conversationId, row, this.seenReach(row.target.pin)) } : {}) };
  }

  /** Asks the stop of one delegation: written first, sent now or when its Computer is reachable again. */
  async stop(chatId: string, id: string): Promise<"asked" | "already" | "gone"> {
    const d = this.find(chatId, id);
    if (!d || !DELEGATION_OPEN_PHASES.has(d.phase)) return "gone";
    if (d.stopAskedAt !== undefined) return "already";
    this.put(chatId, id, (x) => ({ ...x, stopAskedAt: this.now() }));
    if (d.orchestra) await this.planChanged(chatId, id);
    else await this.host.flush();
    await this.follow(chatId, id);
    return "asked";
  }

  // ── The agent's tool ──────────────────────────────────────────────────────────────────────────

  /** Whether a chat's agent is given the tool: a chat that is itself a job from afar is not (no loops). */
  offered(c: Conversation) {
    return !!this.asking && this.paired && !c.group && !this.underJob(c);
  }
  /**
   * A job, or a chat with a job among its Orchestra ancestors to any depth (its root included): it
   * never entrusts work to another Computer (the security reading, F2): no loop back, no hop onward.
   */
  underJob(c: Conversation) {
    const seen = new Set<string>();
    for (let at: Conversation | undefined = c; at && !seen.has(at.id); at = at.orchestra ? this.host.conversations.get(at.orchestra.parent) : undefined) {
      seen.add(at.id);
      if (at.jobOrigin) return true;
    }
    const root = c.orchestra?.root ? this.host.conversations.get(c.orchestra.root) : undefined;
    return !!root?.jobOrigin;
  }

  private async catalog(pin: string, name: string, fresh = false): Promise<PeerCatalog | "old" | "unreadable" | undefined> {
    const kept = this.catalogs.get(pin);
    if (kept && !fresh && this.now() - kept.at < 30_000) return kept.catalog;
    if (!this.asking || this.reachOf(pin).state === "unreachable") return fresh ? undefined : kept?.catalog;
    const answer = await this.ask(pin, PEER_CATALOG, {});
    if (answer.ok) {
      // Tolerant: a newer Computer's additions are not read; a field missing or of another type is a
      // state of its own (`unreadable`), said, logged once, and asked again by the same rhythm.
      const parsed = peerCatalogSchema.safeParse(knownFields(peerCatalogSchema, answer.body));
      if (parsed.success) {
        this.catalogs.set(pin, { at: this.now(), catalog: parsed.data });
        return parsed.data;
      }
      this.catalogs.set(pin, { at: this.now(), catalog: "unreadable" });
      const said = this.catalogLines.get(pin);
      if (said === undefined || this.now() - said > CATALOG_LINE_MS) {
        this.catalogLines.set(pin, this.now());
        const issue = parsed.error.issues[0];
        const path = issue?.path.length ? issue.path.map(String).join(".") : "(the whole answer)";
        this.host.log?.(`peer catalog: «${name.slice(0, 64)}» (${pin.slice(0, 8)}…) did not read: ${path} (${issue?.code ?? "invalid"})`);
      }
      return "unreadable";
    }
    if (answer.refusal.code === "old" || answer.refusal.code === "unknown-verb") {
      this.catalogs.set(pin, { at: this.now(), catalog: "old" });
      return "old";
    }
    // Its own answer did not read by its own contract (logged there): unreadable here, said, asked again.
    if (answer.invalid) {
      this.catalogs.set(pin, { at: this.now(), catalog: "unreadable" });
      return "unreadable";
    }
    return fresh ? undefined : kept?.catalog;
  }

  /** What `computers_list` answers: the one mapping (`computerForJobs`), its time as the job tools say times (ISO). */
  async computersList(): Promise<Array<Omit<ComputerForJobs, "since"> & { since?: string }>> {
    const computers = await this.host.computers();
    this.paired = computers.length > 0;
    return Promise.all(
      computers.map(async (c) => {
        const catalog = await this.catalog(c.pin, c.name).catch(() => undefined);
        const { since, unreadable, defaultNotForJobs, ...seen } = computerForJobs(c, this.seenReach(c.pin), catalog);
        const why = this.notPaired.has(c.pin) ? { not_paired_there: notPairedThereWords(c.name) } : unreadable ? { catalog_unreadable: catalogUnreadableWords(c.name) } : {};
        // Its saved default runs no jobs there (point 1): the agent names a provider it lists.
        const noDefault = defaultNotForJobs ? { default_not_for_jobs: `Its saved default provider, ${defaultNotForJobs}, does not run jobs there: job_start must name one of the providers listed here.` } : {};
        return { ...seen, ...(since !== undefined ? { since: new Date(since).toISOString() } : {}), ...why, ...noDefault };
      }),
    );
  }

  private async target(name: string) {
    const computers = await this.host.computers();
    const wanted = name.trim();
    const byPin = computers.find((c) => c.pin === wanted);
    if (byPin) return byPin;
    const byName = computers.filter((c) => c.name.toLocaleLowerCase() === wanted.toLocaleLowerCase());
    if (byName.length === 1) return byName[0]!;
    if (byName.length > 1) throw new Refusal("fields", `Two paired Computers are called "${wanted}": name it by its key (computers_list gives it).`);
    throw new Refusal("not-found", `No paired Computer is called "${wanted}". computers_list says which Computers this one is paired with.`);
  }

  /** `job_start`: a job on another Computer, its id written before anything is dialled. */
  async start(
    chatId: string,
    turnId: string | undefined,
    args: { computer: string; task: string; title?: string; provider?: string; model?: string; effort?: string; project?: string },
  ): Promise<ToolAnswer> {
    const c = this.host.conversations.get(chatId);
    if (!c) throw new Refusal("not-found", "This chat is gone.");
    if (this.underJob(c)) throw new Refusal("refused", "This chat is a job another Computer entrusted to this one, or works under one: it cannot entrust work to another Computer.");
    if (!this.asking) throw new Refusal("unreachable", "Connect is off on this Computer: no other Computer can be reached.");
    const target = await this.target(args.computer);
    if (this.inspect(chatId).filter((d) => DELEGATION_OPEN_PHASES.has(d.phase)).length >= DELEGATION_LIMITS.perChat)
      throw new Refusal("busy", `This chat has ${DELEGATION_LIMITS.perChat} jobs out already.`);
    const at = this.now();
    const d: Delegation = {
      id: randomUUID(),
      target,
      start: {
        task: args.task,
        ...(args.title ? { title: args.title.slice(0, DELEGATION_LIMITS.title) } : {}),
        ...(args.provider ? { selection: { provider: args.provider, ...(args.model ? { model: args.model } : {}), ...(args.effort ? { effort: args.effort } : {}) } } : {}),
        ...(args.project ? { place: { project: args.project } } : {}),
        // The asking chat's (or Bot's) permission level, read as Orchestra reads a starter's: the job
        // on the other Mac takes it (the owner's direction of 29 Nov). Kept with the record: a re-send carries the same.
        permissionMode: this.host.permissionLevel(chatId),
      },
      createdAt: at,
      ...(turnId ? { turnId } : {}),
      phase: "asked",
      since: at,
      lastSeq: 0,
      deliveredSeq: 0,
    };
    // THE ID ON DISK BEFORE ANYTHING IS DIALLED: a crash or a lost answer never makes a second job.
    const now = this.host.conversations.get(chatId)!;
    const kept = this.keptForNewJob(now);
    // Its own call answers for it from the moment it exists: no follow asks about it before.
    const answer = await this.owned(chatId, d.id, async () => {
      this.host.write({ ...now, delegations: [...kept, d] });
      this.touched(chatId);
      await this.host.flush();
      return this.ask(target.pin, "peer.job.start", this.startBody(chatId, d));
    });
    if (!answer.ok && answer.refusal.code === "unreachable") {
      // The link could not reach it (it dials on demand): nothing was written to a session, nothing
      // made there. Refused at once, not queued, and not kept.
      this.put(chatId, d.id, () => null);
      await this.host.flush();
      const since = answer.refusal.since ?? this.reachOf(target.pin).since;
      throw new Refusal("unreachable", `${target.name} is not reachable now${since ? ` (since ${span(this.now() - since)} ago)` : ""}. Nothing was entrusted: try again when it is back, or do the work here.`);
    }
    if (answer.ok) {
      const parsed = peerJobStartAnswerSchema.safeParse(answer.body);
      if (parsed.success) this.applied(chatId, d.id, parsed.data);
    } else if (answer.refusal.code === "unknown" || answer.refusal.code === "timeout") {
      // It may have been made: the follower asks its state first.
      void this.follow(chatId, d.id);
    } else {
      const r = refusalOf(answer);
      const code = r.code ?? (answer.refusal.code === "old" ? "old" : "refused");
      const detail = jobRefusalDetailSchema.safeParse(knownFields(jobRefusalDetailSchema, r.detail));
      this.put(chatId, d.id, (x) => ({
        ...this.phased(x, code === "stopped" ? "stopped" : "failed"),
        refusal: { code, at: this.now(), ...(detail.success && detail.data.offered ? { detail: detail.data } : {}) },
      }));
      await this.host.flush();
      // Cadrega's own sentence in `why`; the other side's words, masked and shaped, in a field of their own (point 5).
      return { ...this.forAgent(chatId, this.find(chatId, d.id)!), why: this.refusedWords(target.name, code, answer.refusal.words, detail.success ? detail.data : undefined), ...saidThere(answer.refusal.words) };
    }
    await this.host.flush();
    return {
      ...this.forAgent(chatId, this.find(chatId, d.id)!),
      note: `The job runs on ${target.name} as an ordinary chat there, on that Computer's accounts and under its own limits: it does not count in this Mac's Orchestra budgets. Its report reaches you by itself, once, as a message that begins [Lavoro affidato a «${target.name}»: …]. Do not poll: end your turn when you have nothing else to do. If it asks the person something there, its state says "waitingForPerson": the person answers by opening it.`,
    };
  }

  /**
   * Cadrega's own sentence for a refusal, never the other side's words (point 5: those travel apart,
   * shaped, in `said_there`); what it offers listed from its shaped fields.
   */
  private refusedWords(name: string, code: string, _words: string, detail?: JobRefusalDetail) {
    switch (code) {
      case "jobs-off":
        return `${name} does not accept work from other Computers: the person turns it on there, in Impostazioni › Computer › Lavori da altri Computer. Nothing was entrusted.`;
      case "busy":
        return `${name} already runs ${DELEGATION_LIMITS.jobsAtOnce} jobs from this Computer: wait for one to end, or stop one.`;
      case "selection":
        return `${name} does not offer that provider, model or effort for jobs. What it offers for jobs: ${offeredForAgent(detail?.offered)}. Its own words, if any, are in said_there.`;
      case "place":
        return `${name} does not admit that project or folder for work from another Computer: name one of its projects as computers_list gives them, or none (its default folder).`;
      case "old":
        return `${name} runs an older Cadrega without jobs from other Computers: it must be updated first.`;
      case "not-paired-there":
        return notPairedStart(name);
      default:
        return `${name} refused it${code && code !== "refused" ? ` (${shapeForeign(code, 40)})` : ""}. Its own words, if any, are in said_there: what that Computer says, not Cadrega's nor the person's.`;
    }
  }

  forAgent(_chatId: string, d: Delegation) {
    const reach = this.seenReach(d.target.pin);
    const undelivered = Math.max(0, d.lastSeq - d.deliveredSeq);
    return {
      job: d.id,
      ...(d.orchestra ? { generation: d.orchestra.generation, last_seq: d.lastSeq,
        ...(d.orchestra.gap ? { report_gap: d.orchestra.gap } : {}),
        ...(d.orchestra.waiting ? { waiting_for: d.orchestra.waiting } : {}) } : {}),
      computer: d.target.name,
      phase: d.phase,
      since: new Date(d.since).toISOString(),
      reach: reach.state,
      ...(reach.state === "unreachable" ? { unreachable_since: new Date(reach.since).toISOString() } : {}),
      ...(this.answerInvalid.has(d.target.pin) ? { answer_invalid: answerInvalidWords(d.target.name) } : {}),
      ...(reach.why === "not-paired-there" ? { not_paired_there: DELEGATION_OPEN_PHASES.has(d.phase) || d.deliveredSeq < d.lastSeq ? notPairedJob(d.target.name, d.jobTitle) : notPairedThereWords(d.target.name) } : {}),
      ...(d.lastHeardAt !== undefined ? { last_heard: new Date(d.lastHeardAt).toISOString() } : {}),
      ...(d.jobTitle ? { title: d.jobTitle } : {}),
      ...(d.usage ? { used_there: { tokens: d.usage.tokens, dollars: d.usage.cost, accounts: `${d.target.name}'s, outside this Mac's Orchestra budgets` } } : {}),
      ...(undelivered ? { reports_on_their_way: undelivered } : {}),
      ...(d.stopAskedAt !== undefined ? { stop: reach.state === "reachable" ? "asked" : `asked, not confirmed: ${d.target.name} is not reachable` } : {}),
      ...(d.droppedSends ? { not_delivered: `${d.droppedSends} message${d.droppedSends === 1 ? "" : "s"} to it ${d.droppedSends === 1 ? "was" : "were"} dropped by the stop before ${d.target.name} confirmed ${d.droppedSends === 1 ? "it" : "them"}: never delivered` } : {}),
      ...(d.refusal ? { refused: d.refusal.code } : {}),
      ...(d.phase === "waitingForPerson" ? { waiting: `It waits for the person on ${d.target.name}: they answer by opening the job.` } : {}),
    };
  }

  jobs(chatId: string) {
    return (this.host.conversations.get(chatId)?.delegations ?? []).map((d) => this.forAgent(chatId, d));
  }

  private ref(chatId: string, job: string) {
    const d = this.find(chatId, job.trim());
    if (!d) throw new Refusal("not-found", `This chat has no job "${job}": job_list gives this chat's jobs.`);
    return d;
  }

  /** `job_send`: more work for the same job, written before its call (never sent twice). */
  async send(chatId: string, job: string, text: string): Promise<ToolAnswer> {
    const d = this.ref(chatId, job);
    if (!this.asking) throw new Refusal("unreachable", "Connect is off on this Computer.");
    if (d.stopAskedAt !== undefined) throw new Refusal("refused", `A stop of this job is asked and ${d.target.name} has not confirmed it yet: it takes no new work until then.`);
    if (!d.jobChatId) throw new Refusal("refused", d.phase === "asked" ? `${d.target.name} has not confirmed this job yet: send more when it has.` : `This job was never made on ${d.target.name} (${d.refusal?.code ?? "refused"}).`);
    if ((d.sends?.length ?? 0) >= DELEGATION_LIMITS.sendsPending) throw new Refusal("busy", "Too many messages to this job are still unconfirmed.");
    if (d.orchestra) {
      const pending = this.sending.get(d.id) ?? Promise.resolve();
      const work = pending.catch(() => {}).then(() => this.reserveSend(chatId, d.id, text));
      this.sending.set(d.id, work);
      try { return await work; }
      finally { if (this.sending.get(d.id) === work) this.sending.delete(d.id); }
    }
    const send = { id: randomUUID(), text, at: this.now() };
    // Its own call answers for it from the moment it is written (as a start): no follow sends it too.
    const answer = await this.owned(chatId, d.id, async () => {
      this.put(chatId, d.id, (x) => ({ ...x, sends: [...(x.sends ?? []), send] }));
      await this.host.flush();
      return this.ask(d.target.pin, "peer.job.send", { delegationId: d.id, sendId: send.id, text });
    });
    if (answer.ok) {
      this.put(chatId, d.id, (x) => ({ ...x, sends: (x.sends ?? []).filter((s) => s.id !== send.id) }));
      const parsed = peerJobSendAnswerSchema.safeParse(answer.body);
      if (parsed.success) this.applied(chatId, d.id, parsed.data);
      await this.host.flush();
      return { ...this.forAgent(chatId, this.find(chatId, d.id)!), sent: true };
    }
    if (answer.refusal.code === "unknown" || answer.refusal.code === "timeout") {
      void this.follow(chatId, d.id);
      return { ...this.forAgent(chatId, this.find(chatId, d.id)!), sent: "not confirmed: Cadrega checks with that Computer and never gives the job the words twice" };
    }
    this.put(chatId, d.id, (x) => ({ ...x, sends: (x.sends ?? []).filter((s) => s.id !== send.id) }));
    await this.host.flush();
    if (answer.refusal.code === "unreachable") throw new Refusal("unreachable", `${d.target.name} is not reachable now: nothing was sent.`);
    const r = refusalOf(answer);
    // A thrown refusal is one text: the other side's words delimited by « », which shaping keeps out of them.
    const own = saidThere(answer.refusal.words).said_there;
    throw new Refusal((r.code ?? answer.refusal.code) as never, `${this.refusedWords(d.target.name, r.code ?? answer.refusal.code, answer.refusal.words)}${own ? ` said_there: «${own}»` : ""}`);
  }

  /** `job_stop`. */
  async stopTool(chatId: string, job: string): Promise<ToolAnswer> {
    const d = this.ref(chatId, job);
    const stop = await this.stop(chatId, d.id);
    const now = this.find(chatId, d.id) ?? d;
    return { ...this.forAgent(chatId, now), stop: stop === "gone" ? "nothing of it was at work" : stop === "already" ? "already asked" : now.stopAskedAt !== undefined ? `asked; ${d.target.name} has not confirmed it yet` : "stopped" };
  }

  /** `job_wait`: a short wait for a job of this chat to end or report; the report still comes as a message. */
  async wait(chatId: string, jobs: string[] | undefined, seconds: number, signal?: AbortSignal): Promise<ToolAnswer> {
    const ids = jobs?.length ? jobs.map((j) => this.ref(chatId, j).id) : (this.host.conversations.get(chatId)?.delegations ?? []).filter((d) => DELEGATION_OPEN_PHASES.has(d.phase)).map((d) => d.id);
    const snapshot = new Map(ids.map((id) => [id, this.find(chatId, id)] as const));
    const moved = () => ids.some((id) => {
      const before = snapshot.get(id), now = this.find(chatId, id);
      return !now || !before || now.phase !== before.phase || now.lastSeq !== before.lastSeq;
    });
    if (ids.length && !moved())
      await new Promise<void>((resolve) => {
        const waiter = { chat: chatId, ready: moved, resolve: () => { clearTimeout(timer); this.waiters.delete(waiter); signal?.removeEventListener("abort", waiter.resolve); resolve(); } };
        const timer = setTimeout(waiter.resolve, Math.min(120, Math.max(1, seconds)) * 1000);
        timer.unref?.();
        signal?.addEventListener("abort", waiter.resolve, { once: true });
        this.waiters.add(waiter);
      });
    return { jobs: ids.map((id) => this.find(chatId, id)).filter((d): d is Delegation => !!d).map((d) => this.forAgent(chatId, d)), next: "Reports reach you by themselves as messages; if your next step does not need one now, end your turn." };
  }
}

export { Refusal as DelegationRefusal };

type ComputersArgs = { [K in ComputersTool]: { name: K; args: ReturnType<(typeof COMPUTERS_TOOL_INPUTS)[K]["parse"]> } }[ComputersTool];
/** A call of the agent's tool, its arguments read with the tool's own schema (unknown tools and wrong fields refused). */
export function parseComputersCall(name: string, args: Record<string, unknown>): ComputersArgs {
  if (!(COMPUTERS_TOOLS as readonly string[]).includes(name)) throw new Error(`Unknown tool ${name}`);
  const schema = COMPUTERS_TOOL_INPUTS[name as ComputersTool];
  return { name, args: schema.parse(args ?? {}) } as ComputersArgs;
}
