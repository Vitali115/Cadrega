/**
 * A provider session the core keeps past its turn because an agent still runs
 * in it (docs/limits.md, «Agenti al momento del limite»; docs/queue.md, Stop
 * with background work). Seen on 2026-11-14 in the owner's app: two chats an
 * agent had started, each stopped while its sub-agents ran, failed a second
 * later with «A continuation turn needs a live Claude session», and their
 * starter was told they had failed. Real engine, fake adapters whose session
 * key is the one the real Claude session computes.
 */
import { expect, it, vi } from "vitest";
import { ClaudeSession } from "../../providers/src/claude-session";
import { CodexSession } from "../../providers/src/codex-session";
import { TurnEmitter, type ProviderContext } from "../../providers/src/types";
import {
  chat,
  children,
  executions,
  held,
  idle,
  page,
  say,
  setup,
  task,
  until,
} from "./orchestra.harness";
import { shownStopTarget, type Conversation } from "@cadrega/contracts";


/** A stand-in for a provider session: the key is the real session's, as its adapter builds it. */
function session(c: ProviderContext) {
  const options = {
    cwd: c.cwd,
    model: c.model,
    effort: c.effort,
    fastTier: c.fastTier,
    permissionMode: c.permissionMode ?? "ask",
    instruction: "",
    env: {},
    browser: c.browser ? { url: "", token: "" } : undefined,
    canvas: c.canvas,
    bots: c.bots,
    pullRequests: c.pullRequests,
    orchestra: c.orchestra,
    bot: c.bot,
  };
  return {
    key:
      c.provider === "codex"
        ? CodexSession.keyFor({ ...options, launch: c.codexLaunch })
        : ClaudeSession.keyFor({ ...options, accountKey: c.claudeLaunch?.home ? c.claudeLaunch.key : undefined }),
    live: 1,
    /** The agent spoke after the turn had let go of the session: the core opens a turn at once. */
    spoke: false,
    /** What it says woke it, as the real sessions do. */
    cause: "report" as "report" | "request" | "work" | undefined,
    closed: false,
    wakeCause() {
      return this.cause;
    },
    liveTasks() {
      return this.closed ? 0 : this.live;
    },
    pendingActivity() {
      return !this.closed && this.spoke;
    },
    stopTask: async () => {},
    close: vi.fn(async function (this: { closed: boolean }) {
      this.closed = true;
    }),
    onContinuation: undefined as (() => void) | undefined,
    onExit: undefined as ((error?: Error) => void) | undefined,
  };
}
type Session = ReturnType<typeof session>;

/**
 * The first turn starts an agent and works until it is stopped; then, as the
 * real adapter does when an agent still runs, it hands the session back. A
 * continuation with no session fails as the real adapter fails.
 */
function agentAtWork(
  state: {
    sessions: Session[];
    seen: ProviderContext[];
    gates: Map<string, () => void>;
  },
  /** Its agent speaks as soon as the turn is stopped: else the session is kept at rest. */
  speaksOnStop = true,
) {
  return async (c: ProviderContext) => {
    state.seen.push(c);
    if (c.continuation && !c.runtime)
      throw new Error("A continuation turn needs a live Claude session");
    // As the real adapters do with a session whose process has ended.
    if (c.runtime && (c.runtime as Session).closed)
      throw new Error("Claude session is closed");
    if (c.continuation) {
      // The agent reported: the parent writes, and nothing runs any more.
      const runtime = c.runtime as Session;
      const out = new TurnEmitter(c);
      out.start("notify", "tool", "Ricerca", "", { itemId: "toolu_1" }, {
        activity: { kind: "agent", agentStatus: "completed", resolution: "provider", taskId: "task-1" },
      });
      out.complete("notify");
      runtime.live = 0;
      runtime.spoke = false;
      say(c, "after", "L'agente ha finito.");
      c.keepRuntime?.(runtime);
      return;
    }
    if (c.runtime || state.sessions.length) return say(c, "a", "pronto");
    const runtime = session(c);
    state.sessions.push(runtime);
    const out = new TurnEmitter(c);
    out.start("spawn", "tool", "Ricerca", "", { itemId: "toolu_1" }, {
      activity: { kind: "agent", agentStatus: "running", taskId: "task-1", background: true },
    });
    await new Promise<void>((resolve) => {
      state.gates.set("work", resolve);
      c.signal.addEventListener("abort", () => resolve());
    });
    // Stopped, its agent goes on and speaks at once: the core finds it so as the turn ends.
    runtime.spoke = c.signal.aborted && speaksOnStop;
    out.seal(c.signal.aborted ? "interrupted" : "completed", () => true);
    c.keepRuntime!(runtime);
  };
}

