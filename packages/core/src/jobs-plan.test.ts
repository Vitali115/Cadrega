import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { jobReportBytes, jobRecordSchema, type Conversation, type JobRecord, type PeerJobPlanStateAnswer } from "@cadrega/contracts";
import { Jobs, type JobsHost } from "./jobs";
import { cutPlanReportText, jobContinuityFrame, ownerPlan, planSeed } from "./jobs-plan";
import { PeerTable } from "./peer-road";

const pin = "A".repeat(43), id = randomUUID(), first = randomUUID();
const start = { delegationId: id, askingChatId: "a", askingTitle: "hello", task: "objective", generation: 1, inputId: first };
const send = (generation: number, inputId = randomUUID()) => ({ delegationId: id, sendId: inputId, inputId, generation, text: "more" });

function setup() {
  const conversations = new Map<string, Conversation>();
  const signals = { enabled: true, waiting: false, run: "", count: 0 };
  const host: JobsHost = {
    conversations, closing: () => false, flush: async () => {}, write: c => { conversations.set(c.id, c); },
    launch: async ({ first, origin }) => {
      signals.count++;
      const c = { id: "job", jobOrigin: origin, job: { reports: [], sends: [], queued: [first] } } as unknown as Conversation;
      conversations.set(c.id, c);
      return c;
    },
    permissionsAt: () => ({} as Conversation["permissions"]),
    queue: async (chat, id) => {
      signals.run = randomUUID();
      jobs.turnOpened(chat, signals.run, { admittedFrom: id });
      return "sent";
    },
    offered: async () => ({ providers: [{ provider: "demo", models: [] }], defaultSelection: null }),
    available: () => true, place: async () => null, stop: async () => "gone",
    running: () => signals.run ? { runId: signals.run, startedAt: 1 } : undefined,
    asked: () => undefined, answer: async () => "masked sk-" + "X".repeat(32),
    usage: async () => undefined, resume: async () => { signals.run = randomUUID(); jobs.turnOpened("job", signals.run); return true; },
    lastTurn: async () => undefined, awaitingSynthesis: () => signals.waiting,
  };
  const table = new PeerTable({ jobsAccepted: async () => signals.enabled });
  const jobs = new Jobs(host);
  jobs.register(table);
  const call = (verb: string, body: unknown, from = pin) => table.call({ verb: "peer.job." + verb, callId: randomUUID(), body }, { pin: from, name: "asker" });
  const state = async (afterSeq = 0, ackedThrough = 0) => {
    const reply = await call("plan.state", { delegationId: id, afterSeq, ackedThrough });
    if (!reply.ok) throw new Error(JSON.stringify(reply));
    return reply.body as PeerJobPlanStateAnswer;
  };
  const end = async (quit = false) => {
    const c = conversations.get("job")!;
    host.write(jobs.atTurnEnd(c, { turnId: randomUUID(), runId: signals.run, status: "completed", startedAt: 1, at: 2, quit }));
    signals.run = "";
    if (!quit) await jobs.turnEnded("job");
  };
  return { jobs, signals, call, state, end, record: () => conversations.get("job")!.job! };
}

it("gates only start/send, fences origins and rejects collisions and legacy sends", async () => {
  const { call, signals, state, jobs } = setup();
  try {
    signals.enabled = false;
    expect(await call("plan.start", start)).toMatchObject({ refusal: { code: "jobs-off" } });
    signals.enabled = true;
    const replies = await Promise.all([call("plan.start", start), call("plan.start", start)]);
    expect(replies).toMatchObject([{ body: { created: true } }, { body: { created: false } }]);
    expect(signals.count).toBe(1);
    expect(await call("plan.start", { ...start, askingChatId: "other" })).toMatchObject({ refusal: { code: "not-yours" } });
    expect(await call("plan.start", { ...start, inputId: randomUUID() })).toMatchObject({ ok: false });
    expect(await call("plan.send", send(3))).toMatchObject({ ok: false });
    expect(await call("plan.send", send(2, first))).toMatchObject({ ok: false });
    expect(await call("send", { delegationId: id, sendId: randomUUID(), text: "bad" })).toMatchObject({ ok: false });
    expect(await call("plan.state", { delegationId: id, afterSeq: 0, ackedThrough: 0 }, "B".repeat(43))).toMatchObject({ refusal: { code: "not-yours" } });
    signals.enabled = false;
    expect(await call("plan.send", send(2))).toMatchObject({ refusal: { code: "jobs-off" } });
    expect((await state()).pendingInputs).toHaveLength(1);
    expect(await call("stop", { delegationId: id })).toMatchObject({ ok: true });
  } finally { jobs.close(); }
});

