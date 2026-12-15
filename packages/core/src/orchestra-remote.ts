import { randomUUID, createHash } from "node:crypto";
import {
  DELEGATION_LIMITS, DELEGATION_OPEN_PHASES, remoteRefSchema,
  type Delegation, type Execution, type PlanJobReport, type RemoteRef, type ResultRef,
  type OrchestraScore, type ScoreTask,
} from "@cadrega/contracts";
import { handoffVerdict } from "./orchestra-handoff";

export type Outcome = "pending" | "completed" | "failed";
export interface RemoteDestination { pin: string; name: string; project?: string }
export function newRemoteRef({ pin, name, project }: RemoteDestination): RemoteRef {
  return remoteRefSchema.parse({ pin, name, project, delegationId: randomUUID(), generation: 1, inputId: randomUUID() });
}

const slot = (parent: string, key: string) => JSON.stringify([parent, key]);

/** Rebuild from local links, stored plans, pending intents and delegation receipts before advancing. */
export class ExecutionIndex {
  private entries = new Map<string, Execution>();
  remember(parent: string, key: string, execution: Execution) {
    const id = slot(parent, key), old = this.entries.get(id);
    if (old) {
      if (execution.kind === "local") {
        if (old.kind !== "local" || old.chat !== execution.chat) throw new Error("binding_conflict");
      } else {
        const ref = execution.ref;
        if (old.kind !== "remote" || old.ref.delegationId !== ref.delegationId || old.ref.pin !== ref.pin ||
          old.ref.project !== ref.project || (old.ref.generation === ref.generation && old.ref.inputId !== ref.inputId))
          throw new Error("binding_conflict");
        if (old.ref.generation > ref.generation) return;
      }
    }
    this.entries.set(id, execution);
  }
  resolve(parent: string, key: string) { return this.entries.get(slot(parent, key)); }
  reserve(parent: string, key: string, target: RemoteDestination) {
    const old = this.resolve(parent, key);
    if (old) {
      if (old.kind !== "remote" || old.ref.pin !== target.pin || old.ref.project !== target.project)
        throw new Error("binding_conflict");
      return old.ref;
    }
    const ref = newRemoteRef(target);
    this.remember(parent, key, { kind: "remote", ref });
    return ref;
  }
}

export interface RemoteCandidate { parentId: string; key: string; pin: string; order: number; position: number }
/** Deterministic FIFO from the durable blocked tasks. Recompute under the scheduler lock at every capacity event. */
export function readyRemoteTasks(queue: readonly RemoteCandidate[], active: Iterable<readonly [string, Delegation]>) {
  const pins = new Map<string, number>(), chats = new Map<string, number>(), reserved = new Set<string>();
  const take = (chat: string, pin: string) => {
    pins.set(pin, (pins.get(pin) ?? 0) + 1);
    chats.set(chat, (chats.get(chat) ?? 0) + 1);
  };
  for (const [chat, d] of active) {
    if (d.orchestra) reserved.add(slot(chat, d.orchestra.key));
    if (DELEGATION_OPEN_PHASES.has(d.phase) || d.sends?.length || d.stopAskedAt !== undefined) take(chat, d.target.pin);
  }
  const blocked = new Set<string>();
  return [...queue].sort((a, b) => a.order - b.order || a.position - b.position).filter(t => {
    const id = slot(t.parentId, t.key);
    if (reserved.has(id) || blocked.has(t.pin)) return false;
    if ((pins.get(t.pin) ?? 0) >= DELEGATION_LIMITS.jobsAtOnce || (chats.get(t.parentId) ?? 0) >= DELEGATION_LIMITS.perChat) {
      blocked.add(t.pin);
      return false;
    }
    reserved.add(id);
    take(t.parentId, t.pin);
    return true;
  });
}

export function matchesResult(ref: ResultRef, report: PlanJobReport) {
  return report.settled && report.seq === ref.seq && report.turnId === ref.turnId && report.status === ref.status &&
    report.generation === ref.generation && report.cut === ref.cut && report.resumed === ref.resumed &&
    createHash("sha256").update(report.text).digest("hex") === ref.digest;
}

