/**
 * Delivery 4, work entrusted to another Computer, on two real cores wired by the road in memory
 * (delegations.harness.ts): the id written before anything is dialled, one job for a start asked
 * twice, each report delivered once across a restart of either core at every point, pushes and
 * state reads in both orders, the stop while unreachable, the switch, the bound, no loops, another
 * peer's job, the page's checked stop, the held turn, an older Computer, and nothing left alive
 * after the core ends.
 */
import { expect, it } from "vitest";
import { delegationStopSubjectOf, type Conversation, type DelegationList } from "@cadrega/contracts";
import type { PeerAsking } from "./peer-road";
import { MACBOOK, MINI, STUDIO, chatOn, computers, delivered, jobsOn, say, send, texts, until, work, type Script } from "./delegations.harness";

/** The asking chat's agent: «affida <task>» entrusts the task to the mini, then ends its turn. */
const asker: Script = async (c, { computers }) => {
  const m = /^affida (.*)$/s.exec(c.text);
  if (m) {
    const answer = await computers.call(c.conversationId, "job_start", { computer: "Mac mini", task: m[1]! });
    say(c, "r", JSON.stringify(answer));
    return;
  }
  say(c, "r", "ok");
};
/** A job's agent: «marcatore X» answers «Fatto: X»; «lavora N» works N ms first; its turns bind a native session (so a cut one is taken up again) unless «senza sessione». */
const runner: Script = async (c) => {
  if (!/senza sessione/.test(c.text)) c.emit({ type: "session", conversationId: c.conversationId, provider: c.provider, nativeId: c.session?.nativeId ?? `native-${c.conversationId}`, watermark: 0 } as never);
  if (/\bchiedi\b/.test(c.text)) await c.approve({ title: "Domanda", detail: "", questions: [{ id: "q1", question: "Quale branch uso?", options: ["main", "dev"] }] } as never);
  const ms = /lavora (\d+)/.exec(c.text);
  if (ms) await work(c, Number(ms[1]));
  if (c.signal.aborted) return;
  const marker = /marcatore (\S+)/.exec(c.text)?.[1];
  say(c, "r", marker ? `Fatto: ${marker}` : "Fatto.");
};

const PAIRED = { [MACBOOK]: { [MINI]: "Mac mini" }, [MINI]: { [MACBOOK]: "MacBook" } };
const delegationOf = (c: Conversation | undefined) => c?.delegations?.[0];

it("writes the delegation's id before anything is dialled, makes the job there, and delivers its report once", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK);
  const chat = await chatOn(mb);
  // The first call of the road finds the id already in the archive.
  const inner = net.asking(MACBOOK);
  const seenAtCall: Array<string | undefined> = [];
  const call = inner.call.bind(inner);
  (inner as { call: PeerAsking["call"] }).call = async (pin, verb, body, options) => {
    if (verb === "peer.job.start") {
      const stored = (await (mb.db as any).conversation(chat.id)) as Conversation | null;
      seenAtCall.push(stored?.delegations?.find((d) => d.id === (body as { delegationId: string }).delegationId)?.id);
    }
    return call(pin, verb, body, options);
  };
  await send(mb, chat.id, "affida marcatore T4-UNO");
  const d = await until(() => delegationOf(mb.engine.conversations.get(chat.id)), "the delegation");
  expect(seenAtCall).toEqual([d.id]);
  const mini = net.side(MINI);
  const job = await until(() => jobsOn(mini)[0], "the job on the mini");
  expect(job.jobOrigin).toMatchObject({ askingPin: MACBOOK, askingChatId: chat.id, delegationId: d.id, askingName: "MacBook" });
  // The report reaches the asking chat as ONE message, and the agent reads it in a turn of its own.
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the report delivered");
  await until(() => texts(mb, chat.id).some((t) => t.startsWith("[Lavoro affidato a «Mac mini»:") && t.includes("Fatto: T4-UNO")), "the agent told");
  const done = await until(() => {
    const now = delegationOf(mb.engine.conversations.get(chat.id));
    return now?.phase === "done" && now.deliveredSeq === 1 ? now : undefined;
  }, "the delegation done and delivered");
  expect(done.jobChatId).toBe(job.id);
  // Its row, as the pages read it: delivered, and nothing to stop.
  const list = (await mb.engine.request({ method: "delegation.list", conversationId: chat.id })) as DelegationList;
  expect(list.rows[0]).toMatchObject({ delegationId: d.id, targetPin: MINI, targetName: "Mac mini", phase: "done", delivered: true, reach: "reachable" });
  expect(list.rows[0]!.stopSubject).toBeUndefined();
  // Nothing more comes, and the link no longer keeps the mini.
  await new Promise((r) => setTimeout(r, 150));
  expect(await delivered(mb, chat.id)).toHaveLength(1);
  expect([...net.wire.kept(MACBOOK)]).toEqual([]);
  // One chat on the mini, with one first turn that says who asked.
  expect(jobsOn(mini)).toHaveLength(1);
  const first = texts(mini, job.id);
  expect(first).toHaveLength(1);
  expect(first[0]).toMatch(/^\[Lavoro affidato da «MacBook» · «Chiede»/);
});

it("a start whose answer was lost asks the state, finds the one job, and never makes a second", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const chat = await chatOn(mb);
  net.wire.lose(MACBOOK, MINI);
  await send(mb, chat.id, "affida lavora 80 marcatore T4-PERSA");
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the report delivered");
  expect(jobsOn(mini)).toHaveLength(1);
  expect(texts(mini, jobsOn(mini)[0]!.id)).toHaveLength(1);
  const d = delegationOf(mb.engine.conversations.get(chat.id))!;
  expect(d).toMatchObject({ phase: "done", deliveredSeq: 1, lastSeq: 1 });
});

it("an unreachable Computer is refused at once, nothing kept; an older one says it", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK);
  const chat = await chatOn(mb);
  net.wire.drop(MACBOOK, MINI);
  const refused = await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "x" });
  expect(refused).toMatchObject({ refused: "unreachable" });
  expect(mb.engine.conversations.get(chat.id)!.delegations ?? []).toEqual([]);
  net.wire.restore(MACBOOK, MINI);
  net.wire.old(MINI);
  const old = await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "x" });
  expect(old).toMatchObject({ refused: "old", phase: "failed" });
  const list = await mb.computers.call(chat.id, "computers_list");
  expect(list.computers[0]).toMatchObject({ name: "Mac mini", old: true });
});