it("keeps the generation through synthesis and drains FIFO before returning to private turns", async () => {
  const { call, signals, jobs, state, end } = setup();
  try {
    await call("plan.start", start);
    const next = send(2);
    await call("plan.send", next);
    expect(await call("plan.send", next)).toMatchObject({ body: { duplicate: true } });
    signals.waiting = true;
    await end();
    expect(signals.run).toBe("");
    expect(await state()).toMatchObject({ phase: "working", settledGeneration: 0, reports: [{ inputId: first, settled: false }] });
    signals.run = "synthesis";
    jobs.turnOpened("job", signals.run);
    signals.waiting = false;
    await end();
    expect(signals.run).toBeTruthy();
    await end();
    const done = await state();
    expect(done).toMatchObject({ phase: "done", settledGeneration: 2, pendingInputs: [],
      reports: [{ settled: false }, { inputId: first, settled: true }, { inputId: next.inputId, generation: 2, settled: true }] });
    expect(JSON.stringify(done)).not.toContain("sk-");
    signals.run = "private";
    jobs.turnOpened("job", signals.run);
    await end();
    expect((await state()).lastSeq).toBe(3);
  } finally { jobs.close(); }
});

it("keeps more than 32 unconfirmed reports through pagination, then prunes only a monotonic ack", async () => {
  const { call, state, jobs, end, record } = setup();
  try {
    await call("plan.start", start);
    await end();
    for (let n = 2; n <= 35; n++) {
      expect((await call("plan.send", send(n))).ok).toBe(true);
      await end();
    }
    expect(jobRecordSchema.parse(record()).plan?.unacked).toHaveLength(35);
    expect((await state(32)).reports).toHaveLength(3);
    expect(await state()).toMatchObject({ firstAvailableSeq: 1, more: true });
    expect((await state(30, 20)).firstAvailableSeq).toBe(21);
    expect((await state(4, 2)).firstAvailableSeq).toBe(21);
  } finally { jobs.close(); }
});

it("recovers a cut generation and limits the local provider frame", async () => {
  const { call, jobs, state, end, record } = setup();
  try {
    await call("plan.start", start);
    const job = record();
    const frame = jobContinuityFrame(job, { history: true, resumed: true, previous: "🙂".repeat(999) });
    expect(frame.length).toBeLessThanOrEqual(600);
    expect(frame).toContain(first);
    expect(jobContinuityFrame(job, { history: false, fresh: true })).toBe("");
    expect(jobContinuityFrame(job, { history: true })).toBe("");
    await end(true);
    await jobs.init();
    await end();
    expect((await state()).reports).toMatchObject([{ inputId: first, generation: 1, resumed: true }]);
    const seed = planSeed(start);
    expect(ownerPlan({ queued: [{ planSeed: seed }] } as JobRecord)?.pendingInputs[0]?.inputId).toBe(first);
  } finally { jobs.close(); }
});

it("counts bytes after all fields, preserving Unicode at both ends", () => {
  const report = cutPlanReportText({ inputId: first, generation: 1, settled: true, seq: 1, turnId: "t",
    status: "completed", startedAt: 1, at: 2, text: "HEAD" + '🙂"\n'.repeat(65000) + "TAIL" });
  expect(jobReportBytes(report)).toBeLessThanOrEqual(160 * 1024);
  expect(report.text).toMatch(/^HEAD.*TAIL$/s);
  expect(report.text).not.toMatch(/\p{Surrogate}/u);
  expect(report.cut).toBe(true);
});

it("reports an interrupted synthesis after restart instead of promoting provisional work", async () => {
  const { call, signals, jobs, state, end } = setup();
  try {
    await call("plan.start", start);
    signals.waiting = true;
    await end();
    signals.waiting = false;
    await jobs.init();
    expect((await state()).reports).toMatchObject([
      { generation: 1, inputId: first, settled: false },
      { generation: 1, inputId: first, settled: true, reason: "synthesis", status: "interrupted", text: "" },
    ]);
  } finally { jobs.close(); }
});

it("limits crash recovery to three attempts and completes the same input as interrupted on the fourth", async () => {
  const { call, jobs, state, end } = setup();
  try {
    await call("plan.start", start);
    for (let attempt = 0; attempt < 4; attempt++) {
      await end(true);
      await jobs.init();
    }
    expect((await state()).reports).toMatchObject([{ inputId: first, generation: 1, settled: true, reason: "restart", status: "interrupted" }]);
  } finally { jobs.close(); }
});
