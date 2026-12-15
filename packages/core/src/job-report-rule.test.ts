/**
 * Delivery 4, B1 (the owner's direction of 29 Nov, as the conductor wrote it): WHEN A TURN'S RESULT
 * GOES BACK. A turn that ends in a job's chat reports to the asker whenever the job is OPEN when that
 * turn starts, whoever started it; once the job has CONCLUDED, a turn the PERSON starts there is their
 * own conversation: nothing reported, the delegation not reopened, the row unmoved. A `job_send` after
 * the end reopens it and reports. Exactly once, across restarts. Two real cores on the in-memory road.
 */
import { expect, it } from "vitest";
import type { Conversation } from "@cadrega/contracts";
import { MACBOOK, MINI, chatOn, computers, delivered, jobsOn, say, send, texts, until, work, type Script } from "./delegations.harness";

const PAIRED = { [MACBOOK]: { [MINI]: "Mac mini" }, [MINI]: { [MACBOOK]: "MacBook" } };
const delegationOf = (c: Conversation | undefined) => c?.delegations?.[0];
const asker: Script = async (c) => say(c, "r", "ok");
const runner: Script = async (c) => {
  c.emit({ type: "session", conversationId: c.conversationId, provider: c.provider, nativeId: c.session?.nativeId ?? `native-${c.conversationId}`, watermark: 0 } as never);
  if (/\bchiedi\b/.test(c.text)) await c.approve({ title: "Domanda", detail: "", questions: [{ id: "q1", question: "Quale branch uso?", options: ["main", "dev"] }] } as never);
  const ms = /lavora (\d+)/.exec(c.text);
  if (ms) await work(c, Number(ms[1]));
  if (c.signal.aborted) return;
  const marker = /marcatore (\S+)/.exec(c.text)?.[1];
  say(c, "r", marker ? `Fatto: ${marker}` : "Fatto.");
};

it("the person's clarification while the job is OPEN (answering its question there) goes back to the asker as the job's result, once", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const chat = await chatOn(mb);
  await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "chiedi marcatore T4-CHIARITO" });
  await until(() => (delegationOf(mb.engine.conversations.get(chat.id))?.phase === "waitingForPerson" ? true : undefined), "waiting for the person");
  const [approval] = [...mini.engine.approvals.values()].map((p) => p.data);
  await mini.engine.request({ method: "approval.resolve", conversationId: approval!.conversationId, runId: approval!.runId, id: approval!.id, allow: true, answers: { q1: "dev" }, skipped: [], details: "", attachments: [] } as never);
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the result");
  expect(texts(mb, chat.id).some((t) => t.includes("Fatto: T4-CHIARITO"))).toBe(true);
  expect(jobsOn(mini)[0]!.job!.reports.map((r) => !!r.quiet)).toEqual([false]);
});

it("once the job has CONCLUDED, a turn the person starts there is their own: nothing reported, the delegation not reopened, the row unmoved, the asker not woken; a job_send after it reopens and reports", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const chat = await chatOn(mb);
  const started = await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "marcatore T4-PRIMO" });
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the first result");
  const job = jobsOn(mini)[0]!;
  const before = delegationOf(mb.engine.conversations.get(chat.id))!;
  expect(before).toMatchObject({ phase: "done", lastSeq: 1, deliveredSeq: 1 });
  const woken = texts(mb, chat.id).length;
  // The person, on the mini, goes on in the job's chat for a conversation of theirs.
  await send(mini, job.id, "lavora 300 marcatore T4-MIO");
  await until(() => (mini.engine.runs.get(job.id) ? true : undefined), "the person's turn at work");
  await new Promise((r) => setTimeout(r, 120));
  // While it works the asker's row does not move: no «working» again.
  expect(delegationOf(mb.engine.conversations.get(chat.id))).toMatchObject({ phase: "done", since: before.since, lastSeq: 1 });
  await until(() => (!mini.engine.runs.get(job.id) ? true : undefined), "the person's turn ended");
  await new Promise((r) => setTimeout(r, 200));
  expect(jobsOn(mini)[0]!.job!.reports).toHaveLength(1);
  expect(delegationOf(mb.engine.conversations.get(chat.id))).toMatchObject({ phase: "done", since: before.since, lastSeq: 1, deliveredSeq: 1 });
  expect(await delivered(mb, chat.id)).toHaveLength(1);
  expect(texts(mb, chat.id)).toHaveLength(woken);
  expect(texts(mb, chat.id).some((t) => t.includes("T4-MIO"))).toBe(false);
  // The asker's job_send after the end reopens the job and reports, as today.
  await mb.computers.call(chat.id, "job_send", { job: started.job, text: "marcatore T4-ANCORA" });
  await until(async () => (await delivered(mb, chat.id)).length === 2, "the second result");
  expect(texts(mb, chat.id).some((t) => t.includes("Fatto: T4-ANCORA"))).toBe(true);
  expect(jobsOn(mini)[0]!.job!.reports).toHaveLength(2);
});

it("across a restart of the owning Computer: the person's own turn cut there is not taken up as the job's, and nothing is reported; the job's own cut turn is, once", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK);
  let mini = net.side(MINI);
  const chat = await chatOn(mb);
  await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "marcatore T4-UNO" });
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the first result");
  const job = jobsOn(mini)[0]!;
  // The person's own long turn there, cut by the owner's quit.
  await send(mini, job.id, "lavora 5000 marcatore T4-TAGLIATO-MIO");
  await until(() => (mini.engine.runs.get(job.id) ? true : undefined), "the person's turn at work");
  mini = await net.restart(MINI);
  await new Promise((r) => setTimeout(r, 600));
  const after = mini.engine.conversations.get(job.id)!;
  expect(after.job?.cut).toBeUndefined();
  expect(after.job?.reports).toHaveLength(1);
  expect(mini.seen.filter((c) => c.conversationId === job.id && c.text.includes("T4-TAGLIATO-MIO"))).toHaveLength(0);
  expect(delegationOf(mb.engine.conversations.get(chat.id))).toMatchObject({ phase: "done", lastSeq: 1, deliveredSeq: 1 });
  // A job's own turn cut by a restart is still taken up and reported once.
  const d = delegationOf(mb.engine.conversations.get(chat.id))!;
  await mb.computers.call(chat.id, "job_send", { job: d.id, text: "lavora 4000 marcatore T4-RIPRESO" });
  await until(() => (mini.engine.runs.get(job.id) ? true : undefined), "the job's turn at work");
  mini = await net.restart(MINI);
  await until(async () => (await delivered(mb, chat.id)).length === 2, "the taken-up result", 15_000);
  // Taken up after the restart (its words are Cadrega's own «Cadrega was restarted…»): reported once, said resumed.
  expect(mini.engine.conversations.get(job.id)!.job!.reports.map((r) => !!r.resumed)).toEqual([false, true]);
  await new Promise((r) => setTimeout(r, 300));
  expect(await delivered(mb, chat.id)).toHaveLength(2);
});

it("the job's framing tells its agent to ask the person through its question tool, not to end its turn with a question", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const chat = await chatOn(mb);
  await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "marcatore T4-CORNICE" });
  const first = await until(() => mini.seen.find((c) => c.conversationId === jobsOn(mini)[0]?.id), "the job's first turn");
  expect(first.text).toContain("If you need a clarification from the person at this Computer, ask it with your question tool (the turn waits for the answer) instead of ending your turn with a question: whatever your turn ends with is this job's result.");
});