it.each(["claude", "codex"] as const)("ends the session of a started chat its starter stops while its agent runs: no continuation, stopped by the starter, and the next message is answered (%s)", async (provider) => {
  const state = { sessions: [] as Session[], seen: [] as ProviderContext[], gates: new Map<string, () => void>() };
  const work = agentAtWork(state);
  let stopped: any;
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "r", title: "Ricerca", prompt: "compito r" });
      await until(() => state.gates.has("work"), "the started chat at work");
      stopped = await o.call(c.conversationId, "orchestra_stop", { of: ["r"] });
      return say(c, "ok", "Fermata.");
    }
    if (c.text === "segui") {
      await o.call(c.conversationId, "orchestra_send", { to: "r", text: "di' solo: pronto" });
      return say(c, "ok", "Mandato.");
    }
    if (task(c) === "compito r" || c.continuation || state.sessions.length) return work(c);
    say(c, "x", "?");
  });
  const parent = await chat(engine, root, provider);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => stopped, "the stop");
  await idle(engine);
  const child = children(engine, parent.id)[0]!;
  expect(stopped.stopped).toEqual([expect.objectContaining({ key: "r", was: "working" })]);
  // The session went with the stop: nothing is left to speak, nothing opened a turn.
  const [runtime] = state.sessions;
  expect(runtime!.close).toHaveBeenCalled();
  expect(state.seen.filter((c) => c.conversationId === child.id && c.continuation)).toEqual([]);
  let turns = (await engine.request({ method: "turns.list", conversationId: child.id })) as { status: string }[];
  expect(turns.map((t) => t.status)).toEqual(["interrupted"]);
  // It reads as stopped by its starter, and its agent as stopped.
  expect(engine.conversations.get(child.id)!.orchestra!.report).toMatchObject({ status: "interrupted", reason: "starter" });
  const [agent] = await executions(engine, child.id);
  expect(agent).toMatchObject({ status: "stopped" });
  // Its next message is answered, by a new session.
  await engine.request({ method: "run.start", conversationId: parent.id, text: "segui" });
  await until(async () => (await page(engine, child.id)).some((i) => i.kind === "assistant" && i.text === "pronto"), "the answer");
  await idle(engine);
  turns = (await engine.request({ method: "turns.list", conversationId: child.id })) as { status: string }[];
  expect(turns.map((t) => t.status)).toEqual(["interrupted", "completed"]);
  expect(engine.conversations.get(child.id)!.orchestra!.report).toMatchObject({ status: "completed" });
});

