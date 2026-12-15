/**
 * The finished in levels (docs/orchestra.md, «Finite, a livelli»): what the core
 * says so that the sidebar's menu, the activity panel and the Subagenti tab file
 * a chat among the finished alike, and none of them works it out by itself.
 * The real engine with fake adapters, on the harness of orchestra.harness.ts;
 * the diagnostic provider's words on its own adapter.
 */
import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  orchestraSettingsSchema,
  type ChatPresence,
  type Conversation,
  type ExecutionSummary,
  type ForkOperation,
  type OrchestraScore,
  type OrchestraSettings,
  type OrchestraTreeState,
} from "@cadrega/contracts";
import { Engine } from "./engine";
import type { Workspace } from "../../workspace/src/client";
import {
  STORAGE,
  PACE,
  chat,
  cleanup,
  executions,
  fakeMcp,
  held,
  idle,
  say,
  setup,
  task,
  until,
  type Fake,
} from "./orchestra.harness";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter, type ProviderContext } from "../../providers/src/types";
import { ProviderFailure } from "../../providers/src/failure";
import { demo } from "../../providers/src/demo";

type Told = { chats: unknown[]; scores: OrchestraScore[]; tree: OrchestraTreeState };
const treeOf = async (engine: Engine, id: string) =>
  (await engine.request({ method: "orchestra.chats", conversationId: id })) as Told;
/** What a starter's row says of one of its chats, read now. */
const rowOf = async (engine: Engine, starter: string, key: string) =>
  (await executions(engine, starter)).find((e) => e.chat?.key === key)?.chat as ChatPresence | undefined;
const byKey = (engine: Engine, key: string) =>
  [...engine.conversations.values()].find((c) => c.orchestra?.key === key) as Conversation;
const failure = () =>
  new ProviderFailure({ class: "transport", message: "connection dropped (test)", evidence: "structured", retryable: true });
/** Every executions push, when it went and for which chat. */
const pushLog = (engine: Engine) => {
  const log: Array<{ at: number; id: string; rows: ExecutionSummary[] }> = [];
  engine.listeners.add((p) => {
    if (p.type === "executions") log.push({ at: Date.now(), id: p.conversationId, rows: p.executions });
  });
  return log;
};
const chatIn = (rows: ExecutionSummary[], key: string) => rows.find((e) => e.chat?.key === key)?.chat;

it("settles a started chat only when it and everything under it has ended, and counts the chats under it at work at any depth", async () => {
  const gates = new Map<string, () => void>();
  const { engine, root } = await setup(
    async (c, o) => {
      const words = task(c) || c.text;
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "medio" });
        say(c, "r", "avviata");
      } else if (words === "medio") {
        await o.call(c.conversationId, "orchestra_start", { key: "b", title: "B", prompt: "basso" });
        say(c, "r", "avviata");
      } else if (words === "basso") {
        await o.call(c.conversationId, "orchestra_start", { key: "c", title: "C", prompt: "fondo" });
        await o.call(c.conversationId, "orchestra_start", { key: "d", title: "D", prompt: "rapido" });
        say(c, "r", "avviate");
      } else if (words === "fondo") {
        await held(c, gates, "c");
        say(c, "r", "fondo finito");
      } else say(c, "r", "ok");
    },
    { depth: 3 },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(
    () =>
      gates.has("c") &&
      byKey(engine, "d")?.orchestra?.report &&
      byKey(engine, "b")?.orchestra?.held &&
      !engine.runs.has(byKey(engine, "b").id) &&
      byKey(engine, "a")?.orchestra?.held &&
      !engine.runs.has(byKey(engine, "a").id) &&
      !engine.runs.has(parent.id),
    "C at work, D finished, B and A waiting for theirs",
  );
  await engine.flush();
  // A waits for B, which waits for C: neither has settled, and A counts both below it.
  expect(await rowOf(engine, parent.id, "a")).toMatchObject({ state: "waiting", settled: false, chats: 1, chatsAtWork: 2 });
  expect(await rowOf(engine, byKey(engine, "a").id, "b")).toMatchObject({ state: "waiting", settled: false, chats: 2, chatsAtWork: 1 });
  const c = await rowOf(engine, byKey(engine, "b").id, "c");
  expect(c).toMatchObject({ state: "running", settled: false });
  // A chat with none of its own says no count of them.
  expect(c!.chatsAtWork).toBeUndefined();
  // D has finished with nothing under it: it is one of the finished at its own level.
  expect(await rowOf(engine, byKey(engine, "b").id, "d")).toMatchObject({ state: "completed", settled: true });
  expect((await treeOf(engine, parent.id)).tree.work).toEqual({
    startedAt: byKey(engine, "a").createdAt,
    chats: 4,
    atWork: 3,
  });
  gates.get("c")!();
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 60));
  await idle(engine);
  expect(await rowOf(engine, parent.id, "a")).toMatchObject({ state: "completed", settled: true, chats: 1, chatsAtWork: 0 });
  const all = ["a", "b", "c", "d"].map((k) => byKey(engine, k));
  // The work ended when its last chat settled: A, woken by B's answer last.
  expect((await treeOf(engine, parent.id)).tree.work).toEqual({
    startedAt: byKey(engine, "a").createdAt,
    chats: 4,
    atWork: 0,
    endedAt: Math.max(...all.map((k) => k.orchestra!.report!.at)),
  });
});

