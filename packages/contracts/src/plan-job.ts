import { z } from "zod";
import { CHAT_ID, COMPUTER_ID } from "./projects";
import type * as Legacy from "./delegation";

const count = z.number().int().nonnegative();
const generation = z.number().int().positive();
const id = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const project = z.string().trim().min(1).max(4096);
const key = z.string().min(1).max(256);
const handoffMode = z.enum(["off", "prefer", "required"]);
export const planInputSchema = z.strictObject({ generation, inputId: z.string().uuid() });
export type PlanInput = z.infer<typeof planInputSchema>;
export const placementSchema = z.strictObject({
  computer: z.string().trim().min(1).max(128).optional(), project: project.optional(),
}).refine(p => !p.project || !!p.computer, "project requires computer");
export type Placement = z.infer<typeof placementSchema>;
export const remoteRefSchema = planInputSchema.extend({
  pin: z.string().regex(COMPUTER_ID), name: z.string().max(64), delegationId: id, project: project.optional(),
});
export type RemoteRef = z.infer<typeof remoteRefSchema>;

const line = z.string().trim().min(1).max(160);
const handoff = z.strictObject({
  v: z.literal(1), status: z.enum(["done", "partial", "blocked", "failed"]),
  summary: z.string().trim().min(1).max(320),
  commits: z.array(z.string().regex(/^[0-9a-f]{7,64}$/i)).max(6).optional(),
  tests: z.array(line).max(6).optional(), blockers: z.array(line).max(4).optional(),
});
export const resultRefSchema = z.strictObject({
  delegationId: id, generation, seq: generation, turnId: z.string().min(1).max(128),
  status: z.enum(["completed", "failed", "interrupted"]),
  cut: z.literal(true).optional(), resumed: z.literal(true).optional(),
  handoff: handoff.optional(), digest: z.string().regex(/^[0-9a-f]{64}$/),
});
export type ResultRef = z.infer<typeof resultRefSchema>;
export const remoteBindingSchema = planInputSchema.extend({
  version: z.literal(1), key, score: z.strictObject({ id: key, task: key }).optional(),
  expectedAfter: count, result: resultRefSchema.optional(),
  waiting: z.enum(["dispatch", "settle", "gap", "unconfirmed"]).optional(),
  handoff: handoffMode.optional(), revision: count.optional(), ackedThrough: count.optional(),
  stoppedThrough: count.optional(),
  gap: z.strictObject({ from: generation, to: generation }).optional(),
});
export type RemoteBinding = z.infer<typeof remoteBindingSchema>;
export const executionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("local"), chat: z.string().regex(CHAT_ID) }),
  z.strictObject({ kind: z.literal("remote"), ref: remoteRefSchema }),
]);
export type Execution = z.infer<typeof executionSchema>;

export const planSeedSchema = planInputSchema.extend({
  handoff: handoffMode.optional(), objective: z.string().max(160),
});
export type PlanSeed = z.infer<typeof planSeedSchema>;
export const planCorrelation = { ...planInputSchema.shape, settled: z.boolean() };

/** Build from the v1 shapes without importing a runtime cycle or weakening the legacy readers. */
export function planJobContracts(legacy: Pick<typeof Legacy,
  "peerJobStartSchema" | "peerJobSendSchema" | "peerJobStateSchema" | "peerJobStateAnswerSchema" |
  "peerJobStartAnswerSchema" | "peerJobSendAnswerSchema" | "jobReportSchema" | "DELEGATION_LIMITS" | "jsonBytes"
>) {
  const limits = legacy.DELEGATION_LIMITS;
  const details = {
    usage: legacy.peerJobStateAnswerSchema.shape.usage.unwrap().strict().optional(),
    asked: legacy.peerJobStateAnswerSchema.shape.asked.unwrap().strict().optional(),
  };
  const report = legacy.jobReportSchema.extend({
    ...planCorrelation,
    failure: legacy.jobReportSchema.shape.failure.unwrap().strict().optional(),
    freshSession: legacy.jobReportSchema.shape.freshSession.unwrap().strict().optional(),
  }).strict()
    .refine(r => legacy.jsonBytes(r) <= limits.reportBytes);
  const state = legacy.peerJobStateAnswerSchema.extend({
    ...details, revision: count, firstAvailableSeq: generation, settledGeneration: count,
    pendingInputs: z.array(planInputSchema).max(limits.sendsPending + 1),
    reports: z.array(report).max(limits.reportsPerRead),
  }).strict().refine(s => s.firstAvailableSeq <= s.lastSeq + 1 &&
    s.reports.every(r => r.seq >= s.firstAvailableSeq && r.seq <= s.lastSeq &&
      (!r.settled || r.generation <= s.settledGeneration)) &&
    s.reports.reduce((n, r) => n + legacy.jsonBytes(r), 0) <= limits.stateBytes);
  return {
    planJobReportSchema: report,
    peerJobPlanStartSchema: legacy.peerJobStartSchema.extend({ ...planInputSchema.shape, handoff: handoffMode.optional() }),
    peerJobPlanStartAnswerSchema: legacy.peerJobStartAnswerSchema.extend(details).strict(),
    peerJobPlanSendSchema: legacy.peerJobSendSchema.extend(planInputSchema.shape).refine(b => b.sendId === b.inputId),
    peerJobPlanSendAnswerSchema: legacy.peerJobSendAnswerSchema.extend(details).strict(),
    peerJobPlanStateSchema: legacy.peerJobStateSchema.extend({ ackedThrough: count }).refine(b => b.ackedThrough <= b.afterSeq),
    peerJobPlanStateAnswerSchema: state,
  };
}