it.each(["claude", "codex"] as const)("keeps the session of a started chat the person stops while its agent runs, and the agent's report resumes it in that session (%s)", async (provider) => {
  const state = { sessions: [] as Session[], seen: [] as ProviderContext[], gates: new Map<string, () => void>() };
  const work = agentAtWork(state);
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "r", title: "Ricerca", prompt: "compito r" });
      return say(c, "ok", "Avviata.");
    }
    return work(c);
  });
  const parent = await chat(engine, root, provider);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => state.gates.has("work"), "the started chat at work");
  const child = children(engine, parent.id)[0]!;
  // The person's Stop on the chat itself stops its turn, not its agent (docs/queue.md).
  await engine.request({ method: "run.cancel", conversationId: child.id, target: shownStopTarget(engine.conversations.get(child.id)!)! });
  await until(() => state.seen.some((c) => c.conversationId === child.id && c.continuation), "the continuation");
  await idle(engine);
  const continuation = state.seen.find((c) => c.conversationId === child.id && c.continuation)!;
  expect(continuation.runtime).toBe(state.sessions[0]);
  const turns = (await engine.request({ method: "turns.list", conversationId: child.id })) as { status: string }[];
  expect(turns.map((t) => t.status)).toEqual(["interrupted", "completed"]);
  expect((await page(engine, child.id)).filter((i) => i.kind === "notice").map((i) => i.title)).toEqual(["Ripresa automatica"]);
});

it("opens no continuation without the session: one plain notice when the kept session goes as its turn opens", async () => {
  const state = { sessions: [] as Session[], seen: [] as ProviderContext[], gates: new Map<string, () => void>() };
  const work = agentAtWork(state);
  const { engine, root } = await setup(async (c) => work(c));
  const c = await chat(engine, root, "claude");
  await engine.request({ method: "run.start", conversationId: c.id, text: "lavora" });
  await until(() => state.gates.has("work"), "the turn at work");
  // The agent goes on after the turn has answered: the session is kept for it.
  const [runtime] = state.sessions;
  state.gates.get("work")!();
  await idle(engine);
  expect(runtime!.onContinuation).toBeTypeOf("function");
  // The session speaks and its process ends at once.
  runtime!.spoke = true;
  runtime!.onContinuation!();
  runtime!.closed = true;
  runtime!.onExit?.();
  await until(async () => (await engine.request({ method: "turns.list", conversationId: c.id }) as unknown[]).length === 2, "the second turn");
  await idle(engine);
  const turns = (await engine.request({ method: "turns.list", conversationId: c.id })) as { status: string }[];
  expect(turns.map((t) => t.status)).not.toContain("failed");
  expect(state.seen.filter((s) => s.continuation)).toEqual([]);
  const notices = (await page(engine, c.id)).filter((i) => i.kind === "notice");
  expect(notices.map((i) => i.status)).not.toContain("failed");
  expect(notices).toHaveLength(1);
  expect(notices[0]!.text).toMatch(/background/i);
});

const turnsOf = async (engine: Awaited<ReturnType<typeof setup>>["engine"], id: string) =>
  ((await engine.request({ method: "turns.list", conversationId: id })) as { status: string }[]).map((t) => t.status);