it("says settled once nothing of a chat runs any more, whatever the outcome: completed, failed, or stopped before it ever started", async () => {
  const gates = new Map<string, () => void>();
  const { engine, root } = await setup(
    async (c, o) => {
      const words = task(c) || c.text;
      if (c.text === "delega") {
        for (const [key, prompt] of [["lungo", "attendi"], ["coda", "mai"], ["rotta", "rompi"]])
          await o.call(c.conversationId, "orchestra_start", { key, title: key, prompt });
        say(c, "r", "avviate");
      } else if (words === "attendi") {
        await held(c, gates, "lungo");
        say(c, "r", "lungo finito");
      } else if (words === "rompi") throw failure();
      else say(c, "r", "ok");
    },
    { parallel: 1 },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => gates.has("lungo") && byKey(engine, "rotta"), "the first at work, the others queued");
  // Queued is not settled: it has words waiting for a turn.
  expect(await rowOf(engine, parent.id, "coda")).toMatchObject({ state: "queued", settled: false });
  await engine.request({ method: "orchestra.stop", conversationId: byKey(engine, "coda").id });
  // Stopped while it waited for a place: it never started, and nothing of it runs.
  expect(byKey(engine, "coda").orchestra!.report!.unstarted).toBe(true);
  expect(await rowOf(engine, parent.id, "coda")).toMatchObject({ state: "interrupted", settled: true });
  gates.get("lungo")!();
  await until(() => byKey(engine, "rotta").orchestra?.report, "the broken one to fail");
  await idle(engine);
  expect(await rowOf(engine, parent.id, "lungo")).toMatchObject({ state: "completed", settled: true });
  // A failed chat has settled too: the outcome is the state's and the failure's to say.
  expect(await rowOf(engine, parent.id, "rotta")).toMatchObject({
    state: "failed",
    settled: true,
    failure: { class: "transport" },
  });
  expect((await treeOf(engine, parent.id)).tree.work).toMatchObject({ chats: 3, atWork: 0, endedAt: expect.any(Number) });
});

// 15 November 2026: a failure read by its starter stayed «unread» in the starter's rows for a
// minute, until something else in the tree moved; the pages keep a failure in sight while unread.
// The case seen: a turn the person drove in a started chat failed, its report went quietly with
// the next message its starter was told, and that message's turn had already been presented.
it("tells the starter's rows at once that a report was read, with nothing else moving", async () => {
  const gates = new Map<string, () => void>();
  const { engine, root } = await setup(async (c, o) => {
    const words = task(c) || c.text;
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "rotta", title: "rotta", prompt: "ok" });
      await o.call(c.conversationId, "orchestra_start", { key: "lungo", title: "lungo", prompt: "attendi" });
      say(c, "r", "avviate");
    } else if (c.text.includes("[Orchestra:")) {
      await held(c, gates, "direttore");
      say(c, "r", "visto");
    } else if (words === "attendi") {
      await held(c, gates, "lungo");
      say(c, "r", "lungo finito");
    } else if (c.text === "rompi") throw failure();
    else say(c, "r", "ok");
  });
  const log = pushLog(engine);
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => byKey(engine, "rotta")?.orchestra?.report && gates.has("lungo"), "the first answered, the second at work");
  await until(() => !engine.runs.has(parent.id), "the director's turn to end");
  // The person drives a turn in the first chat, and it fails: its report goes quietly.
  await engine.request({ method: "run.start", conversationId: byKey(engine, "rotta").id, text: "rompi" });
  await until(() => byKey(engine, "rotta").orchestra?.report?.status === "failed", "the person's turn to fail");
  // The second chat answers: the director is woken with it, and with the quiet failure.
  const from = log.length;
  gates.get("lungo")!();
  await until(() => gates.has("direttore"), "the director woken");
  expect(byKey(engine, "rotta").orchestra!.report!.read).toBe(true);
  const told = await until(
    () =>
      log
        .slice(from)
        .find((p) => p.id === parent.id && chatIn(p.rows, "rotta")?.state === "failed" && !chatIn(p.rows, "rotta")!.unread),
    "a push of the director's rows with the failure read",
    2000,
  );
  expect(chatIn(told.rows, "rotta")).toMatchObject({ state: "failed", settled: true });
  gates.get("direttore")!();
  await idle(engine);
});

