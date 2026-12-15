/**
 * Delivery 1, ONE job stopped from a window (the owner: «Posso fermare selettivamente uno solo dei
 * due lavori e verificare … che si sia fermato quello scelto e l'altro continui»; «un gesto o comando
 * iniziato sulla figlia A non possa mai colpire la figlia B»). The real engine, Orchestra on, the
 * diagnostic provider's «two jobs» (demo.ts `twoJobs`, `TWO_JOBS_CHATS`): each stop names what was
 * drawn and the core checks it before any effect; a stale subject is refused, or answered `gone`,
 * with nothing done. Synthetic data only.
 */
import { expect, it } from "vitest";
import { childStopAnswerSchema, agentStopAnswerSchema, type ChatPresence, type Conversation, type ExecutionSummary } from "@cadrega/contracts";
import type { Engine } from "./engine";
import { setup, chat, cleanup, executions, idle, until, say, task } from "./orchestra.harness";
import { demo, TWO_JOBS_CHATS } from "../../providers/src/demo";
import { TurnEmitter, type ProviderContext } from "../../providers/src/types";

void cleanup;
type Told = { chats: ChatPresence[] };
const rows = async (e: Engine, parent: string) => ((await e.request({ method: "orchestra.chats", conversationId: parent })) as Told).chats;
const row = async (e: Engine, parent: string, key: string) => (await rows(e, parent)).find((r) => r.key === key);
const byKey = (e: Engine, key: string) => [...e.conversations.values()].find((c) => c.orchestra?.key === key) as Conversation;
const refusal = (p: Promise<unknown>) => p.then(() => "admitted", (error: { name?: string; code?: string }) => (error?.name === "SubjectRefusal" ? error.code : `other: ${String(error)}`));
const agents = async (e: Engine, id: string) => (await executions(e, id)).filter((x: ExecutionSummary) => !x.chat && x.kind === "agent");
const approvalOf = (e: Engine, chatId: string) => [...e.approvals.values()].map((p) => p.data).find((a) => a.conversationId === chatId);

/** A parent that starts the diagnostic «two jobs» chats (as `due chat` does), its children the real diagnostic provider. */
async function twoChats(seconds: number) {
  const opened = await setup(async (c, o) => {
    if (c.text === "due chat") {
      // On the harness's provider, whose adapter runs the diagnostic tasks (the harness offers Orchestra codex and claude).
      for (const job of TWO_JOBS_CHATS(seconds)) await o.call(c.conversationId, "orchestra_start", job);
      say(c, "r", "avviate");
    } else if (task(c)) await demo(c);
    else say(c, "r", "ok");
  });
  const parent = await chat(opened.engine, opened.root);
  await opened.engine.request({ method: "run.start", conversationId: parent.id, text: "due chat" });
  await until(async () => (await row(opened.engine, parent.id, "chiede"))?.state === "approval" && (await row(opened.engine, parent.id, "lavora"))?.state === "running", "one child asking, the other at work", 8000);
  return { ...opened, parent };
}

it("the diagnostic two jobs: one child asks and waits, the other works; each row says what a stop would name", async () => {
  const { engine, parent } = await twoChats(30);
  const asking = (await row(engine, parent.id, "chiede"))!, working = (await row(engine, parent.id, "lavora"))!;
  expect(asking.stop).toEqual({ kind: "run", parent: parent.id, runId: byKey(engine, "chiede").orchestra!.live!.runId });
  expect(working.stop).toEqual({ kind: "run", parent: parent.id, runId: byKey(engine, "lavora").orchestra!.live!.runId });
  // The parent's executions carry the same subject on the rows that stand for its chats.
  const asRows = (await executions(engine, parent.id)).filter((x: ExecutionSummary) => x.chat);
  expect(asRows.map((x: ExecutionSummary) => [x.chat!.key, x.chat!.stop?.kind]).sort()).toEqual([["chiede", "run"], ["lavora", "run"]]);
  // The asking child's request is its own, named with its chat and run.
  expect(approvalOf(engine, byKey(engine, "chiede").id)).toMatchObject({ runId: byKey(engine, "chiede").orchestra!.live!.runId });
});

it("stops ONE started chat as its row was drawn: that one stops, the other and the parent go on", async () => {
  const { engine, parent } = await twoChats(30);
  const working = (await row(engine, parent.id, "lavora"))!;
  const answer = childStopAnswerSchema.parse(await engine.request({ method: "orchestra.stop", conversationId: working.id, subject: working.stop }));
  expect(answer).toEqual({ stopped: [working.id], cancelled: true, stop: "requested" });
  await until(() => byKey(engine, "lavora").orchestra?.report?.status === "interrupted", "the chosen one stopped");
  // The other still asks, its request still open; the parent is untouched.
  expect((await row(engine, parent.id, "chiede"))?.state).toBe("approval");
  expect(approvalOf(engine, byKey(engine, "chiede").id)).toBeDefined();
  expect(engine.conversations.get(parent.id)!.orchestraPaused).toBeUndefined();
  // Pressed again on the same drawing: nothing of it is at work any more.
  expect(await engine.request({ method: "orchestra.stop", conversationId: working.id, subject: working.stop })).toEqual({ stopped: [], cancelled: false, stop: "gone" });
});