it("refuses a job while the switch is off there; a job already running goes on, is followed and stopped", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const chat = await chatOn(mb);
  const started = await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "lavora 400 marcatore T4-ACCESO" });
  await until(() => jobsOn(mini)[0] && mini.engine.runs.size === 1, "the job at work");
  mini.jobsOn.value = false;
  const off = await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "x" });
  expect(off).toMatchObject({ refused: "jobs-off", phase: "failed" });
  expect(off.refused).toBe("jobs-off");
  const sent = await mb.computers.call(chat.id, "job_send", { job: started.job, text: "ancora" }).catch((e: Error) => e);
  expect(String((sent as { why?: string }).why ?? sent)).toMatch(/does not accept work/);
  // The running one still reports, once.
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the running job's report");
  expect(jobsOn(mini)).toHaveLength(1);
});

it("the bound: a fifth job from one Computer at once is refused busy", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const chat = await chatOn(mb);
  for (let i = 0; i < 4; i++) {
    const r = await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: `lavora 600 marcatore B${i}` });
    expect(r.phase).not.toBe("failed");
  }
  const fifth = await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "x" });
  expect(fifth).toMatchObject({ refused: "busy" });
  expect(jobsOn(mini)).toHaveLength(4);
});

it("a job cannot entrust work back: no tool, and a start is refused at its own core", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const chat = await chatOn(mb);
  await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "marcatore T4-LOOP" });
  const job = await until(() => jobsOn(mini)[0], "the job");
  expect(mini.computers.offered(job.id)).toEqual([]);
  expect(mb.computers.offered(chat.id).length).toBeGreaterThan(0);
  await expect(mini.computers.call(job.id, "job_start", { computer: "MacBook", task: "back" })).rejects.toThrow(/cannot entrust/);
});

it("another paired Computer can neither see nor touch the job, nor hear its pushes", async () => {
  const pairs = { [MACBOOK]: { [MINI]: "Mac mini" }, [MINI]: { [MACBOOK]: "MacBook", [STUDIO]: "Studio" }, [STUDIO]: { [MINI]: "Mac mini" } };
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner, [STUDIO]: asker }, pairs);
  const mb = net.side(MACBOOK);
  const chat = await chatOn(mb);
  const heard: string[] = [];
  net.asking(STUDIO).onPush((pin, push) => heard.push(`${pin}:${push.topic}`));
  net.asking(STUDIO).keep([MINI]);
  const started = await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "lavora 200 marcatore T4-MIO" });
  for (const [verb, body] of [
    ["peer.job.state", { delegationId: started.job, afterSeq: 0 }],
    ["peer.job.stop", { delegationId: started.job }],
    ["peer.job.send", { delegationId: started.job, sendId: "s1a2b3c4-0000-4000-8000-000000000009", text: "x" }],
    ["peer.job.start", { delegationId: started.job, askingChatId: "altro", askingTitle: "x", task: "x" }],
  ] as const) {
    const answer = await net.asking(STUDIO).call(MINI, verb, body);
    expect(answer, verb).toMatchObject({ ok: false, refusal: { code: "not-yours" } });
  }
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the report to its own asker");
  expect(heard).toEqual([]);
});

it("a stop drawn on a page is checked before any effect; asked while unreachable, it is sent when the mini is back", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const chat = await chatOn(mb);
  const other = await chatOn(mb, "Altra");
  await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "lavora 3000 marcatore T4-FERMA" });
  await until(() => mini.engine.runs.size === 1, "the job at work");
  const working = await until(() => {
    const d = delegationOf(mb.engine.conversations.get(chat.id));
    return d?.phase === "working" ? d : undefined;
  }, "working");
  const list = (await mb.engine.request({ method: "delegation.list", conversationId: chat.id })) as DelegationList;
  const subject = list.rows[0]!.stopSubject!;
  expect(subject).toEqual(delegationStopSubjectOf(chat.id, working));
  // Another chat's, or a phase that is no longer the drawn one: refused, nothing asked.
  await expect(mb.engine.request({ method: "delegation.stop", conversationId: other.id, subject })).rejects.toMatchObject({ code: "wrong_chat" });
  await expect(mb.engine.request({ method: "delegation.stop", conversationId: chat.id, subject: { ...subject, since: subject.since - 1 } })).rejects.toMatchObject({ code: "state" });
  expect(mini.engine.runs.size).toBe(1);
  // Unreachable: asked, written, not confirmed.
  net.wire.drop(MACBOOK, MINI);
  const asked = (await mb.engine.request({ method: "delegation.stop", conversationId: chat.id, subject })) as { stop: string; row: { stopAskedAt?: number; reach: string } };
  expect(asked.stop).toBe("asked");
  expect(asked.row).toMatchObject({ reach: "unreachable" });
  expect(asked.row.stopAskedAt).toBeGreaterThan(0);
  expect(mini.engine.runs.size).toBe(1);
  // No new work until it is confirmed.
  const more = await mb.computers.call(chat.id, "job_send", { job: working.id, text: "ancora" });
  expect(more).toMatchObject({ refused: "refused" });
  // Reach returns: the stop goes, the job stops there, the row says stopped.
  net.wire.restore(MACBOOK, MINI);
  await until(() => mini.engine.runs.size === 0, "the job stopped on the mini");
  await until(() => {
    const d = delegationOf(mb.engine.conversations.get(chat.id));
    return d?.phase === "stopped" && d.stopAskedAt === undefined && d.deliveredSeq === d.lastSeq && d.lastSeq === 1;
  }, "the stop confirmed, its report delivered quietly");
  // Stopped from here: not told back as a message (as Orchestra does not tell a starter what it stopped).
  await new Promise((r) => setTimeout(r, 100));
  expect(await delivered(mb, chat.id)).toHaveLength(0);
  expect(mb.engine.delegations.out(chat.id)).toBe(false);
});