it("counts a chat's own subagents and jobs that ended badly, and says nothing where it does not know", async () => {
  const { engine, root } = await setup(async (c, o) => {
    const words = task(c) || c.text;
    const e = new TurnEmitter(c);
    const agent = (key: string, status: "completed" | "failed" | "stopped" | "unobserved") => {
      e.start(key, "tool", key, "", {}, { activity: { kind: "agent", agentStatus: "running" } });
      e.update(key, { activity: { kind: "agent", agentStatus: status, resolution: "provider" } });
      e.complete(key, status === "failed" ? true : status === "stopped" ? "interrupted" : false);
    };
    const job = (key: string, failed: boolean) => {
      e.start(key, "tool", key, "", {}, { activity: { kind: "command", background: true, command: `run ${key}` } });
      e.complete(key, failed);
    };
    if (c.text === "delega") {
      for (const key of ["squadra", "eredita", "solo"])
        await o.call(c.conversationId, "orchestra_start", { key, title: key, prompt: key });
      say(c, "r", "avviate");
    } else if (words === "squadra") {
      agent("bene", "completed");
      agent("male", "failed");
      agent("fermato", "stopped");
      job("build", false);
      job("bench", true);
      say(c, "r", "fatto");
    } else if (words === "eredita") {
      // A row whose outcome nobody observed (a fork's inherited one, a session that went away).
      agent("ignoto", "unobserved");
      say(c, "r", "fatto");
    } else say(c, "r", "fatto");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await idle(engine);
  const squadra = await until(async () => {
    const row = await rowOf(engine, parent.id, "squadra");
    return row?.agentsTotal === 3 && row.jobsTotal === 2 ? row : undefined;
  }, "its agents and jobs counted");
  expect(squadra).toMatchObject({ agents: 0, agentsTotal: 3, agentsFailed: 2, jobsTotal: 2, jobsFailed: 1, settled: true });
  expect(squadra.jobs).toBeUndefined();
  const eredita = await until(async () => {
    const row = await rowOf(engine, parent.id, "eredita");
    return row?.agentsTotal === 1 ? row : undefined;
  }, "its one agent counted");
  // How it ended is not known: absent, never a guessed 0.
  expect(eredita.agentsFailed).toBeUndefined();
  const solo = await rowOf(engine, parent.id, "solo");
  expect(solo).toMatchObject({ state: "completed", settled: true });
  expect(solo!.agentsFailed).toBeUndefined();
  expect(solo!.jobsFailed).toBeUndefined();
});

it("tells the tree's work as a whole: its chats less the detached, those at work, and when the last settled, which goes when one is given more work", async () => {
  const gates = new Map<string, () => void>();
  const { engine, root } = await setup(async (c, o) => {
    const words = task(c) || c.text;
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "uno", title: "Uno", prompt: "rapido" });
      await o.call(c.conversationId, "orchestra_start", { key: "due", title: "Due", prompt: "attendi" });
      say(c, "r", "avviate");
    } else if (c.text.endsWith("di nuovo")) {
      await o.call(c.conversationId, "orchestra_send", { to: "uno", text: "lento" });
      say(c, "r", "mandato");
    } else if (words === "attendi") {
      await held(c, gates, "due");
      say(c, "r", "due finito");
    } else if (c.text.includes("lento") && c.conversationId === byKey(engine, "uno")?.id) {
      await held(c, gates, "uno");
      say(c, "r", "uno di nuovo");
    } else say(c, "r", "ok");
  });
  const parent = await chat(engine, root);
  const log = pushLog(engine);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => gates.has("due") && byKey(engine, "uno")?.orchestra?.report && !engine.runs.has(parent.id), "Uno finished, Due at work");
  await engine.flush();
  const uno = byKey(engine, "uno"),
    due = byKey(engine, "due");
  // Not ended while one is at work.
  expect((await treeOf(engine, parent.id)).tree.work).toEqual({ startedAt: uno.createdAt, chats: 2, atWork: 1 });
  // The person takes Due as their own: it is no longer of this work, and the work has ended.
  await engine.request({ method: "orchestra.detach", conversationId: due.id });
  const ended = (await treeOf(engine, parent.id)).tree.work!;
  expect(ended).toEqual({ startedAt: uno.createdAt, chats: 1, atWork: 0, endedAt: uno.orchestra!.report!.at });
  // Its row stays, as the person's chat: not one of this tree, so no settled.
  const freed = await rowOf(engine, parent.id, "due");
  expect(freed?.state).toBe("detached");
  expect(freed?.settled).toBeUndefined();
  // A finished chat given more work: the work is not ended any more, and its starter is told at once.
  const mark = log.length;
  await engine.request({ method: "run.start", conversationId: parent.id, text: "di nuovo" });
  await until(() => gates.has("uno"), "Uno at work again");
  const again = await until(
    () => log.slice(mark).find((p) => p.id === parent.id && chatIn(p.rows, "uno")?.settled === false),
    "the push that says Uno is at work again",
  );
  expect(chatIn(again.rows, "uno")!.state).toMatch(/queued|running/);
  expect((await treeOf(engine, parent.id)).tree.work).toEqual({ startedAt: uno.createdAt, chats: 1, atWork: 1 });
  gates.get("uno")!();
  // Due, the person's now, still works: everything else comes to rest.
  await until(
    () =>
      !byKey(engine, "uno").orchestra?.live &&
      byKey(engine, "uno").orchestra!.report!.at > ended.endedAt! &&
      !engine.runs.has(uno.id) &&
      !engine.runs.has(parent.id),
    "Uno's second answer, told",
  );
  await engine.flush();
  const after = (await treeOf(engine, parent.id)).tree.work!;
  expect(after).toMatchObject({ chats: 1, atWork: 0 });
  expect(after.endedAt).toBe(byKey(engine, "uno").orchestra!.report!.at);
  expect(after.endedAt!).toBeGreaterThan(ended.endedAt!);
  gates.get("due")!();
  await idle(engine);
});