it("refuses a stale subject with nothing stopped: another run of the same chat, another parent, no such chat", async () => {
  const { engine, parent } = await twoChats(30);
  const working = (await row(engine, parent.id, "lavora"))!;
  const asking = (await row(engine, parent.id, "chiede"))!;
  // Drawn on «lavora», another run in the subject: the chat moved on.
  expect(await refusal(engine.request({ method: "orchestra.stop", conversationId: working.id, subject: { ...working.stop!, runId: "another-run" } as never }))).toBe("state");
  // A subject drawn for A, sent with B's id (a list reordered under the press): never B.
  expect(await refusal(engine.request({ method: "orchestra.stop", conversationId: asking.id, subject: working.stop }))).toBe("state");
  // Another parent; a chat that does not exist; a waiting state where it is at work.
  expect(await refusal(engine.request({ method: "orchestra.stop", conversationId: working.id, subject: { ...working.stop!, parent: "someone-else" } as never }))).toBe("state");
  expect(await refusal(engine.request({ method: "orchestra.stop", conversationId: "no-such-chat", subject: working.stop }))).toBe("wrong_chat");
  expect(await refusal(engine.request({ method: "orchestra.stop", conversationId: working.id, subject: { kind: "queued", parent: parent.id, since: 1 } }))).toBe("state");
  // Nothing stopped by any of them.
  expect([(await row(engine, parent.id, "lavora"))?.state, (await row(engine, parent.id, "chiede"))?.state]).toEqual(["running", "approval"]);
});

it("a stop drawn on a child's earlier turn never stops the turn that took its place", async () => {
  const { engine, parent, root } = await (async () => {
    const opened = await setup(async (c, o) => {
      if (c.text === "uno") {
        await o.call(c.conversationId, "orchestra_start", { key: "lavora", title: "Lavora", prompt: "lavora 1" });
        say(c, "r", "avviata");
      } else if (c.text.trimEnd().endsWith("ancora")) {
        // (The child's report travels with this message, before the person's words.)
        // More work for the same chat: a new turn of it, in the place of the one drawn.
        await o.call(c.conversationId, "orchestra_send", { to: "lavora", text: "lavora 30" });
        say(c, "r", "mandato");
      } else if (task(c)) await demo(c);
      else say(c, "r", "ok");
    });
    const p = await chat(opened.engine, opened.root);
    return { ...opened, parent: p };
  })();
  void root;
  await engine.request({ method: "run.start", conversationId: parent.id, text: "uno" });
  const first = await until(async () => (await row(engine, parent.id, "lavora"))?.stop, "its first turn drawn");
  await until(() => byKey(engine, "lavora").orchestra?.report?.status === "completed", "its first turn ended", 8000);
  await idle(engine);
  // More work for that chat: a new turn of it in the place of the one drawn.
  await engine.request({ method: "run.start", conversationId: parent.id, text: "ancora" });
  const second = await until(async () => {
    const now = await row(engine, parent.id, "lavora");
    return now?.stop && now.stop.kind === "run" && first.kind === "run" && now.stop.runId !== first.runId ? now.stop : undefined;
  }, "its new turn at work");
  expect(await refusal(engine.request({ method: "orchestra.stop", conversationId: byKey(engine, "lavora").id, subject: first }))).toBe("state");
  expect((await row(engine, parent.id, "lavora"))?.state).toBe("running");
  // The drawing of now stops it.
  expect(await engine.request({ method: "orchestra.stop", conversationId: byKey(engine, "lavora").id, subject: second })).toMatchObject({ stop: "requested" });
});

it("an answer to a child's request whose run moved on, or that the child no longer holds, does nothing", async () => {
  const { engine, parent } = await twoChats(30);
  const asking = byKey(engine, "chiede");
  const request = approvalOf(engine, asking.id)!;
  // Another run named for that chat's request: refused, the request still open.
  expect(await refusal(engine.request({ method: "approval.resolve", conversationId: asking.id, runId: "another-run", id: request.id, allow: true }))).toBe("wrong_run");
  // Another child named for it: refused.
  expect(await refusal(engine.request({ method: "approval.resolve", conversationId: byKey(engine, "lavora").id, runId: request.runId, id: request.id, allow: true }))).toBe("wrong_chat");
  expect(approvalOf(engine, asking.id)).toBeDefined();
  // The child stopped: its request goes with it; an answer to it then is gone.
  const drawn = (await row(engine, parent.id, "chiede"))!;
  await engine.request({ method: "orchestra.stop", conversationId: asking.id, subject: drawn.stop });
  await until(() => !approvalOf(engine, asking.id), "its request gone with it");
  expect(await refusal(engine.request({ method: "approval.resolve", conversationId: asking.id, runId: request.runId, id: request.id, allow: true }))).toBe("gone");
  // «Lavora» works on.
  expect((await row(engine, parent.id, "lavora"))?.state).toBe("running");
});

