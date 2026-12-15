/**
 * What a long Orchestra session leaves behind (performance session, 26 Nov 2026, «igiene»).
 *
 * Batches of started chats, each ending one way: completed, failed, stopped by the person, stopped
 * by their starter's orchestra_stop, past their time limit, a session kept for background work and
 * then stopped, a kept session whose process dies. Every turn runs in a Git repository with the real
 * WorkspaceService (its recursive watcher and its 1 s fallback live while a turn does), and a kept
 * session holds a real child process. After each batch, and after many turns on one chat, nothing
 * of the work may remain: no run, no kept session, no child process, no watcher, no timer that
 * keeps the process alive, no Orchestra entry keyed by a turn; the heap after a GC stays flat.
 *
 * IGIENE_BATCHES (default 2) sets the length: 15 batches = 210 started chats. IGIENE_OUT writes the
 * readings as JSON for the session's evidence.
 */
import { expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { processes } from "../../terminal/src/processes";
import { git as gitRun } from "../../workspace/src/git";
import { readdirSync, writeFileSync } from "node:fs";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { WorkspaceService } from "../../workspace/src/service";
import type { ProviderContext, SessionRuntime } from "../../providers/src/types";
import { PACE, chat, children, held, say, setup, task, until } from "./orchestra.harness";

/** IGIENE_TIMERS=1: where each long timer still pending was set, for the diagnosis. */
const pendingTimers = new Map<unknown, string>();
if (process.env.IGIENE_TIMERS) {
  const set = globalThis.setTimeout, clear = globalThis.clearTimeout;
  globalThis.setTimeout = ((fn: (...a: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
    let handle: unknown;
    handle = set((...a: unknown[]) => {
      pendingTimers.delete(handle);
      fn(...a);
    }, ms, ...rest);
    if ((ms ?? 0) >= 5000)
      pendingTimers.set(handle, `${ms} ms ` + (new Error().stack ?? "").split("\n").slice(2, 4).map((l) => l.trim()).join(" < "));
    return handle;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((handle: unknown) => {
    pendingTimers.delete(handle);
    clear(handle as never);
  }) as typeof clearTimeout;
}
const BATCHES = Number(process.env.IGIENE_BATCHES ?? 2);
const TURNS = Number(process.env.IGIENE_TURNS ?? 40);
setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

/** The kinds of what keeps the event loop alive, counted. */
function resources() {
  const out: Record<string, number> = {};
  for (const r of process.getActiveResourcesInfo()) out[r] = (out[r] ?? 0) + 1;
  return out;
}
/** The test process's own children, by parent pid: names only, through the terminal package's listing. */
async function childPids() {
  return (await processes()).filter((p) => p.ppid === process.pid).map((p) => p.pid);
}
/** Open descriptors of this process, counted from its own /dev/fd (no other process read). */
function descriptors() {
  return { open: readdirSync("/dev/fd").length };
}
/** Every Map, Set and array field of an object with its size: Orchestra's and the engine's own state. */
function sizes(object: object) {
  const out: Record<string, number> = {};
  for (const [name, value] of Object.entries(object))
    if (value instanceof Map || value instanceof Set) out[name] = value.size;
  return out;
}
function heap() {
  for (let i = 0; i < 3; i++) gc();
  return process.memoryUsage().heapUsed;
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** Git through the workspace package's own helper (the person's git, as the core runs it). */
const git = (cwd: string, ...args: string[]) => gitRun(cwd, ["-c", "user.name=t", "-c", "user.email=t@t", ...args]);

const MODES = ["completes", "fails", "person-stop", "starter-stop", "time", "kept-stop", "kept-dies"] as const;
type Mode = (typeof MODES)[number];

it("leaves nothing behind across a long Orchestra session", async () => {
  /** Kept sessions' processes: pid → its child, alive or not. */
  const sleeps = new Map<number, ReturnType<typeof spawn>>();
  let closes = 0;
  const keep = (c: ProviderContext) => {
    const child = spawn("sleep", ["600"], { stdio: "ignore" });
    sleeps.set(child.pid!, child);
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    const runtime: SessionRuntime = {
      key: "",
      liveTasks: () => (child.exitCode === null && child.signalCode === null ? 1 : 0),
      stopTask: async () => {},
      close: async () => {
        closes++;
        child.kill("SIGTERM");
        await exited;
      },
    };
    // The provider's process ended by itself: the core is told, as a real session tells it.
    child.once("exit", () => runtime.onExit?.());
    c.keepRuntime!(runtime);
  };
  const { engine, root, orchestra, pushes } = await setup(
    async (c, o) => {
      if (c.text.startsWith("go ")) {
        const batch = c.text.slice(3);
        const keys: string[] = [];
        for (let i = 0; i < MODES.length * 2; i++) {
          const mode = MODES[i % MODES.length]!;
          const key = `b${batch}-${i}`;
          if (mode === "starter-stop") keys.push(key);
          await o.call(c.conversationId, "orchestra_start", {
            key,
            title: `${mode} ${batch}/${i}`,
            prompt: `job ${mode}`,
            ...(mode === "time" ? { minutes: 1 } : {}),
          });
        }
        // The starter stops two of them once they are at work, then ends its turn first.
        await until(
          () =>
            keys.every((key) =>
              [...engine.conversations.values()].some((x) => x.orchestra?.key === key && engine.runs.has(x.id)),
            ),
          "the starter's two at work",
          20_000,
        );
        await o.call(c.conversationId, "orchestra_stop", { of: keys });
        return say(c, "a", "started");
      }
      const job = task(c) || c.text;
      if (job.startsWith("job ")) {
        const mode = job.slice(4) as Mode;
        if (mode === "completes") return say(c, "r", "done");
        if (mode === "fails") throw new Error("boom");
        if (mode === "kept-stop" || mode === "kept-dies") {
          say(c, "r", "working in background");
          return keep(c);
        }
        // Held until stopped: by the person, the starter, or the time limit.
        return new Promise<void>((_, reject) =>
          c.signal.addEventListener("abort", () => reject(new Error("stopped"))),
        );
      }
      // A starter woken by its chats' answers, or anything else.
      say(c, "w", "ok");
    },
    { parallel: 32, total: 500, wakes: 200 },
    { orchestraPace: { ...PACE, minute: 40 }, workspaceService: new WorkspaceService() },
  );
  await git(root, "init", "-q");
  writeFileSync(`${root}/README`, "igiene\n");
  await git(root, "add", "README");
  await git(root, "commit", "-qm", "init");
  const o = (engine as any).orchestra as object;
  const e = engine as any;
  const readings: Array<{ resources: Record<string, number> } & Record<string, unknown>> = [];
  const read = async (label: string, chats: number) => {
    // The harness keeps every push the engine sent (a window's view of them): not the core's.
    pushes.length = 0;
    const r = {
      label,
      chats,
      conversations: engine.conversations.size,
      runs: engine.runs.size,
      runtimes: e.runtimes.size,
      approvals: e.approvals.size,
      // The silence of open runs (silence.ts): its runs held and its one timer (unref'd, so not
      // among the resources that keep the process alive: read here).
      silenceRuns: e.silence.size as number,
      silenceArmed: e.silence.armed as boolean,
      liveSleeps: [...sleeps.keys()].filter(alive).length,
      childPids: (await childPids()).length,
      closes,
      issued: orchestra.issued.length,
      revoked: orchestra.revoked.length,
      resources: resources(),
      descriptors: descriptors(),
      heapMB: +(heap() / 1048576).toFixed(2),
      ...(process.env.IGIENE_TIMERS
        ? { timers: [...pendingTimers.values()].reduce<Record<string, number>>((m, k) => ((m[k] = (m[k] ?? 0) + 1), m), {}) }
        : {}),
      orchestra: sizes(o),
      engine: sizes(e),
    };
    readings.push(r);
    return r;
  };
  /** Every turn ended, every kept session retired, the starter's wakes told. */
  const settledAll = (what: string) =>
    until(
      async () => {
        await engine.flush();
        return !engine.runs.size && !e.runtimes.size;
      },
      what,
      60_000,
    );

  let started = 0;
  const run = async (batch: number) => {
    const parent = await chat(engine, root);
    await engine.request({ method: "run.start", conversationId: parent.id, text: `go ${batch}` });
    const mine = () => [...engine.conversations.values()].filter((x) => x.orchestra?.parent === parent.id);
    await until(() => mine().length === MODES.length * 2 && mine().filter((x) => e.runtimes.has(x.id)).length === 4, `batch ${batch}: kept sessions`, 30_000);
    await until(() => mine().filter((x) => x.orchestra?.report?.reason === "time").length === 2, `batch ${batch}: time limits`, 30_000);
    for (const x of mine()) {
      const mode = x.title.split(" ")[0] as Mode;
      if (mode === "person-stop" || mode === "kept-stop")
        await engine.request({ method: "orchestra.stop", conversationId: x.id });
    }
    // The stops have retired the "kept-stop" sessions: the processes still alive are the two
    // "kept-dies" ones, which now end from outside, as a provider process that crashes.
    const dying = [...sleeps.entries()].filter(([pid]) => alive(pid));
    expect(dying.length).toBe(2);
    for (const [, child] of dying) child.kill("SIGKILL");
    await settledAll(`batch ${batch}: every turn and session`);
    started += MODES.length * 2;
  };

  // Warm-up batch: modules, caches and the database reach their working size.
  await run(0);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const base = await read("after warm-up batch", started);
  for (let b = 1; b <= BATCHES; b++) {
    await run(b);
    if (b === BATCHES || b % 5 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await read(`after batch ${b}`, started);
    }
  }
  // Right after the last batch, while a stop's 30 s guard left armed would still be there (before
  // 26 Nov 2026: 8 more per batch), the timers keeping the process alive are the warm-up's.
  expect(readings.at(-1)!.resources.Timeout ?? 0).toBeLessThanOrEqual(base.resources.Timeout ?? 0);
  // Many turns on one started chat: per-turn state must not accumulate at all.
  const one = [...engine.conversations.values()].find((x) => x.orchestra && x.title.startsWith("completes"))!;
  const beforeTurns = await read("before turns on one chat", started);
  const snaps = process.env.IGIENE_SNAP;
  const rounds = Number(process.env.IGIENE_TURN_ROUNDS ?? 1);
  let afterTurns = beforeTurns;
  for (let round = 1; round <= rounds; round++) {
    for (let t = 0; t < TURNS; t++) {
      await engine.request({ method: "run.start", conversationId: one.id, text: "job completes" });
      await settledAll(`turn ${t}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
    afterTurns = await read(`after ${TURNS * round} turns on one chat`, started);
    if (snaps) (await import("node:v8")).writeHeapSnapshot(`${snaps}/turni-${TURNS * round}.heapsnapshot`);
  }
  if (process.env.IGIENE_OUT) writeFileSync(process.env.IGIENE_OUT, JSON.stringify({ batches: BATCHES, turns: TURNS, readings }, null, 2));

  const end = readings.at(-1) as typeof base;
  // Nothing of the work remains.
  expect(end.runs).toBe(0);
  expect(end.runtimes).toBe(0);
  expect(end.approvals).toBe(0);
  expect(end.silenceRuns).toBe(0);
  expect(end.silenceArmed).toBe(false);
  expect(end.liveSleeps).toBe(0);
  expect(end.childPids).toBe(base.childPids);
  expect(closes).toBe(sleeps.size);
  expect(end.issued).toBe(end.revoked);
  // No watcher outlives the turns; no timer that keeps the process alive piles up.
  expect(end.resources.FSEventWrap ?? 0).toBe(0);
  expect(end.resources.Timeout ?? 0).toBeLessThanOrEqual(base.resources.Timeout ?? 0);
  // Not `stallTimers`: one per tree, unref'd, it fires once within a minute of the tree's rest and is gone.
  for (const name of ["limitTimers", "stopping", "lostWork", "doing", "asking", "lingering", "waiters", "flying", "flyingNotes", "countGates", "graces", "cohorts", "presence"])
    expect.soft((end.orchestra as Record<string, number>)[name] ?? 0, name).toBeLessThanOrEqual((base.orchestra as Record<string, number>)[name] ?? 0);
  // Turns on one chat: flat heap (2 MB of slack for V8's own noise).
  expect(afterTurns.heapMB - beforeTurns.heapMB).toBeLessThan(2);
}, 900_000);

it("a stop leaves no 30-second guard behind once what it stopped has stopped", async () => {
  const gates = new Map<string, () => void>();
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "go") {
      await o.call(c.conversationId, "orchestra_start", { key: "k", title: "Lavoro", prompt: "job" });
      return say(c, "a", "started");
    }
    if (task(c) === "job") return held(c, gates, "k");
    say(c, "w", "ok");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "go" });
  const child = await until(() => children(engine, parent.id).find((x) => engine.runs.has(x.id)), "the chat at work");
  const set = vi.spyOn(globalThis, "setTimeout");
  const clear = vi.spyOn(globalThis, "clearTimeout");
  try {
    await engine.request({ method: "orchestra.stop", conversationId: child.id });
    const guards = set.mock.calls.flatMap((call, i) => (call[1] === 30_000 ? [set.mock.results[i]!.value] : []));
    expect(guards).toHaveLength(1);
    // Before 26 Nov 2026 it stayed armed for 30 s after every stop: 112 of them after 224 chats.
    expect(clear.mock.calls.map((call) => call[0])).toContain(guards[0]);
  } finally {
    set.mockRestore();
    clear.mockRestore();
  }
});

it("a turn whose history settings cannot be read still ends, and gives back what it held", async () => {
  let issued = 0,
    revoked = 0;
  let broken = false;
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "go") {
        // history.json turns unreadable mid-session (a bad edit, a torn write): json-file's get() throws.
        broken = true;
        await o.call(c.conversationId, "orchestra_start", { key: "k", title: "Lavoro", prompt: "job" });
        return say(c, "a", "started");
      }
      say(c, "r", "done");
    },
    {},
    {
      historySettings: {
        get: async () => {
          if (broken) throw new SyntaxError("Unexpected token } in JSON");
          return { enabled: true, maskSecrets: true, acrossChats: false };
        },
        save: async () => {},
      },
      history: () => (issued++, { instruction: "", env: {}, revoke: () => void revoked++ }),
    },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "go" });
  // Before 26 Nov 2026 the started chat's turn threw before execute's try: it stayed in runs
  // forever, its history token unrevoked, its starter never told, its promise rejected unheard.
  const child = await until(() => children(engine, parent.id)[0], "the started chat");
  await until(() => engine.conversations.get(child.id)?.orchestra?.report, "the started chat's report", 8000);
  await until(async () => {
    await engine.flush();
    return !engine.runs.size;
  }, "every turn to end", 8000);
  expect(engine.conversations.get(child.id)?.orchestra?.report?.status).toBe("completed");
  // A person's message is still refused at its admission, as before (modello-voce V3).
  await expect(engine.request({ method: "run.start", conversationId: child.id, text: "ancora" })).rejects.toThrow("Unexpected token");
  expect(engine.runs.size).toBe(0);
  // Every turn's history token given back (the starter's, the started chat's, the starter's wake).
  expect(issued).toBeGreaterThanOrEqual(2);
  expect(revoked).toBe(issued);
});

it("a quit retires the sessions kept for background work side by side, not one after another", async () => {
  // Each takes what a CLI slow to leave is given (JsonRpcProcess: SIGTERM, then SIGKILL at 2 s).
  const SLOW_MS = 1000;
  const closed: number[] = [];
  const { engine, root } = await setup(async (c) => {
    say(c, "r", "working in background");
    c.keepRuntime!({
      key: "",
      liveTasks: () => 1,
      stopTask: async () => {},
      close: () => new Promise<void>((resolve) => setTimeout(() => (closed.push(Date.now()), resolve()), SLOW_MS)),
    });
  });
  for (let i = 0; i < 4; i++) {
    const c = await chat(engine, root);
    await engine.request({ method: "run.start", conversationId: c.id, text: `lavoro ${i}` });
  }
  await until(async () => {
    await engine.flush();
    return !engine.runs.size && (engine as any).runtimes.size === 4;
  }, "four kept sessions");
  const started = Date.now();
  await engine.close();
  const took = Date.now() - started;
  expect(closed).toHaveLength(4);
  // Before 26 Nov 2026: 4 × SLOW_MS in a row, and with a few more the core's 7 s deadline
  // (shutdown.ts) ended it before terminals.close() and storage.close() ran.
  expect(took).toBeLessThan(2 * SLOW_MS);
});

it("a quit with a CLI that ignores TERM and a session whose close never settles still flushes within its deadline", async () => {
  const { JsonRpcProcess } = await import("../../providers/src/json-rpc");
  const deaf = new JsonRpcProcess(process.execPath, ["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'], "/tmp", {
    ...process.env,
    CADREGA_PROCESS_OWNER: "e".repeat(32) + ":eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  });
  let turn = 0;
  const { engine, root } = await setup(async (c) => {
    say(c, "r", "working in background");
    c.keepRuntime!(
      turn++ === 0
        ? { key: "", liveTasks: () => 1, stopTask: async () => {}, close: () => deaf.dispose() }
        : { key: "", liveTasks: () => 1, stopTask: async () => {}, close: () => new Promise<void>(() => {}) },
    );
  });
  for (let i = 0; i < 2; i++) {
    const c = await chat(engine, root);
    await engine.request({ method: "run.start", conversationId: c.id, text: `lavoro ${i}` });
  }
  await until(async () => {
    await engine.flush();
    return !engine.runs.size && (engine as any).runtimes.size === 2;
  }, "two kept sessions");
  const flush = vi.spyOn(engine, "flush");
  const started = Date.now();
  // The core's own deadline (shutdown.ts, 7 s): the engine keeps 2 s of it for what follows it.
  await engine.close(started + 7000);
  const took = Date.now() - started;
  expect(flush).toHaveBeenCalled();
  expect(took).toBeLessThan(7000 - 1000);
  // The deaf CLI was escalated to KILL meanwhile.
  expect(deaf.child.signalCode ?? deaf.child.exitCode).not.toBeNull();
}, 20_000);
