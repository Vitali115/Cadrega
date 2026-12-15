// Orchestra through the real core, with the diagnostic provider: real MCP server,
// real workers and persistence, no model (docs/orchestra.md). It checks the whole
// loop (start, queue, nesting, wake, asks on the first chat, forks that bring the
// chats along or leave them, restart in the middle) and measures what a starter's
// reader is sent while the chats it started write.
//
//   pnpm build && node scripts/smoke-orchestra.mjs [report.json]
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync, fork } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const out = process.argv[2] ?? ".test-data/reports/orchestra-smoke.json";
const dir = await mkdtemp(join(tmpdir(), "cadrega-orchestra-"));
const data = join(dir, "data"),
  cwd = join(dir, "workspace");
await mkdir(data, { recursive: true });
await mkdir(cwd);
// A shell inside Cadrega carries the running app's own variables: a core started
// with them would take the app's socket and data for its own.
const clean = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("CADREGA_")),
);
const env = {
  ...clean,
  CADREGA_DATA_DIR: data,
  CADREGA_WORKSPACE: cwd,
  CADREGA_BOTS_DIR: join(dir, "bots"),
  CADREGA_CHATS_DIR: join(dir, "chats"),
  CADREGA_ACCOUNTS_DIR: join(dir, "codex-accounts"),
  CADREGA_CLAUDE_ACCOUNTS_DIR: join(dir, "claude-accounts"),
  CADREGA_DEMO: "1",
  CADREGA_PORT: "0",
  CADREGA_USAGE: "0",
  CADREGA_PULL_REQUESTS: "0",
  CADREGA_DESKTOP_BROWSER: "0",
};
let child, ready;
async function start() {
  child = fork(resolve("dist/core/core.mjs"), [], {
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    env,
  });
  let diagnostic = "";
  child.stderr.on("data", (c) => (diagnostic = (diagnostic + c).slice(-4000)));
  ready = await new Promise((done, reject) => {
    child.once("message", done);
    child.once("error", reject);
    child.once("exit", (code) =>
      reject(new Error(`Core stopped ${code}: ${diagnostic}`)),
    );
  });
}
async function stop(signal = "SIGTERM") {
  if (!child || child.exitCode !== null) return;
  const stopped = new Promise((r) => child.once("exit", r));
  child.kill(signal);
  await Promise.race([stopped, delay(8000)]);
  if (child.exitCode === null && child.signalCode === null)
    child.kill("SIGKILL");
}
async function rpc(command) {
  const response = await fetch(ready.url + "/rpc", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ready.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  const body = await response.json();
  if (body.error) throw new Error(body.error);
  return body.result;
}
/** The core's CPU time so far, in seconds. */
const cpu = () => {
  const [minutes, seconds] = execFileSync("ps", [
    "-o",
    "cputime=",
    "-p",
    String(child.pid),
  ])
    .toString()
    .trim()
    .split(":");
  return Number(minutes) * 60 + Number(seconds);
};
/** What one window reading `conversationId` is sent, counted as it comes. */
function reader(conversationId) {
  const seen = {
    pushes: 0,
    bytes: 0,
    byType: {},
    events: {},
    foreign: 0,
    turnsStarted: [],
    conversations: new Map(),
    executions: 0,
    lastExecutions: [],
  };
  const controller = new AbortController();
  const done = (async () => {
    const response = await fetch(
      `${ready.url}/events?token=${ready.token}&conversationId=${conversationId}&client=smoke-${conversationId}`,
      { signal: controller.signal },
    );
    let buffer = "";
    for await (const chunk of response.body) {
      buffer += Buffer.from(chunk).toString("utf8");
      for (let at; (at = buffer.indexOf("\n\n")) >= 0; ) {
        const frame = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        const line = frame.split("\n").find((l) => l.startsWith("data: "));
        if (!line) continue;
        const push = JSON.parse(line.slice(6));
        seen.pushes++;
        seen.bytes += line.length;
        seen.byType[push.type] = (seen.byType[push.type] ?? 0) + 1;
        if (push.type === "executions") {
          seen.executions++;
          seen.lastExecutions = push.executions;
        }
        if (push.type !== "events") continue;
        for (const event of push.events) {
          seen.events[event.type] = (seen.events[event.type] ?? 0) + 1;
          const owner =
            event.type === "conversation"
              ? event.conversation.id
              : event.type === "item.start"
                ? event.item.conversationId
                : event.conversationId;
          if (event.type === "conversation")
            seen.conversations.set(owner, {
              ...event.conversation,
              at: Date.now(),
            });
          else if (owner !== conversationId) seen.foreign++;
          if (event.type === "turn.started" && owner === conversationId)
            seen.turnsStarted.push(Date.now());
        }
      }
    }
  })().catch(() => {});
  return { seen, close: () => (controller.abort(), done) };
}
const until = async (read, what, ms = 60_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await delay(40);
  }
};
const chats = async () => (await rpc({ method: "bootstrap" })).conversations;
const startedBy = async (parent) =>
  (await chats()).filter((c) => c.orchestra?.parent === parent);