it("each report is delivered once across a restart of the asking core: before the start is answered, while working, after done", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  let mb = net.side(MACBOOK);
  const chat = await chatOn(mb);
  // Before the start is answered: the answer is lost and the MacBook quits.
  net.wire.lose(MACBOOK, MINI);
  await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "lavora 300 marcatore T4-RIAVVIO" });
  expect(delegationOf(mb.engine.conversations.get(chat.id))!.phase).toBe("asked");
  mb = await net.restart(MACBOOK);
  // While working: quit again.
  await until(() => delegationOf(mb.engine.conversations.get(chat.id))?.phase === "working", "working after the restart");
  mb = await net.restart(MACBOOK);
  // After done there and before delivery: the MacBook is away while the job ends.
  net.wire.drop(MACBOOK, MINI);
  await until(() => net.side(MINI).engine.runs.size === 0 && jobsOn(net.side(MINI))[0]?.job?.reports.length === 1, "done on the mini");
  // The MacBook opens again and reaches the mini again.
  mb = await net.restart(MACBOOK, () => net.wire.restore(MACBOOK, MINI));
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the report");
  await new Promise((r) => setTimeout(r, 150));
  mb = await net.restart(MACBOOK);
  await new Promise((r) => setTimeout(r, 150));
  expect(await delivered(mb, chat.id)).toHaveLength(1);
  expect(jobsOn(net.side(MINI))).toHaveLength(1);
});

it("each report is delivered once across a restart of the owning core, and between two reports", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK);
  let mini = net.side(MINI);
  const chat = await chatOn(mb);
  const started = await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "lavora 400 marcatore T4-MINI" });
  await until(() => mini.engine.runs.size === 1, "the job at work");
  // The mini quits while the job works: its turn is taken up again at its next start.
  mini = await net.restart(MINI);
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the first report");
  // More work, a second report; the mini restarts between the two.
  const more = await mb.computers.call(chat.id, "job_send", { job: started.job, text: "lavora 200 marcatore T4-DUE" });
  expect(more.sent).toBe(true);
  await until(() => mini.engine.runs.size === 1, "the second turn at work");
  mini = await net.restart(MINI);
  await until(async () => (await delivered(mb, chat.id)).length === 2, "the second report");
  await new Promise((r) => setTimeout(r, 200));
  expect(await delivered(mb, chat.id)).toHaveLength(2);
  expect(delegationOf(mb.engine.conversations.get(chat.id))).toMatchObject({ deliveredSeq: 2, lastSeq: 2, phase: "done" });
  expect(jobsOn(mini)).toHaveLength(1);
});

it("a job's turn the owning core's quit cut, that cannot be taken up again, is its report: interrupted by a restart", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK);
  const chat = await chatOn(mb);
  await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "lavora 500 senza sessione" });
  await until(() => net.side(MINI).engine.runs.size === 1, "the job at work");
  await net.restart(MINI);
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the report");
  expect(texts(mb, chat.id).find((t) => t.startsWith("[Lavoro affidato"))).toMatch(/was stopped \(restart\)/);
  expect(delegationOf(mb.engine.conversations.get(chat.id))).toMatchObject({ phase: "stopped", deliveredSeq: 1, lastSeq: 1 });
});

it("a push older than what was read never moves the delegation back", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK);
  const chat = await chatOn(mb);
  const started = await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "marcatore T4-ORDINE" });
  await until(() => delegationOf(mb.engine.conversations.get(chat.id))?.phase === "done", "done");
  const done = delegationOf(mb.engine.conversations.get(chat.id))!;
  // A late push of the state before (working, no report yet).
  const job = jobsOn(net.side(MINI))[0]!;
  const listeners: Array<(pin: string, push: unknown) => void> = [];
  void listeners;
  (net.side(MINI).engine as any).options.peer.table.push(MACBOOK, "peer.job.changed", { delegationId: started.job, jobChatId: job.id, title: job.title, phase: "working", since: 1, lastSeq: 0 });
  await new Promise((r) => setTimeout(r, 50));
  expect(delegationOf(mb.engine.conversations.get(chat.id))).toMatchObject({ phase: "done", since: done.since, lastSeq: 1 });
});

it("a chat Orchestra started that entrusts a job holds its turn until the report is in and its next turn ends", async () => {
  const net = await computers(
    {
      [MACBOOK]: async (c, { computers, orchestra }) => {
        if (c.text === "dirigi") {
          await orchestra.call(c.conversationId, "orchestra_start", { key: "k", title: "K", prompt: "affida-lavoro" });
          return say(c, "r", "avviata");
        }
        if (c.text.includes("affida-lavoro") && !c.text.startsWith("[Lavoro affidato")) {
          await computers.call(c.conversationId, "job_start", { computer: "Mac mini", task: "lavora 200 marcatore T4-TIENI" });
          return say(c, "r", "affidato");
        }
        if (c.text.startsWith("[Lavoro affidato")) return say(c, "r", "ricevuto il lavoro");
        say(c, "r", "ok");
      },
      [MINI]: runner,
    },
    PAIRED,
  );
  const mb = net.side(MACBOOK);
  const root = await chatOn(mb, "Direttore");
  await send(mb, root.id, "dirigi");
  const k = await until(() => [...mb.engine.conversations.values()].find((c) => c.orchestra?.key === "k"), "the started chat");
  // Its turn ended with the job out: held, not reported.
  await until(() => mb.engine.conversations.get(k.id)?.orchestra?.held, "held");
  expect(mb.engine.conversations.get(k.id)!.orchestra!.report).toBeUndefined();
  // The report wakes it; the turn after which nothing is out is its report to its starter.
  await until(() => mb.engine.conversations.get(k.id)?.orchestra?.report?.status === "completed", "reported", 8000);
  expect(texts(mb, k.id).some((t) => t.startsWith("[Lavoro affidato a «Mac mini»:"))).toBe(true);
  expect(await delivered(mb, k.id)).toHaveLength(1);
});

it("nothing of it is left alive when the core ends", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK);
  const chat = await chatOn(mb);
  net.wire.lose(MACBOOK, MINI);
  await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "lavora 2000 marcatore T4-FINE" });
  const waiting = mb.computers.call(chat.id, "job_wait", { seconds: 60 });
  await mb.engine.close();
  await waiting;
  expect(mb.engine.delegations.alive()).toEqual({ timers: 0, waiters: 0, listeners: 0 });
  await net.side(MINI).engine.close();
  expect(net.side(MINI).engine.jobs.alive()).toEqual({ timers: 0 });
});