/** A started chat that answers, then lingers on a background job of its own until the test lets it end. */
const lingering = (c: ProviderContext, gates: Map<string, () => void>, gate: string) => {
  const e = new TurnEmitter(c);
  e.start("job", "tool", "pnpm bench", "", {}, {
    activity: { kind: "command", background: true, command: "pnpm bench", taskId: "bench-1", taskType: "local_bash" },
  });
  e.start("r", "assistant", "Answer", "risposta");
  e.complete("r");
  // As Claude and Codex do when the model has ended and a background job of its is still alive.
  e.phase("waiting_for_agents");
  return held(c, gates, gate).then(() => e.complete("job"));
};

it("pushes settled with the end of a lingering job, and the work's end with it, then nothing at rest", async () => {
  const gates = new Map<string, () => void>();
  const { engine, root } = await setup(async (c, o) => {
    const words = task(c) || c.text;
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "processo" });
      say(c, "r", "avviata");
    } else if (words === "processo") await lingering(c, gates, "job");
    else say(c, "r", "ok");
  });
  const parent = await chat(engine, root);
  const log: Array<{ at: number; id: string; rows: ExecutionSummary[]; tree: Promise<Told> }> = [];
  engine.listeners.add((p) => {
    // What the tree says at the moment the push goes: the places read it on a push.
    if (p.type === "executions" && p.conversationId === parent.id)
      log.push({ at: Date.now(), id: p.conversationId, rows: p.executions, tree: treeOf(engine, parent.id) });
  });
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(async () => (await rowOf(engine, parent.id, "a"))?.lingers, "A to linger on its job");
  await until(async () => (await rowOf(engine, parent.id, "a"))?.jobs === 1, "its job counted");
  expect(await rowOf(engine, parent.id, "a")).toMatchObject({ state: "running", lingers: true, settled: false, jobs: 1 });
  expect((await treeOf(engine, parent.id)).tree.work).toMatchObject({ atWork: 1 });
  const mark = log.length;
  gates.get("job")!();
  await until(() => byKey(engine, "a").orchestra?.report, "A's turn to end with its job");
  await idle(engine);
  await new Promise((r) => setTimeout(r, 400));
  const later = log.slice(mark).filter((p) => chatIn(p.rows, "a"));
  // The first push that no longer says it lingers says it has settled, its job ended, and the work's end.
  const first = later.find((p) => !chatIn(p.rows, "a")!.lingers)!;
  expect(chatIn(first.rows, "a")).toMatchObject({ state: "completed", settled: true, jobsTotal: 1, jobsFailed: 0 });
  expect(chatIn(first.rows, "a")!.jobs).toBeUndefined();
  expect((await first.tree).tree.work).toMatchObject({ chats: 1, atWork: 0, endedAt: byKey(engine, "a").orchestra!.report!.at });
  // No push in between said it had ended its turn without having settled.
  expect(later.filter((p) => !chatIn(p.rows, "a")!.lingers && !chatIn(p.rows, "a")!.settled)).toEqual([]);
  // At rest, nothing goes.
  const quiet = log.length;
  await new Promise((r) => setTimeout(r, 700));
  expect(log.length).toBe(quiet);
});

it("pushes a starter's chats at work together with the chat under it that settles, a level up in the same round", async () => {
  const gates = new Map<string, () => void>();
  const { engine, root } = await setup(async (c, o) => {
    const words = task(c) || c.text;
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "medio" });
      say(c, "r", "avviata");
    } else if (words === "medio") {
      // A stays at work on its own turn while B, under it, ends: A's state does not change.
      await o.call(c.conversationId, "orchestra_start", { key: "b", title: "B", prompt: "processo" });
      await held(c, gates, "a");
      say(c, "r", "medio finito");
    } else if (words === "processo") await lingering(c, gates, "job");
    else say(c, "r", "ok");
  });
  const parent = await chat(engine, root);
  const log = pushLog(engine);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(async () => byKey(engine, "a") && (await rowOf(engine, byKey(engine, "a").id, "b"))?.lingers, "B to linger");
  const a = byKey(engine, "a");
  await until(async () => (await rowOf(engine, parent.id, "a"))?.chatsAtWork === 1, "A's count of B");
  const mark = log.length;
  gates.get("job")!();
  await until(() => byKey(engine, "b").orchestra?.report, "B's turn to end with its job");
  const settledB = await until(
    () => log.slice(mark).find((p) => p.id === a.id && chatIn(p.rows, "b") && !chatIn(p.rows, "b")!.lingers),
    "the push of A's rows after B's job",
  );
  expect(chatIn(settledB.rows, "b")).toMatchObject({ state: "completed", settled: true });
  // A's row, in its starter's summaries: still at work, nothing of its own under it at work any more.
  const countA = await until(
    () => log.slice(mark).find((p) => p.id === parent.id && chatIn(p.rows, "a")?.chatsAtWork === 0),
    "the push of the first chat's rows with A's count",
  );
  expect(chatIn(countA.rows, "a")).toMatchObject({ state: "running", settled: false, chatsAtWork: 0 });
  // In the same round as B's: not a level's push later (A's own state never changed to bring one).
  expect(Math.abs(countA.at - settledB.at)).toBeLessThan(250);
  gates.get("a")!();
  await idle(engine);
});

