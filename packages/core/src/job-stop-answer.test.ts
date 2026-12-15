/**
 * Delivery 4, the owner's third gesture («interrompere il collegamento e ritrovare il lavoro nello
 * stato corretto»), as the bench's step 3c saw it in simulation and the conductor decided (29 Nov):
 * a Stop the person asks while the other Mac is away is kept; if that job finishes there before the
 * Stop reaches it, its report is the ANSWER to the person's Stop: never delivered to the asking chat,
 * no turn woken there, recorded as received (exactly once across restarts), and the delegation
 * concludes as stopped by the person. Two real cores on the in-memory road.
 */
import { expect, it } from "vitest";
import { delegationStopSubjectOf, type Conversation, type Delegation } from "@cadrega/contracts";
import { MACBOOK, MINI, chatOn, computers, delivered, jobsOn, say, send, texts, until, work, type Script } from "./delegations.harness";

const PAIRED = { [MACBOOK]: { [MINI]: "Mac mini" }, [MINI]: { [MACBOOK]: "MacBook" } };
const asker: Script = async (c, { computers }) => {
  const m = /^affida (.*)$/s.exec(c.text);
  if (m) await computers.call(c.conversationId, "job_start", { computer: "Mac mini", task: m[1]! });
  say(c, "r", "ok");
};
const runner: Script = async (c) => {
  c.emit({ type: "session", conversationId: c.conversationId, provider: c.provider, nativeId: c.session?.nativeId ?? `native-${c.conversationId}`, watermark: 0 } as never);
  if (/\bchiedi\b/.test(c.text)) await c.approve({ title: "Domanda", detail: "", questions: [{ id: "q1", question: "Quale branch uso?", options: ["main", "dev"] }] } as never);
  const ms = /lavora (\d+)/.exec(c.text);
  if (ms) await work(c, Number(ms[1]));
  if (c.signal.aborted) return;
  const marker = /marcatore (\S+)/.exec(c.text)?.[1];
  say(c, "r", marker ? `Fatto: ${marker}` : "Fatto.");
};
const delegationOf = (c: Conversation | undefined): Delegation | undefined => c?.delegations?.[0];
type Net = Awaited<ReturnType<typeof computers>>;

/** The person presses «Ferma» on the asking chat's row (the page's command). */
async function ferma(net: Net, chatId: string) {
  const mb = net.side(MACBOOK);
  const d = delegationOf(mb.engine.conversations.get(chatId))!;
  return mb.engine.request({ method: "delegation.stop", conversationId: chatId, subject: delegationStopSubjectOf(chatId, d)! });
}
/** The person on the mini answers the job's question there: the job finishes. */
async function answerThere(net: Net) {
  const mini = net.side(MINI);
  const [approval] = [...mini.engine.approvals.values()].map((p) => p.data);
  await mini.engine.request({ method: "approval.resolve", conversationId: approval!.conversationId, runId: approval!.runId, id: approval!.id, allow: true, answers: { q1: "dev" }, skipped: [], details: "", attachments: [] } as never);
}
/** A job waiting there for the person's answer, the asking chat at rest. */
async function waitingJob(net: Net, marker: string) {
  const mb = net.side(MACBOOK);
  const chat = await chatOn(mb);
  await send(mb, chat.id, `affida chiedi marcatore ${marker}`);
  await until(() => (delegationOf(mb.engine.conversations.get(chat.id))?.phase === "waitingForPerson" ? true : undefined), "waiting for the person there");
  await until(() => (!mb.engine.runs.get(chat.id) ? true : undefined), "the asking chat at rest");
  return chat;
}
/** The job's report is there, done, while the MacBook cannot reach the mini. */
async function finishedThereWhileAway(net: Net) {
  const mini = net.side(MINI);
  await answerThere(net);
  const job = await until(() => (jobsOn(mini)[0]?.job?.reports.length ? jobsOn(mini)[0] : undefined), "the job's report there");
  expect(job.job!.reports[0]!.status).toBe("completed");
}

it("(1) a Stop kept while the mini is away, the job finished there before the Stop reaches it: its report is the Stop's answer: not delivered, no turn woken, the delegation stopped, one record", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK);
  const chat = await waitingJob(net, "T4-FERMATO");
  net.wire.drop(MACBOOK, MINI);
  await ferma(net, chat.id);
  expect(delegationOf(mb.engine.conversations.get(chat.id))!.stopAskedAt).toBeDefined();
  await finishedThereWhileAway(net);
  const woken = texts(mb, chat.id).length;
  net.wire.restore(MACBOOK, MINI);
  const d = await until(() => {
    const now = delegationOf(mb.engine.conversations.get(chat.id));
    return now?.phase === "stopped" && now.stopAskedAt === undefined ? now : undefined;
  }, "the delegation concluded");
  await new Promise((r) => setTimeout(r, 300));
  expect(await delivered(mb, chat.id)).toHaveLength(0);
  expect(texts(mb, chat.id)).toHaveLength(woken);
  // No message of a report reached the asking agent (its own words named the marker, nothing else).
  expect(texts(mb, chat.id).some((t) => t.startsWith("[Lavoro affidato a «"))).toBe(false);
  // Recorded as received: one record, never asked for again.
  expect(delegationOf(mb.engine.conversations.get(chat.id))).toMatchObject({ phase: "stopped", lastSeq: 1, deliveredSeq: 1 });
  expect(d.stopAskedAt).toBeUndefined();
});