it.each(["orchestra_stop", "orchestra.stop", "the Stop of its starter's started chats"] as const)(
  "ends the kept session of a started chat at rest, its agent going on after the person's Stop, when %s stops it, and says what it stopped",
  async (way) => {
    // 2026-11-14: a chat with no turn open but a kept session read "already finished", and its
    // session went on, able to take the chat up again by itself.
    const state = { sessions: [] as Session[], seen: [] as ProviderContext[], gates: new Map<string, () => void>() };
    const work = agentAtWork(state, false);
    let stopped: any;
    const { engine, root } = await setup(async (c, o) => {
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "r", title: "Ricerca", prompt: "compito r" });
        return say(c, "ok", "Avviata.");
      }
      if (c.text === "ferma") {
        stopped = await o.call(c.conversationId, "orchestra_stop", { of: ["r"] });
        return say(c, "ok", "Fermata.");
      }
      if (task(c) === "compito r" || c.continuation) return work(c);
      say(c, "x", "Ricevuto.");
    });
    const parent = await chat(engine, root, "claude");
    await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
    await until(() => state.gates.has("work"), "the started chat at work");
    const child = children(engine, parent.id)[0]!;
    await engine.request({ method: "run.cancel", conversationId: child.id, target: shownStopTarget(engine.conversations.get(child.id)!)! });
    await idle(engine);
    await until(() => engine.conversations.get(child.id)!.orchestra!.held, "the chat waiting on its session's work");
    const [runtime] = state.sessions;
    expect(runtime!.close).not.toHaveBeenCalled();
    expect(runtime!.onContinuation).toBeTypeOf("function");
    if (way === "orchestra_stop") {
      await engine.request({ method: "run.start", conversationId: parent.id, text: "ferma" });
      await until(() => stopped, "the stop");
      expect(stopped.stopped).toEqual([expect.objectContaining({ key: "r", was: expect.stringMatching(/background/) })]);
      expect(stopped.not_stopped).toBeUndefined();
    } else if (way === "orchestra.stop")
      expect(await engine.request({ method: "orchestra.stop", conversationId: child.id })).toEqual({ stopped: [child.id] });
    else {
      // Wire 4: the starter at rest names nothing to stop; the person's «Ferma le chat avviate»
      // is `orchestra.stopStarted` on the starter.
      expect(shownStopTarget(engine.conversations.get(parent.id)!)).toBeUndefined();
      // It names the starter's last turn as the page was told it.
      const drawn = ((await engine.request({ method: "bootstrap" })) as { conversations: Conversation[] }).conversations.find((c) => c.id === parent.id)!;
      expect(await engine.request({ method: "orchestra.stopStarted", conversationId: parent.id, turnId: drawn.lastTurnId! })).toEqual({ stopped: [child.id] });
    }
    await idle(engine);
    expect(runtime!.close).toHaveBeenCalled();
    expect((await executions(engine, child.id))[0]).toMatchObject({ status: "stopped" });
    // Nothing of it can take the chat up again.
    expect(runtime!.onContinuation).toBeUndefined();
    expect(state.seen.filter((c) => c.conversationId === child.id && c.continuation)).toEqual([]);
    expect(await turnsOf(engine, child.id)).toEqual(["interrupted"]);
    expect(engine.conversations.get(child.id)!.orchestra!.report).toMatchObject({ status: "interrupted" });
  },
);

it("tells a started chat's starter that its background work was lost when its session goes as its continuation opens, not that someone stopped it", async () => {
  const state = { sessions: [] as Session[], seen: [] as ProviderContext[], gates: new Map<string, () => void>() };
  const work = agentAtWork(state);
  const told: string[] = [];
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "r", title: "Ricerca", prompt: "compito r" });
      return say(c, "ok", "Avviata.");
    }
    if (c.text.includes("[Orchestra:")) {
      told.push(c.text);
      return say(c, "ok", "Ricevuto.");
    }
    return work(c);
  });
  const parent = await chat(engine, root, "claude");
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => state.gates.has("work"), "the started chat at work");
  const child = children(engine, parent.id)[0]!;
  // Its turn answers while its agent goes on: the session is kept for it, and nobody is told yet.
  state.gates.get("work")!();
  await idle(engine);
  await until(() => engine.conversations.get(child.id)!.orchestra!.held, "the chat waiting on its session's work");
  const [runtime] = state.sessions;
  expect(runtime!.onContinuation).toBeTypeOf("function");
  expect(told).toEqual([]);
  // The session speaks and its process ends at once.
  runtime!.spoke = true;
  runtime!.onContinuation!();
  runtime!.closed = true;
  runtime!.onExit?.();
  await until(() => engine.conversations.get(child.id)!.orchestra!.report, "the report");
  await until(() => told.length, "the starter told");
  await idle(engine);
  expect(engine.conversations.get(child.id)!.orchestra!.report).toMatchObject({ status: "interrupted", reason: "lost" });
  expect(told).toHaveLength(1);
  expect(told[0]).toMatch(/lost the work it had left in the background/);
  expect(told[0]).not.toMatch(/stopped by the person/);
  expect(state.seen.filter((c) => c.continuation)).toEqual([]);
});