it("a job that asks the person there reads «waiting for the person» here, since when; answered there, its report comes once", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const chat = await chatOn(mb);
  await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "chiedi marcatore T4-DOMANDA" });
  const waiting = await until(() => {
    const d = delegationOf(mb.engine.conversations.get(chat.id));
    return d?.phase === "waitingForPerson" ? d : undefined;
  }, "waiting for the person");
  expect(waiting.asked?.since).toBeGreaterThan(0);
  const row = ((await mb.engine.request({ method: "delegation.list", conversationId: chat.id })) as DelegationList).rows[0]!;
  expect(row).toMatchObject({ phase: "waitingForPerson", delivered: false });
  expect(row.stopSubject).toBeDefined();
  expect((await mb.computers.call(chat.id, "job_list")).jobs[0].waiting).toMatch(/waits for the person on Mac mini/);
  // The person answers on the mini (a window gesture there); the job goes on and reports.
  const [approval] = [...mini.engine.approvals.values()].map((p) => p.data);
  await mini.engine.request({ method: "approval.resolve", conversationId: approval!.conversationId, runId: approval!.runId, id: approval!.id, allow: true, answers: { q1: "dev" }, skipped: [], details: "", attachments: [] } as never);
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the report");
  expect(delegationOf(mb.engine.conversations.get(chat.id))).toMatchObject({ phase: "done", deliveredSeq: 1 });
});

it("the person's Stop on the asking chat pauses its wakes: the report waits and travels with the person's next words, once", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK);
  const chat = await chatOn(mb);
  await send(mb, chat.id, "affida lavora 300 marcatore T4-PAUSA");
  await until(() => mb.engine.runs.size === 0 && delegationOf(mb.engine.conversations.get(chat.id))?.phase === "working", "the asker at rest, the job at work");
  // The person presses Stop on the asking chat at rest («Ferma le chat avviate» marks it paused).
  const lastTurnId = (mb.engine as any).lastTurnIds.get(chat.id);
  await mb.engine.request({ method: "orchestra.stopStarted", conversationId: chat.id, turnId: lastTurnId });
  expect(mb.engine.conversations.get(chat.id)!.orchestraPaused).toBe(true);
  // The job ends there: its report is read, and waits.
  await until(() => delegationOf(mb.engine.conversations.get(chat.id))?.lastSeq === 1, "the report read");
  await new Promise((r) => setTimeout(r, 150));
  expect(await delivered(mb, chat.id)).toHaveLength(0);
  expect(texts(mb, chat.id).filter((t) => t.includes("[Lavoro affidato a"))).toHaveLength(0);
  // The person writes: the report goes before their words, in that same turn, once.
  await send(mb, chat.id, "e allora?");
  await until(() => texts(mb, chat.id).some((t) => t.includes("[Lavoro affidato a «Mac mini»:") && t.includes("Fatto: T4-PAUSA") && t.includes("e allora?")), "told with the person's words");
  await until(() => delegationOf(mb.engine.conversations.get(chat.id))?.deliveredSeq === 1, "delivered");
  await new Promise((r) => setTimeout(r, 150));
  expect(texts(mb, chat.id).filter((t) => t.includes("Fatto: T4-PAUSA"))).toHaveLength(1);
});

it("more work sent while the job works waits for its turn's end there, then is its next report", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const chat = await chatOn(mb);
  const started = await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "lavora 300 marcatore T4-PRIMO" });
  await until(() => mini.engine.runs.size === 1, "the job at work");
  const more = await mb.computers.call(chat.id, "job_send", { job: started.job, text: "marcatore T4-SECONDO" });
  expect(more.sent).toBe(true);
  // The same send asked again (its answer lost) is not given twice.
  const job = jobsOn(mini)[0]!;
  const again = await net.asking(MACBOOK).call(MINI, "peer.job.send", { delegationId: started.job, sendId: job.job!.sends.at(-1)!, text: "marcatore T4-SECONDO" });
  expect(again).toMatchObject({ ok: true, body: { duplicate: true } });
  await until(async () => (await delivered(mb, chat.id)).length === 2, "two reports");
  const told = texts(mb, chat.id).filter((t) => t.startsWith("[Lavoro affidato a"));
  expect(told.some((t) => t.includes("Fatto: T4-PRIMO"))).toBe(true);
  expect(told.some((t) => t.includes("Fatto: T4-SECONDO"))).toBe(true);
  expect(texts(mini, job.id)).toHaveLength(2);
});

it("works with Orchestra off: the tool is offered, the report wakes the chat once", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED, { enabled: false });
  const mb = net.side(MACBOOK);
  const chat = await chatOn(mb);
  expect(mb.computers.offered(chat.id).length).toBeGreaterThan(0);
  await send(mb, chat.id, "affida marcatore T4-SPENTA");
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the report");
  await until(() => texts(mb, chat.id).some((t) => t.includes("Fatto: T4-SPENTA")), "the agent told");
  await new Promise((r) => setTimeout(r, 150));
  expect(await delivered(mb, chat.id)).toHaveLength(1);
});

it("the report's message and its deliveredSeq are written in ONE transaction of the archive", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK);
  const chat = await chatOn(mb);
  await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "marcatore T4-ATOMICA" });
  await until(() => delegationOf(mb.engine.conversations.get(chat.id))?.deliveredSeq === 1, "delivered");
  type Ev = { type: string; item?: { conversationId: string; botMessage?: { peers: string[] } }; conversation?: Conversation };
  const isRow = (e: Ev) => e.type === "item.start" && e.item?.conversationId === chat.id && !!e.item.botMessage?.peers.some((p) => p.startsWith("job:"));
  const counted = (e: Ev) => e.type === "conversation" && e.conversation?.id === chat.id && e.conversation.delegations?.[0]?.deliveredSeq === 1;
  const withRow = (mb.batches as Ev[][]).filter((b) => b.some(isRow));
  expect(withRow).toHaveLength(1);
  // The same batch counts it; no batch before it says it was delivered.
  expect(withRow[0]!.some(counted)).toBe(true);
  const first = (mb.batches as Ev[][]).findIndex((b) => b.some(counted));
  expect(mb.batches[first]).toBe(withRow[0]);
});

it("the road's peer.catalog.changed refreshes whether a Computer accepts jobs, without asking again", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const chat = await chatOn(mb);
  // A first read of its catalog (served here by a stub of the road's verb), and a session kept to it.
  (mini.engine as any).options.peer.table.register("peer.catalog", {
    schema: (await import("@cadrega/contracts")).peerCatalogRequestSchema,
    handle: async () => ({ you: { name: "MacBook" }, me: { name: "Mac mini", wire: 4 }, verbs: ["peer.catalog", "peer.job.start", "peer.job.state", "peer.job.send", "peer.job.stop"], jobs: { accepted: true, setOn: "Impostazioni › Computer" }, providers: [], defaultSelection: null, folders: { defaultCwd: null, projects: [] } }),
  });
  expect((await mb.computers.call(chat.id, "computers_list")).computers[0]).toMatchObject({ acceptsJobs: true });
  net.asking(MACBOOK).keep([MINI]);
  (mini.engine as any).options.peer.table.push(MACBOOK, "peer.catalog.changed", { jobs: { accepted: false, setOn: "Impostazioni › Computer › Lavori da altri Computer" } });
  await until(async () => (await mb.computers.call(chat.id, "computers_list")).computers[0].acceptsJobs === false, "refreshed by the push");
});