it("says in orchestra_list when a chat has answered and only waits for a process of its own, apart from one at work", async () => {
  const gates = new Map<string, () => void>();
  const lists: any[] = [];
  const { engine, root } = await setup(async (c, o) => {
    const words = task(c) || c.text;
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "processo" });
      await until(() => gates.has("lavoro"), "A at work");
      lists.push(await o.call(c.conversationId, "orchestra_list", {}));
      gates.get("lavoro")!();
      await held(c, gates, "lista");
      lists.push(await o.call(c.conversationId, "orchestra_list", {}));
      say(c, "r", "visto");
    } else if (words === "processo") {
      // At work first, on a step of its own; then it answers and lingers on its job.
      const e = new TurnEmitter(c);
      e.start("step", "tool", "Read", "", {}, { activity: { kind: "file.read" } });
      await held(c, gates, "lavoro");
      e.complete("step");
      await lingering(c, gates, "job");
    } else say(c, "r", "ok");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(async () => (await rowOf(engine, parent.id, "a"))?.jobs === 1, "A to linger, its job counted");
  gates.get("lista")!();
  await until(() => lists.length === 2, "both lists");
  const [atWork, lingers] = lists.map((l) => l.chats.find((x: any) => x.key === "a"));
  // The states are the agents' words as they were: both "running".
  expect(atWork.state).toBe("running");
  expect(atWork.note).toBeUndefined();
  expect(lingers.state).toBe("running");
  expect(lingers.note).toContain("It has answered, and only waits for what it left running (1 background process of its own)");
  gates.get("job")!();
  await idle(engine);
});

it("says each score's progress once, the completed and the ended, so that every place counts alike", async () => {
  const gates = new Map<string, () => void>();
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "spartito") {
      await o.call(c.conversationId, "orchestra_score", {
        key: "s",
        title: "Spartito",
        tasks: [
          { id: "t1", title: "Primo", prompt: "compito-rapido" },
          { id: "t2", title: "Secondo", prompt: "compito-rompi" },
          { id: "t3", title: "Terzo", prompt: "compito-mai", needs: ["t2"] },
          { id: "t4", title: "Quarto", prompt: "compito-lento", needs: ["t1"] },
        ],
      });
      say(c, "r", "dichiarato");
      // A task's prompt has the answers of what it needed after it: read by its own word.
    } else if (c.text.startsWith("[Orchestra:")) say(c, "r", "ok");
    else if (c.text.includes("compito-rompi")) throw failure();
    else if (c.text.includes("compito-lento")) {
      await held(c, gates, "t4");
      say(c, "r", "quarto finito");
    } else say(c, "r", "fatto");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "spartito" });
  await until(() => gates.has("t4") && byKey(engine, "s:t2")?.orchestra?.report, "the fourth at work, the second failed");
  await engine.flush();
  const going = (await treeOf(engine, parent.id)).scores[0]!;
  // The first completed, the second failed (ended, not completed), the third will never start, the fourth works.
  expect(going.progress).toEqual({ completed: 1, ended: 2 });
  expect(going.tasks).toHaveLength(4);
  // Never stored: the conversation's own score has no progress.
  expect(engine.conversations.get(parent.id)!.scores![0]!.progress).toBeUndefined();
  gates.get("t4")!();
  await idle(engine);
  expect((await treeOf(engine, parent.id)).scores[0]!.progress).toEqual({ completed: 2, ended: 3 });
});

it("leaves the tree's spending out while nothing known has been used, never $0.00 against a budget", async () => {
  let used = 0;
  // The usage records, faked: every chat has used `used` tokens at a cent per thousand.
  const usage = {
    listeners: new Set(),
    snapshot: () => undefined,
    observe() {},
    turnEnded() {},
    spent: async (queries: Array<{ id: string }>) =>
      Object.fromEntries(queries.map((q) => [q.id, { tokens: used, cost: used / 100_000, unpriced: 0 }])),
  };
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "rapido" });
        say(c, "r", "avviata");
      } else if (c.text.endsWith("di nuovo")) {
        await o.call(c.conversationId, "orchestra_send", { to: "a", text: "ancora" });
        say(c, "r", "mandato");
      } else say(c, "r", "fatto");
    },
    { budget: 15 },
    { usage },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await idle(engine);
  await until(async () => (await rowOf(engine, parent.id, "a"))?.spent, "A's figures read");
  const nothing = (await treeOf(engine, parent.id)).tree;
  // The budget is said, the spending is not: the places write "budget $15", not "$0.00 di $15".
  expect(nothing.budget).toMatchObject({ limit: 15 });
  expect(nothing.spent).toBeUndefined();
  used = 40_000;
  await engine.request({ method: "run.start", conversationId: parent.id, text: "di nuovo" });
  await idle(engine);
  await until(async () => (await treeOf(engine, parent.id)).tree.spent, "the tree's figures");
  expect((await treeOf(engine, parent.id)).tree.spent).toEqual({ tokens: 40_000, cost: 0.4 });
});

/* ------------------------------------------------------------- Forks */