const settings = (patch) =>
  rpc({
    method: "orchestra.settings.save",
    settings: {
      enabled: true,
      parallel: 16,
      depth: 2,
      total: 200,
      wakes: 24,
      providers: [],
      shown: false,
      resume: true,
      ...patch,
    },
  });
const newChat = () =>
  rpc({
    method: "conversation.create",
    title: "Direttore",
    cwd,
    provider: "demo",
    permissions: { demo: "ask" },
  });
const send = (conversationId, text) =>
  rpc({
    method: "run.start",
    conversationId,
    text,
    selection: { provider: "demo", model: "" },
  });
/** The starter is idle, every chat it started has ended and been read. */
const settled = async (parent, count) => {
  const all = await chats();
  const mine = all.filter((c) => c.orchestra?.parent === parent);
  const self = all.find((c) => c.id === parent);
  return (
    mine.length === count &&
    !self.runId &&
    mine.every((c) => !c.runId && c.orchestra.report?.read) &&
    self
  );
};

const report = {
  date: new Date().toISOString(),
  node: process.version,
  swarm: [],
  checks: [],
};
const check = (name, detail) => {
  report.checks.push({ name, ...detail });
  console.error(`✓ ${name}${detail ? ` ${JSON.stringify(detail)}` : ""}`);
};
try {
  await start();
  await settings({});
  // The core at rest before any chat was started: what "at rest" is compared with below.
  {
    await delay(1500);
    const before = cpu();
    await delay(5000);
    report.restBefore = {
      seconds: 5,
      coreCpuSeconds: Number((cpu() - before).toFixed(3)),
    };
  }

  // Off by default, and a chat told so does not get the tools.
  await rpc({
    method: "orchestra.settings.save",
    settings: {
      enabled: false,
      parallel: 4,
      depth: 2,
      total: 24,
      wakes: 24,
      providers: [],
      shown: false,
      resume: true,
    },
  });
  const off = await newChat();
  await send(off.id, "orchestra 2 1");
  await until(
    async () => !(await chats()).find((c) => c.id === off.id).runId,
    "the turn with Orchestra off",
  );
  assert.equal((await startedBy(off.id)).length, 0);
  check("no tools while Orchestra is off");
  await settings({});

  // The swarm: N chats write as fast as a model while one window reads their starter.
  for (const count of [1, 4, 8, 16]) {
    const parent = await newChat();
    const window = reader(parent.id);
    await delay(150);
    const cpuBefore = cpu(),
      t0 = Date.now();
    await send(parent.id, `orchestra ${count} 4 veloce insieme`);
    await until(
      async () =>
        (await startedBy(parent.id)).filter((c) => c.orchestra.live).length ===
        count,
      `${count} chats to work`,
    );
    const allWorking = Date.now() - t0;
    await until(
      () => settled(parent.id, count),
      `${count} chats to report`,
      90_000,
    );
    await delay(400);
    const wall = (Date.now() - t0) / 1000,
      cpuUsed = cpu() - cpuBefore;
    await window.close();
    const mine = await startedBy(parent.id);
    const written = (
      await Promise.all(
        mine.map((c) => rpc({ method: "timeline.page", conversationId: c.id })),
      )
    ).reduce(
      (sum, page) => sum + page.items.reduce((n, item) => n + item.length, 0),
      0,
    );
    const lastEnd = Math.max(...mine.map((c) => c.orchestra.report.at));
    const turns = await rpc({
      method: "turns.list",
      conversationId: parent.id,
    });
    const wake = turns.find((t) => t.startedAt >= lastEnd - 5);
    assert.equal(
      window.seen.foreign,
      0,
      "a started chat's rows reached its starter's reader",
    );
    assert.equal(
      turns.length,
      2,
      `${count} chats ending together should wake their starter once, not ${turns.length - 1} times`,
    );
    assert.ok(
      window.seen.lastExecutions.length === count &&
        window.seen.lastExecutions.every(
          (e) => e.chat?.state === "completed" && e.provider === "demo",
        ),
    );
    const row = {
      chats: count,
      allWorkingMs: allWorking,
      charsWrittenByChats: written,
      starterReader: {
        pushes: window.seen.pushes,
        bytes: window.seen.bytes,
        byType: window.seen.byType,
        events: window.seen.events,
        executionsPushes: window.seen.executions,
        rowsOfOtherChats: window.seen.foreign,
      },
      wakeTurns: turns.length - 1,
      wakeAfterLastEndMs: wake ? wake.startedAt - lastEnd : null,
      coreCpuSeconds: Number(cpuUsed.toFixed(2)),
      wallSeconds: Number(wall.toFixed(2)),
    };
    report.swarm.push(row);
    console.error(`swarm ${count}: ${JSON.stringify(row)}`);
  }
  check(
    "a starter's reader gets no row of the chats it started, and one wake for chats that end together",
  );

  // At rest: nothing ticks once everything has reported.
  {
    const parent = (await chats()).find(
      (c) => c.title === "Direttore" && !c.orchestra,
    );
    const window = reader(parent.id);
    await delay(300);
    const before = cpu(),
      pushes = window.seen.pushes;
    await delay(5000);
    report.rest = {
      seconds: 5,
      coreCpuSeconds: Number((cpu() - before).toFixed(3)),
      pushes: window.seen.pushes - pushes,
    };
    // Later still, once what follows every turn (the journal's fold, the history index) is done too.
    await delay(12_000);
    const later = cpu(),
      laterPushes = window.seen.pushes;
    await delay(5000);
    report.restLater = {
      afterSeconds: 17,
      seconds: 5,
      coreCpuSeconds: Number((cpu() - later).toFixed(3)),
      pushes: window.seen.pushes - laterPushes,
    };
    await window.close();
    assert.equal(report.rest.pushes, 0, "pushes at rest");
    check("nothing is sent at rest", report.rest);
  }

  // A queue: six chats, two places.
  {
    await settings({ parallel: 2 });
    const parent = await newChat();
    let most = 0;
    await send(parent.id, "orchestra 6 1 insieme");
    await until(
      async () => {
        const mine = await startedBy(parent.id);
        most = Math.max(most, mine.filter((c) => c.orchestra.live).length);
        return settled(parent.id, 6);
      },
      "the queue to drain",
      60_000,
    );
    assert.ok(most <= 2 && most > 0, `at most two at once, saw ${most}`);
    check("chats beyond the places allowed wait their turn", {
      places: 2,
      chats: 6,
      mostAtOnce: most,
      wakes:
        (await rpc({ method: "turns.list", conversationId: parent.id }))
          .length - 1,
    });
    await settings({});
  }

  // A tree: each started chat starts two of its own, and answers travel one level at a time.
  {
    const parent = await newChat();
    await send(parent.id, "orchestra 2 2 annidata");
    await until(
      async () => {
        const mine = await startedBy(parent.id);
        if (mine.length !== 2) return false;
        const below = await Promise.all(mine.map((c) => startedBy(c.id)));
        return below.every((b) => b.length === 2) && settled(parent.id, 2);
      },
      "the tree to report",
      60_000,
    );
    const tree = await rpc({
      method: "orchestra.chats",
      conversationId: parent.id,
    });
    assert.deepEqual(
      tree.chats.map((c) => [
        c.depth,
        c.state,
        c.under.map((u) => [u.depth, u.state]),
      ]),
      [
        [
          1,
          "completed",
          [
            [2, "completed"],
            [2, "completed"],
          ],
        ],
        [
          1,
          "completed",
          [
            [2, "completed"],
            [2, "completed"],
          ],
        ],
      ],
    );
    const executions = await rpc({
      method: "executions.list",
      conversationId: parent.id,
    });
    assert.ok(executions.every((e) => e.chat?.chats === 2));
    check(
      "a started chat starts chats of its own, and each answer goes one level up",
      { tree: tree.chats.map((c) => `${c.title} → ${c.under.length}`) },
    );
  }

  // The finished in levels (docs/orchestra.md, «Finite, a livelli»): two branches that end
  // apart, subagents in every chat, a process that outlives a turn, a chat that fails.
  {
    const parent = await newChat();
    const t0 = Date.now();
    await send(parent.id, "orchestra 2 3 annidata sfalsata subagenti 2 processo 2 fallisce");
    const told = () => rpc({ method: "orchestra.chats", conversationId: parent.id });
    const byKey = async (key, under) => (await startedBy(under)).find((c) => c.orchestra.key === key);
    // Each subagent at work is named, by its execution in its own chat: the line draws its own mark.
    const named = await until(async () => {
      const first = await byKey("chat-1", parent.id);
      if (!first) return false;
      const rows = await rpc({ method: "executions.list", conversationId: first.id });
      const row = rows.find((e) => e.chat?.running?.filter((r) => r.kind === "agent").length === 2);
      if (!row) return false;
      const own = await rpc({ method: "executions.list", conversationId: row.chat.id });
      return row.chat.running.every((r) => own.some((e) => e.id === r.id && e.name === r.name && e.status === "running")) && row.chat;
    }, "a chat's two subagents named one by one", 60_000);
    // The first branch's first chat answers, then lingers on its process: not settled meanwhile.
    const lingered = await until(async () => {
      const first = await byKey("chat-1", parent.id);
      if (!first) return false;
      const rows = await rpc({ method: "executions.list", conversationId: first.id });
      return rows.find((e) => e.chat?.lingers && e.chat.jobs === 1)?.chat;
    }, "a chat to linger on its process", 60_000);
    assert.equal(lingered.settled, false);
    // The process that outlives its answer, by name.
    assert.deepEqual(lingered.running?.map((r) => [r.kind, r.name]), [["background-command", "pnpm bench --runs 50"]]);
    // The first branch is all finished while the second still works: each level files its own.
    const half = await until(async () => {
      const t = await told();
      const [a, b] = t.chats;
      return a?.settled && b && !b.settled && t.tree.work?.atWork > 0 && t;
    }, "the first branch all finished while the second works", 60_000);
    assert.ok(half.chats[0].under.every((u) => u.settled));
    assert.ok(half.chats[1].chatsAtWork >= 1);
    await until(async () => (await told()).tree.work?.endedAt && settled(parent.id, 2), "the whole work to end", 90_000);
    const end = await told();
    assert.equal(end.tree.work.chats, 6);
    assert.equal(end.tree.work.atWork, 0);
    assert.ok(end.tree.work.endedAt >= end.tree.work.startedAt);
    const all = end.chats.flatMap((c) => [c, ...c.under]);
    assert.ok(all.every((c) => c.settled === true), "a chat of an ended work is not settled");
    const leaves = end.chats.flatMap((c) => c.under);
    assert.ok(leaves.every((c) => c.agentsTotal === 2 && c.agents === 0 && c.agentsFailed === 0), "the subagents");
    assert.ok(all.every((c) => c.running === undefined), "a chat of an ended work still names something at work");
    assert.equal(end.chats[0].under[0].jobsTotal, 1);
    assert.equal(end.chats[1].under[1].state, "failed");
    assert.equal(end.chats[1].under[1].failure?.class, "transport");
    check("the finished in levels: settled at each level, the work's end once all of it has ended", {
      named: named.running.map((r) => r.name),
      lingered: { jobs: lingered.jobs, lingers: lingered.lingers, running: lingered.running.map((r) => r.name) },
      halfway: half.chats.map((c) => ({ settled: c.settled, chatsAtWork: c.chatsAtWork })),
      work: { chats: end.tree.work.chats, tookMs: end.tree.work.endedAt - end.tree.work.startedAt },
      failed: end.chats[1].under[1].title,
      ms: Date.now() - t0,
    });
  }

  // A score: four tasks, each started by the core when what it needs has completed, one message at the end.
  {
    const parent = await newChat();
    const t0 = Date.now();
    await send(parent.id, "spartito 1");
    await until(
      async () =>
        (await rpc({ method: "orchestra.chats", conversationId: parent.id }))
          .scores[0]?.endedAt && settled(parent.id, 4),
      "the score to end",
      60_000,
    );
    const by = Object.fromEntries(
      (await startedBy(parent.id)).map((c) => [
        c.orchestra.score.task,
        c.orchestra.report,
      ]),
    );
    assert.ok(
      by.codice.startedAt >= by.analisi.at &&
        by.test.startedAt >= by.analisi.at,
      "a task started before what it needed had ended",
    );
    assert.ok(
      by.verifica.startedAt >= Math.max(by.codice.at, by.test.at),
      "the last task started before both it needed had ended",
    );
    const turns = await rpc({
      method: "turns.list",
      conversationId: parent.id,
    });
    assert.equal(
      turns.length,
      2,
      "a score should wake its writer once, at its end",
    );
    check(
      "a score runs in the order its tasks need, and its writer is told once",
      {
        seconds: Number(((Date.now() - t0) / 1000).toFixed(1)),
        startAfterNeedMs: {
          codice: by.codice.startedAt - by.analisi.at,
          test: by.test.startedAt - by.analisi.at,
          verifica: by.verifica.startedAt - Math.max(by.codice.at, by.test.at),
        },
        wakes: turns.length - 1,
      },
    );
  }

  // What a started chat asks the person shows on the first chat, and goes when it is answered.
  {
    const asked = {};
    for (const word of ["domanda", "permesso"]) {
      const parent = await newChat();
      await send(parent.id, `orchestra 1 1 ${word}`);
      const asks = await until(
        async () => (await chats()).find((c) => c.id === parent.id).orchestraAsks,
        `the ${word} on the first chat`,
      );
      const [child] = await startedBy(parent.id);
      assert.equal(asks.length, 1);
      assert.equal(asks[0].chat, child.id);
      assert.equal(asks[0].kind, word === "domanda" ? "question" : "permission");
      assert.ok(asks[0].question && asks[0].approval);
      const tree = await rpc({ method: "orchestra.chats", conversationId: parent.id });
      assert.deepEqual(tree.tree.asks, asks);
      const t0 = Date.now();
      await rpc({
        method: "approval.resolve",
        id: asks[0].approval,
        allow: true,
        ...(word === "domanda" ? { answers: { via: "Dall'inizio" } } : {}),
      });
      await until(
        async () => !(await chats()).find((c) => c.id === parent.id).orchestraAsks,
        `the ${word} to go once answered`,
      );
      asked[word] = { question: asks[0].question, goneAfterMs: Date.now() - t0 };
      await until(() => settled(parent.id, 1), `the chat that asked to report`);
    }
    check("a started chat's question and permission show on the first chat, and go when answered", asked);
  }

  // A fork of a chat that started eight: once with copies of them, once without.
  {
    const parent = await newChat();
    await send(parent.id, "orchestra 8 1 insieme");
    await until(() => settled(parent.id, 8), "eight chats to report", 60_000);
    const originals = await startedBy(parent.id);
    const turn = (await rpc({ method: "turns.list", conversationId: parent.id }))
      .filter((t) => t.status === "completed")
      .at(-1);
    let t0 = Date.now();
    const copied = await rpc({
      method: "fork.create",
      conversationId: parent.id,
      turnId: turn.id,
      requestId: randomUUID(),
      mode: "current",
      orchestra: "copy",
    });
    const forkMs = Date.now() - t0;
    const copies = await startedBy(copied.conversation.id);
    assert.equal(copies.length, 8);
    for (const c of copies) {
      const original = originals.find((o) => o.id === c.orchestra.copyOf);
      assert.ok(original, "a copy names its original");
      assert.equal(c.title, original.title);
      assert.equal(c.orchestra.key, original.orchestra.key);
      assert.ok(!c.runId && !c.orchestra.live && !c.orchestra.pending && c.orchestra.report?.read);
    }
    const rows = (await rpc({ method: "executions.list", conversationId: copied.conversation.id })).filter((e) => e.chat);
    assert.deepEqual(rows.map((e) => e.chat.id).sort(), copies.map((c) => c.id).sort(), "the fork's rows lead to the copies");
    assert.ok(rows.every((e) => e.provider === "demo" && e.chat.provider === "demo"), "every row carries its chat's provider");
    const items = (await rpc({ method: "timeline.page", conversationId: copied.conversation.id })).items.filter((i) => i.activity?.chat);
    assert.ok(items.length >= 8 && items.every((i) => copies.some((c) => c.id === i.activity.chat.id)));
    await until(
      async () => {
        for (const c of copies) if ((await rpc({ method: "fork.get", requestId: c.forkOperationId }))?.phase !== "ready") return false;
        return true;
      },
      "the copies' native sessions",
    );
    const nativeMs = Date.now() - t0;
    assert.equal((await rpc({ method: "turns.list", conversationId: copied.conversation.id })).filter((t) => t.conversationId === copied.conversation.id && t.startedAt > t0).length, 0, "a fork was woken by its copies");
    t0 = Date.now();
    const left = await rpc({
      method: "fork.create",
      conversationId: parent.id,
      turnId: turn.id,
      requestId: randomUUID(),
      mode: "current",
      orchestra: "leave",
    });
    const leaveMs = Date.now() - t0;
    assert.equal((await startedBy(left.conversation.id)).length, 0);
    const memories = (await rpc({ method: "executions.list", conversationId: left.conversation.id })).filter((e) => e.chat);
    assert.deepEqual(memories.map((e) => e.chat.elsewhere).sort(), originals.map((c) => c.id).sort(), "the rows remember the originals");
    assert.ok(memories.every((e) => e.provider === "demo" && e.chat.state === "completed"));
    const forkedLeft = (await chats()).find((c) => c.id === left.conversation.id);
    assert.equal(forkedLeft.orchestraForked.mode, "leave");
    check("a fork of a chat that started eight brings copies of them along, or leaves them", {
      chats: 8,
      forkWithCopiesMs: forkMs,
      nativeSessionsReadyMs: nativeMs,
      forkLeavingMs: leaveMs,
    });
  }

  // Stop: the starter's Stop, once it is idle, ends every chat it started.
  {
    const parent = await newChat();
    await send(parent.id, "orchestra 3 60");
    await until(
      async () =>
        (await startedBy(parent.id)).filter((c) => c.orchestra.live).length ===
          3 && !(await chats()).find((c) => c.id === parent.id).runId,
      "three chats working alone",
    );
    const t0 = Date.now();
    assert.deepEqual(
      await rpc({ method: "run.cancel", conversationId: parent.id }),
      { cancelled: true },
    );
    await until(
      async () =>
        (await startedBy(parent.id)).every(
          (c) => !c.runId && c.orchestra.report?.status === "interrupted",
        ),
      "the chats to stop",
    );
    await delay(1500);
    assert.equal(
      (await rpc({ method: "turns.list", conversationId: parent.id })).length,
      1,
      "a stopped tree woke its starter",
    );
    check("Stop on an idle starter stops what it started, and wakes nobody", {
      stoppedInMs: Date.now() - t0,
    });
  }

  // A restart in the middle: the chats go on by themselves and their starter is told.
  {
    const parent = await newChat();
    await send(parent.id, "orchestra 2 30");
    await until(
      async () =>
        (await startedBy(parent.id)).filter((c) => c.orchestra.live).length ===
          2 && !(await chats()).find((c) => c.id === parent.id).runId,
      "two chats working alone",
    );
    await stop("SIGKILL");
    const t0 = Date.now();
    await start();
    const resumed = await until(async () => {
      const mine = await startedBy(parent.id);
      return (
        mine.length === 2 &&
        mine.every((c) => c.orchestra.resumed?.length === 1) &&
        mine
      );
    }, "the chats to go on after the restart");
    await until(
      () => settled(parent.id, 2),
      "the starter to be told after the restart",
      60_000,
    );
    const turns = await rpc({
      method: "turns.list",
      conversationId: parent.id,
    });
    assert.ok(turns.length >= 2, "the starter was not woken after the restart");
    check(
      "after a kill -9 the started chats go on and their starter is woken",
      { resumed: resumed.length, toldAfterMs: Date.now() - t0 },
    );
  }
} catch (error) {
  report.error = String(error?.stack ?? error);
  console.error(report.error);
  process.exitCode = 1;
} finally {
  await stop();
  await mkdir(join(out, ".."), { recursive: true }).catch(() => {});
  await writeFile(out, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}