// «A turn the person drives in the job's chat is quiet» is REPLACED by B1 (the owner's direction of
// 29 Nov): job-report-rule.test.ts says when a turn's result goes back.

// ── The reader's reading of the built code (29 Nov): each case red first ────────────────────────

it("R1: a job's report is never steered into a turn that opened while the message was being composed", async () => {
  const steered: string[] = [];
  let free!: () => void;
  const gate = new Promise<void>((r) => (free = r));
  const net = await computers(
    {
      [MACBOOK]: async (c, { computers, orchestra }) => {
        if (c.text === "dirigi") {
          await orchestra.call(c.conversationId, "orchestra_start", { key: "k", title: "K", prompt: "risposta lenta" });
          await computers.call(c.conversationId, "job_start", { computer: "Mac mini", task: "lavora 100 marcatore T4-STERZO" });
          return say(c, "r", "avviati");
        }
        if (c.text.includes("risposta lenta")) {
          await work(c, 100);
          return say(c, "r", "risposta di K");
        }
        if (c.text.includes("parla")) {
          c.registerSteer!(async (input) => {
            steered.push(input.text);
            return { delivery: "provider" as const };
          });
          await gate;
          return say(c, "r", "parlato");
        }
        say(c, "r", "ok");
      },
      [MINI]: runner,
    },
    PAIRED,
  );
  const mb = net.side(MACBOOK);
  const p = await chatOn(mb, "Direttore");
  await send(mb, p.id, "dirigi");
  await until(() => mb.engine.runs.size === 0 && [...mb.engine.conversations.values()].some((c) => c.orchestra?.key === "k"), "the first turn ended");
  // Paused: both answers wait, unread, while the chat is at rest.
  mb.engine.orchestra.personStopped(p.id);
  const k = [...mb.engine.conversations.values()].find((c) => c.orchestra?.key === "k")!;
  await until(() => mb.engine.conversations.get(k.id)?.orchestra?.report && delegationOf(mb.engine.conversations.get(p.id))?.lastSeq === 1 && mb.engine.delegations.unread(p.id).length === 1, "both unread");
  // The wake starts composing; while it composes, the person opens a turn.
  const orchestra = mb.engine.orchestra as any;
  const compose = orchestra.compose.bind(orchestra);
  let composing!: () => void;
  const entered = new Promise<void>((r) => (composing = r));
  let hold!: () => void;
  const held = new Promise<void>((r) => (hold = r));
  orchestra.compose = async (...args: unknown[]) => {
    if (args[2] === "wake") {
      composing();
      await held;
    }
    return compose(...args);
  };
  mb.engine.orchestra.personWrote(p.id);
  const waking = orchestra.deliverNow(p.id) as Promise<void>;
  await entered;
  await send(mb, p.id, "parla");
  // The person's turn is at work and takes words steered into it.
  await until(() => mb.seen.some((c) => c.conversationId === p.id && c.text.includes("parla")) && (mb.engine as any).runs.get(p.id)?.steer, "the person's turn steerable");
  hold();
  await waking;
  free();
  await until(() => mb.engine.runs.size === 0, "the turns ended");
  // The report went once, with the person's words (atomic), and was never steered.
  expect(steered.some((t) => t.includes("[Lavoro affidato a"))).toBe(false);
  expect(texts(mb, p.id).filter((t) => t.includes("Fatto: T4-STERZO"))).toHaveLength(1);
  expect(delegationOf(mb.engine.conversations.get(p.id))!.deliveredSeq).toBe(1);
});

it("R2: a held started chat that cannot be woken finishes, as with an unread answer of its own chats", async () => {
  const net = await computers(
    {
      [MACBOOK]: async (c, { computers, orchestra }) => {
        if (c.text === "dirigi") {
          await orchestra.call(c.conversationId, "orchestra_start", { key: "k", title: "K", prompt: "affida-lavoro" });
          return say(c, "r", "avviata");
        }
        if (c.text.includes("affida-lavoro") && !c.text.startsWith("[Lavoro affidato")) {
          await computers.call(c.conversationId, "job_start", { computer: "Mac mini", task: "lavora 200 marcatore T4-FERMO" });
          return say(c, "r", "affidato");
        }
        say(c, "r", "ok");
      },
      [MINI]: runner,
    },
    PAIRED,
  );
  const mb = net.side(MACBOOK);
  const root = await chatOn(mb, "Direttore");
  await send(mb, root.id, "dirigi");
  const k = await until(() => [...mb.engine.conversations.values()].find((c) => c.orchestra?.key === "k" && c.orchestra.held), "held");
  // The person stops it: it is not woken by what comes; it must still finish, with the turn it ended.
  mb.engine.orchestra.personStopped(k.id);
  expect(mb.engine.conversations.get(k.id)!.orchestraPaused).toBe(true);
  await until(() => mb.engine.conversations.get(k.id)?.orchestra?.report?.status === "completed", "finished, not held for ever", 8000);
  expect(texts(mb, k.id).some((t) => t.startsWith("[Lavoro affidato"))).toBe(false);
});

it("R3: a job is born in ONE write, with its first words in the creation's own transaction", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const chat = await chatOn(mb);
  await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "marcatore T4-NASCITA" });
  await until(() => jobsOn(mini)[0], "the job");
  type Ev = { type: string; conversation?: Conversation };
  const birth = (mini.batches as Ev[][]).find((b) => b.some((e) => e.type === "conversation" && e.conversation?.jobOrigin));
  const born = birth!.find((e) => e.type === "conversation" && e.conversation?.jobOrigin)!.conversation!;
  expect(born.job?.queued?.length, "the first words in the batch that makes the chat").toBe(1);
  expect(born.job!.queued![0]!.text).toContain("marcatore T4-NASCITA");
});