/** The engine with the fork machinery, as orchestra-fork.test.ts has it, smaller. */
async function forking(adapter: (c: ProviderContext, o: Fake) => Promise<void>, overrides: Partial<OrchestraSettings> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-orchestra-finiti-"));
  const settings = orchestraSettingsSchema.parse({ enabled: true, ...overrides });
  const db = new Database(join(dir, "test.sqlite"));
  db.recover();
  const storage = Object.fromEntries(
    [...STORAGE, "forkPoint", "forkHistory"].map((method) => [method, async (...args: any[]) => (db as any)[method](...args)]),
  ) as AsyncPersistence;
  const orchestra = fakeMcp();
  const run: Adapter = (c) => adapter(c, orchestra);
  let natives = 0;
  const workspace = {
    begin: async (_cwd: string, conversationId: string, runId: string, turnId: string) => ({
      conversationId, runId, turnId, revision: 1, state: "incomplete", attribution: "workspace-observed",
      files: 0, additions: 0, deletions: 0, binaryFiles: 0, updatedAt: Date.now(),
    }),
    finish: async () => undefined,
    unwatch: () => {},
    restore: async () => {},
  } as unknown as Workspace;
  const engine = new Engine(storage, { codex: run, claude: run }, {
    defaultCwd: dir,
    orchestraMcp: orchestra.mcp,
    orchestraPace: PACE,
    orchestraSettings: { get: async () => settings, save: async (value) => void Object.assign(settings, value) },
    history: () => ({ instruction: "", env: {}, revoke() {} }),
    workspaceService: workspace,
    forks: { root: join(dir, "forks"), native: async () => `native-fork-${++natives}` },
  });
  await engine.init();
  cleanup.push(async () => {
    await engine.close();
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { engine, root: dir };
}

it("settles a copy a fork brought along that was never given a turn, and gives a fork's memory no settled", async () => {
  const { engine, root } = await forking(async (c, o) => {
    // Every turn has a native session and checkpoint, as a real provider's: the chats can be forked.
    const e = new TurnEmitter(c);
    e.session(c.session?.nativeId ?? `native-${c.conversationId}`);
    e.nativeTurn({ turnId: c.turnId }, { kind: "codex-turn", id: c.turnId });
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "rapido" });
      say(c, "r", "avviata");
    } else say(c, "r", "fatto");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => byKey(engine, "a")?.orchestra?.report?.read && !engine.runs.has(parent.id), "A told");
  await idle(engine);
  const turn = (
    (await engine.request({ method: "timeline.page", conversationId: parent.id })) as {
      turns: Array<{ id: string; status: string; endSeq: number | null }>;
    }
  ).turns.filter((t) => t.status === "completed" && t.endSeq !== null).at(-1)!;
  const fork = async (orchestra?: "copy" | "leave") =>
    engine.conversations.get(
      ((await engine.request({
        method: "fork.create",
        conversationId: parent.id,
        turnId: turn.id,
        requestId: randomUUID(),
        mode: "current",
        ...(orchestra ? { orchestra } : {}),
      })) as ForkOperation).conversation.id,
    )!;
  const copied = await fork("copy");
  const copy = [...engine.conversations.values()].find((c) => c.orchestra?.parent === copied.id)!;
  expect(copy.orchestra!.copyOf).toBe(byKey(engine, "a").id);
  // At rest as it came, never given a turn here: it has settled, and the fork's work counts it.
  expect(await rowOf(engine, copied.id, "a")).toMatchObject({ id: copy.id, state: "completed", settled: true });
  expect((await treeOf(engine, copied.id)).tree.work).toMatchObject({ chats: 1, atWork: 0, endedAt: expect.any(Number) });
  const left = await fork("leave");
  const memory = (await executions(engine, left.id)).find((e) => e.chat)!.chat!;
  // A memory of a chat that stayed with the original is no chat of this tree.
  expect(memory.elsewhere).toBe(byKey(engine, "a").id);
  expect(memory.settled).toBeUndefined();
  expect((await treeOf(engine, left.id)).tree.work).toBeUndefined();
});

/* ------------------------------------------------- The diagnostic provider */

it("stages with the diagnostic provider's words subagents that run and end, a process that outlives the turn, and a chat that fails", async () => {
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delega") {
      for (const [key, prompt] of [["sub", "lavora 2 subagenti 2"], ["proc", "lavora 1 processo 1"], ["rotta", "lavora 1 fallisce"]])
        await o.call(c.conversationId, "orchestra_start", { key, title: key, prompt });
      say(c, "r", "avviate");
    } else await demo(c);
  });
  const parent = await chat(engine, root);
  const log = pushLog(engine);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(
    () => ["sub", "proc", "rotta"].every((k) => byKey(engine, k)?.orchestra?.report) && !engine.runs.size,
    "the three to end",
    15_000,
  );
  await idle(engine);
  const seen = (key: string, test: (p: ChatPresence) => boolean) =>
    log.some((p) => p.id === parent.id && chatIn(p.rows, key) && test(chatIn(p.rows, key)!));
  // "subagenti 2": they worked beside it, then ended before its answer.
  expect(seen("sub", (p) => (p.agents ?? 0) > 0)).toBe(true);
  // Each by its own execution in that chat, so the line draws its own mark.
  const subRows = await executions(engine, byKey(engine, "sub").id);
  expect(
    seen("sub", (p) => (p.running ?? []).some((r) => r.kind === "agent" && subRows.some((e) => e.id === r.id && e.name === r.name))),
  ).toBe(true);
  const sub = await until(async () => {
    const row = await rowOf(engine, parent.id, "sub");
    return row?.agentsTotal === 2 ? row : undefined;
  }, "its two subagents counted");
  expect(sub).toMatchObject({ state: "completed", settled: true, agents: 0, agentsFailed: 0 });
  // "processo 1": it answered and lingered on its process, which outlived the answer.
  expect(seen("proc", (p) => !!p.lingers && p.jobs === 1)).toBe(true);
  expect(
    seen("proc", (p) => !!p.lingers && p.running?.length === 1 && p.running[0]!.kind === "background-command" && p.running[0]!.name === "pnpm bench --runs 50"),
  ).toBe(true);
  expect((await rowOf(engine, parent.id, "proc"))!.running).toBeUndefined();
  expect(await rowOf(engine, parent.id, "proc")).toMatchObject({ state: "completed", settled: true, jobsTotal: 1 });
  // "fallisce": a failed turn, with the class a provider gives.
  expect(await rowOf(engine, parent.id, "rotta")).toMatchObject({ state: "failed", settled: true, failure: { class: "transport" } });
}, 20_000);