it("goes on with a new session when the kept one exits while a turn of the person's is being prepared, with the tokens that turn took", async () => {
  // 2026-11-14: the turn was handed the closed session and failed with «Claude session is closed».
  const state = { sessions: [] as Session[], seen: [] as ProviderContext[], gates: new Map<string, () => void>() };
  const work = agentAtWork(state);
  const issued: string[] = [],
    revoked: string[] = [];
  let exitOnPrepare = false;
  let revokedAtCall: string[] | undefined;
  const { engine, root } = await setup(
    async (c) => {
      if (c.text === "di' solo: pronto") revokedAtCall = [...revoked];
      return work(c);
    },
    {},
    {
      history: (_id: string, runId: string) => {
        issued.push(runId);
        return { instruction: "", env: {}, revoke: () => void revoked.push(runId) };
      },
      // Called while the turn is prepared, before the adapter: the kept session ends there.
      browser: async () => {
        if (exitOnPrepare) {
          const [runtime] = state.sessions;
          runtime!.closed = true;
          runtime!.onExit?.();
        }
        return undefined;
      },
    },
  );
  const c = await chat(engine, root, "claude");
  await engine.request({ method: "run.start", conversationId: c.id, text: "lavora" });
  await until(() => state.gates.has("work"), "the turn at work");
  state.gates.get("work")!();
  await idle(engine);
  expect(state.sessions[0]!.onContinuation).toBeTypeOf("function");
  exitOnPrepare = true;
  await engine.request({ method: "run.start", conversationId: c.id, text: "di' solo: pronto" });
  await until(async () => (await page(engine, c.id)).some((i) => i.kind === "assistant" && i.text === "pronto"), "the answer");
  await idle(engine);
  expect(await turnsOf(engine, c.id)).toEqual(["completed", "completed"]);
  const second = state.seen.at(-1)!;
  expect(second.runtime).toBeUndefined();
  // The tokens the first turn's session was given were the second turn's: still good when it ran.
  expect(revokedAtCall).toEqual([]);
  expect(revoked).toEqual([issued[0]]);
});

it("tells a started chat's starter once, with the answer of the turn its session took up by itself, not when the person's Stop ended the turn before", async () => {
  const state = { sessions: [] as Session[], seen: [] as ProviderContext[], gates: new Map<string, () => void>() };
  const work = agentAtWork(state, false);
  const told: string[] = [];
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "r", title: "Ricerca", prompt: "compito r" });
      return say(c, "ok", "Avviata.");
    }
    if (c.text.includes("[Orchestra:")) {
      told.push(c.text);
      return say(c, "ok", "Ricevuto.");
    }
    return work(c);
  });
  const parent = await chat(engine, root, "claude");
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => state.gates.has("work"), "the started chat at work");
  const child = children(engine, parent.id)[0]!;
  await engine.request({ method: "run.cancel", conversationId: child.id, target: shownStopTarget(engine.conversations.get(child.id)!)! });
  await idle(engine);
  // Its agent goes on: the chat has not finished, and its starter is not told yet.
  await until(() => engine.conversations.get(child.id)!.orchestra!.held, "the chat waiting on its session's work");
  expect(told).toEqual([]);
  // The agent reports: the session takes the chat up, and its answer is the chat's.
  const [runtime] = state.sessions;
  runtime!.spoke = true;
  runtime!.onContinuation!();
  await until(() => told.length, "the starter told");
  await idle(engine);
  expect(await turnsOf(engine, child.id)).toEqual(["interrupted", "completed"]);
  expect(told).toHaveLength(1);
  expect(told[0]).toContain("L'agente ha finito.");
  expect(told[0]).not.toMatch(/stopped by/);
  expect(engine.conversations.get(child.id)!.orchestra!.report).toMatchObject({ status: "completed" });
  const notices = (await page(engine, child.id)).filter((i) => i.kind === "notice");
  expect(notices.map((i) => i.text)).toEqual(["Il turno riprende da solo: un agente in background ha riportato il suo esito."]);
});