/** Caller supplies a persisted proof (bridge.result), never a push or the last text on the wire. */
export function taskOutcome(execution: Execution, context: {
  local?: (chat: string) => Outcome; delegation?: Delegation; report?: PlanJobReport;
}): Outcome {
  if (execution.kind === "local") return context.local?.(execution.chat) ?? "pending";
  const { delegation: d, report } = context;
  const b = d?.orchestra, ref = execution.ref;
  if (!d || !b || d.id !== ref.delegationId || d.target.pin !== ref.pin || d.start.place?.project !== ref.project ||
      b.inputId !== ref.inputId || b.generation !== ref.generation || d.sends?.length || d.stopAskedAt !== undefined ||
      DELEGATION_OPEN_PHASES.has(d.phase) || b.gap) return "pending";
  if (d.refusal || d.phase === "stopped") return "failed";
  if (b.waiting) return "pending";
  if (d.phase === "failed") return "failed";
  const result = b.result;
  if (!report || !result || result.delegationId !== d.id || report.inputId !== b.inputId ||
      result.generation !== b.generation || result.seq <= b.expectedAfter || result.seq !== d.lastSeq ||
      !matchesResult(result, report)) return "pending";
  if (d.phase !== "done" || report.status !== "completed") return "pending";
  return handoffVerdict({ mode: b.handoff, text: report.text, status: report.status, provisional: report.resumed }).advance
    ? "completed" : "failed";
}

/** Only an explicit send on this binding can revive dependent tasks. Already dispatched inputs stay pinned. */
export function revive<T extends OrchestraScore & { halted?: boolean }>(
  score: T, before: RemoteRef, after: RemoteRef, outcome: (task: ScoreTask) => Outcome,
): T {
  if (score.halted || score.onFailure === "stop" || before.pin !== after.pin || before.delegationId !== after.delegationId ||
    after.generation <= before.generation || after.inputId === before.inputId) return score;
  const source = score.tasks.find(t => {
    const ref = (t as ScoreTask & { remote?: RemoteRef }).remote;
    return t.state === "started" && ref?.delegationId === after.delegationId && ref.pin === after.pin &&
      ref.project === after.project && (ref.inputId === before.inputId || ref.inputId === after.inputId);
  });
  if (!source || outcome(source) !== "completed") return score;
  const back = new Set([source.id]);
  let tasks = score.tasks;
  for (;;) {
    const n = back.size;
    tasks = tasks.map(t => {
      if (t.state !== "skipped" || !t.skippedFor || !t.needs.some(id => back.has(id))) return t;
      const still = t.needs.find(id => {
        const need = tasks.find(other => other.id === id);
        return !need || (!back.has(id) && outcome(need) === "failed");
      });
      if (still) return { ...t, skippedFor: still, error: `"${still}" did not complete` };
      back.add(t.id);
      const { skippedFor: _lost, error: _reason, ...rest } = t;
      return { ...rest, state: "blocked" };
    });
    if (n === back.size) break;
  }
  return back.size === 1 ? score : { ...score, tasks, endedAt: undefined };
}

/** For archive copies only. Never let a former remote task become a runnable local task. */
export function stripRemoteBindings<T extends object>(record: T): T {
  if (Array.isArray(record)) return record.map(stripRemoteBindings) as T;
  const copy = { ...record } as Record<string, unknown>;
  if (copy.remote || copy.remoteRef || copy.computer || copy.placement || copy.kind === "remote" || (copy.execution as Execution | undefined)?.kind === "remote") {
    copy.state = "skipped";
    copy.error = "Historical remote work";
    delete copy.skippedFor;
    delete copy.chat;
    delete copy.project;
    delete copy.execution;
  }
  for (const field of ["remote", "computer", "placement", "pin", "binding", "bindings", "generation", "inputId",
    "delegationId", "delegations", "delegationsRevision", "intents", "intent", "manifest", "inputs", "result", "resultRef",
    "cache", "target", "jobOrigin", "job", "ref", "remoteRef", "planIntents"]) delete copy[field];
  if ((copy.orchestra as { inputId?: string } | undefined)?.inputId) delete copy.orchestra;
  if (copy.score && typeof copy.score === "object") copy.score = stripRemoteBindings(copy.score);
  for (const field of ["tasks", "scores"]) {
    if (Array.isArray(copy[field])) copy[field] = copy[field].map(stripRemoteBindings);
  }
  return copy as T;
}