/* ------------------------------------------------- What runs, one by one */

/** An agent that runs until the test ends it, as a provider's row says it. */
const agentRow = (e: TurnEmitter, key: string, title: string, inside?: string) =>
  e.start(key, "tool", title, "", {}, {
    activity: { kind: "agent", agentStatus: "running" },
    ...(inside ? { agent: { id: e.id(inside), activationId: e.id(inside), name: inside }, parentItemId: e.id(inside) } : {}),
  });
const endAgent = (e: TurnEmitter, key: string) => {
  e.update(key, { activity: { kind: "agent", agentStatus: "completed", resolution: "provider" } });
  e.complete(key);
};
const jobRow = (e: TurnEmitter, key: string, command: string) =>
  e.start(key, "tool", command, "", {}, { activity: { kind: "command", background: true, command, taskId: key, taskType: "local_bash" } });

it("names each of a started chat's own agents and jobs that run now, oldest first, by its execution's id in that chat, its agents' agents among them", async () => {
  const gates = new Map<string, () => void>();
  const { engine, root } = await setup(async (c, o) => {
    const words = task(c) || c.text;
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "squadra", title: "Squadra", prompt: "squadra" });
      say(c, "r", "avviata");
    } else if (words === "squadra") {
      const e = new TurnEmitter(c);
      agentRow(e, "primo", "Cerca gli usi");
      // An agent of its agent: one of its agents too, as `agents` counts it.
      agentRow(e, "annidato", "Legge i test", "primo");
      jobRow(e, "dev", "pnpm dev --port 5174");
      agentRow(e, "secondo", "Rilegge il diff");
      await held(c, gates, "meta");
      endAgent(e, "secondo");
      await held(c, gates, "fine");
      endAgent(e, "annidato");
      endAgent(e, "primo");
      e.complete("dev");
      say(c, "r", "fatto");
    } else say(c, "r", "ok");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  const row = await until(async () => {
    const p = await rowOf(engine, parent.id, "squadra");
    return p?.running?.length === 4 ? p : undefined;
  }, "the four at work named");
  expect(row).toMatchObject({ agents: 3, jobs: 1 });
  // The same ids its own chat's rows and lanes use: the mark is the same creature in both places.
  const own = (await executions(engine, byKey(engine, "squadra").id))
    .filter((e) => e.status === "running")
    .sort((a, b) => a.startSeq - b.startSeq);
  expect(row.running).toEqual(own.map((e) => ({ id: e.id, kind: e.kind, name: e.name })));
  expect(row.running!.map((r) => [r.kind, r.name])).toEqual([
    ["agent", "Cerca gli usi"],
    ["agent", "Legge i test"],
    ["background-command", "pnpm dev --port 5174"],
    ["agent", "Rilegge il diff"],
  ]);
  // One ends: the list says the others, the count follows.
  gates.get("meta")!();
  const less = await until(async () => {
    const p = await rowOf(engine, parent.id, "squadra");
    return p?.running?.length === 3 ? p : undefined;
  }, "the one that ended to go");
  expect(less.running!.map((r) => r.name)).toEqual(["Cerca gli usi", "Legge i test", "pnpm dev --port 5174"]);
  expect(less).toMatchObject({ agents: 2, jobs: 1 });
  gates.get("fine")!();
  await idle(engine);
});

it("names at most a few dozen of them in a push, and counts every one beyond", async () => {
  const gates = new Map<string, () => void>();
  const { engine, root } = await setup(async (c, o) => {
    const words = task(c) || c.text;
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "folla", title: "Folla", prompt: "folla" });
      say(c, "r", "avviata");
    } else if (words === "folla") {
      const e = new TurnEmitter(c);
      for (let i = 0; i < 50; i++) agentRow(e, `a${i}`, `Agente ${i + 1}`);
      jobRow(e, "j1", "pnpm dev");
      jobRow(e, "j2", "pnpm test --watch");
      await held(c, gates, "folla");
      for (let i = 0; i < 50; i++) endAgent(e, `a${i}`);
      e.complete("j1");
      e.complete("j2");
      say(c, "r", "fatto");
    } else say(c, "r", "ok");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  const row = await until(async () => {
    const p = await rowOf(engine, parent.id, "folla");
    return p?.agents === 50 && p.jobs === 2 ? p : undefined;
  }, "the fifty-two counted");
  // The oldest 48 by name; the numbers stay true for all of them.
  expect(row.running).toHaveLength(48);
  expect(row.running![0]!.name).toBe("Agente 1");
  expect(row.running!.at(-1)!.name).toBe("Agente 48");
  expect(row).toMatchObject({ agents: 50, agentsTotal: 50, jobs: 2, jobsTotal: 2 });
  gates.get("folla")!();
  await idle(engine);
});

