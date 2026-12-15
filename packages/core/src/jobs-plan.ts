import {
  DELEGATION_LIMITS, PeerRefused, jobReportBytes, shapeForeign,
  type JobRecord, type JobReportMeta, type OwnerPlan, type PlanInput, type PlanJobReport, type PlanSeed,
} from "@cadrega/contracts";
import { scrubSecrets } from "../../shared/src/secrets";

/** The seed is written with the first Outbox entry by launch, including across a crash before drain. */
export function ownerPlan(job: JobRecord): OwnerPlan | undefined {
  if (job.plan) return job.plan;
  const seed = job.queued?.[0]?.planSeed;
  if (!seed) return;
  return {
    seed, revision: 1, inputs: [seed.inputId], pendingInputs: [inputOf(seed)],
    settledGeneration: 0, ackedThrough: 0, unacked: [],
  };
}

export function inputOf({ generation, inputId }: PlanInput): PlanInput {
  return { generation, inputId };
}

export function checkPlanInput(plan: OwnerPlan | undefined, input: PlanInput | undefined, start: boolean) {
  if (!plan && !input) return false;
  if (!plan || !input || (start && input.generation !== 1))
    throw new PeerRefused("refused", "Incompatible job or generation.");
  if (plan.inputs[input.generation - 1] === input.inputId) return true;
  if (start || input.generation !== plan.inputs.length + 1 || plan.inputs.includes(input.inputId))
    throw new PeerRefused("refused", "Conflicting input or generation.");
  if (plan.pendingInputs.length >= DELEGATION_LIMITS.sendsPending + 1)
    throw new PeerRefused("busy", "Too many pending inputs.");
  return false;
}

export function enqueueInput(plan: OwnerPlan, input: PlanInput): OwnerPlan {
  return { ...plan, revision: plan.revision + 1, inputs: [...plan.inputs, input.inputId],
    pendingInputs: [...plan.pendingInputs, inputOf(input)] };
}

export function finishPlanTurn(plan: OwnerPlan, meta: JobReportMeta, awaiting: boolean): OwnerPlan {
  const input = plan.pendingInputs[0]!;
  const settled = !awaiting;
  const resumed = meta.resumed || plan.resumed;
  return {
    ...plan, revision: plan.revision + 1,
    pendingInputs: settled ? plan.pendingInputs.slice(1) : plan.pendingInputs,
    awaitingSynthesis: awaiting ? input : undefined, resumed: awaiting ? resumed : undefined,
    settledGeneration: settled ? input.generation : plan.settledGeneration,
    unacked: [...plan.unacked, { ...meta, ...input, settled, ...(resumed ? { resumed } : {}) }],
  };
}

/** Keep both ends. Bisect UTF-16 offsets, adjusting to whole scalars, and measure the final JSON. */
export function cutPlanReportText(report: PlanJobReport): PlanJobReport {
  const fits = (value: PlanJobReport) => jobReportBytes(value) <= DELEGATION_LIMITS.reportBytes;
  if (fits(report)) return report;
  const { text } = report;
  const take = (n: number): PlanJobReport => {
    let a = Math.ceil(n / 2), b = text.length - Math.floor(n / 2);
    if (a && /[\uD800-\uDBFF]/.test(text[a - 1]!)) a--;
    if (b < text.length && /[\uDC00-\uDFFF]/.test(text[b]!)) b++;
    return { ...report, text: text.slice(0, a) + "\n[…]\n" + text.slice(b), cut: true };
  };
  let lo = 0, hi = Math.min(text.length, DELEGATION_LIMITS.reportBytes);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(take(mid))) lo = mid;
    else hi = mid - 1;
  }
  if (!fits(take(lo))) throw new PeerRefused("too-large", "Report metadata too large.");
  return take(lo);
}

export function maskPlanReport(report: PlanJobReport): PlanJobReport {
  const failure = report.failure;
  return cutPlanReportText({
    ...report, text: scrubSecrets(report.text),
    ...(report.reason ? { reason: scrubSecrets(report.reason).slice(0, 32) } : {}),
    ...(report.freshSession ? { freshSession: { ...report.freshSession, provider: scrubSecrets(report.freshSession.provider).slice(0, 32) } } : {}),
    ...(failure ? { failure: { ...failure, class: scrubSecrets(failure.class).slice(0, 32),
      ...(failure.message ? { message: scrubSecrets(failure.message).slice(0, 2000) } : {}) } } : {}),
  });
}

export function planSeed(input: PlanInput & { task: string; handoff?: PlanSeed["handoff"] }): PlanSeed {
  return { ...inputOf(input), handoff: input.handoff, objective: shapeForeign(scrubSecrets(input.task), 160).slice(0, 160) };
}

/** Provider-only portion of the continuity bridge. Pass only the previous job report from its runId. */
export function jobContinuityFrame(job: JobRecord, options: {
  history: boolean; fresh?: boolean; resumed?: boolean; previous?: string; alreadyQuoted?: boolean;
}): string {
  const plan = ownerPlan(job), input = plan?.pendingInputs[0];
  if (!plan || !input || !options.history || !(options.fresh || options.resumed)) return "";
  const previous = options.alreadyQuoted ? "" : options.previous
    ? shapeForeign(scrubSecrets(options.previous), 300).slice(0, 300) : "Previous result unavailable.";
  return [
    `Job ${plan.seed.inputId}, generation ${input.generation}.`,
    ...(options.resumed || plan.resumed ? ["Resumed. Earlier work may be incomplete."] : []),
    plan.seed.objective, previous,
  ].filter(Boolean).join("\n").slice(0, 600).replace(/\p{Surrogate}/gu, "�");
}