it("says plainly what took a chat up by itself when no agent has reported", async () => {
  const state = { sessions: [] as Session[], seen: [] as ProviderContext[], gates: new Map<string, () => void>() };
  const work = agentAtWork(state, false);
  const { engine, root } = await setup(async (c) => work(c));
  const c = await chat(engine, root, "claude");
  await engine.request({ method: "run.start", conversationId: c.id, text: "lavora" });
  await until(() => state.gates.has("work"), "the turn at work");
  await engine.request({ method: "run.cancel", conversationId: c.id, target: shownStopTarget(engine.conversations.get(c.id)!)! });
  await idle(engine);
  const [runtime] = state.sessions;
  runtime!.cause = "request";
  runtime!.spoke = true;
  runtime!.onContinuation!();
  await until(async () => (await turnsOf(engine, c.id)).length === 2, "the continuation");
  await idle(engine);
  const notices = (await page(engine, c.id)).filter((i) => i.kind === "notice");
  expect(notices.map((i) => i.text)).toEqual([expect.stringMatching(/chiede qualcosa che solo un turno può dargli/)]);
});

/* Found by the independent review of 8404aa31 and 1c026052 (14 November 2026). */

it.each([
  ["cannot take a new mode alive: it is retired, its work said lost once", false],
  ["takes the narrower mode alive, as Claude's can", true],
] as const)("runs a continuation with the permissions the chat shows after the person narrowed them: a session that %s", async (_, alive) => {
  const state = { sessions: [] as Session[], seen: [] as ProviderContext[], gates: new Map<string, () => void>() };
  const work = agentAtWork(state, false);
  const modes: string[] = [];
  const { engine, root } = await setup(async (c) => {
    if (!c.continuation && !state.sessions.length) {
      const p = work(c);
      await until(() => state.sessions.length, "the session");
      if (alive)
        (state.sessions[0] as Session & { setPermissionMode?: (mode: string) => Promise<boolean> }).setPermissionMode = async (mode) => {
          modes.push(mode);
          return true;
        };
      return p;
    }
    return work(c);
  });
  const c = await chat(engine, root, "claude");
  await engine.request({ method: "run.start", conversationId: c.id, text: "lavora" });
  await until(() => state.gates.has("work"), "the turn at work");
  await engine.request({ method: "run.cancel", conversationId: c.id, target: shownStopTarget(engine.conversations.get(c.id)!)! });
  await idle(engine);
  expect(await engine.request({ method: "permissions.configure", conversationId: c.id, provider: "claude", mode: "ask" })).toEqual({ applied: "next_turn" });
  const [runtime] = state.sessions;
  runtime!.spoke = true;
  runtime!.onContinuation!();
  await until(async () => (await turnsOf(engine, c.id)).length === 2, "the second turn");
  await idle(engine);
  const continuations = state.seen.filter((s) => s.continuation);
  expect(continuations.map((s) => s.permissionMode)).not.toContain("fullAccess");
  const notices = (await page(engine, c.id)).filter((i) => i.kind === "notice");
  if (alive) {
    expect(modes).toEqual(["ask"]);
    expect(continuations.map((s) => [s.permissionMode, s.runtime])).toEqual([["ask", runtime]]);
    expect(notices.map((i) => i.title)).toEqual(["Ripresa automatica"]);
  } else {
    expect(continuations).toEqual([]);
    expect(runtime!.close).toHaveBeenCalled();
    expect(notices.map((i) => [i.title, i.status])).toEqual([["Lavoro in background perso", "completed"]]);
    expect(notices[0]!.text).toMatch(/permessi/);
    expect(await turnsOf(engine, c.id)).toEqual(["interrupted", "interrupted"]);
  }
});