it("the diagnostic two subagents: ONE stopped as its row was drawn, the other works on and ends by itself", async () => {
  const { engine, root } = await setup(async (c) => demo(c));
  const m = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: m.id, text: "due subagenti 2" });
  const drawn = await until(async () => {
    const now = await agents(engine, m.id);
    return now.length === 2 && now.every((x) => x.status === "running" || x.status === "waiting") ? now : undefined;
  }, "two subagents at work");
  const waiting = drawn.find((x) => x.name === "Subagente in attesa")!, working = drawn.find((x) => x.name === "Subagente al lavoro")!;
  expect([waiting.status, waiting.taskId?.startsWith("attesa-"), working.status, working.taskId?.startsWith("lavoro-")]).toEqual(["waiting", true, "running", true]);
  const answer = agentStopAnswerSchema.parse(await engine.request({ method: "execution.stop", conversationId: m.id, executionId: waiting.id, subject: { kind: "agent", activationId: waiting.activations.at(-1)!.id } }));
  expect(answer).toMatchObject({ accepted: true, cancelled: true, stop: "requested" });
  await until(async () => (await agents(engine, m.id)).find((x) => x.id === waiting.id)?.status === "stopped", "the chosen one stopped");
  // The other still works, and the run with it.
  expect((await agents(engine, m.id)).find((x) => x.id === working.id)?.status).toBe("running");
  expect(engine.runs.has(m.id)).toBe(true);
  await idle(engine);
  expect((await agents(engine, m.id)).find((x) => x.id === working.id)?.status).toBe("completed");
  // Drawn before it ended: nothing at work now.
  expect(await engine.request({ method: "execution.stop", conversationId: m.id, executionId: working.id, subject: { kind: "agent", activationId: working.activations.at(-1)!.id } })).toMatchObject({ stop: "gone", cancelled: false });
});

it("execution.stop with a subject: never a command, another chat's row, another activation; a provider that cannot stop one says so and stops nothing", async () => {
  let control: ((native: { taskId?: string; threadId?: string }) => Promise<boolean>) | undefined;
  const { engine, root } = await setup(async (c: ProviderContext) => {
    const emit = new TurnEmitter(c);
    // An agent with a task id the provider controls but does not end at once; one without any id; a background command.
    emit.start("a", "tool", "Controllato", "", {}, { activity: { kind: "agent", agentStatus: "running", agentId: "ctl", taskId: "ctl" } });
    emit.start("b", "tool", "Senza id", "", {}, { activity: { kind: "agent", agentStatus: "running" } });
    emit.start("cmd", "tool", "pnpm watch", "", {}, { activity: { kind: "command", background: true, command: "pnpm watch", taskId: "bg-1", taskType: "local_bash" } });
    const unregister = c.registerExecutionControl?.(async (native) => (control ? control(native) : native.taskId === "ctl"));
    await new Promise<void>((resolve) => c.signal.addEventListener("abort", () => resolve(), { once: true }));
    unregister?.();
  });
  const m = await chat(engine, root);
  const other = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: m.id, text: "lavora" });
  const all = await until(async () => {
    const now = await executions(engine, m.id);
    return now.length === 3 ? now : undefined;
  }, "three executions");
  const by = (name: string) => all.find((x: ExecutionSummary) => x.name === name)!;
  const subject = (x: ExecutionSummary) => ({ kind: "agent" as const, activationId: x.activations.at(-1)!.id });
  const stop = (conversationId: string, x: ExecutionSummary, s = subject(x)) => engine.request({ method: "execution.stop", conversationId, executionId: x.id, subject: s });
  // A background command: never from a press on a subagent's row.
  expect(await refusal(stop(m.id, by("pnpm watch")))).toBe("state");
  // Another chat's execution; another activation than the one drawn.
  expect(await refusal(stop(other.id, by("Controllato")))).toBe("wrong_chat");
  expect(await refusal(stop(m.id, by("Controllato"), { kind: "agent", activationId: "an-older-one" }))).toBe("state");
  // An agent the provider cannot name alone: unavailable, and the run goes on.
  expect(await stop(m.id, by("Senza id"))).toMatchObject({ accepted: false, stop: "unavailable", cancelled: false });
  expect(engine.runs.has(m.id)).toBe(true);
  // The controlled one: requested; asked again while it still runs: already.
  expect(await stop(m.id, by("Controllato"))).toMatchObject({ stop: "requested", cancelled: true });
  await engine.flush();
  expect(await stop(m.id, by("Controllato"))).toMatchObject({ stop: "already", cancelled: true });
  // A provider whose stop of one fails: unavailable with its reason, the run untouched.
  control = async () => {
    throw new Error("this provider stops only the whole run");
  };
  await engine.request({ method: "run.start", conversationId: other.id, text: "lavora" });
  const theirs = await until(async () => (await executions(engine, other.id)).find((x: ExecutionSummary) => x.name === "Controllato"), "the other chat's agent");
  expect(await stop(other.id, theirs)).toMatchObject({ stop: "unavailable", reason: "this provider stops only the whole run" });
  expect(engine.runs.has(other.id)).toBe(true);
});