it("R4a: a confirmed stop drops the sends not yet confirmed, and says so; the stopped job is not started again", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const chat = await chatOn(mb);
  const started = await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "lavora 3000 marcatore T4-PRIMA" });
  await until(() => mini.engine.runs.size === 1, "the job at work");
  // A send lost on its way (it never arrives; its answer is `unknown`): kept, unconfirmed.
  const inner = net.asking(MACBOOK);
  const call = inner.call.bind(inner);
  let lose = true;
  const passed: string[] = [];
  (inner as { call: PeerAsking["call"] }).call = async (pin, verb, body, options) => {
    if (verb === "peer.job.send" && lose) return { ok: false, refusal: { code: "unknown", words: "persa" } };
    if (verb === "peer.job.send") passed.push((body as { sendId: string }).sendId);
    return call(pin, verb, body, options);
  };
  await mb.computers.call(chat.id, "job_send", { job: started.job, text: "lavora 2000 marcatore T4-MAI" });
  expect(delegationOf(mb.engine.conversations.get(chat.id))!.sends?.length).toBe(1);
  // The person stops the job; from now on a send would arrive.
  lose = false;
  await mb.engine.delegations.stop(chat.id, started.job);
  await until(() => {
    const d = delegationOf(mb.engine.conversations.get(chat.id));
    return d?.phase === "stopped" && d.stopAskedAt === undefined;
  }, "the stop confirmed");
  await new Promise((r) => setTimeout(r, 300));
  const d = delegationOf(mb.engine.conversations.get(chat.id))!;
  // Never sent after the stop: the job stays stopped, the unconfirmed send is dropped and said.
  expect(passed, "a send that reached the mini after the stop").toEqual([]);
  expect(texts(mini, jobsOn(mini)[0]!.id).some((t) => t.includes("T4-MAI"))).toBe(false);
  expect(mini.engine.runs.size).toBe(0);
  expect(d.sends ?? []).toEqual([]);
  expect(d.droppedSends).toBe(1);
  const row = ((await mb.engine.request({ method: "delegation.list", conversationId: chat.id })) as DelegationList).rows[0]!;
  expect(row.droppedSends).toBe(1);
});

it("R4b: a send in flight is never sent a second time by the follower", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK);
  const chat = await chatOn(mb);
  const started = await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "marcatore T4-UNA" });
  await until(() => delegationOf(mb.engine.conversations.get(chat.id))?.phase === "done", "done");
  const inner = net.asking(MACBOOK);
  const call = inner.call.bind(inner);
  const sendIds: string[] = [];
  (inner as { call: PeerAsking["call"] }).call = async (pin, verb, body, options) => {
    if (verb === "peer.job.send") sendIds.push((body as { sendId: string }).sendId);
    return call(pin, verb, body, options);
  };
  // While the send writes its record, a follow runs (a push, a reach): it must not send it too.
  const flush = mb.engine.flush.bind(mb.engine);
  let once = true;
  (mb.engine as { flush: () => Promise<void> }).flush = async () => {
    if (once) {
      once = false;
      void (mb.engine.delegations as any).follow(chat.id, started.job);
      await new Promise((r) => setTimeout(r, 30));
    }
    return flush();
  };
  await mb.computers.call(chat.id, "job_send", { job: started.job, text: "marcatore T4-UNA-VOLTA" });
  (mb.engine as { flush: () => Promise<void> }).flush = flush;
  await new Promise((r) => setTimeout(r, 200));
  expect(new Set(sendIds).size).toBe(sendIds.length);
  expect(sendIds).toHaveLength(1);
});

it("R4c: a start whose stop came first is never sent again, also after the owning core restarts", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK);
  const chat = await chatOn(mb);
  const inner = net.asking(MACBOOK);
  const call = inner.call.bind(inner);
  const starts: unknown[] = [];
  let swallow = true;
  // The first start is lost on its way (it never arrives there; its answer is `unknown`).
  (inner as { call: PeerAsking["call"] }).call = async (pin, verb, body, options) => {
    if (verb === "peer.job.start") {
      starts.push(body);
      if (swallow) {
        swallow = false;
        return { ok: false, refusal: { code: "unknown", words: "persa" } };
      }
    }
    return call(pin, verb, body, options);
  };
  net.wire.drop(MACBOOK, MINI);
  // Not reachable: refused at once. Reachable, its answer lost:
  net.wire.restore(MACBOOK, MINI);
  const r = await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "marcatore T4-TOMBA" });
  // The stop is asked at once, before any follow sends the start again.
  await mb.engine.delegations.stop(chat.id, r.job);
  await until(() => delegationOf(mb.engine.conversations.get(chat.id))?.phase === "stopped", "stopped here");
  // The mini restarts (what it remembered of that stop goes), then the MacBook.
  await net.restart(MINI);
  await net.restart(MACBOOK);
  await new Promise((r2) => setTimeout(r2, 300));
  expect(starts).toHaveLength(1);
  expect(jobsOn(net.side(MINI))).toHaveLength(0);
});

// ── Delivery 4, the road's `not-paired-there` (29 Nov): a Computer whose host no longer knows this Mac ──

const NOT_PAIRED = "Quel Computer non riconosce questo Mac: abbinalo anche da lì.";
/** The mini's host refuses this Mac (its trust list no longer has it) while `on` is true: its calls are refused so, and no push of it arrives. */
function unpairedThere(net: Awaited<ReturnType<typeof computers>>) {
  const inner = net.asking(MACBOOK);
  const call = inner.call.bind(inner);
  const state = { on: true, calls: [] as string[] };
  const delegations = net.side(MACBOOK).engine.delegations as unknown as { pushed(pin: string, push: unknown): void };
  const pushed = delegations.pushed.bind(delegations);
  delegations.pushed = (pin, push) => {
    if (!(pin === MINI && state.on)) pushed(pin, push);
  };
  (inner as { call: PeerAsking["call"] }).call = async (pin, verb, body, options) => {
    if (pin === MINI && state.on) {
      state.calls.push(verb);
      return { ok: false, refusal: { code: "not-paired-there", words: NOT_PAIRED } };
    }
    return call(pin, verb, body, options);
  };
  return state;
}
/** The contracts' one sentence (peer.ts `notPairedThereWords`), for «Mac mini». */
const SAID = "Mac mini non riconosce questo Mac: probabilmente lì l'abbinamento con questo Mac è stato rimosso. Abbinalo di nuovo da Impostazioni › Computer su Mac mini.";