it("closes the session a continuation was to take when a stop through Orchestra comes while it is prepared", async () => {
  const state = { sessions: [] as Session[], seen: [] as ProviderContext[], gates: new Map<string, () => void>() };
  const work = agentAtWork(state, false);
  let checks = 0,
    verifying = false;
  let releaseVerification!: () => void;
  const verification = new Promise<void>((resolve) => (releaseVerification = resolve));
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "compito a" });
        return say(c, "a", "Avviata.");
      }
      return work(c);
    },
    {},
    {
      claudeAccounts: {
        list: async () => [{ id: "claude:default", name: "Test", provider: "claude", enabled: true, kind: "account", state: "connected" }],
        acquire: () => ({ launch: { instanceId: "claude:default", key: "test" }, release() {} }),
        // The third turn's check (the continuation's) waits until the stop has come.
        verifyHome: async () => {
          if (++checks === 3) {
            verifying = true;
            await verification;
          }
        },
      },
    },
  );
  const parent = await chat(engine, root, "claude");
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => state.gates.has("work"), "the started chat at work");
  const a = children(engine, parent.id)[0]!;
  await engine.request({ method: "run.cancel", conversationId: a.id, target: shownStopTarget(engine.conversations.get(a.id)!)! });
  await idle(engine);
  await until(() => engine.conversations.get(a.id)!.orchestra!.held, "the chat waiting on its session's work");
  const [runtime] = state.sessions;
  runtime!.spoke = true;
  runtime!.onContinuation!();
  await until(() => verifying, "the continuation being prepared");
  const stop = engine.request({ method: "orchestra.stop", conversationId: a.id });
  try {
    await until(() => (engine.runs.get(a.id) as { endSession?: boolean } | undefined)?.endSession, "the stop");
  } finally {
    releaseVerification();
  }
  await stop;
  await idle(engine);
  expect(state.seen.filter((c) => c.continuation)).toEqual([]);
  expect(runtime!.close).toHaveBeenCalled();
  expect((await executions(engine, a.id))[0]!.status).toBe("stopped");
  expect(runtime!.onContinuation).toBeUndefined();
});

it("counts a started chat's continuation in its tree's places without holding it back: one over, nothing else starts until fewer work", async () => {
  // The conductor's rule (14 November 2026): the provider's CLI goes on by itself, so a
  // continuation is never refused or queued; it holds a place while it runs.
  const state = { sessions: [] as Session[], seen: [] as ProviderContext[], gates: new Map<string, () => void>() };
  const work = agentAtWork(state, false);
  const gates = new Map<string, () => void>();
  let list: any;
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "compito a" });
        await o.call(c.conversationId, "orchestra_start", { key: "b", title: "B", prompt: "compito b" });
        return say(c, "a", "Avviate.");
      }
      if (c.text === "ancora") {
        await o.call(c.conversationId, "orchestra_start", { key: "c", title: "C", prompt: "compito c" });
        return say(c, "a", "Avviata.");
      }
      if (c.text.endsWith("guarda")) {
        list = await o.call(c.conversationId, "orchestra_list", {});
        return say(c, "a", "Visto.");
      }
      if (task(c) === "compito b") {
        await held(c, gates, "b").catch(() => {});
        return say(c, "b", "fatto b");
      }
      if (task(c) === "compito c") return say(c, "c", "fatto c");
      if (c.continuation) {
        await held(c, gates, "continuation").catch(() => {});
        return work(c);
      }
      if (c.text.includes("[Orchestra:")) return say(c, "ok", "Ricevuto.");
      return work(c);
    },
    { parallel: 1 },
  );
  const parent = await chat(engine, root, "claude");
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => state.gates.has("work"), "A at work");
  const a = children(engine, parent.id).find((c) => c.orchestra!.key === "a")!;
  await engine.request({ method: "run.cancel", conversationId: a.id, target: shownStopTarget(engine.conversations.get(a.id)!)! });
  await until(() => gates.has("b"), "B in the place A left");
  await engine.request({ method: "run.start", conversationId: parent.id, text: "ancora" });
  await until(() => children(engine, parent.id).some((c) => c.orchestra!.key === "c"), "C queued");
  // A's agent reports: A takes its work up at once, beside B.
  state.sessions[0]!.spoke = true;
  state.sessions[0]!.onContinuation!();
  await until(() => gates.has("continuation"), "A's continuation at work");
  expect(engine.runs.has(a.id)).toBe(true);
  const b = children(engine, parent.id).find((c) => c.orchestra!.key === "b")!;
  const cc = children(engine, parent.id).find((c) => c.orchestra!.key === "c")!;
  expect(engine.runs.has(b.id)).toBe(true);
  expect(engine.runs.has(cc.id)).toBe(false);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "guarda" });
  await until(() => list, "the list");
  const queued = list.chats.find((x: { key: string }) => x.key === "c");
  expect(queued.state).toBe("queued");
  expect(queued.note).toContain("Places taken: 2 of 1");
  expect(queued.note).toContain('One more than the places: "A" (key a) took up its work by itself');
  // A ends: B still holds the only place, and C waits for it.
  gates.get("continuation")!();
  await until(() => !engine.runs.has(a.id), "A's continuation ended");
  await engine.flush();
  expect(engine.runs.has(cc.id)).toBe(false);
  gates.get("b")!();
  await until(async () => (await turnsOf(engine, cc.id)).includes("completed"), "C at last");
  await idle(engine);
});

