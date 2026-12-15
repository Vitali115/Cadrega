import { randomUUID } from "node:crypto";
import { it, expect } from "vitest";
import type { Delegation, OrchestraScore, PlanJobReport } from "@cadrega/contracts";
import { resultReference } from "./delegations-plan";
import { ExecutionIndex, newRemoteRef, readyRemoteTasks, revive, stripRemoteBindings, taskOutcome } from "./orchestra-remote";

const dest = { pin: "M".repeat(43), name: "mini" };
const ref = newRemoteRef(dest), execution = { kind: "remote" as const, ref };
const report: PlanJobReport = { generation: 1, inputId: ref.inputId, seq: 1, settled: true, turnId: "t",
  text: "37", startedAt: 1, at: 2, status: "completed" };
const job: Delegation = { id: ref.delegationId, target: dest, start: { task: "go" }, phase: "done", lastSeq: 1,
  since: 1, createdAt: 1, deliveredSeq: 1, orchestra: { version: 1, key: "s:t", generation: 1,
    inputId: ref.inputId, expectedAfter: 0, result: resultReference(ref.delegationId, report) } };

it("reserves each parent/key once and fences other destinations and local links", () => {
  const index = new ExecutionIndex();
  index.remember("p", "local", { kind: "local", chat: "c" });
  expect(() => index.reserve("p", "local", dest)).toThrow("binding_conflict");
  const saved = index.reserve("p", "r", dest);
  expect(index.reserve("p", "r", dest)).toEqual(saved);
  expect(index.reserve("p2", "r", dest)).not.toEqual(saved);
  expect(() => index.reserve("p", "r", { ...dest, project: "/tmp" })).toThrow("binding_conflict");
});

it("recomputes FIFO per pin and counts legacy jobs and open sends toward both limits", () => {
  const queue = Array.from({ length: 7 }, (_, position) => ({ parentId: "p", key: String(position), order: 1, position, pin: position === 6 ? "B" : "A" })).reverse();
  const active = { ...job, target: { pin: "A", name: "" }, phase: "working" as const, orchestra: undefined };
  expect(readyRemoteTasks(queue, [["q", active]]).map(t => t.key)).toEqual(["0", "1", "2", "6"]);
  expect(readyRemoteTasks(queue, Array.from({ length: 64 }, () => ["p", active] as const))).toEqual([]);
});

it("requires a coherent settled cached proof, including handoff policy", () => {
  expect(taskOutcome(execution, { delegation: job })).toBe("pending");
  for (const delta of [{ settled: false }, { inputId: randomUUID() }, { text: "tampered" }, { generation: 2 }])
    expect(taskOutcome(execution, { delegation: job, report: { ...report, ...delta } })).toBe("pending");
  expect(taskOutcome(execution, { delegation: job, report })).toBe("completed");
  expect(taskOutcome(execution, { delegation: { ...job, stopAskedAt: 0 }, report })).toBe("pending");
  expect(taskOutcome(execution, { delegation: { ...job, phase: "stopped" } })).toBe("failed");
  const required = { ...job, orchestra: { ...job.orchestra!, handoff: "required" as const } };
  expect(taskOutcome(execution, { delegation: required, report })).toBe("failed");
  const good = { ...report, text: '\x60\x60\x60cadrega-handoff\n{"v":1,"status":"done","summary":"ok"}\n\x60\x60\x60' };
  required.orchestra.result = resultReference(job.id, good);
  expect(taskOutcome(execution, { delegation: required, report: good })).toBe("completed");
  const resumed = { ...good, resumed: true as const };
  required.orchestra.result = resultReference(job.id, resumed);
  expect(taskOutcome(execution, { delegation: required, report: resumed })).toBe("failed");
});

it("revives only recoverable dependants and strips active state on copy", () => {
  const task = { id: "t", title: "test", state: "started" as const, needs: [], prompt: "go", remote: ref };
  const skipped = { id: "u", title: "u", state: "skipped" as const, needs: ["t"], prompt: "u", skippedFor: "t" };
  const score: OrchestraScore = { id: "s", title: "s", onFailure: "continue", tell: "end", createdAt: 1, endedAt: 2, tasks: [task, skipped] };
  const next = { ...ref, generation: 2, inputId: randomUUID() };
  expect(revive(score, ref, ref, () => "completed")).toBe(score);
  expect(revive(score, ref, next, () => "completed").tasks[1]?.state).toBe("blocked");
  expect(revive({ ...score, halted: true }, ref, next, () => "completed").tasks[1]?.state).toBe("skipped");
  const copy = stripRemoteBindings({ scores: [score], delegations: [job], intents: [ref] });
  expect(JSON.stringify(copy)).not.toContain(ref.pin);
  expect(JSON.stringify(copy)).not.toContain(ref.inputId);
  expect(copy.scores[0]?.tasks[0]?.state).toBe("skipped");
  expect(score.tasks[0]?.state).toBe("started");
});
