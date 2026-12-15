// Native check of the session runtime through the real core: a Claude turn that
// spawns background agents, the turn closing while they run, the continuation
// turn the CLI opens by itself, and the executions the panel would show.
import { fork } from "node:child_process";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
const out = process.argv[2];
const dir = await mkdtemp(join(tmpdir(), "cadrega-runtime-"));
const cwd = join(dir, "workspace");
await mkdir(cwd);
const child = fork(resolve("dist/core/core.mjs"), [], {
  stdio: ["ignore", "pipe", "pipe", "ipc"],
  env: { ...process.env, CADREGA_DATA_DIR: join(dir, "data"), CADREGA_WORKSPACE: cwd, CADREGA_DEMO: "0", CADREGA_PORT: "0" },
});
let diagnostics = "";
child.stderr.on("data", (c) => (diagnostics = (diagnostics + c).slice(-8000)));
child.stdout.on("data", (c) => (diagnostics = (diagnostics + c).slice(-8000)));
const ready = await new Promise((resolve, reject) => {
  child.once("message", resolve);
  child.once("error", reject);
  child.once("exit", (code) => reject(new Error(`core exited ${code}: ${diagnostics}`)));
});
const rpc = async (command) => {
  const r = await fetch(ready.url + "/rpc", { method: "POST", headers: { Authorization: `Bearer ${ready.token}`, "Content-Type": "application/json" }, body: JSON.stringify(command) });
  const d = await r.json();
  if (d.error) throw new Error(d.error);
  return d.result;
};
const report = { startedAt: new Date().toISOString(), workspace: dir, timeline: [] };
const note = (text, extra = {}) => {
  report.timeline.push({ at: Date.now() - started, text, ...extra });
  console.error(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${text}`);
};
const started = Date.now();
try {
  const c = await rpc({ method: "conversation.create", cwd, provider: "claude", permissions: { claude: "fullAccess" } });
  await rpc({ method: "run.start", conversationId: c.id, text: "Test per i sub agent spawna tra dilro fi scambiare tra ditore die messagi e quando hanno temrianto fai far ua tutt un file .md di conferma del lavoro fatto", selection: { provider: "claude", model: "default", effort: "high", fast: false } });
  note("turn 1 started");
  let lastSignature = "";
  const deadline = Date.now() + 6 * 60_000;
  let firstTurnClosedAt = null, continuationSeen = false, stopProbe = null;
  while (Date.now() < deadline) {
    await delay(1000);
    const b = await rpc({ method: "bootstrap" });
    const conv = b.conversations.find((x) => x.id === c.id);
    const turns = await rpc({ method: "turns.list", conversationId: c.id });
    const executions = await rpc({ method: "executions.list", conversationId: c.id });
    const signature = JSON.stringify([conv.state, conv.runId, turns.map((t) => t.status), executions.map((e) => [e.name, e.status, e.activations.length, e.items])]);
    if (signature !== lastSignature) {
      lastSignature = signature;
      note(`state=${conv.state} run=${conv.runId ? "yes" : "no"} turns=${turns.map((t) => t.status).join(",")} executions=${executions.map((e) => `${e.name}:${e.status}:a${e.activations.length}:i${e.items}`).join(" ")}`);
    }
    if (!conv.runId && firstTurnClosedAt === null && turns.length >= 1 && turns[0].status !== "running") {
      firstTurnClosedAt = Date.now() - started;
      note(`turn 1 closed; live executions: ${executions.filter((e) => e.status === "running" || e.status === "waiting").length}`);
    }
    if (turns.length >= 2 && !continuationSeen) {
      continuationSeen = true;
      note("continuation turn observed");
    }
    // Once a continuation is running with a live agent, probe the targeted stop on one of them.
    const live = executions.filter((e) => e.status === "running" || e.status === "waiting");
    if (continuationSeen && live.length && !stopProbe) {
      const target = live[0];
      const result = await rpc({ method: "execution.stop", conversationId: c.id, executionId: target.id }).catch((e) => ({ error: String(e) }));
      stopProbe = { target: target.name, id: target.id, result, at: Date.now() - started };
      note(`execution.stop on ${target.name}: ${JSON.stringify(result)}`);
    }
    const allDone = executions.length > 0 && executions.every((e) => e.status !== "running" && e.status !== "waiting");
    if (!conv.runId && allDone && (continuationSeen || Date.now() - started > 180_000)) {
      await delay(5000);
      const again = await rpc({ method: "bootstrap" });
      if (!again.conversations.find((x) => x.id === c.id).runId) break;
    }
  }
  const turns = await rpc({ method: "turns.list", conversationId: c.id });
  const executions = await rpc({ method: "executions.list", conversationId: c.id });
  const page = await rpc({ method: "timeline.page", conversationId: c.id, scope: "root", limit: 100 });
  Object.assign(report, {
    firstTurnClosedAt,
    continuationSeen,
    stopProbe,
    turns: turns.map((t) => ({ id: t.id, status: t.status, startedAt: t.startedAt, endedAt: t.endedAt })),
    executions: executions.map((e) => ({ name: e.name, status: e.status, activations: e.activations.map((a) => a.status), items: e.items, tools: e.tools, taskType: e.taskType, background: e.background, control: e.control })),
    rootRows: page.items.map((i) => [i.kind, i.title, i.status, i.activity?.kind ?? "", i.activity?.agentStatus ?? ""]),
    diagnostics: diagnostics.slice(-2000),
  });
  for (const e of executions) {
    const lane = await rpc({ method: "timeline.page", conversationId: c.id, scope: e.id, limit: 100 });
    report.executions.find((x) => x.name === e.name).laneKinds = lane.items.reduce((a, i) => ((a[i.kind] = (a[i.kind] ?? 0) + 1), a), {});
  }
} catch (error) {
  report.error = String(error);
  note(`failed: ${error}`);
} finally {
  await writeFile(out, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
  child.kill("SIGTERM");
  await Promise.race([new Promise((r) => child.once("exit", r)), delay(5000)]);
  if (child.exitCode === null) child.kill("SIGKILL");
}
