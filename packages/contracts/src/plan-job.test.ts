import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import fixtures from "./fixtures/delegation.json";
import {
  DELEGATION_LIMITS, PEER_JOB_VERBS, PEER_JOB_PLAN_VERBS, jobReportBytes, jsonBytes,
  peerJobPlanStartSchema, peerJobPlanSendSchema, peerJobPlanStateSchema, peerJobPlanStateAnswerSchema,
  peerJobStartSchema, peerJobSendSchema, peerJobStateSchema, peerJobStopSchema, placementSchema, executionSchema,
  remoteBindingSchema, planJobReportSchema,
} from "./delegation";
import { PEER_CALL_MAX_BYTES, PEER_ANSWER_MAX_BYTES, PEER_PUSH_MAX_BYTES, PEER_VERB } from "./peer";

const base = fixtures.peer["peer.job.start"].ask;
const { delegationId } = base;
const input = { generation: 1, inputId: randomUUID() };
const send = { delegationId, ...input, sendId: input.inputId, text: "ok" };
const ask = { delegationId, afterSeq: 4, ackedThrough: 1 };
const state = { delegationId, phase: "done", jobChatId: "job", title: "", since: 1, lastSeq: 1 };
const report = { ...input, settled: true, seq: 1, turnId: "t", startedAt: 0, at: 1, status: "completed", text: "ok" };

it("registers three negotiable verbs and leaves every v1 request strict", () => {
  expect(Object.keys(PEER_JOB_PLAN_VERBS)).toHaveLength(3);
  for (const [name, value] of Object.entries(PEER_JOB_PLAN_VERBS)) {
    expect(PEER_JOB_VERBS[name as keyof typeof PEER_JOB_VERBS]).toBe(value);
    expect(name).toMatch(PEER_VERB);
  }
  expect(peerJobStartSchema.safeParse({ ...base, ...input }).success).toBe(false);
  expect(peerJobStateSchema.safeParse(ask).success).toBe(false);
  expect(peerJobSendSchema.safeParse(send).success).toBe(false);
  expect(peerJobStopSchema.safeParse({ delegationId, ...input }).success).toBe(false);
  expect(peerJobPlanStartSchema.parse({ ...base, ...input, handoff: "required" }).handoff).toBe("required");
  expect(peerJobPlanSendSchema.parse(send)).toEqual(send);
  expect(peerJobPlanStateSchema.parse(ask)).toEqual(ask);
  for (const fields of [{ generation: 0 }, { inputId: "other" }, { extra: 1 }, { handoff: "bad" }])
    expect(peerJobPlanStartSchema.safeParse({ ...base, ...input, ...fields }).success).toBe(false);
  expect(peerJobPlanSendSchema.safeParse({ ...send, sendId: randomUUID() }).success).toBe(false);
  expect(peerJobPlanStateSchema.safeParse({ ...ask, ackedThrough: 5 }).success).toBe(false);
});

it("requires a single execution identity and a computer for project", () => {
  const ref = { ...input, delegationId, pin: fixtures.computers.mini, name: "mini" };
  expect(placementSchema.safeParse({ project: "/tmp" }).success).toBe(false);
  expect(executionSchema.safeParse({ kind: "remote", ref, chat: "c" }).success).toBe(false);
  expect(executionSchema.parse({ kind: "remote", ref })).toEqual({ kind: "remote", ref });
  expect(remoteBindingSchema.safeParse({ version: 1, key: "a", ...input, expectedAfter: -1 }).success).toBe(false);
});

it("counts complete envelopes and refuses oversized report JSON including escaped bytes", () => {
  const body = peerJobPlanStartSchema.parse({ ...base, ...input, task: "\u0001".repeat(32000), place: { project: "\u0001".repeat(4096) } });
  expect(jsonBytes({ callId: randomUUID(), verb: "peer.job.plan.start", body })).toBeLessThan(PEER_CALL_MAX_BYTES);
  expect(jsonBytes({ topic: "peer.job.changed", seq: 1, body: state })).toBeLessThan(PEER_PUSH_MAX_BYTES);
  const full = { ...report, text: "x".repeat(DELEGATION_LIMITS.reportBytes - jsonBytes({ ...report, text: "" })) };
  expect(jobReportBytes(planJobReportSchema.parse(full))).toBe(160 * 1024);
  expect(planJobReportSchema.safeParse({ ...full, text: full.text + "🙂" }).success).toBe(false);
  const reply = { ...state, revision: 1, firstAvailableSeq: 1, pendingInputs: [], settledGeneration: 1, sends: [], reports: [full] };
  expect(jsonBytes({ ok: true, body: peerJobPlanStateAnswerSchema.parse(reply) })).toBeLessThan(PEER_ANSWER_MAX_BYTES);
  expect(peerJobPlanStateAnswerSchema.safeParse({ ...reply, reports: [full, full, full, full] }).success).toBe(false);
  expect(peerJobPlanStateAnswerSchema.safeParse({ ...reply, reports: [{ ...report, inputId: undefined }] }).success).toBe(false);
});