it("(2) the same across a restart of the asking core between the Stop and the report", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  let mb = net.side(MACBOOK);
  const chat = await waitingJob(net, "T4-FERMATO-RIAVVIO");
  net.wire.drop(MACBOOK, MINI);
  await ferma(net, chat.id);
  mb = await net.restart(MACBOOK);
  expect(delegationOf(mb.engine.conversations.get(chat.id))!.stopAskedAt).toBeDefined();
  await finishedThereWhileAway(net);
  const woken = texts(mb, chat.id).length;
  net.wire.restore(MACBOOK, MINI);
  await until(() => (delegationOf(mb.engine.conversations.get(chat.id))?.phase === "stopped" ? true : undefined), "the delegation concluded", 10_000);
  await new Promise((r) => setTimeout(r, 300));
  expect(await delivered(mb, chat.id)).toHaveLength(0);
  expect(texts(mb, chat.id)).toHaveLength(woken);
  expect(delegationOf(mb.engine.conversations.get(chat.id))).toMatchObject({ phase: "stopped", lastSeq: 1, deliveredSeq: 1 });
  expect(delegationOf(mb.engine.conversations.get(chat.id))!.stopAskedAt).toBeUndefined();
});

it("(3) the report sent again after that (a push, a restart of the asking core): still nothing delivered", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  let mb = net.side(MACBOOK);
  const mini = net.side(MINI);
  const chat = await waitingJob(net, "T4-DI-NUOVO");
  net.wire.drop(MACBOOK, MINI);
  await ferma(net, chat.id);
  await finishedThereWhileAway(net);
  net.wire.restore(MACBOOK, MINI);
  const d = await until(() => (delegationOf(mb.engine.conversations.get(chat.id))?.phase === "stopped" ? delegationOf(mb.engine.conversations.get(chat.id)) : undefined), "the delegation concluded");
  // The owner tells its state again, as after its own restart.
  const job = jobsOn(mini)[0]!;
  const state = (mini.engine as any).jobs.stateOf(mini.engine.conversations.get(job.id));
  (mini.engine as any).peer.table.push(MACBOOK, "peer.job.changed", { ...state, since: state.since + 1 });
  await new Promise((r) => setTimeout(r, 300));
  mb = await net.restart(MACBOOK);
  await new Promise((r) => setTimeout(r, 600));
  expect(await delivered(mb, chat.id)).toHaveLength(0);
  expect(delegationOf(mb.engine.conversations.get(chat.id))).toMatchObject({ id: d!.id, phase: "stopped", deliveredSeq: 1 });
});

it("(4) a Stop asked AFTER a report was already delivered changes nothing about that delivery; the later report it answers is not delivered", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const chat = await chatOn(mb);
  await send(mb, chat.id, "affida marcatore T4-PRIMO");
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the first report delivered");
  const d = delegationOf(mb.engine.conversations.get(chat.id))!;
  await mb.computers.call(chat.id, "job_send", { job: d.id, text: "lavora 600 marcatore T4-SECONDO" });
  await until(() => (delegationOf(mb.engine.conversations.get(chat.id))?.phase === "working" ? true : undefined), "the job at work again");
  net.wire.drop(MACBOOK, MINI);
  await ferma(net, chat.id);
  await until(() => (jobsOn(mini)[0]?.job?.reports.length === 2 ? true : undefined), "the second report there");
  net.wire.restore(MACBOOK, MINI);
  await until(() => (delegationOf(mb.engine.conversations.get(chat.id))?.phase === "stopped" ? true : undefined), "the delegation concluded");
  await new Promise((r) => setTimeout(r, 300));
  const rows = await delivered(mb, chat.id);
  expect(rows).toHaveLength(1);
  expect(texts(mb, chat.id).some((t) => t.includes("Fatto: T4-PRIMO"))).toBe(true);
  expect(texts(mb, chat.id).some((t) => t.includes("T4-SECONDO"))).toBe(false);
  expect(delegationOf(mb.engine.conversations.get(chat.id))).toMatchObject({ phase: "stopped", lastSeq: 2, deliveredSeq: 2 });
});

it("(5) the job without a Stop beside it still delivers its ONE report", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK);
  const chat = await waitingJob(net, "T4-SENZA-STOP");
  net.wire.drop(MACBOOK, MINI);
  await finishedThereWhileAway(net);
  net.wire.restore(MACBOOK, MINI);
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the report delivered");
  await new Promise((r) => setTimeout(r, 300));
  expect(await delivered(mb, chat.id)).toHaveLength(1);
  expect(texts(mb, chat.id).some((t) => t.includes("Fatto: T4-SENZA-STOP"))).toBe(true);
  expect(delegationOf(mb.engine.conversations.get(chat.id))).toMatchObject({ phase: "done", deliveredSeq: 1 });
});