it("P1: a start answered not-paired-there is not made: failed with that refusal, no retry, the tool says why as likely and what to do", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK);
  const chat = await chatOn(mb);
  const there = unpairedThere(net);
  const r = await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "marcatore T4-ABBINA" });
  expect(r).toMatchObject({ phase: "failed", refused: "not-paired-there", why: `${SAID} Non è stato affidato niente.` });
  const row = ((await mb.engine.request({ method: "delegation.list", conversationId: chat.id })) as DelegationList).rows[0]!;
  expect(row).toMatchObject({ phase: "failed", refusal: "not-paired-there" });
  expect(row.stopSubject).toBeUndefined();
  // Not asked again by itself: pairing again is the person's act (as `old`).
  const calls = there.calls.length;
  there.on = false;
  await new Promise((r2) => setTimeout(r2, 2600));
  expect(there.calls.length).toBe(calls);
  expect(jobsOn(net.side(MINI))).toHaveLength(0);
  expect(mb.engine.delegations.out(chat.id)).toBe(false);
  // The list says it too.
  there.on = true;
  const list = await mb.computers.call(chat.id, "computers_list");
  expect(list.computers[0]).toMatchObject({ name: "Mac mini", not_paired_there: SAID });
});

it("P2: a started delegation that meets not-paired-there stays followed as not reachable, says why, and once paired again its report comes once", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const chat = await chatOn(mb);
  await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "lavora 400 marcatore T4-RIABBINA" });
  await until(() => mini.engine.runs.size === 1, "the job at work there");
  // The mini forgets this Mac while its job works: every call is refused so; the pushes stop.
  net.wire.drop(MACBOOK, MINI);
  const there = unpairedThere(net);
  net.wire.restore(MACBOOK, MINI);
  await until(() => there.calls.includes("peer.job.state"), "the follower met it");
  await until(() => net.side(MINI).engine.runs.size === 0 && jobsOn(mini)[0]?.job?.reports.length === 1, "done there meanwhile");
  const d = delegationOf(mb.engine.conversations.get(chat.id))!;
  // Not failed: the job worked there, its report is owed.
  expect(d.phase).not.toBe("failed");
  expect(d.refusal).toBeUndefined();
  const row = ((await mb.engine.request({ method: "delegation.list", conversationId: chat.id })) as DelegationList).rows[0]!;
  expect(row).toMatchObject({ reach: "unreachable", reachWhy: "not-paired-there" });
  expect((await mb.computers.call(chat.id, "job_list")).jobs[0]).toMatchObject({ reach: "unreachable", not_paired_there: `${SAID} Il lavoro «lavora 400 marcatore T4-RIABBINA» resta seguito: quello che deve ancora arrivare arriva quando lo abbini di nuovo.` });
  expect([...net.wire.kept(MACBOOK)]).toEqual([MINI]);
  // Paired again (the same pin): it resumes, the report is delivered once, the reason goes.
  there.on = false;
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the report once paired again", 8000);
  await new Promise((r) => setTimeout(r, 200));
  expect(await delivered(mb, chat.id)).toHaveLength(1);
  const after = ((await mb.engine.request({ method: "delegation.list", conversationId: chat.id })) as DelegationList).rows[0]!;
  expect(after.reachWhy).toBeUndefined();
  expect(after).toMatchObject({ phase: "done", delivered: true });
});

// ── An answer of peer.catalog that does not read (the bench, 29 Nov) ──────────────────────────────

const CATALOG = {
  you: { name: "MacBook" },
  me: { name: "Mac mini", wire: 4 },
  verbs: ["peer.catalog", "peer.job.send", "peer.job.start", "peer.job.state", "peer.job.stop"],
  jobs: { accepted: true, setOn: "Impostazioni › Computer › Lavori da altri Computer" },
  providers: [{ provider: "codex", models: [{ model: "gpt-test", efforts: ["low"] }] }],
  defaultSelection: { provider: "codex", model: "gpt-test", effort: null },
  folders: { defaultCwd: null, projects: [] },
};
const UNREADABLE = "Mac mini è raggiungibile, ma quello che offre per un lavoro non si legge da qui: probabilmente le due versioni di Cadrega sono diverse. Aggiorna Cadrega su questo Mac e su Mac mini.";
/** The mini answers peer.catalog with `body`; what this core logs is kept. */
async function catalogAnswering(body: () => unknown) {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  let asked = 0;
  (mini.engine as any).peer.table.register("peer.catalog", { schema: (await import("@cadrega/contracts")).peerCatalogRequestSchema, handle: async () => (asked++, body()) });
  const logged: string[] = [];
  (mb.engine.delegations as any).host.log = (line: string) => logged.push(line);
  const chat = await chatOn(mb);
  return { net, mb, chat, logged, asked: () => asked };
}

it("K1: a catalogue missing a required field is a state of its own, said, logged once, asked again by the ordinary rhythm", async () => {
  const { jobs: _jobs, ...missing } = CATALOG;
  const { mb, chat, logged, asked } = await catalogAnswering(() => missing);
  const first = (await mb.computers.call(chat.id, "computers_list")).computers[0];
  expect(first).toMatchObject({ name: "Mac mini", reach: "reachable", catalog_unreadable: UNREADABLE });
  expect(first.acceptsJobs).toBeUndefined();
  expect(first.old).toBeUndefined();
  // One line, the Computer by its name and a cut pin, the first failing path; never the body.
  expect(logged).toHaveLength(1);
  expect(logged[0]).toMatch(/^peer catalog: «Mac mini» \(NNNNNNNN…\) did not read: jobs \(/);
  expect(logged[0]).not.toContain("Impostazioni");
  // Asked again by the ordinary rhythm (not kept as «not yet read»); the line not said again so soon.
  const before = asked();
  (mb.engine.delegations as any).catalogs.get(MINI).at = 0;
  await mb.computers.call(chat.id, "computers_list");
  expect(asked()).toBe(before + 1);
  expect(logged).toHaveLength(1);
});

it("K2: a field of the wrong type is unreadable too; an ADDITIONAL field of a newer Computer is read (tolerant on the asking side)", async () => {
  const wrong = await catalogAnswering(() => ({ ...CATALOG, verbs: "peer.job.start" }));
  expect((await wrong.mb.computers.call(wrong.chat.id, "computers_list")).computers[0]).toMatchObject({ catalog_unreadable: UNREADABLE });
  expect(wrong.logged[0]).toMatch(/did not read: verbs \(/);
  const newer = await catalogAnswering(() => ({ ...CATALOG, coming: { soon: true }, providers: [{ provider: "codex", models: [{ model: "gpt-test", efforts: ["low"], context: 400000 }], extra: 1 }] }));
  const read = (await newer.mb.computers.call(newer.chat.id, "computers_list")).computers[0];
  expect(read.catalog_unreadable).toBeUndefined();
  expect(read).toMatchObject({ acceptsJobs: true, providers: [{ provider: "codex", models: [{ model: "gpt-test", efforts: ["low"] }] }] });
  expect(newer.logged).toEqual([]);
});

it("K3: a start to a Computer whose catalogue does not read is not blocked: its owner decides", async () => {
  const { mb, chat } = await catalogAnswering(() => ({ ...CATALOG, jobs: "sì" }));
  expect((await mb.computers.call(chat.id, "computers_list")).computers[0]).toMatchObject({ catalog_unreadable: UNREADABLE });
  const r = await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "marcatore T4-CATALOGO" });
  expect(r.phase).not.toBe("failed");
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the report");
});