it("says no list where nothing runs, and drops it in the same push as lingers and the counts", async () => {
  const gates = new Map<string, () => void>();
  const { engine, root } = await setup(async (c, o) => {
    const words = task(c) || c.text;
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "processo" });
      say(c, "r", "avviata");
    } else if (words === "processo") {
      // At work on a step of its own, with nothing of its own running yet.
      const e = new TurnEmitter(c);
      e.start("step", "tool", "Read", "", {}, { activity: { kind: "file.read" } });
      await held(c, gates, "lavoro");
      e.complete("step");
      await lingering(c, gates, "job");
    } else say(c, "r", "ok");
  });
  const parent = await chat(engine, root);
  const log = pushLog(engine);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => gates.has("lavoro"), "A at work");
  await new Promise((r) => setTimeout(r, 400));
  const working = await rowOf(engine, parent.id, "a");
  expect(working?.state).toBe("running");
  // Absent, never an empty list.
  expect(working && "running" in working).toBe(false);
  gates.get("lavoro")!();
  const lingers = await until(async () => {
    const p = await rowOf(engine, parent.id, "a");
    return p?.lingers && p.running?.length === 1 ? p : undefined;
  }, "A lingering on its job, named");
  expect(lingers.running).toEqual([{ id: expect.any(String), kind: "background-command", name: "pnpm bench" }]);
  const mark = log.length;
  gates.get("job")!();
  await until(() => byKey(engine, "a").orchestra?.report, "A's turn to end with its job");
  await idle(engine);
  await new Promise((r) => setTimeout(r, 400));
  const later = log.slice(mark).filter((p) => p.id === parent.id && chatIn(p.rows, "a"));
  const first = later.find((p) => !chatIn(p.rows, "a")!.lingers)!;
  const a = chatIn(first.rows, "a")!;
  expect(a).toMatchObject({ state: "completed", settled: true });
  expect("running" in a).toBe(false);
  expect(a.jobs).toBeUndefined();
  // No push after its turn ended still named it.
  expect(later.filter((p) => !chatIn(p.rows, "a")!.lingers && chatIn(p.rows, "a")!.running)).toEqual([]);
});

it("pushes the list when one starts or ends, to the chat's own starter, each level its own, and nothing while it stays the same", async () => {
  const gates = new Map<string, () => void>();
  const { engine, root } = await setup(async (c, o) => {
    const words = task(c) || c.text;
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "medio" });
      say(c, "r", "avviata");
    } else if (words === "medio") {
      const e = new TurnEmitter(c);
      agentRow(e, "propria", "Agente di A");
      await o.call(c.conversationId, "orchestra_start", { key: "b", title: "B", prompt: "basso" });
      await held(c, gates, "a");
      endAgent(e, "propria");
      say(c, "r", "medio finito");
    } else if (words === "basso") {
      const e = new TurnEmitter(c);
      agentRow(e, "uno", "Agente di B");
      await held(c, gates, "cambio");
      // One ends and another starts at once.
      endAgent(e, "uno");
      agentRow(e, "due", "Altro agente di B");
      await held(c, gates, "b");
      endAgent(e, "due");
      say(c, "r", "basso finito");
    } else say(c, "r", "ok");
  });
  const parent = await chat(engine, root);
  const log = pushLog(engine);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(async () => {
    const a = byKey(engine, "a");
    return a && (await rowOf(engine, a.id, "b"))?.running?.length === 1 && (await rowOf(engine, parent.id, "a"))?.running?.length === 1;
  }, "each level's own named");
  const a = byKey(engine, "a");
  // The first chat sees A's own agent, never B's: B's is A's to show.
  expect((await rowOf(engine, parent.id, "a"))!.running!.map((r) => r.name)).toEqual(["Agente di A"]);
  expect((await rowOf(engine, a.id, "b"))!.running!.map((r) => r.name)).toEqual(["Agente di B"]);
  // While nothing of theirs changes, nothing is pushed: no clock.
  await new Promise((r) => setTimeout(r, 400));
  const still = log.length;
  await new Promise((r) => setTimeout(r, 700));
  expect(log.length).toBe(still);
  gates.get("cambio")!();
  const swapped = await until(
    () => log.slice(still).find((p) => p.id === a.id && chatIn(p.rows, "b")?.running?.[0]?.name === "Altro agente di B"),
    "A's rows naming B's new agent",
  );
  expect(chatIn(swapped.rows, "b")!.running).toHaveLength(1);
  // It was told to A, B's starter, not to the first chat: its row of A did not change.
  expect(log.slice(still).filter((p) => p.id === parent.id)).toEqual([]);
  gates.get("b")!();
  gates.get("a")!();
  await idle(engine);
});