it("lets a started chat's continuation go on past the work's budget, counts what it spends, and tells nobody a second time", async () => {
  const state = { sessions: [] as Session[], seen: [] as ProviderContext[], gates: new Map<string, () => void>() };
  const work = agentAtWork(state, false);
  const totals = new Map<string, number>();
  const asked: string[] = [];
  const told: string[] = [];
  const usage = {
    snapshot: () => ({ accounts: [], scannedAt: null, scanning: false, timeZone: "UTC" }),
    listeners: new Set(),
    turnEnded() {},
    observe() {},
    spent: async (queries: Array<{ id: string }>) => {
      asked.push(...queries.map((q) => q.id));
      return Object.fromEntries(queries.map((q) => [q.id, { tokens: 100, cost: totals.get(q.id) ?? 0, unpriced: 0 }]));
    },
  };
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "compito a" });
        return say(c, "a", "Avviata.");
      }
      if (c.text.includes("[Orchestra:")) {
        told.push(c.text);
        return say(c, "ok", "Ricevuto.");
      }
      return work(c);
    },
    { budget: 1 },
    { usage },
  );
  const parent = await chat(engine, root, "claude");
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => state.gates.has("work"), "A at work");
  const a = children(engine, parent.id)[0]!;
  await engine.request({ method: "run.cancel", conversationId: a.id, target: shownStopTarget(engine.conversations.get(a.id)!)! });
  await idle(engine);
  totals.set(a.id, 2);
  await engine.request({ method: "orchestra.budget", conversationId: parent.id, budget: 1 });
  await until(() => engine.conversations.get(parent.id)!.orchestraOver, "the work past its budget");
  await until(() => told.some((t) => /past its \$1/.test(t)), "the person's chat told");
  await idle(engine);
  asked.length = 0;
  totals.set(a.id, 3);
  state.sessions[0]!.spoke = true;
  state.sessions[0]!.onContinuation!();
  await until(async () => (await turnsOf(engine, a.id)).length === 2, "A's continuation");
  await idle(engine);
  expect(state.seen.filter((c) => c.continuation)).toHaveLength(1);
  expect(await turnsOf(engine, a.id)).toEqual(["interrupted", "completed"]);
  expect(asked).toContain(a.id);
  expect(told.filter((t) => /past its \$1/.test(t))).toHaveLength(1);
});