it("A1: a catalogue the owner withheld (answer-invalid, its own answer did not read) is unreadable here, said, not «not yet read»", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const contracts = await import("@cadrega/contracts");
  // The owner declares its answer (as the road's catalog verb does) and its answer does not read.
  (mini.engine as any).peer.table.register("peer.catalog", { schema: contracts.peerCatalogRequestSchema, answer: contracts.peerCatalogSchema, handle: async () => ({ ...CATALOG, defaultSelection: { provider: "codex", model: "", effort: "" } }) });
  const chat = await chatOn(mb);
  const seen = (await mb.computers.call(chat.id, "computers_list")).computers[0];
  expect(seen).toMatchObject({ reach: "reachable", catalog_unreadable: UNREADABLE });
  expect(seen.acceptsJobs).toBeUndefined();
});

it("A2: a start whose answer the owner withheld (answer-invalid) RAN there: not failed, the state is asked, the report comes once", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const jobs = mini.engine.jobs as unknown as { start(body: unknown, asker: unknown): Promise<Record<string, unknown>> };
  const start = jobs.start.bind(jobs);
  let once = true;
  // The first start's answer does not read by the owner's own contract: refused there, never sent.
  jobs.start = async (body, who) => {
    const answer = await start(body, who);
    if (!once) return answer;
    once = false;
    return { ...answer, phase: "senza-senso" };
  };
  const chat = await chatOn(mb);
  const r = await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "lavora 150 marcatore T4-RISPOSTA" });
  expect(r.phase).toBe("asked");
  expect(r.answer_invalid).toBe("Mac mini ha ricevuto la richiesta, ma la sua risposta non si legge: probabilmente le due versioni di Cadrega sono diverse. Cadrega ne chiede lo stato da sola; aggiorna Cadrega su questo Mac e su Mac mini.");
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the report");
  expect(jobsOn(mini)).toHaveLength(1);
  const d = delegationOf(mb.engine.conversations.get(chat.id))!;
  expect(d).toMatchObject({ phase: "done", deliveredSeq: 1 });
  expect(d.refusal).toBeUndefined();
  expect((await mb.computers.call(chat.id, "job_list")).jobs[0].answer_invalid).toBeUndefined();
});

it("D1: a Computer whose default names no model is offered so, and a job started there runs on that provider's own default", async () => {
  const noModel = { providers: [{ provider: "claude", models: [{ model: "claude-test", efforts: ["low"] }] }], defaultSelection: { provider: "claude", effort: null } } as never;
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED, {}, noModel);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const contracts = await import("@cadrega/contracts");
  (mini.engine as any).peer.table.register("peer.catalog", { schema: contracts.peerCatalogRequestSchema, answer: contracts.peerCatalogSchema, handle: async () => ({ ...CATALOG, providers: [{ provider: "claude", models: [{ model: "claude-test", efforts: ["low"] }] }], defaultSelection: { provider: "claude", effort: null } }) });
  const chat = await chatOn(mb);
  const seen = (await mb.computers.call(chat.id, "computers_list")).computers[0];
  expect(seen.catalog_unreadable).toBeUndefined();
  expect(seen.defaultSelection).toEqual({ provider: "claude" });
  await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "marcatore T4-PREDEFINITO" });
  const job = await until(() => jobsOn(mini)[0], "the job");
  expect(job.provider).toBe("claude");
  expect(job.model ?? "").toBe("");
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the report");
});

it("R5: a report of a turn TAKEN UP after a restart there says so in Cadrega's own line; a job never cut has no such line", async () => {
  const cutter: Script = async (c) => {
    c.emit({ type: "session", conversationId: c.conversationId, provider: c.provider, nativeId: c.session?.nativeId ?? `native-${c.conversationId}`, watermark: 0 } as never);
    if (c.text.startsWith("Cadrega was restarted")) return say(c, "r", "già fatto");
    if (/taglia/.test(c.text)) {
      // Its answer is written, then it goes on working: the restart cuts it after the answer.
      say(c, "a", "Fatto: T4-RISULTATO-COMPLETO");
      await work(c, 2000);
      return;
    }
    say(c, "r", "Fatto: T4-INTERO");
  };
  const net = await computers({ [MACBOOK]: asker, [MINI]: cutter }, PAIRED);
  const mb = net.side(MACBOOK);
  const chat = await chatOn(mb);
  await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "taglia" });
  await until(() => net.side(MINI).engine.runs.size === 1, "the job at work there");
  await new Promise((r) => setTimeout(r, 100));
  await net.restart(MINI);
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the report of the resumed turn");
  const told = texts(mb, chat.id).find((t) => t.startsWith("[Lavoro affidato a «Mac mini»:"))!;
  const head = told.split("\n")[0]!;
  expect(head).toContain("Resumed after a restart of «Mac mini»: this answer may not contain the whole result; if needed, ask the job to summarise it (job_send).");
  expect(head.indexOf("]")).toBe(head.length - 1);
  expect(told).toContain("già fatto");
  await new Promise((r) => setTimeout(r, 150));
  expect(await delivered(mb, chat.id)).toHaveLength(1);
  // A job never cut: no such line.
  const other = await chatOn(mb, "Altra");
  await mb.computers.call(other.id, "job_start", { computer: "Mac mini", task: "intero" });
  await until(async () => (await delivered(mb, other.id)).length === 1, "the plain report");
  const plain = texts(mb, other.id).find((t) => t.startsWith("[Lavoro affidato a «Mac mini»:"))!;
  expect(plain).toContain("Fatto: T4-INTERO");
  expect(plain).not.toContain("Resumed after a restart");
});
